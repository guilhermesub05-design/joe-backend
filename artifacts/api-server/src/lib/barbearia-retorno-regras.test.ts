// melhorias-107 — Barbearia Pro, pacote 4: Retenção e vendas.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CICLO_PADRAO, cicloDoCliente, retornoDoCliente, naHoraDeVoltar, recompraDoProduto, lembrarRecompra, oDeSempre, combinaCom,
  juntarSugestoes, textoDaNota, msgDeVolta, msgDeRecompra, chaveDoItem, type ItemDaComanda,
} from "./barbearia-retorno-regras.ts";

test("o ciclo: a mediana dos intervalos (sem os retoques); sem histórico, 30 dias; entre 7 e 120", () => {
  assert.deepEqual(cicloDoCliente(["2026-09-01", "2026-09-22", "2026-10-12", "2026-11-04"]), { dias: 21, base: "historico" });
  // O retoque de 3 dias não conta.
  assert.deepEqual(cicloDoCliente(["2026-10-01", "2026-10-04", "2026-10-25"]), { dias: 21, base: "historico" });
  assert.deepEqual(cicloDoCliente(["2026-10-01"]), { dias: CICLO_PADRAO, base: "padrao" });
  assert.deepEqual(cicloDoCliente(["2026-10-01", "2026-10-03"]), { dias: CICLO_PADRAO, base: "padrao" });
  // Par: a média dos dois do meio. A mesma data duas vezes vale uma.
  assert.deepEqual(cicloDoCliente(["2026-09-01", "2026-09-21", "2026-10-21", "2026-10-21"]), { dias: 25, base: "historico" });
  assert.equal(cicloDoCliente(["2026-01-01", "2026-12-01"]).dias, 120);
});

test("o retorno: quando devia voltar, o atraso e a lista (sem horário marcado; quem foi chamado sai por 7 dias)", () => {
  const r = retornoDoCliente(["2026-10-01", "2026-10-22", "2026-11-12"], "2026-12-10")!;
  assert.deepEqual(r, { ultima: "2026-11-12", visitas: 3, ciclo: 21, base: "historico", previsto: "2026-12-03", atraso: 7, desde: 28 });
  assert.equal(naHoraDeVoltar(r, { marcado: false, chamadoEm: null, hoje: "2026-12-10" }), true);
  assert.equal(naHoraDeVoltar(r, { marcado: true, chamadoEm: null, hoje: "2026-12-10" }), false);
  assert.equal(naHoraDeVoltar(r, { marcado: false, chamadoEm: "2026-12-05", hoje: "2026-12-10" }), false);
  assert.equal(naHoraDeVoltar(r, { marcado: false, chamadoEm: "2026-12-02", hoje: "2026-12-10" }), true, "chamou há 8 dias e não veio: volta para a lista");
  assert.equal(naHoraDeVoltar(r, { marcado: false, chamadoEm: "2026-11-01", hoje: "2026-12-10" }), true, "o chamado de antes da última visita não conta");
  const cedo = retornoDoCliente(["2026-12-01"], "2026-12-10")!;
  assert.equal(cedo.atraso, -21);
  assert.equal(naHoraDeVoltar(cedo, { marcado: false, chamadoEm: null, hoje: "2026-12-10" }), false);
  assert.equal(naHoraDeVoltar(retornoDoCliente(["2026-03-01"], "2026-12-10")!, { marcado: false, chamadoEm: null, hoje: "2026-12-10" }), false, "atrasado demais sai");
  assert.equal(retornoDoCliente(["2026-12-20"], "2026-12-10"), null);
});

test("a recompra: a compra + a duração × a quantidade; aparece 3 dias antes e vale até 30 depois", () => {
  assert.deepEqual(recompraDoProduto({ compra: "2026-10-20", quantidade: 1, duracao: 45, hoje: "2026-12-02" }), { acaba: "2026-12-04", faltam: 2 });
  assert.deepEqual(recompraDoProduto({ compra: "2026-10-20", quantidade: 2, duracao: 30, hoje: "2026-12-02" }), { acaba: "2026-12-19", faltam: 17 });
  assert.equal(lembrarRecompra({ faltam: 2, compra: "2026-10-20", chamadoEm: null, hoje: "2026-12-02" }), true);
  assert.equal(lembrarRecompra({ faltam: 4, compra: "2026-10-20", chamadoEm: null, hoje: "2026-12-02" }), false);
  assert.equal(lembrarRecompra({ faltam: -31, compra: "2026-10-20", chamadoEm: null, hoje: "2026-12-02" }), false);
  assert.equal(lembrarRecompra({ faltam: -5, compra: "2026-10-20", chamadoEm: "2026-11-30", hoje: "2026-12-02" }), false);
});

const corte: ItemDaComanda = { tipo: "servico", ref: 1, nome: "Corte" }, barba: ItemDaComanda = { tipo: "servico", ref: 2, nome: "Barba" };
const sobrancelha: ItemDaComanda = { tipo: "servico", ref: 3, nome: "Sobrancelha" }, cerveja: ItemDaComanda = { tipo: "bar", ref: 7, nome: "Cerveja" };
const pomada: ItemDaComanda = { tipo: "produto", ref: 9, nome: "Pomada" };

test("as sugestões: o de sempre, o que combina e a ordem (recompra, de sempre, combina), sem repetir", () => {
  const minhas = [[corte, cerveja], [corte, cerveja, cerveja], [corte], [corte, barba]];
  assert.deepEqual(oDeSempre(minhas, new Set([chaveDoItem(corte)])).map((i) => i.nome), ["Cerveja"]);
  assert.deepEqual(oDeSempre([[corte, cerveja]], new Set()), [], "uma comanda só não é costume");
  const casa = [[corte, sobrancelha], [corte, sobrancelha], [corte, sobrancelha], [corte], [corte, cerveja], [barba, cerveja], [barba]];
  const c = combinaCom(casa, [corte])!;
  assert.equal(c.item.nome, "Sobrancelha"); assert.equal(c.vezes, 3); assert.equal(Math.round(c.parte * 100), 60);
  assert.equal(combinaCom(casa, [barba]), null, "menos de 3 comandas juntas não é padrão");
  assert.equal(combinaCom(casa, [corte, sobrancelha])?.item.nome ?? null, null, "o que já está na comanda não entra");
  const s = juntarSugestoes({ recompra: [{ item: pomada, faltam: 0 }], sempre: [cerveja, pomada], combina: c });
  assert.deepEqual(s.map((x) => [x.nome, x.motivo]), [["Pomada", "acaba hoje"], ["Cerveja", "leva quase sempre"], ["Sobrancelha", "60% levam junto com Corte"]]);
  assert.equal(juntarSugestoes({ recompra: [], sempre: [cerveja, barba, sobrancelha, pomada], combina: null }).length, 3);
});

test("a nota e as mensagens do WhatsApp", () => {
  assert.equal(textoDaNota("  Degradê   baixo \r\n\n\n\n máquina 1  "), "Degradê baixo\n\nmáquina 1");
  assert.equal(textoDaNota(12), "");
  assert.equal(textoDaNota("x".repeat(600)).length, 500);
  assert.equal(msgDeVolta("João Pedro", 28, "Barbearia do Zé"), "Olá, João! Já faz 28 dias do seu último atendimento. Bora marcar o próximo? É só responder esta mensagem. — Barbearia do Zé");
  assert.match(msgDeVolta("Cliente avulso", 40, "B"), /^Olá! Já faz 40 dias/);
  assert.match(msgDeRecompra("Ana", "Pomada modeladora", "B"), /^Olá, Ana! Pelo tempo, o produto que você levou \(Pomada modeladora\) deve estar acabando/);
});
