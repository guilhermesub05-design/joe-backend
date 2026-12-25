// melhorias-112 — Barbearia: o fechamento do dia e as metas do mês.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contasDoDia, diasDeTrabalho, falaDoDia, lerConferencia, lerMetas, progressoDaMeta, reaisFalados, vendasDe,
  type ComandaFechada, type ItemFechado,
} from "./barbearia-fechamento-regras.ts";
import { PERFIL_PADRAO } from "./barbearia-regras.ts";

const item = (comandaId: number, tipo: string, refId: number, total: number, barbeiroId: number | null, comissao: number, clube = 0): ItemFechado =>
  ({ comandaId, tipo, refId, quantidade: 1, totalCentavos: total, clubeCentavos: clube, comissaoCentavos: comissao, barbeiroId, barbeiroNome: barbeiroId === 7 ? "Lucas" : "Pedro" });
const pg = (forma: string, valor: number, taxa = 0) => ({ forma, valor_centavos: valor, taxa_centavos: taxa, pix_id: null });
const comandas: ComandaFechada[] = [
  { id: 1, totalCentavos: 7000, caixinhaCentavos: 500, caixinhaBarbeiroId: 7, pagamentos: [pg("dinheiro", 7500)] },
  { id: 2, totalCentavos: 4000, caixinhaCentavos: 0, caixinhaBarbeiroId: null, pagamentos: [pg("cupom", 1000), pg("sinal", 1200), pg("pix", 1800, 18)] },
  { id: 3, totalCentavos: 5000, caixinhaCentavos: 0, caixinhaBarbeiroId: null, pagamentos: [pg("clube", 4000), pg("credito", 1000, 40)] },
];
const itens = [
  item(1, "servico", 1, 4000, 7, 1600), item(1, "produto", 50, 3000, 7, 300),
  item(2, "servico", 1, 4000, 9, 1600),
  item(3, "servico", 1, 4000, 7, 1200, 4000), item(3, "bar", 60, 1000, null, 0),
];
const barbeiro = (nome: string, dias: number[], inicio: number, fim: number, almoco: [number, number] | null) =>
  ({ nome, especialidade: "", dono: false, comissao: 4000, dias, inicio, fim, almocoInicio: almoco ? almoco[0] : null, almocoFim: almoco ? almoco[1] : null });
const equipe = [{ id: 7, barbeiro: barbeiro("Lucas", [0, 1, 2, 3, 4, 5, 6], 540, 1140, [720, 780]) }, { id: 9, barbeiro: barbeiro("Pedro", [1, 2, 3, 4, 5], 540, 1080, null) }];
const perfil = { ...PERFIL_PADRAO, custosFixos: 900_000, diasMes: 30, imposto: 600, salaoParceiro: true };

test("as contas do dia: as vendas (menos o cupom e o clube), o que sai delas, o que entrou no caixa e a gaveta", () => {
  const c = contasDoDia({
    data: "2026-12-12", comandas, itens, equipe, servicos: new Map([[1, { minutos: 40, insumos: 300 }]]),
    custoDosProdutos: new Map([[50, 1500], [60, 400]]), perfil, custoMinuto: 62.4, vales: 2000,
  });
  assert.equal(c.comandas, 3);
  assert.equal(c.vendas_centavos, 11000);
  assert.equal(c.ticket_medio_centavos, 3667);
  assert.deepEqual([c.servicos_centavos, c.produtos_centavos, c.bar_centavos, c.cupons_centavos], [8000, 3000, 1000, 1000]);
  assert.deepEqual([c.clube_centavos, c.servicos_do_clube], [4000, 1]);
  assert.deepEqual([c.comissoes_centavos, c.insumos_centavos, c.taxas_centavos], [4700, 2800, 58]);
  assert.equal(c.impostos_centavos, 378, "salão-parceiro: o imposto sobre as vendas menos a cota dos barbeiros");
  assert.equal(c.custo_fixo_dia_centavos, 30000);
  assert.equal(c.sobra_centavos, 11000 - 4700 - 2800 - 58 - 378 - 30000);
  assert.deepEqual(c.por_forma, { dinheiro: 7500, pix: 1800, debito: 0, credito: 1000 });
  assert.deepEqual([c.entrou_centavos, c.sinal_centavos, c.caixinhas_centavos, c.dinheiro_esperado_centavos], [10300, 1200, 500, 5500]);
  assert.deepEqual([c.minutos_atendidos, c.minutos_turno, c.ocupacao, c.rende_minuto_centavos, c.custo_minuto_centavos], [120, 580, 2069, 58, 62]);
  const [lucas, pedro] = c.barbeiros;
  assert.deepEqual(lucas, { id: 7, nome: "Lucas", atendimentos: 2, vendas_centavos: 7000, comissao_centavos: 3100, caixinha_centavos: 500, minutos_atendidos: 80, minutos_turno: 540, ocupacao: 1481, rende_minuto_centavos: 50 });
  assert.deepEqual(pedro, { id: 9, nome: "Pedro", atendimentos: 1, vendas_centavos: 3000, comissao_centavos: 1600, caixinha_centavos: 0, minutos_atendidos: 40, minutos_turno: 40, ocupacao: 10000, rende_minuto_centavos: 75 },
    "o Pedro atendeu na folga: o turno do dia é o que ele atendeu");
});

test("as vendas do mês: a de cada barbeiro pelos itens dele, com a parte de cada um no cupom", () => {
  const v = vendasDe([{ id: 1, totalCentavos: 5000, caixinhaCentavos: 0, caixinhaBarbeiroId: null, pagamentos: [pg("cupom", 1000), pg("pix", 4000)] }],
    [item(1, "servico", 1, 4000, 7, 0), item(1, "servico", 2, 1000, 9, 0)]);
  assert.equal(v.total, 4000);
  assert.deepEqual([...v.porBarbeiro], [[7, 3200], [9, 800]]);
});

test("a meta do mês: os dias de trabalho, o ritmo, o que falta por dia e a situação", () => {
  const dias = diasDeTrabalho("2026-12-12", (d) => new Date(`${d}T12:00:00Z`).getUTCDay() !== 0);
  assert.deepEqual(dias, { total: 27, ate: 11 });
  const p = progressoDaMeta(2_500_000, 1_100_000, dias);
  assert.deepEqual(p, { meta_centavos: 2_500_000, feito_centavos: 1_100_000, pct: 4400, projecao_centavos: 2_700_000, falta_centavos: 1_400_000, por_dia_centavos: 87_500, dias_restantes: 16, situacao: "no_ritmo" });
  assert.equal(progressoDaMeta(2_500_000, 800_000, dias).situacao, "abaixo");
  const batida = progressoDaMeta(2_500_000, 2_600_000, dias);
  assert.deepEqual([batida.situacao, batida.falta_centavos, batida.por_dia_centavos], ["batida", 0, null]);
});

test("o que a tela manda: as metas (em branco tira) e a conferência da gaveta", () => {
  const m = lerMetas({ barbearia: "25.000,00", barbeiros: { 7: "8000", 9: "", 11: 0 } });
  assert.ok(m.ok);
  if (m.ok) { assert.equal(m.valor.barbearia, 2_500_000); assert.deepEqual([...m.valor.barbeiros], [[7, 800_000], [9, null], [11, null]]); }
  assert.equal(lerMetas({ barbearia: "abc" }).ok, false);
  const soBarbeiro = lerMetas({ barbeiros: { 7: "100" } });
  assert.ok(soBarbeiro.ok && soBarbeiro.valor.barbearia === undefined, "sem a da barbearia no pedido, ela não muda");
  assert.equal(lerMetas({ barbeiros: { x: "10" } }).ok, false);
  const c = lerConferencia({ data: "2026-12-12", troco: "100,00", contado: "655,00", nota: "  ok   tudo " }, "2026-12-12");
  assert.ok(c.ok && c.valor.troco === 10000 && c.valor.contado === 65500 && c.valor.nota === "ok tudo");
  assert.match((lerConferencia({ data: "2026-12-13", contado: "1" }, "2026-12-12") as { erro: string }).erro, /começou/);
  assert.match((lerConferencia({ data: "2026-12-12" }, "2026-12-12") as { erro: string }).erro, /gaveta/);
});

test("o resumo falado: os números do dia em palavras, a meta e as comandas abertas", () => {
  assert.equal(reaisFalados(124_000), "1.240 reais");
  assert.equal(reaisFalados(220, true), "2 reais e 20 centavos");
  assert.equal(reaisFalados(100), "1 real");
  assert.equal(reaisFalados(58, true), "58 centavos");
  const contas = contasDoDia({ data: "2026-12-12", comandas, itens, equipe, servicos: new Map([[1, { minutos: 40, insumos: 300 }]]), custoDosProdutos: new Map(), perfil, custoMinuto: 62, vales: 0 });
  const meta = progressoDaMeta(2_500_000, 1_100_000, { total: 27, ate: 11 });
  const fala = falaDoDia({ data: "2026-12-12", hoje: "2026-12-12", contas, meta, abertas: 2 });
  assert.match(fala, /^Hoje, a barbearia vendeu 110 reais em 3 comandas, com ticket médio de 37 reais\./);
  assert.match(fala, /As cadeiras ficaram 21% ocupadas, e cada minuto atendido rendeu 58 centavos\. O minuto da cadeira custa 62 centavos\./);
  assert.match(fala, /faltaram .* reais para pagar o dia\./);
  assert.match(fala, /Quem mais vendeu foi Lucas, com 70 reais\./);
  assert.match(fala, /Meta do mês: 44% feitos\. No ritmo de agora, o mês fecha em 27\.000 reais, acima da meta\./);
  assert.match(fala, /Atenção: 2 comandas ainda estão abertas\.$/);
  assert.equal(falaDoDia({ data: "2026-12-10", hoje: "2026-12-12", contas: { ...contas, comandas: 0 }, meta: null, abertas: 0 }), "No dia 10/12, ainda não tem comanda fechada.");
});
