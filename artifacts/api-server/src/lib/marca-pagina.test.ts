import { test } from "node:test";
import assert from "node:assert/strict";
import { paginaDeEntradaComMarca, propostaComMarca, imagemDoCard, type MarcaPublica } from "./marca-pagina.ts";
import { tokensDaMarca } from "./marca-regras.ts";

const cores = { primaria: "#D4AF37", destaque: "#F97316", fundo: "#0B0B0B", cartao: "#161616" };
const marca = (o: Partial<MarcaPublica> = {}): MarcaPublica => ({
  endereco: "texas-bbq", nome: "Texas <BBQ>", agente: "Max AI", cores, tokens: tokensDaMarca(cores), ogDescricao: null, versao: 7,
  imagens: { logo_clara: true, logo_escura: true, favicon: true }, ...o,
});
const BASE = "https://joeapp.com.br";
const INDEX = `<!doctype html><html><head><meta charset="utf-8"><title>Joe — Inteligência Comercial</title><meta name="theme-color" content="#05070d">
<link rel="apple-touch-icon" href="apple-touch-icon.png"><link rel="icon" type="image/png" href="icon-192.png"><meta property="og:title" content="JOE"></head>
<body><div id="login-screen"><img src="joe-logo.png" alt="Joe" style="width:80%;height:80%;object-fit:contain"><h1 class="brandmark" style="font-size:32px;margin:0;letter-spacing:.12em">JOE</h1></div></body></html>`;

test("a entrada com a marca: título, ícones, cor da barra, logo e nome trocados, sem nenhum JOE", () => {
  const h = paginaDeEntradaComMarca(INDEX, marca(), BASE);
  assert.match(h, /<title>Texas &lt;BBQ&gt;<\/title>/);
  assert.match(h, /<meta name="theme-color" content="#0B0B0B">/);
  // Na página, o caminho (vale em qualquer endereço); no card, o endereço inteiro (o WhatsApp lê de fora).
  assert.match(h, /<link rel="icon" href="\/api\/publico\/marca\/texas-bbq\/imagem\/favicon\?v=7">/);
  assert.match(h, /<link rel="apple-touch-icon" href="\/api\/publico\/marca\/texas-bbq\/imagem\/favicon\?v=7">/);
  assert.match(h, /<img src="\/api\/publico\/marca\/texas-bbq\/imagem\/logo_clara\?v=7" alt="Texas &lt;BBQ&gt;"/);
  assert.match(h, /<h1 class="brandmark"[^>]*>Texas &lt;BBQ&gt;<\/h1>/);
  assert.ok(!/JOE|Joe/.test(h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "")), "sobrou JOE na página");
});

test("o card do WhatsApp: título, descrição, imagem quadrada e o endereço curto; o card antigo sai", () => {
  const h = paginaDeEntradaComMarca(INDEX, marca({ ogDescricao: "Peça o seu combo" }), BASE);
  assert.equal((h.match(/property="og:title"/g) || []).length, 1);
  assert.match(h, /<meta property="og:title" content="Texas &lt;BBQ&gt;">/);
  assert.match(h, /<meta property="og:description" content="Peça o seu combo">/);
  assert.match(h, /<meta property="og:image" content="https:\/\/joeapp\.com\.br\/api\/publico\/marca\/texas-bbq\/imagem\/favicon\?v=7">/);
  assert.match(h, /<meta property="og:url" content="https:\/\/joeapp\.com\.br\/e\/texas-bbq">/);
  const sem = paginaDeEntradaComMarca(INDEX, marca({ ogDescricao: null }), BASE);
  assert.match(sem, /Acesse o portal da Texas &lt;BBQ&gt;\./);
});

test("as cores e o que some da tela de entrar; os dados vão em JSON (sem executar nada)", () => {
  const h = paginaDeEntradaComMarca(INDEX, marca(), BASE);
  assert.match(h, /<style id="tenant-brand-tokens">:root\{--marca-primaria:#D4AF37;/);
  assert.match(h, /#login-criar-conta[^{]*\{display:none!important\}/);
  const j = h.match(/<script type="application\/json" id="marca-publica">([\s\S]*?)<\/script>/);
  assert.ok(j);
  const d = JSON.parse(j![1]!);
  assert.deepEqual(d, { endereco: "texas-bbq", nome: "Texas <BBQ>", agente: "Max AI", url: "/login?marca=texas-bbq" });
  assert.ok(!j![1]!.includes("<"), "o JSON não pode ter < cru (fecharia o script)");
});

test("sem imagens: o card fica sem imagem, os ícones e a logo do JOE não são trocados por nada quebrado", () => {
  const m = marca({ imagens: { logo_clara: false, logo_escura: false, favicon: false } });
  assert.equal(imagemDoCard(BASE, m), null);
  const h = paginaDeEntradaComMarca(INDEX, m, BASE);
  assert.ok(!/og:image/.test(h));
  assert.match(h, /<link rel="icon" type="image\/png" href="icon-192.png">/);
});

test("a proposta pelo link: o card com \"Proposta — empresa\" e a logo", () => {
  const P = `<html><head><title>Proposta</title><link rel="icon" href="/icon-192.png" /></head><body></body></html>`;
  const h = propostaComMarca(P, marca({ nome: "Texas BBQ" }), BASE, "abc123token");
  assert.match(h, /<title>Proposta — Texas BBQ<\/title>/);
  assert.match(h, /<meta property="og:title" content="Proposta — Texas BBQ">/);
  assert.match(h, /<meta property="og:url" content="https:\/\/joeapp\.com\.br\/proposta\/abc123token">/);
  assert.match(h, /og:image" content="https:\/\/joeapp\.com\.br\/api\/publico\/marca\/texas-bbq\/imagem\/favicon\?v=7"/);
});

test("melhorias-84: no endereço da empresa, o app inteiro sai com a marca e a volta é /login", () => {
  const APP = INDEX.replace("</body>", `<div id="sidebar"><img src="joe-logo.png" alt="Joe" style="width:84%;height:84%;object-fit:contain"><p class="brandmark" style="font-size:14px;margin:0;letter-spacing:.12em">JOE</p></div><button id="ai-fab" onclick="aiToggle()" style="display:none" title="Falar com o JOE"><img src="joe-logo.png" alt="JOE" /></button></body>`);
  const B = "https://crm.texasbbq.com.br";
  const h = paginaDeEntradaComMarca(APP, marca({ nome: "Texas BBQ" }), B, { entrada: "/login", link: `${B}/`, appInteiro: true });
  assert.match(h, /<body class="marca-ativa marca-com-logo marca-logo-redonda" data-marca-servidor="1">/);
  // A empresa que escolheu a logo quadrada: sem o círculo.
  const q = paginaDeEntradaComMarca(APP, marca({ nome: "Texas BBQ", logoRedonda: false }), B, { entrada: "/login", link: `${B}/`, appInteiro: true });
  assert.match(q, /<body class="marca-ativa marca-com-logo" data-marca-servidor="1">/);
  assert.match(h, /<img src="\/api\/publico\/marca\/texas-bbq\/imagem\/logo_clara\?v=7" alt="Texas BBQ" data-marca-servidor="1" style="width:84%/);
  assert.match(h, /<p class="brandmark" data-marca-servidor="1"[^>]*>Texas BBQ<\/p>/);
  assert.match(h, /<button id="ai-fab"[^>]*title="Falar com o Max AI">/);
  assert.match(h, /<meta property="og:url" content="https:\/\/crm\.texasbbq\.com\.br\/">/);
  const d = JSON.parse(h.match(/<script type="application\/json" id="marca-publica">([\s\S]*?)<\/script>/)![1]!);
  assert.equal(d.url, "/login");
  assert.ok(!/JOE|Joe/.test(h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "")), "sobrou JOE na página");
  // Pelo joeapp.com.br/e/<endereço> (qualquer pessoa entra ali), só a tela de entrar muda.
  const e = paginaDeEntradaComMarca(APP, marca({ nome: "Texas BBQ" }), BASE);
  assert.match(e, /<body>/);
  assert.match(e, /<div id="sidebar"><img src="joe-logo.png"/);
});
