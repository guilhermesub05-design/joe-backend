// ─────────────────────────────────────────────────────────────────────────────
// melhorias-83: a marca própria antes do login (White-Label, etapa 2) — regras puras, sem banco.
//
// O endereço de entrada da empresa (joeapp.com.br/e/<endereço> → /login?marca=<endereço>) chega ao navegador já com
// a marca: o servidor troca, no HTML, o título, o ícone, a cor da barra do celular, a logo e o nome da tela de
// entrar, e põe as cores e o card do link (og:title, og:description, og:image) — o WhatsApp, que não roda
// JavaScript, mostra a logo e o nome da empresa. Nada do JOE aparece nem por um instante. A proposta enviada pelo
// link (/proposta/<token>) ganha o mesmo card.
// ─────────────────────────────────────────────────────────────────────────────
import type { CoresDaMarca } from "./marca-regras";

export type MarcaPublica = {
  endereco: string;
  nome: string;
  agente: string | null;
  cores: CoresDaMarca;
  tokens: Record<string, string>;
  ogDescricao: string | null;
  /** melhorias-92: a logo do menu redonda (o padrão) ou quadrada, como a empresa escolheu. */
  logoRedonda?: boolean;
  versao: number;
  imagens: { logo_clara: boolean; logo_escura: boolean; favicon: boolean };
};

export const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function urlDaImagemPublica(base: string, m: MarcaPublica, tipo: "logo_clara" | "logo_escura" | "favicon"): string {
  return `${base}/api/publico/marca/${encodeURIComponent(m.endereco)}/imagem/${tipo}?v=${m.versao}`;
}

/** A imagem do card: a quadrada (o ícone) primeiro — é a que o WhatsApp mostra melhor —, depois as logos. */
export function imagemDoCard(base: string, m: MarcaPublica): string | null {
  if (!m.endereco) return null; // sem endereço, as imagens não têm caminho aberto
  if (m.imagens.favicon) return urlDaImagemPublica(base, m, "favicon");
  if (m.imagens.logo_escura) return urlDaImagemPublica(base, m, "logo_escura");
  if (m.imagens.logo_clara) return urlDaImagemPublica(base, m, "logo_clara");
  return null;
}

function cardDoLink(o: { titulo: string; descricao: string; imagem: string | null; url: string; site: string }): string {
  return [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(o.site)}">`,
    `<meta property="og:title" content="${esc(o.titulo)}">`,
    `<meta property="og:description" content="${esc(o.descricao)}">`,
    `<meta property="og:url" content="${esc(o.url)}">`,
    o.imagem ? `<meta property="og:image" content="${esc(o.imagem)}">` : "",
    `<meta name="twitter:card" content="summary">`,
    `<meta name="description" content="${esc(o.descricao)}">`,
  ].filter(Boolean).join("");
}

/** Tira do HTML o que já era card (og:, twitter:, description), para não haver dois. */
function semCardAntigo(html: string): string {
  return html.replace(/<meta\s+(?:property="og:[^"]*"|name="twitter:[^"]*"|name="description")[^>]*>\s*/gi, "");
}

function trocarIcones(html: string, url: string | null): string {
  if (!url) return html;
  return html
    .replace(/<link\s+rel="icon"[^>]*>/i, `<link rel="icon" href="${esc(url)}">`)
    .replace(/<link\s+rel="apple-touch-icon"[^>]*>/i, `<link rel="apple-touch-icon" href="${esc(url)}">`);
}

const LOGO_DO_LOGIN = '<img src="joe-logo.png" alt="Joe" style="width:80%;height:80%;object-fit:contain">';
const NOME_DO_LOGIN = '<h1 class="brandmark" style="font-size:32px;margin:0;letter-spacing:.12em">JOE</h1>';
// melhorias-84: no endereço da própria empresa (subdomínio ou domínio próprio) só entra a equipe dela, então o app
// inteiro já sai com a marca: o menu, o botão do agente e as cores desde o primeiro quadro (o app confere depois).
const LOGO_DO_MENU = '<img src="joe-logo.png" alt="Joe" style="width:84%;height:84%;object-fit:contain">';
const NOME_DO_MENU = '<p class="brandmark" style="font-size:14px;margin:0;letter-spacing:.12em">JOE</p>';
const BOTAO_DO_AGENTE = '<button id="ai-fab" onclick="aiToggle()" style="display:none" title="Falar com o JOE"><img src="joe-logo.png" alt="JOE" /></button>';
const LOGO_DO_PAINEL = '<img src="joe-logo.png" alt="JOE" style="width:70%;height:70%;object-fit:contain">';

export type OpcoesDaEntrada = {
  /** Para onde a pessoa volta ao sair do app. Padrão: /login?marca=<endereço>. */
  entrada?: string;
  /** O endereço do card do link. Padrão: <base>/e/<endereço>. */
  link?: string;
  /** O endereço é da empresa (só a equipe dela entra): o app inteiro sai com a marca. */
  appInteiro?: boolean;
};

/** Os comentários do <head> saem (um deles fala do JOE); o que está dentro de <script> e <style> fica como está. */
function semComentariosNoCabecalho(h: string): string {
  const fim = h.indexOf("</head>");
  if (fim < 0) return h;
  return h.slice(0, fim).replace(/(<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>)|<!--[\s\S]*?-->/gi, (_x, bloco?: string) => bloco ?? "") + h.slice(fim);
}

/** O "app instalado" (Adicionar à tela inicial) com o nome, o ícone e as cores da empresa. */
export function manifestoDaMarca(m: MarcaPublica, inicio: string): Record<string, unknown> {
  const img = (t: "favicon" | "logo_escura" | "logo_clara") => `/api/publico/marca/${encodeURIComponent(m.endereco)}/imagem/${t}?v=${m.versao}`;
  const tipo = m.imagens.favicon ? "favicon" : m.imagens.logo_escura ? "logo_escura" : m.imagens.logo_clara ? "logo_clara" : null;
  const fundo = m.tokens["--marca-fundo"] ?? "#0a0a0a";
  return {
    name: m.nome, short_name: m.nome.slice(0, 24), description: m.ogDescricao || `Portal da ${m.nome}.`,
    id: inicio, start_url: inicio, scope: "/", display: "standalone", orientation: "portrait", lang: "pt-BR",
    background_color: fundo, theme_color: fundo,
    icons: tipo
      ? [{ src: img(tipo), sizes: "192x192", purpose: "any" }, { src: img(tipo), sizes: "512x512", purpose: "any" }]
      : [{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }],
  };
}

/** A página do app (index.html) aberta pelo endereço de entrada da empresa. */
export function paginaDeEntradaComMarca(html: string, m: MarcaPublica, base: string, o: OpcoesDaEntrada = {}): string {
  // Na página, as imagens vão pelo caminho (/api/publico/...): valem em qualquer endereço que abriu a página. Só o card
  // do link (og:image) leva o endereço inteiro, porque o WhatsApp lê de fora.
  const icone = m.imagens.favicon ? urlDaImagemPublica("", m, "favicon") : m.imagens.logo_clara ? urlDaImagemPublica("", m, "logo_clara") : null;
  const t = m.tokens;
  const vars = Object.entries(t).map(([k, v]) => `${k}:${v}`).join(";");
  const estilo = `<style id="tenant-brand-tokens">:root{${vars}}`
    + `#login-screen{background:radial-gradient(ellipse 120% 90% at 50% -10%,var(--marca-cartao) 0%,var(--marca-fundo) 70%)!important}`
    + `#login-screen .btn-p{background:var(--marca-primaria)!important;color:var(--marca-sobre-primaria)!important}`
    + `#login-screen a,#login-screen .login-esqueci{color:var(--marca-primaria)!important}`
    + `#login-screen .inp:focus{border-color:var(--marca-primaria)!important;box-shadow:0 0 0 3px var(--marca-primaria-suave)!important}`
    + `#login-screen .btn-p{box-shadow:0 3px 0 var(--marca-primaria-hover)!important}#login-screen input[type=checkbox]{accent-color:var(--marca-primaria)!important}`
    + `#login-screen div[style*="#0f2327"]{background:var(--marca-cartao)!important;border-color:var(--marca-primaria-borda)!important;box-shadow:0 12px 30px var(--marca-primaria-suave)!important}`
    + `#login-screen p[style*="#8fd3de"]{color:var(--marca-primaria)!important}`
    + `#login-screen .card{background:var(--marca-cartao)!important}`
    // A tela de entrar da empresa não vende o JOE: sem "Criar conta grátis", demonstração e planos.
    + `#login-screen .login-ou,#login-screen #login-criar-conta,#login-screen .login-criar-nota,#login-screen .dmo-login,#login-planos{display:none!important}`
    + `</style>`;
  const entrada = o.entrada ?? `/login?marca=${encodeURIComponent(m.endereco)}`;
  const dados = JSON.stringify({ endereco: m.endereco, nome: m.nome, agente: m.agente, url: entrada }).replace(/</g, "\\u003c");
  const card = cardDoLink({
    titulo: m.nome, site: m.nome, descricao: m.ogDescricao || `Acesse o portal da ${m.nome}.`,
    imagem: imagemDoCard(base, m), url: o.link ?? `${base}/e/${encodeURIComponent(m.endereco)}`,
  });
  let h = semComentariosNoCabecalho(semCardAntigo(html))
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(m.nome)}</title>`)
    .replace(/<meta\s+name="apple-mobile-web-app-title"[^>]*>/i, `<meta name="apple-mobile-web-app-title" content="${esc(m.nome)}">`)
    .replace(/<link\s+rel="manifest"[^>]*>/i, `<link rel="manifest" href="/api/publico/marca/${encodeURIComponent(m.endereco)}/manifest.webmanifest">`)
    .replace(/<meta\s+name="theme-color"[^>]*>/i, `<meta name="theme-color" content="${esc(t["--marca-fundo"] ?? "#05070D")}">`);
  h = trocarIcones(h, icone);
  if (m.imagens.logo_clara) h = h.replace(LOGO_DO_LOGIN, `<img src="${esc(urlDaImagemPublica("", m, "logo_clara"))}" alt="${esc(m.nome)}" style="width:80%;height:80%;object-fit:contain">`);
  h = h.replace(NOME_DO_LOGIN, `<h1 class="brandmark" style="font-size:28px;margin:0;letter-spacing:.06em">${esc(m.nome)}</h1>`);
  if (o.appInteiro) {
    const logo = m.imagens.logo_clara ? esc(urlDaImagemPublica("", m, "logo_clara")) : null;
    h = h.replace("<body>", `<body class="marca-ativa${logo ? " marca-com-logo" : ""}${logo && m.logoRedonda !== false ? " marca-logo-redonda" : ""}" data-marca-servidor="1">`)
      .replace(NOME_DO_MENU, `<p class="brandmark" data-marca-servidor="1" style="font-size:14px;margin:0;letter-spacing:.06em">${esc(m.nome)}</p>`);
    if (logo) {
      h = h.replace(LOGO_DO_MENU, `<img src="${logo}" alt="${esc(m.nome)}" data-marca-servidor="1" style="width:84%;height:84%;object-fit:contain">`)
        .replace(LOGO_DO_PAINEL, `<img src="${logo}" alt="${esc(m.nome)}" data-marca-servidor="1" style="width:70%;height:70%;object-fit:contain">`);
    }
    const titulo = m.agente ? `Falar com o ${m.agente}` : `Falar com a ${m.nome}`;
    h = h.replace(BOTAO_DO_AGENTE, `<button id="ai-fab" onclick="aiToggle()" style="display:none" title="${esc(titulo)}">${logo ? `<img src="${logo}" alt="${esc(m.nome)}" data-marca-servidor="1" />` : '<img src="joe-logo.png" alt="" />'}</button>`);
  }
  return h.replace("</head>", `${card}${estilo}<script type="application/json" id="marca-publica">${dados}</script></head>`);
}

/** O domínio neutro sem empresa (a raiz, ou um endereço que ninguém escolheu): nada do JOE, nada de marca. */
export const PAGINA_NEUTRA = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
  + `<meta name="robots" content="noindex"><title>Portal de acesso</title><style>`
  + `:root{color-scheme:light dark;--f:#f4f5f7;--t:#1f2430;--m:#5b6475;--c:#fff;--b:#e3e6eb}`
  + `@media (prefers-color-scheme:dark){:root{--f:#0f1115;--t:#e8eaef;--m:#9aa3b2;--c:#171a21;--b:#262b35}}`
  + `body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--f);color:var(--t);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}`
  + `main{max-width:420px;margin:16px;padding:28px 26px;background:var(--c);border:1px solid var(--b);border-radius:14px}`
  + `h1{font-size:20px;margin:0 0 8px}p{margin:0;color:var(--m)}</style></head><body><main><h1>Portal de acesso</h1>`
  + `<p>Este é um endereço de acesso de empresas. Entre pelo link que a sua empresa enviou.</p></main></body></html>`;

/** A proposta aberta pelo link (/proposta/<token>): o card leva o nome e a logo da empresa que mandou. */
export function propostaComMarca(html: string, m: MarcaPublica, base: string, token: string): string {
  const icone = m.endereco && m.imagens.favicon ? urlDaImagemPublica(base, m, "favicon") : null;
  const card = cardDoLink({
    titulo: `Proposta — ${m.nome}`, site: m.nome, descricao: `Proposta comercial da ${m.nome}. Abra para ver os itens e aceitar.`,
    imagem: imagemDoCard(base, m), url: `${base}/proposta/${encodeURIComponent(token)}`,
  });
  const h = trocarIcones(semCardAntigo(html).replace(/<title>[\s\S]*?<\/title>/i, `<title>Proposta — ${esc(m.nome)}</title>`), icone);
  return h.replace("</head>", `${card}</head>`);
}
