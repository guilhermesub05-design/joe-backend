// ─────────────────────────────────────────────────────────────────────────────
// A cobrança da proposta aceita pelo Asaas DA EMPRESA
//
// Cada empresa conecta a própria conta do Asaas (a chave da API, colada em
// Integrações). Quando o cliente aceita a proposta pelo link, o JOE gera a
// cobrança nessa conta — Pix, boleto ou cartão, à escolha de quem paga —, mostra
// "Pagar agora" na página do aceite, manda o link no WhatsApp e, quando o
// pagamento cai, dá baixa sozinho no Financeiro (a receita e a taxa do Asaas),
// com a linha na trilha de auditoria, na timeline do negócio e o aviso no sino.
//
// O aviso do pagamento vem pelo webhook que o JOE cria na conta da empresa
// (com um token só dela); o JOE não acredita no corpo do aviso: confere o
// pagamento no próprio Asaas, com a chave da empresa. E a cada 30 minutos uma
// varredura confere o que está em aberto (se um aviso se perder, nada fica sem
// baixa).
//
// A chave da empresa nunca volta para o navegador nem vai para o log.
// (A assinatura do próprio JOE é outra coisa: lib/asaas.ts.)
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db, pool, asaasContasTable, propostaCobrancasTable, asaasPagamentosTable, finLancamentosTable, auditLogsTable, leadHistoryTable,
  type AsaasConta, type PropostaCobranca, type Proposal,
} from "@workspace/db";
import { logger } from "./logger";
import { notificar } from "./push";
import { soNoDono } from "./processos";
import { registrarNaTrilha, type Transacao } from "./trilha";
import { sendWppText as sendWppTextBruto, wppTextoLivre } from "./whatsapp";
import { comTipoDeEnvio } from "./whatsapp-canal";
// Issue #6: a cobrança pelo WhatsApp é lembrete (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("lembrete", () => sendWppTextBruto(...a));
import { isEmailConfiguredForOwner, sendEmailForOwner } from "./email";
import { hojeEmSaoPaulo } from "./aceite-regras";
import { empresaTemRecurso } from "./plano";
import {
  limparChave, ambientesDaChave, documentoDoPagador, celularDoPagador, somarDias, vencimentoValido, pagamentoDoAsaas, situacaoDoPagamento,
  taxaEmCentavos, resumoDaCobranca, referenciaDaProposta, propostaDaReferencia, mensagemDoLink, descricaoDaCobranca, nomeDaForma, dataBr,
  type Ciclo, type PagamentoDoAsaas, type Situacao,
} from "./asaas-empresa-regras";

const PRAZO_MS = 15_000;
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const centavos = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);

export class ErroDoAsaas extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

// ── A API do Asaas, com a chave da empresa ──────────────────────────────────
type Acesso = { apiKey: string; ambiente: string };
/** ASAAS_EMPRESAS_URL só para os testes (a Hostinger não tem essa variável). */
function baseDoAsaas(ambiente: string): string {
  const t = process.env.ASAAS_EMPRESAS_URL?.trim();
  if (t) return t.replace(/\/+$/, "");
  return ambiente === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
}
function mensagemDoErro(status: number, corpo: unknown): string {
  const erros = (corpo as { errors?: { description?: string }[] } | null)?.errors;
  const d = Array.isArray(erros) ? erros.map((e) => e?.description).filter(Boolean).join(" ") : "";
  if (d) return `O Asaas recusou: ${d}`.slice(0, 300);
  if (status === 401) return "O Asaas recusou a chave da API. Confira se a chave está ativa (Integrações › Chaves de API, no Asaas) e conecte de novo.";
  if (status === 403) return "A chave do Asaas não tem permissão para isso. Confira as permissões da chave no Asaas.";
  return `O Asaas não respondeu como esperado (HTTP ${status}). Tente de novo em instantes.`;
}
async function chamar<T>(a: Acesso, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, corpo?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${baseDoAsaas(a.ambiente)}${caminho}`, {
      method: metodo,
      headers: { "Content-Type": "application/json", Accept: "application/json", access_token: a.apiKey, "User-Agent": "JOE-CRM" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch {
    throw new ErroDoAsaas(502, "Não consegui falar com o Asaas agora. Tente de novo em instantes.");
  }
  let j: unknown = null;
  try { j = await r.json(); } catch { /* corpo vazio */ }
  if (!r.ok) throw new ErroDoAsaas(r.status, mensagemDoErro(r.status, j));
  return j as T;
}
const acessoDa = (c: AsaasConta): Acesso => ({ apiKey: c.apiKey ?? "", ambiente: c.ambiente });
/** melhorias-102: a conta do Asaas da empresa, para o Pix da comanda da barbearia (lib/barbearia-caixa.ts). */
export const chamarAsaasDaEmpresa = <T>(c: AsaasConta, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, corpo?: unknown): Promise<T> =>
  chamar<T>(acessoDa(c), metodo, caminho, corpo);
type GanchoDoPix = (conta: AsaasConta, pagamento: unknown) => Promise<boolean>;
let ganchoDoPix: GanchoDoPix | null = null;
/** O aviso de um pagamento que é de comanda (o QR Code do Pix), e não de proposta: quem trata é a barbearia. */
export function ligarGanchoDoPix(fn: GanchoDoPix): void { ganchoDoPix = fn; }

// ── A conta da empresa ──────────────────────────────────────────────────────
const EVENTOS = ["PAYMENT_CREATED", "PAYMENT_UPDATED", "PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_OVERDUE", "PAYMENT_DELETED", "PAYMENT_RESTORED", "PAYMENT_REFUNDED"];

async function garantirLinha(empresa: number): Promise<AsaasConta> {
  const [l] = await db.select().from(asaasContasTable).where(eq(asaasContasTable.ownerId, empresa)).limit(1);
  if (l) return l;
  await db.insert(asaasContasTable).values({
    ownerId: empresa, chave: randomBytes(18).toString("base64url"), webhookToken: randomBytes(32).toString("base64url"),
  }).onConflictDoNothing();
  const [n] = await db.select().from(asaasContasTable).where(eq(asaasContasTable.ownerId, empresa)).limit(1);
  return n!;
}
export async function contaAtiva(empresa: number): Promise<AsaasConta | null> {
  const [l] = await db.select().from(asaasContasTable).where(and(eq(asaasContasTable.ownerId, empresa), eq(asaasContasTable.ativo, true))).limit(1);
  return l && l.apiKey ? l : null;
}

export type StatusAsaas = {
  conectado: boolean; ambiente: string | null; conta: string | null; conectado_em: Date | null; conectado_por: string | null;
  aviso: { ligado: boolean; erro: string | null; ultimo_em: Date | null };
  ajustes: { auto: boolean; vencimento_dias: number; enviar_whatsapp: boolean };
};
function statusDe(l: AsaasConta | null): StatusAsaas {
  const ligado = !!(l?.ativo && l.apiKey);
  return {
    conectado: ligado, ambiente: ligado ? l!.ambiente : null, conta: ligado ? l!.contaNome : null,
    conectado_em: ligado ? l!.conectadoEm : null, conectado_por: ligado ? l!.conectadoPor : null,
    aviso: { ligado: ligado && !!l!.webhookId, erro: ligado ? l!.webhookErro : null, ultimo_em: ligado ? l!.ultimoAvisoEm : null },
    ajustes: { auto: l?.auto ?? true, vencimento_dias: l?.vencimentoDias ?? 3, enviar_whatsapp: l?.enviarWhatsapp ?? true },
  };
}
export async function statusDaEmpresa(empresa: number): Promise<StatusAsaas> {
  const [l] = await db.select().from(asaasContasTable).where(eq(asaasContasTable.ownerId, empresa)).limit(1);
  return statusDe(l ?? null);
}

/** O aviso (webhook) na conta do Asaas: tira o antigo do JOE (se houver) e cria o novo. */
async function ligarAviso(a: Acesso, l: AsaasConta, base: string, email: string | null): Promise<{ id: string | null; erro: string | null }> {
  const url = `${base.replace(/\/+$/, "")}/api/webhooks/asaas/empresa/${l.chave}`;
  try {
    const lista = await chamar<{ data?: { id?: string; url?: string }[] }>(a, "GET", "/webhooks?limit=100").catch(() => ({ data: [] }));
    const velhos = new Set([l.webhookId, ...(lista.data ?? []).filter((w) => w?.url === url).map((w) => w.id)].filter(Boolean) as string[]);
    for (const id of velhos) await chamar(a, "DELETE", `/webhooks/${encodeURIComponent(id)}`).catch(() => undefined);
    const w = await chamar<{ id?: string }>(a, "POST", "/webhooks", {
      name: "JOE — pagamentos das propostas", url, email: email ?? undefined, enabled: true, interrupted: false, apiVersion: 3,
      authToken: l.webhookToken, sendType: "SEQUENTIALLY", events: EVENTOS,
    });
    return { id: w?.id ?? null, erro: w?.id ? null : "O Asaas não devolveu o aviso criado." };
  } catch (err) {
    return { id: null, erro: err instanceof ErroDoAsaas ? err.message : "Não consegui criar o aviso de pagamento no Asaas." };
  }
}

export async function conectar(o: { empresa: number; operador: string; email: string | null; chave: unknown; base: string }): Promise<StatusAsaas> {
  const k = limparChave(o.chave);
  if (!k) throw new ErroDoAsaas(400, "Isso não parece a chave da API do Asaas (ela começa com $aact_). No Asaas: Integrações › Chaves de API › Gerar chave.");
  let acesso: Acesso | null = null;
  for (const ambiente of ambientesDaChave(k)) {
    try { await chamar({ apiKey: k, ambiente }, "GET", "/customers?limit=1"); acesso = { apiKey: k, ambiente }; break; }
    catch (err) { if (!(err instanceof ErroDoAsaas) || err.status !== 401) throw err; }
  }
  if (!acesso) throw new ErroDoAsaas(400, "O Asaas recusou essa chave. Confira se copiou a chave inteira e se ela está ativa.");
  const info = await chamar<{ companyName?: string; name?: string; tradingName?: string }>(acesso, "GET", "/myAccount/commercialInfo").catch(() => null);
  const contaNome = String(info?.companyName || info?.tradingName || info?.name || "").trim().slice(0, 160) || null;
  const linha = await garantirLinha(o.empresa);
  const aviso = await ligarAviso(acesso, linha, o.base, o.email);
  const [nova] = await db.update(asaasContasTable).set({
    apiKey: k, ambiente: acesso.ambiente, contaNome, webhookId: aviso.id, webhookErro: aviso.erro, ativo: true,
    conectadoEm: new Date(), conectadoPor: o.operador, atualizadoEm: new Date(),
  }).where(eq(asaasContasTable.id, linha.id)).returning();
  await db.insert(auditLogsTable).values({
    ownerId: o.empresa, operador: o.operador, evento: "ASAAS_CONECTADO",
    detalhes: `Conta do Asaas conectada para cobrar as propostas aceitas${contaNome ? `: ${contaNome}` : ""} (${acesso.ambiente === "sandbox" ? "sandbox" : "produção"})${aviso.id ? "" : ` — o aviso de pagamento não foi criado: ${aviso.erro}`}.`,
  });
  return statusDe(nova!);
}

export async function religarAviso(o: { empresa: number; email: string | null; base: string }): Promise<StatusAsaas> {
  const l = await contaAtiva(o.empresa);
  if (!l) throw new ErroDoAsaas(409, "Conecte a conta do Asaas antes.");
  const aviso = await ligarAviso(acessoDa(l), l, o.base, o.email);
  const [nova] = await db.update(asaasContasTable).set({ webhookId: aviso.id, webhookErro: aviso.erro, atualizadoEm: new Date() })
    .where(eq(asaasContasTable.id, l.id)).returning();
  return statusDe(nova!);
}

export async function salvarAjustes(empresa: number, b: Record<string, unknown>): Promise<StatusAsaas> {
  const l = await garantirLinha(empresa);
  const dias = Number(b.vencimento_dias);
  const [nova] = await db.update(asaasContasTable).set({
    auto: typeof b.auto === "boolean" ? b.auto : l.auto,
    vencimentoDias: Number.isFinite(dias) ? Math.max(0, Math.min(30, Math.trunc(dias))) : l.vencimentoDias,
    enviarWhatsapp: typeof b.enviar_whatsapp === "boolean" ? b.enviar_whatsapp : l.enviarWhatsapp,
    atualizadoEm: new Date(),
  }).where(eq(asaasContasTable.id, l.id)).returning();
  return statusDe(nova!);
}

export async function desconectar(o: { empresa: number; operador: string }): Promise<StatusAsaas> {
  const l = await garantirLinha(o.empresa);
  if (l.apiKey && l.webhookId) await chamar(acessoDa(l), "DELETE", `/webhooks/${encodeURIComponent(l.webhookId)}`).catch(() => undefined);
  const [nova] = await db.update(asaasContasTable).set({
    apiKey: null, ativo: false, webhookId: null, webhookErro: null, contaNome: null,
    // Um token novo: o endereço antigo deixa de valer de vez.
    webhookToken: randomBytes(32).toString("base64url"), atualizadoEm: new Date(),
  }).where(eq(asaasContasTable.id, l.id)).returning();
  await db.insert(auditLogsTable).values({ ownerId: o.empresa, operador: o.operador, evento: "ASAAS_DESCONECTADO", detalhes: "Conta do Asaas desconectada: a chave foi apagada do JOE. As cobranças já geradas continuam no Asaas." });
  return statusDe(nova!);
}

// ── Quem fez (para a trilha do Financeiro) ──────────────────────────────────
export type Autor = { nome: string; userId?: number | null; email?: string | null; papel?: string | null; ip?: string | null };
function pedidoDo(a: Autor): Request {
  return { user: { userId: a.userId ?? null, name: a.nome, email: a.email ?? undefined, role: a.papel ?? undefined }, socket: { remoteAddress: a.ip ?? null }, headers: {} } as unknown as Request;
}
export const autorDoPedido = (req: Request): Autor => ({
  nome: req.user?.name ?? "Usuário", userId: req.user?.userId ?? null, email: req.user?.email ?? null, papel: req.user?.role ?? null,
  ip: req.socket?.remoteAddress ?? null,
});
const SISTEMA: Autor = { nome: "Asaas (automático)" };

// ── Gerar a cobrança ────────────────────────────────────────────────────────
export type Pagador = { nome: string; documento: string; email: string | null; telefone: string | null };
export type CobrancaParaTela = {
  id: number; ciclo: Ciclo; status: string; valor: number; vencimento: string | null; link: string | null; erro: string | null;
  pagas: number; pago_em: string | null; forma: string | null; whatsapp_em: Date | null; email_em: Date | null;
};

async function vendedorDoNegocio(p: Proposal): Promise<number | null> {
  if (!p.leadId) return null;
  const { rows } = await pool.query(`SELECT seller_id FROM leads WHERE id = $1 AND owner_id = $2`, [p.leadId, p.ownerId]);
  return (rows[0] as { seller_id?: number } | undefined)?.seller_id ?? null;
}
async function nomeDaEmpresa(oid: number): Promise<string | null> {
  const { rows } = await pool.query(`SELECT nome FROM companies WHERE id = $1`, [oid]);
  return (rows[0] as { nome?: string } | undefined)?.nome ?? null;
}
async function historico(p: Proposal, titulo: string, descricao: string, operador: string): Promise<void> {
  if (!p.leadId || !p.ownerId) return;
  await db.insert(leadHistoryTable).values({ ownerId: p.ownerId, leadId: p.leadId, tipo: "cobranca", operador, titulo, descricao }).catch(() => undefined);
}

/**
 * Gera a cobrança da proposta na conta do Asaas da empresa. Uma por proposta:
 * se já existe uma em andamento, devolve essa. Se der errado, a cobrança fica
 * com o motivo ("erro") e pode ser gerada de novo.
 */
export async function gerarCobranca(o: {
  proposta: Proposal; pagador: Pagador; ciclo: Ciclo; vencimento?: string | null; autor: Autor;
  enviar: { whatsapp: boolean; email: boolean };
}): Promise<{ cobranca: CobrancaParaTela; nova: boolean }> {
  const p = o.proposta, oid = p.ownerId!;
  const conta = await contaAtiva(oid);
  if (!conta) throw new ErroDoAsaas(409, "Conecte a conta do Asaas da empresa em Integrações para gerar cobranças.");
  const doc = documentoDoPagador(o.pagador.documento);
  if (!doc) throw new ErroDoAsaas(400, "Confira o CPF ou o CNPJ de quem paga.");
  const valor = Number(p.valor ?? 0);
  if (!(valor >= 5)) throw new ErroDoAsaas(400, "O valor da proposta precisa ser de pelo menos R$ 5,00 para gerar a cobrança.");
  const hoje = hojeEmSaoPaulo();
  const vencimento = vencimentoValido(o.vencimento, hoje) ?? somarDias(hoje, conta.vencimentoDias);
  // A trava: uma cobrança por proposta. Só refaz a que deu erro ou foi cancelada.
  const { rows } = await pool.query(
    `INSERT INTO proposta_cobrancas (owner_id, proposal_id, ciclo, status, pagador_nome, pagador_documento, pagador_email, pagador_telefone, valor, vencimento, criado_por)
     VALUES ($1, $2, $3, 'gerando', $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (proposal_id) DO UPDATE SET ciclo = EXCLUDED.ciclo, status = 'gerando', pagador_nome = EXCLUDED.pagador_nome,
       pagador_documento = EXCLUDED.pagador_documento, pagador_email = EXCLUDED.pagador_email, pagador_telefone = EXCLUDED.pagador_telefone,
       valor = EXCLUDED.valor, vencimento = EXCLUDED.vencimento, criado_por = EXCLUDED.criado_por, erro = NULL, link = NULL,
       asaas_pagamento = NULL, asaas_assinatura = NULL, atualizado_em = now()
     WHERE proposta_cobrancas.status IN ('erro', 'cancelada')
     RETURNING id`,
    [oid, p.id, o.ciclo, o.pagador.nome.slice(0, 160), doc.numero, o.pagador.email, celularDoPagador(o.pagador.telefone), valor.toFixed(2), vencimento, o.autor.nome]);
  if (!rows.length) {
    const atual = await cobrancaDaProposta(oid, p.id);
    return { cobranca: atual!, nova: false };
  }
  const id = (rows[0] as { id: number }).id;
  const a = acessoDa(conta);
  const contrato = p.tipo === "contrato";
  const empresa = await nomeDaEmpresa(oid);
  try {
    // O cliente no Asaas: o mesmo CPF/CNPJ não vira dois cadastros.
    const achados = await chamar<{ data?: { id?: string; deleted?: boolean }[] }>(a, "GET", `/customers?cpfCnpj=${encodeURIComponent(doc.numero)}&limit=1`);
    let cliente = (achados.data ?? []).find((c) => c?.id && !c.deleted)?.id ?? null;
    if (!cliente) {
      const c = await chamar<{ id?: string }>(a, "POST", "/customers", {
        name: o.pagador.nome.slice(0, 160), cpfCnpj: doc.numero, email: o.pagador.email ?? undefined,
        mobilePhone: celularDoPagador(o.pagador.telefone) ?? undefined, externalReference: `joe-empresa-${oid}`,
      });
      cliente = c?.id ?? null;
    }
    if (!cliente) throw new ErroDoAsaas(502, "O Asaas não devolveu o cadastro do cliente.");
    const base = {
      customer: cliente, billingType: "UNDEFINED", value: Number(valor.toFixed(2)),
      description: descricaoDaCobranca({ titulo: p.titulo, contrato, empresa, id: p.id }), externalReference: referenciaDaProposta(p.id),
    };
    let pag: PagamentoDoAsaas | null = null;
    let assinatura: string | null = null;
    if (o.ciclo === "mensal") {
      const s = await chamar<{ id?: string }>(a, "POST", "/subscriptions", { ...base, nextDueDate: vencimento, cycle: "MONTHLY" });
      assinatura = s?.id ?? null;
      if (!assinatura) throw new ErroDoAsaas(502, "O Asaas não devolveu a assinatura criada.");
      const lista = await chamar<{ data?: unknown[] }>(a, "GET", `/payments?subscription=${encodeURIComponent(assinatura)}&limit=10`).catch(() => ({ data: [] }));
      pag = (lista.data ?? []).map(pagamentoDoAsaas).filter((x): x is PagamentoDoAsaas => !!x).sort((x, y) => String(x.vencimento).localeCompare(String(y.vencimento)))[0] ?? null;
    } else {
      pag = pagamentoDoAsaas(await chamar(a, "POST", "/payments", { ...base, dueDate: vencimento }));
      if (!pag) throw new ErroDoAsaas(502, "O Asaas não devolveu a cobrança criada.");
    }
    await pool.query(
      `UPDATE proposta_cobrancas SET status = 'aguardando', asaas_cliente = $2, asaas_pagamento = $3, asaas_assinatura = $4, link = $5,
              vencimento = COALESCE($6, vencimento), atualizado_em = now() WHERE id = $1`,
      [id, cliente, pag?.id ?? null, assinatura, pag?.link ?? null, pag?.vencimento ?? null]);
    const cob = (await db.select().from(propostaCobrancasTable).where(eq(propostaCobrancasTable.id, id)).limit(1))[0]!;
    if (pag) await conciliarPagamento(conta, cob, pag, o.autor);
    await historico(p, `Cobrança gerada no Asaas${o.ciclo === "mensal" ? " (mensal)" : ""}`,
      `${reais(valor)}${o.ciclo === "mensal" ? " por mês" : ""}, vencimento ${dataBr(pag?.vencimento ?? vencimento)} — Pix, boleto ou cartão.${pag?.link ? ` Link: ${pag.link}` : ""}`, o.autor.nome);
    await db.insert(auditLogsTable).values({
      ownerId: oid, operador: o.autor.nome, evento: "ASAAS_COBRANCA_GERADA",
      detalhes: `Cobrança da ${contrato ? "contrato" : "proposta"} #${p.id} "${p.titulo}" (${p.empresa}) gerada no Asaas: ${reais(valor)}${o.ciclo === "mensal" ? " por mês" : ""}, vencimento ${dataBr(pag?.vencimento ?? vencimento)}.`,
    });
    if (pag?.link && (o.enviar.whatsapp || o.enviar.email)) await enviarLinkAoCliente(oid, p.id, o.enviar).catch(() => undefined);
    return { cobranca: (await cobrancaDaProposta(oid, p.id))!, nova: true };
  } catch (err) {
    const motivo = (err instanceof ErroDoAsaas ? err.message : "Não consegui gerar a cobrança agora.").slice(0, 300);
    if (!(err instanceof ErroDoAsaas)) logger.warn({ proposta: p.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[asaas empresa] a cobrança não foi gerada");
    await pool.query(`UPDATE proposta_cobrancas SET status = 'erro', erro = $2, atualizado_em = now() WHERE id = $1 AND status = 'gerando'`, [id, motivo]);
    void notificar({
      empresaId: oid, sellerId: await vendedorDoNegocio(p), tambemGestao: true, tipo: "proposta_cobranca_erro",
      titulo: `Cobrança não gerada: ${p.empresa}`, mensagem: `${motivo} Em Propostas, toque em "Gerar cobrança" para tentar de novo.`,
      dados: { aba: contrato ? "contratos" : "propostas", proposta: p.id },
    }).catch(() => undefined);
    throw err instanceof ErroDoAsaas ? err : new ErroDoAsaas(502, motivo);
  }
}

// ── O pagamento: o Financeiro, a timeline e o sino ──────────────────────────
/**
 * Põe o pagamento do Asaas em dia no JOE. Só age na mudança de situação (pode
 * ser chamado quantas vezes for, pelo aviso ou pela varredura). O lançamento
 * do Financeiro nasce pendente (contas a receber) e vira liquidado quando o
 * pagamento cai; a taxa do Asaas entra como despesa paga, ligada à receita.
 */
export async function conciliarPagamento(conta: AsaasConta, cob: PropostaCobranca, pag: PagamentoDoAsaas, autor: Autor = SISTEMA): Promise<void> {
  const oid = conta.ownerId;
  const situacao = situacaoDoPagamento(pag.status, pag.apagado);
  const [antes] = await db.select().from(asaasPagamentosTable)
    .where(and(eq(asaasPagamentosTable.ownerId, oid), eq(asaasPagamentosTable.asaasId, pag.id))).limit(1);
  const situacaoAntes: Situacao | null = antes ? situacaoDoPagamento(antes.status, antes.status === "DELETED") : null;
  const [p] = await db.select().from(propostaCobrancasTable).where(eq(propostaCobrancasTable.id, cob.id)).limit(1);
  const proposta = (await pool.query(`SELECT * FROM proposals WHERE id = $1 AND owner_id = $2`, [cob.proposalId, oid])).rows[0] as Record<string, unknown> | undefined;
  if (!p || !proposta) return;
  const titulo = String(proposta.titulo ?? ""), cliente = String(proposta.empresa ?? "");
  const contrato = proposta.tipo === "contrato";
  const descricao = `${contrato ? "Contrato" : "Proposta"} #${cob.proposalId} — ${titulo} (${cliente})${cob.ciclo === "mensal" && pag.vencimento ? ` · ${pag.vencimento.slice(5, 7)}/${pag.vencimento.slice(0, 4)}` : ""}`.slice(0, 300);
  const valor = pag.valor > 0 ? pag.valor : Number(cob.valor);
  const taxa = taxaEmCentavos(valor, pag.liquido);
  const hoje = hojeEmSaoPaulo();
  const pedido = pedidoDo(autor);
  await db.transaction(async (tx) => {
    const [linha] = await tx.insert(asaasPagamentosTable).values({
      ownerId: oid, cobrancaId: cob.id, asaasId: pag.id, status: pag.apagado ? "DELETED" : pag.status, valor: valor.toFixed(2),
      valorLiquido: pag.liquido === null ? null : pag.liquido.toFixed(2), vencimento: pag.vencimento, pagoEm: situacao === "paga" ? (pag.pagoEm ?? hoje) : null,
      forma: pag.forma, link: pag.link,
    }).onConflictDoUpdate({
      target: [asaasPagamentosTable.ownerId, asaasPagamentosTable.asaasId],
      set: {
        status: pag.apagado ? "DELETED" : pag.status, valor: valor.toFixed(2), valorLiquido: pag.liquido === null ? null : pag.liquido.toFixed(2),
        vencimento: pag.vencimento, pagoEm: situacao === "paga" ? (pag.pagoEm ?? hoje) : null, forma: pag.forma, link: pag.link, atualizadoEm: new Date(),
      },
    }).returning();
    let lanc = linha!.lancamentoId;
    // O Financeiro: a receita (pendente ou já recebida).
    if (!lanc && situacao !== "cancelada") {
      const paga = situacao === "paga";
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: oid, tipo: "receita", origem: "asaas", descricao, categoria: "Vendas (Asaas)", valor: valor.toFixed(2), taxa: "0",
        vencimento: pag.vencimento ?? hoje, status: paga ? "liquidado" : "pendente", liquidadoEm: paga ? (pag.pagoEm ?? hoje) : null,
        liquidadoPorNome: paga ? "Asaas" : null, criadoPorNome: autor.nome,
      }).returning();
      lanc = l!.id;
      await tx.update(asaasPagamentosTable).set({ lancamentoId: lanc }).where(eq(asaasPagamentosTable.id, linha!.id));
      await registrarNaTrilha(tx, pedido, oid, paga ? {
        acao: "RECEBIMENTO_CONTA", descricao: `registrou o pagamento recebido pelo Asaas de “${descricao}” — ${reais(valor)}${pag.forma ? ` (${nomeDaForma(pag.forma)})` : ""}, em ${dataBr(pag.pagoEm ?? hoje)}`,
        alvoTipo: "lancamento", alvoId: lanc, valorCentavos: centavos(valor),
      } : {
        acao: "LANCAMENTO_CRIADO", descricao: `lançou a receita “${descricao}” de ${reais(valor)} (cobrança no Asaas), vencimento ${dataBr(pag.vencimento ?? hoje)}`,
        alvoTipo: "lancamento", alvoId: lanc, valorCentavos: centavos(valor),
      });
      if (paga && taxa > 0) await taxaDoAsaas(tx, pedido, oid, lanc, descricao, taxa, pag.pagoEm ?? hoje);
    } else if (lanc && situacao === "paga" && situacaoAntes !== "paga") {
      const quando = pag.pagoEm ?? hoje;
      const feito = await tx.update(finLancamentosTable).set({ status: "liquidado", liquidadoEm: quando, liquidadoPorNome: "Asaas" })
        .where(and(eq(finLancamentosTable.id, lanc), eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.status, "pendente"))).returning({ id: finLancamentosTable.id });
      if (feito.length) {
        await registrarNaTrilha(tx, pedido, oid, {
          acao: "RECEBIMENTO_CONTA", descricao: `confirmou o recebimento pelo Asaas de “${descricao}” — ${reais(valor)}${pag.forma ? ` (${nomeDaForma(pag.forma)})` : ""}, em ${dataBr(quando)}`,
          alvoTipo: "lancamento", alvoId: lanc, valorCentavos: centavos(valor),
        });
        if (taxa > 0) await taxaDoAsaas(tx, pedido, oid, lanc, descricao, taxa, quando);
      }
    } else if (lanc && situacao === "cancelada" && situacaoAntes !== "cancelada") {
      // Cancelada no Asaas: a conta a receber pendente sai do Financeiro (com a linha na trilha).
      const fora = await tx.delete(finLancamentosTable)
        .where(and(eq(finLancamentosTable.id, lanc), eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.status, "pendente"))).returning({ id: finLancamentosTable.id });
      if (fora.length) {
        await tx.update(asaasPagamentosTable).set({ lancamentoId: null }).where(eq(asaasPagamentosTable.id, linha!.id));
        await registrarNaTrilha(tx, pedido, oid, {
          acao: "LANCAMENTO_EXCLUIDO", descricao: `tirou a receita pendente “${descricao}” de ${reais(valor)}: a cobrança foi cancelada no Asaas`,
          alvoTipo: "lancamento", alvoId: lanc, valorCentavos: centavos(valor), alerta: true,
        });
      }
    }
  });
  await resumir(cob.id);
  // A timeline e o sino: só na mudança.
  if (situacao === situacaoAntes) return;
  const prop = { id: cob.proposalId, ownerId: oid, leadId: (proposta.lead_id as number | null) ?? null, tipo: String(proposta.tipo ?? "proposta") } as unknown as Proposal;
  const aba = contrato ? "contratos" : "propostas";
  if (situacao === "paga") {
    await historico(prop, `Pagamento recebido pelo Asaas${pag.forma ? ` (${nomeDaForma(pag.forma)})` : ""}`, `${reais(valor)} — ${titulo}. Baixa feita no Financeiro${taxa > 0 ? ` (taxa do Asaas: ${reais(taxa / 100)})` : ""}.`, "Asaas");
    void notificar({
      empresaId: oid, sellerId: await vendedorDoNegocio(prop), tambemGestao: true, tipo: "proposta_paga",
      titulo: `Pagamento recebido: ${cliente}`, mensagem: `${reais(valor)} de "${titulo}"${pag.forma ? ` por ${nomeDaForma(pag.forma)}` : ""}. A baixa já está no Financeiro.`,
      dados: { aba, proposta: cob.proposalId },
    }).catch(() => undefined);
  } else if (situacao === "vencida") {
    await historico(prop, "Cobrança vencida no Asaas", `${reais(valor)} venceu em ${dataBr(pag.vencimento)} sem pagamento — ${titulo}.`, "Asaas");
    void notificar({
      empresaId: oid, sellerId: await vendedorDoNegocio(prop), tambemGestao: true, tipo: "proposta_cobranca_vencida",
      titulo: `Cobrança vencida: ${cliente}`, mensagem: `${reais(valor)} de "${titulo}" venceu em ${dataBr(pag.vencimento)}. Vale um contato com o cliente.`,
      dados: { aba, proposta: cob.proposalId },
    }).catch(() => undefined);
  } else if (situacao === "estornada") {
    await historico(prop, "Pagamento estornado no Asaas", `${reais(valor)} de "${titulo}" foi estornado (ou contestado). Confira o Financeiro.`, "Asaas");
    void notificar({
      empresaId: oid, sellerId: null, paraDiretoria: true, tipo: "proposta_cobranca_estornada",
      titulo: `Pagamento estornado: ${cliente}`, mensagem: `${reais(valor)} de "${titulo}" foi estornado no Asaas. A baixa do Financeiro não foi desfeita sozinha: confira.`,
      dados: { aba: "financeiro", proposta: cob.proposalId },
    }).catch(() => undefined);
  }
}

/** A taxa que o Asaas ficou: uma despesa já paga, ligada à receita (o caixa fica com o líquido). */
async function taxaDoAsaas(tx: Transacao, pedido: Request, oid: number, receita: number, descricao: string, taxa: number, quando: string): Promise<void> {
  const [t] = await tx.insert(finLancamentosTable).values({
    ownerId: oid, tipo: "despesa", origem: "asaas", descricao: `Taxa do Asaas — ${descricao}`.slice(0, 300), categoria: "Taxas bancárias",
    valor: (taxa / 100).toFixed(2), taxa: "0", vencimento: quando, status: "liquidado", liquidadoEm: quando, liquidadoPorNome: "Asaas",
    recebimentoId: receita, criadoPorNome: "Asaas (automático)",
  }).returning();
  await registrarNaTrilha(tx, pedido, oid, {
    acao: "PAGAMENTO_CONTA", descricao: `registrou a taxa do Asaas de “${descricao}” — ${reais(taxa / 100)}, em ${dataBr(quando)}`,
    alvoTipo: "lancamento", alvoId: t!.id, valorCentavos: taxa,
  });
}

/** A cobrança mostra o pagamento que importa agora (na mensal, o em aberto mais antigo). */
async function resumir(cobrancaId: number): Promise<void> {
  const [c] = await db.select().from(propostaCobrancasTable).where(eq(propostaCobrancasTable.id, cobrancaId)).limit(1);
  if (!c) return;
  const pags = await db.select().from(asaasPagamentosTable).where(eq(asaasPagamentosTable.cobrancaId, cobrancaId));
  const r = resumoDaCobranca(pags.map((x) => ({ situacao: situacaoDoPagamento(x.status, x.status === "DELETED"), vencimento: x.vencimento, link: x.link })));
  if (!r.situacao) return;
  // A mensal cancelada no Asaas (a assinatura) fica cancelada mesmo com pagamento antigo pago.
  const status = c.status === "cancelada" && c.ciclo === "mensal" ? "cancelada" : r.situacao;
  await db.update(propostaCobrancasTable).set({ status, vencimento: r.vencimento ?? c.vencimento, link: r.link ?? c.link, atualizadoEm: new Date() })
    .where(eq(propostaCobrancasTable.id, cobrancaId));
}

// ── O que a tela mostra ─────────────────────────────────────────────────────
function paraTela(c: PropostaCobranca, pags: { status: string; pagoEm: string | null; forma: string | null }[]): CobrancaParaTela {
  const pagos = pags.filter((x) => situacaoDoPagamento(x.status, x.status === "DELETED") === "paga").sort((a, b) => String(b.pagoEm).localeCompare(String(a.pagoEm)));
  return {
    id: c.id, ciclo: c.ciclo as Ciclo, status: c.status, valor: Number(c.valor), vencimento: c.vencimento, link: c.link, erro: c.erro,
    pagas: pagos.length, pago_em: pagos[0]?.pagoEm ?? null, forma: nomeDaForma(pagos[0]?.forma ?? null),
    whatsapp_em: c.enviadoWhatsappEm, email_em: c.enviadoEmailEm,
  };
}
export async function cobrancaDaProposta(oid: number, proposta: number): Promise<CobrancaParaTela | null> {
  return (await cobrancasDasPropostas(oid, [proposta])).get(proposta) ?? null;
}
export async function cobrancasDasPropostas(oid: number, ids: number[]): Promise<Map<number, CobrancaParaTela>> {
  const mapa = new Map<number, CobrancaParaTela>();
  if (!ids.length) return mapa;
  const cs = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), inArray(propostaCobrancasTable.proposalId, ids)));
  if (!cs.length) return mapa;
  const pags = await db.select({ cobrancaId: asaasPagamentosTable.cobrancaId, status: asaasPagamentosTable.status, pagoEm: asaasPagamentosTable.pagoEm, forma: asaasPagamentosTable.forma })
    .from(asaasPagamentosTable).where(and(eq(asaasPagamentosTable.ownerId, oid), inArray(asaasPagamentosTable.cobrancaId, cs.map((c) => c.id))));
  for (const c of cs) mapa.set(c.proposalId, paraTela(c, pags.filter((x) => x.cobrancaId === c.id)));
  return mapa;
}
/** Para a página do aceite (pública): só o link, a situação, o valor e o vencimento. */
export async function cobrancaPublica(oid: number, proposta: number): Promise<{ link: string; status: string; valor: number; vencimento: string | null; mensal: boolean; pago_em: string | null } | null> {
  const c = await cobrancaDaProposta(oid, proposta);
  if (!c || !c.link || !["aguardando", "vencida", "paga"].includes(c.status)) return null;
  return { link: c.link, status: c.status, valor: c.valor, vencimento: c.vencimento, mensal: c.ciclo === "mensal", pago_em: c.pago_em };
}

// ── Mandar o link para o cliente ────────────────────────────────────────────
export async function enviarLinkAoCliente(oid: number, proposta: number, como: { whatsapp: boolean; email: boolean }): Promise<{ whatsapp: boolean; email: boolean; motivo: string | null }> {
  const [c] = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), eq(propostaCobrancasTable.proposalId, proposta))).limit(1);
  if (!c || !c.link) return { whatsapp: false, email: false, motivo: "Esta proposta não tem cobrança com link." };
  const p = (await pool.query(`SELECT * FROM proposals WHERE id = $1 AND owner_id = $2`, [proposta, oid])).rows[0] as Record<string, unknown> | undefined;
  if (!p) return { whatsapp: false, email: false, motivo: "Proposta não encontrada." };
  const lead = p.lead_id ? (await pool.query(`SELECT telefone, email FROM leads WHERE id = $1 AND owner_id = $2`, [p.lead_id, oid])).rows[0] as { telefone?: string; email?: string } | undefined : undefined;
  const texto = mensagemDoLink({
    nome: c.pagadorNome, titulo: String(p.titulo ?? ""), contrato: p.tipo === "contrato", valor: Number(c.valor), vencimento: c.vencimento,
    link: c.link, empresa: await nomeDaEmpresa(oid), mensal: c.ciclo === "mensal",
  });
  const r = { whatsapp: false, email: false, motivo: null as string | null };
  const motivos: string[] = [];
  if (como.whatsapp) {
    const fone = celularDoPagador(c.pagadorTelefone) ?? celularDoPagador(lead?.telefone);
    if (!fone) motivos.push("o negócio não tem WhatsApp");
    else {
      const z = await wppTextoLivre(oid, fone);
      if (!z.ok) motivos.push(z.motivo.split(".")[0]!);
      else {
        try { await sendWppText(oid, fone, texto); r.whatsapp = true; await db.update(propostaCobrancasTable).set({ enviadoWhatsappEm: new Date() }).where(eq(propostaCobrancasTable.id, c.id)); }
        catch (err) { motivos.push(`o WhatsApp falhou: ${String((err as Error)?.message ?? "").slice(0, 120)}`); }
      }
    }
  }
  if (como.email) {
    const para = c.pagadorEmail || lead?.email || null;
    if (!para) motivos.push("sem e-mail do cliente");
    else if (!(await isEmailConfiguredForOwner(oid).catch(() => false))) motivos.push("o e-mail da empresa não está configurado");
    else {
      try {
        await sendEmailForOwner(oid, {
          to: [para], subject: `Link de pagamento: ${String(p.titulo ?? "")}`, text: texto,
          html: `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:560px">${texto.split("\n").filter(Boolean).map((l) => l.startsWith("http") ? `<p style="margin:18px 0"><a href="${l}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:8px">Pagar agora (Pix, boleto ou cartão)</a></p>` : `<p style="margin:0 0 10px;line-height:1.5">${l.replace(/[&<>"']/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[x] as string))}</p>`).join("")}</div>`,
        });
        r.email = true;
        await db.update(propostaCobrancasTable).set({ enviadoEmailEm: new Date() }).where(eq(propostaCobrancasTable.id, c.id));
      } catch (err) { motivos.push(`o e-mail falhou: ${String((err as Error)?.message ?? "").slice(0, 120)}`); }
    }
  }
  r.motivo = motivos.length ? motivos.join("; ") : null;
  return r;
}

// ── Cancelar ────────────────────────────────────────────────────────────────
export async function cancelarCobranca(oid: number, proposta: number, operador: string): Promise<CobrancaParaTela> {
  const conta = await contaAtiva(oid);
  if (!conta) throw new ErroDoAsaas(409, "A conta do Asaas não está conectada.");
  const [c] = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), eq(propostaCobrancasTable.proposalId, proposta))).limit(1);
  if (!c) throw new ErroDoAsaas(404, "Esta proposta não tem cobrança.");
  if (c.status === "paga" && c.ciclo === "unica") throw new ErroDoAsaas(409, "Esta cobrança já foi paga: o estorno é feito no Asaas.");
  const a = acessoDa(conta);
  if (c.asaasAssinatura) await chamar(a, "DELETE", `/subscriptions/${encodeURIComponent(c.asaasAssinatura)}`);
  else if (c.asaasPagamento) await chamar(a, "DELETE", `/payments/${encodeURIComponent(c.asaasPagamento)}`);
  await db.update(propostaCobrancasTable).set({ status: "cancelada", atualizadoEm: new Date() }).where(eq(propostaCobrancasTable.id, c.id));
  // Os pagamentos em aberto saem do Financeiro (os pagos ficam).
  const abertos = await db.select().from(asaasPagamentosTable).where(eq(asaasPagamentosTable.cobrancaId, c.id));
  for (const x of abertos) {
    const s = situacaoDoPagamento(x.status, x.status === "DELETED");
    if (s === "aguardando" || s === "vencida") {
      await conciliarPagamento(conta, { ...c, status: "cancelada" }, {
        id: x.asaasId, status: x.status, valor: Number(x.valor), liquido: null, vencimento: x.vencimento, pagoEm: null, forma: x.forma, link: x.link,
        assinatura: c.asaasAssinatura, referencia: referenciaDaProposta(proposta), apagado: true,
      }, { nome: operador });
    }
  }
  await db.update(propostaCobrancasTable).set({ status: "cancelada", atualizadoEm: new Date() }).where(eq(propostaCobrancasTable.id, c.id));
  await db.insert(auditLogsTable).values({ ownerId: oid, operador, evento: "ASAAS_COBRANCA_CANCELADA", detalhes: `Cobrança da proposta #${proposta} cancelada no Asaas.` });
  return (await cobrancaDaProposta(oid, proposta))!;
}

// ── O aviso do Asaas (webhook) ──────────────────────────────────────────────
function mesmoToken(a: string, b: unknown): boolean {
  const x = Buffer.from(a), y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
}
/** De qual cobrança do JOE é este pagamento (pela referência, pela assinatura ou pelo id); senão, null. */
async function cobrancaDoPagamento(oid: number, pag: PagamentoDoAsaas): Promise<PropostaCobranca | null> {
  const proposta = propostaDaReferencia(pag.referencia);
  if (proposta) {
    const [c] = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), eq(propostaCobrancasTable.proposalId, proposta))).limit(1);
    if (c) return c;
  }
  if (pag.assinatura) {
    const [c] = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), eq(propostaCobrancasTable.asaasAssinatura, pag.assinatura))).limit(1);
    if (c) return c;
  }
  const [c] = await db.select().from(propostaCobrancasTable).where(and(eq(propostaCobrancasTable.ownerId, oid), eq(propostaCobrancasTable.asaasPagamento, pag.id))).limit(1);
  return c ?? null;
}

export async function receberAvisoDaEmpresa(chave: string, token: unknown, corpo: unknown): Promise<{ status: number }> {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(chave)) return { status: 404 };
  const [conta] = await db.select().from(asaasContasTable).where(eq(asaasContasTable.chave, chave)).limit(1);
  if (!conta || !conta.ativo || !conta.apiKey) return { status: 404 };
  if (!mesmoToken(conta.webhookToken, token)) return { status: 401 };
  await db.update(asaasContasTable).set({ ultimoAvisoEm: new Date() }).where(eq(asaasContasTable.id, conta.id));
  const b = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const evento = String(b.event ?? "");
  const doAviso = pagamentoDoAsaas(b.payment);
  if (!evento.startsWith("PAYMENT_") || !doAviso) return { status: 200 };
  // melhorias-102: o Pix de uma comanda da barbearia (o QR Code com o valor) não é cobrança de proposta.
  if (ganchoDoPix && (await ganchoDoPix(conta, b.payment))) return { status: 200 };
  const cob = await cobrancaDoPagamento(conta.ownerId, doAviso);
  if (!cob) return { status: 200 }; // uma cobrança feita fora do JOE, na mesma conta
  // O corpo do aviso não basta: o pagamento é conferido no próprio Asaas.
  let pag: PagamentoDoAsaas | null;
  try { pag = pagamentoDoAsaas(await chamar(acessoDa(conta), "GET", `/payments/${encodeURIComponent(doAviso.id)}`)); }
  catch (err) {
    if (err instanceof ErroDoAsaas && err.status === 404 && evento === "PAYMENT_DELETED") pag = { ...doAviso, apagado: true };
    else throw err;
  }
  if (!pag) return { status: 200 };
  if (evento === "PAYMENT_DELETED") pag = { ...pag, apagado: true };
  await conciliarPagamento(conta, cob, pag);
  return { status: 200 };
}

// ── A varredura: o que está em aberto, conferido no Asaas ───────────────────
export async function varrerCobrancas(): Promise<number> {
  const contas = await db.select().from(asaasContasTable).where(eq(asaasContasTable.ativo, true));
  let conferidas = 0;
  for (const conta of contas) {
    if (!conta.apiKey) continue;
    const a = acessoDa(conta);
    const { rows } = await pool.query(
      `SELECT * FROM proposta_cobrancas WHERE owner_id = $1 AND criado_em > now() - interval '400 days'
          AND (status IN ('aguardando', 'vencida') OR (status = 'gerando' AND atualizado_em < now() - interval '5 minutes')
               OR (ciclo = 'mensal' AND status NOT IN ('cancelada', 'erro', 'gerando')))
        ORDER BY atualizado_em ASC LIMIT 60`, [conta.ownerId]);
    for (const r of rows as Record<string, unknown>[]) {
      const cob = (await db.select().from(propostaCobrancasTable).where(eq(propostaCobrancasTable.id, Number(r.id))).limit(1))[0];
      if (!cob) continue;
      try {
        let pags: PagamentoDoAsaas[] = [];
        if (cob.asaasAssinatura) {
          const l = await chamar<{ data?: unknown[] }>(a, "GET", `/payments?subscription=${encodeURIComponent(cob.asaasAssinatura)}&limit=100`);
          pags = (l.data ?? []).map(pagamentoDoAsaas).filter((x): x is PagamentoDoAsaas => !!x);
        } else if (cob.asaasPagamento) {
          const x = pagamentoDoAsaas(await chamar(a, "GET", `/payments/${encodeURIComponent(cob.asaasPagamento)}`));
          if (x) pags = [x];
        } else if (cob.status === "gerando") {
          // A geração caiu no meio: procura pela referência; sem nada no Asaas, vira erro (dá para gerar de novo).
          const l = await chamar<{ data?: unknown[] }>(a, "GET", `/payments?externalReference=${encodeURIComponent(referenciaDaProposta(cob.proposalId))}&limit=10`);
          pags = (l.data ?? []).map(pagamentoDoAsaas).filter((x): x is PagamentoDoAsaas => !!x);
          if (!pags.length) {
            await pool.query(`UPDATE proposta_cobrancas SET status = 'erro', erro = $2, atualizado_em = now() WHERE id = $1 AND status = 'gerando'`,
              [cob.id, "A geração da cobrança foi interrompida. Toque em \"Gerar cobrança\" de novo."]);
            continue;
          }
          await pool.query(`UPDATE proposta_cobrancas SET status = 'aguardando', asaas_pagamento = COALESCE(asaas_pagamento, $2), asaas_assinatura = COALESCE(asaas_assinatura, $3), atualizado_em = now() WHERE id = $1`,
            [cob.id, pags[0]!.assinatura ? null : pags[0]!.id, pags[0]!.assinatura]);
        }
        for (const x of pags) { await conciliarPagamento(conta, cob, x); conferidas++; }
        await pool.query(`UPDATE proposta_cobrancas SET atualizado_em = now() WHERE id = $1`, [cob.id]);
      } catch (err) {
        logger.warn({ cobranca: cob.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[asaas empresa] não conferi esta cobrança agora");
        if (err instanceof ErroDoAsaas && err.status === 401) break; // a chave caiu: as outras também falhariam
      }
    }
  }
  return conferidas;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarVarreduraAsaas(): void {
  if (relogio) return;
  // ASAAS_VARREDURA_MS: só os testes encurtam a volta.
  const volta = Number(process.env.ASAAS_VARREDURA_MS) > 0 ? Number(process.env.ASAAS_VARREDURA_MS) : 30 * 60_000;
  let rodando = false;
  const rodar = () => {
    if (rodando || !soNoDono("cobranca_asaas")) return;
    rodando = true;
    varrerCobrancas()
      .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[asaas empresa] a varredura falhou — tento na próxima"))
      .finally(() => { rodando = false; });
  };
  setTimeout(rodar, Math.min(120_000, volta)).unref?.();
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}

// ── No aceite pelo link ─────────────────────────────────────────────────────
/**
 * O cliente aceitou: com a conta do Asaas conectada e "gerar no aceite"
 * ligado, a cobrança sai na hora, no CNPJ (se ele informou) ou no CPF de
 * quem aceitou. Devolve null quando não é para cobrar.
 */
export async function cobrarNoAceite(p: Proposal, aceite: { nome: string; email: string; cpf: string }, cnpj: string | null): Promise<CobrancaParaTela | null> {
  if (!p.ownerId) return null;
  const conta = await contaAtiva(p.ownerId);
  if (!conta || !conta.auto) return null;
  if (!(await empresaTemRecurso(p.ownerId, "integracoes").catch(() => false))) return null; // a licença de hoje não tem Integrações
  const lead = p.leadId ? (await pool.query(`SELECT telefone FROM leads WHERE id = $1 AND owner_id = $2`, [p.leadId, p.ownerId])).rows[0] as { telefone?: string } | undefined : undefined;
  const pagador: Pagador = cnpj
    ? { nome: p.empresa || aceite.nome, documento: cnpj, email: aceite.email, telefone: lead?.telefone ?? null }
    : { nome: aceite.nome, documento: aceite.cpf, email: aceite.email, telefone: lead?.telefone ?? null };
  const r = await gerarCobranca({
    proposta: p, pagador, ciclo: p.cobrancaCiclo === "mensal" ? "mensal" : "unica",
    autor: { nome: "JOE (aceite pelo link)" }, enviar: { whatsapp: conta.enviarWhatsapp, email: false },
  });
  return r.cobranca;
}
