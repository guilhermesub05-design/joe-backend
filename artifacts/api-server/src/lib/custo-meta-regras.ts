// Issue #17: o custo da Meta (WhatsApp oficial) é sempre REPASSADO, transparente: a Meta cobra direto na conta
// Meta da empresa, sem margem do JOE, e o JOE mostra a estimativa ANTES de ativar.
// As tarifas são as de referência do Brasil (cobrança por mensagem, em reais), conferidas em dez/2026 em
// tabelas que citam o rate card da Meta de 01/10/2026; a Meta pode mudar: a tela sempre diz "estimativa".
// Puro, sem banco.
export type TarifasMeta = { marketing: number; utilidade: number; autenticacao: number; servico: number; servicoGratisPorMes: number };
export const TARIFAS_META_PADRAO: TarifasMeta = { marketing: 0.3217, utilidade: 0.035, autenticacao: 0.035, servico: 0.035, servicoGratisPorMes: 1000 };

export type Volume = { marketing: number; utilidade: number; autenticacao: number; servico: number };
const n = (v: unknown) => { const x = typeof v === "string" ? Number(v.replace(",", ".")) : v; return typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.min(Math.floor(x), 10_000_000) : 0; };
export function lerVolume(v: Record<string, unknown>): Volume {
  return { marketing: n(v.marketing), utilidade: n(v.utilidade), autenticacao: n(v.autenticacao), servico: n(v.servico) };
}

export function estimativaMeta(vol: Volume, t: TarifasMeta = TARIFAS_META_PADRAO) {
  const servicoCobrado = Math.max(0, vol.servico - t.servicoGratisPorMes);
  const linhas = [
    { tipo: "marketing", nome: "Marketing (campanhas e ofertas)", mensagens: vol.marketing, tarifa: t.marketing, total: vol.marketing * t.marketing },
    { tipo: "utilidade", nome: "Utilidade (confirmações, lembretes)", mensagens: vol.utilidade, tarifa: t.utilidade, total: vol.utilidade * t.utilidade },
    { tipo: "autenticacao", nome: "Autenticação (códigos)", mensagens: vol.autenticacao, tarifa: t.autenticacao, total: vol.autenticacao * t.autenticacao },
    { tipo: "servico", nome: `Atendimento (as primeiras ${t.servicoGratisPorMes.toLocaleString("pt-BR")} no mês são grátis)`, mensagens: vol.servico, tarifa: t.servico, total: servicoCobrado * t.servico },
  ].map((l) => ({ ...l, total: Math.round(l.total * 100) / 100 }));
  return { linhas, total_mes: Math.round(linhas.reduce((s, l) => s + l.total, 0) * 100) / 100, repasse: "A Meta cobra direto na conta Meta da sua empresa, sem margem do JOE.", estimativa: true };
}
