import type { Request, Response, NextFunction } from "express";
import { and, count, eq, gte, isNull, sql } from "drizzle-orm";
import { db, isDatabaseConfigured, sellersTable, proposalsTable, reunioesTable, leadsTable, boardListsTable } from "@workspace/db";
import { ownerId, veTodasAsEmpresas } from "./tenant";
import { PRECO_MENSAL } from "./cobranca-regras";
import { planoEfetivo, matrizDePlanos } from "./plano-banco";
import { PLANO_DO_MASTER_ADMIN } from "./enterprise-regras";
import { recursoComLicenca, sobMedidaDoPedido, sobMedidaDaEmpresa } from "./licenca-sob-medida";
import { recursoComSobMedida } from "./provisionamento-regras";
import { ofertaDeUpgrade, fraseDoBloqueio, soLeitura } from "./gating-regras";
import {
  NOME_PLANO, RECURSOS,
  inicioDoMes, planoParaLiberar, temNoPlano, TETO_DE_NEGOCIOS_ATIVOS, cabeNegocioAtivo, fraseDoTetoDeNegocios,
  type Plano, type Recurso, type Uso,
} from "./plano-regras";

// ── Planos: a parte que fala com o banco ───────────────────────────────────
//
// As REGRAS (matriz de recursos, cotas, janela do mês, veredito de uso) moram
// em ./plano-regras.ts, que não importa Express, Drizzle nem banco — e por
// isso é testável em milissegundos. Aqui fica só o que precisa consultar:
// qual o plano do dono, quanto ele já usou, e o middleware que bloqueia a rota.
//
// Reexportamos as regras para quem consome continuar importando de um lugar
// só. A divisão é interna; não é problema de quem usa.
export * from "./plano-regras";
export * from "./plano-teste-regras";
export {
  planoEfetivo, planoContratado, matrizDePlanos, minimoDoRecurso, gravarMinimo, gravarMatriz,
  esquecerMatriz, semearPlanoRecursos, testesAtivos, historicoDeTestes,
  concederTeste, encerrarTeste, situacaoDasEmpresas,
  type SituacaoDaEmpresa, type TesteAtivoDaEmpresa,
} from "./plano-banco";

// Antes deste módulo, a regra de plano existia em três lugares que não se
// falavam: a ordem dos planos em accessGuard (frontend), a lista de cadeados
// em applyPlan (frontend, escrita à mão) e um requirePro solto em b2b_ai.ts.
// O resultado previsível: o cadeado do Copilot ficou aceso no plano Pro
// porque alguém esqueceu de acrescentar uma string numa das listas — e, do
// outro lado, TODAS as demais travas eram só CSS: as rotas respondiam
// normalmente pra quem chamasse direto.
//
// Agora a regra tem um dono. O frontend desenha o que este módulo disser; as
// rotas bloqueiam com o middleware daqui; a tela de Planos mostra o veredito
// calculado aqui. Acrescentar um recurso novo é acrescentar UMA linha em
// RECURSOS — o cadeado, a trava e a recomendação vêm junto.

// ── Leitura do plano ───────────────────────────────────────────────────────
//
// Sem cache: conceder um teste ou trocar o plano precisa valer no clique
// seguinte, e é uma consulta por chave do tenant — barata perto do custo de
// errar. (A MATRIZ tem cache de 15s, porque é a mesma para todo mundo e muda
// uma vez por mês; ver plano-banco.ts.)
//
// Devolve o plano EM VIGOR: o contratado, ou o do teste por tempo, o que for
// maior. Toda trava do app já passava por aqui, então este foi o único lugar
// que precisou saber que testes existem — as portas de rota, o cadeado da tela
// e a recomendação da tela de Planos vieram junto sem mudar uma linha.
export async function planoDoDono(dono: number): Promise<Plano> {
  return (await planoEfetivo(dono)).plano as Plano;
}

/**
 * O plano que vale para ESTA requisição.
 *
 * Para o Master Admin, o mais alto, sempre — na Matriz e dentro do portal de
 * qualquer cliente. Ele é quem controla o que cada plano abre; não faz sentido
 * ser travado por um. Antes, ao entrar no portal de um cliente no Gratuito, ele
 * herdava as travas e as cotas daquele cliente e não conseguia nem abrir a
 * tela que estava ali para conferir.
 *
 * Toda porta de plano passa por aqui (exigeRecurso, Contratos, a porta e a
 * cota do Copilot, a cota de propostas, o assento de vendedor), então esta é a
 * única linha que precisa saber disso. O plano DE VERDADE da empresa continua
 * em planoDoDono — é o que a tela de Planos mostra, inclusive para ele.
 */
export async function planoDaRequisicao(req: Request): Promise<Plano> {
  // O mais alto da escada (melhorias-69): era "pro", de quando o Pro era o topo — e o Master Admin ficava sem o
  // Business e o Ultra (o Hub Financeiro, o CFO Virtual…) até dentro do portal que foi conferir.
  // Issue #35: só na plataforma (a Matriz e o Command Center). Dentro do portal de um cliente ele vê o plano
  // daquele cliente — o que o cliente vê, com os mesmos cadeados —, nunca a tela funcionando fora do plano.
  if (veTodasAsEmpresas(req)) return PLANO_DO_MASTER_ADMIN;
  return planoDoDono(ownerId(req));
}

// ── Middleware ─────────────────────────────────────────────────────────────
//
// O mínimo de cada recurso é lido A CADA requisição, e não capturado quando o
// middleware é montado. É o que faz a mudança no painel valer sem reiniciar o
// servidor: capturar `RECURSOS[recurso].minimo` aqui em cima congelaria a
// matriz no boot, e o painel viraria enfeite até o próximo deploy.
export function exigeRecurso(recurso: Recurso, opcoes: { leitura?: boolean } = {}) {
  const def = RECURSOS[recurso];
  return async function (req: Request, res: Response, next: NextFunction): Promise<void> {
    // Issue #9: nos módulos de dados, o que saiu do plano continua visível para ler (GET); só não se usa.
    if (opcoes.leitura && soLeitura(req.method)) { next(); return; }
    if (!isDatabaseConfigured) {
      res.status(503).json({ error: "Banco de dados indisponível." });
      return;
    }
    // O Master Admin tem tudo liberado (melhorias-69): no Command Center, na empresa dele e no portal de um
    // cliente, nenhuma funcionalidade fica atrás do plano nem da matriz. Quem simula o cliente é o diretor.
    // Issue #35: dentro do portal de um cliente, ele passa pela porta do plano do cliente, como o cliente.
    if (veTodasAsEmpresas(req)) { next(); return; }
    // O mínimo (matriz), o plano e a licença sob medida da empresa saem juntos.
    const [matriz, plano, sob] = await Promise.all([matrizDePlanos(), planoDaRequisicao(req), sobMedidaDoPedido(req)]);
    // A herança de quem já assinava (melhorias-54) entra junto: recursoComLicenca.
    if (recursoComLicenca(recurso, plano, matriz, sob)) {
      next();
      return;
    }
    // Bloqueada na licença da empresa (o plano tem, ela não): oferecer upgrade
    // seria mentira — quem libera é a plataforma.
    if (sob.recursos[recurso] === false) {
      res.status(403).json({
        error: `${def.nome} não está liberado na licença da sua empresa. Fale com o suporte do JOE.`,
        recurso, plano_atual: plano, bloqueado_na_licenca: true,
      });
      return;
    }
    // Com chave por plano, "o plano mínimo" deixou de existir: o que importa
    // é o primeiro plano ACIMA do atual que tem a funcionalidade (ou nenhum).
    // Issue #9: junto vem o caminho — o plano à venda com o preço, ou, no Custom, o módulo que falta.
    const sobe = planoParaLiberar(plano, recurso, matriz);
    const upgrade = ofertaDeUpgrade({ plano, recurso, matriz, personalizado: !!sob.personalizado });
    res.status(403).json({
      error: fraseDoBloqueio(recurso, upgrade),
      recurso,
      plano_atual: plano,
      plano_minimo: sobe,
      upgrade,
      ...(opcoes.leitura ? { so_leitura: true } : {}),
    });
  };
}

// ── Issue #35: o teto de negócios ativos (o Gratuito) ──────────────────────
/** Os negócios ATIVOS da empresa: abertos (fora das colunas de ganho e de perda) e fora do Histórico. */
export async function negociosAtivos(dono: number): Promise<number> {
  const [r] = await db.select({ n: count() }).from(leadsTable)
    .leftJoin(boardListsTable, eq(boardListsTable.id, leadsTable.listId))
    .where(and(eq(leadsTable.ownerId, dono), isNull(leadsTable.arquivadoEm),
      sql`coalesce(${boardListsTable.isWon}, false) = false`, sql`coalesce(${boardListsTable.isLost}, false) = false`,
      sql`${leadsTable.estagio}::text <> 'ganho'`));
  return Number(r?.n ?? 0);
}

/**
 * Cabem mais `novos` negócios ativos nesta empresa? null = sim; senão, a resposta 403 pronta, com o caminho (o Starter).
 * O Master Admin, na plataforma, não tem teto; no portal de um cliente, o teto é o do cliente.
 */
export async function bloqueioDoTetoDeNegocios(req: Request, novos = 1): Promise<{ error: string; teto: number; ativos: number; plano_minimo: Plano; upgrade: { plano: Plano; nome: string; preco: number } } | null> {
  if (veTodasAsEmpresas(req) || !isDatabaseConfigured) return null;
  const dono = ownerId(req);
  const [plano, sob] = await Promise.all([planoDaRequisicao(req), sobMedidaDaEmpresa(dono)]);
  const teto = TETO_DE_NEGOCIOS_ATIVOS[plano];
  if (teto === null || sob.personalizado) return null;
  const ativos = await negociosAtivos(dono);
  if (cabeNegocioAtivo(plano, ativos, novos)) return null;
  const preco = PRECO_MENSAL.standard;
  return { error: fraseDoTetoDeNegocios(teto, preco), teto, ativos, plano_minimo: "standard", upgrade: { plano: "standard", nome: NOME_PLANO.standard, preco } };
}

/** A empresa tem a funcionalidade hoje? Para o que roda sem login (o aceite pelo link, as rodadas). */
export async function empresaTemRecurso(dono: number, recurso: Recurso): Promise<boolean> {
  const [matriz, plano, sob] = await Promise.all([matrizDePlanos(), planoDoDono(dono), sobMedidaDaEmpresa(dono)]);
  return recursoComLicenca(recurso, plano, matriz, sob);
}

// ── Uso ────────────────────────────────────────────────────────────────────
// Vendedores é TOTAL (é um assento, não um evento); reuniões e propostas são
// do mês corrente. Contamos no banco em vez de trazer as linhas: numa conta
// com mil propostas, um count() custa o mesmo que com dez.
export async function usoDoDono(dono: number): Promise<Uso> {
  if (!isDatabaseConfigured) return { reunioes: 0, vendedores: 0, propostas: 0 };
  const desde = inicioDoMes();
  const [reunioes, vendedores, propostas] = await Promise.all([
    db.select({ n: count() }).from(reunioesTable)
      .where(and(eq(reunioesTable.ownerId, dono), gte(reunioesTable.createdAt, desde))),
    db.select({ n: count() }).from(sellersTable).where(eq(sellersTable.ownerId, dono)),
    db.select({ n: count() }).from(proposalsTable)
      .where(and(eq(proposalsTable.ownerId, dono), gte(proposalsTable.createdAt, desde))),
  ]);
  return {
    reunioes: Number(reunioes[0]?.n ?? 0),
    vendedores: Number(vendedores[0]?.n ?? 0),
    propostas: Number(propostas[0]?.n ?? 0),
  };
}
