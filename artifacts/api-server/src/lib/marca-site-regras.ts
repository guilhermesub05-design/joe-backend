// ─────────────────────────────────────────────────────────────────────────────
// melhorias-86: copiar o tema do site da empresa — regras puras, sem rede.
//
// A diretoria cola o endereço do site oficial; o servidor lê a página e as folhas de estilo (lib/marca-site.ts) e
// estas regras escolhem as 4 cores da marca: a principal (as variáveis "primary/brand" do CSS, os botões, o
// theme-color, a cor viva mais usada), a de destaque (a segunda cor viva, de outro tom), e o fundo e os cartões do
// tema escuro (o fundo do site, se ele já for escuro; senão, um escuro tirado da principal). Também acha o ícone e a
// logo, que a tela oferece para usar.
// ─────────────────────────────────────────────────────────────────────────────
import { lerCor, luminancia, misturar } from "./marca-regras.ts";

export type CoresDoSite = { primaria: string; destaque: string; fundo: string; cartao: string };
export type DeOnde = Record<keyof CoresDoSite, string>;

// ── O endereço ───────────────────────────────────────────────────────────────
const NAO_PUBLICOS = /(^|\.)(localhost|local|lan|internal|intranet|home|corp|test|example|invalid|onion|arpa)$/;

/** O endereço colado ("suaempresa.com.br", "https://www.suaempresa.com.br/sobre") → a URL, ou o motivo de não servir. */
export function lerUrlDoSite(v: unknown, o: { local?: boolean } = {}): { url: URL } | { erro: string } {
  let s = String(v ?? "").trim();
  if (!s) return { erro: "Cole o endereço do site da empresa, como www.suaempresa.com.br." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { return { erro: "Esse endereço não parece um site. Confira e tente de novo." }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { erro: "Use um endereço que comece com http ou https." };
  if (u.username || u.password) return { erro: "Use o endereço do site sem usuário e senha." };
  const host = u.hostname.toLowerCase();
  const local = !!o.local && (host === "localhost" || host === "127.0.0.1"); // só nos testes
  if (!local) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host.startsWith("[")) return { erro: "Use o endereço do site (como www.suaempresa.com.br), não um número de IP." };
    if (!host.includes(".") || NAO_PUBLICOS.test(host)) return { erro: "Esse endereço não é de um site público." };
    if (u.port && u.port !== "80" && u.port !== "443") return { erro: "Use o endereço normal do site, sem número de porta." };
  }
  u.hash = "";
  return { url: u };
}

// ── As cores no texto do CSS ───────────────────────────────────────────────────
type Rgb = [number, number, number];
const doHex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const paraHex = (c: Rgb) => "#" + c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("").toUpperCase();

function hslParaRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** Uma cor do CSS (#abc, #aabbcc, #aabbccff, rgb(), rgba(), hsl(), hsla()) em "#AABBCC". Transparente demais: null. */
export function corDoCss(v: string): string | null {
  const s = v.trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (m) {
    const x = m[1]!;
    if (x.length === 4 || x.length === 8) {
      const alfa = x.length === 4 ? parseInt(x[3]! + x[3]!, 16) : parseInt(x.slice(6, 8), 16);
      if (alfa < 153) return null;
      return lerCor(x.length === 4 ? x.slice(0, 3) : x.slice(0, 6));
    }
    return lerCor(x);
  }
  m = s.match(/^rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/);
  if (m) {
    const alfa = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (!(alfa >= 0.6)) return null;
    return paraHex([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  m = s.match(/^hsla?\(\s*([\d.]+)(?:deg)?(?:\s*,\s*|\s+)([\d.]+)%(?:\s*,\s*|\s+)([\d.]+)%(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/);
  if (m) {
    const alfa = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (!(alfa >= 0.6)) return null;
    return paraHex(hslParaRgb(Number(m[1]) % 360, Math.min(1, Number(m[2]) / 100), Math.min(1, Number(m[3]) / 100)));
  }
  return null;
}

const TOKEN_DE_COR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\([^)]{5,40}\)|hsla?\([^)]{5,40}\)/gi;

/** As cores do texto, com quantas vezes cada uma aparece. */
export function coresNoTexto(css: string): Map<string, number> {
  const conta = new Map<string, number>();
  for (const t of css.match(TOKEN_DE_COR) ?? []) {
    const c = corDoCss(t);
    if (c) conta.set(c, (conta.get(c) ?? 0) + 1);
  }
  return conta;
}

/** Tom (0–360), saturação e luz (0–1) da cor. */
export function hsl(hex: string): { h: number; s: number; l: number } {
  const [r, g, b] = doHex(hex).map((x) => x / 255) as Rgb;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}
/** Cor de marca: com cor de verdade (nem cinza, nem quase branco, nem quase preto). */
export const viva = (hex: string): boolean => { const c = hsl(hex); return c.s >= 0.3 && c.l >= 0.15 && c.l <= 0.85; };
const distanciaDeTom = (a: string, b: string): number => { const d = Math.abs(hsl(a).h - hsl(b).h); return Math.min(d, 360 - d); };

// ── As pistas da página ────────────────────────────────────────────────────────
export type Pistas = { themeColor: string | null; estilos: string[]; folhas: string[]; icones: string[]; logos: string[] };

const atributo = (tag: string, nome: string): string | null => {
  const m = tag.match(new RegExp(`\\s${nome}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
};
/** A imagem embutida na página (data:image/...;base64), aceita como logo ou ícone. */
const embutida = (href: string | null): string | null =>
  href && /^data:image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(href) ? href : null;
const absoluto = (href: string | null, base: string): string | null => {
  if (!href || /^(data|javascript|mailto|tel):/i.test(href)) return null;
  try { const u = new URL(href, base); return u.protocol === "http:" || u.protocol === "https:" ? u.href : null; } catch { return null; }
};

/** O que a página diz da marca: o theme-color, o CSS dela, as folhas de estilo, os ícones e as logos. */
export function pistasDoHtml(html: string, endereco: string): Pistas {
  const h = html.slice(0, 4_000_000);
  const baseTag = h.match(/<base\s[^>]*>/i)?.[0];
  const base = absoluto(baseTag ? atributo(baseTag, "href") : null, endereco) ?? endereco;
  let themeColor: string | null = null;
  for (const tag of h.match(/<meta\s[^>]*>/gi) ?? []) {
    const nome = (atributo(tag, "name") ?? "").toLowerCase();
    if (nome === "theme-color" || nome === "msapplication-tilecolor") themeColor ??= corDoCss(atributo(tag, "content") ?? "");
  }
  const estilos = [...h.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]!.slice(0, 400_000));
  // Os style="" dos elementos também contam (muitos sites põem a cor do botão ali).
  estilos.push((h.match(/\sstyle\s*=\s*"[^"]*"/gi) ?? []).join(";").slice(0, 200_000));
  const folhas: string[] = [], iconesComPeso: { href: string; peso: number }[] = [], logos: string[] = [];
  for (const tag of h.match(/<link\s[^>]*>/gi) ?? []) {
    const rel = (atributo(tag, "rel") ?? "").toLowerCase(), cru = atributo(tag, "href");
    const href = absoluto(cru, base) ?? (/\b(apple-touch-icon|icon)\b/.test(rel) ? embutida(cru) : null);
    if (!href) continue;
    if (/\bstylesheet\b/.test(rel) && !/\bprint\b/.test((atributo(tag, "media") ?? "").toLowerCase())) folhas.push(href);
    else if (/\b(apple-touch-icon|icon)\b/.test(rel)) {
      const tam = Number((atributo(tag, "sizes") ?? "").split("x")[0]) || 0;
      const peso = (rel.includes("apple-touch-icon") ? 1000 : 0) + (/\.svg(\?|$)/i.test(href) ? 600 : 0) + Math.min(tam, 512) - (/\.ico(\?|$)/i.test(href) ? 300 : 0);
      iconesComPeso.push({ href, peso });
    }
  }
  for (const tag of h.match(/<img\s[^>]*>/gi) ?? []) {
    const fonteCrua = atributo(tag, "src") ?? "";
    const marcas = [atributo(tag, "class"), atributo(tag, "id"), atributo(tag, "alt"), fonteCrua.startsWith("data:") ? "" : fonteCrua].join(" ").toLowerCase();
    if (!/logo|logomarca|marca/.test(marcas)) continue;
    const fonte = atributo(tag, "src") ?? atributo(tag, "data-src");
    const src = absoluto(fonte, base) ?? embutida(fonte);
    if (src && !logos.includes(src)) logos.push(src);
  }
  const og = (h.match(/<meta\s[^>]*property\s*=\s*["']og:logo["'][^>]*>/i) ?? [])[0];
  const ogLogo = og ? absoluto(atributo(og, "content"), base) : null;
  if (ogLogo && !logos.includes(ogLogo)) logos.push(ogLogo);
  const icones = iconesComPeso.sort((a, b) => b.peso - a.peso).map((x) => x.href);
  if (!icones.length) icones.push(new URL("/favicon.ico", base).href);
  return { themeColor, estilos, folhas: [...new Set(folhas)].slice(0, 8), icones: [...new Set(icones)].slice(0, 4), logos: logos.slice(0, 4) };
}

// ── O que o CSS diz da marca ───────────────────────────────────────────────────
// melhorias-88: tudo aqui lê o CSS numa passada só. A regex antiga das regras voltava atrás em cada trecho longo sem
// chaves (uma imagem embutida em base64, comum em site feito num construtor) e ficava quadrática: um site travou o
// servidor por um minuto inteiro.

/** O CSS sem os comentários (um comentário sem fim corta o resto). */
export function semComentarios(css: string): string {
  const partes: string[] = [];
  let i = 0;
  for (;;) {
    const a = css.indexOf("/*", i);
    if (a < 0) { partes.push(css.slice(i)); break; }
    partes.push(css.slice(i, a));
    const f = css.indexOf("*/", a + 2);
    if (f < 0) break;
    i = f + 2;
  }
  return partes.join("");
}

/** As regras do CSS, [seletor, corpo]. Entra nos blocos que têm regras dentro (@media, @supports). */
export function* regrasDoCss(css: string): Generator<[string, string]> {
  const s = semComentarios(css);
  let inicio = 0, ab = s.indexOf("{");
  while (ab >= 0) {
    const fe = s.indexOf("}", ab + 1);
    if (fe < 0) return;
    const prox = s.indexOf("{", ab + 1);
    const cru = s.slice(inicio, ab);
    const seletor = cru.slice(Math.max(cru.lastIndexOf("}"), cru.lastIndexOf(";")) + 1).trim();
    if (prox >= 0 && prox < fe) { inicio = ab + 1; ab = prox; continue; }
    if (seletor && seletor.length <= 2000) yield [seletor, s.slice(ab + 1, fe)];
    inicio = fe + 1; ab = prox;
  }
}

/** Para ler as cores: sem as imagens e as fontes embutidas (data:…;base64,…) e com um teto de tamanho. */
export const TETO_DO_CSS = 3_000_000;
export function limparCss(css: string): string {
  return css.replace(/data:[\w.+\/-]{0,80}(?:;[\w=.-]{1,40}){0,3};base64,[A-Za-z0-9+\/=\s]*/gi, "data:,").slice(0, TETO_DO_CSS);
}

const valorDe = (corpo: string, propriedade: RegExp): string[] => [...corpo.matchAll(propriedade)].map((m) => m[1]!.trim());

/** As variáveis de cor com nome de marca (--primary, --brand-color, --cor-principal, --accent…). */
export function variaveisDaMarca(css: string): { primaria: string[]; destaque: string[]; fundo: string[] } {
  const v = { primaria: [] as string[], destaque: [] as string[], fundo: [] as string[] };
  const valores = new Map<string, string>();
  for (const m of css.matchAll(/--([\w-]{1,60})\s*:\s*([^;}{]{1,80})/g)) valores.set(m[1]!.toLowerCase(), m[2]!.trim());
  const resolver = (x: string, n = 0): string | null => {
    const r = x.match(/^var\(\s*--([\w-]+)\s*(?:,\s*([^)]+))?\)$/i);
    if (!r) return corDoCss(x.split(/\s+!important/)[0]!);
    if (n > 4) return null;
    const alvo = valores.get(r[1]!.toLowerCase());
    return alvo ? resolver(alvo, n + 1) : r[2] ? resolver(r[2], n + 1) : null;
  };
  for (const [nome, valor] of valores) {
    if (/(^|-)(text|foreground|fg|border|shadow|muted|gray|grey|cinza|white|black|branco|preto|light|dark|hover|active|focus|disabled)(-|$)/.test(nome)) continue;
    const c = resolver(valor);
    if (!c) continue;
    if (/(primary|primaria|brand|marca|main|principal|theme)/.test(nome)) v.primaria.push(c);
    else if (/(accent|secondary|secundaria|destaque|highlight)/.test(nome)) v.destaque.push(c);
    else if (/(^|-)(background|bg|fundo|body)(-|$)/.test(nome)) v.fundo.push(c);
  }
  return v;
}

/** O fundo da página (html, body). */
export function fundoDaPagina(css: string): string | null {
  for (const [seletor, corpo] of regrasDoCss(css)) {
    if (!/(^|[\s,>])(html|body)\s*(,|$)/i.test(seletor)) continue;
    for (const val of valorDe(corpo, /background(?:-color)?\s*:\s*([^;]+)/gi)) {
      const c = corDoCss(val.split(/\s+/).find((p) => corDoCss(p)) ?? val);
      if (c) return c;
    }
  }
  return null;
}

/** As cores dos botões (button, .btn, .button, o botão do WordPress, o submit). */
export function coresDosBotoes(css: string): string[] {
  const achadas: string[] = [];
  for (const [seletor, corpo] of regrasDoCss(css)) {
    if (!/(^|[\s,.#>])(button|btn|wp-block-button__link|elementor-button|\[type=["']?submit)/i.test(seletor)) continue;
    if (/:(hover|focus|active|disabled)|\.(secondary|outline|ghost|link|light|white)/i.test(seletor)) continue;
    for (const val of valorDe(corpo, /background(?:-color)?\s*:\s*([^;]+)/gi)) {
      const c = corDoCss(val.replace(/\s*!important/i, "").trim());
      if (c) achadas.push(c);
    }
  }
  return achadas;
}

// ── A escolha ─────────────────────────────────────────────────────────────────
// melhorias-89: as cores das redes sociais (o botão do WhatsApp, os ícones do Instagram, do Facebook…) estão em quase
// todo site e não são da marca: o verde do WhatsApp virava a cor de destaque.
const DAS_REDES = new Set(["#25D366", "#128C7E", "#075E54", "#34B7F1", "#1877F2", "#4267B2", "#3B5998", "#E1306C", "#C13584",
  "#833AB4", "#F77737", "#FCAF45", "#FD1D1D", "#405DE6", "#5851DB", "#1DA1F2", "#0A66C2", "#0077B5", "#FE2C55", "#25F4EE",
  "#FF0000", "#4285F4", "#34A853", "#FBBC05", "#EA4335", "#00AFF0", "#E60023", "#1ED760", "#1DB954"]);
export const daMarca = (c: string): boolean => !DAS_REDES.has(c.toUpperCase());
/** As 4 cores da marca a partir do que o site mostra. null: o site não tem cor de marca que dê para usar. */
export function escolherCores(p: { themeColor: string | null; css: string }): { cores: CoresDoSite; deOnde: DeOnde } | null {
  const css = limparCss(p.css);
  const v = variaveisDaMarca(css);
  const vars = { primaria: v.primaria.filter(daMarca), destaque: v.destaque.filter(daMarca), fundo: v.fundo };
  const botoes = coresDosBotoes(css).filter(daMarca), freq = coresNoTexto(css);
  const ranking = [...freq.entries()].filter(([c]) => viva(c) && daMarca(c)).sort((a, b) => b[1] - a[1]).map(([c]) => c);
  const deOnde = {} as DeOnde;

  const escolhas: [string | undefined, string][] = [
    [vars.primaria.find(viva), "a cor principal do CSS do site"],
    [botoes.find(viva), "os botões do site"],
    [p.themeColor && viva(p.themeColor) ? p.themeColor : undefined, "a cor do navegador no celular (theme-color)"],
    [ranking[0], "a cor viva mais usada no site"],
  ];
  const [primaria, origem] = escolhas.find(([c]) => !!c) ?? [undefined, ""];
  if (!primaria) return null;
  deOnde.primaria = origem;

  let destaque = vars.destaque.find((c) => viva(c) && distanciaDeTom(c, primaria) >= 25);
  deOnde.destaque = "a cor de destaque do CSS do site";
  if (!destaque) { destaque = ranking.find((c) => c !== primaria && distanciaDeTom(c, primaria) >= 30); deOnde.destaque = "a segunda cor viva do site"; }
  if (!destaque) { destaque = misturar(primaria, 0.35); deOnde.destaque = "um tom mais claro da principal"; }

  const fundoDoSite = fundoDaPagina(css) ?? vars.fundo[0] ?? null;
  let fundo: string;
  if (fundoDoSite && luminancia(fundoDoSite) < 0.04) { fundo = fundoDoSite; deOnde.fundo = "o fundo do site"; }
  else { fundo = misturar(primaria, -0.9); deOnde.fundo = "um escuro tirado da principal (o site é claro)"; }
  const cartao = misturar(fundo, 0.07);
  deOnde.cartao = "um tom acima do fundo";
  return { cores: { primaria, destaque, fundo, cartao }, deOnde };
}
