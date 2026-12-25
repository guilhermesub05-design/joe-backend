// ─────────────────────────────────────────────────────────────────────────────
// A página do app, servida rápido — o servidor (as regras em pagina-rapida.ts)
//
// Tudo em memória, recalculado só quando o arquivo muda (data e tamanho): no
// PC, editar o index.html continua valendo no próximo F5, como sempre foi. Os
// arquivos fatiados da versão anterior continuam respondendo por um tempo —
// uma aba aberta antes da troca ainda pode pedi-los.
// ─────────────────────────────────────────────────────────────────────────────
import path from "node:path";
import { readFileSync, statSync } from "node:fs";
import { brotliCompress, brotliCompressSync, constants as zlibConst, gzip, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { escolherCodificacao, etagBate, fatiarPagina, tipoComprimivel } from "./pagina-rapida";

type Corpo = { bruto: Buffer; br: Buffer; gz: Buffer; etag: string; tipo: string };

function comprimir(conteudo: string | Buffer, tipo: string): Corpo {
  const bruto = Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(conteudo, "utf8");
  return {
    bruto,
    br: brotliCompressSync(bruto, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 9, [zlibConst.BROTLI_PARAM_SIZE_HINT]: bruto.length } }),
    gz: gzipSync(bruto, { level: 9 }),
    etag: `W/"${createHash("sha256").update(bruto).digest("base64url").slice(0, 22)}"`,
    tipo,
  };
}

function enviar(req: Request, res: Response, c: Corpo, cacheControl: string): void {
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("ETag", c.etag);
  res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("Content-Type", c.tipo);
  if (etagBate(req.headers["if-none-match"], c.etag)) { res.status(304).end(); return; }
  const enc = escolherCodificacao(req.headers["accept-encoding"]);
  const corpo = enc === "br" ? c.br : enc === "gzip" ? c.gz : c.bruto;
  if (enc) res.setHeader("Content-Encoding", enc);
  res.setHeader("Content-Length", String(corpo.length));
  if (req.method === "HEAD") { res.end(); return; }
  res.end(corpo);
}

// ── A página do app (index.html), fatiada ───────────────────────────────────
type Versao = { mtimeMs: number; tamanho: number; html: Corpo; arquivos: Map<string, Corpo> };
const versoes = new Map<string, Versao>();
/** Arquivos fatiados das versões anteriores (os mais recentes), para abas abertas antes da troca. */
const anteriores = new Map<string, Corpo>();
const MAX_ANTERIORES = 40;

function versaoDe(arquivo: string): Versao {
  const st = statSync(arquivo);
  const atual = versoes.get(arquivo);
  if (atual && atual.mtimeMs === st.mtimeMs && atual.tamanho === st.size) return atual;
  const { html, arquivos } = fatiarPagina(readFileSync(arquivo, "utf8"));
  const nova: Versao = {
    mtimeMs: st.mtimeMs,
    tamanho: st.size,
    html: comprimir(html, "text/html; charset=utf-8"),
    arquivos: new Map(arquivos.map((a) => [a.nome, comprimir(a.conteudo, a.tipo === "js" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8")])),
  };
  if (atual) {
    for (const [nome, c] of atual.arquivos) if (!nova.arquivos.has(nome)) anteriores.set(nome, c);
    while (anteriores.size > MAX_ANTERIORES) anteriores.delete(anteriores.keys().next().value!);
  }
  versoes.set(arquivo, nova);
  return nova;
}

/** A página: pequena, revalidada a cada abertura (304 quando nada mudou). */
export function servirPagina(arquivo: string): RequestHandler {
  return (req, res, next) => {
    let v: Versao;
    try { v = versaoDe(arquivo); } catch (err) { next(err); return; }
    enviar(req, res, v.html, "no-cache");
  };
}

// ── melhorias-83: a mesma página com outro <head> (a marca da empresa) ──
// O HTML trocado fica guardado, comprimido, pela versão da página + a chave da troca (o endereço e a versão da marca).
export type Troca = { chave: string; aplicar: (html: string) => string } | null;
const trocadas = new Map<string, Corpo>();
function enviarTrocado(req: Request, res: Response, base: Corpo, t: NonNullable<Troca>): void {
  const chave = `${base.etag}|${t.chave}`;
  let c = trocadas.get(chave);
  if (!c) {
    c = comprimir(t.aplicar(base.bruto.toString("utf8")), base.tipo);
    trocadas.set(chave, c);
    if (trocadas.size > 300) trocadas.delete(trocadas.keys().next().value!);
  }
  enviar(req, res, c, "no-cache");
}
/** A página do app; com a troca (a marca), o HTML trocado. Sem troca, a de sempre. */
export function servirPaginaComCabeca(arquivo: string, trocar: (req: Request) => Promise<Troca>): RequestHandler {
  const padrao = servirPagina(arquivo);
  return async (req, res, next) => {
    let t: Troca = null;
    try { t = await trocar(req); } catch { t = null; }
    if (!t) { padrao(req, res, next); return; }
    let v: Versao;
    try { v = versaoDe(arquivo); } catch (err) { next(err); return; }
    enviarTrocado(req, res, v.html, t);
  };
}
/** Um arquivo de texto da pasta (a proposta); com a troca, o HTML trocado. */
export function servirTextoComCabeca(arquivo: string, trocar: (req: Request) => Promise<Troca>): RequestHandler {
  const padrao = servirTexto(arquivo);
  return async (req, res, next) => {
    let t: Troca = null;
    try { t = await trocar(req); } catch { t = null; }
    if (!t) { padrao(req, res, next); return; }
    let corpo: Corpo | null;
    try { corpo = corpoDoTexto(arquivo); } catch (err) { next(err); return; }
    if (!corpo) { next(); return; }
    enviarTrocado(req, res, corpo, t);
  };
}

/** /assets/<hash>.js|css: o nome muda quando o conteúdo muda, então o navegador guarda por um ano. */
export function servirArquivoDaPagina(arquivo: string): RequestHandler {
  return (req, res, next) => {
    const nome = String(req.params.nome ?? "");
    let v: Versao;
    try { v = versaoDe(arquivo); } catch (err) { next(err); return; }
    const c = v.arquivos.get(nome) ?? anteriores.get(nome);
    if (!c) { res.status(404).end(); return; }
    enviar(req, res, c, "public, max-age=31536000, immutable");
  };
}

/** Monta a página na hora do arranque, para o primeiro visitante não esperar a compressão. */
export function prepararPagina(arquivo: string): void {
  try { versaoDe(arquivo); } catch { /* sem index.html: o aviso do app.ts já cobre */ }
}

// ── Os outros arquivos de texto da pasta pública (landing, CSS, sw.js...) ──
const TIPOS: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8",
};
const textos = new Map<string, { mtimeMs: number; tamanho: number; corpo: Corpo }>();

// O arquivo de texto, comprimido, do cache enquanto não mudar. null = não existe.
function corpoDoTexto(arq: string): Corpo | null {
  const tipo = TIPOS[path.extname(arq).toLowerCase()];
  if (!tipo) return null;
  let st;
  try { st = statSync(arq); } catch { return null; }
  if (!st.isFile()) return null;
  let item = textos.get(arq);
  if (!item || item.mtimeMs !== st.mtimeMs || item.tamanho !== st.size) {
    item = { mtimeMs: st.mtimeMs, tamanho: st.size, corpo: comprimir(readFileSync(arq), tipo) };
    textos.set(arq, item);
  }
  return item.corpo;
}

/**
 * Arquivos de texto da pasta pública, comprimidos e com ETag. O resto (imagens,
 * fontes) segue para o express.static. Nada fora da pasta pública é servido, e
 * arquivo "escondido" (começando com ponto) também não — fora o .well-known,
 * que é onde o Android confere que o app é deste domínio (assetlinks.json).
 */
export function servirTextosDaPasta(pasta: string): RequestHandler {
  const raiz = path.resolve(pasta);
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") { next(); return; }
    let caminho: string;
    try { caminho = decodeURIComponent(req.path); } catch { next(); return; }
    const normal = path.posix.normalize("/" + caminho);
    if (normal.split("/").some((p) => p.startsWith(".") && p !== ".well-known")) { next(); return; }
    const arq = path.resolve(raiz, "." + normal);
    if (!arq.startsWith(raiz + path.sep)) { next(); return; }
    let corpo: Corpo | null;
    try { corpo = corpoDoTexto(arq); } catch (err) { next(err); return; }
    if (!corpo) { next(); return; }
    enviar(req, res, corpo, "no-cache");
  };
}

/** Um arquivo de texto da pasta pública numa rota com outro nome (/landing → landing.html). */
export function servirTexto(arquivo: string): RequestHandler {
  return (req, res, next) => {
    let corpo: Corpo | null;
    try { corpo = corpoDoTexto(arquivo); } catch (err) { next(err); return; }
    if (!corpo) { next(); return; }
    enviar(req, res, corpo, "no-cache");
  };
}

// ── As respostas JSON da API ────────────────────────────────────────────────
/** Abaixo disto não compensa: o cabeçalho e o tempo de comprimir custam mais. */
const MINIMO_JSON = 1400;

/**
 * Comprime o res.json() das rotas da API quando a resposta é grande (listas de
 * negócios, contatos, histórico). Sem dependência nova: o zlib do Node, fora da
 * thread principal. Qualquer falha cai na resposta normal, sem compressão.
 */
export function comprimirJson(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const jsonOriginal = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) return jsonOriginal(body);
      const enc = escolherCodificacao(req.headers["accept-encoding"]);
      let texto: string | undefined;
      try { texto = JSON.stringify(body); } catch { return jsonOriginal(body); }
      if (!enc || texto === undefined || Buffer.byteLength(texto) < MINIMO_JSON || req.method === "HEAD") return jsonOriginal(body);
      const tipo = res.getHeader("Content-Type");
      if (tipo && !tipoComprimivel(String(tipo))) return jsonOriginal(body);
      const bruto = Buffer.from(texto, "utf8");
      // A mesma ETag fraca que o Express daria à resposta sem compressão: uma
      // lista que não mudou continua voltando como 304, sem corpo nenhum.
      if (res.statusCode >= 200 && res.statusCode < 300 && !res.getHeader("ETag")) {
        res.setHeader("ETag", `W/"${bruto.length.toString(16)}-${createHash("sha1").update(bruto).digest("base64").slice(0, 27)}"`);
        if (req.fresh) { res.status(304).end(); return res; }
      }
      const pronto = (err: Error | null, corpo?: Buffer) => {
        if (err || !corpo || res.headersSent) { if (!res.headersSent) jsonOriginal(body); return; }
        if (!tipo) res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", enc);
        res.vary("Accept-Encoding");
        res.setHeader("Content-Length", String(corpo.length));
        res.end(corpo);
      };
      if (enc === "br") brotliCompress(bruto, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 4, [zlibConst.BROTLI_PARAM_SIZE_HINT]: bruto.length } }, pronto);
      else gzip(bruto, { level: 6 }, pronto);
      return res;
    }) as Response["json"];
    next();
  };
}
