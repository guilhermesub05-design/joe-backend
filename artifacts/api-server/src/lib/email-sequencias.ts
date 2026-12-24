// A sequência de e-mails (melhorias-66): a cadência da equipe (os modelos da melhorias-62, no dia de cada passo) sai
// sozinha pela conta de e-mail da empresa, para o contato do negócio. Antes de cada passo depois do primeiro, o JOE
// confere na caixa se o cliente respondeu desde o início — respondeu, a sequência para e o vendedor é avisado. O negócio
// fechado também para a sequência. Cada envio fica no Histórico do negócio (como o e-mail escrito à mão); depois do
// último, o lembrete de resposta (melhorias-64) fica de olho por 3 dias. Um processo só cuida da fila (soNoDono) e cada
// passo é pego com FOR UPDATE SKIP LOCKED: nada sai duas vezes. Falhou: tenta de novo em 5 minutos, até 3 vezes.
import { and, desc, eq } from "drizzle-orm";
import { db, pool, leadsTable, contactsTable, proposalsTable, companiesTable, leadHistoryTable } from "@workspace/db";
import { logger } from "./logger";
import { soNoDono } from "./processos";
import { notificar } from "./push";
import { enviarDaCaixa, type EmailDaCaixa } from "./email";
import { guardarNaPasta, isInboxConfiguredForOwner, mensagensDoContato } from "./inbox";
import { anotarNoHistorico } from "./email-historico";
import { CAMPOS, depoisDaFalha, preencherModelo, valoresDosCampos, type Campo } from "./email-modelos-regras";
import { criarLembretes, resolverLembretes } from "./email-lembretes";
import { respondeu } from "./lembrete-regras";
import { assuntoDoPasso, horaDoPasso, type Passo } from "./sequencia-regras";

const EMAIL = /[^\s<>"',;]+@[^\s<>"',;]+\.[^\s<>"',;]+/;

/** O e-mail de quem recebe: o do negócio ou, sem ele, o do cliente vinculado em Contatos. */
export async function enderecoDoNegocio(oid: number, l: { email: string | null; contactId: number | null }): Promise<string | null> {
  const proprio = (EMAIL.exec(l.email ?? "")?.[0] ?? "").toLowerCase();
  if (proprio || !l.contactId) return proprio || null;
  const [c] = await db.select({ email: contactsTable.email }).from(contactsTable).where(and(eq(contactsTable.id, l.contactId), eq(contactsTable.ownerId, oid))).limit(1);
  return (EMAIL.exec(c?.email ?? "")?.[0] ?? "").toLowerCase() || null;
}

/** Os campos dos modelos para este negócio: o contato, a empresa, a última proposta, o valor, quem envia e a empresa. */
export async function valoresDoNegocio(oid: number, l: { id: number; nome: string; empresa: string; valor: unknown }, vendedor: string): Promise<Record<Campo, string>> {
  const [p] = await db.select({ titulo: proposalsTable.titulo }).from(proposalsTable)
    .where(and(eq(proposalsTable.ownerId, oid), eq(proposalsTable.leadId, l.id))).orderBy(desc(proposalsTable.createdAt)).limit(1);
  const [minha] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  return valoresDosCampos({ contato: l.nome, empresa: l.empresa, proposta: p?.titulo ?? null, valor: Number(l.valor) || null, vendedor, minhaEmpresa: minha?.nome ?? "" });
}

export type PassoPreenchido = Passo & { modelo: string | null; assunto: string; corpo: string; faltando: Campo[] };
/** Os modelos dos passos, preenchidos para o negócio (sem o modelo, `modelo` fica nulo). */
export async function passosPreenchidos(oid: number, passos: Passo[], valores: Record<Campo, string>): Promise<PassoPreenchido[]> {
  const ids = [...new Set(passos.map((p) => p.modelo_id))];
  const { rows } = await pool.query(`SELECT id, nome, assunto, corpo FROM email_modelos WHERE owner_id = $1 AND id = ANY($2::int[])`, [oid, ids]);
  const porId = new Map(rows.map((m) => [Number(m.id), m]));
  return passos.map((p) => {
    const m = porId.get(p.modelo_id);
    if (!m) return { ...p, modelo: null, assunto: "", corpo: "", faltando: [] };
    const a = preencherModelo(String(m.assunto ?? ""), valores), c = preencherModelo(String(m.corpo ?? ""), valores);
    const falta = new Set([...a.faltando, ...c.faltando]);
    return { ...p, modelo: String(m.nome), assunto: a.texto, corpo: c.texto, faltando: CAMPOS.filter((x) => falta.has(x)) };
  });
}

/** O que impede um passo de sair: o modelo apagado, ou um campo sem dado neste negócio. */
export function problemaDoPasso(p: PassoPreenchido, n: number): string | null {
  if (!p.modelo) return `O modelo do passo ${n} foi apagado: edite a sequência.`;
  if (p.faltando.length) return `O modelo "${p.modelo}" usa ${p.faltando.map((c) => `{${c}}`).join(", ")}, e este negócio ainda não tem esse dado.`;
  return null;
}

/** Começa a sequência no negócio (uma ativa por negócio: a anterior para). */
export async function comecarSequencia(o: {
  oid: number; sequenciaId: number; nome: string; passos: Passo[]; leadId: number; sellerId: number | null; userId: number | null; operador: string; para: string; agora?: Date;
}): Promise<number> {
  const agora = o.agora ?? new Date();
  await pool.query(`UPDATE email_sequencia_leads SET status = 'parada', motivo = 'Outra sequência começou neste negócio.', proximo_em = NULL
                     WHERE owner_id = $1 AND lead_id = $2 AND status IN ('ativa', 'enviando')`, [o.oid, o.leadId]);
  const { rows: [r] } = await pool.query(
    `INSERT INTO email_sequencia_leads (owner_id, sequencia_id, nome, passos, lead_id, user_id, seller_id, operador, para, passo, proximo_em, status, iniciado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, 'ativa', $11) RETURNING id`,
    [o.oid, o.sequenciaId, o.nome, JSON.stringify(o.passos), o.leadId, o.userId, o.sellerId, o.operador, o.para, horaDoPasso(agora, o.passos[0].dia, agora), agora]);
  return Number(r.id);
}

type Linha = {
  id: number; owner_id: number; nome: string; passos: Passo[]; lead_id: number; user_id: number | null; seller_id: number | null; operador: string; para: string;
  passo: number; tentativas: number; primeiro_assunto: string | null; ultimo_message_id: string | null; iniciado_em: string | Date;
};
const parar = (id: number, status: string, motivo: string | null) =>
  pool.query(`UPDATE email_sequencia_leads SET status = $2, motivo = $3, proximo_em = NULL WHERE id = $1 AND status = 'enviando'`, [id, status, motivo]);
function avisar(r: { owner_id: number; seller_id: number | null }, titulo: string, mensagem: string): void {
  void notificar({ empresaId: r.owner_id, sellerId: r.seller_id ?? null, paraDiretoria: !r.seller_id, tipo: "email_sequencia", titulo, mensagem: mensagem.slice(0, 480), dados: { aba: "kanban" } })
    .catch(() => undefined);
}

/** Um passo de um negócio. Devolve se o e-mail saiu. */
async function umPasso(r: Linha, agora: Date): Promise<boolean> {
  const oid = r.owner_id, passos = Array.isArray(r.passos) ? r.passos : [], i = Number(r.passo);
  const [l] = await db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, closedAt: leadsTable.closedAt })
    .from(leadsTable).where(and(eq(leadsTable.id, r.lead_id), eq(leadsTable.ownerId, oid))).limit(1);
  if (!l || l.closedAt) { await parar(r.id, "parada", "O negócio foi fechado."); return false; }
  if (i >= passos.length) { await parar(r.id, "concluida", null); return false; }
  if (i > 0) {
    let resposta: boolean;
    try { resposta = respondeu((await mensagensDoContato(oid, [r.para], 0)).messages, r.para, new Date(r.iniciado_em)); }
    catch (err) {   // a caixa não abriu agora: confere de novo em 1 hora
      await pool.query(`UPDATE email_sequencia_leads SET status = 'ativa', proximo_em = now() + interval '1 hour', tentativas = 0 WHERE id = $1 AND status = 'enviando'`, [r.id]);
      logger.warn({ msg: (err as Error)?.message, id: r.id }, "[sequencias] não consegui ler a caixa — confiro de novo em 1 hora");
      return false;
    }
    if (resposta) {
      await parar(r.id, "respondida", "O cliente respondeu.");
      await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: l.id, tipo: "email", titulo: `Sequência "${r.nome}" parou: o cliente respondeu`,
        descricao: `${i} de ${passos.length} e-mails da sequência enviados`, operador: "JOE" });
      avisar(r, `${l.nome || l.empresa} respondeu`, `A sequência "${r.nome}" parou: ${l.empresa} respondeu o e-mail.`);
      return false;
    }
  }
  const [p] = await passosPreenchidos(oid, [passos[i]], await valoresDoNegocio(oid, l, r.operador));
  const problema = problemaDoPasso(p, i + 1);
  if (problema) { await parar(r.id, "falhou", problema); avisar(r, "A sequência de e-mails parou", `"${r.nome}" em ${l.empresa}: ${problema}`); return false; }
  const { assunto, naConversa } = assuntoDoPasso(p.assunto, r.primeiro_assunto);
  const conversa = naConversa && r.ultimo_message_id ? r.ultimo_message_id : null;
  const email: EmailDaCaixa = { to: [r.para], cc: [], bcc: [], subject: assunto, text: p.corpo, attachments: [], inReplyTo: conversa, references: conversa ? [conversa] : [] };
  const enviado = await enviarDaCaixa(oid, email);
  // Saiu. O resto não segura o envio: a cópia em Enviados, o Histórico do negócio e os lembretes antigos.
  if (!enviado.servidorGuarda && (await isInboxConfiguredForOwner(oid).catch(() => false))) {
    await guardarNaPasta(oid, "sent", enviado.copia, ["\\Seen"]).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[sequencias] saiu, mas a cópia não entrou em Enviados"));
  }
  await anotarNoHistorico(oid, email, `${r.operador || "JOE"} · sequência ${r.nome}`, { tipo: "todos" })
    .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[sequencias] saiu, mas o registro no negócio falhou"));
  await resolverLembretes(oid, [l.id]).catch(() => undefined);
  const prox = i + 1, ultimo = prox >= passos.length;
  await pool.query(
    `UPDATE email_sequencia_leads SET status = $2, passo = $3, proximo_em = $4, tentativas = 0, motivo = NULL, ultimo_message_id = $5, ultimo_envio_em = now(),
            primeiro_assunto = coalesce(primeiro_assunto, $6) WHERE id = $1 AND status = 'enviando'`,
    [r.id, ultimo ? "concluida" : "ativa", prox, ultimo ? null : horaDoPasso(new Date(r.iniciado_em), passos[prox].dia, agora), enviado.messageId, assunto]);
  // Depois do último: o lembrete de resposta (melhorias-64) avisa o vendedor se o cliente não responder em 3 dias.
  if (ultimo) await criarLembretes({ oid, userId: r.user_id ?? null, pares: [{ leadId: l.id, endereco: r.para }], assunto, messageId: enviado.messageId, dias: 3 })
    .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[sequencias] o lembrete do último e-mail não foi criado"));
  return true;
}

/** Uma volta da fila: os passos cuja hora chegou saem agora. Devolve quantos e-mails saíram. */
export async function rodarSequencias(agora = new Date()): Promise<number> {
  // Preso em "enviando" há mais de 15 minutos (o processo caiu no meio): não reenvia, porque pode ter saído.
  const presos = await pool.query(
    `UPDATE email_sequencia_leads SET status = 'falhou', motivo = 'O envio foi interrompido no meio. Confira em Enviados se ele saiu.', proximo_em = NULL
      WHERE status = 'enviando' AND pego_em < now() - interval '15 minutes' RETURNING owner_id, seller_id, nome`);
  for (const p of presos.rows) avisar(p, "A sequência de e-mails parou", `"${p.nome}": o envio foi interrompido no meio.`);
  const { rows } = await pool.query(
    `UPDATE email_sequencia_leads SET status = 'enviando', tentativas = tentativas + 1, pego_em = now()
      WHERE id IN (SELECT id FROM email_sequencia_leads WHERE status = 'ativa' AND proximo_em <= $1 ORDER BY proximo_em LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING id, owner_id, nome, passos, lead_id, user_id, seller_id, operador, para, passo, tentativas, primeiro_assunto, ultimo_message_id, iniciado_em`, [agora]);
  let enviados = 0;
  for (const r of rows as Linha[]) {
    try {
      if (await umPasso(r, agora)) enviados++;
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      const d = depoisDaFalha(Number(r.tentativas));
      if (d.status === "agendado") {
        await pool.query(`UPDATE email_sequencia_leads SET status = 'ativa', proximo_em = $2, motivo = $3 WHERE id = $1 AND status = 'enviando'`, [r.id, d.enviarEm, msg]);
      } else {
        await parar(r.id, "falhou", msg);
        avisar(r, "A sequência de e-mails parou", `"${r.nome}": ${msg}`);
      }
      logger.warn({ msg, id: r.id, tentativa: r.tentativas }, "[sequencias] o passo falhou");
    }
  }
  return enviados;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarSequencias(): void {
  if (relogio) return;
  // EMAIL_SEQUENCIAS_MS: só os testes encurtam a volta.
  const volta = Number(process.env.EMAIL_SEQUENCIAS_MS) > 0 ? Number(process.env.EMAIL_SEQUENCIAS_MS) : 60_000;
  let rodando = false;
  const rodar = () => {
    if (rodando || !soNoDono("email-sequencias")) return;
    rodando = true;
    rodarSequencias(new Date())
      .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[sequencias] a volta falhou — tento na próxima"))
      .finally(() => { rodando = false; });
  };
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}
