// ─────────────────────────────────────────────────────────────────────────────
// A página do app, servida rápido — as regras, puras
//
// O index.html tem 1 MB, quase tudo JavaScript e CSS escritos dentro dele. Ia
// inteiro, sem compressão e com "no-store", em TODA abertura do app: o
// navegador não podia guardar nada, nem o código que não mudou desde ontem.
//
// O arquivo continua um só, do jeito que é editado. Quem o fatia é o servidor,
// na hora de servir: os <script> e <style> grandes viram arquivos à parte com
// o hash do conteúdo no nome (/assets/<hash>.js), que o navegador guarda por
// um ano — se o conteúdo muda, o nome muda junto. A página em si fica pequena
// e é revalidada a cada abertura (304 quando nada mudou). E tudo vai
// comprimido (brotli ou gzip).
//
// Aqui só o recorte do HTML e a escolha da compressão, testados sem servidor.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";

/** Abaixo disto o bloco fica no HTML: um pedido a mais custa mais que os bytes. */
export const MINIMO_PARA_ARQUIVO = 1024;

export type ArquivoDaPagina = { nome: string; tipo: "js" | "css"; conteudo: string };

const nomeDe = (conteudo: string, ext: string) =>
  `${createHash("sha256").update(conteudo).digest("hex").slice(0, 16)}.${ext}`;

// Os atributos de uma tag de abertura: nome → valor (vazio quando não tem valor).
function lerAtributos(trecho: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const m of trecho.matchAll(re)) out.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

// Script clássico escrito dentro do HTML, que pode virar arquivo sem mudar de
// comportamento: sem src, sem id (alguém pode procurá-lo pelo id), e do tipo
// JavaScript comum. Módulos, JSON e modelos ficam onde estão.
function scriptQueVira(attrs: Map<string, string>): boolean {
  if (attrs.has("src") || attrs.has("id")) return false;
  const tipo = (attrs.get("type") ?? "").trim().toLowerCase();
  return tipo === "" || tipo === "text/javascript" || tipo === "application/javascript";
}
function estiloQueVira(attrs: Map<string, string>): boolean {
  if (attrs.has("id")) return false;
  const tipo = (attrs.get("type") ?? "").trim().toLowerCase();
  return tipo === "" || tipo === "text/css";
}
const escaparAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
// Os atributos que acompanham o arquivo novo. async e defer saem: num script
// escrito no HTML eles não fazem nada, e num script com src mudariam a ordem.
function atributosRestantes(attrs: Map<string, string>, tirar: string[]): string {
  let s = "";
  for (const [k, v] of attrs) if (!tirar.includes(k)) s += v === "" ? ` ${k}` : ` ${k}="${escaparAttr(v)}"`;
  return s;
}

// O fim de uma tag comum (<div ...>), pulando o que está entre aspas: um "<"
// dentro de um atributo não é tag.
function fimDaTag(html: string, i: number): number {
  let aspas: string | null = null;
  for (let j = i + 1; j < html.length; j++) {
    const c = html[j]!;
    if (aspas) { if (c === aspas) aspas = null; continue; }
    if (c === '"' || c === "'") aspas = c;
    else if (c === ">") return j + 1;
  }
  return html.length;
}

/**
 * Recorta o HTML: os <script> e <style> grandes saem para arquivos, no lugar
 * exato onde estavam (a ordem de execução não muda). Comentários HTML e o
 * conteúdo de <textarea>/<title> são copiados como estão.
 */
export function fatiarPagina(html: string, minimo = MINIMO_PARA_ARQUIVO): { html: string; arquivos: ArquivoDaPagina[] } {
  const arquivos: ArquivoDaPagina[] = [];
  const vistos = new Set<string>();
  const abre = /<(script|style|textarea|title)\b([^>]*)>/iy;
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    i = lt;
    if (html.startsWith("<!--", i)) {
      const fim = html.indexOf("-->", i + 4);
      const f = fim < 0 ? html.length : fim + 3;
      out += html.slice(i, f);
      i = f;
      continue;
    }
    abre.lastIndex = i;
    const m = abre.exec(html);
    if (!m) {
      // Uma tag qualquer (ou um "<" solto): copia inteira, aspas incluídas.
      const f = /^<[!/a-zA-Z]/.test(html.slice(i, i + 2)) ? fimDaTag(html, i) : i + 1;
      out += html.slice(i, f);
      i = f;
      continue;
    }
    const tag = m[1]!.toLowerCase();
    const inicioConteudo = i + m[0].length;
    const fecha = new RegExp(`</${tag}\\s*>`, "ig");
    fecha.lastIndex = inicioConteudo;
    const fm = fecha.exec(html);
    const fimConteudo = fm ? fm.index : html.length;
    const fimTag = fm ? fm.index + fm[0].length : html.length;
    const conteudo = html.slice(inicioConteudo, fimConteudo);
    const attrs = lerAtributos(m[2] ?? "");

    if (tag === "script" && scriptQueVira(attrs) && conteudo.length >= minimo) {
      const nome = nomeDe(conteudo, "js");
      if (!vistos.has(nome)) { vistos.add(nome); arquivos.push({ nome, tipo: "js", conteudo }); }
      out += `<script src="/assets/${nome}"${atributosRestantes(attrs, ["type", "async", "defer"])}></script>`;
    } else if (tag === "style" && estiloQueVira(attrs) && conteudo.length >= minimo) {
      const nome = nomeDe(conteudo, "css");
      if (!vistos.has(nome)) { vistos.add(nome); arquivos.push({ nome, tipo: "css", conteudo }); }
      out += `<link rel="stylesheet" href="/assets/${nome}"${atributosRestantes(attrs, ["type", "rel", "href"])}>`;
    } else {
      out += html.slice(i, fimTag);
    }
    i = fimTag;
  }
  return { html: out, arquivos };
}

export type Codificacao = "br" | "gzip";

/** A compressão que o navegador aceita: brotli, senão gzip, senão nenhuma. */
export function escolherCodificacao(acceptEncoding: string | string[] | undefined): Codificacao | null {
  const bruto = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding ?? "";
  const q = new Map<string, number>();
  for (const parte of bruto.split(",")) {
    const [nome, ...params] = parte.trim().toLowerCase().split(";");
    if (!nome) continue;
    let valor = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/);
      if (m) valor = Number(m[1]);
    }
    q.set(nome, Number.isFinite(valor) ? valor : 0);
  }
  const aceita = (n: string) => (q.get(n) ?? (q.has("*") ? q.get("*")! : 0)) > 0;
  if (aceita("br")) return "br";
  if (aceita("gzip")) return "gzip";
  return null;
}

/** O If-None-Match bate com esta ETag (comparação fraca, como manda o HTTP para GET)? */
export function etagBate(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const limpa = (e: string) => e.trim().replace(/^W\//, "");
  if (ifNoneMatch.trim() === "*") return true;
  return ifNoneMatch.split(",").some((e) => limpa(e) === limpa(etag));
}

/** Vale comprimir este tipo de conteúdo? (imagens e fontes já vêm comprimidas). */
export function tipoComprimivel(contentType: string | undefined): boolean {
  const t = (contentType ?? "").toLowerCase();
  return /^(text\/|application\/(json|javascript|xml|manifest\+json|ld\+json)|image\/svg\+xml)/.test(t);
}
