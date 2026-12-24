import { test } from "node:test";
import assert from "node:assert/strict";
import { chaveDoMapa, nomesParecidos } from "./mapa-chave-regras.ts";

const K = "AIza" + "x".repeat(30) + "12345";   // formato de chave do Google (falsa)
const G = "AIza" + "g".repeat(35);              // a do Gemini (falsa)

test("a chave do mapa: o nome certo, aspas e espaços no valor (melhorias-60)", () => {
  assert.deepEqual(chaveDoMapa({ GOOGLE_MAPS_BROWSER_KEY: `  "${K}" ` }), { chave: K, origem: "exata" });
  assert.deepEqual(chaveDoMapa({ GOOGLE_MAPS_BROWSER_KEY: "   ", GEMINI_API_KEY: G }), { chave: null, origem: null });
});

test("a chave do mapa com o nome um pouco errado no hPanel, sem nunca pegar a do Gemini (melhorias-60)", () => {
  assert.deepEqual(chaveDoMapa({ GEMINI_API_KEY: G, GOOGLE_MAPS_API_KEY: K }), { chave: K, origem: "parecida" });
  assert.deepEqual(chaveDoMapa({ "GOOGLE_MAPS_BROWSER_KEY ": K }), { chave: K, origem: "parecida" });
  assert.deepEqual(chaveDoMapa({ google_maps_browser_key: K }), { chave: K, origem: "parecida" });
  assert.deepEqual(chaveDoMapa({ CHAVE_MAPA_PROSPECCAO: K }), { chave: K, origem: "parecida" });
  assert.deepEqual(chaveDoMapa({ [`GOOGLE_MAPS_BROWSER_KEY=${K}`]: "" }), { chave: K, origem: "parecida" });
  assert.deepEqual(chaveDoMapa({ GEMINI_API_KEY: G, GOOGLE_TTS_API_KEY: G, MAPA_GEMINI: G }), { chave: null, origem: null });
});

test("o log do arranque: só os nomes com GOOGLE/MAP, sem valor e sem chave colada no nome (melhorias-60)", () => {
  const nomes = nomesParecidos({ GEMINI_API_KEY: G, GOOGLE_TTS_API_KEY: G, [`GOOGLE_MAPS_BROWSER_KEY=${K}`]: "", DATABASE_URL: "postgres://x" });
  assert.deepEqual(nomes, ["GOOGLE_MAPS_BROWSER_KEY=[…]", "GOOGLE_TTS_API_KEY"]);
  assert.ok(!nomes.join(" ").includes("AIza"));
});
