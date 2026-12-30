import { test } from "node:test";
import assert from "node:assert/strict";
import { textoDoContextoVivo, comandoDa, pedidoDoComando, type DadosDoContexto } from "./contexto-vivo-regras.ts";
import { negociosParados } from "../negocios-parados-regras.ts";

const met = (deQuem: "empresa" | "vendedor") => ({
  mes: "2026-12", nome_do_mes: "dezembro de 2026", de_quem: deQuem,
  bases: { fechado_crm: { rotulo: "", total: 8000, n: 1, itens: [] }, vendas_avulsas: { rotulo: "", total: 3000, n: 1, itens: [] } },
  receita_mes: 11000,
  meta: { valor: deQuem === "empresa" ? 100000 : 20000, rotulo: deQuem === "empresa" ? "Meta da empresa (Configurações)" : "Sua cota do mês", soma_das_cotas: null, cotas_diferem_da_meta: false },
  ritmo: {} as never, projecao: { no_ritmo: 0, com_funil: 0, funil_aberto_ponderado: 0 },
  por_vendedor: [{ id: 1, nome: "Rui", receita_mes: 8000, fechado_crm: 8000, vendas_avulsas: 0, cota: 30000, pct_da_cota: 26.7 }, { id: null, nome: "Sem dono", receita_mes: 0, fechado_crm: 0, vendas_avulsas: 0, cota: null, pct_da_cota: null, negocios_sem_dono: 1 }],
  mrr: null,
});
const base = (recorte: "gestao" | "vendedor"): DadosDoContexto => ({
  tipo: "ok", recorte, metricas: met(recorte === "gestao" ? "empresa" : "vendedor") as never,
  funil: [{ etapa: "Prospecção", n: 2, valor: 20000 }],
  parados: [{ id: 1, nome: "Ana", empresa: "Acme", valor: 11000, dias_parado: 20, prioridade: 220000, lista: "Prospecção", seller_id: 2 }],
  followups: { vencidos: 1, itens: [{ titulo: "Retorno Acme", dias: 3 }] },
  propostasAguardando: recorte === "gestao" ? 2 : null,
  semDono: recorte === "gestao" ? [{ nome: "Charlie", valor: 9000, etapa: "Prospecção" }] : null,
  margem: recorte === "gestao" ? { receita: 300000, custo: 200000, lucro: 100000, margem: 3333, vendasComCusto: 1, vendasSemProduto: 0, semCusto: [] } : null,
  baseVazia: false,
});

test("gestão: receita com as parcelas, meta e %, funil, em risco, follow-ups, ranking, sem dono e margem", () => {
  const t = textoDoContextoVivo(base("gestao"));
  for (const x of ["a empresa inteira", "R$ 11.000 (fechado no CRM R$ 8.000 · vendas avulsas R$ 3.000)", "11% atingido", "Prospecção 2 (R$ 20.000)", "Em risco", "Acme — R$ 11.000 — 20 dias", "Follow-ups vencidos", "Retorno Acme (há 3 dias)", "esperando aprovação: 2", "Ranking do mês: Rui R$ 8.000 (26.7% da cota)", "1 negócio(s) aberto(s) sem dono", "Charlie", "Margem bruta do mês", "33,33%"]) assert.ok(t.includes(x), x);
});

test("vendedor: o recorte dele, sem ranking, sem sem-dono, sem margem e sem a meta da empresa", () => {
  const t = textoDoContextoVivo(base("vendedor"));
  assert.ok(t.includes("só o recorte deste vendedor") && t.includes("Sua cota do mês") && t.includes("Não há número da empresa inteira"));
  for (const x of ["Ranking", "Sem dono", "Charlie", "Margem", "Meta da empresa", "aprovação"]) assert.ok(!t.includes(x), x);
});

test("sem vínculo e base vazia dizem isso em uma linha", () => {
  assert.match(textoDoContextoVivo({ tipo: "sem_vinculo", motivo: "Seu login ainda não está ligado." }), /Sem números: Seu login/);
  assert.match(textoDoContextoVivo({ ...base("gestao"), baseVazia: true } as DadosDoContexto), /A base está vazia/);
});

test("comandos: /status, /plano e /review (com foco), outra coisa não; o pedido é só leitura", () => {
  assert.deepEqual(comandoDa("/status"), { comando: "status", resto: "" });
  assert.deepEqual(comandoDa("  /Plano  só a Acme "), { comando: "plano", resto: "só a Acme" });
  assert.equal(comandoDa("o /status do mês"), null);
  assert.equal(comandoDa("/statusx"), null);
  const p = pedidoDoComando({ comando: "plano", resto: "" });
  assert.match(p, /critério de aceite/); assert.match(p, /Somente leitura/);
  assert.match(pedidoDoComando({ comando: "review", resto: "" }), /regressão/);
});

test("parados: etapa aberta, 7+ dias sem atividade (última do histórico), por prioridade", () => {
  const agora = Date.parse("2026-12-30T12:00:00Z"), dia = 86_400_000;
  const listas = [{ id: 1, title: "Prospecção", isWon: false, isLost: false }, { id: 2, title: "Ganho", isWon: true, isLost: false }];
  const leads = [
    { id: 1, nome: "a", empresa: "A", valor: "1000", listId: 1, dataCriacao: new Date(agora - 30 * dia) },
    { id: 2, nome: "b", empresa: "B", valor: "50000", listId: 1, dataCriacao: new Date(agora - 10 * dia) },
    { id: 3, nome: "c", empresa: "C", valor: "9", listId: 2, dataCriacao: new Date(agora - 90 * dia) },
    { id: 4, nome: "d", empresa: "D", valor: "9", listId: 1, dataCriacao: new Date(agora - 90 * dia) },
  ];
  const p = negociosParados(leads, listas, [{ leadId: 4, createdAt: new Date(agora - 2 * dia) }], agora);
  assert.deepEqual(p.map((x) => x.id), [2, 1]);
  assert.equal(p[0]!.dias_parado, 10);
});
