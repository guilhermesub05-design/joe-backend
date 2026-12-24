import { test } from "node:test";
import assert from "node:assert/strict";
import { lerUrlDoSite, corDoCss, coresNoTexto, viva, pistasDoHtml, variaveisDaMarca, fundoDaPagina, coresDosBotoes, escolherCores, regrasDoCss, semComentarios, limparCss } from "./marca-site-regras.ts";

test("o endereço do site: completa o https, recusa IP, rede interna, porta e o que não é site", () => {
  const ok = lerUrlDoSite("www.texasbbq.com.br/sobre#time");
  assert.ok("url" in ok && ok.url.href === "https://www.texasbbq.com.br/sobre");
  for (const [v, motivo] of [["", /Cole o endereço/], ["ftp://x.com", /http ou https/], ["192.168.0.10", /número de IP/], ["http://10.0.0.1/", /número de IP/],
    ["intranet", /não é de um site público/], ["painel.local", /não é de um site público/], ["https://x.com:8443", /porta/], ["https://a:b@x.com", /sem usuário e senha/]] as const) {
    const r = lerUrlDoSite(v);
    assert.ok("erro" in r && motivo.test(r.erro), `${v}: ${JSON.stringify(r)}`);
  }
  assert.ok("url" in lerUrlDoSite("http://127.0.0.1:2700/", { local: true }), "o servidor de teste só vale com local");
  assert.ok("erro" in lerUrlDoSite("http://192.168.0.5/", { local: true }));
});

test("as cores do CSS: hex, rgb, hsl; transparente demais não conta", () => {
  assert.equal(corDoCss("#c8102e"), "#C8102E");
  assert.equal(corDoCss("#abc"), "#AABBCC");
  assert.equal(corDoCss("#c8102eff"), "#C8102E");
  assert.equal(corDoCss("#c8102e33"), null);
  assert.equal(corDoCss("rgb(200, 16, 46)"), "#C8102E");
  assert.equal(corDoCss("rgba(200 16 46 / 40%)"), null);
  assert.equal(corDoCss("hsl(0, 100%, 50%)"), "#FF0000");
  const c = coresNoTexto("a{color:#C8102E}b{background:#c8102e;border:1px solid rgb(0,0,0)}");
  assert.equal(c.get("#C8102E"), 2);
  assert.equal(viva("#C8102E"), true);
  assert.equal(viva("#777777"), false);
  assert.equal(viva("#FAFAFA"), false);
});

test("as pistas da página: theme-color, folhas de estilo, ícones (o melhor primeiro) e logos", () => {
  const html = `<html><head><meta name="theme-color" content="#0a3d62"><link rel="stylesheet" href="/css/site.css"><link rel="stylesheet" href="print.css" media="print">
  <link rel="icon" href="/favicon.ico"><link rel="apple-touch-icon" sizes="180x180" href="/apple.png"><style>.x{color:#123456}</style></head>
  <body><header><a href="/"><img class="site-logo" src="/img/logo.svg" alt="Texas BBQ"></a></header><img src="/foto.jpg"></body></html>`;
  const p = pistasDoHtml(html, "https://www.texasbbq.com.br/");
  assert.equal(p.themeColor, "#0A3D62");
  assert.deepEqual(p.folhas, ["https://www.texasbbq.com.br/css/site.css"]);
  assert.equal(p.icones[0], "https://www.texasbbq.com.br/apple.png");
  assert.deepEqual(p.logos, ["https://www.texasbbq.com.br/img/logo.svg"]);
  assert.ok(p.estilos.some((e) => e.includes("#123456")));
});

test("o CSS: as variáveis de marca, o fundo da página e os botões", () => {
  const css = `:root{--brand-primary:#C8102E;--color-accent:var(--laranja);--laranja:#F59E0B;--text-primary:#111111;--bg:#0B0B0B}
  body{margin:0;background:#ffffff}.btn{background-color:#1D4ED8}.btn:hover{background:#000000}.btn.outline{background:transparent}`;
  const v = variaveisDaMarca(css);
  assert.deepEqual(v.primaria, ["#C8102E"]);
  assert.deepEqual(v.destaque, ["#F59E0B"]);
  assert.deepEqual(v.fundo, ["#0B0B0B"]);
  assert.equal(fundoDaPagina(css), "#FFFFFF");
  assert.deepEqual(coresDosBotoes(css), ["#1D4ED8"]);
});

test("a escolha: a principal do CSS, o destaque de outro tom, e o tema escuro tirado da principal num site claro", () => {
  const r = escolherCores({ themeColor: "#0A3D62", css: `:root{--primary:#C8102E}body{background:#fff}.btn{background:#C8102E}a{color:#F59E0B}h1{color:#F59E0B}` })!;
  assert.equal(r.cores.primaria, "#C8102E");
  assert.equal(r.cores.destaque, "#F59E0B");
  assert.match(r.deOnde.fundo, /site é claro/);
  assert.ok(r.cores.fundo !== "#FFFFFF" && r.cores.cartao !== r.cores.fundo);
  // Site escuro: o fundo vem do próprio site.
  const e = escolherCores({ themeColor: null, css: `body{background-color:#0B0B0B}.button{background:#D4AF37}` })!;
  assert.equal(e.cores.primaria, "#D4AF37");
  assert.equal(e.cores.fundo, "#0B0B0B");
  assert.match(e.deOnde.primaria, /botões/);
  // Sem nenhuma cor viva: não inventa.
  assert.equal(escolherCores({ themeColor: "#ffffff", css: "body{background:#fff;color:#333}" }), null);
});

test("o site feito num construtor: a logo e o ícone embutidos na página (data:) também contam", () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const html = `<html><head><link rel="icon" href="${png}"><style>:root{--primary:#C8102E}</style></head><body>
  <img alt="Texas BBQ logo" src="${png}"><img src="data:image/jpeg;base64,AAAA" alt="foto"></body></html>`;
  const p = pistasDoHtml(html, "https://texasbbq.com.br/");
  assert.equal(p.icones[0], png);
  assert.deepEqual(p.logos, [png]);
});

test("as regras do CSS numa passada só: entra no @media, ignora comentário (até o sem fim) e tira as imagens embutidas", () => {
  const css = `/* topo */ @import url(x.css); body{background:#0B0B0B} @media (max-width:600px){ .btn{background:#C8102E} .b{color:red} }
  .c{color:#123456} /* sem fim .d{background:#FFFFFF}`;
  assert.deepEqual([...regrasDoCss(css)].map(([s]) => s), ["body", ".btn", ".b", ".c"]);
  assert.equal(semComentarios("a/*x*/b/*y"), "ab");
  assert.equal(fundoDaPagina(css), "#0B0B0B");
  assert.deepEqual(coresDosBotoes(css), ["#C8102E"]);
  assert.equal(limparCss("a{background:url(data:image/png;base64,iVBORw0KGgo=)}b{color:#C8102E}"), "a{background:url(data:,)}b{color:#C8102E}");
});

test("as cores das redes sociais (o botão do WhatsApp) não viram a cor da marca", () => {
  const css = `:root{--primary:#D4AF37}.whatsapp-button{background:#25D366}.btn-whats{background-color:#25D366}a.wa{color:#25D366}
  .x{color:#25D366}.y{color:#25D366}.z{border-color:#B5121B}h2{color:#B5121B}`;
  const r = escolherCores({ themeColor: null, css })!;
  assert.equal(r.cores.primaria, "#D4AF37");
  assert.equal(r.cores.destaque, "#B5121B");
  // Só o verde do WhatsApp nos botões: não vira a principal.
  const s = escolherCores({ themeColor: null, css: `.btn-whatsapp{background:#25D366}.btn{background:#8E1B1B}` })!;
  assert.equal(s.cores.primaria, "#8E1B1B");
});

test("o site pesado feito num construtor não trava o servidor (antes: 40 KB de imagem embutida num style levavam 2 s, e crescia ao quadrado)", () => {
  const b64 = (n: number) => "QUJDRA".repeat(Math.ceil(n / 6)).slice(0, n);
  const partes = [`<!doctype html><html><head><meta name="theme-color" content="#7a1f1f">`];
  for (let i = 0; i < 6; i++) partes.push(`<style>@font-face{font-family:f${i};src:url(data:font/woff2;charset=utf-8;base64,${b64(250_000)}) format("woff2")}</style>`);
  partes.push(`<style>:root{--cor-primaria:#B22222;--cor-destaque:#F2A900}body{background:#fff}.elementor-button{background-color:#B22222}/* sem fim ${b64(30_000)}</style>`);
  partes.push(`</head><body><script type="application/json">${JSON.stringify({ a: Array.from({ length: 20000 }, (_, i) => ({ i, t: "x{y}z;" })) })}</script>`);
  partes.push(`<img class="logo" alt="Logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">`);
  for (let i = 0; i < 120; i++) partes.push(`<div style="background-image:url('data:image/jpeg;base64,${b64(20_000)}');color:#333">x</div>`);
  partes.push(`<style>.cortado{background:url(data:image/png;base64,${b64(300_000)}`); // a página cortada no meio
  const html = partes.join("\n");
  const t = performance.now();
  const p = pistasDoHtml(html, "https://texasbbq.com.br/");
  const e = escolherCores({ themeColor: p.themeColor, css: p.estilos.join("\n") })!;
  const ruim = `.a{color:#C8102E}; x:url(data:image/jpeg;base64,${b64(400_000)}) /* ${b64(100_000)}`;
  fundoDaPagina(ruim); coresDosBotoes(ruim); variaveisDaMarca(ruim);
  const ms = performance.now() - t;
  assert.ok(ms < 1500, `levou ${ms.toFixed(0)} ms`);
  assert.equal(e.cores.primaria, "#B22222");
  assert.equal(e.cores.destaque, "#F2A900");
  assert.equal(p.logos.length, 1);
});
