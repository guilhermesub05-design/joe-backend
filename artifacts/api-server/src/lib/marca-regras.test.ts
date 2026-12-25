import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lerCor, luminancia, contraste, textoSobre, tokensDaMarca, avisosDeContraste, lerImagem, lerTexto, instrucaoDaIdentidade,
  TEXTO_ESCURO, TEXTO_CLARO, MAXIMO_DO_FAVICON,
} from "./marca-regras.ts";

test("as cores: hex curto e longo, com ou sem #; o resto não é cor", () => {
  assert.equal(lerCor("#d4af37"), "#D4AF37");
  assert.equal(lerCor("fff"), "#FFFFFF");
  assert.equal(lerCor("#12345"), null);
  assert.equal(lerCor("red"), null);
  assert.equal(lerCor("#1234567"), null);
});

test("WCAG: luminância e contraste batem com os valores de referência", () => {
  assert.equal(luminancia("#000000"), 0);
  assert.equal(luminancia("#FFFFFF"), 1);
  assert.equal(Math.round(contraste("#000000", "#FFFFFF") * 10) / 10, 21);
  assert.equal(Math.round(contraste("#777777", "#FFFFFF") * 100) / 100, 4.48);
});

test("o texto em cima da cor: escuro no dourado e no amarelo, branco no azul-marinho e no roxo", () => {
  assert.equal(textoSobre("#D4AF37"), TEXTO_ESCURO);
  assert.equal(textoSobre("#FACC15"), TEXTO_ESCURO);
  assert.equal(textoSobre("#1E3A8A"), TEXTO_CLARO);
  assert.equal(textoSobre("#6D28D9"), TEXTO_CLARO);
});

test("os tokens: as 4 cores viram as variáveis, com o que faltar nas cores do JOE", () => {
  const t = tokensDaMarca({ primaria: "#FACC15", destaque: null, fundo: "#000000", cartao: "#111111" });
  assert.equal(t["--marca-primaria"], "#FACC15");
  assert.equal(t["--marca-sobre-primaria"], TEXTO_ESCURO);
  assert.equal(t["--marca-primaria-suave"], "rgba(250,204,21,0.15)");
  assert.equal(t["--marca-destaque"], "#8B5CF6");
  assert.notEqual(t["--marca-primaria-hover"], "#FACC15");
  assert.equal(t["--marca-texto"], "#F5F7FA");
});

test("os avisos de contraste: azul-marinho no fundo preto avisa; ciano não; cartão igual ao fundo avisa", () => {
  const a = avisosDeContraste({ primaria: "#1E1B4B", destaque: "#22D3EE", fundo: "#05070D", cartao: "#06080E" });
  assert.ok(a.some((x) => x.campo === "primaria" && /quase some/.test(x.texto) && /mais clara/.test(x.texto)));
  assert.ok(!a.some((x) => x.campo === "destaque"));
  assert.ok(a.some((x) => x.campo === "cartao"));
});

test("as imagens: PNG, JPEG e WebP pelos bytes; SVG, texto e tamanho demais ficam de fora", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const r = lerImagem("data:image/png;base64," + png.toString("base64"));
  assert.ok(r.ok && r.tipo === "image/png" && r.bytes === 12);
  const jpg = lerImagem("data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64"));
  assert.ok(jpg.ok && jpg.tipo === "image/jpeg");
  const webp = lerImagem("data:image/webp;base64," + Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]).toString("base64"));
  assert.ok(webp.ok && webp.tipo === "image/webp");
  const svg = lerImagem("data:image/svg+xml;base64," + Buffer.from("<svg onload=alert(1)>").toString("base64"));
  assert.ok(!svg.ok && /SVG não é aceito/.test(svg.erro));
  const falso = lerImagem("data:image/png;base64," + Buffer.from("<script>alert(1)</script>").toString("base64"));
  assert.ok(!falso.ok && /não é uma imagem/.test(falso.erro));
  const grande = lerImagem("data:image/png;base64," + Buffer.concat([png, Buffer.alloc(MAXIMO_DO_FAVICON)]).toString("base64"), MAXIMO_DO_FAVICON);
  assert.ok(!grande.ok && /512 KB/.test(grande.erro));
  assert.ok(!lerImagem("https://exemplo.com/logo.png").ok);
});

test("os textos: sem sinais de HTML, sem quebra de linha, no tamanho; vazio vira null", () => {
  assert.equal(lerTexto("  Max <b>AI</b>\n ", 40), "Max bAI/b");
  assert.equal(lerTexto("   ", 40), null);
  assert.equal(lerTexto("x".repeat(60), 40)?.length, 40);
  assert.equal(lerTexto(42, 40), null);
});

test("a identidade da IA: o nome do agente e da empresa, e a proibição de dizer JOE", () => {
  const t = instrucaoDaIdentidade("Max AI", "Texas BBQ");
  assert.match(t, /o seu nome é "Max AI", da empresa Texas BBQ/);
  assert.match(t, /Nunca se apresente como JOE/);
  assert.match(instrucaoDaIdentidade("Atlas", null), /o seu nome é "Atlas"\./);
});

test("melhorias-87: as cores do próprio JOE não acusam \"cartão e fundo iguais demais\"; iguais de verdade, sim", async () => {
  const { avisosDeContraste, CORES_DO_JOE } = await import("./marca-regras.ts");
  assert.ok(!avisosDeContraste({ ...CORES_DO_JOE }).some((a) => a.campo === "cartao"));
  assert.ok(avisosDeContraste({ ...CORES_DO_JOE, cartao: "#06080E" }).some((a) => a.campo === "cartao"));
});
