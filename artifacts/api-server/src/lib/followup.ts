// ─────────────────────────────────────────────────────────────────────────────
// O follow-up automático de propostas (melhorias-34)
//
// De 10 em 10 minutos, no processo dono, de segunda a sexta das 8h às 18h: a
// proposta que o cliente abriu e não aceitou na cadência da empresa (dias 2 e 5,
// por padrão) ganha uma mensagem redigida pelo JOE — WhatsApp, se está conectado
// e o negócio tem telefone; senão, e-mail — e o vendedor é avisado. Nada sai sem
// alguém aprovar na aba Propostas. Aceita, recusada ou fora de "enviada": a
// espera é cancelada sozinha.
// ─────────────────────────────────────────────────────────────────────────────
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { soNoDono } from "./processos";
import { notificar } from "./push";
import { sendWppText as sendWppTextBruto, wppTextoLivre } from "./whatsapp";
import { comTipoDeEnvio } from "./whatsapp-canal";
import { isEmailConfiguredForOwner, sendEmailForOwner } from "./email";
import { generateTextFromParts } from "./gemini";
import { comEmpresa } from "./ia-carteira";
import { demonstracaoDaEmpresa } from "./demonstracao-marca";
import { vendedorDaProposta } from "../routes/proposals";
import {
  cadenciaDoTexto, situacaoDoFollowup, canalDoFollowup, mensagemPadrao, textoFinal, horarioComercial,
  type Canal,
} from "./followup-regras";

// Issue #6: todo envio deste arquivo é do tipo "lembrete" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("lembrete", () => sendWppTextBruto(...a));

const DIA = 86_400_000;
const site = () => (process.env.APP_URL || "https://joeapp.com.br").replace(/\/+$/, "");
const reais = (v: string | number | null) => Number(v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type Linha = {
  id: number; owner_id: number; lead_id: number | null; titulo: string; empresa: string; contato: string | null;
  status: string; valor: string | null; validade: string | null; aberta_em: Date; aberturas: number;
  link_token: string; operador: string; tipo: string; dias: string; canal: string;
};

// ── A redação: a IA do JOE, com a mensagem de reserva se ela não responder ──
const SISTEMA = `Você escreve FOLLOW-UP DE PROPOSTA em nome de um vendedor brasileiro, para o cliente.
Escreva uma mensagem curta e humana (de 2 a 4 frases), em português do Brasil, adequada ao canal.
Use só os fatos dados: não invente desconto, prazo, condição, número nem dado nenhum.
Inclua o link exatamente como veio. Etapa 1: lembrete leve e oferta de ajuda. Etapa do meio: retome
com senso de oportunidade, sem pressão. Última etapa: avise que é a última mensagem e deixe a porta
aberta. No máximo um emoji. Termine com o primeiro nome do vendedor. Responda só com o texto da mensagem.`;

type Fatos = {
  etapa: number; total: number; canal: Canal; contato: string | null; cliente: string; titulo: string; valor: string | null;
  validade: string | null; link: string; vendedor: string | null; empresa: string | null; diasAberta: number; aberturas: number;
};
async function redigir(f: Fatos): Promise<{ assunto: string | null; texto: string }> {
  const reserva = mensagemPadrao({ etapa: f.etapa, total: f.total, canal: f.canal, contato: f.contato, titulo: f.titulo, link: f.link, vendedor: f.vendedor, validade: f.validade });
  if (process.env.FOLLOWUP_SEM_IA === "1") return reserva;
  const fatos = [
    `CANAL: ${f.canal === "whatsapp" ? "WhatsApp" : "e-mail"}`, `ETAPA: ${f.etapa} de ${f.total}`,
    `CLIENTE: ${f.contato ?? "(sem nome)"} — ${f.cliente}`, `PROPOSTA: ${f.titulo}`, `VALOR: ${reais(f.valor)}`,
    `ABERTA PELO CLIENTE: há ${f.diasAberta} dia(s), ${f.aberturas} vez(es)`, f.validade ? `VÁLIDA ATÉ: ${f.validade}` : "",
    `VENDEDOR: ${f.vendedor ?? "(a equipe)"}${f.empresa ? ` — ${f.empresa}` : ""}`, `LINK: ${f.link}`,
  ].filter(Boolean).join("\n");
  try {
    const t = await Promise.race([
      generateTextFromParts([{ text: fatos }], SISTEMA, { temperature: 0.4, maxOutputTokens: 600 }),
      new Promise<string>((_, nao) => setTimeout(() => nao(new Error("a IA demorou")), 20_000)),
    ]);
    return { assunto: reserva.assunto, texto: textoFinal(t, f.link, reserva.texto) };
  } catch {
    return reserva;
  }
}

// ── A rodada ──
export async function rodarFollowups(agora = new Date()): Promise<number> {
  if (process.env.FOLLOWUP_QUALQUER_HORA !== "1" && !horarioComercial(agora)) return 0;
  // As esperas que deixaram de valer: a proposta foi aceita ou saiu de "enviada".
  await pool.query(
    `UPDATE proposta_followups f SET status = 'cancelado', decidido_em = now(),
            motivo = CASE WHEN p.status = 'aprovado' OR EXISTS (SELECT 1 FROM proposta_aceites a WHERE a.proposal_id = p.id)
                          THEN 'A proposta foi aceita.' ELSE 'A proposta não está mais como enviada.' END
       FROM proposals p
      WHERE f.proposal_id = p.id AND f.status = 'aguardando'
        AND (p.status <> 'enviado' OR EXISTS (SELECT 1 FROM proposta_aceites a WHERE a.proposal_id = p.id))`);
  const { rows } = await pool.query<Linha>(
    `SELECT p.id, p.owner_id, p.lead_id, p.titulo, p.empresa, p.contato, p.status, p.valor, p.validade, p.aberta_em,
            p.aberturas, p.link_token, p.operador, p.tipo, COALESCE(c.dias, '2,5') AS dias, COALESCE(c.canal, 'auto') AS canal
       FROM proposals p LEFT JOIN followup_config c ON c.owner_id = p.owner_id
      WHERE p.status = 'enviado' AND p.aberta_em IS NOT NULL AND p.link_token IS NOT NULL AND p.owner_id IS NOT NULL
        AND p.lead_id IS NOT NULL AND COALESCE(c.ativo, true)
        AND NOT EXISTS (SELECT 1 FROM proposta_aceites a WHERE a.proposal_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM proposta_followups f WHERE f.proposal_id = p.id AND f.status = 'aguardando')
      ORDER BY p.aberta_em ASC LIMIT 200`);
  let criados = 0;
  const demo = new Map<number, boolean>();
  for (const p of rows) {
    try {
      if (!demo.has(p.owner_id)) demo.set(p.owner_id, !!(await demonstracaoDaEmpresa(p.owner_id)));
      if (demo.get(p.owner_id)) continue; // a demonstração sem cadastro não manda nada a ninguém
      // A redação pela IA desconta dos créditos da empresa; sem créditos, sai a mensagem padrão (melhorias-50).
      if (await comEmpresa(p.owner_id, () => prepararSeVenceu(p, agora))) criados++;
    } catch (err) {
      logger.warn({ msg: (err as Error)?.message, proposta: p.id }, "[follow-up] não preparei esta proposta agora");
    }
  }
  return criados;
}

async function prepararSeVenceu(p: Linha, agora: Date): Promise<boolean> {
  const dias = cadenciaDoTexto(p.dias);
  const { rows: feitos } = await pool.query(`SELECT etapa, status, decidido_em, criado_em FROM proposta_followups WHERE proposal_id = $1`, [p.id]);
  const s = situacaoDoFollowup(
    { status: p.status, abertaEm: new Date(p.aberta_em), validade: p.validade }, false,
    feitos.map((f) => ({ etapa: f.etapa, status: f.status, decididoEm: f.decidido_em ? new Date(f.decidido_em) : null, criadoEm: new Date(f.criado_em) })),
    dias, agora);
  if (s.tipo !== "preparar") return false;
  const lead = (await pool.query(`SELECT nome, telefone, email FROM leads WHERE id = $1 AND owner_id = $2`, [p.lead_id, p.owner_id])).rows[0];
  if (!lead) return false;
  const destino = canalDoFollowup(p.canal, {
    telefone: lead.telefone, email: lead.email, emailConfigurado: await isEmailConfiguredForOwner(p.owner_id),
  });
  if (!destino) return false; // sem como falar com o cliente: tenta de novo na próxima rodada
  const sellerId = await vendedorDaProposta({ leadId: p.lead_id, ownerId: p.owner_id, operador: p.operador } as never);
  const vendedor = sellerId
    ? ((await pool.query(`SELECT name FROM sellers WHERE id = $1`, [sellerId])).rows[0]?.name ?? null)
    : (p.operador && p.operador !== "Admin" ? p.operador : null);
  const empresa = (await pool.query(`SELECT nome FROM companies WHERE id = $1`, [p.owner_id])).rows[0]?.nome ?? null;
  const diasAberta = Math.max(0, Math.floor((agora.getTime() - new Date(p.aberta_em).getTime()) / DIA));
  const link = `${site()}/proposta/${p.link_token}`;
  const { assunto, texto } = await redigir({
    etapa: s.etapa, total: dias.length, canal: destino.canal, contato: lead.nome || p.contato, cliente: p.empresa, titulo: p.titulo,
    valor: p.valor, validade: p.validade, link, vendedor, empresa, diasAberta, aberturas: p.aberturas,
  });
  const ins = await pool.query(
    `INSERT INTO proposta_followups (owner_id, proposal_id, etapa, canal, para, assunto, mensagem)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (proposal_id, etapa) DO NOTHING RETURNING id`,
    [p.owner_id, p.id, s.etapa, destino.canal, destino.para, assunto, texto]);
  if (!ins.rows.length) return false;
  void notificar({
    empresaId: p.owner_id, sellerId, tipo: "proposta_followup",
    titulo: `Follow-up pronto: ${p.empresa}`,
    mensagem: `"${p.titulo}" foi aberta há ${diasAberta} dia${diasAberta === 1 ? "" : "s"} e ainda não foi aceita. O JOE preparou a mensagem — revise e envie.`,
    dados: { aba: p.tipo === "contrato" ? "contratos" : "propostas", proposta: p.id },
  }).catch(() => undefined);
  return true;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarFollowups(): void {
  if (relogio) return;
  // FOLLOWUP_FILA_MS: só os testes encurtam a volta.
  const volta = Number(process.env.FOLLOWUP_FILA_MS) > 0 ? Number(process.env.FOLLOWUP_FILA_MS) : 10 * 60_000;
  let rodando = false;
  const rodar = () => {
    if (rodando || !soNoDono("followups")) return;
    rodando = true;
    rodarFollowups(new Date())
      .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[follow-up] a rodada falhou — tento na próxima"))
      .finally(() => { rodando = false; });
  };
  setTimeout(rodar, Math.min(60_000, volta)).unref?.();
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}

// ── O que a tela usa ──
/** Quem vê: a gestão vê todos; o vendedor, os das propostas dele (o mesmo recorte da lista). */
export type Recorte = { todos: true } | { todos: false; sellerId: number; nome: string } | null;
function filtro(r: Recorte, inicio: number): { sql: string; params: unknown[] } {
  if (!r) return { sql: "AND false", params: [] };
  if (r.todos) return { sql: "", params: [] };
  return {
    sql: `AND (p.lead_id IN (SELECT id FROM leads WHERE owner_id = p.owner_id AND seller_id = $${inicio}) OR p.operador = $${inicio + 1})`,
    params: [r.sellerId, r.nome],
  };
}

export async function followupsAguardando(oid: number, r: Recorte) {
  const f = filtro(r, 2);
  const { rows } = await pool.query(
    `SELECT f.id, f.etapa, f.canal, f.para, f.assunto, f.mensagem, f.criado_em, f.motivo,
            p.id AS proposta_id, p.titulo, p.empresa, p.contato, p.tipo, p.aberta_em, p.aberturas,
            COALESCE(c.dias, '2,5') AS dias
       FROM proposta_followups f JOIN proposals p ON p.id = f.proposal_id
       LEFT JOIN followup_config c ON c.owner_id = f.owner_id
      WHERE f.owner_id = $1 AND f.status = 'aguardando' AND p.status = 'enviado'
        AND NOT EXISTS (SELECT 1 FROM proposta_aceites a WHERE a.proposal_id = p.id) ${f.sql}
      ORDER BY f.criado_em ASC`, [oid, ...f.params]);
  // WhatsApp: o JOE envia sozinho ou a mensagem abre no WhatsApp de quem aprova (com o motivo).
  const zap = new Map<string, Awaited<ReturnType<typeof wppTextoLivre>>>();
  for (const x of rows) if (x.canal === "whatsapp" && !zap.has(x.para)) zap.set(x.para, await wppTextoLivre(oid, x.para));
  return rows.map((x) => ({
    id: x.id, etapa: x.etapa,
    zap_auto: x.canal === "whatsapp" ? zap.get(x.para)!.ok : false,
    zap_aviso: x.canal === "whatsapp" ? ((z) => (z.ok ? null : z.motivo))(zap.get(x.para)!) : null,
    etapas: cadenciaDoTexto(x.dias).length, canal: x.canal, para: x.para, assunto: x.assunto, mensagem: x.mensagem,
    criado_em: x.criado_em, aviso: x.motivo, proposta: { id: x.proposta_id, titulo: x.titulo, empresa: x.empresa, contato: x.contato, tipo: x.tipo, aberta_em: x.aberta_em, aberturas: x.aberturas },
  }));
}

async function doRecorte(oid: number, id: number, r: Recorte) {
  const f = filtro(r, 3);
  const { rows } = await pool.query(
    `SELECT f.*, p.status AS proposta_status, p.lead_id, p.titulo,
            EXISTS (SELECT 1 FROM proposta_aceites a WHERE a.proposal_id = p.id) AS aceita
       FROM proposta_followups f JOIN proposals p ON p.id = f.proposal_id
      WHERE f.owner_id = $1 AND f.id = $2 ${f.sql}`, [oid, id, ...f.params]);
  return rows[0] ?? null;
}

export async function descartarFollowup(oid: number, id: number, r: Recorte, quem: string): Promise<boolean> {
  const f = await doRecorte(oid, id, r);
  if (!f || f.status !== "aguardando") return false;
  await pool.query(`UPDATE proposta_followups SET status = 'descartado', decidido_em = now(), decidido_por = $2 WHERE id = $1 AND status = 'aguardando'`, [id, quem]);
  return true;
}

export async function enviarFollowup(
  oid: number, id: number, r: Recorte, quem: string, edicao: { mensagem?: unknown; assunto?: unknown },
): Promise<{ ok: true } | { status: number; erro: string; manual?: boolean }> {
  const f = await doRecorte(oid, id, r);
  if (!f || f.status !== "aguardando") return { status: 404, erro: "Este follow-up não está mais esperando aprovação." };
  if (f.aceita || f.proposta_status !== "enviado") {
    await pool.query(`UPDATE proposta_followups SET status = 'cancelado', decidido_em = now(), motivo = $2 WHERE id = $1`,
      [id, f.aceita || f.proposta_status === "aprovado" ? "A proposta foi aceita." : "A proposta não está mais como enviada."]);
    return { status: 409, erro: "A proposta já foi aceita ou saiu de enviada — o follow-up foi cancelado." };
  }
  const texto = String(edicao.mensagem ?? f.mensagem).replace(/\r/g, "").trim().slice(0, 3000);
  if (texto.length < 2) return { status: 400, erro: "A mensagem não pode ficar vazia." };
  const assunto = String(edicao.assunto ?? f.assunto ?? `Sobre a proposta: ${f.titulo}`).trim().slice(0, 200) || `Sobre a proposta: ${f.titulo}`;
  try {
    if (f.canal === "whatsapp") {
      const z = await wppTextoLivre(oid, f.para);
      if (!z.ok) return { status: 409, erro: z.motivo, manual: true };
      await sendWppText(oid, f.para, texto);
    } else {
      if (!(await isEmailConfiguredForOwner(oid))) return { status: 409, erro: "O e-mail não está configurado. Conecte uma conta em Configurações › E-mail." };
      await sendEmailForOwner(oid, { to: [f.para], subject: assunto, text: texto });
    }
  } catch (err) {
    const motivo = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await pool.query(`UPDATE proposta_followups SET motivo = $2 WHERE id = $1`, [id, motivo]);
    return { status: 502, erro: `Não consegui enviar agora: ${motivo}` };
  }
  await pool.query(
    `UPDATE proposta_followups SET status = 'enviado', mensagem = $2, assunto = $3, decidido_em = now(), enviado_em = now(), decidido_por = $4, motivo = NULL WHERE id = $1`,
    [id, texto, f.canal === "email" ? assunto : null, quem]);
  if (f.lead_id) {
    await pool.query(
      `INSERT INTO lead_history (owner_id, lead_id, tipo, titulo, descricao, operador) VALUES ($1, $2, $3, $4, $5, $6)`,
      [oid, f.lead_id, f.canal === "whatsapp" ? "whatsapp" : "email",
        `Follow-up da proposta enviado (${f.canal === "whatsapp" ? "WhatsApp" : "e-mail"})`, texto, quem]);
  }
  return { ok: true };
}

/**
 * WhatsApp enviado pelo celular de quem aprovou (o do JOE estava desconectado):
 * a pessoa abriu a conversa com o texto pronto, mandou e confirma aqui. Fica
 * registrado como enviado e vai para a timeline do negócio.
 */
export async function marcarEnviadoNoCelular(
  oid: number, id: number, r: Recorte, quem: string, edicao: { mensagem?: unknown },
): Promise<{ ok: true } | { status: number; erro: string }> {
  const f = await doRecorte(oid, id, r);
  if (!f || f.status !== "aguardando") return { status: 404, erro: "Este follow-up não está mais esperando aprovação." };
  if (f.canal !== "whatsapp") return { status: 400, erro: "Só o follow-up por WhatsApp pode ser enviado pelo celular." };
  if (f.aceita || f.proposta_status !== "enviado") {
    await pool.query(`UPDATE proposta_followups SET status = 'cancelado', decidido_em = now(), motivo = $2 WHERE id = $1`,
      [id, f.aceita || f.proposta_status === "aprovado" ? "A proposta foi aceita." : "A proposta não está mais como enviada."]);
    return { status: 409, erro: "A proposta já foi aceita ou saiu de enviada — o follow-up foi cancelado." };
  }
  const texto = String(edicao.mensagem ?? f.mensagem).replace(/\r/g, "").trim().slice(0, 3000) || f.mensagem;
  await pool.query(
    `UPDATE proposta_followups SET status = 'enviado', mensagem = $2, decidido_em = now(), enviado_em = now(), decidido_por = $3, motivo = 'Enviado pelo WhatsApp do celular.' WHERE id = $1`,
    [id, texto, quem]);
  if (f.lead_id) {
    await pool.query(
      `INSERT INTO lead_history (owner_id, lead_id, tipo, titulo, descricao, operador) VALUES ($1, $2, 'whatsapp', $3, $4, $5)`,
      [oid, f.lead_id, "Follow-up da proposta enviado (WhatsApp do celular)", texto, quem]);
  }
  return { ok: true };
}

export async function configDoFollowup(oid: number): Promise<{ ativo: boolean; dias: string; canal: string }> {
  const { rows } = await pool.query(`SELECT ativo, dias, canal FROM followup_config WHERE owner_id = $1`, [oid]);
  const c = rows[0];
  return { ativo: c ? !!c.ativo : true, dias: cadenciaDoTexto(c?.dias ?? "2,5").join(", "), canal: c?.canal ?? "auto" };
}

export async function salvarConfigDoFollowup(oid: number, pedido: { ativo?: unknown; dias?: unknown; canal?: unknown }) {
  const atual = await configDoFollowup(oid);
  const ativo = typeof pedido.ativo === "boolean" ? pedido.ativo : atual.ativo;
  const dias = pedido.dias === undefined ? atual.dias : cadenciaDoTexto(pedido.dias).join(",");
  const canal = ["auto", "whatsapp", "email"].includes(String(pedido.canal)) ? String(pedido.canal) : atual.canal;
  await pool.query(
    `INSERT INTO followup_config (owner_id, ativo, dias, canal, atualizado_em) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (owner_id) DO UPDATE SET ativo = EXCLUDED.ativo, dias = EXCLUDED.dias, canal = EXCLUDED.canal, atualizado_em = now()`,
    [oid, ativo, String(dias).replace(/\s+/g, ""), canal]);
  return configDoFollowup(oid);
}
