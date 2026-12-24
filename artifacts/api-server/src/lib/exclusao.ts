// ─────────────────────────────────────────────────────────────────────────────
// A exclusão de conta a pedido (o Google Play exige; a LGPD garante)
//
// A pessoa pede pelo app (Meu perfil › Excluir minha conta) ou pela página
// joeapp.com.br/excluir-conta — pela página, só vale depois de clicar no link
// que chega no e-mail da conta (senão qualquer um pediria a exclusão de
// qualquer um). O Master Admin aprova no Command Center:
//   - o único diretor da empresa (ou a única pessoa nela): sai a empresa
//     inteira, pelo mesmo "apagar empresa" da LGPD — antes, a assinatura
//     (site ou Google Play) é encerrada, para ninguém ser cobrado por uma conta
//     que não existe mais;
//   - os demais: sai só a conta da pessoa (o que ela registrou fica com a empresa).
// A pessoa recebe um e-mail quando o pedido é atendido (ou recusado, com o motivo).
// ─────────────────────────────────────────────────────────────────────────────
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  db, pedidosExclusaoTable, usersTable, companiesTable, sessionsTable, userPermissionsTable, assinaturasTable, pushAparelhosTable, type PedidoExclusao,
} from "@workspace/db";
import { logger } from "./logger";
import { enviarPelaPlataforma } from "./email-plataforma";
import { auditarPlataforma } from "./auditoria-plataforma";
import { apagarEmpresa } from "./apagar-empresa";
import { cancelar as cancelarNoAsaas } from "./cobranca-banco";
import { revogar } from "./loja-google";
import { appleAindaRenova } from "./loja-apple";
import { esquecerVinculo } from "./tenant";
import { esquecerPermissoes } from "./modulos";
import { esquecerDoisFatores } from "./dois-fatores-banco";
import { esquecerLicenca } from "./licenca";

export const VALIDADE_DO_LINK_HORAS = 48;
export const PRAZO_DIAS = 15;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export class ErroDaExclusao extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

type Pessoa = { id: number; name: string; email: string; role: string; companyId: number | null };

/** O que sai: a empresa inteira (único diretor, ou única pessoa) ou só a conta. */
async function alcanceDe(p: Pessoa): Promise<"empresa" | "pessoa"> {
  if (!p.companyId) return "pessoa";
  const outros = await db.select({ id: usersTable.id, role: usersTable.role }).from(usersTable)
    .where(and(eq(usersTable.companyId, p.companyId), ne(usersTable.id, p.id)));
  if (!outros.length) return "empresa";
  if (p.role === "diretor" && !outros.some((o) => o.role === "diretor")) return "empresa";
  return "pessoa";
}

async function avisar(email: string, assunto: string, paragrafos: string[]): Promise<boolean> {
  const html = `<div style="font:15px/1.6 -apple-system,Segoe UI,Arial,sans-serif;color:#0f172a;max-width:560px">${paragrafos.map((p) => `<p>${p}</p>`).join("")}<p style="color:#64748b;font-size:13px">JOE — joeapp.com.br</p></div>`;
  const text = paragrafos.map((p) => p.replace(/<[^>]+>/g, "")).join("\n\n");
  try { await enviarPelaPlataforma({ to: [email], subject: assunto, text, html }); return true; }
  catch (err) { logger.warn({ msg: (err as Error)?.message }, "[exclusão] o e-mail do pedido não saiu"); return false; }
}

const textoDoAlcance = (alcance: string, empresa: string | null) => alcance === "empresa"
  ? `a sua conta e todos os dados da empresa${empresa ? ` ${esc(empresa)}` : ""} no JOE (contatos, negócios, conversas, propostas e a equipe)`
  : "a sua conta (o login, o nome e o e-mail); o que você registrou no trabalho fica com a empresa";

export function pedidoJSON(p: PedidoExclusao | null) {
  if (!p) return null;
  return {
    id: p.id, status: p.status, alcance: p.alcance, origem: p.origem, motivo: p.motivo, email: p.email, nome: p.nome, papel: p.papel,
    empresa: p.empresaNome, empresa_id: p.empresaId, criado_em: p.criadoEm?.toISOString() ?? null,
    confirmado_em: p.confirmadoEm?.toISOString() ?? null, resolvido_em: p.resolvidoEm?.toISOString() ?? null, nota: p.nota,
    prazo_dias: PRAZO_DIAS,
  };
}

// ── Pelo app ────────────────────────────────────────────────────────────────
export async function pedidoEmAberto(userId: number): Promise<PedidoExclusao | null> {
  const [p] = await db.select().from(pedidosExclusaoTable)
    .where(and(eq(pedidosExclusaoTable.userId, userId), eq(pedidosExclusaoTable.status, "aberto")))
    .orderBy(desc(pedidosExclusaoTable.id)).limit(1);
  return p ?? null;
}

export async function pedirPeloApp(o: { userId: number; motivo: string }): Promise<PedidoExclusao> {
  const [u] = await db.select().from(usersTable).where(eq(usersTable.id, o.userId)).limit(1);
  if (!u) throw new ErroDaExclusao(404, "Conta não encontrada.");
  if (u.role === "admin") throw new ErroDaExclusao(400, "A conta do Master Admin é a dona da plataforma: ela não se exclui por aqui.");
  const ja = await pedidoEmAberto(u.id);
  if (ja) return ja;
  const [e] = u.companyId ? await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, u.companyId)).limit(1) : [];
  const alcance = await alcanceDe(u);
  const [p] = await db.insert(pedidosExclusaoTable).values({
    userId: u.id, empresaId: u.companyId, email: u.email, nome: u.name, papel: u.role, empresaNome: e?.nome ?? null,
    alcance, origem: "app", motivo: o.motivo.slice(0, 500) || null, status: "aberto", confirmadoEm: new Date(),
  }).returning();
  await auditarPlataforma({ evento: "EXCLUSAO_PEDIDA", operador: u.name, empresaId: u.companyId,
    detalhes: `${u.name} (${u.email}) pediu a exclusão da conta pelo app — ${alcance === "empresa" ? "a empresa inteira (é o único diretor)" : "só a conta da pessoa"}.` });
  await avisar(u.email, "Recebemos o seu pedido de exclusão de conta — JOE", [
    `Olá, ${esc(u.name)}.`,
    `Recebemos o seu pedido para excluir ${textoDoAlcance(alcance, e?.nome ?? null)}.`,
    `Ele é atendido em até ${PRAZO_DIAS} dias, e você recebe outro e-mail quando terminar. Mudou de ideia? Em Meu perfil, no JOE, dá para desistir do pedido enquanto ele não for atendido.`,
  ]);
  return p!;
}

export async function desistir(userId: number): Promise<boolean> {
  const r = await db.update(pedidosExclusaoTable).set({ status: "desistiu", resolvidoEm: new Date(), resolvidoPor: "a própria pessoa" })
    .where(and(eq(pedidosExclusaoTable.userId, userId), eq(pedidosExclusaoTable.status, "aberto"))).returning({ id: pedidosExclusaoTable.id });
  return r.length > 0;
}

// ── Pela página (sem login): vale depois do clique no e-mail ────────────────
/** Sempre a mesma resposta para quem pede (não diz se o e-mail tem conta). */
export async function pedirPelaWeb(o: { email: string; motivo: string; base: string; agora?: Date }): Promise<void> {
  const agora = o.agora ?? new Date();
  const [u] = await db.select().from(usersTable).where(sql`lower(${usersTable.email}) = ${o.email.toLowerCase()}`).limit(1);
  if (!u || u.role === "admin") return;
  if (await pedidoEmAberto(u.id)) {
    await avisar(u.email, "O seu pedido de exclusão já está com a gente — JOE", [`Olá, ${esc(u.name)}.`, `Já temos um pedido de exclusão da sua conta em andamento. Você recebe um e-mail quando ele for atendido.`]);
    return;
  }
  const token = randomBytes(24).toString("base64url");
  const [e] = u.companyId ? await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, u.companyId)).limit(1) : [];
  const alcance = await alcanceDe(u);
  // Um link por vez: o pedido antigo, ainda sem confirmar, sai.
  await db.delete(pedidosExclusaoTable).where(and(eq(pedidosExclusaoTable.userId, u.id), eq(pedidosExclusaoTable.status, "aguardando_confirmacao")));
  await db.insert(pedidosExclusaoTable).values({
    userId: u.id, empresaId: u.companyId, email: u.email, nome: u.name, papel: u.role, empresaNome: e?.nome ?? null,
    alcance, origem: "web", motivo: o.motivo.slice(0, 500) || null, status: "aguardando_confirmacao",
    tokenHash: hash(token), tokenExpiraEm: new Date(agora.getTime() + VALIDADE_DO_LINK_HORAS * 3_600_000),
  });
  const link = `${o.base}/excluir-conta.html?confirmar=${encodeURIComponent(token)}`;
  await avisar(u.email, "Confirme o pedido de exclusão da sua conta — JOE", [
    `Olá, ${esc(u.name)}.`,
    `Alguém (talvez você) pediu, na página do JOE, para excluir ${textoDoAlcance(alcance, e?.nome ?? null)}.`,
    `Para confirmar, abra este link em até ${VALIDADE_DO_LINK_HORAS} horas: <a href="${esc(link)}">${esc(link)}</a>`,
    `Não foi você? Ignore este e-mail: sem a confirmação, nada acontece.`,
  ]);
}

export async function confirmarPelaWeb(token: string, agora = new Date()): Promise<PedidoExclusao | null> {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
  const [p] = await db.select().from(pedidosExclusaoTable)
    .where(and(eq(pedidosExclusaoTable.tokenHash, hash(token)), eq(pedidosExclusaoTable.status, "aguardando_confirmacao"))).limit(1);
  if (!p || !p.tokenExpiraEm || p.tokenExpiraEm.getTime() < agora.getTime()) return null;
  const [feito] = await db.update(pedidosExclusaoTable).set({ status: "aberto", confirmadoEm: agora, tokenHash: null, tokenExpiraEm: null })
    .where(eq(pedidosExclusaoTable.id, p.id)).returning();
  await auditarPlataforma({ evento: "EXCLUSAO_PEDIDA", operador: p.nome ?? p.email, empresaId: p.empresaId,
    detalhes: `${p.nome ?? ""} (${p.email}) pediu a exclusão da conta pela página (confirmado pelo e-mail) — ${p.alcance === "empresa" ? "a empresa inteira (é o único diretor)" : "só a conta da pessoa"}.` });
  await avisar(p.email, "Recebemos o seu pedido de exclusão de conta — JOE", [
    `Pedido confirmado. Ele é atendido em até ${PRAZO_DIAS} dias, e você recebe outro e-mail quando terminar.`,
  ]);
  return feito ?? null;
}

// ── O Command Center ────────────────────────────────────────────────────────
export async function listarPedidos(): Promise<PedidoExclusao[]> {
  return db.select().from(pedidosExclusaoTable)
    .where(inArray(pedidosExclusaoTable.status, ["aberto", "concluido", "recusado"]))
    .orderBy(sql`case when ${pedidosExclusaoTable.status} = 'aberto' then 0 else 1 end`, desc(pedidosExclusaoTable.id)).limit(100);
}

/** A assinatura que ainda cobra: encerrada antes de apagar (Asaas: cancelar; Google Play: revogar com o que falta devolvido). */
async function encerrarAssinatura(empresaId: number, porQuem: string): Promise<void> {
  const [a] = await db.select().from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresaId)).limit(1);
  if (!a || !a.assinaturaGateway || !["pendente", "ativa", "atrasada"].includes(a.status)) return;
  if (a.gateway === "app_store") {
    // A Apple não deixa o JOE cancelar: com a renovação ligada, quem cancela é a pessoa, no iPhone.
    if (await appleAindaRenova(a.assinaturaGateway)) {
      throw new ErroDaExclusao(409, "A assinatura da empresa é da App Store e ainda vai renovar: a Apple não deixa o JOE cancelar. Peça à pessoa para cancelar nos Ajustes do iPhone › seu nome › Assinaturas e exclua de novo.");
    }
    await db.update(assinaturasTable).set({ status: "cancelada", planoAte: null, atualizadoEm: new Date() }).where(eq(assinaturasTable.id, a.id));
  } else if (a.gateway === "google_play") {
    await revogar(a.assinaturaGateway, "prorata");
    await db.update(assinaturasTable).set({ status: "cancelada", planoAte: null, atualizadoEm: new Date() }).where(eq(assinaturasTable.id, a.id));
  } else {
    await cancelarNoAsaas({ empresaId, operador: porQuem });
  }
}

async function apagarPessoa(userId: number, porQuem: string, empresaId: number | null): Promise<void> {
  await db.delete(usersTable).where(eq(usersTable.id, userId));
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, userId));
  await db.delete(pushAparelhosTable).where(eq(pushAparelhosTable.userId, userId));
  await db.delete(userPermissionsTable).where(eq(userPermissionsTable.userId, userId));
  esquecerPermissoes(userId);
  esquecerVinculo(userId);
  esquecerDoisFatores(userId);
  if (empresaId) esquecerLicenca(empresaId);
  void porQuem;
}

export async function concluir(o: { id: number; porQuem: string; matrizDoPedido: number; confirmacao?: unknown; confereNome: (digitado: unknown, nome: string) => boolean }): Promise<PedidoExclusao> {
  const [p] = await db.select().from(pedidosExclusaoTable).where(eq(pedidosExclusaoTable.id, o.id)).limit(1);
  if (!p) throw new ErroDaExclusao(404, "Pedido não encontrado.");
  if (p.status !== "aberto") throw new ErroDaExclusao(409, "Este pedido não está em aberto.");
  const [u] = p.userId ? await db.select().from(usersTable).where(eq(usersTable.id, p.userId)).limit(1) : [];
  // O alcance de agora (a equipe pode ter mudado desde o pedido).
  const alcance = u ? await alcanceDe(u) : (p.alcance === "empresa" ? "empresa" : "pessoa");
  if (alcance === "empresa" && p.empresaId) {
    const [e] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, p.empresaId)).limit(1);
    if (e) {
      if (!o.confereNome(o.confirmacao, e.nome)) throw new ErroDaExclusao(400, `Sai a empresa inteira. Para confirmar, digite o nome dela exatamente como aparece: ${e.nome}`);
      try { await encerrarAssinatura(p.empresaId, o.porQuem); }
      catch (err) { if (err instanceof ErroDaExclusao) throw err; throw new ErroDaExclusao(502, `Não consegui encerrar a assinatura da empresa agora (${(err as Error)?.message ?? "erro"}). Nada foi apagado; tente de novo.`); }
      const r = await apagarEmpresa({ empresaId: p.empresaId, matrizDoPedido: o.matrizDoPedido, motivo: `Pedido de exclusão de conta #${p.id} (${p.origem === "web" ? "pela página, confirmado por e-mail" : "pelo app"}) de ${p.email}.`, porQuem: o.porQuem });
      if (!r.ok) throw new ErroDaExclusao(r.status, r.erro);
    } else if (u) {
      await apagarPessoa(u.id, o.porQuem, p.empresaId);
    }
  } else if (u) {
    await apagarPessoa(u.id, o.porQuem, p.empresaId);
    await auditarPlataforma({ evento: "EXCLUSAO_ATENDIDA", operador: o.porQuem, empresaId: p.empresaId, detalhes: `Conta de ${p.nome ?? ""} (${p.email}) excluída a pedido (#${p.id}); os registros de trabalho ficaram com a empresa.` });
  }
  const [feito] = await db.update(pedidosExclusaoTable)
    .set({ status: "concluido", alcance, resolvidoEm: new Date(), resolvidoPor: o.porQuem.slice(0, 120), userId: null })
    .where(eq(pedidosExclusaoTable.id, p.id)).returning();
  await avisar(p.email, "A sua conta foi excluída — JOE", [
    `Olá${p.nome ? `, ${esc(p.nome)}` : ""}.`,
    `Atendemos o seu pedido: ${alcance === "empresa" ? "a sua conta e os dados da empresa foram excluídos do JOE" : "a sua conta foi excluída do JOE"}.`,
    `Guardamos só o que a lei obriga, pelo prazo dela: os registros de acesso por 6 meses (Marco Civil da Internet) e os de cobrança e notas fiscais pelo prazo fiscal.`,
  ]);
  return feito!;
}

export async function recusar(o: { id: number; porQuem: string; nota: string }): Promise<PedidoExclusao> {
  const [p] = await db.select().from(pedidosExclusaoTable).where(eq(pedidosExclusaoTable.id, o.id)).limit(1);
  if (!p) throw new ErroDaExclusao(404, "Pedido não encontrado.");
  if (p.status !== "aberto") throw new ErroDaExclusao(409, "Este pedido não está em aberto.");
  const [feito] = await db.update(pedidosExclusaoTable).set({ status: "recusado", nota: o.nota.slice(0, 500), resolvidoEm: new Date(), resolvidoPor: o.porQuem.slice(0, 120) })
    .where(eq(pedidosExclusaoTable.id, p.id)).returning();
  await auditarPlataforma({ evento: "EXCLUSAO_RECUSADA", operador: o.porQuem, empresaId: p.empresaId, detalhes: `Pedido de exclusão #${p.id} de ${p.email} não atendido: ${o.nota.slice(0, 300)}` });
  await avisar(p.email, "Sobre o seu pedido de exclusão de conta — JOE", [
    `Olá${p.nome ? `, ${esc(p.nome)}` : ""}.`,
    `Não pudemos atender o seu pedido de exclusão agora: ${esc(o.nota)}`,
    `Responda este e-mail se quiser falar com a gente.`,
  ]);
  return feito!;
}
