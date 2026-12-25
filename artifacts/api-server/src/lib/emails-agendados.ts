// "Enviar mais tarde" (melhorias-62): o e-mail fica guardado no banco (com os anexos) e sai na hora marcada pela conta
// de e-mail da empresa, como se a pessoa tivesse clicado em Enviar — a cópia em Enviados e o registro no histórico do
// negócio. Um processo só cuida da fila (soNoDono) e cada e-mail é pego com FOR UPDATE SKIP LOCKED: nada sai duas vezes.
// Falhou: tenta de novo em 5 minutos, até 3 vezes; depois avisa quem agendou. Os anexos saem do banco depois do envio.
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { soNoDono } from "./processos";
import { notificar } from "./push";
import { enviarDaCaixa, type EmailDaCaixa } from "./email";
import { guardarNaPasta, isInboxConfiguredForOwner } from "./inbox";
import { anotarNoHistorico } from "./email-historico";
import { depoisDaFalha } from "./email-modelos-regras";
import { criarLembretes, resolverLembretes } from "./email-lembretes";

type Guardado = {
  to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; inReplyTo: string | null; references: string[];
  anexos?: { filename: string; contentType: string; base64: string }[];
  lembreteDias?: number;
};
const paraGuardar = (e: EmailDaCaixa): Guardado => ({
  to: e.to, cc: e.cc ?? [], bcc: e.bcc ?? [], subject: e.subject, text: e.text, inReplyTo: e.inReplyTo ?? null, references: e.references ?? [],
  anexos: (e.attachments ?? []).map((a) => ({ filename: a.filename, contentType: a.contentType, base64: a.content.toString("base64") })),
});
const deGuardado = (g: Guardado): EmailDaCaixa => ({
  to: g.to ?? [], cc: g.cc ?? [], bcc: g.bcc ?? [], subject: g.subject ?? "", text: g.text ?? "", inReplyTo: g.inReplyTo ?? null, references: g.references ?? [],
  attachments: (g.anexos ?? []).map((a) => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.base64, "base64") })),
});

export async function agendarEmail(o: { oid: number; userId: number | null; sellerId: number | null; operador: string; enviarEm: Date; email: EmailDaCaixa; lembreteDias?: number }): Promise<number> {
  const g = { ...paraGuardar(o.email), lembreteDias: o.lembreteDias || 0 };
  const { rows } = await pool.query(
    `INSERT INTO email_agendados (owner_id, user_id, seller_id, operador, enviar_em, dados, para, assunto)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [o.oid, o.userId, o.sellerId, o.operador || null, o.enviarEm, JSON.stringify(g), g.to.join(", ").slice(0, 500), g.subject.slice(0, 300)]);
  return Number(rows[0].id);
}

/** Os agendados de quem pediu (a gestão vê os da empresa toda): os da fila, os que falharam e os enviados nos últimos 2 dias. */
export async function listarAgendados(oid: number, userId: number | null, todos: boolean) {
  const { rows } = await pool.query(
    `SELECT id, para, assunto, enviar_em, status, erro, operador, enviado_em, user_id,
            coalesce(jsonb_array_length(dados->'anexos'), 0)::int AS anexos
       FROM email_agendados
      WHERE owner_id = $1 AND ($2::boolean OR user_id = $3)
        AND (status IN ('agendado', 'enviando', 'falhou') OR (status = 'enviado' AND enviado_em > now() - interval '2 days'))
      ORDER BY enviar_em LIMIT 100`, [oid, todos, userId]);
  return rows.map((r) => ({ ...r, meu: r.user_id === userId }));
}

export async function cancelarAgendado(oid: number, id: number, userId: number | null, todos: boolean): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE email_agendados SET status = 'cancelado', dados = dados - 'anexos'
      WHERE id = $1 AND owner_id = $2 AND status = 'agendado' AND ($3::boolean OR user_id = $4)`, [id, oid, todos, userId]);
  return (rowCount ?? 0) > 0;
}

function avisarFalha(r: { owner_id: number; seller_id: number | null; assunto: string }, motivo: string): void {
  void notificar({
    empresaId: r.owner_id, sellerId: r.seller_id ?? null, paraDiretoria: !r.seller_id, tipo: "email_agendado",
    titulo: "O e-mail agendado não saiu",
    mensagem: `"${r.assunto || "(sem assunto)"}": ${motivo}`.slice(0, 480),
    dados: { aba: "caixa" },
  }).catch(() => undefined);
}

/** Uma volta da fila: os e-mails cuja hora chegou saem agora. Devolve quantos saíram. */
export async function rodarAgendados(agora = new Date()): Promise<number> {
  // Preso em "enviando" há mais de 15 minutos (o processo caiu no meio): não reenvia, porque pode ter saído.
  const presos = await pool.query(
    `UPDATE email_agendados SET status = 'falhou', erro = 'O envio foi interrompido no meio. Confira em Enviados se ele saiu.', dados = dados - 'anexos'
      WHERE status = 'enviando' AND pego_em < now() - interval '15 minutes' RETURNING owner_id, seller_id, assunto, erro`);
  for (const p of presos.rows) avisarFalha(p, p.erro);
  const { rows } = await pool.query(
    `UPDATE email_agendados SET status = 'enviando', tentativas = tentativas + 1, pego_em = now()
      WHERE id IN (SELECT id FROM email_agendados WHERE status = 'agendado' AND enviar_em <= $1 ORDER BY enviar_em LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING id, owner_id, user_id, seller_id, operador, dados, tentativas, assunto`, [agora]);
  let enviados = 0;
  for (const r of rows) {
    const email = deGuardado(r.dados as Guardado);
    try {
      const enviado = await enviarDaCaixa(r.owner_id, email);
      await pool.query(`UPDATE email_agendados SET status = 'enviado', enviado_em = now(), erro = NULL, dados = dados - 'anexos' WHERE id = $1`, [r.id]);
      enviados++;
      // O resto não segura o envio: a cópia em Enviados (onde o servidor não guarda sozinho) e o histórico do negócio.
      if (!enviado.servidorGuarda && (await isInboxConfiguredForOwner(r.owner_id).catch(() => false))) {
        await guardarNaPasta(r.owner_id, "sent", enviado.copia, ["\\Seen"]).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[agendados] saiu, mas a cópia não entrou em Enviados"));
      }
      const anotado = await anotarNoHistorico(r.owner_id, email, r.operador ?? "", { tipo: "todos" })
        .catch((err) => { logger.warn({ msg: (err as Error)?.message }, "[agendados] saiu, mas o registro no negócio falhou"); return null; });
      const dias = Number((r.dados as Guardado).lembreteDias) || 0;
      if (anotado) await resolverLembretes(r.owner_id, anotado.pares.map((p) => p.leadId)).catch(() => undefined);
      if (anotado && dias) await criarLembretes({ oid: r.owner_id, userId: r.user_id ?? null, pares: anotado.pares, assunto: email.subject, messageId: enviado.messageId, dias })
        .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[agendados] saiu, mas o lembrete de resposta não foi criado"));
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      const d = depoisDaFalha(Number(r.tentativas));
      if (d.status === "agendado") {
        await pool.query(`UPDATE email_agendados SET status = 'agendado', enviar_em = $2, erro = $3 WHERE id = $1`, [r.id, d.enviarEm, msg]);
      } else {
        await pool.query(`UPDATE email_agendados SET status = 'falhou', erro = $2, dados = dados - 'anexos' WHERE id = $1`, [r.id, msg]);
        avisarFalha(r, `${msg} Ele não foi enviado — escreva de novo pela aba E-mail.`);
      }
      logger.warn({ msg, id: r.id, tentativa: r.tentativas }, "[agendados] o envio falhou");
    }
  }
  return enviados;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarAgendados(): void {
  if (relogio) return;
  // EMAILS_AGENDADOS_MS: só os testes encurtam a volta.
  const volta = Number(process.env.EMAILS_AGENDADOS_MS) > 0 ? Number(process.env.EMAILS_AGENDADOS_MS) : 60_000;
  let rodando = false;
  const rodar = () => {
    if (rodando || !soNoDono("emails-agendados")) return;
    rodando = true;
    rodarAgendados(new Date())
      .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[agendados] a volta falhou — tento na próxima"))
      .finally(() => { rodando = false; });
  };
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}
