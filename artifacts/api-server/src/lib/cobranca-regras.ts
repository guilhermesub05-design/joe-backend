// ─────────────────────────────────────────────────────────────────────────────
// Cobrança automática ligada à licença — as regras, puras
//
// Até aqui, "Assinar" abria um chamado no Suporte e alguém ativava o plano à
// mão; quem atrasava continuava usando até alguém notar e suspender. Agora a
// assinatura é cobrada pelo Asaas (boleto, PIX ou cartão, à escolha de quem
// paga) e a licença acompanha sozinha:
//
//   · pagou      → o plano contratado vale (e uma suspensão por falta de
//                  pagamento é desfeita na hora);
//   · venceu     → aviso para a gestão, com o link de pagamento, durante a
//                  carência (10 dias);
//   · passou da carência sem pagar → a empresa é suspensa — sem apagar nada,
//                  como toda suspensão do JOE;
//   · cancelou   → o plano pago vale até o fim do período já pago; depois, o
//                  Gratuito (não suspende: o Gratuito continua funcionando).
//
// Uma suspensão feita à mão pelo Master Admin, por outro motivo, NUNCA é
// desfeita por um pagamento: só se desfaz o que a cobrança fez.
//
// O AVISO É O GATILHO; A VERDADE VEM DO ASAAS. Cada aviso (webhook) faz o JOE
// buscar as cobranças da assinatura no Asaas e recalcular o estado a partir
// delas (estadoPelasCobrancas). Contar evento por evento quebra no mundo real:
// avisos chegam fora de ordem, repetidos ou nunca chegam (webhook mal
// configurado), e duas faturas vencidas pagas pela metade deixariam a conta
// "em dia" devendo um mês. A varredura confere de novo, a cada 30 minutos, as
// assinaturas que esperam notícia — então, mesmo sem aviso nenhum, o pagamento
// é reconhecido.
//
// Sem banco e sem rede: o que cada evento do Asaas significa e o que cada
// assinatura pede, num instante, testados em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * O preço mensal de cada plano pago, em reais — o mesmo dos cards da tela de Planos.
 * melhorias-51: Standard R$ 99, Pro R$ 197, o Business (o Pro com 5 mi de tokens) e o
 * Personalizado (R$ 49 de base: o Gratuito com até 5 vendedores, mais os módulos).
 */
// melhorias-54: o Ultra (R$ 499, o valor antigo do Pro) entra no alto da escada, com o que o Business tinha.
export const PLANOS_PAGOS = ["standard", "pro", "business", "ultra", "personalizado"] as const;
export type PlanoPago = (typeof PLANOS_PAGOS)[number];
/** melhorias-101: os preços de saída; o Master Admin muda à mão no Command Center (lib/planos-config-regras.ts). */
// Issue #17 (tabela 2027): Essencial (chave "pro") R$ 397, Pro ("business") R$ 697, Scale ("ultra") R$ 1.197 e
// o Personalizado com base de R$ 249 (até 5 usuários) mais os módulos, com piso de R$ 347. O Standard fica só
// para quem já estava nele (fora da vitrine).
// Reformulação PME (#17, 26/12/2026): Standard R$ 99, Essencial R$ 297, Pro R$ 497, Scale R$ 897; o Personalizado não muda.
export const PRECO_MENSAL_PADRAO: Readonly<Record<PlanoPago, number>> = { standard: 99, pro: 297, business: 497, ultra: 897, personalizado: 249 };
/** Os preços EM VIGOR (o mesmo objeto sempre: quem importou lê o valor de agora). */
export const PRECO_MENSAL: Record<PlanoPago, number> = { ...PRECO_MENSAL_PADRAO };
export const NOME_DO_PLANO: Record<PlanoPago, string> = { standard: "Standard", pro: "Essencial", business: "Pro", ultra: "Scale", personalizado: "Personalizado" };
/** Issue #17: o que se assina hoje (a vitrine, o seletor e a tela de Planos). O Standard e o Gratuito ficam só para quem já está neles. */
// Reformulação PME (#17): o Standard volta à venda.
export const PLANOS_NA_VITRINE: readonly PlanoPago[] = ["standard", "pro", "business", "ultra", "personalizado"];
export function estaNaVitrine(p: unknown): p is PlanoPago {
  return typeof p === "string" && (PLANOS_NA_VITRINE as readonly string[]).includes(p);
}
export function ehPlanoPago(v: unknown): v is PlanoPago {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PRECO_MENSAL, v);
}
/** Os preços de antes da melhorias-51: quem assinava a esse preço passa ao novo na próxima cobrança. */
export const PRECO_ANTIGO: Readonly<Partial<Record<PlanoPago, number>>> = { standard: 199, pro: 499 };
/** O Enterprise não se assina pela tela: é a partir deste valor, combinado com a equipe do JOE. */
// Revisão do PR #19: o Enterprise é sob medida ACIMA do Scale (nunca mais barato que ele).
export const ENTERPRISE_A_PARTIR_DE_PADRAO = 1497;
export let ENTERPRISE_A_PARTIR_DE = ENTERPRISE_A_PARTIR_DE_PADRAO;

/**
 * O plano da LICENÇA (o que as travas olham). O Personalizado é o Gratuito por
 * baixo: os módulos, os 5 lugares e os tokens do pacote vêm da assinatura
 * (lib/licenca-sob-medida.ts), não de um degrau novo na escada dos planos.
 */
export function planoDaLicenca(p: string): string {
  return p === "personalizado" ? "free" : p;
}

// ── O Personalizado: a base e os módulos ───────────────────────────────────
export const VENDEDORES_DO_PERSONALIZADO = 5;
/**
 * melhorias-54: o Personalizado vende CADA funcionalidade em separado (a tabela
 * de marcação da tela de Planos). A chave de um item é a do recurso da matriz
 * ("dashboard", "financeiro"...) ou "ia" (o Pacote de IA, que se leva em
 * quantidade). O Master Admin muda os preços no Command Center
 * (lib/planos-config.ts); sem preço, o item não é vendido avulso.
 */
export type Modulo = string;
export type DefinicaoDoModulo = {
  nome: string; preco: number; detalhe: string;
  /** As funcionalidades da matriz que o item abre (chaves de RECURSOS). */
  recursos: readonly string[];
  /** Tokens de IA por mês, por unidade. */
  tokens?: number;
  /** Quantas unidades dá para levar (1 = liga/desliga). */
  maximo: number;
};
/** Os nomes da melhorias-51, que as assinaturas de antes ainda guardam. */
export const ALIASES_DOS_MODULOS: Readonly<Record<string, string>> = { precificacao: "produtos", agente: "funil" };
/** O que um item precisa para funcionar (vem junto e é cobrado junto). */
export const REQUISITO_DO_MODULO: Readonly<Record<string, string>> = { contratos: "propostas", copilot_vivo: "copilot", governanca: "financeiro" };
/** Um item que já inclui outro: o incluído não é cobrado de novo. */
export const INCLUI_O_MODULO: Readonly<Record<string, readonly string[]>> = { funil: ["whatsapp"] };

const item = (nome: string, preco: number, detalhe: string, recursos: readonly string[], extra: Partial<DefinicaoDoModulo> = {}): DefinicaoDoModulo =>
  ({ nome, preco, detalhe, recursos, maximo: 1, ...extra });
/**
 * O catálogo padrão (os preços sugeridos; o Command Center muda). Montar só com
 * os avulsos o que um plano tem sai mais caro que o plano — de propósito.
 */
export const MODULOS_PADRAO: Readonly<Record<Modulo, DefinicaoDoModulo>> = {
  contatos: item("Contatos", 15, "A base de clientes e contatos da empresa", ["contatos"]),
  // Reformulação PME (#17): no Personalizado nada muda — a Equipe continua com as Comissões, e Propostas e Contratos com o aceite online.
  team: item("Equipe", 15, "Metas e comissões do time", ["team", "comissoes"]),
  caixa: item("E-mail", 15, "A caixa de e-mail conectada ao JOE", ["caixa"]),
  ranking: item("Ranking & Prêmios", 9, "O placar entre os vendedores, com prêmios", ["ranking"]),
  dashboard: item("Dashboard de vendas", 19, "As metas e os números do dia em tempo real", ["dashboard"]),
  prospeccao: item("Prospecção na rua", 29, "O mapa, o CNPJ automático e o contato anotado por voz", ["prospeccao"]),
  propostas: item("Propostas", 19, "Montar e enviar propostas comerciais", ["propostas", "portais"]),
  contratos: item("Contratos com assinatura", 19, "Gerar contratos para o cliente assinar (inclui as Propostas)", ["contratos", "portais"]),
  produtos: item("Precificação Dinâmica", 49, "Catálogo de produtos e serviços com o preço e a margem calculados", ["produtos"]),
  whatsapp: item("Disparo por WhatsApp", 29, "Conversar com os clientes pelo WhatsApp da empresa", ["whatsapp"]),
  funil: item("Agente WhatsApp", 79, "O JOE conversa com o lead no WhatsApp e passa para o vendedor (inclui o Disparo por WhatsApp; a IA sai pela conta de IA da empresa)", ["funil", "whatsapp"]),
  chat: item("Chat da equipe (War Room)", 9, "As conversas da equipe, em tempo real", ["chat"]),
  integracoes: item("Integração HubSpot", 19, "HubSpot, Power BI e o registro de auditoria da conta", ["integracoes"]),
  analytics_bi: item("Analytics BI", 29, "CAC, LTV, ROI e Win Rate", ["analytics_bi"]),
  copilot: item("JOE Copilot", 29, "A análise das reuniões com o próximo passo (a IA sai pela conta de IA da empresa)", ["copilot"]),
  copilot_vivo: item("Copilot ao vivo", 39, "Alertas durante a reunião (inclui o JOE Copilot)", ["copilot_vivo"]),
  b2bai: item("Módulo JOE AI", 39, "O agente que lê o funil e executa tarefas junto com a pessoa", ["b2bai"]),
  financeiro: item("Hub Financeiro", 49, "Fluxo de caixa, split com parceiros e contas a pagar e a receber", ["financeiro"]),
  governanca: item("Histórico do caixa (Governança)", 19, "Tudo o que mexeu no caixa, sem poder apagar (inclui o Financeiro)", ["governanca"]),
  marketing: item("Marketing & Tráfego", 29, "Campanhas, CPL, CAC e os leads de cada anúncio", ["marketing"]),
  cs: item("Implantação (CS)", 29, "O onboarding dos clientes novos, com health score", ["cs"]),
  carteira: item("Carteira (Farming)", 29, "MRR, renovações e o Radar de Upsell & Churn da IA", ["carteira"]),
  // melhorias-82: preço sugerido; o Command Center muda.
  marca_propria: item("Marca própria (White-Label)", 197, "A sua logo, as suas cores e o nome do seu agente de IA no app e nos PDFs", ["marca_propria"]),
  ia: item("Pacote de IA", 30, "1 mi de tokens de IA por mês, por pacote", [], { tokens: 1_000_000, maximo: 10 }),
};
/**
 * melhorias-101: o JOE não vende tokens — o Pacote de IA saiu do que se vende (a IA de cada empresa sai pela
 * conta de IA dela). Fica no catálogo de cima só para ler o que uma assinatura antiga guarda.
 */
export const MODULOS_A_VENDA_PADRAO: Readonly<Record<Modulo, DefinicaoDoModulo>> =
  Object.fromEntries(Object.entries(MODULOS_PADRAO).filter(([k]) => k !== "ia"));
/** O catálogo EM VIGOR: o do Command Center (lib/planos-config.ts põe aqui), ou o padrão. */
let modulosVigentes: Readonly<Record<Modulo, DefinicaoDoModulo>> = MODULOS_A_VENDA_PADRAO;
export function definirModulosVigentes(c: Readonly<Record<Modulo, DefinicaoDoModulo>> | null): void { modulosVigentes = c ?? MODULOS_A_VENDA_PADRAO; }
/** O catálogo que vale agora (só os itens com preço; o Pacote de IA por último). */
export function catalogoDosModulos(): Readonly<Record<Modulo, DefinicaoDoModulo>> { return modulosVigentes; }
/** A ordem da tabela: a do catálogo, com o Pacote de IA no fim. */
export function ordemDosModulos(): Modulo[] {
  const ks = Object.keys(modulosVigentes);
  return [...ks.filter((k) => k !== "ia"), ...ks.filter((k) => k === "ia")];
}
export type Modulos = Partial<Record<Modulo, number>>;

/**
 * Os itens pedidos: os nomes antigos viram os novos, quantidades inteiras dentro
 * do máximo, o requisito entra junto e o incluído sai. `estrito` (um pedido
 * novo): item fora do catálogo é pedido inválido (null). Sem `estrito` (o que
 * uma assinatura já guarda): o item que saiu do catálogo continua valendo —
 * a empresa pagou por ele.
 */
export function lerModulos(v: unknown, estrito = true): Modulos | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const saida: Modulos = {};
  for (const [bruto, x] of Object.entries(v as Record<string, unknown>)) {
    const k = ALIASES_DOS_MODULOS[bruto] ?? bruto;
    const def = modulosVigentes[k];
    if (!def && (estrito || !/^[a-z_]{2,40}$/.test(k))) { if (estrito) return null; continue; }
    const n = typeof x === "boolean" ? (x ? 1 : 0) : typeof x === "string" ? Number(x.trim()) : x;
    const maximo = def ? def.maximo : (k === "ia" ? 10 : 1);
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > maximo) { if (estrito) return null; continue; }
    if (n > 0) saida[k] = Math.max(saida[k] ?? 0, n);
  }
  for (const k of Object.keys(saida)) {
    const req = REQUISITO_DO_MODULO[k];
    if (req && !saida[req]) saida[req] = 1;
  }
  for (const k of Object.keys(saida)) for (const inc of INCLUI_O_MODULO[k] ?? []) delete saida[inc];
  return saida;
}
const chave = (k: string) => ALIASES_DOS_MODULOS[k] ?? k;
/** O valor mensal dos itens (o que saiu do catálogo não é cobrado de novo numa troca). */
export function valorDosModulos(m: Modulos): number {
  return Object.entries(m).reduce((s, [k, n]) => s + (n ?? 0) * (modulosVigentes[chave(k)]?.preco ?? 0), 0);
}
/** Os tokens por mês que os itens trazem (o Pacote de IA). */
export function tokensDosModulos(m: Modulos): number {
  return Object.entries(m).reduce((s, [k, n]) => s + (n ?? 0) * (modulosVigentes[chave(k)]?.tokens ?? (k === "ia" ? 1_000_000 : 0)), 0);
}
/** As funcionalidades que os itens abrem (o item fora do catálogo abre o recurso de mesmo nome). */
export function recursosDosModulos(m: Modulos): string[] {
  return [...new Set(Object.keys(m).filter((k) => (m[k] ?? 0) > 0 && k !== "ia").map(chave).flatMap((k) => {
    const def = modulosVigentes[k];
    return def ? [...def.recursos, ...(INCLUI_O_MODULO[k] ?? [])] : [k];
  }))];
}
/** "Precificação Dinâmica + 2 pacotes de IA" — para a fatura, a auditoria e a tela. */
export function textoDosModulos(m: Modulos): string {
  const ks = Object.keys(m).filter((k) => (m[k] ?? 0) > 0);
  const ordem = ordemDosModulos();
  const pos = (k: string) => { const i = ordem.indexOf(chave(k)); return i < 0 ? 999 : i; };
  ks.sort((a, b) => pos(a) - pos(b));
  return ks.map((k) => {
    const n = m[k]!;
    return k === "ia" ? `${n} ${n === 1 ? "pacote de IA" : "pacotes de IA"}` : (modulosVigentes[chave(k)]?.nome ?? k);
  }).join(" + ");
}

export const CARENCIA_DIAS_PADRAO = 10;
export const STATUS_ASSINATURA = ["pendente", "ativa", "atrasada", "cancelada"] as const;
export type StatusAssinatura = (typeof STATUS_ASSINATURA)[number];

const DIA = 86_400_000;
const BRT = 3 * 3_600_000;

/** A data de hoje em Brasília, no formato do Asaas (AAAA-MM-DD). */
export function hojeEmBrasilia(agora: Date): string {
  return new Date(agora.getTime() - BRT).toISOString().slice(0, 10);
}
/** "2026-10-15" → 15/10/2026 (para a tela e o e-mail). */
export function dataBr(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const s = typeof iso === "string" ? iso.slice(0, 10) : new Date(iso.getTime() - BRT).toISOString().slice(0, 10);
  const [a, m, d] = s.split("-");
  return a && m && d ? `${d}/${m}/${a}` : "";
}
/** Uma data AAAA-MM-DD do Asaas (vencimento) como instante: meio-dia de Brasília. */
export function instanteDaData(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T15:00:00.000Z`);
}
/**
 * Quantas viradas de dia (no calendário de Brasília) de `de` até `ate`. É o
 * "faltam N dias" que a pessoa espera ler: de sábado, 03/10, até o dia 10/10
 * faltam 7 — de manhã ou de noite. (A conta pelas horas exatas dava 8 antes do
 * meio-dia e 7 depois, para a mesma data de suspensão.)
 */
export function diasDeCalendario(de: Date, ate: Date): number {
  return Math.round((Date.parse(`${hojeEmBrasilia(ate)}T00:00:00Z`) - Date.parse(`${hojeEmBrasilia(de)}T00:00:00Z`)) / DIA);
}

// ── CPF e CNPJ ────────────────────────────────────────────────────────────
function dvCpf(d: number[]): boolean {
  if (d.length !== 11 || d.every((x) => x === d[0])) return false;
  for (const n of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += d[i]! * (n + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== d[n]) return false;
  }
  return true;
}
function dvCnpj(d: number[]): boolean {
  if (d.length !== 14 || d.every((x) => x === d[0])) return false;
  const pesos = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  for (const n of [12, 13]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += d[i]! * pesos[i + 13 - n]!;
    const r = soma % 11;
    const dv = r < 2 ? 0 : 11 - r;
    if (dv !== d[n]) return false;
  }
  return true;
}
/** CPF ou CNPJ com os dígitos verificadores conferidos (pontuação é ignorada). */
export function documentoValido(doc: unknown): { tipo: "cpf" | "cnpj"; digitos: string } | null {
  const digitos = String(doc ?? "").replace(/\D/g, "");
  const d = [...digitos].map(Number);
  if (digitos.length === 11 && dvCpf(d)) return { tipo: "cpf", digitos };
  if (digitos.length === 14 && dvCnpj(d)) return { tipo: "cnpj", digitos };
  return null;
}

// ── O que cada evento do Asaas faz ────────────────────────────────────────
// https://docs.asaas.com/docs/webhook-para-cobrancas — o pagamento chega em
// `payment`, com `subscription` quando a cobrança é de uma assinatura.
export type PagamentoDoEvento = {
  id?: string; subscription?: string; status?: string; value?: number; dueDate?: string;
  paymentDate?: string | null; clientPaymentDate?: string | null; invoiceUrl?: string | null;
};
export type EfeitoDoEvento =
  | { acao: "pago"; pagamento: string; vencimento: string | null; pagoEm: string | null }
  | { acao: "vencido"; pagamento: string; vencimento: string | null }
  | { acao: "estornado"; pagamento: string }
  | { acao: "nova_cobranca"; pagamento: string; vencimento: string | null; link: string | null }
  /** Outro evento de cobrança (excluída, análise de risco, cartão recusado...): conferir no Asaas. */
  | { acao: "conferir"; pagamento: string }
  | { acao: "cancelada" }
  | { acao: "ignorar"; motivo: string };

const PAGO = new Set(["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_DUNNING_RECEIVED"]);
const VENCIDO = new Set(["PAYMENT_OVERDUE", "PAYMENT_DUNNING_REQUESTED"]);
const ESTORNADO = new Set([
  "PAYMENT_REFUNDED", "PAYMENT_PARTIALLY_REFUNDED", "PAYMENT_REFUND_IN_PROGRESS", "PAYMENT_CHARGEBACK_REQUESTED",
  "PAYMENT_CHARGEBACK_DISPUTE", "PAYMENT_AWAITING_CHARGEBACK_REVERSAL", "PAYMENT_RECEIVED_IN_CASH_UNDONE",
]);
const NOVA = new Set(["PAYMENT_CREATED", "PAYMENT_UPDATED", "PAYMENT_RESTORED"]);
const ASSINATURA_ENCERRADA = new Set(["SUBSCRIPTION_DELETED", "SUBSCRIPTION_INACTIVATED"]);
// Só avisam que alguém olhou o boleto ou a página de pagamento: nada muda.
const SO_VISUALIZACAO = /_VIEWED$/;

/** A assinatura (sub_...) a que o evento se refere, se houver. */
export function assinaturaDoEvento(e: { payment?: PagamentoDoEvento; subscription?: { id?: string } }): string | null {
  return e.payment?.subscription || e.subscription?.id || null;
}

export function efeitoDoEvento(e: { event?: string; payment?: PagamentoDoEvento; subscription?: { id?: string } }): EfeitoDoEvento {
  const tipo = String(e.event ?? "");
  if (ASSINATURA_ENCERRADA.has(tipo)) return { acao: "cancelada" };
  const p = e.payment;
  if (!p?.id) return { acao: "ignorar", motivo: `evento sem cobrança (${tipo || "sem nome"})` };
  if (!p.subscription) return { acao: "ignorar", motivo: "cobrança avulsa, fora de assinatura" };
  if (PAGO.has(tipo)) return { acao: "pago", pagamento: p.id, vencimento: p.dueDate ?? null, pagoEm: p.clientPaymentDate ?? p.paymentDate ?? null };
  if (VENCIDO.has(tipo)) return { acao: "vencido", pagamento: p.id, vencimento: p.dueDate ?? null };
  if (ESTORNADO.has(tipo)) return { acao: "estornado", pagamento: p.id };
  if (NOVA.has(tipo)) return { acao: "nova_cobranca", pagamento: p.id, vencimento: p.dueDate ?? null, link: p.invoiceUrl ?? null };
  if (tipo.startsWith("PAYMENT_") && !SO_VISUALIZACAO.test(tipo)) return { acao: "conferir", pagamento: p.id };
  return { acao: "ignorar", motivo: `evento sem efeito na licença (${tipo})` };
}

// ── O estado pela fonte: as cobranças da assinatura no Asaas ───────────────
export type CobrancaDaFonte = {
  id: string; status: string; dueDate: string; value: number; invoiceUrl: string | null;
  paymentDate?: string | null; clientPaymentDate?: string | null; deleted?: boolean;
};
// Os status de cobrança do Asaas (docs.asaas.com, "Listar cobranças").
export const PAGA: ReadonlySet<string> = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH", "DUNNING_RECEIVED"]);
const VENCIDA = new Set(["OVERDUE", "DUNNING_REQUESTED"]);
/** Quem pagou pediu o dinheiro de volta ao banco (chargeback): conta como não pago. */
const CONTESTADA = new Set(["CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE", "AWAITING_CHARGEBACK_REVERSAL"]);
const EM_ABERTO = new Set(["PENDING", "AWAITING_RISK_ANALYSIS"]);
// Estornos (REFUNDED, REFUND_REQUESTED, REFUND_IN_PROGRESS) são decisão de quem
// vende — o próprio JOE, no painel do Asaas: não contam como pagamento nem como
// atraso, e não suspendem ninguém.

/** Até onde cada cobrança andou: o aviso e a lista se completam pelo mais adiantado. */
const ANDAMENTO: Record<string, number> = {
  PENDING: 0, AWAITING_RISK_ANALYSIS: 0, OVERDUE: 1, DUNNING_REQUESTED: 2, CONFIRMED: 3, RECEIVED: 4, RECEIVED_IN_CASH: 4,
  DUNNING_RECEIVED: 4, REFUND_REQUESTED: 5, REFUND_IN_PROGRESS: 5, CHARGEBACK_REQUESTED: 5, CHARGEBACK_DISPUTE: 5,
  AWAITING_CHARGEBACK_REVERSAL: 5, REFUNDED: 6,
};
const andamento = (status: string) => ANDAMENTO[status] ?? -1;

/**
 * A lista do Asaas com a cobrança que veio no aviso. A consulta pode estar um
 * instante atrás do aviso (ou o aviso, atrasado, atrás da consulta): de cada
 * cobrança vale a versão mais adiantada — "vencida" nunca desfaz "paga".
 */
export function mesclarCobranca(lista: CobrancaDaFonte[], doAviso: CobrancaDaFonte | null | undefined): CobrancaDaFonte[] {
  if (!doAviso?.id) return lista;
  if (doAviso.deleted) return lista.filter((c) => c.id !== doAviso.id);
  const i = lista.findIndex((c) => c.id === doAviso.id);
  if (i < 0) return [...lista, doAviso];
  if (andamento(doAviso.status) <= andamento(lista[i]!.status)) return lista;
  return lista.map((c, j) => (j === i ? { ...c, ...doAviso } : c));
}

/** Nunca pagou e a primeira fatura está vencida há tanto tempo: a assinatura é cancelada no Asaas. */
export const DESISTENCIA_DIAS = 30;

export type EstadoDaAssinatura = {
  status: "pendente" | "ativa" | "atrasada";
  vencidaDesde: Date | null;
  /** Por que está atrasada: fatura vencida ou pagamento contestado. */
  motivo: "vencida" | "contestada" | null;
  /** A fatura a pagar agora: a vencida mais antiga; sem vencida, a próxima em aberto. */
  linkPagamento: string | null;
  proximoVencimento: string | null;
  ultimoPagamentoEm: Date | null;
  desistir: boolean;
};

/**
 * O estado da assinatura a partir das cobranças dela no Asaas.
 *
 *   · alguma vencida ou contestada → atrasada (se o plano já valeu alguma vez)
 *     ou ainda pendente (se nunca pagou: não há plano pago a suspender);
 *   · nenhuma em atraso e algum pagamento → ativa;
 *   · vencida desde: a vencida mais antiga — e, se já estava atrasada, a data
 *     de antes (pagar só a fatura mais velha de duas não zera a carência).
 */
export function estadoPelasCobrancas(
  cobrancas: CobrancaDaFonte[],
  atual: { status: string; vencidaDesde: Date | null; proximoVencimento: string | null },
  agora: Date,
  /** O ciclo da assinatura: sem fatura em aberto, o próximo vencimento é um ciclo depois da última paga. */
  ciclo: Ciclo = "mensal",
): EstadoDaAssinatura {
  const porVencimento = cobrancas.filter((c) => !c.deleted && /^\d{4}-\d\d-\d\d/.test(c.dueDate ?? ""))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const pagas = porVencimento.filter((c) => PAGA.has(c.status));
  const vencidas = porVencimento.filter((c) => VENCIDA.has(c.status));
  const contestadas = porVencimento.filter((c) => CONTESTADA.has(c.status));
  const abertas = porVencimento.filter((c) => EM_ABERTO.has(c.status));
  const jaValeu = atual.status === "ativa" || atual.status === "atrasada" || pagas.length > 0 || contestadas.length > 0;
  const emAtraso = vencidas.length > 0 || contestadas.length > 0;
  const status: EstadoDaAssinatura["status"] = emAtraso ? (jaValeu ? "atrasada" : "pendente") : (jaValeu ? "ativa" : "pendente");

  let vencidaDesde: Date | null = null;
  if (status === "atrasada") {
    // A contestação conta da hora em que apareceu (a fatura dela pode ser de meses atrás).
    const datas = [...vencidas.map((c) => instanteDaData(c.dueDate).getTime()), ...(contestadas.length ? [agora.getTime()] : [])];
    if (atual.status === "atrasada" && atual.vencidaDesde) datas.push(atual.vencidaDesde.getTime());
    vencidaDesde = new Date(Math.min(...datas));
  }
  const aPagar = vencidas[0] ?? abertas[0] ?? null;
  const ultimaPaga = pagas[pagas.length - 1];
  const proximoVencimento = aPagar?.dueDate.slice(0, 10) ?? (ultimaPaga ? proximoVencimentoNoCiclo(ultimaPaga.dueDate, ciclo) : atual.proximoVencimento);
  const pagamentos = pagas.map((c) => instanteDaData(c.clientPaymentDate || c.paymentDate || c.dueDate).getTime());
  const primeiraVencida = vencidas[0];
  return {
    status, vencidaDesde,
    motivo: status !== "atrasada" ? null : vencidas.length ? "vencida" : "contestada",
    linkPagamento: aPagar?.invoiceUrl ?? null,
    proximoVencimento,
    ultimoPagamentoEm: pagamentos.length ? new Date(Math.max(...pagamentos)) : null,
    desistir: status === "pendente" && !!primeiraVencida
      && agora.getTime() >= instanteDaData(primeiraVencida.dueDate).getTime() + DESISTENCIA_DIAS * DIA,
  };
}

/**
 * Cancelou: até quando vale o plano pago. Em dia, até o vencimento já pago;
 * atrasada, acaba agora; nunca paga (pendente), não há período — e o plano da
 * empresa não é da cobrança, então não muda (null).
 */
export function fimDoPeriodoPago(status: string, proximoVencimento: string | null, agora: Date): Date | null {
  if (status === "pendente") return null;
  if (status === "ativa" && proximoVencimento) {
    const fim = instanteDaData(proximoVencimento);
    return fim.getTime() > agora.getTime() ? fim : agora;
  }
  return agora;
}

/** O vencimento seguinte, um mês depois (o ciclo MONTHLY do Asaas). */
export function proximoMes(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number) as [number, number, number];
  const alvo = new Date(Date.UTC(a, m, 1)); // primeiro dia do mês seguinte
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
}
/** Um ano depois, no mesmo dia (o ciclo YEARLY do Asaas); 29/02 vira 28/02. */
export function proximoAno(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number) as [number, number, number];
  const ultimo = new Date(Date.UTC(a + 1, m, 0)).getUTCDate();
  return `${a + 1}-${String(m).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
}

// ── O anual e os vendedores avulsos (venda de licenças, item 6) ─────────────
//
// O ANUAL: 12 meses pelo preço de 10 (2 meses grátis), cobrado uma vez por ano
// pelo Asaas (cycle YEARLY) — PIX, boleto ou cartão, à escolha de quem paga,
// como o mensal.
//
// O VENDEDOR AVULSO: um lugar a mais na Equipe, além dos do plano, sem pular
// para o plano de cima. Só no plano que limita vendedores (o Standard: o Pro já
// é ilimitado, e o Gratuito não tem assinatura). Entra no valor da assinatura
// (por mês, ou 10 meses por ano no anual) e soma no limite enquanto ela vale.
//
// AS MUDANÇAS
//   · no mensal, trocar de plano e mudar os avulsos valem na hora (o valor
//     novo vem na fatura em aberto), como a troca de plano sempre foi;
//   · mudar a forma de cobrança (mensal ↔ anual) vale do próximo vencimento: o
//     período já pago segue como está e a fatura seguinte já vem no ciclo novo
//     — sem conta proporcional, sem devolução;
//   · no anual, trocar de plano ou mudar os avulsos no meio do ano pede a
//     diferença proporcional do período que falta: isso é com o Suporte.
//
// Menos avulsos do que a Equipe usa não dá: o limite de vendedores só trava a
// criação (quem já está continua trabalhando) e, sem esta regra, bastaria
// comprar lugares, cadastrar as pessoas e devolver os lugares.
export const CICLOS = ["mensal", "anual"] as const;
export type Ciclo = (typeof CICLOS)[number];
export function ehCiclo(v: unknown): v is Ciclo {
  return v === "mensal" || v === "anual";
}
/** O anual: 12 meses pelo preço de 10 (melhorias-101: o Command Center muda). */
export const MESES_PAGOS_NO_ANUAL_PADRAO = 10;
export let MESES_PAGOS_NO_ANUAL = MESES_PAGOS_NO_ANUAL_PADRAO;
/** Um vendedor a mais na Equipe, por mês (no anual, os meses pagos do anual, como o plano). */
// Issue #17: o lugar avulso é o usuário extra do Personalizado, R$ 39.
export const PRECO_VENDEDOR_AVULSO_PADRAO = 39;
export let PRECO_VENDEDOR_AVULSO = PRECO_VENDEDOR_AVULSO_PADRAO;
/** Issue #17: o Personalizado nunca sai por menos que isto por mês. */
export const PISO_DO_PERSONALIZADO_PADRAO = 347;
export let PISO_DO_PERSONALIZADO = PISO_DO_PERSONALIZADO_PADRAO;
/** Issue #17: a implantação do sistema no Personalizado (valor de tabela; o negociado fica na assinatura). */
export const IMPLANTACAO_PADRAO = 1497;
export let IMPLANTACAO = IMPLANTACAO_PADRAO;

/** melhorias-101: os preços que o Master Admin digita no Command Center (null: os de saída). */
export type PrecosDosPlanos = { mensal: Record<PlanoPago, number>; avulso: number; mesesAnual: number; enterprise?: number; piso?: number; implantacao?: number };
export function definirPrecosVigentes(p: PrecosDosPlanos | null): void {
  for (const k of PLANOS_PAGOS) PRECO_MENSAL[k] = p?.mensal[k] ?? PRECO_MENSAL_PADRAO[k];
  PRECO_VENDEDOR_AVULSO = p?.avulso ?? PRECO_VENDEDOR_AVULSO_PADRAO;
  MESES_PAGOS_NO_ANUAL = p?.mesesAnual ?? MESES_PAGOS_NO_ANUAL_PADRAO;
  ENTERPRISE_A_PARTIR_DE = p?.enterprise ?? ENTERPRISE_A_PARTIR_DE_PADRAO;
  PISO_DO_PERSONALIZADO = p?.piso ?? PISO_DO_PERSONALIZADO_PADRAO;
  IMPLANTACAO = p?.implantacao ?? IMPLANTACAO_PADRAO;
}

/**
 * Uma tabela de preços inteira (a de agora ou uma de antes): os planos, o vendedor avulso, os meses
 * pagos do anual e o preço de cada item do Personalizado. É com ela que a troca de preço sabe quem
 * assinava pelo preço de tabela (passa ao novo) e quem tem preço combinado à parte (fica).
 */
export type TabelaDePrecos = { mensal: Record<PlanoPago, number>; avulso: number; mesesAnual: number; modulos: Record<string, number>; piso?: number };
export function tabelaEmVigor(): TabelaDePrecos {
  return {
    mensal: { ...PRECO_MENSAL }, avulso: PRECO_VENDEDOR_AVULSO, mesesAnual: MESES_PAGOS_NO_ANUAL, piso: PISO_DO_PERSONALIZADO,
    modulos: Object.fromEntries(Object.entries(modulosVigentes).map(([k, d]) => [k, d.preco])),
  };
}
export function mesmaTabela(a: TabelaDePrecos, b: TabelaDePrecos): boolean {
  const chaves = (o: Record<string, number>) => Object.keys(o).filter((k) => (o[k] ?? 0) > 0).sort().join(",");
  return PLANOS_PAGOS.every((k) => a.mensal[k] === b.mensal[k]) && a.avulso === b.avulso && a.mesesAnual === b.mesesAnual
    && chaves(a.modulos) === chaves(b.modulos) && Object.keys(a.modulos).every((k) => (a.modulos[k] ?? 0) === (b.modulos[k] ?? 0));
}
const centavos = (v: number) => Math.round(v * 100) / 100;
export const AVULSOS_NO_MAXIMO = 200;
/** Os planos que vendem lugar avulso: os que limitam vendedores (um teste confere com as cotas). */
// Issue #17: só o Personalizado vende usuário extra; nos planos fechados, mais gente é o plano de cima.
export const PLANOS_COM_AVULSOS: readonly PlanoPago[] = ["personalizado"];
export function vendeAvulsos(plano: unknown): boolean {
  return ehPlanoPago(plano) && PLANOS_COM_AVULSOS.includes(plano);
}

/** O preço de um item (o plano ou um lugar avulso) no ciclo. */
export function precoNoCiclo(mensal: number, ciclo: Ciclo): number {
  return ciclo === "anual" ? centavos(mensal * MESES_PAGOS_NO_ANUAL) : mensal;
}
/** Quanto o anual economiza sobre 12 mensalidades. */
export function economiaDoAnual(mensal: number): number {
  return mensal * (12 - MESES_PAGOS_NO_ANUAL);
}

export type Pacote = { plano: PlanoPago; ciclo: Ciclo; avulsos: number; modulos?: Modulos };
/** Os módulos que o pacote leva de fato (só o Personalizado tem módulos). */
export function modulosDoPacote(p: Pacote): Modulos {
  return p.plano === "personalizado" ? (lerModulos(p.modulos, false) ?? {}) : {};
}

/** Os avulsos que o pacote leva de fato (nenhum no plano que não vende). */
export function avulsosDoPacote(p: Pacote): number {
  return vendeAvulsos(p.plano) ? Math.max(0, Math.trunc(p.avulsos || 0)) : 0;
}
/** O que a assinatura cobra por ciclo: o plano e os avulsos. */
export function valorDoPacote(p: Pacote): number {
  return valorNaTabela(p, tabelaEmVigor());
}
/** O mesmo valor, numa tabela de preços qualquer (a de antes de uma troca de preço, por exemplo). */
export function valorNaTabela(p: Pacote, t: TabelaDePrecos): number {
  const noCiclo = (v: number) => (p.ciclo === "anual" ? v * t.mesesAnual : v);
  const mods = Object.entries(modulosDoPacote(p)).reduce((s, [k, n]) => s + (n ?? 0) * (t.modulos[chave(k)] ?? 0), 0);
  if (p.plano === "personalizado") {
    // Issue #17: o Personalizado (base + módulos + usuários extras) nunca fica abaixo do piso por mês.
    const mes = Math.max(t.piso ?? 0, (t.mensal.personalizado ?? 0) + mods + avulsosDoPacote(p) * t.avulso);
    return centavos(noCiclo(mes));
  }
  return centavos(noCiclo((t.mensal[p.plano] ?? 0) + mods) + avulsosDoPacote(p) * noCiclo(t.avulso));
}
/** Quanto a assinatura vale por mês (MRR, ARPA, o múltiplo do relatório de valor): o anual dividido por 12. */
export function mensalEquivalente(valor: number, ciclo: string | null | undefined): number {
  const v = Number.isFinite(valor) ? valor : 0;
  return ciclo === "anual" ? Math.round((v / 12) * 100) / 100 : v;
}
const reaisDoPacote = (v: number) => `R$ ${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}`;
/** "Standard anual + 2 vendedores avulsos (R$ 2.570/ano)" — para a auditoria e os avisos. */
export function textoDoPacote(p: Pacote): string {
  const n = avulsosDoPacote(p);
  const extra = n ? ` + ${n} ${n === 1 ? "vendedor avulso" : "vendedores avulsos"}` : "";
  const mods = textoDosModulos(modulosDoPacote(p));
  return `${NOME_DO_PLANO[p.plano]} ${p.ciclo}${mods ? ` com ${mods}` : ""}${extra} (${reaisDoPacote(valorDoPacote(p))}/${p.ciclo === "anual" ? "ano" : "mês"})`;
}

/** Os avulsos pedidos: vazio é 0; um inteiro de 0 a 200; o resto, null (inválido). */
export function lerAvulsos(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= AVULSOS_NO_MAXIMO ? n : null;
}
/** Quantos avulsos a Equipe pede, no mínimo: os vendedores além dos lugares do plano (null = sem limite). */
export function avulsosMinimos(emUso: number, lugaresDoPlano: number | null): number {
  if (lugaresDoPlano === null || !Number.isFinite(emUso)) return 0;
  return Math.max(0, Math.trunc(emUso) - lugaresDoPlano);
}
/** Os avulsos que somam no limite agora: os da assinatura do plano que vende, enquanto ela vale. */
export function avulsosQueValem(
  a: { plano: string; status: string; planoAte: Date | null; vendedoresExtras: number } | null | undefined, agora: Date,
): number {
  if (!a || !vendeAvulsos(a.plano) || !(a.vendedoresExtras > 0)) return 0;
  const vale = a.status === "ativa" || a.status === "atrasada"
    || (a.status === "cancelada" && !!a.planoAte && a.planoAte.getTime() > agora.getTime());
  return vale ? Math.trunc(a.vendedoresExtras) : 0;
}

/** O vencimento seguinte no ciclo: um mês depois (mensal) ou um ano depois (anual). */
export function proximoVencimentoNoCiclo(iso: string, ciclo: Ciclo): string {
  return ciclo === "anual" ? proximoAno(iso) : proximoMes(iso);
}

export type Mudanca =
  | { tipo: "nova" }
  | { tipo: "igual" }
  | { tipo: "alterar"; plano: boolean; ciclo: boolean; avulsos: boolean }
  | { tipo: "suporte"; motivo: string }
  | { tipo: "recusa"; motivo: string };

export const MOTIVO_DO_SUPORTE = "No plano anual, a troca de plano e os vendedores avulsos no meio do ano são feitos pelo Suporte: a gente calcula a diferença do período que falta. Abra um chamado em Suporte, na categoria Cobrança.";
export const MOTIVO_DO_ATRASO = "Pague a fatura em atraso antes de mudar a forma de cobrança.";

/** O que pedir à assinatura que já existe (ou se é uma nova). */
export function mudancaDaAssinatura(
  atual: { plano: string; ciclo: string; avulsos: number; status: string; viva: boolean; modulos?: unknown } | null | undefined,
  pedido: Pacote,
): Mudanca {
  if (!atual || !atual.viva) return { tipo: "nova" };
  const plano = atual.plano !== pedido.plano;
  const ciclo = (atual.ciclo === "anual" ? "anual" : "mensal") !== pedido.ciclo;
  // Os módulos do Personalizado contam como os avulsos: mudar no mensal vale na hora; no anual, pelo Suporte.
  const modsAntes = atual.plano === "personalizado" ? (lerModulos(atual.modulos, false) ?? {}) : {};
  const avulsos = avulsosDoPacote(pedido) !== (vendeAvulsos(atual.plano) ? Math.max(0, atual.avulsos | 0) : 0)
    || valorDosModulos(modsAntes) !== valorDosModulos(modulosDoPacote(pedido)) || textoDosModulos(modsAntes) !== textoDosModulos(modulosDoPacote(pedido));
  if (!plano && !ciclo && !avulsos) return { tipo: "igual" };
  if (atual.ciclo === "anual" && (plano || avulsos)) return { tipo: "suporte", motivo: MOTIVO_DO_SUPORTE };
  if (ciclo && atual.status === "atrasada") return { tipo: "recusa", motivo: MOTIVO_DO_ATRASO };
  return { tipo: "alterar", plano, ciclo, avulsos };
}
/** O mínimo de avulsos vale para assinatura nova, troca de plano e menos avulsos — só mudar o ciclo não pede. */
export function confereMinimoDeAvulsos(m: Mudanca, atual: number, pedido: number): boolean {
  if (m.tipo === "nova") return true;
  return m.tipo === "alterar" && (m.plano || pedido < atual);
}

/**
 * Mudar a forma de cobrança: as datas do ciclo novo no Asaas. Com uma fatura
 * já gerada em aberto, ela passa a ter o valor do ciclo novo
 * (updatePendingPayments) e é a primeira dele; a seguinte vem um ciclo depois
 * (o nextDueDate). Sem fatura em aberto, a primeira do ciclo novo é o fim do
 * período já pago — nunca antes de hoje.
 */
export function datasDaTrocaDeCiclo(o: { faturaEmAberto: string | null; fimDoPago: string | null; hoje: string; novo: Ciclo }): { primeira: string; nextDueDate: string } {
  if (o.faturaEmAberto) return { primeira: o.faturaEmAberto.slice(0, 10), nextDueDate: proximoVencimentoNoCiclo(o.faturaEmAberto, o.novo) };
  const fim = o.fimDoPago && /^\d{4}-\d\d-\d\d/.test(o.fimDoPago) && o.fimDoPago.slice(0, 10) >= o.hoje ? o.fimDoPago.slice(0, 10) : o.hoje;
  return { primeira: fim, nextDueDate: fim };
}

// ── A situação, num instante ──────────────────────────────────────────────
export type AssinaturaParaSituacao = {
  status: string;
  vencidaDesde: Date | null;
  planoAte: Date | null;
  suspendeuEmpresa: boolean;
};
export type Situacao = {
  /** Para a gestão ver: vencida, com a data da suspensão. */
  aviso: { vencidaDesde: Date; suspendeEm: Date; diasParaSuspender: number } | null;
  /** A varredura deve suspender a empresa agora. */
  suspender: boolean;
  /** O período pago depois do cancelamento acabou: volta ao Gratuito. */
  voltarAoGratuito: boolean;
};
export function situacaoDaCobranca(a: AssinaturaParaSituacao, agora: Date, carenciaDias = CARENCIA_DIAS_PADRAO): Situacao {
  let aviso: Situacao["aviso"] = null;
  let suspender = false;
  if (a.status === "atrasada" && a.vencidaDesde) {
    const suspendeEm = new Date(a.vencidaDesde.getTime() + carenciaDias * DIA);
    const dias = agora.getTime() >= suspendeEm.getTime() ? 0 : Math.max(0, diasDeCalendario(agora, suspendeEm));
    aviso = { vencidaDesde: a.vencidaDesde, suspendeEm, diasParaSuspender: dias };
    suspender = agora.getTime() >= suspendeEm.getTime() && !a.suspendeuEmpresa;
  }
  const voltarAoGratuito = a.status === "cancelada" && !!a.planoAte && agora.getTime() >= a.planoAte.getTime();
  return { aviso, suspender, voltarAoGratuito };
}

/** A descrição da cobrança, como aparece na fatura de quem paga. */
export function descricaoDaAssinatura(plano: PlanoPago, empresa: string, ciclo: Ciclo = "mensal", avulsos = 0, modulos: Modulos = {}): string {
  const n = avulsosDoPacote({ plano, ciclo, avulsos });
  const extra = n ? ` + ${n} ${n === 1 ? "vendedor avulso" : "vendedores avulsos"}` : "";
  const mods = textoDosModulos(modulosDoPacote({ plano, ciclo, avulsos, modulos }));
  return `JOE — plano ${NOME_DO_PLANO[plano]}${ciclo === "anual" ? " anual" : ""}${mods ? ` com ${mods}` : ""}${extra} (${empresa || "sua empresa"})`.slice(0, 500);
}

/** Antes de mudar o ciclo: a fatura em aberto mais antiga (a que muda de valor) e se há alguma vencida. */
export function faturasDaTroca(cobrancas: CobrancaDaFonte[]): { emAberto: string | null; vencida: boolean } {
  const vivas = cobrancas.filter((c) => !c.deleted && /^\d{4}-\d\d-\d\d/.test(c.dueDate ?? ""));
  const abertas = vivas.filter((c) => EM_ABERTO.has(c.status)).map((c) => c.dueDate.slice(0, 10)).sort();
  return { emAberto: abertas[0] ?? null, vencida: vivas.some((c) => VENCIDA.has(c.status)) };
}


// ── Os assinantes de antes da melhorias-51 passam ao preço novo ─────────────
/**
 * O valor que a assinatura passa a ter, se ela estava exatamente no preço de
 * tabela antigo (o plano, o ciclo e os avulsos de então). Qualquer outro valor
 * (um desconto combinado, um ajuste feito à mão) fica como está: null.
 */
export function precoNovoDaAssinatura(a: { plano: string; ciclo: string; avulsos: number; valor: number }): { antes: number; depois: number } | null {
  if (!ehPlanoPago(a.plano)) return null;
  const antigo = PRECO_ANTIGO[a.plano];
  if (antigo === undefined) return null;
  const ciclo: Ciclo = a.ciclo === "anual" ? "anual" : "mensal";
  const n = vendeAvulsos(a.plano) ? Math.max(0, Math.trunc(a.avulsos || 0)) : 0;
  // A tabela de então (melhorias-101: o avulso e o anual de hoje podem ter mudado no Command Center).
  const noCicloDeEntao = (v: number) => (ciclo === "anual" ? v * MESES_PAGOS_NO_ANUAL_PADRAO : v);
  const antes = noCicloDeEntao(antigo) + n * noCicloDeEntao(PRECO_VENDEDOR_AVULSO_PADRAO);
  if (Math.abs(Number(a.valor) - antes) > 0.005) return null;
  const depois = valorDoPacote({ plano: a.plano, ciclo, avulsos: n });
  return depois < antes ? { antes, depois } : null;
}
