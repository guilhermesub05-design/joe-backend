// Issue #9: o que cada plano abre, no servidor — por plano e por módulo, com o Personalizado sem o módulo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  direitosDoPacote, trocaDePacote, avisoDoRebaixamento, ofertaDeUpgrade, fraseDoBloqueio, ofertaDeCota, caminhoDaCota,
  soLeitura, pendenteFoiPago, lerPendente,
} from "./gating-regras.ts";
import { RECURSOS, type Recurso } from "./plano-regras.ts";
import { tokensPorPlano, TOKENS_POR_CONVERSA } from "./ia-carteira-regras.ts";

test("a matriz por plano: Essencial, Pro e Scale (funcionalidades, usuários, conversas de IA)", () => {
  const ess = direitosDoPacote({ plano: "pro" }), pro = direitosDoPacote({ plano: "business" }), sca = direitosDoPacote({ plano: "ultra" });
  assert.deepEqual([ess.usuarios, pro.usuarios, sca.usuarios], [5, 10, 20]);
  assert.deepEqual([ess.conversas, pro.conversas, sca.conversas], [500, 1500, 3000]);
  for (const r of ["propostas", "contratos", "analytics_bi", "dashboard", "contatos", "produtos", "copilot"]) assert.ok(ess.recursos.has(r), `Essencial tem ${r}`);
  for (const r of ["financeiro", "b2bai", "marketing", "cs", "carteira", "copilot_vivo", "governanca"]) {
    assert.ok(!ess.recursos.has(r), `Essencial não tem ${r}`);
    assert.ok(pro.recursos.has(r), `Pro tem ${r}`);
  }
  // A Marca própria é do Enterprise (sob medida) ou módulo do Personalizado: nenhum plano de venda a tem.
  assert.ok(![ess, pro, sca].some((d) => d.recursos.has("marca_propria")), "Marca própria fora dos planos de venda");
  // a cota de tokens da carteira é a franquia em conversas
  assert.equal(tokensPorPlano("").pro, 500 * TOKENS_POR_CONVERSA);
});

test("Personalizado: só o que contratou (sem o módulo, não tem), 5 usuários + extras, 500 conversas", () => {
  const sem = direitosDoPacote({ plano: "personalizado", modulos: { propostas: 1 }, avulsos: 2 });
  assert.ok(sem.recursos.has("propostas") && sem.recursos.has("kanban"));
  for (const r of ["analytics_bi", "contatos", "dashboard", "financeiro", "whatsapp"]) assert.ok(!sem.recursos.has(r), `sem o módulo, sem ${r}`);
  assert.equal(sem.usuarios, 7);
  assert.equal(sem.conversas, 500);
  assert.ok(direitosDoPacote({ plano: "personalizado", modulos: { analytics_bi: 1 } }).recursos.has("analytics_bi"));
});

test("o bloqueio traz o caminho: o plano à venda acima (com preço) ou, no Personalizado, o módulo", () => {
  const o = ofertaDeUpgrade({ plano: "pro", recurso: "financeiro" });
  assert.deepEqual(o, { tipo: "plano", plano: "business", nome: "Pro", preco: 697 });
  assert.match(fraseDoBloqueio("financeiro", o), /Hub Financeiro faz parte do plano Pro \(R\$ 697\/mês\)/);
  // do Gratuito (ou teste acabado), o primeiro à venda: o Essencial, nunca o Standard antigo
  assert.equal((ofertaDeUpgrade({ plano: "free", recurso: "contatos" }) as { plano: string }).plano, "pro");
  const m = ofertaDeUpgrade({ plano: "free", recurso: "analytics_bi", personalizado: true });
  assert.equal(m?.tipo, "modulo"); assert.equal((m as { modulo: string }).modulo, "analytics_bi");
  assert.match(fraseDoBloqueio("analytics_bi", m), /acrescente o módulo Analytics BI/);
  assert.equal(ofertaDeUpgrade({ plano: "ultra", recurso: "financeiro" }), null);
});

test("cota estourada: o plano acima com mais (ou sem limite); no Personalizado, o usuário extra", () => {
  assert.deepEqual(ofertaDeCota({ plano: "pro", cota: "usuarios" }), { tipo: "plano", plano: "business", nome: "Pro", preco: 697, limite: 10 });
  assert.deepEqual(ofertaDeCota({ plano: "pro", cota: "reunioes" }), { tipo: "plano", plano: "business", nome: "Pro", preco: 697, limite: null });
  assert.equal(ofertaDeCota({ plano: "free", cota: "usuarios", personalizado: true })?.tipo, "extra");
  assert.equal(ofertaDeCota({ plano: "ultra", cota: "usuarios" }), null);
  assert.match(caminhoDaCota(ofertaDeCota({ plano: "pro", cota: "usuarios" })), /plano Pro \(R\$ 697\/mês\) vai até 10/);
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
  assert.match(aviso, /deixa de usar .*Hub Financeiro/); assert.match(aviso, /1\.500 para 500 conversas/); assert.match(aviso, /quem já está continua/);
  // Personalizado: módulo ou usuário a mais é subida; tirar módulo é descida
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
