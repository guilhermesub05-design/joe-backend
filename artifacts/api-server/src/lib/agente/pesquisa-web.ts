// A pesquisa na internet do JOE (melhorias-152): busca com fontes e leitura de uma página pública.
// Provedor: Tavily (TAVILY_API_KEY) ou Brave (BRAVE_SEARCH_API_KEY) se houver; senão a busca do Google dentro do
// Gemini da plataforma (sem chave nova). Cache de 20 min no banco. O custo entra nos créditos da empresa.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { pool } from "@workspace/db";
import { enderecoGemini } from "../gemini-endereco";
import { GEMINI_MODEL } from "../gemini";
import { anotarIa } from "../consumo-ia";
import { logger } from "../logger";
import { chaveDaBusca, dominioDe, ipProibido, textoDaPagina, urlPermitida } from "./pesquisa-web-regras";

export type Fonte = { titulo: string; url: string; dominio: string; trecho?: string; data?: string | null };
export type ResultadoDaBusca = { resposta: string | null; fontes: Fonte[]; provedor: string; doCache?: boolean };

const CACHE_MIN = 20;
/** O que a busca custa nos créditos além dos tokens (a taxa do provedor de busca), em tokens. */
export const TOKENS_DA_BUSCA = 1500;

async function doCache(chave: string): Promise<ResultadoDaBusca | null> {
  const r = await pool.query(`SELECT resultado FROM ia_busca_cache WHERE chave = $1 AND em > now() - ($2 || ' minutes')::interval`, [chave, CACHE_MIN]).catch(() => null);
  return r?.rows[0] ? { ...(r.rows[0].resultado as ResultadoDaBusca), doCache: true } : null;
}
async function guardar(chave: string, r: ResultadoDaBusca) {
  await pool.query(`INSERT INTO ia_busca_cache (chave, resultado, em) VALUES ($1, $2, now()) ON CONFLICT (chave) DO UPDATE SET resultado = EXCLUDED.resultado, em = now()`, [chave, JSON.stringify(r)]).catch(() => undefined);
  if (Math.random() < 0.05) void pool.query(`DELETE FROM ia_busca_cache WHERE em < now() - interval '1 day'`).catch(() => undefined);
}

async function comPrazo(url: string, init: RequestInit, ms = 12_000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(t); }
}

async function viaTavily(q: string, dias: number | null, max: number): Promise<ResultadoDaBusca> {
  const r = await comPrazo("https://api.tavily.com/search", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    body: JSON.stringify({ query: q, max_results: max, include_answer: true, ...(dias ? { days: dias, topic: "news" } : {}) }) });
  if (!r.ok) throw new Error(`Tavily ${r.status}`);
  const j = await r.json() as { answer?: string; results?: { title?: string; url?: string; content?: string; published_date?: string }[] };
  return { resposta: j.answer ?? null, provedor: "tavily",
    fontes: (j.results ?? []).slice(0, max).map((x) => ({ titulo: String(x.title ?? "").slice(0, 160), url: String(x.url ?? ""), dominio: dominioDe(String(x.url ?? "")), trecho: String(x.content ?? "").slice(0, 400), data: x.published_date ?? null })) };
}
async function viaBrave(q: string, dias: number | null, max: number): Promise<ResultadoDaBusca> {
  const u = new URL("https://api.search.brave.com/res/v1/web/search");
  u.searchParams.set("q", q); u.searchParams.set("count", String(max)); u.searchParams.set("search_lang", "pt");
  if (dias) u.searchParams.set("freshness", dias <= 1 ? "pd" : dias <= 7 ? "pw" : dias <= 31 ? "pm" : "py");
  const r = await comPrazo(u.toString(), { headers: { Accept: "application/json", "X-Subscription-Token": String(process.env.BRAVE_SEARCH_API_KEY) } });
  if (!r.ok) throw new Error(`Brave ${r.status}`);
  const j = await r.json() as { web?: { results?: { title?: string; url?: string; description?: string; age?: string }[] } };
  return { resposta: null, provedor: "brave",
    fontes: (j.web?.results ?? []).slice(0, max).map((x) => ({ titulo: String(x.title ?? "").slice(0, 160), url: String(x.url ?? ""), dominio: dominioDe(String(x.url ?? "")), trecho: String(x.description ?? "").replace(/<[^>]+>/g, "").slice(0, 400), data: x.age ?? null })) };
}
async function viaGemini(q: string, dias: number | null, max: number): Promise<ResultadoDaBusca> {
  const e = enderecoGemini();
  if (!e.chave) throw new Error("sem chave do Gemini na plataforma");
  const base = e.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  const pedido = `Pesquise na web e responda em português do Brasil, direto, com números e datas quando houver${dias ? ` (só informação dos últimos ${dias} dias)` : ""}: ${q}`;
  const r = await comPrazo(`${base}/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(e.chave)}`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: pedido }] }], tools: [{ google_search: {} }] }) }, 25_000);
  const j = await r.json().catch(() => ({})) as { candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
  const ok = r.ok && !!j.candidates?.length;
  anotarIa({ provedor: "gemini", modelo: GEMINI_MODEL, origem: "plataforma", ok,
    tokens: ok ? { entrada: (j.usageMetadata?.promptTokenCount ?? 0) + TOKENS_DA_BUSCA, saida: j.usageMetadata?.candidatesTokenCount ?? 0 } : null });
  if (!ok) throw new Error(`Gemini ${r.status}`);
  const c = j.candidates![0]!;
  const fontes = (c.groundingMetadata?.groundingChunks ?? []).map((g) => g.web).filter((w): w is { uri: string; title?: string } => !!w?.uri)
    .slice(0, max).map((w) => ({ titulo: String(w.title ?? dominioDe(w.uri)).slice(0, 160), url: w.uri, dominio: String(w.title ?? dominioDe(w.uri)).slice(0, 80) }));
  return { resposta: (c.content?.parts ?? []).map((p) => p.text ?? "").join("").trim().slice(0, 3000) || null, fontes, provedor: "google" };
}

/** Pesquisa na internet, com as fontes. */
export async function pesquisarNaInternet(consulta: string, dias: number | null = null, max = 5): Promise<ResultadoDaBusca> {
  const q = consulta.trim().slice(0, 300), m = Math.min(Math.max(max, 1), 8);
  const chave = chaveDaBusca(q, dias);
  const c = await doCache(chave);
  if (c) return c;
  let r: ResultadoDaBusca;
  if (process.env.TAVILY_API_KEY) r = await viaTavily(q, dias, m);
  else if (process.env.BRAVE_SEARCH_API_KEY) r = await viaBrave(q, dias, m);
  else r = await viaGemini(q, dias, m);
  // Tavily/Brave: a taxa da busca também entra nos créditos da empresa.
  if (r.provedor !== "google") anotarIa({ provedor: "gemini", modelo: `busca-${r.provedor}`, origem: "plataforma", ok: true, tokens: { entrada: TOKENS_DA_BUSCA, saida: 0 } });
  await guardar(chave, r);
  return r;
}

// ── Leitura de uma página pública (anti-SSRF) ──────────────────────────
// O IP é conferido na hora de conectar (lookup próprio): um nome que resolve para rede interna é recusado, mesmo
// se mudar entre a checagem e a conexão. Até 3 redirecionamentos, cada um conferido de novo. 6 s e 600 KB no máximo.
const lookupSeguro: typeof dns.lookup = ((host: string, opts: dns.LookupOptions, cb: (e: NodeJS.ErrnoException | null, a: string | dns.LookupAddress[], f?: number) => void) => {
  dns.lookup(host, { ...opts, all: true }, (err, lista) => {
    if (err) return cb(err, "", 0);
    const ruins = (lista as dns.LookupAddress[]).filter((a) => ipProibido(a.address));
    if (!lista.length || ruins.length) return cb(Object.assign(new Error("endereço interno bloqueado"), { code: "EBLOQUEADO" }), "", 0);
    if ((opts as { all?: boolean }).all) return cb(null, lista as dns.LookupAddress[]);
    const a = (lista as dns.LookupAddress[])[0]!; cb(null, a.address, a.family);
  });
}) as typeof dns.lookup;

function baixar(u: URL): Promise<{ status: number; local?: string; tipo: string; corpo: string }> {
  return new Promise((ok, falha) => {
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, { method: "GET", lookup: lookupSeguro, timeout: 6000, headers: { "User-Agent": "JOE-App/1.0 (+https://joeapp.com.br)", Accept: "text/html,text/plain;q=0.9,*/*;q=0.5" } }, (res) => {
      const tipo = String(res.headers["content-type"] ?? "");
      if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400) { res.resume(); ok({ status: res.statusCode!, local: String(res.headers.location ?? ""), tipo, corpo: "" }); return; }
      const partes: Buffer[] = []; let tam = 0;
      res.on("data", (d: Buffer) => { tam += d.length; if (tam > 600_000) { req.destroy(); return; } partes.push(d); });
      res.on("end", () => ok({ status: res.statusCode ?? 0, tipo, corpo: Buffer.concat(partes).toString("utf8") }));
      res.on("error", falha);
    });
    req.on("timeout", () => req.destroy(new Error("passou de 6 s")));
    req.on("error", falha);
    req.end();
  });
}

export async function lerPaginaPublica(bruta: string): Promise<{ ok: true; url: string; titulo: string; texto: string } | { ok: false; erro: string }> {
  let alvo = bruta;
  for (let i = 0; i < 4; i++) {
    const v = urlPermitida(alvo);
    if (!v.ok) return { ok: false, erro: v.motivo };
    let r;
    try { r = await baixar(v.url); }
    catch (err) {
      const msg = String((err as Error)?.message ?? err);
      logger.info({ host: v.url.hostname, msg: msg.slice(0, 80) }, "[pesquisa] página não lida");
      return { ok: false, erro: /bloqueado/.test(msg) ? "Endereço interno não é lido." : "Não consegui abrir essa página agora." };
    }
    if (r.local) { alvo = new URL(r.local, v.url).toString(); continue; }
    if (r.status >= 400) return { ok: false, erro: `A página respondeu ${r.status}.` };
    if (!/html|text\/plain|xml/.test(r.tipo)) return { ok: false, erro: "Essa página não é texto (PDF, imagem ou arquivo)." };
    const t = /html|xml/.test(r.tipo) ? textoDaPagina(r.corpo) : { titulo: "", texto: r.corpo.slice(0, 4000) };
    return { ok: true, url: v.url.toString(), titulo: t.titulo, texto: t.texto };
  }
  return { ok: false, erro: "Redirecionamentos demais." };
}
