import { test } from "node:test";
import assert from "node:assert/strict";
import { fatiarPagina, escolherCodificacao, etagBate, tipoComprimivel } from "./pagina-rapida.ts";

const grande = (s: string) => s + "\n" + "/* preenchimento */".repeat(80);

test("os scripts e estilos grandes viram arquivos, no mesmo lugar e na mesma ordem", () => {
  const js1 = grande("var a = 1;"), js2 = grande("var b = a + 1;"), css = grande("body{color:red}");
  const html = `<!DOCTYPE html><html><head><script>var tema=1</script><style>${css}</style></head><body><p>oi</p><script>${js1}</script><div>x</div><script>${js2}</script></body></html>`;
  const r = fatiarPagina(html);
  assert.equal(r.arquivos.length, 3);
  assert.deepEqual(r.arquivos.map((a) => a.tipo), ["css", "js", "js"]);
  assert.equal(r.arquivos[1]!.conteudo, js1, "o conteúdo vai inteiro, sem mexer");
  const [c, j1, j2] = r.arquivos.map((a) => a.nome);
  assert.match(c!, /^[0-9a-f]{16}\.css$/);
  assert.equal(r.html, `<!DOCTYPE html><html><head><script>var tema=1</script><link rel="stylesheet" href="/assets/${c}"></head><body><p>oi</p><script src="/assets/${j1}"></script><div>x</div><script src="/assets/${j2}"></script></body></html>`);
  assert.equal(fatiarPagina(html).arquivos[1]!.nome, j1, "o nome é o hash do conteúdo: mesmo conteúdo, mesmo nome");
});

test("o que não pode virar arquivo fica onde está", () => {
  const js = grande("var x = 1;");
  const casos = [
    `<script src="/socket.io/socket.io.js"></script>`,
    `<script type="module">${js}</script>`,
    `<script type="application/json">${js}</script>`,
    `<script id="dados">${js}</script>`,
    `<style id="tema-dinamico">${grande("a{}")}</style>`,
    `<!-- <script>${js}</script> -->`,
    `<textarea><script>${js}</script></textarea>`,
    `<div data-x="<script>${js}</script>">a</div>`,
  ];
  for (const h of casos) assert.deepEqual(fatiarPagina(h), { html: h, arquivos: [] }, h.slice(0, 40));
});

test("o fim do script é o primeiro </script>, como no navegador; async/defer saem; outros atributos ficam", () => {
  const js = grande("var s = '<div>' + '<b>';");
  const r = fatiarPagina(`<script defer nonce="abc" data-x='1"2'>${js}</SCRIPT  ><p>depois</p>`);
  assert.equal(r.arquivos.length, 1);
  assert.equal(r.html, `<script src="/assets/${r.arquivos[0]!.nome}" nonce="abc" data-x="1&quot;2"></script><p>depois</p>`);
  // Um <script> dentro de uma string de outro script não é tag: não é recortado à parte.
  const dentro = grande("var h = '<style>a{}</style>';");
  const r2 = fatiarPagina(`<script>${dentro}</script>`);
  assert.equal(r2.arquivos.length, 1);
  assert.equal(r2.arquivos[0]!.conteudo, dentro);
  // Pequeno demais: fica no HTML.
  assert.deepEqual(fatiarPagina("<script>var t=1</script>").arquivos, []);
});

test("a compressão aceita: brotli, senão gzip, respeitando q=0", () => {
  assert.equal(escolherCodificacao("gzip, deflate, br, zstd"), "br");
  assert.equal(escolherCodificacao("gzip, deflate"), "gzip");
  assert.equal(escolherCodificacao("br;q=0, gzip"), "gzip");
  assert.equal(escolherCodificacao("*"), "br");
  assert.equal(escolherCodificacao("identity"), null);
  assert.equal(escolherCodificacao(undefined), null);
  assert.equal(escolherCodificacao(["gzip", "br"]), "br");
});

test("ETag fraca e o que vale comprimir", () => {
  assert.ok(etagBate('W/"abc"', 'W/"abc"'));
  assert.ok(etagBate('"abc", W/"xyz"', 'W/"xyz"'));
  assert.ok(etagBate('"abc"', 'W/"abc"'), "comparação fraca");
  assert.ok(!etagBate('W/"abc"', 'W/"abd"'));
  assert.ok(!etagBate(undefined, 'W/"abc"'));
  assert.ok(tipoComprimivel("application/json; charset=utf-8"));
  assert.ok(tipoComprimivel("text/html"));
  assert.ok(!tipoComprimivel("image/png"));
  assert.ok(!tipoComprimivel("application/pdf"));
});
