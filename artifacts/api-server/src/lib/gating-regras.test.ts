// Issue #9: o que cada plano abre, no servidor — por plano e por módulo, com o Custom sem o módulo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  direitosDoPacote, trocaDePacote, avisoDoRebaixamento, ofertaDeUpgrade, fraseDoBloqueio, ofertaDeCota, caminhoDaCota,
  soLeitura, pendenteFoiPago, lerPendente,
} from "./gating-regras.ts";
import { RECURSOS, type Recurso } from "./plano-regras.ts";
import { tokensPorPlano, TOKENS_POR_CONVERSA } from "./ia-carteira-regras.ts";

test("a matriz por plano (reformulação PME, #17): Standard, Essential, Pro e Scale — módulos, usuários e conversas de IA", () => {
  const std = direitosDoPacote({ plano: "standard" }), ess = direitosDoPacote({ plano: "pro" }), pro = direitosDoPacote({ plano: "business" }), sca = direitosDoPacote({ plano: "ultra" });
  assert.deepEqual([std.usuarios, ess.usuarios, pro.usuarios, sca.usuarios], [2, 3, 8, 15]);
  assert.deepEqual([std.conversas, ess.conversas, pro.conversas, sca.conversas], [0, 300, 1000, 2500]);
  const MATRIZ: Record<string, string[]> = {
    standard: ["kanban", "agenda", "contatos", "suporte", "whatsapp"],
    // Grade enxuta (#37): o agente (funil) no Essential; as campanhas (b2bai) no Pro.
    pro: ["funil", "propostas", "caixa", "dashboard", "ranking", "chat", "produtos", "prospeccao", "team"],
    business: ["financeiro", "governanca", "comissoes", "carteira", "analytics_bi", "marketing", "integracoes", "b2bai"],
    ultra: ["copilot", "copilot_vivo", "cs", "contratos", "marca_propria", "portais"],
  };
  const ordem = ["standard", "pro", "business", "ultra"];
  const d: Record<string, ReturnType<typeof direitosDoPacote>> = { standard: std, pro: ess, business: pro, ultra: sca };
  for (const [desde, recursos] of Object.entries(MATRIZ)) for (const r of recursos) for (const p of ordem) {
    const tem = ordem.indexOf(p) >= ordem.indexOf(desde);
    assert.equal(d[p]!.recursos.has(r), tem, `${p} ${tem ? "tem" : "não tem"} ${r}`);
  }
  // a cota de tokens da carteira é a franquia em conversas
  assert.equal(tokensPorPlano("").pro, 300 * TOKENS_POR_CONVERSA);
});

test("Custom: só o que contratou (sem o módulo, não tem), 5 usuários + extras, 500 conversas", () => {
  const sem = direitosDoPacote({ plano: "personalizado", modulos: { propostas: 1 }, avulsos: 2 });
  assert.ok(sem.recursos.has("propostas") && sem.recursos.has("kanban"));
  for (const r of ["analytics_bi", "dashboard", "financeiro", "whatsapp"]) assert.ok(!sem.recursos.has(r), `sem o módulo, sem ${r}`);
  // Issue #35: o Custom é o Gratuito com módulos, e o Gratuito (a isca) já traz os Contatos.
  assert.ok(sem.recursos.has("contatos"), "os Contatos vêm na base do Custom (o Gratuito)");
  assert.equal(sem.usuarios, 7);
  assert.equal(sem.conversas, 500);
  assert.ok(direitosDoPacote({ plano: "personalizado", modulos: { analytics_bi: 1 } }).recursos.has("analytics_bi"));
});

test("o bloqueio traz o caminho: o plano à venda acima (com preço) ou, no Custom, o módulo", () => {
  const o = ofertaDeUpgrade({ plano: "pro", recurso: "financeiro" });
  assert.deepEqual(o, { tipo: "plano", plano: "business", nome: "Pro", preco: 497 });
  assert.match(fraseDoBloqueio("financeiro", o), /Hub Financeiro faz parte do plano Pro \(R\$ 497\/mês\)/);
  // do Gratuito (ou teste acabado), o primeiro à venda: o Essential, nunca o Standard antigo
  assert.equal((ofertaDeUpgrade({ plano: "free", recurso: "contatos" }) as { plano: string }).plano, "pro");
  const m = ofertaDeUpgrade({ plano: "free", recurso: "analytics_bi", personalizado: true });
  assert.equal(m?.tipo, "modulo"); assert.equal((m as { modulo: string }).modulo, "analytics_bi");
  assert.match(fraseDoBloqueio("analytics_bi", m), /acrescente o módulo Analytics BI/);
  assert.equal(ofertaDeUpgrade({ plano: "ultra", recurso: "financeiro" }), null);
});

test("cota estourada: o plano acima com mais (ou sem limite); no Custom, o usuário extra", () => {
  assert.deepEqual(ofertaDeCota({ plano: "pro", cota: "usuarios" }), { tipo: "plano", plano: "business", nome: "Pro", preco: 497, limite: 8 });
  assert.deepEqual(ofertaDeCota({ plano: "pro", cota: "reunioes" }), { tipo: "plano", plano: "ultra", nome: "Scale", preco: 897, limite: null }, "o Copilot é do Scale");
  assert.equal(ofertaDeCota({ plano: "free", cota: "usuarios", personalizado: true })?.tipo, "extra");
  assert.equal(ofertaDeCota({ plano: "ultra", cota: "usuarios" }), null);
  assert.match(caminhoDaCota(ofertaDeCota({ plano: "pro", cota: "usuarios" })), /plano Pro \(R\$ 497\/mês\) vai até 8/);
});

test("módulo que saiu do plano: o dado continua visível para ler (GET), sem criar, mudar nem apagar", () => {
  for (const m of ["GET", "head", "OPTIONS"]) assert.equal(soLeitura(m), true, m);
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(soLeitura(m), false, m);
});

test("trocar de pacote: subir (ganha algo) espera o pagamento; descer vale na hora, com o aviso do que some", () => {
  const sobe = trocaDePacote({ plano: "pro" }, { plano: "business" });
  assert.equal(sobe.sobe, true); assert.ok(sobe.ganha.includes("Hub Financeiro"));
  assert.equal(avisoDoRebaixamento(sobe), null);
  const desce = trocaDePacote({ plano: "business" }, { plano: "pro" });
  assert.equal(desce.sobe, false);
  const aviso = avisoDoRebaixamento(desce)!;
  assert.match(aviso, /deixa de usar .*Hub Financeiro/); assert.match(aviso, /1\.000 para 300 conversas/); assert.match(aviso, /quem já está continua/);
  // Custom: módulo ou usuário a mais é subida; tirar módulo é descida
  assert.equal(trocaDePacote({ plano: "personalizado", modulos: { propostas: 1 } }, { plano: "personalizado", modulos: { propostas: 1, financeiro: 1 } }).sobe, true);
  assert.equal(trocaDePacote({ plano: "personalizado", modulos: { propostas: 1 }, avulsos: 0 }, { plano: "personalizado", modulos: { propostas: 1 }, avulsos: 1 }).sobe, true);
  assert.equal(trocaDePacote({ plano: "personalizado", modulos: { propostas: 1, financeiro: 1 } }, { plano: "personalizado", modulos: { propostas: 1 } }).sobe, false);
});

test("sem upgrade sem pagamento: a subida vale só com a fatura do valor novo paga depois do pedido", () => {
  const p = lerPendente({ plano: "business", ciclo: "mensal", avulsos: 0, modulos: null, valor: 697, em: "2027-01-10T12:00:00Z" })!;
  const cob = (o: object) => ({ status: "PENDING", value: 697, paymentDate: null, dueDate: "2027-01-10", ...o });
  assert.equal(pendenteFoiPago(p, [cob({})]), false, "em aberto");
  assert.equal(pendenteFoiPago(p, [cob({ status: "RECEIVED", value: 397, paymentDate: "2027-01-11" })]), false, "valor antigo");
  assert.equal(pendenteFoiPago(p, [cob({ status: "RECEIVED", paymentDate: "2027-01-05" })]), false, "pago antes do pedido");
  assert.equal(pendenteFoiPago(p, [cob({ status: "CONFIRMED", paymentDate: "2027-01-12" })]), true);
  assert.equal(pendenteFoiPago(null, [cob({ status: "RECEIVED" })]), false);
  assert.equal(lerPendente({ plano: 1 }), null);
});

test("nenhuma funcionalidade fica só na tela: toda uma tem porta no servidor", () => {
  const raiz = new URL("../", import.meta.url).pathname;
  const fontes = ["routes", "lib", "lib/agente"].flatMap((d) => readdirSync(raiz + d).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => readFileSync(`${raiz}${d}/${f}`, "utf8"))).join("\n");
  // Livres ou sem rota própria: Kanban e Agenda são de todos os planos; o Suporte atende todo mundo (é o
  // caminho de quem foi bloqueado); o Ranking é a conta da tela sobre /sellers (porta da Equipe); o
  // Dashboard lê a fonte única (/metricas, também do Kanban e do JOE) e tem porta no resumo semanal.
  const livres = new Set(["kanban", "agenda", "suporte", "ranking"]);
  const sem = (Object.keys(RECURSOS) as Recurso[]).filter((r) => !livres.has(r)
    && !new RegExp(`exigeRecurso\\("${r}"|recursoComLicenca\\("${r}"|empresaTemRecurso\\([^)]*"${r}"|: "${r}"[,\\s]`).test(fontes));
  assert.deepEqual(sem, [], `sem porta no servidor: ${sem.join(", ")}`);
});
