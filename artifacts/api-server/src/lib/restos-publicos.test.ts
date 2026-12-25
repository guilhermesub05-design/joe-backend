import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ehRestoPublico } from "./restos-publicos.ts";

describe("restos na pasta pública", () => {
  test("as cópias velhas e o dump de código não são servidos", () => {
    for (const c of ["/index-1.html", "/index-2.html", "/index-37.html", "/index.html.bak", "/ialead_api_codigo.txt", "/qualquer.bak"]) {
      assert.equal(ehRestoPublico(c), true, c);
    }
  });

  test("os disfarces de caminho que o static desfaz também não passam", () => {
    for (const c of [
      "/index%2D1.html", "/INDEX-1.HTML", "/index%252D1.html", "//index-1.html", "/pasta/../index-1.html",
      "/ialead_api_codigo.txt.", "/ialead_api_codigo.txt%20", "/index.html%2Ebak", "\\index-1.html",
    ]) {
      assert.equal(ehRestoPublico(c), true, c);
    }
  });

  test("o app de verdade continua sendo servido", () => {
    for (const c of ["/", "/index.html", "/sw.js", "/manifest.webmanifest", "/funil-builder.html", "/landing.html",
      "/privacidade.html", "/logo.png", "/icon-192.png", "/tailwind.css", "/landing", "/agente", "/kanban", "/index-builder.html"]) {
      assert.equal(ehRestoPublico(c), false, c);
    }
  });

  test("caminho malformado não derruba", () => {
    assert.equal(ehRestoPublico("/%E0%A4%A"), false);
    assert.equal(ehRestoPublico(""), false);
  });
});
