// ── A matriz de planos e os testes, no banco ───────────────────────────────
//
// A partir daqui a fonte da verdade sobre "qual plano abre o quê" é a tabela
// plano_recursos, editável pelo painel de Funcionalidades. O RECURSOS do
// plano-regras.ts passa a ser o PADRÃO INICIAL: é o que a semente escreve na
// primeira vez e o que vale quando o banco não responde.
//
// POR QUE A QUEDA É O PADRÃO DO CÓDIGO, E NÃO "libera tudo" OU "fecha tudo"
//
// Numa instabilidade de banco, "libera tudo" dá o Pro de graça para a base
// inteira e "fecha tudo" derruba o app de quem paga. O padrão do código é um
// conjunto conhecido, testado e conservador — erra pouco, e erra parecido com
// o que o cliente já esperava. É a mesma escolha que o licenca.ts faz.
//
// CACHE CURTO, INVALIDAÇÃO EXPLÍCITA
//
// A matriz é lida em toda requisição que passa por uma trava. Consultar o
// banco toda vez seria caro à toa, já que ela muda uma vez por mês. Mas um
// cache longo faria você clicar no painel e não ver efeito — então são 15
// segundos E um esvaziamento explícito quando o painel salva. O que garante
// que a trava vale é o servidor reler; o cache só evita o ping-pong.
import { configDosPlanos } from "./planos-config";
import { and, asc, eq, gt, isNull, desc } from "drizzle-orm";
import {
  db, isDatabaseConfigured, companiesTable, settingsTable, planoRecursosTable, planoTestesTable,
} from "@workspace/db";
import { logger } from "./logger";
import { STATUS_ATIVA } from "./licenca";
import {
  MATRIZ_PADRAO, NOME_PLANO, PLANOS, RECURSOS, minimoNaMatriz,
  type Acesso, type Matriz, type Plano, type Recurso,
} from "./plano-regras";
import {
  fimDoTeste, planoEmVigor, type PlanoChave, type PlanoEmVigor, type Teste,
} from "./plano-teste-regras";

// ── Semente ────────────────────────────────────────────────────────────────

/**
 * Escreve no banco as chaves que ainda não existem. Roda uma vez no boot.
 *
 * NUNCA sobrescreve uma linha existente: se sobrescrevesse, todo deploy
 * desfaria as decisões comerciais tomadas no painel. Foi por isso que o
 * feature_flags foi escrito assim, e a razão vale igual aqui.
 */
export async function semearPlanoRecursos(): Promise<void> {
  if (!isDatabaseConfigured) return;
  for (const [recurso, def] of Object.entries(RECURSOS)) {
    const [existe] = await db
      .select({ recurso: planoRecursosTable.recurso })
      .from(planoRecursosTable)
      .where(eq(planoRecursosTable.recurso, recurso));
    if (!existe) {
      // Padrão em lista (a marca própria: nenhum plano) entra como lista; o resto, pelo plano mínimo.
      const lista = MATRIZ_PADRAO[recurso];
      await db.insert(planoRecursosTable).values({ recurso, minimo: def.minimo, planos: Array.isArray(lista) ? [...lista] : null });
    }
  }
  logger.info("Matriz de planos verificada/semeada.");
}

// ── A matriz ───────────────────────────────────────────────────────────────

// A matriz e o padrão moram no plano-regras.ts: a regra pura (cotasEfetivas)
// precisa deles sem precisar do banco, e dois lugares definindo "a matriz
// padrão" seria justamente a regra em duplicata que este projeto já pagou caro.
const PADRAO = MATRIZ_PADRAO;

// Exportado para o teste esperar exatamente este tempo em vez de chutar um
// número — e para quem lê o teste ver que é o mesmo valor, não uma cópia.
export const VALIDADE_MS = 15_000;
let cache: { em: number; matriz: Matriz } | null = null;

/** O painel chama isto ao salvar, para a mudança valer no clique seguinte. */
export function esquecerMatriz(): void {
  cache = null;
}

function ehPlano(v: unknown): v is Plano {
  return typeof v === "string" && (PLANOS as string[]).includes(v);
}

// hasOwnProperty, e não `in`: "constructor" e "toString" estão `in` qualquer
// objeto JavaScript, e um `in` aqui deixaria gravar — e ler de volta — uma
// "funcionalidade" chamada constructor.
function ehRecursoConhecido(chave: string): boolean {
  return Object.prototype.hasOwnProperty.call(PADRAO, chave);
}

/**
 * A matriz em vigor.
 *
 * Começa do padrão do código e sobrepõe o que o banco disser. Fazer assim, em
 * vez de usar o banco puro, significa que um recurso NOVO — que existe no
 * código mas ainda não foi semeado — já nasce com o mínimo certo em vez de
 * ficar sem regra nenhuma (que, na prática, seria "aberto para todos").
 *
 * Linha com valor inválido é ignorada, não adotada: um "minimo" estragado não
 * pode virar acesso liberado.
 */
export async function matrizDePlanos(): Promise<Matriz> {
  if (cache && Date.now() - cache.em < VALIDADE_MS) return cache.matriz;
  // melhorias-54: junto com a matriz, a configuração dos planos do Command Center
  // (as cotas, os tokens e o catálogo do Personalizado em vigor).
  await configDosPlanos().catch(() => undefined);
  if (!isDatabaseConfigured) return PADRAO;
  try {
    const linhas = await db
      .select({ recurso: planoRecursosTable.recurso, minimo: planoRecursosTable.minimo, planos: planoRecursosTable.planos })
      .from(planoRecursosTable);
    const matriz: Record<string, Plano | Acesso> = { ...PADRAO } as Record<string, Plano | Acesso>;
    for (const l of linhas) {
      if (!ehRecursoConhecido(l.recurso)) continue;  // chave órfã: o código não conhece
      // A lista de planos (chave por plano) manda quando existe. Um nome de
      // plano estragado dentro dela é descartado — nunca vira acesso.
      if (Array.isArray(l.planos)) {
        matriz[l.recurso] = PLANOS.filter((p) => (l.planos as string[]).includes(p));
        continue;
      }
      if (!ehPlano(l.minimo)) {
        logger.warn({ recurso: l.recurso, minimo: l.minimo }, "plano_recursos com minimo inválido — usando o padrão");
        continue;
      }
      matriz[l.recurso] = l.minimo;
    }
    cache = { em: Date.now(), matriz };
    return matriz;
  } catch (err) {
    logger.error({ err }, "Falha ao ler a matriz de planos — caindo para o padrão do código");
    return PADRAO;
  }
}

export async function minimoDoRecurso(recurso: Recurso): Promise<Plano> {
  return minimoNaMatriz(recurso, await matrizDePlanos());
}

/**
 * Grava várias linhas da matriz de uma vez, TUDO OU NADA.
 *
 * O painel manda mudanças que só fazem sentido juntas — "Propostas e Contratos
 * para o Gratuito" é uma decisão, não duas. Gravadas uma a uma, uma queda no
 * meio deixaria Contratos no Gratuito com Propostas no Standard: exatamente a
 * combinação que o painel recusa por não funcionar. Numa transação, ou as duas
 * valem, ou nenhuma.
 *
 * Valida TUDO antes de abrir a transação, porque a tabela é só texto: um item
 * inválido recusa o pedido inteiro, e nada é escrito.
 */
export async function gravarMatriz(
  itens: readonly { recurso: string; planos: readonly string[] }[],
  porQuem: number,
): Promise<boolean> {
  if (!itens.every((i) => ehRecursoConhecido(i.recurso) && Array.isArray(i.planos) && i.planos.every(ehPlano))) return false;
  await db.transaction(async (tx) => {
    for (const item of itens) {
      const planos = PLANOS.filter((p) => item.planos.includes(p));
      // `minimo` acompanha: o menor plano da lista ("pro" se nenhum). É o que
      // um servidor antigo, que ainda não lê `planos`, entende durante a troca.
      const minimo = planos[0] ?? "pro";
      await tx
        .insert(planoRecursosTable)
        .values({ recurso: item.recurso, minimo, planos, alteradoPor: porQuem })
        .onConflictDoUpdate({
          target: planoRecursosTable.recurso,
          set: { minimo, planos, alteradoPor: porQuem, updatedAt: new Date() },
        });
    }
  });
  esquecerMatriz();
  return true;
}

/** Grava uma linha da matriz no jeito antigo ("a partir de"): o mínimo e todos os planos acima. */
export async function gravarMinimo(recurso: string, minimo: string, porQuem: number): Promise<boolean> {
  if (!ehPlano(minimo)) return false;
  return gravarMatriz([{ recurso, planos: PLANOS.slice(PLANOS.indexOf(minimo)) }], porQuem);
}

// ── Testes por tempo ───────────────────────────────────────────────────────

/** Os testes que ainda valem para esta empresa. */
export async function testesAtivos(dono: number, agora = new Date()): Promise<Teste[]> {
  if (!isDatabaseConfigured) return [];
  const linhas = await db
    .select({ plano: planoTestesTable.plano, expiraEm: planoTestesTable.expiraEm, encerradoEm: planoTestesTable.encerradoEm })
    .from(planoTestesTable)
    .where(and(
      eq(planoTestesTable.ownerId, dono),
      isNull(planoTestesTable.encerradoEm),
      gt(planoTestesTable.expiraEm, agora),
    ));
  return linhas
    .filter((l) => ehPlano(l.plano))
    .map((l) => ({ plano: l.plano as PlanoChave, expiraEm: l.expiraEm, encerradoEm: l.encerradoEm }));
}

/** Todo o histórico, para o painel mostrar o que a empresa já experimentou. */
export async function historicoDeTestes(dono: number) {
  if (!isDatabaseConfigured) return [];
  return db
    .select()
    .from(planoTestesTable)
    .where(eq(planoTestesTable.ownerId, dono))
    .orderBy(desc(planoTestesTable.criadoEm));
}

/**
 * Concede um teste. O prazo é calculado AQUI, com o relógio do servidor.
 *
 * Devolve null quando o pedido não vale — plano desconhecido ou prazo fora do
 * intervalo aceitável. Quem chama traduz isso em 400; o importante é que uma
 * data impossível nunca chegue à tabela.
 */
export async function concederTeste(args: {
  dono: number; plano: string; dias: number; porQuem: number; obs?: string;
  /** manual (Command Center) ou cadastro (o teste grátis de quem se cadastrou pelo site). */
  origem?: "manual" | "cadastro";
}): Promise<{ expiraEm: Date } | null> {
  if (!ehPlano(args.plano) || args.plano === "free") return null;   // não se dá teste do Gratuito
  const expiraEm = fimDoTeste(args.dias, new Date());
  if (!expiraEm) return null;
  await db.insert(planoTestesTable).values({
    ownerId: args.dono, plano: args.plano, expiraEm,
    concedidoPor: args.porQuem, obs: args.obs?.slice(0, 500) || null, origem: args.origem ?? "manual",
  });
  return { expiraEm };
}

/**
 * Encerra um teste antes do prazo.
 *
 * Só o que ainda está VALENDO: encerrar um teste que já expirou reescreveria
 * o histórico de "correu até o fim" para "foi cortado" — e é esse histórico
 * que você consulta na hora de negociar.
 */
export async function encerrarTeste(id: number, dono: number, agora = new Date()): Promise<boolean> {
  const r = await db
    .update(planoTestesTable)
    .set({ encerradoEm: agora })
    .where(and(
      eq(planoTestesTable.id, id),
      eq(planoTestesTable.ownerId, dono),       // não deixa encerrar teste de outra empresa
      isNull(planoTestesTable.encerradoEm),
      gt(planoTestesTable.expiraEm, agora),     // nem um que já acabou sozinho
    ))
    .returning({ id: planoTestesTable.id });
  return r.length === 1;
}

// ── O plano que vale ───────────────────────────────────────────────────────

/** O plano que a empresa CONTRATOU, sem o empréstimo do teste. */
export async function planoContratado(dono: number): Promise<Plano> {
  if (!isDatabaseConfigured) return "free";
  try {
    const linhas = await db
      .select({ plan: settingsTable.plan })
      .from(settingsTable)
      .where(eq(settingsTable.ownerId, dono))
      .orderBy(desc(settingsTable.id))
      .limit(1);
    const p = linhas[0]?.plan;
    return ehPlano(p) ? p : "free";
  } catch {
    return "free";
  }
}

/**
 * O plano em vigor, já contando o teste. É isto que as travas consultam.
 *
 * Sem cache, de propósito: conceder um teste ou trocar o plano precisa valer
 * no clique seguinte, e é uma consulta por chave do tenant.
 */
export async function planoEfetivo(dono: number, agora = new Date()): Promise<PlanoEmVigor> {
  // As duas leituras saem juntas: com o banco longe, cada uma é um vaivém, e
  // toda porta de plano passa por aqui.
  const [contratado, testes] = await Promise.all([
    planoContratado(dono),
    testesAtivos(dono, agora).catch((err): Teste[] => {
      // Falhar aqui não pode derrubar o acesso de quem paga: sem a lista, vale
      // o contratado. O cliente em teste perde o empréstimo até o banco voltar,
      // que é o lado seguro do erro.
      logger.error({ err }, "Falha ao ler os testes de plano — valendo só o contratado");
      return [];
    }),
  ]);
  return planoEmVigor({
    contratado: contratado as PlanoChave,
    testes,
    agora,
    ordem: PLANOS as readonly PlanoChave[],
    nomeDoPlano: (p) => NOME_PLANO[p],
  });
}

// ── A carteira inteira, para o painel ──────────────────────────────────────

export type TesteAtivoDaEmpresa = { id: number; plano: PlanoChave; expiraEm: Date };

export type SituacaoDaEmpresa = {
  id: number;
  nome: string;
  status: string;
  /** Licença ativa. Suspensa não entra na contagem de impacto. */
  ativa: boolean;
  contratado: Plano;
  /** O plano EM VIGOR — o mesmo que as travas aplicam a esta empresa agora. */
  plano: Plano;
  emTeste: boolean;
  diasRestantes: number;
  testesAtivos: TesteAtivoDaEmpresa[];
};

/**
 * Todas as empresas, com o plano contratado e o plano em vigor.
 *
 * Três consultas para a carteira inteira, e não três por empresa: o painel
 * abre com a lista toda, e N+1 consultas numa carteira de 300 clientes seriam
 * 900 idas ao banco para desenhar uma tela.
 *
 * O plano em vigor sai da MESMA função pura que as travas usam (planoEmVigor).
 * Se o painel calculasse do jeito dele, poderia dizer "Pro em teste" de uma
 * empresa que a trava trata como Gratuito — e a contagem de impacto mentiria.
 */
export async function situacaoDasEmpresas(agora = new Date()): Promise<SituacaoDaEmpresa[]> {
  const [empresas, planos, testes] = await Promise.all([
    db
      .select({ id: companiesTable.id, nome: companiesTable.nome, status: companiesTable.status })
      .from(companiesTable)
      // A demonstração sem cadastro não é cliente: fora da carteira, da receita
      // e da contagem de impacto da matriz de planos (lib/demonstracao.ts).
      .where(isNull(companiesTable.demonstracaoAte))
      .orderBy(asc(companiesTable.nome)),
    // A linha MAIS RECENTE de settings de cada empresa — a mesma escolha do
    // planoContratado (ORDER BY id DESC LIMIT 1), feita para todas de uma vez.
    db
      .selectDistinctOn([settingsTable.ownerId], { ownerId: settingsTable.ownerId, plan: settingsTable.plan })
      .from(settingsTable)
      .orderBy(settingsTable.ownerId, desc(settingsTable.id)),
    db
      .select({
        id: planoTestesTable.id, ownerId: planoTestesTable.ownerId, plano: planoTestesTable.plano,
        expiraEm: planoTestesTable.expiraEm, encerradoEm: planoTestesTable.encerradoEm,
      })
      .from(planoTestesTable)
      .where(and(isNull(planoTestesTable.encerradoEm), gt(planoTestesTable.expiraEm, agora))),
  ]);

  const planoDe = new Map<number, string>();
  for (const p of planos) if (p.ownerId != null) planoDe.set(p.ownerId, p.plan);

  const testesDe = new Map<number, TesteAtivoDaEmpresa[]>();
  for (const t of testes) {
    if (!ehPlano(t.plano)) continue;
    const lista = testesDe.get(t.ownerId) ?? [];
    lista.push({ id: t.id, plano: t.plano as PlanoChave, expiraEm: t.expiraEm });
    testesDe.set(t.ownerId, lista);
  }

  return empresas.map((e) => {
    const p = planoDe.get(e.id);
    const contratado: Plano = ehPlano(p) ? p : "free";
    const ativos = testesDe.get(e.id) ?? [];
    const vigor = planoEmVigor({
      contratado: contratado as PlanoChave,
      testes: ativos,
      agora,
      ordem: PLANOS as readonly PlanoChave[],
      nomeDoPlano: (x) => NOME_PLANO[x],
    });
    return {
      id: e.id,
      nome: e.nome,
      status: e.status,
      ativa: e.status === STATUS_ATIVA,
      contratado,
      plano: vigor.plano as Plano,
      emTeste: vigor.emTeste,
      diasRestantes: vigor.diasRestantes,
      testesAtivos: ativos,
    };
  });
}
