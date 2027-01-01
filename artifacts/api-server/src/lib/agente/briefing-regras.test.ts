import { test } from "node:test";
import assert from "node:assert/strict";
import { deltaDoBriefing, deltaVazio, valorRelevante, mudancasDeRisco, textoDoAlerta, diasRestantesNoMes, diaBr, dadosDoBriefingCompleto, type FotoDoBriefing } from "./briefing-regras.ts";

const foto = (risco: number[], extra: Partial<FotoDoBriefing> = {}): FotoDoBriefing => ({
  dia: "2026-12-31", recorte: "gestao",
  meta: { rotulo: "Meta da empresa", valor: 100000, realizado: 40000, falta: 60000, diasRestantes: 1, ritmoDiario: 60000 },
  risco: risco.map((id) => ({ id, nome: `N${id}`, valor: id * 1000, dias: 10, etapa: "Prospecção", dono: "Rui" })),
  vencidos: [], hoje: [], semDono: [], acoes: [{ acao: "Retomar N9", porque: "parado há 10 dias", valor: 9000 }], ...extra,
});
test("dia e dias restantes no horário de Brasília", () => {
  assert.equal(diaBr(new Date("2027-01-01T02:00:00Z")), "2026-12-31");
  assert.equal(diasRestantesNoMes(new Date("2026-12-31T15:00:00Z")), 1);
  assert.equal(diasRestantesNoMes(new Date("2026-12-01T15:00:00Z")), 31);
});
test("delta: quem entrou e saiu do risco, o realizado; sem mudança é vazio", () => {
  const d = deltaDoBriefing(foto([1, 2]), foto([2, 3], { meta: { ...foto([]).meta, realizado: 45000 } }));
  assert.deepEqual(d.novosEmRisco.map((r) => r.id), [3]); assert.deepEqual(d.sairamDoRisco, ["N1"]); assert.equal(d.realizado, 5000);
  assert.ok(deltaVazio(deltaDoBriefing(foto([1]), foto([1]))));
});
test("o texto do briefing completo traz meta, ritmo e as ações com porquê e valor", () => {
  const t = dadosDoBriefingCompleto(foto([9]), null);
  assert.match(t, /Falta R\$ 60\.000 em 1 dia\(s\): ritmo necessário de R\$ 60\.000 por dia/);
  assert.match(t, /1\) Retomar N9 — parado há 10 dias — R\$ 9\.000/);
});
test("valor relevante (80º percentil, mínimo R$ 1.000) e entradas/saídas de risco", () => {
  assert.equal(valorRelevante([]), 1000);
  assert.equal(valorRelevante([100, 200, 300, 400, 500, 600, 700, 800, 900, 50000]), 1000, "o percentil 80 (900) fica no mínimo");
  assert.equal(valorRelevante([2000, 3000, 4000, 5000, 6000]), 6000);
  assert.deepEqual(mudancasDeRisco([1, 2, 3], [2, 4]), { entraram: [1, 3], sairam: [4] });
  const a = textoDoAlerta({ nome: "Acme", valor: 47000, dias: 15, dono: "Rui", etapa: "Proposta" });
  assert.match(a.titulo, /Acme \(R\$ 47\.000\)/); assert.match(a.mensagem, /parado há 15 dias em Proposta\. Dono: Rui\. Ação sugerida/);
});
test("rodada 3: o próximo dia útil às 10h (Brasília), pulando o fim de semana", async () => {
  const { proximoDiaUtilAs } = await import("./briefing-regras.ts");
  assert.equal(proximoDiaUtilAs(new Date("2026-12-31T15:00:00Z"), 10).toISOString(), "2027-01-01T13:00:00.000Z"); // qui → sex
  assert.equal(proximoDiaUtilAs(new Date("2027-01-01T15:00:00Z"), 10).toISOString(), "2027-01-04T13:00:00.000Z"); // sex → seg
  assert.equal(proximoDiaUtilAs(new Date("2027-01-02T02:00:00Z"), 14).toISOString(), "2027-01-04T17:00:00.000Z"); // sex 23h → seg
});
