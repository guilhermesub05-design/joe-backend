import { test } from "node:test";
import assert from "node:assert/strict";
import { chaveDaBusca, ipProibido, textoDaPagina, urlPermitida } from "./pesquisa-web-regras.ts";

test("anti-SSRF: IPs internos, de metadados e especiais são proibidos; público passa", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.1.200", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "224.0.0.1"]) assert.equal(ipProibido(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "200.147.1.1", "2606:4700::1111"]) assert.equal(ipProibido(ip), false, ip);
});
test("anti-SSRF: só http/https, sem localhost, sem senha, sem porta estranha", () => {
  for (const u of ["file:///etc/passwd", "ftp://x.com/a", "http://localhost/", "http://127.0.0.1:8080/", "http://[::1]/", "http://169.254.169.254/latest", "http://u:p@site.com/", "http://site.com:22/", "http://intranet/", "http://srv.internal/"]) assert.equal(urlPermitida(u).ok, false, u);
  assert.equal(urlPermitida("https://www.gov.br/receita").ok, true);
});
test("texto da página sem script/estilo e cache por consulta normalizada", () => {
  const t = textoDaPagina("<html><head><title> Preço  do boi </title><style>x{}</style></head><body><script>alert(1)</script><p>Arroba&nbsp;R$ 320</p></body></html>");
  assert.equal(t.titulo, "Preço do boi");
  assert.equal(t.texto, "Arroba R$ 320");
  assert.equal(chaveDaBusca("  Preço  da PICANHA ", 7), chaveDaBusca("preco da picanha", 7));
});
