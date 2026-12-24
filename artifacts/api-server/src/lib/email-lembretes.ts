// O lembrete de resposta (melhorias-64): o e-mail que sai pelo JOE para um contato com negócio fica de olho por X dias
// (quem escreve escolhe no compositor; o padrão é 3). Venceu: o JOE confere na caixa se o cliente respondeu (qualquer
// pasta, depois do envio). Não respondeu: o vendedor do negócio recebe o aviso (sino e celular), ganha uma tarefa na
// Agenda (o próximo dia útil às 9h) e, em E-mail › Sem resposta, o JOE escreve o follow-up. Negócio fechado: some.
// Um processo só cuida da fila (soNoDono); cada lembrete é pego com FOR UPDATE SKIP LOCKED.
import { and, eq } from "drizzle-orm";
import { db, pool, leadsTable, meetingsTable } from "@workspace/db";
import { logger } from "./logger";
import { soNoDono } from "./processos";
import { notificar } from "./push";
import type { Alcance } from "./alcance";
import { acharEnviado, isInboxConfiguredForOwner, mensagensDoContato } from "./inbox";
import { horaDaTarefa, respondeu, textoDoLembrete, venceEm } from "./lembrete-regras";

/** Escreveu de novo para o contato: os lembretes antigos daquele negócio saem da fila e de "Sem resposta". */
export async function resolverLembretes(oid: number, leadIds: number[]): Promise<void> {
  if (!leadIds.length) return;
  await pool.query(`UPDATE email_lembretes SET status = 'seguido' WHERE owner_id = $1 AND lead_id = ANY($2::int[]) AND status IN ('aguardando', 'avisado')`, [oid, leadIds]);
}

export async function criarLembretes(o: { oid: number; userId: number | null; pares: { leadId: number; endereco: string }[]; assunto: string; messageId: string | null; dias: number; enviadoEm?: Date }): Promise<number> {
  if (!o.dias || !o.pares.length) return 0;
  const enviado = o.enviadoEm ?? new Date();
  let n = 0;
  for (const p of o.pares.slice(0, 10)) {
    await pool.query(
      `INSERT INTO email_lembretes (owner_id, lead_id, user_id, para, assunto, message_id, dias, enviado_em, vence_em) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [o.oid, p.leadId, o.userId, p.endereco, o.assunto.slice(0, 300), o.messageId, o.dias, enviado, venceEm(enviado, o.dias)]);
    n++;
  }
  return n;
}

/** Os "Sem resposta" (já avisados) que a pessoa enxerga: a gestão, os da empresa; o vendedor, os dos negócios dele. */
export async function listarLembretes(oid: number, a: Alcance) {
  if (a.tipo === "nada") return { avisados: [], aguardando: 0 };
  const meus = a.tipo === "meus" ? a.sellerId : null;
  const { rows } = await pool.query(
    `SELECT l.id, l.para, l.assunto, l.enviado_em, l.avisado_em, l.dias, l.status, n.id AS lead_id, n.nome, n.empresa
       FROM email_lembretes l JOIN leads n ON n.id = l.lead_id AND n.owner_id = l.owner_id
      WHERE l.owner_id = $1 AND l.status IN ('avisado', 'aguardando', 'conferindo') AND ($2::int IS NULL OR n.seller_id = $2)
      ORDER BY l.vence_em LIMIT 200`, [oid, meus]);
  return {
    avisados: rows.filter((r) => r.status === "avisado").map((r) => ({ id: r.id, para: r.para, assunto: r.assunto, enviado_em: r.enviado_em, avisado_em: r.avisado_em, dias: r.dias, lead_id: r.lead_id, nome: r.nome, empresa: r.empresa })),
    aguardando: rows.filter((r) => r.status !== "avisado").length,
  };
}

/** Um lembrete que a pessoa enxerga (o mesmo alcance da lista). */
async function doAlcance(oid: number, id: number, a: Alcance): Promise<{ id: number; message_id: string | null; status: string } | null> {
  if (a.tipo === "nada") return null;
  const { rows: [r] } = await pool.query(
    `SELECT l.id, l.message_id, l.status FROM email_lembretes l JOIN leads n ON n.id = l.lead_id AND n.owner_id = l.owner_id
      WHERE l.id = $1 AND l.owner_id = $2 AND ($3::int IS NULL OR n.seller_id = $3)`, [id, oid, a.tipo === "meus" ? a.sellerId : null]);
  return r ?? null;
}
export async function dispensarLembrete(oid: number, id: number, a: Alcance): Promise<boolean> {
  const r = await doAlcance(oid, id, a);
  if (!r || !["avisado", "aguardando"].includes(r.status)) return false;
  await pool.query(`UPDATE email_lembretes SET status = 'dispensado' WHERE id = $1`, [id]);
  return true;
}
/** O e-mail que ficou sem resposta, em Enviados: o "Escrever follow-up" abre o JOE nele. */
export async function mensagemDoLembrete(oid: number, id: number, a: Alcance): Promise<{ uid: number; pasta: string } | { erro: string; status: number }> {
  const r = await doAlcance(oid, id, a);
  if (!r) return { erro: "Lembrete não encontrado.", status: 404 };
  if (!r.message_id) return { erro: "Não guardei a identificação desse e-mail. Abra-o em Enviados.", status: 404 };
  const achado = await acharEnviado(oid, r.message_id).catch(() => null);
  return achado ?? { erro: "Não achei esse e-mail em Enviados. Abra-o pela aba E-mail.", status: 404 };
}

/** Uma volta da fila: os lembretes vencidos são conferidos agora. Devolve quantos viraram aviso. */
export async function rodarLembretes(agora = new Date()): Promise<number> {
  await pool.query(`UPDATE email_lembretes SET status = 'aguardando' WHERE status = 'conferindo' AND pego_em < now() - interval '30 minutes'`);
  const { rows } = await pool.query(
    `UPDATE email_lembretes SET status = 'conferindo', pego_em = now()
      WHERE id IN (SELECT id FROM email_lembretes WHERE status = 'aguardando' AND vence_em <= $1 ORDER BY vence_em LIMIT 20 FOR UPDATE SKIP LOCKED)
      RETURNING id, owner_id, lead_id, para, assunto, dias, enviado_em`, [agora]);
  let avisados = 0;
  for (const r of rows) {
    try {
      const [n] = await db.select({ nome: leadsTable.nome, empresa: leadsTable.empresa, sellerId: leadsTable.sellerId, closedAt: leadsTable.closedAt })
        .from(leadsTable).where(and(eq(leadsTable.id, r.lead_id), eq(leadsTable.ownerId, r.owner_id))).limit(1);
      if (!n || n.closedAt) { await pool.query(`UPDATE email_lembretes SET status = 'cancelado' WHERE id = $1`, [r.id]); continue; }
      const enviado = new Date(r.enviado_em);
      const leitura = await isInboxConfiguredForOwner(r.owner_id).catch(() => false);
      if (leitura) {
        let resposta: boolean;
        try { resposta = respondeu((await mensagensDoContato(r.owner_id, [r.para], 0)).messages, r.para, enviado); }
        catch (err) {   // a caixa não abriu agora: confere de novo em 1 hora
          await pool.query(`UPDATE email_lembretes SET status = 'aguardando', vence_em = now() + interval '1 hour' WHERE id = $1`, [r.id]);
          logger.warn({ msg: (err as Error)?.message, id: r.id }, "[lembretes] não consegui ler a caixa — confiro de novo em 1 hora");
          continue;
        }
        if (resposta) { await pool.query(`UPDATE email_lembretes SET status = 'respondido' WHERE id = $1`, [r.id]); continue; }
      }
      const t = textoDoLembrete({ nome: n.nome, empresa: n.empresa, assunto: r.assunto, enviadoEm: enviado, dias: r.dias, semLeitura: !leitura });
      await db.insert(meetingsTable).values({ ownerId: r.owner_id, leadId: r.lead_id, sellerId: n.sellerId ?? null, titulo: t.tarefa, descricao: t.descricao,
        scheduledAt: horaDaTarefa(agora), duracaoMinutos: 15, reminderMinutes: 0 });
      await pool.query(`UPDATE email_lembretes SET status = 'avisado', avisado_em = now() WHERE id = $1`, [r.id]);
      void notificar({ empresaId: r.owner_id, sellerId: n.sellerId ?? null, paraDiretoria: !n.sellerId, tipo: "email_lembrete", titulo: t.titulo, mensagem: t.mensagem, dados: { aba: "caixa" } })
        .catch(() => undefined);
      avisados++;
    } catch (err) {
      await pool.query(`UPDATE email_lembretes SET status = 'aguardando', vence_em = now() + interval '1 hour' WHERE id = $1`, [r.id]).catch(() => undefined);
      logger.warn({ msg: (err as Error)?.message, id: r.id }, "[lembretes] a conferência falhou — tento de novo em 1 hora");
    }
  }
  return avisados;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarLembretes(): void {
  if (relogio) return;
  // EMAIL_LEMBRETES_MS: só os testes encurtam a volta.
  const volta = Number(process.env.EMAIL_LEMBRETES_MS) > 0 ? Number(process.env.EMAIL_LEMBRETES_MS) : 15 * 60_000;
  let rodando = false;
  const rodar = () => {
    if (rodando || !soNoDono("email-lembretes")) return;
    rodando = true;
    rodarLembretes(new Date())
      .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[lembretes] a volta falhou — tento na próxima"))
      .finally(() => { rodando = false; });
  };
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}
