import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classificarObjecao, detectarObjecoes, objecoesDoCopilot, memoriaDoNegocio, principalEmAberto, acaoParaObjecao,
  motivoDePerdaSugerido, padraoDoFunil, normalizar, limparTexto, COMO_CONTORNAR, MAX_POR_REUNIAO,
  type ItemDaMemoria, type Categoria,
} from "./objecoes.ts";

test("classifica objeções reais do Copilot e do vendedor na categoria certa", () => {
  const casos: [string, Categoria][] = [
    ["Achou caro perto do que paga hoje", "preco"],
    ["O preço está acima do orçamento previsto para o semestre", "preco"],
    ["Pediu desconto de 15% para fechar", "preco"],
    ["Investimento muito alto para o tamanho da operação", "preco"],
    ["Cliente está sem verba", "preco"],
    ["Está cotando com outras empresas", "concorrente"],
    ["Recebeu proposta de outro fornecedor", "concorrente"],
    ["Já usam o Pipedrive e estão satisfeitos", "concorrente"],
    ["O concorrente é mais barato", "preco"], // preço é a raiz
    ["Não é o momento, só no próximo trimestre", "timing"],
    ["Pediu para retomar em março", "timing"],
    ["Só em janeiro, depois das férias", "timing"],
    ["Vai levar para a diretoria aprovar", "decisor"],
    ["Precisa falar com o sócio antes de decidir", "decisor"],
    ["Depende de aprovação do financeiro", "decisor"],
    ["Ele não decide sozinho", "decisor"],
    ["Não conhece a empresa e tem receio de trocar", "confianca"],
    ["Já teve uma experiência ruim com outro fornecedor", "confianca"],
    ["E se não der certo com a equipe dele?", "confianca"],
    ["Não vê necessidade de trocar o sistema atual", "necessidade"], // status quo é necessidade, não concorrente
    ["A planilha resolve por enquanto", "necessidade"],
    ["Não faz sentido para o tamanho deles", "necessidade"],
    ["Contrato de 12 meses com fidelidade é longo demais", "condicoes"],
    ["Quer parcelar a implantação", "condicoes"],
    ["Multa rescisória assusta", "condicoes"],
    ["Ficou de pensar", "outra"],
  ];
  for (const [frase, esperada] of casos) assert.equal(classificarObjecao(frase), esperada, frase);
});

test("detecta numa nota só o que é sinal forte, e respeita a negação", () => {
  const cats = (t: string) => detectarObjecoes(t).map((s) => s.categoria);
  assert.deepEqual(cats("Ligação: achou caro e vai falar com o sócio"), ["preco", "decisor"]);
  assert.deepEqual(cats("Não achou caro, gostou da proposta"), [], "negação");
  assert.deepEqual(cats("Fechamos sem desconto"), [], "'sem desconto' é argumento, não objeção");
  assert.deepEqual(cats("Plano sem fidelidade agradou"), []);
  assert.deepEqual(cats("Mandei a tabela de preço por e-mail"), [], "preço sozinho é pista fraca: numa nota, não sugere");
  assert.deepEqual(cats("O cara do financeiro pediu a proposta"), [], "'o cara' não é preço");
  assert.deepEqual(cats("Ainda não falou com o sócio"), ["decisor"], "pista do decisor não é negável");
  assert.deepEqual(cats("Disse que agora não, retomar em março"), ["timing"]);
  assert.deepEqual(cats(""), []);
  // O trecho volta com o acento original, para a tela mostrar o que a pessoa escreveu.
  const [s] = detectarObjecoes("Cliente disse que o preço está alto demais");
  assert.equal(s?.categoria, "preco");
  assert.equal(s?.trecho, "preço está alto");
});

test("normalizar mantém o comprimento (a posição da pista vale no texto original)", () => {
  for (const t of ["Preço", "AÇÃO", "não é o momento", "emoji 😀 no meio", "İstanbul"]) {
    assert.equal(normalizar(t).length, t.normalize("NFC").length, t);
  }
  assert.equal(normalizar("Não É Caro"), "nao e caro");
});

test("as objeções do Copilot entram limpas na memória: status, avaliação, repetição e limite", () => {
  const r = objecoesDoCopilot([
    { objecao: "Achou caro", resposta_do_vendedor: "Mostrei o retorno", avaliacao: "resolvida" },
    { objecao: "Precisa aprovar com a diretoria", resposta_do_vendedor: null, avaliacao: "nao_respondida" },
    { objecao: "achou   caro", avaliacao: "fraca" }, // repetida na mesma reunião
    { objecao: "null" },
    null,
    "Só no ano que vem",
    { objecao: "Medo de a equipe não usar", avaliacao: "inventada" },
  ]);
  assert.deepEqual(r.map((o) => [o.categoria, o.status, o.avaliacao]), [
    ["preco", "contornada", "resolvida"],
    ["decisor", "aberta", "nao_respondida"],
    ["timing", "aberta", null],
    ["confianca", "aberta", null],
  ]);
  assert.equal(r[0]!.resposta, "Mostrei o retorno");
  assert.equal(r[0]!.contorno, "Mostrei o retorno", "resolvida na reunião: a resposta é o contorno");
  assert.equal(r[1]!.resposta, null);
  assert.equal(r[1]!.contorno, null);
  assert.deepEqual(objecoesDoCopilot("não é lista"), []);
  const muitas = Array.from({ length: 25 }, (_, i) => ({ objecao: `Objeção número ${i}` }));
  assert.equal(objecoesDoCopilot(muitas).length, MAX_POR_REUNIAO);
  assert.equal(limparTexto("  a\n\n b  "), "a b");
  assert.equal(limparTexto("x".repeat(900)).length, 500);
});

const item = (id: number, categoria: string, status: string, dia: number, extra: Partial<ItemDaMemoria> = {}): ItemDaMemoria => ({
  id, categoria, texto: `t${id}`, status, avaliacao: null, resposta: null, contorno: null, origem: "manual", operador: "Ana",
  criadoEm: new Date(Date.UTC(2026, 8, dia)), resolvidaEm: status === "contornada" ? new Date(Date.UTC(2026, 8, dia + 1)) : null,
  resolvidaPor: null, ...extra,
});

test("a memória agrupa por categoria: em aberto enquanto houver ocorrência aberta; abertas primeiro, as mais repetidas antes", () => {
  const grupos = memoriaDoNegocio([
    item(1, "preco", "contornada", 1),
    item(2, "decisor", "aberta", 5),
    item(3, "preco", "aberta", 10),
    item(4, "preco", "aberta", 12),
    item(5, "timing", "contornada", 3),
    item(6, "inventada", "aberta", 2), // categoria desconhecida vira "outra"
  ]);
  assert.deepEqual(grupos.map((g) => [g.categoria, g.status, g.vezes, g.abertas]), [
    ["preco", "aberta", 3, 2],
    ["decisor", "aberta", 1, 1],
    ["outra", "aberta", 1, 1],
    ["timing", "contornada", 1, 0],
  ]);
  assert.equal(grupos[0]!.ultima.id, 4, "a mais recente é a que aparece");
  assert.equal(grupos[0]!.resolucao?.id, 1);
  assert.equal(principalEmAberto(grupos)?.categoria, "preco");
  assert.equal(principalEmAberto(memoriaDoNegocio([item(1, "preco", "contornada", 1)])), null);
  assert.deepEqual(memoriaDoNegocio([]), []);
});

test("a próxima ação é a do manual da objeção, e o motivo de perda vem da principal em aberto", () => {
  const [g] = memoriaDoNegocio([item(1, "preco", "aberta", 1), item(2, "preco", "aberta", 2)]);
  const acao = acaoParaObjecao(g!);
  assert.match(acao, /^Objeção de preço em aberto \(levantada 2×\): /);
  assert.ok(acao.endsWith(COMO_CONTORNAR.preco));
  assert.match(acaoParaObjecao({ categoria: "decisor", vezes: 1, abertas: 1 }), /^Objeção de decisor em aberto: pedir a reunião com quem decide/);
  assert.equal(motivoDePerdaSugerido(memoriaDoNegocio([item(1, "necessidade", "aberta", 1)])), "sem_fit");
  assert.equal(motivoDePerdaSugerido(memoriaDoNegocio([item(1, "concorrente", "aberta", 1)])), "concorrente");
  assert.equal(motivoDePerdaSugerido(memoriaDoNegocio([item(1, "decisor", "aberta", 1)])), "outro");
  assert.equal(motivoDePerdaSugerido(memoriaDoNegocio([item(1, "preco", "contornada", 1)])), null, "nada em aberto: sem sugestão");
});

test("o padrão do funil: o que trava agora, o que derruba e o que foi vencido — só com amostra", () => {
  const pequeno = padraoDoFunil([
    { situacao: "aberto", categorias: ["preco"], abertas: ["preco"] },
    { situacao: "perdido", categorias: [], abertas: [], motivoPerda: "preco" },
  ]);
  assert.match(pequeno.texto, /Travando negócios em aberto agora: Preço em 1\./);
  assert.match(pequeno.texto, /Perdidos: só 1 até agora — amostra pequena/);
  assert.doesNotMatch(pequeno.texto, /ganhou/);

  const p = padraoDoFunil([
    { situacao: "aberto", categorias: ["preco", "decisor"], abertas: ["preco", "decisor"] },
    { situacao: "aberto", categorias: ["preco"], abertas: [] }, // contornada: não trava
    { situacao: "perdido", categorias: ["preco"], abertas: ["preco"], motivoPerda: "preco" }, // conta uma vez só
    { situacao: "perdido", categorias: ["concorrente"], abertas: [], motivoPerda: "preco" },
    { situacao: "perdido", categorias: [], abertas: [], motivoPerda: "sem_fit" },
    { situacao: "perdido", categorias: ["timing"], abertas: [], motivoPerda: "outro" },
    { situacao: "ganho", categorias: ["preco"], abertas: [] },
    { situacao: "ganho", categorias: [], abertas: [] },
    { situacao: "ganho", categorias: ["decisor"], abertas: [] },
  ]);
  assert.deepEqual(p.travando, { preco: 1, decisor: 1 });
  assert.deepEqual(p.perdidos, { preco: 2, concorrente: 1, necessidade: 1, timing: 1 });
  assert.equal(p.totalPerdidos, 4);
  assert.match(p.texto, /Nos 4 negócios perdidos: Preço em 2, Concorrente em 1, Timing em 1 — Preço é o que mais derruba negócio aqui\./);
  assert.match(p.texto, /Nos 3 negócios ganhos, objeções vencidas: Preço em 1, Decisor em 1\./);
  assert.match(p.texto, /Quando aparece preço, a empresa ganhou 1 de 3 \(33%\)\./);
});
