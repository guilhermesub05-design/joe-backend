import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cortar, formatarCatalogo, LIMITE_CITACAO, LIMITE_DIAGNOSTICO, LIMITE_MENSAGEM, linhaJaAvisado,
  mesclarBant, mesclarTemperatura, MINUTO_MINIMO_BANT, NOME_DO_GAP, normalizaAlerta, pareceEsquemaRecusado,
  resumoDoNegocio, selecionarAlertas, slug, TEMPERATURAS, TIPOS_ALERTA,
} from "./copilot-vivo-regras.ts";
import { COPILOT_VIVO_ESQUEMA, COPILOT_VIVO_PROMPT, montarEstadoVivo } from "./copilot-vivo-prompt.ts";

// As regras que sustentam o Copilot ao vivo. Se qualquer uma quebrar, o
// sintoma não é um erro no log — é o vendedor recebendo lixo num pop-up no
// meio de uma reunião com cliente. Não dá pra descobrir isso em produção.

// ── BANT acumulado ─────────────────────────────────────────────────────────

test("o que já foi confirmado nunca regride", () => {
  // Sem essa trava, o card acende e apaga alerta a cada minuto: o bloco em que
  // ninguém falou de dinheiro devolveria "budget ausente" e apagaria o que o
  // bloco anterior tinha confirmado.
  const antes = { budget: "confirmado", authority: "parcial", need: "ausente", timeline: "ausente" };
  const depois = mesclarBant(antes, { budget: "ausente", authority: "ausente", need: "ausente", timeline: "ausente" });
  assert.equal(depois.budget, "confirmado");
  assert.equal(depois.authority, "parcial");
});

test("o estado sobe quando a reunião avança", () => {
  const d = mesclarBant(
    { budget: "ausente", authority: "parcial", need: "ausente", timeline: "ausente" },
    { budget: "parcial", authority: "confirmado", need: "confirmado", timeline: "parcial" },
  );
  assert.deepEqual(d, { budget: "parcial", authority: "confirmado", need: "confirmado", timeline: "parcial" });
});

test("status inventado pelo modelo é ignorado, não gravado", () => {
  const d = mesclarBant(
    { budget: "parcial", authority: "ausente", need: "ausente", timeline: "ausente" },
    { budget: "quase", authority: "CONFIRMADO", need: null, timeline: 42 },
  );
  assert.equal(d.budget, "parcial", "valor desconhecido não pode sobrescrever o que já se sabia");
  assert.equal(d.authority, "ausente", "comparação é sensível a maiúsculas — 'CONFIRMADO' não é um status válido");
});

test("resposta vazia ou malformada não derruba o estado do BANT", () => {
  const antes = { budget: "confirmado", authority: "parcial", need: "parcial", timeline: "ausente" };
  for (const lixo of [undefined, null, {}, [], "texto", 7]) {
    assert.deepEqual(mesclarBant(antes, lixo), antes, `entrada ${JSON.stringify(lixo)} alterou o estado`);
  }
});

test("mesclarBant não modifica o objeto que recebeu", () => {
  const antes = { budget: "ausente", authority: "ausente", need: "ausente", timeline: "ausente" };
  mesclarBant(antes, { budget: "confirmado" });
  assert.equal(antes.budget, "ausente", "o estado da sessão não pode ser alterado por efeito colateral");
});

// ── Temperatura ────────────────────────────────────────────────────────────

test("o primeiro palpite de temperatura entra como veio", () => {
  for (const t of TEMPERATURAS) assert.equal(mesclarTemperatura(null, t), t);
});

test("a temperatura anda no máximo um degrau por bloco", () => {
  // Uma frase entusiasmada no minuto 2 não pode levar um lead frio a "quente":
  // o termômetro que pisca ensina o vendedor a não olhar para ele.
  assert.equal(mesclarTemperatura("frio", "quente"), "morno");
  assert.equal(mesclarTemperatura("quente", "frio"), "morno");
  assert.equal(mesclarTemperatura("morno", "quente"), "quente");
  assert.equal(mesclarTemperatura("morno", "frio"), "frio");
  assert.equal(mesclarTemperatura("quente", "quente"), "quente");
  // Dois blocos seguidos de evidência chegam lá.
  assert.equal(mesclarTemperatura(mesclarTemperatura("frio", "quente"), "quente"), "quente");
});

test("temperatura inventada ou ausente mantém a que já se sabia", () => {
  for (const lixo of [undefined, null, "", "fervendo", "QUENTE", 3, {}]) {
    assert.equal(mesclarTemperatura("morno", lixo), "morno", `entrada ${JSON.stringify(lixo)} mudou a temperatura`);
    assert.equal(mesclarTemperatura(null, lixo), null);
  }
});

// ── Alertas ────────────────────────────────────────────────────────────────

const valido = (extra: Record<string, unknown> = {}) => ({
  tipo_alerta: "gap", gap: 3, bant_item: "nenhum", spin_etapa: "nenhuma", chave: "gap-3", urgencia: "alta",
  diagnostico_ia: "A equipe sabe o padrão, mas não entrega no prazo.",
  mensagem_popup: "Quantas entregas atrasaram no último mês?",
  citacao: "o processo a gente tem, mas o pessoal atrasa",
  ...extra,
});

test("um alerta de gap legítimo passa inteiro, com o rótulo do gap", () => {
  const a = normalizaAlerta(valido());
  assert.deepEqual(a, {
    tipo_alerta: "gap", gap: 3, bant_item: null, spin_etapa: null, chave: "gap-3", urgencia: "alta",
    diagnostico_ia: "A equipe sabe o padrão, mas não entrega no prazo.",
    mensagem_popup: "Quantas entregas atrasaram no último mês?",
    citacao: "o processo a gente tem, mas o pessoal atrasa",
    rotulo: "Gap 3 · Execução",
  });
});

test("os 5 gaps têm nome, e o rótulo de cada tipo é o que o vendedor reconhece", () => {
  assert.deepEqual(Object.values(NOME_DO_GAP), ["Percepção", "Especificação", "Execução", "Comunicação", "Satisfação"]);
  assert.equal(normalizaAlerta(valido({ gap: 1, chave: "x" }))?.rotulo, "Gap 1 · Percepção");
  assert.equal(normalizaAlerta(valido({ gap: 5 }))?.rotulo, "Gap 5 · Satisfação");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "upsell", gap: 0, chave: "upsell-bi" }))?.rotulo, "Expansão");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "bant", gap: 0, bant_item: "authority" }))?.rotulo, "BANT · Decisor");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "bant", gap: 0, bant_item: "nenhum", chave: "bant-x" }))?.rotulo, "BANT");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "spin", gap: 0, spin_etapa: "implicacao" }))?.rotulo, "SPIN · Implicação");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "spin", gap: 0, spin_etapa: "necessidade" }))?.rotulo, "SPIN · Necessidade de solução");
});

test("tipo inventado é descartado, não vira outro tipo", () => {
  for (const tipo of ["objecao", "risco", "GAP", "", null, 3]) {
    assert.equal(normalizaAlerta(valido({ tipo_alerta: tipo })), null, `tipo ${JSON.stringify(tipo)} passou`);
  }
});

test("gap sem número de 1 a 5 é descartado", () => {
  for (const gap of [0, 6, -1, 2.5, "três", "", null, undefined]) {
    assert.equal(normalizaAlerta(valido({ gap })), null, `gap ${JSON.stringify(gap)} passou`);
  }
  // Sem o esquema (quando o modelo o recusa), o número pode vir como texto: "3" é 3, sem ambiguidade.
  assert.equal(normalizaAlerta(valido({ gap: "3" }))?.gap, 3);
});

test("alerta sem mensagem ou sem citação é descartado", () => {
  // A citação literal é o que separa análise de alucinação: o prompt manda,
  // mas num dia ruim do modelo quem barra é o servidor.
  assert.equal(normalizaAlerta(valido({ citacao: "" })), null);
  assert.equal(normalizaAlerta(valido({ citacao: "   " })), null);
  assert.equal(normalizaAlerta(valido({ citacao: { texto: "x" } })), null, "objeto no lugar de texto não vira '[object Object]'");
  assert.equal(normalizaAlerta(valido({ mensagem_popup: "" })), null);
  assert.equal(normalizaAlerta(valido({ mensagem_popup: 42 })), null);
});

test("urgência desconhecida cai em 'media'; diagnóstico ausente vira texto vazio", () => {
  const a = normalizaAlerta(valido({ urgencia: "urgentíssima", diagnostico_ia: null }));
  assert.equal(a?.urgencia, "media");
  assert.equal(a?.diagnostico_ia, "");
});

test("o texto é cortado no limite dos 8 segundos, sem partir palavra", () => {
  const longa = "Pergunte ".repeat(40);
  const a = normalizaAlerta(valido({ mensagem_popup: longa, diagnostico_ia: longa, citacao: longa }));
  assert.ok(a);
  assert.ok(a.mensagem_popup.length <= LIMITE_MENSAGEM, `mensagem com ${a.mensagem_popup.length}`);
  assert.ok(a.diagnostico_ia.length <= LIMITE_DIAGNOSTICO);
  assert.ok(a.citacao.length <= LIMITE_CITACAO);
  assert.match(a.mensagem_popup, /Pergunte…$/, "cortou no meio da palavra ou sem reticências");
  assert.equal(cortar("curto", 140), "curto");
  assert.equal(cortar("  espaços   demais  ", 140), "espaços demais");
  assert.equal(cortar("uma frase, cortada aqui mesmo", 20), "uma frase, cortada…");
});

test("a chave do assunto: fixa para gap e BANT, a do modelo para expansão e SPIN", () => {
  assert.equal(normalizaAlerta(valido({ chave: "qualquer-coisa" }))?.chave, "gap-3", "gap tem uma chave por número");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "bant", gap: 0, bant_item: "budget", chave: "x" }))?.chave, "bant-budget");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "upsell", gap: 0, chave: "Upsell: Módulo BI!" }))?.chave, "upsell-modulo-bi");
  assert.equal(normalizaAlerta(valido({ tipo_alerta: "spin", gap: 0, chave: "" }))?.chave, "spin-quantas-entregas-atrasaram-no-ultimo",
    "sem chave, o assunto sai do começo da mensagem");
  assert.equal(slug("Ação — Pós-venda  "), "acao-pos-venda");
  assert.ok(slug("x".repeat(90)).length <= 40);
});

test("entrada completamente inválida não lança exceção", () => {
  // Um throw aqui derrubaria o bloco inteiro e o vendedor perderia aquele
  // minuto de transcrição junto.
  for (const lixo of [undefined, null, "texto", 7, [], [valido()]]) {
    assert.doesNotThrow(() => normalizaAlerta(lixo));
    assert.equal(normalizaAlerta(lixo), null);
  }
  for (const lixo of [undefined, null, "texto", 7, {}, [null, 7, "x"]]) {
    assert.deepEqual(selecionarAlertas(lixo, []), []);
  }
});

test("repetir assunto já avisado é barrado, e o mesmo bloco não traz o assunto duas vezes", () => {
  const s = selecionarAlertas(
    [valido(), valido({ mensagem_popup: "Outra frase sobre o mesmo gap" }), valido({ tipo_alerta: "spin", gap: 0, chave: "spin-custo", urgencia: "baixa" })],
    ["gap-3"],
    { minuto: 10 },
  );
  assert.deepEqual(s.map((a) => a.chave), ["spin-custo"]);
  const t = selecionarAlertas([valido(), valido({ mensagem_popup: "Outra frase sobre o mesmo gap" })], [], { minuto: 10 });
  assert.deepEqual(t.map((a) => a.mensagem_popup), ["Quantas entregas atrasaram no último mês?"]);
});

test("no máximo 2 por bloco: os mais urgentes, na ordem em que vieram", () => {
  const s = selecionarAlertas([
    valido({ gap: 1, urgencia: "baixa" }),
    valido({ gap: 2, urgencia: "alta" }),
    valido({ gap: 3, urgencia: "media" }),
    valido({ gap: 4, urgencia: "alta" }),
  ], [], { minuto: 10 });
  assert.deepEqual(s.map((a) => a.chave), ["gap-2", "gap-4"]);
});

test("BANT faltando só vira alerta depois do aquecimento", () => {
  const bant = valido({ tipo_alerta: "bant", gap: 0, bant_item: "budget" });
  assert.deepEqual(selecionarAlertas([bant], [], { minuto: MINUTO_MINIMO_BANT - 1 }), []);
  assert.equal(selecionarAlertas([bant], [], { minuto: MINUTO_MINIMO_BANT }).length, 1);
  // O que ficou de fora pelo minuto não foi "avisado": volta a valer depois.
  const gap = valido({ gap: 2 });
  assert.deepEqual(selecionarAlertas([bant, gap], [], { minuto: 1 }).map((a) => a.chave), ["gap-2"]);
});

test("a linha de 'já avisado' leva a chave, o rótulo e o que foi dito", () => {
  const a = normalizaAlerta(valido());
  assert.ok(a);
  assert.equal(linhaJaAvisado(a), "gap-3 — Gap 3 · Execução: Quantas entregas atrasaram no último mês?");
  assert.ok(linhaJaAvisado({ ...a, mensagem_popup: "x".repeat(300) }).length <= 110);
});

// ── Contexto do bloco ──────────────────────────────────────────────────────

test("o catálogo vai uma linha por produto, por categoria e preço, e diz o que fazer quando está vazio", () => {
  const c = formatarCatalogo([
    { name: "Plano Pro", category: "Planos", price: "499.00" },
    { name: "Módulo BI", category: "Módulos", price: "150" },
    { name: "Plano Standard", category: "Planos", price: "199.9" },
    { name: "", category: "x", price: "1" },
    { name: "Consultoria", category: null, price: "0" },
  ]);
  assert.equal(c, [
    "- Consultoria",
    "- Módulo BI [Módulos] — R$ 150",
    "- Plano Standard [Planos] — R$ 199,9",
    "- Plano Pro [Planos] — R$ 499",
  ].join("\n"));
  assert.match(formatarCatalogo([]), /não cadastrou produtos: não ofereça produto nenhum/);
  const muitos = formatarCatalogo(Array.from({ length: 45 }, (_, i) => ({ name: `P${String(i).padStart(2, "0")}`, category: "A", price: 1 })), 40);
  assert.equal(muitos.split("\n").length, 41);
  assert.match(muitos, /\(\+5 outros produtos fora desta lista\)$/);
});

test("o negócio vira uma linha com o que ajuda o modelo, sem inventar o que falta", () => {
  assert.equal(
    resumoDoNegocio({ nome: "Marina", empresa: "Acme Logística", segmento: "Transporte", estagio: "negociacao", valor: "48000.00" }),
    "Acme Logística · contato: Marina · segmento: Transporte · estágio: negociação · valor em jogo: R$ 48.000",
  );
  assert.equal(resumoDoNegocio({ nome: "", empresa: "Beta", segmento: null, estagio: "prospeccao", valor: "0" }), "Beta · estágio: prospecção");
  assert.equal(resumoDoNegocio(null), "(reunião sem negócio vinculado)");
});

test("esquema recusado pelo modelo é reconhecido; cota e sobrecarga não", () => {
  assert.equal(pareceEsquemaRecusado(new Error("[400 Bad Request] Invalid JSON payload: response_json_schema")), true);
  assert.equal(pareceEsquemaRecusado(new Error("INVALID_ARGUMENT: schema not supported")), true);
  assert.equal(pareceEsquemaRecusado(new Error("429 RESOURCE_EXHAUSTED quota")), false);
  assert.equal(pareceEsquemaRecusado(new Error("503 The model is overloaded")), false);
  assert.equal(pareceEsquemaRecusado(new Error("fetch failed")), false);
});

// ── O prompt e o esquema falam a mesma língua das regras ───────────────────

test("o esquema JSON aceita exatamente os valores que o servidor aceita", () => {
  const e = COPILOT_VIVO_ESQUEMA;
  assert.deepEqual([...e.properties.temperatura_atual.enum], [...TEMPERATURAS]);
  const item = e.properties.alertas.items;
  assert.deepEqual([...item.properties.tipo_alerta.enum], [...TIPOS_ALERTA]);
  assert.equal(item.properties.gap.minimum, 0);
  assert.equal(item.properties.gap.maximum, 5);
  assert.equal(e.properties.alertas.maxItems, 2);
  assert.deepEqual([...item.required].sort(), ["bant_item", "chave", "citacao", "diagnostico_ia", "gap", "mensagem_popup", "spin_etapa", "tipo_alerta", "urgencia"]);
  // O que a API do Gemini não aceita no esquema não pode estar nele.
  assert.doesNotMatch(JSON.stringify(e), /maxLength|minLength|pattern|nullable/);
});

test("o prompt cobre os 4 tipos, os 5 gaps, a temperatura e o limite de 8 segundos", () => {
  for (const t of TIPOS_ALERTA) assert.ok(COPILOT_VIVO_PROMPT.includes(`"${t}"`), `tipo ${t} fora do prompt`);
  for (const [n, nome] of Object.entries(NOME_DO_GAP)) assert.ok(COPILOT_VIVO_PROMPT.includes(`Gap ${n}, ${nome}`), `Gap ${n} fora do prompt`);
  for (const t of TEMPERATURAS) assert.ok(COPILOT_VIVO_PROMPT.includes(`"${t}"`));
  for (const campo of ["temperatura_atual", "tipo_alerta", "diagnostico_ia", "mensagem_popup", "citacao", "chave"]) {
    assert.ok(COPILOT_VIVO_PROMPT.includes(`"${campo}"`), `campo ${campo} fora do formato do prompt`);
  }
  assert.match(COPILOT_VIVO_PROMPT, /8 SEGUNDOS/);
  assert.match(COPILOT_VIVO_PROMPT, /Só entra produto do CATÁLOGO/);
});

test("o estado do bloco leva temperatura, negócio, catálogo e o que já foi avisado", () => {
  const e = montarEstadoVivo({
    minuto: 7, temperatura: "morno", bant: { budget: "ausente", authority: "parcial" },
    jaAvisado: ["gap-3 — Gap 3 · Execução: Quantas entregas atrasaram?"], ultimasFalas: "Cliente: a gente atrasa muito",
    negocio: "Acme · estágio: negociação", catalogo: "- Plano Pro [Planos] — R$ 499",
  });
  assert.match(e, /Minuto aproximado: 7/);
  assert.match(e, /Temperatura até aqui: morno \(mantenha, salvo evidência clara neste trecho\)/);
  assert.match(e, /BANT conhecido até aqui: budget=ausente · authority=parcial/);
  assert.match(e, /# O NEGÓCIO\nAcme · estágio: negociação/);
  assert.match(e, /# CATÁLOGO DA EMPRESA DO VENDEDOR \(só isto pode ser oferecido\)\n- Plano Pro \[Planos\] — R\$ 499/);
  assert.match(e, /- gap-3 — Gap 3 · Execução: Quantas entregas atrasaram\?/);
  assert.match(e, /ÚLTIMAS FALAS ANTES DESTE TRECHO[\s\S]*Cliente: a gente atrasa muito/);
  assert.match(montarEstadoVivo({ minuto: 1, temperatura: null, bant: {}, jaAvisado: [], ultimasFalas: "", negocio: "x", catalogo: "y" }),
    /Temperatura até aqui: ainda não avaliada[\s\S]*- \(nada ainda\)/);
});
