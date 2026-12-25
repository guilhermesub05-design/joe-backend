// ─────────────────────────────────────────────────────────────────────────────
// A assinatura pelas lojas de aplicativo (Google Play) — as regras, sem banco
//
// No app baixado do Google Play, a assinatura é comprada pelo Google (a regra
// da loja: dentro do app, só o pagamento dela). A loja fica com uma taxa; o
// preço lá é o do site MAIS a taxa (quem compra pela loja paga a taxa), e o
// Command Center conta a taxa como custo (o MRR líquido).
//
// Os produtos: uma assinatura por plano e ciclo, cada uma com UM plano básico
// (o "base plan" do Play Console). O estado vem sempre da fonte (a API do
// Google); o aviso (Pub/Sub) só diz "olhe agora".
// ─────────────────────────────────────────────────────────────────────────────
import { createPrivateKey, createSign, randomBytes, timingSafeEqual } from "node:crypto";
import { NOME_DO_PLANO, PRECO_MENSAL, hojeEmBrasilia, precoNoCiclo, type Ciclo, type PlanoPago } from "./cobranca-regras.ts";

export const PACOTE_PADRAO = "br.com.joeapp.twa";
/** A taxa do Google Play nas assinaturas (%), até o Command Center mudar. */
export const TAXA_DA_LOJA_PADRAO = 15;
export const METODO_GOOGLE = "https://play.google.com/billing";
export const ESCOPO_PLAY = "https://www.googleapis.com/auth/androidpublisher";
export const URL_DO_TOKEN = "https://oauth2.googleapis.com/token";

export type ProdutoDaLoja = { id: string; plano: PlanoPago; ciclo: Ciclo };
export const PRODUTOS_GOOGLE: readonly ProdutoDaLoja[] = [
  { id: "joe_standard_mensal", plano: "standard", ciclo: "mensal" },
  { id: "joe_standard_anual", plano: "standard", ciclo: "anual" },
  { id: "joe_pro_mensal", plano: "pro", ciclo: "mensal" },
  { id: "joe_pro_anual", plano: "pro", ciclo: "anual" },
  // melhorias-57: o Business e o Ultra também nas lojas (os mesmos IDs no Google Play e na App Store).
  { id: "joe_business_mensal", plano: "business", ciclo: "mensal" },
  { id: "joe_business_anual", plano: "business", ciclo: "anual" },
  { id: "joe_ultra_mensal", plano: "ultra", ciclo: "mensal" },
  { id: "joe_ultra_anual", plano: "ultra", ciclo: "anual" },
];
export function produtoGoogle(id: unknown): ProdutoDaLoja | null {
  return PRODUTOS_GOOGLE.find((p) => p.id === id) ?? null;
}
export function produtoDoPlano(plano: PlanoPago, ciclo: Ciclo): ProdutoDaLoja {
  return PRODUTOS_GOOGLE.find((p) => p.plano === plano && p.ciclo === ciclo)!;
}

const dois = (n: number) => Math.round(n * 100) / 100;

/** A taxa digitada no Command Center: de 0 a 50%, até duas casas. */
export function lerTaxa(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 50) return null;
  return dois(n);
}

/**
 * O preço na loja: o do site mais a taxa — quanto a loja precisa cobrar para,
 * tirada a taxa dela, sobrar pelo menos o preço do site —, arredondado para
 * cima no próximo ",90".
 */
export function precoNaLoja(precoSite: number, taxaPct: number): number {
  const bruto = precoSite / (1 - taxaPct / 100);
  let p = Math.floor(bruto) + 0.9;
  if (p < bruto - 1e-9) p += 1;
  return dois(p);
}

export type LinhaDaTabela = {
  produto: string; plano: PlanoPago; plano_nome: string; ciclo: Ciclo;
  preco_site: number; preco_loja: number; taxa: number; liquido: number;
};
/** Os produtos (Standard, Pro, Business e Ultra, mensal e anual) com o preço do site, o da loja, a taxa e o que sobra — o Command Center e o Play Console. */
export function tabelaDaLoja(taxaPct: number): LinhaDaTabela[] {
  return PRODUTOS_GOOGLE.map((p) => {
    const site = precoNoCiclo(PRECO_MENSAL[p.plano], p.ciclo);
    const loja = precoNaLoja(site, taxaPct);
    const taxa = dois(loja * taxaPct / 100);
    return { produto: p.id, plano: p.plano, plano_nome: NOME_DO_PLANO[p.plano], ciclo: p.ciclo, preco_site: site, preco_loja: loja, taxa, liquido: dois(loja - taxa) };
  });
}
/** A taxa da loja sobre um valor (o custo que o Command Center desconta). */
export function taxaSobre(valor: number, taxaPct: number): number {
  return dois(valor * taxaPct / 100);
}

// ── A conta de serviço do Google (a chave que o Command Center guarda) ──────
export type ContaDeServico = { email: string; chave: string; projeto: string | null; tokenUri: string };
/** O JSON baixado do Google Cloud (Contas de serviço › Chaves). Nunca devolve a chave no erro. */
export function lerContaDeServico(texto: unknown): { ok: true; conta: ContaDeServico } | { ok: false; erro: string } {
  if (typeof texto !== "string" || !texto.trim()) return { ok: false, erro: "Cole o conteúdo do arquivo .json da conta de serviço." };
  if (texto.length > 20_000) return { ok: false, erro: "Esse arquivo é grande demais para ser a chave de uma conta de serviço." };
  let j: Record<string, unknown>;
  try { j = JSON.parse(texto) as Record<string, unknown>; } catch { return { ok: false, erro: "Isso não é um arquivo JSON: cole o arquivo .json inteiro, das chaves { até }." }; }
  if (!j || typeof j !== "object") return { ok: false, erro: "Isso não é um arquivo JSON de conta de serviço." };
  if (j.type !== "service_account") return { ok: false, erro: "Esse JSON não é de uma conta de serviço (o campo \"type\" deveria ser \"service_account\")." };
  const email = typeof j.client_email === "string" ? j.client_email.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(email)) return { ok: false, erro: "O e-mail da conta de serviço (client_email) não veio no arquivo." };
  const chave = typeof j.private_key === "string" ? j.private_key : "";
  if (!chave.includes("PRIVATE KEY")) return { ok: false, erro: "A chave privada (private_key) não veio no arquivo — baixe uma chave nova da conta de serviço." };
  try { createPrivateKey(chave); } catch { return { ok: false, erro: "A chave privada do arquivo não abre — baixe uma chave nova da conta de serviço." }; }
  const tokenUri = typeof j.token_uri === "string" && /^https:\/\//.test(j.token_uri) ? j.token_uri : URL_DO_TOKEN;
  return { ok: true, conta: { email, chave, projeto: typeof j.project_id === "string" ? j.project_id : null, tokenUri } };
}

const b64u = (s: string | Buffer) => Buffer.from(s).toString("base64url");
/** O pedido de acesso da conta de serviço (JWT assinado com RS256), trocado por um token no Google. */
export function jwtDaContaDeServico(c: Pick<ContaDeServico, "email" | "chave">, agora: Date, aud: string = URL_DO_TOKEN): string {
  const iat = Math.floor(agora.getTime() / 1000);
  const cab = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpo = b64u(JSON.stringify({ iss: c.email, scope: ESCOPO_PLAY, aud, iat, exp: iat + 3600 }));
  const s = createSign("RSA-SHA256");
  s.update(`${cab}.${corpo}`);
  return `${cab}.${corpo}.${s.sign(c.chave).toString("base64url")}`;
}

/** O endereço do aviso (Pub/Sub) leva uma chave sorteada: quem não a tem não fala com o JOE. */
export function novaChaveDoAviso(): string { return randomBytes(18).toString("base64url"); }
export function chaveConfere(recebida: unknown, guardada: string | null | undefined): boolean {
  if (typeof recebida !== "string" || !guardada) return false;
  const a = Buffer.from(recebida), b = Buffer.from(guardada);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** As impressões digitais SHA-256 do app (para o assetlinks.json): "AA:BB:...", 32 bytes. */
export function lerDigitais(v: unknown): string[] | null {
  const lista = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,;]+/) : null;
  if (!lista) return null;
  const r: string[] = [];
  for (const x of lista) {
    const t = String(x ?? "").trim().toUpperCase();
    if (!t) continue;
    const so = t.replace(/[^0-9A-F]/g, "");
    if (so.length !== 64) return null;
    const d = so.match(/../g)!.join(":");
    if (!r.includes(d)) r.push(d);
  }
  return r.slice(0, 5);
}
export function assetLinks(pacote: string, digitais: string[]) {
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: pacote, sha256_cert_fingerprints: digitais },
  }];
}

// ── O estado da assinatura no Google (purchases.subscriptionsv2.get) ────────
export type EstadoGoogle = {
  produto: ProdutoDaLoja | null;
  produtoId: string | null;
  /** O estado do JOE: ativa (vale), pendente (esperando o pagamento) ou cancelada. */
  status: "pendente" | "ativa" | "cancelada";
  /** Cancelada, mas paga até aqui: o plano vale até esse dia. */
  planoAte: Date | null;
  expiraEm: Date | null;
  proximoVencimento: string | null;
  renovaSozinha: boolean;
  reconhecida: boolean;
  teste: boolean;
  estado: string;
  valor: number | null;
  moeda: string | null;
  tokenAnterior: string | null;
  pedido: string | null;
  /** Em português, para a auditoria e a tela. */
  texto: string;
};

const ESTADOS: Record<string, string> = {
  SUBSCRIPTION_STATE_ACTIVE: "ativa",
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: "no período de carência do Google (o pagamento falhou; o Google está tentando de novo)",
  SUBSCRIPTION_STATE_ON_HOLD: "em espera no Google (o pagamento falhou)",
  SUBSCRIPTION_STATE_PAUSED: "pausada no Google",
  SUBSCRIPTION_STATE_CANCELED: "cancelada (vale até o fim do período pago)",
  SUBSCRIPTION_STATE_EXPIRED: "encerrada",
  SUBSCRIPTION_STATE_PENDING: "esperando o pagamento",
  SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED: "compra desistida antes do pagamento",
};

function dinheiro(m: unknown): { valor: number; moeda: string } | null {
  if (!m || typeof m !== "object") return null;
  const r = m as { currencyCode?: unknown; units?: unknown; nanos?: unknown };
  const unidades = Number(r.units ?? 0), nanos = Number(r.nanos ?? 0);
  if (!Number.isFinite(unidades) || !Number.isFinite(nanos)) return null;
  return { valor: dois(unidades + nanos / 1e9), moeda: typeof r.currencyCode === "string" ? r.currencyCode : "BRL" };
}

export function estadoDaAssinaturaGoogle(v: unknown, agora: Date): EstadoGoogle {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, any>;
  const itens = Array.isArray(r.lineItems) ? r.lineItems as Record<string, any>[] : [];
  const item = itens.find((i) => produtoGoogle(i?.productId)) ?? itens[0] ?? {};
  const produtoId = typeof item.productId === "string" ? item.productId : null;
  const expira = typeof item.expiryTime === "string" && !Number.isNaN(Date.parse(item.expiryTime)) ? new Date(item.expiryTime) : null;
  const estado = typeof r.subscriptionState === "string" ? r.subscriptionState : "SUBSCRIPTION_STATE_UNSPECIFIED";
  const vale = !!expira && expira.getTime() > agora.getTime();
  let status: EstadoGoogle["status"];
  let planoAte: Date | null = null;
  switch (estado) {
    case "SUBSCRIPTION_STATE_ACTIVE":
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD":
      status = "ativa"; break;
    case "SUBSCRIPTION_STATE_PENDING":
      status = "pendente"; break;
    case "SUBSCRIPTION_STATE_CANCELED":
      status = "cancelada"; planoAte = vale ? expira : null; break;
    default:
      // Em espera, pausada, encerrada, desistida: sem o plano pago agora.
      status = "cancelada";
  }
  const preco = dinheiro(item.autoRenewingPlan?.recurringPrice);
  return {
    produto: produtoGoogle(produtoId), produtoId, status, planoAte, expiraEm: expira,
    proximoVencimento: expira ? hojeEmBrasilia(expira) : null,
    renovaSozinha: item.autoRenewingPlan?.autoRenewEnabled === true,
    reconhecida: r.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
    teste: !!r.testPurchase,
    estado, valor: preco?.valor ?? null, moeda: preco?.moeda ?? null,
    tokenAnterior: typeof r.linkedPurchaseToken === "string" && r.linkedPurchaseToken ? r.linkedPurchaseToken : null,
    pedido: typeof r.latestOrderId === "string" ? r.latestOrderId : null,
    texto: ESTADOS[estado] ?? "em um estado desconhecido no Google",
  };
}

// ── O aviso do Google (Real-time developer notifications, pelo Pub/Sub) ────
const TIPOS_DO_AVISO: Record<number, string> = {
  1: "RECUPERADA", 2: "RENOVADA", 3: "CANCELADA", 4: "COMPRADA", 5: "EM_ESPERA", 6: "EM_CARENCIA", 7: "REATIVADA",
  8: "PRECO_CONFIRMADO", 9: "ADIADA", 10: "PAUSADA", 11: "PAUSA_AGENDADA", 12: "REVOGADA", 13: "EXPIRADA",
  17: "ITENS_MUDARAM", 19: "PRECO_ATUALIZADO", 20: "COMPRA_PENDENTE_CANCELADA",
};
export type AvisoDoGoogle =
  | { tipo: "teste"; pacote: string | null; id: string }
  | { tipo: "assinatura" | "estorno"; pacote: string | null; id: string; evento: string; token: string; produto: string | null };

/** O corpo do push do Pub/Sub: { message: { data (base64 JSON), messageId }, subscription }. */
export function lerAvisoDoGoogle(corpo: unknown): AvisoDoGoogle | null {
  const m = (corpo as { message?: Record<string, unknown> } | null)?.message;
  if (!m || typeof m.data !== "string") return null;
  const id = String(m.messageId ?? m.message_id ?? "").slice(0, 120);
  if (!id) return null;
  let d: Record<string, any>;
  try { d = JSON.parse(Buffer.from(m.data, "base64").toString("utf8")) as Record<string, any>; } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const pacote = typeof d.packageName === "string" ? d.packageName : null;
  if (d.testNotification) return { tipo: "teste", pacote, id };
  const s = d.subscriptionNotification;
  if (s && typeof s.purchaseToken === "string" && s.purchaseToken) {
    const n = Number(s.notificationType);
    return { tipo: "assinatura", pacote, id, evento: TIPOS_DO_AVISO[n] ?? `TIPO_${n}`, token: s.purchaseToken, produto: typeof s.subscriptionId === "string" ? s.subscriptionId : null };
  }
  const e = d.voidedPurchaseNotification;
  if (e && typeof e.purchaseToken === "string" && e.purchaseToken) {
    return { tipo: "estorno", pacote, id, evento: "ESTORNADA", token: e.purchaseToken, produto: null };
  }
  return null;
}

/** O token da compra que o app manda (o Google gera; só letras, números e . _ -). */
export function tokenValido(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 20 && t.length <= 600 && /^[A-Za-z0-9._\-]+$/.test(t) ? t : null;
}

/** Os produtos de assinatura que o Play Console devolve: quais dos quatro existem, ativos, e o preço no Brasil. */
export function lerProdutosDaLoja(v: unknown): { produto: string; existe: boolean; ativo: boolean; preco_br: number | null; periodo: string | null }[] {
  const lista = Array.isArray((v as { subscriptions?: unknown } | null)?.subscriptions) ? (v as { subscriptions: Record<string, any>[] }).subscriptions : [];
  return PRODUTOS_GOOGLE.map((p) => {
    const s = lista.find((x) => x?.productId === p.id);
    const planos = Array.isArray(s?.basePlans) ? s!.basePlans as Record<string, any>[] : [];
    const ativo = planos.find((b) => b?.state === "ACTIVE") ?? null;
    const br = (Array.isArray(ativo?.regionalConfigs) ? ativo!.regionalConfigs as Record<string, any>[] : []).find((c) => c?.regionCode === "BR");
    return {
      produto: p.id, existe: !!s, ativo: !!ativo, preco_br: dinheiro(br?.price)?.valor ?? null,
      periodo: typeof ativo?.autoRenewingBasePlanType?.billingPeriodDuration === "string" ? ativo.autoRenewingBasePlanType.billingPeriodDuration : null,
    };
  });
}

/** O erro da API do Google em português (sem repetir o que veio de lá por inteiro). */
export function mensagemDoErroDoGoogle(status: number, motivo: string): string {
  if (status === 401) return "O Google recusou a conta de serviço (a chave foi apagada ou trocada?). Envie o arquivo .json de novo no Command Center.";
  if (status === 403) return "A conta de serviço não tem permissão no Play Console: convide o e-mail dela em Usuários e permissões, com acesso a pedidos e assinaturas.";
  if (status === 404) return "O Google não achou essa compra (ou o app). Confira o pacote no Command Center.";
  if (status === 410) return "Essa compra já não existe mais no Google.";
  if (status === 429) return "O Google pediu para esperar um pouco (muitos pedidos). Tente de novo em alguns minutos.";
  if (status >= 500) return "O Google não respondeu agora. Tente de novo em alguns minutos.";
  return `O Google recusou: ${motivo.slice(0, 160)}`;
}
