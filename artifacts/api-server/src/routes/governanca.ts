import { Router, type IRouter } from "express";
import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, finTrilhaTable, usersTable, type FinTrilha } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { soDiretoria } from "../lib/portas-da-gestao";
import { NOME_DO_PAPEL } from "../lib/permissoes";
import { conferirTrilha } from "../lib/trilha";
import { ACOES, ehAcao, codigoDoSelo, lerCodigo, lerFiltrosDaTrilha, MOTIVO_DA_QUEBRA } from "../lib/trilha-regras";

// ─────────────────────────────────────────────────────────────────────────────
// Governança e Auditoria Financeira
//
// A trilha do financeiro da empresa (financial_audit_logs), só para a
// diretoria: o diretor e o Master Admin. O Diretor Financeiro OPERA o caixa e
// o gestor também pode; nenhum dos dois vê esta tela — quem confere não é quem
// paga. Tudo aqui é leitura: a trilha não tem rota de editar nem de apagar.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();
router.use("/governanca", soDiretoria);

const nomeDoPapel = (p: string | null) => (p && p in NOME_DO_PAPEL ? NOME_DO_PAPEL[p as keyof typeof NOME_DO_PAPEL] : p ?? "");

function registroParaTela(l: FinTrilha, fotos: Map<number, string | null>) {
  const acao = ehAcao(l.actionType) ? ACOES[l.actionType] : null;
  return {
    id: l.id, seq: l.seq, em: l.timestamp.toISOString(),
    usuario: {
      id: l.userId, nome: l.userNome, email: l.userEmail, papel: l.userPapel, papel_nome: nomeDoPapel(l.userPapel),
      foto: l.userId !== null ? fotos.get(l.userId) ?? null : null,
    },
    ip: l.ipAddress,
    acao: l.actionType, acao_nome: acao?.nome ?? l.actionType, sentido: acao?.sentido ?? null,
    alvo_tipo: l.alvoTipo, alvo_id: l.alvoId,
    descricao: l.descricao,
    valor_centavos: l.valorCentavos === null ? null : Number(l.valorCentavos),
    alerta: l.alerta,
    antes: l.oldValue ?? null, depois: l.newValue ?? null,
    selo: l.hash, selo_anterior: l.hashAnterior, codigo: codigoDoSelo(l.hash),
  };
}

async function fotosDe(ids: number[]): Promise<Map<number, string | null>> {
  if (!ids.length) return new Map();
  const us = await db.select({ id: usersTable.id, foto: usersTable.photoUrl }).from(usersTable).where(inArray(usersTable.id, ids));
  return new Map(us.map((u) => [u.id, u.foto ?? null]));
}

// O dia de Brasília: "de 10/10 até 12/10" é de 10/10 00:00 a 12/10 23:59:59 no horário de lá.
const desdeODia = (d: string) => sql`(${d}::date::timestamp AT TIME ZONE 'America/Sao_Paulo')`;
const ateODia = (d: string) => sql`((${d}::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')`;

router.get("/governanca/trilha", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const f = lerFiltrosDaTrilha(req.query as Record<string, unknown>);
  if (!f.ok) { res.status(400).json({ error: f.erro }); return; }
  const T = finTrilhaTable;
  const filtros: SQL[] = [eq(T.ownerId, oid)];
  if (f.valor.de) filtros.push(sql`${T.timestamp} >= ${desdeODia(f.valor.de)}`);
  if (f.valor.ate) filtros.push(sql`${T.timestamp} < ${ateODia(f.valor.ate)}`);
  if (f.valor.usuario) filtros.push(eq(T.userId, f.valor.usuario));
  if (f.valor.soAlertas) filtros.push(eq(T.alerta, true));
  const onde = and(...filtros)!;
  const pagina = f.valor.antesDe ? and(onde, lt(T.seq, f.valor.antesDe))! : onde;

  const [linhas, [conta], pessoas] = await Promise.all([
    db.select().from(T).where(pagina).orderBy(desc(T.seq)).limit(f.valor.limite + 1),
    db.select({
      total: sql<number>`count(*)::int`,
      alertas: sql<number>`(count(*) FILTER (WHERE ${T.alerta}))::int`,
      pessoas: sql<number>`count(DISTINCT ${T.userId})::int`,
    }).from(T).where(onde),
    // Todos que já mexeram no caixa (para o filtro), com o nome e o papel do registro mais recente.
    db.execute(sql`SELECT DISTINCT ON (user_id) user_id, user_nome, user_papel FROM financial_audit_logs
                   WHERE owner_id = ${oid} AND user_id IS NOT NULL ORDER BY user_id, seq DESC`),
  ]);
  const mais = linhas.length > f.valor.limite;
  const pagina1 = linhas.slice(0, f.valor.limite);
  const listaPessoas = (pessoas.rows as { user_id: number; user_nome: string; user_papel: string | null }[]);
  const fotos = await fotosDe([...new Set([...pagina1.map((l) => l.userId), ...listaPessoas.map((p) => p.user_id)].filter((x): x is number => x !== null))]);
  res.json({
    registros: pagina1.map((l) => registroParaTela(l, fotos)),
    tem_mais: mais,
    proxima: mais ? pagina1[pagina1.length - 1]!.seq : null,
    contagem: { total: Number(conta?.total ?? 0), alertas: Number(conta?.alertas ?? 0), pessoas: Number(conta?.pessoas ?? 0) },
    pessoas: listaPessoas
      .map((p) => ({ id: p.user_id, nome: p.user_nome, papel: p.user_papel, papel_nome: nomeDoPapel(p.user_papel), foto: fotos.get(p.user_id) ?? null }))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
  });
});

router.get("/governanca/integridade", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const c = await conferirTrilha(oid);
  res.json({
    ok: c.ok, total: c.total, conferidos: c.conferidas,
    ultimo: c.ultimo ? { seq: c.ultimo.seq, selo: c.ultimo.hash, codigo: codigoDoSelo(c.ultimo.hash) } : null,
    quebra: c.ok ? null : { seq: c.seq, motivo: c.motivo, texto: MOTIVO_DA_QUEBRA[c.motivo!] },
    conferido_em: new Date().toISOString(),
  });
});

// O código impresso num relatório exportado: acha o registro da exportação e
// mostra o que foi carimbado nela (quem, quando, o mês e os totais).
router.get("/governanca/verificar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const codigo = lerCodigo(req.query.codigo);
  if (!codigo) { res.status(400).json({ error: "Código inválido: são 16 letras e números, como 9F3A-0C21-7B44-E1D0." }); return; }
  const T = finTrilhaTable;
  const [l] = await db.select().from(T)
    .where(and(eq(T.ownerId, oid), eq(T.actionType, "RELATORIO_EXPORTADO"), sql`${T.hash} LIKE ${codigo + "%"}`))
    .orderBy(desc(T.seq)).limit(1);
  if (!l) { res.json({ encontrado: false }); return; }
  const c = await conferirTrilha(oid);
  // O registro só vale se a corrente estiver inteira ATÉ ele.
  const integro = c.ok || (c.seq !== null && c.seq > l.seq);
  res.json({ encontrado: true, integro, registro: registroParaTela(l, await fotosDe(l.userId !== null ? [l.userId] : [])) });
});

export default router;
