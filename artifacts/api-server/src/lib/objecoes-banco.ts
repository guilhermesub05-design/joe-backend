// ─────────────────────────────────────────────────────────────────────────────
// A memória de objeções: o banco (as regras estão em lib/objecoes.ts)
// ─────────────────────────────────────────────────────────────────────────────
import { and, desc, eq, lt } from "drizzle-orm";
import { db, pool, objecoesTable, leadsTable, boardListsTable, type Objecao } from "@workspace/db";
import { logger } from "./logger";
import { condDoAlcance, type Alcance } from "./alcance";
import {
  CATEGORIAS, ROTULO, acaoParaObjecao, memoriaDoNegocio, motivoDePerdaSugerido, objecoesDoCopilot, padraoDoFunil,
  principalEmAberto, type Categoria, type GrupoDaMemoria, type ItemDaMemoria, type NegocioDoPadrao, type ObjecaoNova,
  type Origem,
} from "./objecoes";

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Banco = typeof db | Transacao;

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

function paraItem(r: Objecao): ItemDaMemoria {
  return {
    id: r.id, categoria: r.categoria, texto: r.texto, status: r.status, avaliacao: r.avaliacao, resposta: r.resposta,
    contorno: r.contorno, origem: r.origem, operador: r.operador, criadoEm: r.criadoEm, resolvidaEm: r.resolvidaEm,
    resolvidaPor: r.resolvidaPor,
  };
}

function itemJSON(i: ItemDaMemoria) {
  return {
    id: i.id, categoria: i.categoria, texto: i.texto, status: i.status, avaliacao: i.avaliacao, resposta: i.resposta,
    contorno: i.contorno, origem: i.origem, operador: i.operador, criado_em: iso(i.criadoEm),
    resolvida_em: iso(i.resolvidaEm), resolvida_por: i.resolvidaPor,
  };
}

function grupoJSON(g: GrupoDaMemoria) {
  return {
    categoria: g.categoria, rotulo: g.rotulo, status: g.status, vezes: g.vezes, abertas: g.abertas,
    ultima: itemJSON(g.ultima), resolucao: g.resolucao ? itemJSON(g.resolucao) : null,
    acao: g.status === "aberta" ? acaoParaObjecao(g) : null,
    itens: g.itens.map(itemJSON),
  };
}

export const CATEGORIAS_JSON = CATEGORIAS.map((c) => ({ chave: c, rotulo: ROTULO[c] }));

/** A memória de um negócio, pronta para a ficha: agrupada, com a próxima ação e o motivo de perda sugerido. */
export async function memoriaDoLead(ownerId: number, leadId: number, banco: Banco = db) {
  const rows = await banco.select().from(objecoesTable)
    .where(and(eq(objecoesTable.ownerId, ownerId), eq(objecoesTable.leadId, leadId)))
    .orderBy(desc(objecoesTable.criadoEm), desc(objecoesTable.id));
  const grupos = memoriaDoNegocio(rows.map(paraItem));
  const principal = principalEmAberto(grupos);
  return {
    grupos: grupos.map(grupoJSON),
    principal: principal?.categoria ?? null,
    acao: principal ? acaoParaObjecao(principal) : null,
    motivo_sugerido: motivoDePerdaSugerido(grupos),
    categorias: CATEGORIAS_JSON,
  };
}

type Contexto = {
  ownerId: number;
  leadId: number;
  origem: Origem;
  operador: string;
  userId?: number | null;
  reuniaoId?: number | null;
  historicoId?: number | null;
  quando?: Date;
};

/**
 * Grava objeções novas de um negócio. As que já entram contornadas (o Copilot
 * avaliou a resposta como "resolvida", ou o vendedor registrou já contornada)
 * fecham as ocorrências abertas MAIS ANTIGAS da mesma categoria — as da mesma
 * reunião ficam como estão: se o cliente levantou preço duas vezes e só uma
 * foi respondida, preço continua em aberto.
 */
export async function guardarObjecoes(banco: Banco, ctx: Contexto, novas: ObjecaoNova[]): Promise<number> {
  if (!novas.length) return 0;
  const quando = ctx.quando ?? new Date();
  const inseridas = await banco.insert(objecoesTable).values(novas.map((n) => ({
    ownerId: ctx.ownerId, leadId: ctx.leadId, categoria: n.categoria, texto: n.texto, status: n.status,
    avaliacao: n.avaliacao, resposta: n.resposta, contorno: n.status === "contornada" ? n.contorno : null,
    origem: ctx.origem, reuniaoId: ctx.reuniaoId ?? null, historicoId: ctx.historicoId ?? null,
    userId: ctx.userId ?? null, operador: ctx.operador, criadoEm: quando,
    resolvidaEm: n.status === "contornada" ? quando : null,
    resolvidaPor: n.status === "contornada" ? ctx.operador : null,
  }))).returning({ id: objecoesTable.id });
  for (const categoria of new Set(novas.filter((n) => n.status === "contornada").map((n) => n.categoria))) {
    await banco.update(objecoesTable)
      .set({ status: "contornada", resolvidaEm: quando, resolvidaPor: ctx.operador })
      .where(and(
        eq(objecoesTable.ownerId, ctx.ownerId), eq(objecoesTable.leadId, ctx.leadId), eq(objecoesTable.categoria, categoria),
        eq(objecoesTable.status, "aberta"), lt(objecoesTable.criadoEm, quando),
      ));
  }
  return inseridas.length;
}

/** As objeções de uma análise do Copilot, gravadas junto com a reunião (mesma transação). */
export async function guardarDoCopilot(banco: Banco, ctx: Omit<Contexto, "origem">, objecoes: unknown): Promise<number> {
  return guardarObjecoes(banco, { ...ctx, origem: "copilot" }, objecoesDoCopilot(objecoes));
}

/** Contorna a objeção (a categoria inteira): fecha as ocorrências abertas dela. Devolve quantas fechou. */
export async function contornarCategoria(o: { ownerId: number; leadId: number; categoria: Categoria; contorno: string | null; operador: string }): Promise<number> {
  const r = await db.update(objecoesTable)
    .set({ status: "contornada", resolvidaEm: new Date(), resolvidaPor: o.operador, contorno: o.contorno })
    .where(and(
      eq(objecoesTable.ownerId, o.ownerId), eq(objecoesTable.leadId, o.leadId),
      eq(objecoesTable.categoria, o.categoria), eq(objecoesTable.status, "aberta"),
    ))
    .returning({ id: objecoesTable.id });
  return r.length;
}

/** Reabre a objeção: a ocorrência contornada mais recente volta a ficar em aberto. Se já está em aberto, nada muda. */
export async function reabrirCategoria(o: { ownerId: number; leadId: number; categoria: Categoria }): Promise<number> {
  const daCategoria = and(eq(objecoesTable.ownerId, o.ownerId), eq(objecoesTable.leadId, o.leadId), eq(objecoesTable.categoria, o.categoria));
  const [aberta] = await db.select({ id: objecoesTable.id }).from(objecoesTable).where(and(daCategoria, eq(objecoesTable.status, "aberta"))).limit(1);
  if (aberta) return 0;
  const [ultima] = await db.select({ id: objecoesTable.id }).from(objecoesTable)
    .where(and(daCategoria, eq(objecoesTable.status, "contornada")))
    .orderBy(desc(objecoesTable.resolvidaEm), desc(objecoesTable.id)).limit(1);
  if (!ultima) return 0;
  await db.update(objecoesTable).set({ status: "aberta", resolvidaEm: null, resolvidaPor: null, contorno: null })
    .where(eq(objecoesTable.id, ultima.id));
  return 1;
}

/** Uma ocorrência, conferindo a empresa e o alcance (o negócio tem de ser de quem pede). */
export async function objecaoAlcancavel(ownerId: number, a: Alcance, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [r] = await db.select({ id: objecoesTable.id, leadId: objecoesTable.leadId })
    .from(objecoesTable)
    .innerJoin(leadsTable, and(eq(leadsTable.id, objecoesTable.leadId), eq(leadsTable.ownerId, ownerId)))
    .where(and(eq(objecoesTable.id, id), eq(objecoesTable.ownerId, ownerId), condDoAlcance(a, leadsTable.sellerId)))
    .limit(1);
  return r ?? null;
}

/**
 * O funil inteiro, para o Kanban e para o JOE: por negócio, as objeções em
 * aberto (a principal primeiro) e a próxima ação; e, se pedido, o padrão do
 * funil (o que trava, o que derruba, o que foi vencido). Respeita o alcance:
 * o vendedor vê só os negócios dele.
 */
export async function resumoDoFunil(ownerId: number, a: Alcance, comPadrao: boolean) {
  // As objeções e (para o padrão) os negócios saem juntos: um vaivém ao banco.
  const [rows, negocios] = await Promise.all([
    db.select({ o: objecoesTable }).from(objecoesTable)
      .innerJoin(leadsTable, and(eq(leadsTable.id, objecoesTable.leadId), eq(leadsTable.ownerId, ownerId)))
      .where(and(eq(objecoesTable.ownerId, ownerId), condDoAlcance(a, leadsTable.sellerId))),
    comPadrao
      ? db.select({
          id: leadsTable.id, estagio: leadsTable.estagio, motivoPerda: leadsTable.motivoPerda,
          ganho: boardListsTable.isWon, perdido: boardListsTable.isLost,
        }).from(leadsTable)
          .leftJoin(boardListsTable, and(eq(boardListsTable.id, leadsTable.listId), eq(boardListsTable.ownerId, ownerId)))
          .where(and(eq(leadsTable.ownerId, ownerId), condDoAlcance(a, leadsTable.sellerId)))
      : Promise.resolve(null),
  ]);
  const porLead = new Map<number, ItemDaMemoria[]>();
  for (const { o } of rows) {
    const lista = porLead.get(o.leadId) ?? [];
    lista.push(paraItem(o));
    porLead.set(o.leadId, lista);
  }
  const gruposPorLead = new Map<number, GrupoDaMemoria[]>();
  const por_lead: Record<string, unknown> = {};
  for (const [leadId, itens] of porLead) {
    const grupos = memoriaDoNegocio(itens);
    gruposPorLead.set(leadId, grupos);
    const abertas = grupos.filter((g) => g.status === "aberta");
    por_lead[String(leadId)] = {
      abertas: abertas.map((g) => ({
        categoria: g.categoria, rotulo: g.rotulo, vezes: g.vezes, abertas: g.abertas, texto: g.ultima.texto,
        ultima_em: iso(g.ultima.criadoEm), avaliacao: g.ultima.avaliacao, origem: g.ultima.origem,
      })),
      contornadas: grupos.filter((g) => g.status === "contornada").map((g) => g.categoria),
      principal: abertas[0]?.categoria ?? null,
      acao: abertas[0] ? acaoParaObjecao(abertas[0]) : null,
    };
  }
  if (!comPadrao || !negocios) return { por_lead, padrao: null };

  const padrao = padraoDoFunil(negocios.map((n): NegocioDoPadrao => {
    const grupos = gruposPorLead.get(n.id) ?? [];
    return {
      situacao: n.perdido ? "perdido" : n.ganho || (n.ganho == null && n.estagio === "ganho") ? "ganho" : "aberto",
      categorias: grupos.map((g) => g.categoria),
      abertas: grupos.filter((g) => g.status === "aberta").map((g) => g.categoria),
      motivoPerda: n.motivoPerda,
    };
  }));
  return { por_lead, padrao };
}

// ── As reuniões de antes desta memória ───────────────────────────────────
//
// As reuniões analisadas antes da memória existir já têm as objeções dentro da
// análise. Esta migração, que roda UMA vez (tabela migracoes), traz essas
// objeções para a memória, com a data da reunião — sem ela, o JOE só passaria
// a lembrar do que for dito daqui para a frente.
//
// Tudo numa transação: a marca da migração e as objeções entram juntas. Se o
// processo cair no meio, nada fica gravado e o próximo boot tenta de novo; se
// duas instâncias subirem juntas, a segunda espera a marca da primeira e não
// faz nada. E cada reunião só é importada se ainda não tiver objeção nenhuma
// gravada — uma reunião salva pelo Copilot durante o boot já trouxe as dela.
export const MIGRACAO_OBJECOES = "objecoes-das-reunioes-2026-10";

export async function migrarObjecoesDasReunioes(): Promise<{ rodou: boolean; reunioes: number; objecoes: number } | null> {
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[objeções] sem conexão para importar as reuniões antigas — tento no próximo boot");
    return null;
  }
  try {
    await client.query("BEGIN");
    const marca = await client.query(
      `INSERT INTO "migracoes" ("nome", "detalhes") VALUES ($1, 'importando') ON CONFLICT ("nome") DO NOTHING RETURNING "nome"`,
      [MIGRACAO_OBJECOES],
    );
    if (!marca.rowCount) {
      await client.query("ROLLBACK");
      return { rodou: false, reunioes: 0, objecoes: 0 };
    }
    const { rows } = await client.query(
      `SELECT r."id", r."owner_id", r."lead_id", r."operador", r."created_at", r."analise"->'objecoes' AS "objecoes"
         FROM "reunioes" r
        WHERE r."owner_id" IS NOT NULL
          AND jsonb_typeof(r."analise"->'objecoes') = 'array'
          AND jsonb_array_length(r."analise"->'objecoes') > 0
          AND NOT EXISTS (SELECT 1 FROM "objecoes" o WHERE o."reuniao_id" = r."id")
        ORDER BY r."created_at", r."id"`,
    );
    let reunioes = 0, objecoes = 0;
    for (const r of rows as { id: number; owner_id: number; lead_id: number; operador: string | null; created_at: Date; objecoes: unknown }[]) {
      const novas = objecoesDoCopilot(r.objecoes);
      if (!novas.length) continue;
      reunioes++;
      const operador = r.operador || "JOE Copilot";
      for (const n of novas) {
        const contornada = n.status === "contornada";
        await client.query(
          `INSERT INTO "objecoes" ("owner_id","lead_id","categoria","texto","status","avaliacao","resposta","contorno","origem","reuniao_id","operador","criado_em","resolvida_em","resolvida_por")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'copilot',$9,$10,$11,$12,$13)`,
          [r.owner_id, r.lead_id, n.categoria, n.texto, n.status, n.avaliacao, n.resposta, contornada ? n.contorno : null,
            r.id, operador, r.created_at, contornada ? r.created_at : null, contornada ? operador : null],
        );
        objecoes++;
      }
      // Mesma regra de guardarObjecoes: o que a reunião resolveu fecha as abertas mais antigas.
      for (const categoria of new Set(novas.filter((n) => n.status === "contornada").map((n) => n.categoria))) {
        await client.query(
          `UPDATE "objecoes" SET "status"='contornada', "resolvida_em"=$4, "resolvida_por"=$5
            WHERE "owner_id"=$1 AND "lead_id"=$2 AND "categoria"=$3 AND "status"='aberta' AND "criado_em" < $4`,
          [r.owner_id, r.lead_id, categoria, r.created_at, operador],
        );
      }
    }
    const resumo = `${objecoes} objeção(ões) de ${reunioes} reunião(ões) do Copilot`;
    await client.query(`UPDATE "migracoes" SET "detalhes" = $1 WHERE "nome" = $2`, [resumo, MIGRACAO_OBJECOES]);
    await client.query("COMMIT");
    if (objecoes) logger.info(`[objeções] Memória de objeções montada a partir das reuniões antigas: ${resumo}.`);
    return { rodou: true, reunioes, objecoes };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    logger.warn({ code: (err as { code?: string })?.code, msg: (err as Error)?.message },
      "[objeções] a importação das reuniões antigas não rodou — tento de novo no próximo boot");
    return null;
  } finally {
    client.release();
  }
}
