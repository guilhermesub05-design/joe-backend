// ─────────────────────────────────────────────────────────────────────────────
// As regras da cobrança da proposta aceita pelo Asaas DA EMPRESA (sem banco e
// sem rede — o resto mora em lib/asaas-empresa.ts).
//
// Documentação do Asaas (docs.asaas.com, outubro/2026): a chave vai no
// cabeçalho access_token; "billingType": "UNDEFINED" deixa quem paga escolher
// Pix, boleto ou cartão na fatura (invoiceUrl); o aviso (webhook) traz o token
// escolhido na criação no cabeçalho asaas-access-token, que tem de ter de 32 a
// 255 caracteres, sem espaço.
// ─────────────────────────────────────────────────────────────────────────────
import { cnpjValido, cpfValido } from "./financeiro-regras.ts";

export type Ciclo = "unica" | "mensal";
export const cicloValido = (v: unknown): Ciclo => (v === "mensal" ? "mensal" : "unica");

/** A chave como o Asaas entrega ($aact_...), sem espaço nem aspas em volta; senão, null. */
export function limparChave(v: unknown): string | null {
  const s = String(v ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  return /^\$aact_[A-Za-z0-9_\-+/=:.]{20,400}$/.test(s) ? s : null;
}
/** Em que ambiente tentar a chave: a de produção e a de sandbox dizem no começo; a antiga, as duas. */
export function ambientesDaChave(k: string): ("producao" | "sandbox")[] {
  if (k.startsWith("$aact_prod_")) return ["producao"];
  if (k.startsWith("$aact_hmlg_")) return ["sandbox"];
  return ["producao", "sandbox"];
}

// ── Quem paga ───────────────────────────────────────────────────────────────
/** CPF (11 números) ou CNPJ (14, o novo pode ter letras), sem pontuação e conferido; senão, null. */
export function documentoDoPagador(v: unknown): { tipo: "cpf" | "cnpj"; numero: string } | null {
  const s = String(v ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (s.length === 11 && cpfValido(s)) return { tipo: "cpf", numero: s };
  if (s.length === 14 && cnpjValido(s)) return { tipo: "cnpj", numero: s };
  return null;
}
/** O celular para o Asaas: só os números, sem o 55 do Brasil (10 ou 11 dígitos); senão, null. */
export function celularDoPagador(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  return d.length === 10 || d.length === 11 ? d : null;
}

// ── O vencimento ────────────────────────────────────────────────────────────
function mais(dia: string, n: number): string {
  const [a, m, d] = dia.split("-").map(Number);
  const t = new Date(Date.UTC(a!, (m ?? 1) - 1, d ?? 1));
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
/** AAAA-MM-DD + N dias (de 0 a 60). */
export const somarDias = (dia: string, n: number): string => mais(dia, Math.max(0, Math.min(60, Math.trunc(n) || 0)));
/** O vencimento pedido, se for uma data de hoje em diante (até um ano); senão, null. */
export function vencimentoValido(v: unknown, hoje: string): string | null {
  const s = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) return null;
  if (s < hoje || s > mais(hoje, 366)) return null;
  return s;
}

// ── O pagamento como o Asaas manda ──────────────────────────────────────────
export type PagamentoDoAsaas = {
  id: string; status: string; valor: number; liquido: number | null; vencimento: string | null; pagoEm: string | null;
  forma: string | null; link: string | null; assinatura: string | null; referencia: string | null; apagado: boolean;
};
const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const dia = (v: unknown) => { const s = texto(v); return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; };
/** O que a cobrança do JOE usa de um pagamento do Asaas (da API ou de dentro de um aviso). */
export function pagamentoDoAsaas(c: unknown): PagamentoDoAsaas | null {
  const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
  const id = texto(o.id);
  if (!id || !/^[A-Za-z0-9_\-]{3,80}$/.test(id)) return null;
  const valor = Number(o.value ?? 0);
  const liquido = o.netValue === undefined || o.netValue === null ? null : Number(o.netValue);
  const forma = texto(o.billingType);
  return {
    id, status: String(o.status ?? "").toUpperCase(), valor: Number.isFinite(valor) ? valor : 0,
    liquido: liquido !== null && Number.isFinite(liquido) ? liquido : null,
    vencimento: dia(o.dueDate), pagoEm: dia(o.paymentDate) ?? dia(o.clientPaymentDate) ?? dia(o.confirmedDate),
    forma: forma && forma !== "UNDEFINED" ? forma : null, link: texto(o.invoiceUrl), assinatura: texto(o.subscription),
    referencia: texto(o.externalReference), apagado: o.deleted === true,
  };
}

export type Situacao = "aguardando" | "paga" | "vencida" | "estornada" | "cancelada";
const PAGOS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);
const ESTORNOS = new Set(["REFUNDED", "PARTIALLY_REFUNDED", "REFUND_REQUESTED", "REFUND_IN_PROGRESS", "CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE", "AWAITING_CHARGEBACK_REVERSAL"]);
/** Do status do Asaas para a situação que a tela mostra. */
export function situacaoDoPagamento(status: string, apagado = false): Situacao {
  if (apagado) return "cancelada";
  if (PAGOS.has(status)) return "paga";
  if (ESTORNOS.has(status)) return "estornada";
  if (status === "OVERDUE" || status === "DUNNING_REQUESTED" || status === "DUNNING_RECEIVED") return "vencida";
  return "aguardando"; // PENDING, AWAITING_RISK_ANALYSIS...
}
export const FORMAS: Record<string, string> = { PIX: "Pix", BOLETO: "boleto", CREDIT_CARD: "cartão de crédito", DEBIT_CARD: "cartão de débito", TRANSFER: "transferência", DEPOSIT: "depósito" };
export const nomeDaForma = (f: string | null | undefined): string | null => (f ? FORMAS[f] ?? f.toLowerCase() : null);
/** A taxa do Asaas (o que ele ficou), em centavos: valor − líquido; 0 se não veio. */
export function taxaEmCentavos(valor: number, liquido: number | null): number {
  if (liquido === null || !(liquido >= 0) || liquido > valor) return 0;
  return Math.round(valor * 100) - Math.round(liquido * 100);
}

/**
 * A situação de uma cobrança mensal (uma assinatura): a do pagamento em aberto
 * mais antigo; sem pagamento em aberto, a do último. Na única, a do pagamento.
 */
export function resumoDaCobranca(pagamentos: { situacao: Situacao; vencimento: string | null; link: string | null }[]): { situacao: Situacao | null; vencimento: string | null; link: string | null; pagas: number } {
  const pagas = pagamentos.filter((p) => p.situacao === "paga").length;
  const porData = [...pagamentos].sort((a, b) => String(a.vencimento ?? "").localeCompare(String(b.vencimento ?? "")));
  const aberto = porData.find((p) => p.situacao === "aguardando" || p.situacao === "vencida");
  const alvo = aberto ?? porData[porData.length - 1];
  return alvo ? { situacao: alvo.situacao, vencimento: alvo.vencimento, link: alvo.link, pagas } : { situacao: null, vencimento: null, link: null, pagas };
}

// ── A ligação com a proposta ────────────────────────────────────────────────
export const referenciaDaProposta = (id: number) => `joe-proposta-${id}`;
export function propostaDaReferencia(v: unknown): number | null {
  const m = String(v ?? "").match(/^joe-proposta-(\d{1,10})$/);
  return m ? Number(m[1]) : null;
}

// ── O que vai para o cliente ────────────────────────────────────────────────
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const dataBr = (iso: string | null | undefined) => { const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
export function mensagemDoLink(o: { nome: string | null; titulo: string; contrato: boolean; valor: number; vencimento: string | null; link: string; empresa: string | null; mensal: boolean }): string {
  const primeiro = String(o.nome ?? "").trim().split(/\s+/)[0] || "";
  const doc = o.contrato ? "o contrato" : "a proposta";
  const vence = o.vencimento ? ` (vence em ${dataBr(o.vencimento)})` : "";
  const corpo = o.mensal
    ? `A assinatura mensal é de ${reais(o.valor)}. A primeira fatura${vence} pode ser paga por Pix, boleto ou cartão neste link:`
    : `O pagamento de ${reais(o.valor)}${vence} pode ser feito por Pix, boleto ou cartão neste link:`;
  return `Olá${primeiro ? `, ${primeiro}` : ""}! Obrigado por aceitar ${doc} "${o.titulo}". ${corpo}\n${o.link}${o.empresa ? `\n\n${o.empresa}` : ""}`;
}
export function descricaoDaCobranca(o: { titulo: string; contrato: boolean; empresa: string | null; id: number }): string {
  return `${o.contrato ? "Contrato" : "Proposta"} #${o.id} — ${o.titulo}${o.empresa ? ` (${o.empresa})` : ""}`.slice(0, 480);
}
