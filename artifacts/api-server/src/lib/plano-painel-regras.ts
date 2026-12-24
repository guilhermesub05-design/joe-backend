// ── Painel de planos: as REGRAS, sem banco ─────────────────────────────────
//
// O painel de Funcionalidades deixa o dono da plataforma mudar qual plano abre
// cada funcionalidade. É um botão que mexe no preço de TODOS os clientes de
// uma vez — e o que protege contra um clique errado é este arquivo:
//
//   1. validarMudancas — só entra recurso que o código conhece e plano que
//      existe. Qualquer outra coisa é recusada com nome, nunca aceita calada.
//
//   2. resumoDoImpacto — antes de gravar, a tela mostra quantas empresas
//      ganham ou perdem acesso, que cota passa a valer, e um alerta quando uma
//      funcionalidade que consome modelo de IA desce de plano. A rota de
//      gravação se recusa a gravar sem uma confirmação explícita depois disso.
//
// Puro e sem banco pelo mesmo motivo dos outros arquivos de regra: erro aqui
// não dá tela de erro, dá Pro de graça. Puro, dá para plantar defeito e ver o
// teste pegar.

import {
  COTAS, NOME_PLANO, PLANOS, RECURSOS, cotasEfetivas, planosDoRecurso,
  type Acesso, type Cotas, type Matriz, type Plano, type Recurso,
} from "./plano-regras.ts";

/** Uma linha da matriz que muda: os planos que tinham e os que passam a ter. */
export type Mudanca = { recurso: Recurso; de: Plano[]; para: Plano[] };

/** "Gratuito", "Gratuito e Pro", "Gratuito, Standard e Pro"; vazio: "nenhum plano". */
export function listaDePlanos(ps: readonly Plano[]): string {
  const n = ps.map((p) => NOME_PLANO[p]);
  return n.length <= 1 ? (n[0] ?? "nenhum plano") : `${n.slice(0, -1).join(", ")} e ${n[n.length - 1]}`;
}

/** Um plano (o jeito antigo: ele e todos os de cima) ou a lista de planos (chave por plano). */
function lerPlanos(v: unknown): Plano[] | null {
  if (ehPlano(v)) return PLANOS.slice(PLANOS.indexOf(v));
  if (Array.isArray(v) && v.every(ehPlano)) return PLANOS.filter((p) => (v as string[]).includes(p));
  return null;
}
const mesmosPlanos = (a: readonly Plano[], b: readonly Plano[]) => a.length === b.length && a.every((p, i) => p === b[i]);

function ehPlano(v: unknown): v is Plano {
  return typeof v === "string" && (PLANOS as string[]).includes(v);
}

function ehRecurso(v: string): v is Recurso {
  return Object.prototype.hasOwnProperty.call(RECURSOS, v);
}

/**
 * Transforma o pedido da tela em mudanças.
 *
 * O pedido é um mapa { recurso: [planos que têm] } — chave por plano. O jeito
 * antigo, { recurso: planoMinimo }, continua aceito (ele e os planos de cima).
 * O que não muda nada é descartado sem alarde — só o que difere é mudança. O que não pode ser aceito vai
 * para `recusadas`, com o motivo: um recurso inventado ou um plano digitado
 * errado não podem sumir em silêncio, senão a pessoa acha que gravou.
 */
export function validarMudancas(
  pedido: unknown,
  matriz: Matriz,
): { mudancas: Mudanca[]; recusadas: string[] } {
  const mudancas: Mudanca[] = [];
  const recusadas: string[] = [];
  if (!pedido || typeof pedido !== "object" || Array.isArray(pedido)) {
    return { mudancas, recusadas: ["O pedido precisa ser um mapa de funcionalidade para os planos que a têm."] };
  }
  for (const [chave, valor] of Object.entries(pedido as Record<string, unknown>)) {
    if (!ehRecurso(chave)) { recusadas.push(`Funcionalidade desconhecida: ${chave}.`); continue; }
    const para = lerPlanos(valor);
    if (!para) { recusadas.push(`${RECURSOS[chave].nome}: plano inválido (${String(valor)}).`); continue; }
    const de = planosDoRecurso(chave, matriz);
    if (mesmosPlanos(de, para)) continue;
    mudancas.push({ recurso: chave, de, para });
  }
  // A dependência é conferida na matriz RESULTANTE, não mudança por mudança:
  // liberar Propostas e Contratos no Gratuito no mesmo pedido é válido, mesmo
  // que cada mudança sozinha deixasse a matriz incoerente no meio do caminho.
  recusadas.push(...violacoesDeDependencia(aplicarMudancas(matriz, mudancas)));
  return { mudancas, recusadas };
}

/**
 * Funcionalidades que só funcionam se outra também estiver aberta.
 *
 *   · Contratos são criados pela MESMA rota de Propostas (só muda o campo
 *     `tipo`), e a porta dessa rota é a de Propostas.
 *   · O Copilot ao vivo mora dentro da aba do Copilot; com o Copilot fechado,
 *     o cliente nem chega ao botão.
 *
 * Deixar o painel gravar "Contratos no Gratuito" com Propostas no Standard
 * seria o painel dizendo "liberado" para algo que não funciona — a mentira que
 * este arquivo existe para impedir. Então a combinação é recusada com o motivo,
 * e quem quer liberar muda as duas juntas.
 */
export const DEPENDE_DE: Readonly<Partial<Record<Recurso, Recurso>>> = {
  contratos: "propostas",
  copilot_vivo: "copilot",
};

export function violacoesDeDependencia(matriz: Matriz): string[] {
  const erros: string[] = [];
  for (const [dependente, requisito] of Object.entries(DEPENDE_DE) as [Recurso, Recurso][]) {
    const tem = planosDoRecurso(requisito, matriz);
    const sem = planosDoRecurso(dependente, matriz).filter((p) => !tem.includes(p));
    if (sem.length) {
      erros.push(
        `${RECURSOS[dependente].nome} não pode ficar ligado no ${listaDePlanos(sem)} sem ${RECURSOS[requisito].nome}:`
        + ` um depende do outro para funcionar. Ligue ${RECURSOS[requisito].nome} nesse plano também, ou desligue ${RECURSOS[dependente].nome}.`,
      );
    }
  }
  return erros;
}

/** Aplica as mudanças sobre a matriz, sem tocar na original. */
export function aplicarMudancas(matriz: Matriz, mudancas: readonly Mudanca[]): Matriz {
  const nova: Record<string, Plano | Acesso> = {};
  for (const [k, v] of Object.entries(matriz)) if (v) nova[k] = v;
  for (const m of mudancas) nova[m.recurso] = m.para;
  return nova;
}

/**
 * Funcionalidades que gastam modelo de IA a cada uso. Descer uma delas de
 * plano não é só mudar embalagem: é passar a pagar a conta do Gemini para uma
 * base maior de clientes. O resumo avisa — não proíbe, porque pode ser
 * exatamente a estratégia (uma demonstração no Gratuito, por exemplo).
 */
export const CONSOMEM_MODELO: ReadonlySet<Recurso> = new Set<Recurso>(["copilot", "copilot_vivo", "b2bai"]);

export type ImpactoDoItem = {
  recurso: Recurso;
  nome: string;
  de: Plano[];
  para: Plano[];
  /** Planos que passam a ter a funcionalidade. */
  ganham: Plano[];
  /** Planos que deixam de ter. */
  perdem: Plano[];
  empresasGanham: number;
  empresasPerdem: number;
};

export type MudancaDeCota = {
  plano: Plano;
  item: keyof Cotas;
  antes: number | null;
  depois: number | null;
};

export type ResumoDoImpacto = {
  itens: ImpactoDoItem[];
  cotas: MudancaDeCota[];
  alertas: string[];
  /** Empresas cujo plano é tocado por pelo menos uma mudança. */
  empresasAfetadas: number;
};

/**
 * O que acontece com a base de clientes se estas mudanças forem gravadas.
 *
 * `empresasPorPlano` conta cada empresa ATIVA pelo plano EM VIGOR — o que
 * inclui o teste por tempo. Quem está testando o Pro sente a mudança do Pro,
 * e é isso que a pessoa precisa ver antes de gravar.
 */
export function resumoDoImpacto(
  matrizAntes: Matriz,
  mudancas: readonly Mudanca[],
  empresasPorPlano: Readonly<Record<Plano, number>>,
): ResumoDoImpacto {
  const matrizDepois = aplicarMudancas(matrizAntes, mudancas);
  const contar = (planos: Plano[]) => planos.reduce((n, p) => n + (empresasPorPlano[p] ?? 0), 0);

  const itens: ImpactoDoItem[] = mudancas.map((m) => {
    const ganham = PLANOS.filter((p) => !m.de.includes(p) && m.para.includes(p));
    const perdem = PLANOS.filter((p) => m.de.includes(p) && !m.para.includes(p));
    return {
      recurso: m.recurso, nome: RECURSOS[m.recurso].nome, de: m.de, para: m.para,
      ganham, perdem, empresasGanham: contar(ganham), empresasPerdem: contar(perdem),
    };
  });

  // A cota acompanha o acesso (ver cotasEfetivas). Mostrar a cota que passa a
  // valer é o que evita a surpresa de "liberei o Copilot no Gratuito e agora
  // o Gratuito tem 10 reuniões por mês".
  const cotas: MudancaDeCota[] = [];
  for (const p of PLANOS) {
    const antes = cotasEfetivas(p, matrizAntes);
    const depois = cotasEfetivas(p, matrizDepois);
    for (const item of Object.keys(COTAS[p]) as (keyof Cotas)[]) {
      if (antes[item] !== depois[item]) cotas.push({ plano: p, item, antes: antes[item], depois: depois[item] });
    }
  }

  const alertas: string[] = [];
  for (const it of itens) {
    if (CONSOMEM_MODELO.has(it.recurso) && it.ganham.length > 0) {
      alertas.push(
        `${it.nome} consome modelo de IA a cada uso e passa a valer para o ${it.ganham.map((p) => NOME_PLANO[p]).join(" e ")}`
        + ` (${it.empresasGanham} ${it.empresasGanham === 1 ? "empresa" : "empresas"} hoje).`,
      );
    }
    if (it.empresasPerdem > 0) {
      alertas.push(
        `${it.empresasPerdem} ${it.empresasPerdem === 1 ? "empresa perde" : "empresas perdem"} ${it.nome}`
        + ` no próximo clique — quem estiver usando agora é interrompido.`,
      );
    }
  }

  const tocados = new Set<Plano>(itens.flatMap((i) => [...i.ganham, ...i.perdem]));
  return { itens, cotas, alertas, empresasAfetadas: contar([...tocados]) };
}

/**
 * Quantas empresas ATIVAS há em cada plano EM VIGOR — a base do resumo.
 *
 * Suspensa não conta: ela não sente mudança nenhuma enquanto estiver parada, e
 * contá-la inflaria o "N empresas perdem X" com gente que nem está usando.
 * Plano fora da escada não conta nem quebra a soma (um NaN aqui apagaria o
 * número inteiro na tela de confirmação).
 */
export function empresasPorPlano(
  lista: readonly { ativa: boolean; plano: string }[],
): Record<Plano, number> {
  const saida = Object.fromEntries(PLANOS.map((p) => [p, 0])) as Record<Plano, number>;
  for (const e of lista) {
    if (e.ativa && ehPlano(e.plano)) saida[e.plano] += 1;
  }
  return saida;
}

/**
 * A identidade de um conjunto de mudanças, em texto legível.
 *
 * A prévia devolve a assinatura; a gravação só acontece se o pedido trouxer de
 * volta a MESMA. Isso resolve duas coisas que um `confirmo: true` não resolve:
 *
 *   · Se outra pessoa mudou a matriz entre a prévia e o clique, o "de" das
 *     mudanças muda, a assinatura muda, e a gravação é recusada — ninguém
 *     confirma um impacto que não viu.
 *   · Não existe "sim" genérico para esquecer ligado: um `confirmo: true`
 *     num script, ou um duplo clique numa tela antiga, não grava às cegas.
 *
 * Ordenada, para a mesma mudança não ganhar duas assinaturas só porque o
 * navegador mandou as chaves em outra ordem.
 */
export function assinaturaDasMudancas(mudancas: readonly Mudanca[]): string {
  return mudancas.map((m) => `${m.recurso}:${m.de.join("+") || "-"}>${m.para.join("+") || "-"}`).sort().join(",");
}
