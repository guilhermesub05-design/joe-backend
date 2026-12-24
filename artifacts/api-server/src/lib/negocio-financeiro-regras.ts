// ─────────────────────────────────────────────────────────────────────────────
// As fontes automáticas do Financeiro (melhorias-72), as regras puras:
//  · o negócio ganho no Kanban vira a receita dele (a receber ou já recebida), uma por negócio — a chave
//    "negocio:<id>" é única por empresa (fin_lancamentos_chave_uq); ao sair do Ganho, a pendente sai;
//  · as mensalidades e as recargas de IA que os clientes pagam ao JOE viram receita na empresa da plataforma;
//  · a recarga de IA paga por uma empresa vira despesa paga no Financeiro dela.
// ─────────────────────────────────────────────────────────────────────────────
import { lerCentavos } from "./precificacao-regras.ts";
import { lerData, somarDias, MAX_DESCRICAO, type Lido } from "./financeiro-regras.ts";

const ok = <T>(valor: T): Lido<T> => ({ ok: true, valor });
const erro = <T = never>(mensagem: string): Lido<T> => ({ ok: false, erro: mensagem });

// ── O negócio ganho ─────────────────────────────────────────────────────────
export const FORMAS = { pix: "Pix", cartao: "Cartão", boleto: "Boleto", transferencia: "Transferência", dinheiro: "Dinheiro", outra: "Outra forma" } as const;
export type Forma = keyof typeof FORMAS;
export const CATEGORIA_DO_GANHO = "Vendas";
export const chaveDoNegocio = (leadId: number): string => `negocio:${leadId}`;
export const SO_FINANCEIRO_RECEBE = "Quem confirma o dinheiro recebido é quem opera o Financeiro: lance como “A receber”.";

export type Ganho = { valor: number; recebido: boolean; data: string; forma: Forma };

/**
 * O que a janela de "Negócio ganho" manda: o valor fechado, recebido agora ou a receber (com a data) e a forma.
 * Só quem opera o Financeiro lança como recebido (o vendedor lança a receber; o financeiro confirma o dinheiro).
 */
export function lerGanho(b: Record<string, unknown>, hoje: string, podeReceber: boolean): Lido<Ganho> {
  const valor = lerCentavos(b.valor);
  if (valor === null || Number.isNaN(valor) || valor <= 0) return erro("Informe o valor fechado (maior que zero).");
  const situacao = String(b.situacao ?? "a_receber");
  if (situacao !== "recebido" && situacao !== "a_receber") return erro("Escolha: recebido agora ou a receber.");
  const recebido = situacao === "recebido";
  if (recebido && !podeReceber) return erro(SO_FINANCEIRO_RECEBE);
  const d = lerData(b.data, recebido ? "Data do recebimento" : "Vencimento");
  if (!d.ok) return erro(d.erro);
  const data = d.valor ?? hoje;
  if (recebido && data > hoje) return erro("A data do recebimento não pode ser depois de hoje.");
  if (!recebido && data > somarDias(hoje, 3653)) return erro("O vencimento fica no máximo dez anos à frente.");
  const f = String(b.forma ?? "pix");
  if (!Object.prototype.hasOwnProperty.call(FORMAS, f)) return erro("Escolha a forma de pagamento.");
  return ok({ valor, recebido, data, forma: f as Forma });
}

export function descricaoDoGanho(empresa: string, forma: Forma): string {
  return `Negócio ganho: ${String(empresa ?? "").replace(/\s+/g, " ").trim() || "cliente"} (${FORMAS[forma]})`.slice(0, MAX_DESCRICAO);
}

// ── O que os clientes pagam ao JOE (a receita da plataforma) e a recarga na empresa ──
/** As cobranças do Asaas que já são dinheiro (confirmado ou recebido). */
export const PAGAS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH", "DUNNING_RECEIVED"]);
export const chaveDaMensalidade = (pagamento: string): string => `plataforma:asaas:${pagamento}`;
export const chaveDaRecargaNaPlataforma = (recarga: number): string => `plataforma:ia-recarga:${recarga}`;
export const chaveDaRecargaNaEmpresa = (recarga: number): string => `ia-recarga:${recarga}`;
export const CATEGORIA_MENSALIDADES = "Assinaturas do JOE";
export const CATEGORIA_RECARGAS = "Recargas de IA";
export const CATEGORIA_CREDITOS_DE_IA = "Créditos de IA";

export type CobrancaDoAsaas = { id: string; status: string; value: number; paymentDate?: string | null; clientPaymentDate?: string | null; deleted?: boolean };
export type CobrancaPaga = { id: string; valor: number; data: string };
/** As mensalidades pagas de uma assinatura: o valor bruto em centavos e o dia do pagamento (nunca depois de hoje). */
export function mensalidadesPagas(cobrancas: readonly CobrancaDoAsaas[], hoje: string): CobrancaPaga[] {
  return cobrancas
    .filter((c) => !c.deleted && PAGAS.has(c.status) && Number.isFinite(c.value) && c.value > 0)
    .map((c) => {
      const d = /^\d{4}-\d{2}-\d{2}/.exec(c.paymentDate ?? c.clientPaymentDate ?? "")?.[0] ?? hoje;
      return { id: c.id, valor: Math.round(c.value * 100), data: d > hoje ? hoje : d };
    });
}
const limpa = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
export function descricaoDaMensalidade(empresa: string, plano: string, data: string): string {
  return `Mensalidade do JOE — ${limpa(empresa) || "empresa"} (${limpa(plano)}) · ${data.slice(5, 7)}/${data.slice(0, 4)}`.slice(0, MAX_DESCRICAO);
}
export function descricaoDaRecargaNaPlataforma(empresa: string, tokens: string): string {
  return `Recarga de créditos de IA — ${limpa(empresa) || "empresa"} (${tokens} de tokens)`.slice(0, MAX_DESCRICAO);
}
export function descricaoDaRecargaNaEmpresa(tokens: string): string {
  return `Recarga de créditos de IA do JOE (${tokens} de tokens)`.slice(0, MAX_DESCRICAO);
}
