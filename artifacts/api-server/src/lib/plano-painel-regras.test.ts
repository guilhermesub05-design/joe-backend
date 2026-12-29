import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  COTAS, MATRIZ_PADRAO, PLANOS, RECURSOS, cotasEfetivas, cotasEfetivasPorPlano,
  dentroDaCota, planosDoRecurso, planoParaLiberar, temNoPlano, vereditoDeUso, type Matriz, type Plano, type Recurso,
} from "./plano-regras.ts";
import {
  CONSOMEM_MODELO, aplicarMudancas, assinaturaDasMudancas, empresasPorPlano, resumoDoImpacto,
  validarMudancas, violacoesDeDependencia,
} from "./plano-painel-regras.ts";

const BASE: Record<Plano, number> = { free: 40, standard: 12, pro: 3, business: 0, ultra: 0 };
// "a partir de": o plano e todos os de cima — o jeito antigo de escrever uma linha.
const aPartir = (p: Plano): Plano[] => PLANOS.slice(PLANOS.indexOf(p));
const M = (recurso: Recurso, de: Plano, para: Plano) => ({ recurso, de: aPartir(de), para: aPartir(para) });

// ── A cota obedece ao acesso ───────────────────────────────────────────────

describe("cotasEfetivas: a matriz diz SE, a cota diz QUANTO", () => {
  test("com a matriz padrão, nada muda em relação às cotas do código", () => {
    // O padrão foi escrito com cota e acesso concordando. Se cotasEfetivas
    // alterasse alguma coisa aqui, o comportamento de hoje mudaria sem
    // ninguém mexer no painel.
    for (const p of PLANOS) assert.deepEqual(cotasEfetivas(p), COTAS[p], p);
  });

  test("liberar o Copilot no Gratuito dá cota de verdade, não 'limite 0'", () => {
    // O defeito que motivou a função: o painel diria "liberado" e a rota do
    // Copilot recusaria com limite 0.
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: "free" };
    const c = cotasEfetivas("free", m);
    // Reformulação PME (#17): o Copilot é do Scale (ilimitado): liberado no Gratuito, herda o ilimitado.
    assert.equal(c.reunioes, COTAS.ultra.reunioes, "herda a cota do primeiro plano de cima que mede (o Scale)");
    assert.ok((c.reunioes ?? 1) > 0);
  });

  test("subir o Copilot para o Business zera a cota do Pro", () => {
    // O outro sentido do defeito: a rota só olhava a cota, e o Pro
    // continuaria usando com 10 reuniões.
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: "business" };
    assert.equal(cotasEfetivas("pro", m).reunioes, 0);
    assert.equal(cotasEfetivas("business", m).reunioes, null, "o Business continua ilimitado");
  });

  test("liberar Propostas no Gratuito herda o 'ilimitado' do Standard", () => {
    const m: Matriz = { ...MATRIZ_PADRAO, propostas: "free" };
    assert.equal(cotasEfetivas("free", m).propostas, null);
  });

  test("aberto e sem nenhum plano acima com cota: ilimitado, nunca 0", () => {
    // Com a tabela de hoje isto não acontece (o Pro é sempre ilimitado), e é
    // por isso que a tabela entra como parâmetro: a regra tem que valer para a
    // tabela de amanhã. Zero num plano que ABRE a funcionalidade é exatamente
    // o "liberado com limite 0" que cotasEfetivas existe para impedir.
    const tabela = { ...COTAS, pro: { ...COTAS.pro, reunioes: 0 } };
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: "pro" };
    assert.equal(cotasEfetivas("pro", m, tabela).reunioes, null);
  });

  test("vendedores não é medida de funcionalidade nenhuma — a matriz não toca", () => {
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: "free", propostas: "pro" };
    for (const p of PLANOS) assert.equal(cotasEfetivas(p, m).vendedores, COTAS[p].vendedores);
  });

  test("PROPRIEDADE: em QUALQUER matriz, acesso e cota concordam", () => {
    // Percorre todas as 3×3 combinações de onde Copilot e Propostas podem
    // estar. Para cada plano: fechado ⇒ cota 0; aberto ⇒ cota positiva ou
    // ilimitada. É a invariante do plano-regras.test.ts, só que agora para
    // qualquer coisa que o painel possa gravar — não só para o padrão.
    for (const copilot of PLANOS) {
      for (const propostas of PLANOS) {
        const m: Matriz = { ...MATRIZ_PADRAO, copilot, propostas };
        for (const p of PLANOS) {
          const c = cotasEfetivas(p, m);
          for (const [item, rec] of [["reunioes", "copilot"], ["propostas", "propostas"]] as const) {
            const aberto = temNoPlano(p, rec, m);
            const cota = c[item];
            if (aberto) assert.ok(cota === null || cota > 0, `${p} abre ${rec} (copilot=${copilot}, propostas=${propostas}) mas a cota é ${cota}`);
            else assert.equal(cota, 0, `${p} não abre ${rec} mas a cota é ${cota}`);
          }
        }
      }
    }
  });

  test("PROPRIEDADE: plano de cima nunca tem cota efetiva menor que o de baixo", () => {
    const num = (v: number | null) => (v === null ? Infinity : v);
    for (const copilot of PLANOS) {
      for (const propostas of PLANOS) {
        const t = cotasEfetivasPorPlano({ ...MATRIZ_PADRAO, copilot, propostas });
        for (let k = 1; k < PLANOS.length; k++) {
          for (const item of ["reunioes", "vendedores", "propostas"] as const) {
            assert.ok(num(t[PLANOS[k]!][item]) >= num(t[PLANOS[k - 1]!][item]),
              `${PLANOS[k]} tem menos ${item} que ${PLANOS[k - 1]} com copilot=${copilot}, propostas=${propostas}`);
          }
        }
      }
    }
  });

  test("o veredito julga pela cota efetiva quando ela é passada", () => {
    // Sem isto a tela de Planos diria "cabe no Gratuito" usando a cota de
    // código, enquanto a trava aplicaria a efetiva.
    const m: Matriz = { ...MATRIZ_PADRAO, propostas: "free" };
    const uso = { reunioes: 0, vendedores: 1, propostas: 7 };
    assert.equal(vereditoDeUso("free", uso).cabe_no_atual, false, "pela cota de código, 7 propostas não cabem");
    assert.equal(vereditoDeUso("free", uso, cotasEfetivasPorPlano(m)).cabe_no_atual, true,
      "com Propostas liberadas no Gratuito, cabem");
  });

  test("dentroDaCota também aceita a cota efetiva", () => {
    // Nenhuma rota usa dentroDaCota hoje — por isso mesmo: quem usar amanhã
    // não pode herdar, calado, a tabela do código em vez da matriz do banco.
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: "free" };
    assert.equal(dentroDaCota("free", "reunioes", 0), false, "pela cota de código, o Gratuito não tem reunião");
    assert.equal(dentroDaCota("free", "reunioes", 0, cotasEfetivasPorPlano(m)), true,
      "com o Copilot liberado no Gratuito, a primeira reunião passa");
    assert.equal(dentroDaCota("free", "reunioes", 999, cotasEfetivasPorPlano(m)), true,
      "e a cota herdada do Scale é ilimitada (reformulação PME, #17)");
  });
});

// ── Validação do pedido ────────────────────────────────────────────────────

describe("validarMudancas", () => {
  test("só o que difere vira mudança", () => {
    const { mudancas, recusadas } = validarMudancas(
      { whatsapp: "business", copilot: "ultra", ranking: "pro" }, MATRIZ_PADRAO);
    assert.deepEqual(mudancas, [M("whatsapp", "standard", "business")]);
    assert.deepEqual(recusadas, []);
  });

  test("recurso inventado é recusado com nome, nunca aceito calado", () => {
    const { mudancas, recusadas } = validarMudancas({ tudo_de_graca: "free" }, MATRIZ_PADRAO);
    assert.deepEqual(mudancas, []);
    assert.match(recusadas[0]!, /tudo_de_graca/);
  });

  test("plano digitado errado é recusado", () => {
    const { mudancas, recusadas } = validarMudancas({ propostas: "premium" }, MATRIZ_PADRAO);
    assert.deepEqual(mudancas, []);
    assert.match(recusadas[0]!, /premium/);
  });

  test("'__proto__' e 'constructor' não passam por recurso", () => {
    // Chave que existe em todo objeto JavaScript. Um `in` descuidado no lugar
    // do hasOwnProperty aceitaria "constructor" como funcionalidade.
    const pedido = JSON.parse('{"__proto__":"free","constructor":"free","toString":"free"}');
    const { mudancas } = validarMudancas(pedido, MATRIZ_PADRAO);
    assert.deepEqual(mudancas, []);
  });

  test("pedido que não é mapa é recusado inteiro", () => {
    for (const ruim of [null, undefined, "free", 3, ["propostas", "free"]]) {
      const r = validarMudancas(ruim, MATRIZ_PADRAO);
      assert.deepEqual(r.mudancas, []);
      assert.equal(r.recusadas.length, 1, JSON.stringify(ruim));
    }
  });

  test("a mudança parte da matriz EM VIGOR, não do padrão do código", () => {
    // Se o banco já tem Propostas no Pro, pedir "pro" não é mudança; pedir
    // "standard" é voltar — e o "de" tem que dizer "pro".
    const vigente: Matriz = { ...MATRIZ_PADRAO, whatsapp: "pro" };
    assert.deepEqual(validarMudancas({ whatsapp: "pro" }, vigente).mudancas, []);
    assert.deepEqual(validarMudancas({ whatsapp: "standard" }, vigente).mudancas,
      [M("whatsapp", "pro", "standard")]);
  });
});

// ── Aplicar ────────────────────────────────────────────────────────────────

test("aplicarMudancas não altera a matriz original", () => {
  const original: Matriz = { ...MATRIZ_PADRAO };
  const nova = aplicarMudancas(original, [M("propostas", "pro", "business")]);
  assert.deepEqual(nova.propostas, ["business", "ultra"]);
  assert.equal(original.propostas, "pro");
});

// ── Resumo do impacto ──────────────────────────────────────────────────────

describe("resumoDoImpacto — o que a tela mostra antes de gravar", () => {
  test("descer uma funcionalidade: quem ganha e quantas empresas", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [M("propostas", "standard", "free")], BASE);
    const it = r.itens[0]!;
    assert.deepEqual(it.ganham, ["free"]);
    assert.deepEqual(it.perdem, []);
    assert.equal(it.empresasGanham, 40);
    assert.equal(r.empresasAfetadas, 40);
  });

  test("subir uma funcionalidade: quem perde, e o alerta de interrupção", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [M("whatsapp", "standard", "pro")], BASE);
    const it = r.itens[0]!;
    assert.deepEqual(it.perdem, ["standard"]);
    assert.equal(it.empresasPerdem, 12);
    assert.ok(r.alertas.some((a) => /12 empresas perdem/.test(a)), r.alertas.join(" | "));
  });

  test("a cota que passa a valer aparece no resumo", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [M("copilot", "pro", "free")], BASE);
    const c = r.cotas.find((x) => x.plano === "free" && x.item === "reunioes");
    assert.ok(c, "a mudança de cota do Gratuito tem que aparecer");
    assert.equal(c!.antes, 0);
    assert.equal(c!.depois, COTAS.ultra.reunioes);
  });

  test("funcionalidade que consome IA descendo de plano dispara alerta", () => {
    for (const rec of CONSOMEM_MODELO) {
      const de = RECURSOS[rec].minimo;
      if (de === "free") continue;
      const r = resumoDoImpacto(MATRIZ_PADRAO, [M(rec, de, "free")], BASE);
      assert.ok(r.alertas.some((a) => /consome modelo de IA/.test(a)), `${rec}: ${r.alertas.join(" | ")}`);
    }
  });

  test("funcionalidade que NÃO consome IA descendo não dispara o alerta de custo", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [M("produtos", "standard", "free")], BASE);
    assert.equal(r.alertas.some((a) => /consome modelo/.test(a)), false);
  });

  test("empresas afetadas não conta a mesma empresa duas vezes", () => {
    // Duas mudanças tocando o Gratuito: são as mesmas 40 empresas.
    const r = resumoDoImpacto(MATRIZ_PADRAO, [
      M("propostas", "standard", "free"),
      M("produtos", "standard", "free"),
    ], BASE);
    assert.equal(r.empresasAfetadas, 40);
  });

  test("uma mudança que desce e outra que sobe somam planos diferentes", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [
      M("propostas", "standard", "free"),
      M("whatsapp", "standard", "pro"),
    ], BASE);
    assert.equal(r.empresasAfetadas, 40 + 12);
  });

  test("sem mudança, nada a mostrar", () => {
    const r = resumoDoImpacto(MATRIZ_PADRAO, [], BASE);
    assert.deepEqual(r, { itens: [], cotas: [], alertas: [], empresasAfetadas: 0 });
  });

  test("plano AUSENTE da contagem conta zero, não NaN", () => {
    // A contagem sai de um GROUP BY no banco, e plano sem empresa nenhuma
    // simplesmente não tem linha. A chave falta — e sem o `?? 0` a soma vira
    // NaN, e a tela escreveria "NaN empresas afetadas".
    const soGratuito = { free: 7 } as unknown as Record<Plano, number>;
    const r = resumoDoImpacto(MATRIZ_PADRAO, [
      M("propostas", "standard", "free"),
      M("whatsapp", "standard", "pro"),
    ], soGratuito);
    assert.equal(r.itens[1]!.empresasPerdem, 0, "Standard ausente conta zero");
    assert.equal(r.empresasAfetadas, 7);
    assert.equal(Number.isNaN(r.empresasAfetadas), false);
  });
});

test("todo recurso tem nome para o resumo", () => {
  for (const [k, d] of Object.entries(RECURSOS)) assert.ok(d.nome.length > 0, k as Recurso);
});

// ── Dependências entre funcionalidades ─────────────────────────────────────

describe("uma funcionalidade que depende de outra não fica abaixo dela", () => {
  test("a matriz padrão respeita as dependências", () => {
    assert.deepEqual(violacoesDeDependencia(MATRIZ_PADRAO), []);
  });

  test("Contratos no Gratuito com Propostas no Standard é recusado", () => {
    // Contrato é criado pela rota de Propostas. O painel diria "liberado" e o
    // cliente do Gratuito tomaria cadeado ao tentar criar.
    const { recusadas } = validarMudancas({ contratos: "free" }, MATRIZ_PADRAO);
    assert.equal(recusadas.length, 1);
    assert.match(recusadas[0]!, /Contratos/);
    assert.match(recusadas[0]!, /Propostas/);
    assert.match(recusadas[0]!, /Ligue Propostas nesse plano também/);
  });

  test("mudando os dois juntos no mesmo pedido, passa", () => {
    // A conferência é na matriz RESULTANTE: cada mudança sozinha seria
    // incoerente, as duas juntas não.
    const { mudancas, recusadas } = validarMudancas({ contratos: "free", propostas: "free" }, MATRIZ_PADRAO);
    assert.deepEqual(recusadas, []);
    assert.equal(mudancas.length, 2);
  });

  test("subir o requisito acima do dependente também é recusado", () => {
    // O outro caminho para a mesma incoerência (reformulação PME, #17: Contratos já está no topo, o Scale):
    // Propostas sobe para o Pro no mesmo pedido em que Contratos desce para o Essential.
    const { recusadas } = validarMudancas({ propostas: "business", contratos: "pro" }, MATRIZ_PADRAO);
    assert.equal(recusadas.length, 1);
    assert.match(recusadas[0]!, /Contratos/);
  });

  test("o Copilot ao vivo não desce abaixo do Copilot", () => {
    const { recusadas } = validarMudancas({ copilot_vivo: "free" }, MATRIZ_PADRAO);
    assert.ok(recusadas.some((r) => /Copilot ao vivo/.test(r)));
  });

  test("dependente ACIMA do requisito é permitido (é o caso normal)", () => {
    // Contratos no Pro com Propostas no Standard: quem tem Contratos tem
    // Propostas. Nada a recusar.
    const { recusadas } = validarMudancas({ contratos: "business" }, MATRIZ_PADRAO);
    assert.deepEqual(recusadas, []);
  });
});

// ── Contagem e assinatura (o que a rota de gravação usa) ───────────────────

describe("empresasPorPlano", () => {
  test("conta pelo plano EM VIGOR e só as ativas", () => {
    const n = empresasPorPlano([
      { ativa: true, plano: "free" }, { ativa: true, plano: "free" },
      { ativa: true, plano: "pro" },
      { ativa: false, plano: "standard" },          // suspensa: não sente mudança nenhuma
    ]);
    assert.deepEqual(n, { free: 2, standard: 0, pro: 1, business: 0, ultra: 0 });
  });

  test("todo plano aparece, mesmo sem empresa — zero, não chave faltando", () => {
    assert.deepEqual(empresasPorPlano([]), { free: 0, standard: 0, pro: 0, business: 0, ultra: 0 });
  });

  test("plano fora da escada não conta e não vira NaN", () => {
    const n = empresasPorPlano([{ ativa: true, plano: "enterprise" }, { ativa: true, plano: "constructor" }]);
    assert.deepEqual(n, { free: 0, standard: 0, pro: 0, business: 0, ultra: 0 });
  });
});

describe("assinaturaDasMudancas", () => {
  const a = M("propostas", "standard", "free");
  const b = M("whatsapp", "standard", "pro");

  test("a ordem em que o navegador mandou não muda a assinatura", () => {
    assert.equal(assinaturaDasMudancas([a, b]), assinaturaDasMudancas([b, a]));
  });

  test("o MESMO destino vindo de outro ponto de partida é outra assinatura", () => {
    // É isto que recusa a confirmação quando outra pessoa mexeu na matriz
    // entre a prévia e o clique: o "para" é igual, o "de" não.
    assert.notEqual(assinaturaDasMudancas([a]), assinaturaDasMudancas([{ ...a, de: aPartir("pro") }]));
  });

  test("destinos diferentes, assinaturas diferentes", () => {
    assert.notEqual(assinaturaDasMudancas([a]), assinaturaDasMudancas([{ ...a, para: aPartir("pro") }]));
    assert.notEqual(assinaturaDasMudancas([a]), assinaturaDasMudancas([a, b]));
  });

  test("sem mudança, assinatura vazia", () => {
    assert.equal(assinaturaDasMudancas([]), "");
  });
});

// ── Chave por plano (18/10/2026): cada plano liga e desliga sozinho ─────────

describe("chave por plano", () => {
  test("a lista manda: o Pro pode ficar sem algo que o Standard tem", () => {
    const m: Matriz = { ...MATRIZ_PADRAO, whatsapp: ["standard"] };
    assert.deepEqual(planosDoRecurso("whatsapp", m), ["standard"]);
    assert.equal(temNoPlano("standard", "whatsapp", m), true);
    assert.equal(temNoPlano("pro", "whatsapp", m), false);
    assert.equal(planoParaLiberar("free", "whatsapp", m), "standard");
    assert.equal(planoParaLiberar("standard", "marketing", m), "business");
    assert.equal(planoParaLiberar("pro", "whatsapp", m), null, "nenhum plano acima do Pro tem");
  });

  test("o pedido em lista vira mudança com os planos dos dois lados; a lista vazia desliga em todos", () => {
    const { mudancas, recusadas } = validarMudancas({ marketing: ["free", "pro"], kanban: [] }, MATRIZ_PADRAO);
    assert.deepEqual(recusadas, []);
    assert.deepEqual(mudancas, [
      { recurso: "marketing", de: ["business", "ultra"], para: ["free", "pro"] },
      { recurso: "kanban", de: ["free", "standard", "pro", "business", "ultra"], para: [] },
    ]);
    const r = resumoDoImpacto(MATRIZ_PADRAO, mudancas, BASE);
    assert.deepEqual([r.itens[0]!.ganham, r.itens[1]!.perdem], [["free", "pro"], ["free", "standard", "pro", "business", "ultra"]]);
  });

  test("plano inventado dentro da lista recusa a linha", () => {
    const { mudancas, recusadas } = validarMudancas({ marketing: ["pro", "premium"] }, MATRIZ_PADRAO);
    assert.deepEqual(mudancas, []);
    assert.match(recusadas[0]!, /premium/);
  });

  test("dependência por plano: Copilot ao vivo ligado onde o Copilot está desligado é recusado", () => {
    const { recusadas } = validarMudancas({ copilot: ["pro"] }, MATRIZ_PADRAO);
    assert.equal(recusadas.length, 1);
    assert.match(recusadas[0]!, /Copilot ao vivo não pode ficar ligado no Scale sem JOE Copilot/);
  });

  test("a cota segue a chave do plano", () => {
    const m: Matriz = { ...MATRIZ_PADRAO, copilot: ["free", "pro"], copilot_vivo: ["pro"] };
    assert.equal(cotasEfetivas("standard", m).reunioes, 0, "desligado no Standard: cota zero");
    assert.equal(cotasEfetivas("free", m).reunioes, COTAS.ultra.reunioes, "ligado no Gratuito: herda a do primeiro plano de cima que mede (o Scale)");
  });

  test("os módulos do dia a dia também são da matriz: o Kanban e a Agenda em todo plano; o resto a partir do Standard (melhorias-54)", () => {
    // Issue #35: os Contatos entram no Gratuito (a isca), junto do Kanban e da Agenda.
    for (const r of ["kanban", "agenda", "contatos"] as const) assert.deepEqual(planosDoRecurso(r), ["free", "standard", "pro", "business", "ultra"], r);
    // Reformulação PME (#17): Suporte e o WhatsApp manual no Standard; Equipe e E-mail no Essential.
    for (const r of ["suporte", "whatsapp"] as const) assert.deepEqual(planosDoRecurso(r), ["standard", "pro", "business", "ultra"], r);
    for (const r of ["team", "caixa"] as const) assert.deepEqual(planosDoRecurso(r), ["pro", "business", "ultra"], r);
  });
});
