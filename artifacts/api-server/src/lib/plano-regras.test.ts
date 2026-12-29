import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COTAS, NOME_PLANO, PLANOS, RECURSOS,
  dentroDaCota, diasAteRenovar, inicioDoMes, planoAtende, planosDoRecurso, vereditoDeUso,
} from "./plano-regras.ts";

// ── Por que estes testes existem ───────────────────────────────────────────
//
// O bug mais recorrente deste projeto não é lógica difícil: é a mesma regra
// escrita em dois lugares que discordam. O cadeado do Copilot aceso no plano
// Pro, a tabela de cotas em três cópias, dois index.html divergentes. Todos
// passaram por revisão humana sem ninguém notar, porque cada metade estava
// certa isoladamente.
//
// Nada aqui usa banco, rede ou navegador — roda com `node --test` em
// milissegundos. Um teste que precisa de infraestrutura é um teste que
// ninguém roda.

// ── Ordem dos planos ───────────────────────────────────────────────────────

test("planoAtende respeita a hierarquia e é reflexivo", () => {
  assert.equal(planoAtende("pro", "free"), true);
  assert.equal(planoAtende("pro", "standard"), true);
  assert.equal(planoAtende("standard", "pro"), false);
  assert.equal(planoAtende("free", "standard"), false);
  for (const p of PLANOS) assert.equal(planoAtende(p, p), true, `${p} deve atender a si mesmo`);
});

// ── Integridade da matriz ──────────────────────────────────────────────────
//
// Estes dois são os que pegam o erro do cadeado do Copilot: um recurso novo
// declarado com plano mínimo inválido, ou uma cota que só existe em dois dos
// três planos.

test("todo recurso aponta para um plano que existe", () => {
  for (const [nome, def] of Object.entries(RECURSOS)) {
    assert.ok(PLANOS.includes(def.minimo), `recurso ${nome} tem minimo inválido: ${def.minimo}`);
    assert.ok(def.nome.length > 0, `recurso ${nome} precisa de um nome legível para a mensagem de erro`);
  }
});

test("todo plano declara as três cotas, e elas nunca diminuem ao subir de plano", () => {
  const itens = ["reunioes", "vendedores", "propostas"] as const;
  for (const p of PLANOS) {
    for (const i of itens) {
      assert.ok(i in COTAS[p], `plano ${p} não declara a cota ${i}`);
    }
  }
  // null = ilimitado, então vale como infinito na comparação.
  const num = (v: number | null) => (v === null ? Infinity : v);
  for (let k = 1; k < PLANOS.length; k++) {
    const menor = COTAS[PLANOS[k - 1]!]!, maior = COTAS[PLANOS[k]!]!;
    for (const i of itens) {
      assert.ok(
        num(maior[i]) >= num(menor[i]),
        `${PLANOS[k]} oferece menos ${i} que ${PLANOS[k - 1]} — plano de cima nunca pode ter cota menor`,
      );
    }
  }
});

test("todo plano tem nome legível", () => {
  for (const p of PLANOS) assert.ok((NOME_PLANO[p] ?? "").length > 0);
});

// ── Cota ───────────────────────────────────────────────────────────────────

test("dentroDaCota compara com < e não com <=", () => {
  // O Pro cobre 10 reuniões (melhorias-54: o que era do Standard): com 9 usadas
  // pode analisar, com 10 não pode. Trocar < por <= aqui daria uma reunião de
  // brinde em todo plano — o tipo de erro que só aparece na fatura do Gemini.
  // Reformulação PME (#17): no Essential ("pro") o limite é de 3 usuários; a Equipe não tem teto próprio.
  assert.equal(dentroDaCota("pro", "usuarios", 2), true);
  assert.equal(dentroDaCota("pro", "usuarios", 3), false);
  assert.equal(dentroDaCota("standard", "usuarios", 1), true);
  assert.equal(dentroDaCota("standard", "usuarios", 2), false);
  assert.equal(dentroDaCota("pro", "vendedores", 500), true);
});

test("cota zero não deixa passar nem a primeira", () => {
  // O Gratuito não abre mais Copilot nem Propostas, e a cota diz o mesmo. Se
  // alguém trocar o `<` por `<=`, zero viraria "uma de brinde" e o Gratuito
  // passaria a queimar modelo sem ninguém perceber.
  assert.equal(dentroDaCota("free", "reunioes", 0), false);
  assert.equal(dentroDaCota("free", "propostas", 0), false);
  assert.equal(dentroDaCota("free", "vendedores", 0), true, "vendedores o Gratuito tem: 1");
});

test("cota nula é ilimitada, não zero", () => {
  // Reformulação PME (#17): o Copilot (reuniões) é do Scale.
  assert.equal(COTAS.ultra.reunioes, null);
  assert.equal(dentroDaCota("ultra", "reunioes", 0), true);
  assert.equal(dentroDaCota("ultra", "reunioes", 99999), true);
});

// ── Veredito ───────────────────────────────────────────────────────────────

test("REGRA DE OURO: a recomendação sabe dizer 'fica onde está'", () => {
  // Se esta falhar, a tela de Planos virou propaganda. Uma recomendação que
  // sempre aponta pro plano de cima é percebida como venda na primeira visita,
  // e aí o cliente deixa de acreditar também nas vezes em que ela está certa.
  //
  // Depois do corte isto ficou MAIS importante, não menos: o Gratuito ficou
  // estreito, e a tentação de empurrar todo mundo para cima aumentou.
  const v = vereditoDeUso("free", { reunioes: 0, vendedores: 1, propostas: 0 });
  assert.equal(v.plano_recomendado, "free");
  assert.equal(v.cabe_no_atual, true);
  assert.deepEqual(v.motivos, []);
});

test("uso que cabe no plano atual nunca recomenda subir", () => {
  const casos = [
    ["free", { reunioes: 0, vendedores: 1, propostas: 0 }],
    ["standard", { reunioes: 0, vendedores: 2, propostas: 0 }],
    ["pro", { reunioes: 0, vendedores: 15, propostas: 400 }],
    // (o Pro não tem cota própria que o Essential não tenha: o mesmo uso cabe no Essential, e a tela diz isso)
    ["ultra", { reunioes: 900, vendedores: 900, propostas: 900 }],
  ] as const;
  for (const [plano, uso] of casos) {
    const v = vereditoDeUso(plano, uso);
    assert.equal(v.cabe_no_atual, true, `${plano} deveria comportar ${JSON.stringify(uso)}`);
    assert.equal(v.plano_recomendado, plano);
  }
});

test("recomenda o MENOR plano que comporta o uso, não o maior possível", () => {
  // 2 vendedores estouram o Gratuito mas cabem no Standard. A recomendação
  // deve parar no Standard — puxar pro Pro aqui seria vender demais.
  const v = vereditoDeUso("free", { reunioes: 0, vendedores: 2, propostas: 0 });
  assert.equal(v.plano_recomendado, "standard");
  assert.equal(v.cabe_no_atual, false);
  // Com propostas, o menor que comporta é o Pro — e não o Business.
  assert.equal(vereditoDeUso("free", { reunioes: 0, vendedores: 5, propostas: 2 }).plano_recomendado, "pro");
});

test("quando estoura, cada motivo cita o número real do cliente", () => {
  // O número do próprio cliente é o que faz a recomendação virar constatação
  // em vez de opinião. Cada motivo tem que carregar o dele.
  const v = vereditoDeUso("free", { reunioes: 12, vendedores: 5, propostas: 9 });
  assert.equal(v.plano_recomendado, "ultra"); // reformulação PME (#17): o Copilot (reuniões) só no Scale
  assert.equal(v.motivos.length, 3);
  assert.ok(v.motivos.some((m) => m.includes("5 vendedores") && m.includes("cobre 1")),
    "vendedores o Gratuito ainda tem, então a frase é de limite estourado");
  assert.ok(v.motivos.some((m) => m.includes("12 reuniões") && m.includes("não inclui")));
  assert.ok(v.motivos.some((m) => m.includes("9 propostas") && m.includes("não inclui")));
});

test("no Standard, estouro de cota volta a falar de limite", () => {
  // O Standard TEM vendedores (2), então lá a conversa é outra: não é
  // "não vem no seu plano", é "você passou do que ele cobre".
  const v = vereditoDeUso("standard", { reunioes: 0, vendedores: 5, propostas: 0 });
  const texto = v.motivos.join(" ");
  assert.match(texto, /5 vendedores/);
  assert.match(texto, /cobre 2/);
  assert.equal(/não inclui/.test(texto), false);
});

test("o Scale nunca produz motivo, e o Pro só pelo Copilot (que é do Scale)", () => {
  assert.deepEqual(vereditoDeUso("ultra", { reunioes: 5000, vendedores: 5000, propostas: 5000 }).motivos, []);
  const v = vereditoDeUso("business", { reunioes: 0, vendedores: 5000, propostas: 5000 });
  assert.deepEqual(v.motivos, []);
  assert.equal(v.cabe_no_atual, true);
});

// ── Janela do mês ──────────────────────────────────────────────────────────

test("inicioDoMes zera o horário e cai no dia 1º", () => {
  const d = inicioDoMes(new Date(2026, 8, 17, 23, 45, 12, 999));
  assert.equal(d.getDate(), 1);
  assert.equal(d.getMonth(), 8);
  assert.equal(d.getHours() + d.getMinutes() + d.getSeconds() + d.getMilliseconds(), 0);
});

test("diasAteRenovar vira o ano em dezembro", () => {
  // Dezembro é o caso que quebra quem soma 1 ao mês sem tratar o ano.
  assert.equal(diasAteRenovar(new Date(2026, 11, 31, 10, 0, 0)), 1);
  assert.equal(diasAteRenovar(new Date(2026, 0, 31, 10, 0, 0)), 1);
});

test("diasAteRenovar nunca devolve zero", () => {
  // Zero dias viraria "renova em 0 dias" na tela, que não quer dizer nada.
  for (const dia of [1, 15, 28, 31]) {
    const d = new Date(2026, 0, dia, 23, 59, 59);
    assert.ok(diasAteRenovar(d) >= 1, `dia ${dia} devolveu menos de 1`);
  }
});

// ── O cardápio do Gratuito ─────────────────────────────────────────────────
//
// Esta é a decisão de produto escrita por extenso. O Gratuito é um CRM
// completo para organizar o próprio funil; o que se paga é o que produz
// conteúdo (proposta, contrato, disparo) e o que consome IA.
//
// A tabela abaixo é a fonte: cada item do menu, o recurso que o governa (ou
// null, quando nenhum plano fecha aquilo) e se o Gratuito abre. Ela existe
// porque "some um item do menu e ninguém acha o motivo" é o defeito clássico
// aqui — com a tabela, o motivo tem endereço.

const MENU: { aba: string; recurso: string | null; minimo: "free" | "standard" | "pro" | "business" | "ultra" }[] = [
  // ── Gratuito (melhorias-54: só o Kanban e a Agenda, mais o que nunca fecha) ──
  { aba: "kanban",    recurso: "kanban",       minimo: "free" },
  { aba: "agenda",    recurso: "agenda",       minimo: "free" },
  { aba: "users",     recurso: null,           minimo: "free" },
  { aba: "settings",  recurso: null,           minimo: "free" },
  // Planos fica aberto no Gratuito por um motivo comercial, não técnico: é a
  // tela por onde o cliente assina. Fechá-la tranca a porta pela qual o
  // dinheiro entra, e o único caminho para virar pagante passaria a ser falar
  // com alguém.
  { aba: "planos",    recurso: null,           minimo: "free" },

  // ── Reformulação PME (#17, 26/12/2026) ──
  // Standard R$ 99: o básico, com o WhatsApp manual e sem o agente de IA.
  { aba: "contatos",  recurso: "contatos",     minimo: "free" },  // issue #35: a isca
  { aba: "suporte",   recurso: "suporte",      minimo: "standard" },
  { aba: "whatsapp",  recurso: "whatsapp",     minimo: "standard" },
  // Essential R$ 297: o JOE AI, Propostas, E-mail, Equipe e metas.
  { aba: "b2bai",     recurso: "b2bai",        minimo: "business" },  // #37: campanhas no Pro
  { aba: "team",      recurso: "team",         minimo: "pro" },
  { aba: "ranking",   recurso: "ranking",      minimo: "pro" },
  { aba: "caixa",     recurso: "caixa",        minimo: "pro" },
  { aba: "dashboard", recurso: "dashboard",    minimo: "pro" },
  { aba: "produtos",  recurso: "produtos",     minimo: "pro" },
  { aba: "chat",      recurso: "chat",         minimo: "pro" },
  { aba: "propostas", recurso: "propostas",    minimo: "pro" },
  { aba: "prospeccao", recurso: "prospeccao",  minimo: "pro" },
  // Pro R$ 497: o caixa, a margem, as comissões e a carteira.
  { aba: "financeiro", recurso: "financeiro",  minimo: "business" },
  { aba: "governanca", recurso: "governanca",  minimo: "business" },
  { aba: "comissoes",  recurso: "comissoes",   minimo: "business" },
  { aba: "margem",     recurso: "margem",      minimo: "business" },
  { aba: "carteira",   recurso: "carteira",    minimo: "business" },
  { aba: "analytics",  recurso: "analytics_bi", minimo: "business" },
  { aba: "marketing",  recurso: "marketing",   minimo: "business" },
  { aba: "hubspot",    recurso: "integracoes", minimo: "business" },
  { aba: "funil",      recurso: "funil",       minimo: "pro" },  // #37: o agente no Essential
  // Scale R$ 897: Copilot, CS, Contratos, a marca própria e o portal do cliente.
  { aba: "copilot",    recurso: "copilot",     minimo: "ultra" },
  { aba: "cs",         recurso: "cs",          minimo: "ultra" },
  { aba: "contratos",  recurso: "contratos",   minimo: "ultra" },
  { aba: "marca",      recurso: "marca_propria", minimo: "ultra" },
  { aba: "portais",    recurso: "portais",     minimo: "ultra" },
];

test("cada item do menu exige exatamente o plano decidido", () => {
  // Não basta conferir o Gratuito: mover um item de Pro para Standard também é
  // mudança de preço, e sem esta asserção passaria sem ninguém notar.
  for (const { aba, recurso, minimo } of MENU) {
    const exigido = recurso === null ? "free" : RECURSOS[recurso as keyof typeof RECURSOS].minimo;
    assert.equal(exigido, minimo, `${aba} exige ${exigido} e a decisão foi ${minimo}`);
  }
});

test("o Gratuito abre exatamente seis itens — o Kanban, os Contatos, a Agenda e o que nunca fecha (issue #35)", () => {
  const abertos = MENU.filter(({ recurso }) =>
    recurso === null || planoAtende("free", RECURSOS[recurso as keyof typeof RECURSOS].minimo),
  ).map((m) => m.aba);
  assert.deepEqual(abertos.sort(), ["agenda", "contatos", "kanban", "planos", "settings", "users"]);
});

test("todo recurso da matriz aparece no menu, e vice-versa", () => {
  // Sem isto, alguém acrescenta um recurso em RECURSOS e ele fica sem lugar na
  // tela — ou tira um do menu e deixa a trava órfã no servidor. Nos dois casos
  // a regra continua "certa" e o produto fica errado.
  const noMenu = new Set(MENU.map((m) => m.recurso).filter(Boolean));
  for (const chave of Object.keys(RECURSOS)) {
    if (chave === "copilot_vivo") continue;   // não é item de menu: vive dentro do Copilot
    assert.ok(noMenu.has(chave), `o recurso ${chave} não tem item de menu`);
  }
  for (const chave of noMenu) {
    assert.ok(chave! in RECURSOS, `o menu aponta para o recurso ${chave}, que não existe na matriz`);
  }
});

test("o Scale abre tudo", () => {
  // Um plano de topo que fecha alguma coisa é sempre erro de digitação.
  // Reformulação PME (#17): a marca própria entra no Scale.
  for (const def of Object.values(RECURSOS)) assert.equal(planoAtende("ultra", def.minimo), true);
  assert.deepEqual(planosDoRecurso("marca_propria"), ["ultra"]);
});

// ── Coerência entre acesso e cota ──────────────────────────────────────────

test("recurso fechado num plano não pode ter cota positiva nele", () => {
  // A invariante que impede o defeito que este arquivo inteiro existe para
  // evitar: acesso dizendo uma coisa e cota dizendo outra. "Gratuito: até 5
  // propostas/mês" escrito na tela de um plano que não abre Propostas é uma
  // promessa que o produto não cumpre — e ninguém descobre pelo código, só
  // pela reclamação do cliente.
  const amarras: { recurso: keyof typeof RECURSOS; cota: "reunioes" | "propostas" }[] = [
    { recurso: "copilot",   cota: "reunioes" },
    { recurso: "propostas", cota: "propostas" },
  ];
  for (const p of PLANOS) {
    for (const { recurso, cota } of amarras) {
      if (planoAtende(p, RECURSOS[recurso].minimo)) continue;
      assert.equal(
        COTAS[p][cota], 0,
        `o plano ${p} não abre ${recurso}, então a cota de ${cota} tem que ser 0 e está ${COTAS[p][cota]}`,
      );
    }
  }
});

test("plano que abre o recurso precisa de cota para usá-lo", () => {
  // O espelho do teste acima: cota 0 num plano que ABRE o recurso deixaria a
  // tela liberada e toda ação recusada — pior que fechar, porque parece bug.
  const amarras: { recurso: keyof typeof RECURSOS; cota: "reunioes" | "propostas" }[] = [
    { recurso: "copilot",   cota: "reunioes" },
    { recurso: "propostas", cota: "propostas" },
  ];
  for (const p of PLANOS) {
    for (const { recurso, cota } of amarras) {
      if (!planoAtende(p, RECURSOS[recurso].minimo)) continue;
      const limite = COTAS[p][cota];
      assert.ok(limite === null || limite > 0, `o plano ${p} abre ${recurso} mas dá cota ${limite} de ${cota}`);
    }
  }
});

// ── A frase do veredito quando a cota é zero ───────────────────────────────

test("cota zero vira 'não inclui', não 'cobre 0'", () => {
  const v = vereditoDeUso("free", { reunioes: 0, vendedores: 1, propostas: 3 });
  const texto = v.motivos.join(" ");
  assert.match(texto, /não inclui propostas/, `saiu: ${texto}`);
  assert.equal(/cobre 0/.test(texto), false, "'cobre 0' não quer dizer nada para quem lê");
  assert.equal(v.cabe_no_atual, false);
  assert.equal(v.plano_recomendado, "pro", "Propostas abrem no Pro (melhorias-54)");
});
