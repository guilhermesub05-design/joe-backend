// A reformulação PME (#17): a herança de quem já paga, sem banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { herancaDaPme, juntarHerancas, planoQueHerdaNaPme, planosAntesDaPme, type LinhaDaMatriz } from "./planos-pme-regras.ts";
import { planosDoRecurso, MATRIZ_PADRAO } from "./plano-regras.ts";

const vazio = new Map<string, LinhaDaMatriz>();

test("quem herda: só quem paga um plano fechado (o Personalizado e o Gratuito não mudam)", () => {
  assert.deepEqual(["standard", "pro", "business", "ultra"].map(planoQueHerdaNaPme), ["standard", "pro", "business", "ultra"]);
  assert.equal(planoQueHerdaNaPme("free"), null);
  assert.equal(planoQueHerdaNaPme("personalizado"), null);
  assert.equal(planoQueHerdaNaPme(undefined), null);
});

test("o Essencial de antes (R$ 397) guarda Contratos, Copilot, WhatsApp e o Portal; ganha as Comissões com a Equipe", () => {
  const h = herancaDaPme("pro", vazio, "2026-12-26");
  for (const r of ["contratos", "copilot", "analytics_bi", "funil", "integracoes", "team", "comissoes", "portais", "propostas"]) assert.ok(h.recursos.includes(r), `herda ${r}`);
  for (const r of ["financeiro", "b2bai", "marketing", "cs", "marca_propria"]) assert.ok(!h.recursos.includes(r), `não herda ${r}`);
  assert.equal(h.cotas.usuarios, 5, "os 5 usuários de antes");
  assert.equal(h.cotas.reunioes, 10, "o Copilot de antes (10 reuniões)");
  assert.equal(h.tokens, 2_000_000, "as 500 conversas de antes");
  // Na matriz nova, o Essencial não tem Contratos nem Copilot: é a herança que mantém.
  assert.ok(!planosDoRecurso("contratos", MATRIZ_PADRAO).includes("pro") && !planosDoRecurso("copilot", MATRIZ_PADRAO).includes("pro"));
});

test("o Standard de antes não tinha Propostas: não herda o Portal; e cota de quem não tem a tela fica zero", () => {
  const h = herancaDaPme("standard", vazio, "2026-12-26");
  assert.ok(h.recursos.includes("team") && h.recursos.includes("comissoes") && h.recursos.includes("ranking"));
  assert.ok(!h.recursos.includes("portais") && !h.recursos.includes("propostas"));
  assert.equal(h.cotas.usuarios, 3);
  assert.equal(h.cotas.reunioes, 0);
});

test("a linha gravada no banco (chave por plano) manda sobre o padrão de 2027", () => {
  const linhas = new Map<string, LinhaDaMatriz>([["financeiro", { recurso: "financeiro", minimo: "business", planos: ["pro", "business", "ultra"] }]]);
  assert.deepEqual(planosAntesDaPme("financeiro", linhas.get("financeiro")), ["pro", "business", "ultra"]);
  assert.ok(herancaDaPme("pro", linhas, "2026-12-26").recursos.includes("financeiro"));
  assert.deepEqual(planosAntesDaPme("marca_propria", undefined), [], "a Marca própria não era de plano nenhum");
});

test("juntar com a herança da melhorias-54 do mesmo plano: fica o que cada uma tiver a mais", () => {
  const nova = herancaDaPme("pro", vazio, "2026-12-26");
  const antes = { plano: "pro" as const, recursos: ["financeiro"], cotas: { reunioes: null, vendedores: 2, propostas: 0, usuarios: 7 }, tokens: 3_000_000, desde: "2026-11-07" };
  const j = juntarHerancas(antes, nova);
  assert.ok(j.recursos.includes("financeiro") && j.recursos.includes("contratos"));
  assert.equal(j.cotas.usuarios, 7);
  assert.equal(j.cotas.reunioes, null, "ilimitado ganha");
  assert.equal(j.tokens, 3_000_000);
  assert.equal(j.desde, "2026-12-26");
  // De outro plano, a de antes não vale mais: só a nova.
  assert.deepEqual(juntarHerancas({ ...antes, plano: "business" }, nova), nova);
  assert.deepEqual(juntarHerancas(null, nova), nova);
});
