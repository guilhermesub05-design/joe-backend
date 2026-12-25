// ─────────────────────────────────────────────────────────────────────────────
// A assinatura pela App Store (o app do JOE para iPhone) — as regras, sem banco
//
// Como no Google Play: dentro do app, a compra é pela Apple; o preço na loja é o
// do site mais a taxa dela (o Programa para Pequenas Empresas: 15%), e o Command
// Center conta a taxa como custo. Os 4 produtos ficam num grupo de assinaturas
// só ("JOE"): a Apple não deixa a mesma pessoa ter duas ao mesmo tempo, e a troca
// de plano é dela (na hora para cima, na renovação para baixo).
//
// Tudo o que vem da Apple chega assinado (JWS, ES256) com a cadeia de
// certificados no cabeçalho (x5c): o JOE confere a cadeia até a raiz da Apple
// (Apple Root CA - G3, pela impressão digital) antes de acreditar em qualquer
// coisa. A compra é ligada à empresa pelo appAccountToken (um UUID que o JOE
// gera por empresa e o app manda na compra).
// ─────────────────────────────────────────────────────────────────────────────
import { X509Certificate, createHmac, createPrivateKey, createSign, verify as verificarAssinatura, randomBytes, timingSafeEqual } from "node:crypto";
import { PRODUTOS_GOOGLE, produtoGoogle, type ProdutoDaLoja } from "./loja-regras.ts";
import { hojeEmBrasilia } from "./cobranca-regras.ts";

/** Os mesmos 4 produtos (os IDs se repetem na App Store Connect). */
export const PRODUTOS_APPLE: readonly ProdutoDaLoja[] = PRODUTOS_GOOGLE;
export const produtoApple = produtoGoogle;
export const BUNDLE_PADRAO = "br.com.joeapp.app";
/** A taxa da Apple no Programa para Pequenas Empresas (%), até o Command Center mudar. */
export const TAXA_APPLE_PADRAO = 15;
export const URL_APPLE_PRODUCAO = "https://api.storekit.itunes.apple.com";
export const URL_APPLE_SANDBOX = "https://api.storekit-sandbox.itunes.apple.com";
/** A impressão digital SHA-256 do certificado "Apple Root CA - G3" (support.apple.com). */
export const RAIZ_APPLE_G3_SHA256 = "63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179";
// Os OIDs que a Apple põe nos certificados que assinam a App Store (folha e intermediário), em DER.
const OID_FOLHA = Buffer.from("060a2a864886f76364060b01", "hex"); // 1.2.840.113635.100.6.11.1
const OID_INTERMEDIARIO = Buffer.from("060a2a864886f76364060201", "hex"); // 1.2.840.113635.100.6.2.1

// ── A configuração da App Store Connect ─────────────────────────────────────
export function lerBundle(v: unknown): string | null {
  const t = String(v ?? "").trim();
  return /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(t) && t.length <= 155 ? t : null;
}
/** O Issuer ID da App Store Connect (Usuários e acesso › Integrações): um UUID. */
export function lerIssuer(v: unknown): string | null {
  const t = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t) ? t : null;
}
/** O Key ID da chave de Compras no App: 10 letras e números. */
export function lerKeyId(v: unknown): string | null {
  const t = String(v ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(t) ? t : null;
}
/** O arquivo .p8 (a chave privada EC P-256). Nunca devolve a chave no erro. */
export function lerChaveP8(v: unknown): { ok: true; chave: string } | { ok: false; erro: string } {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) return { ok: false, erro: "Cole o conteúdo do arquivo .p8 da chave de Compras no App." };
  if (t.length > 4000 || !t.includes("PRIVATE KEY")) return { ok: false, erro: "Isso não parece o arquivo .p8 (ele começa com -----BEGIN PRIVATE KEY-----)." };
  try {
    const k = createPrivateKey(t);
    const d = k.asymmetricKeyDetails as { namedCurve?: string } | undefined;
    if (k.asymmetricKeyType !== "ec" || (d?.namedCurve && d.namedCurve !== "prime256v1")) return { ok: false, erro: "A chave do arquivo não é do tipo que a Apple usa (EC P-256)." };
  } catch { return { ok: false, erro: "A chave do arquivo .p8 não abre — baixe uma chave nova na App Store Connect." }; }
  return { ok: true, chave: t };
}

const b64u = (s: string | Buffer) => Buffer.from(s).toString("base64url");
/** O token da App Store Server API (ES256, até 60 minutos). */
export function jwtDaApple(c: { issuerId: string; keyId: string; bundleId: string; chave: string }, agora: Date): string {
  const iat = Math.floor(agora.getTime() / 1000);
  const cab = b64u(JSON.stringify({ alg: "ES256", kid: c.keyId, typ: "JWT" }));
  const corpo = b64u(JSON.stringify({ iss: c.issuerId, iat, exp: iat + 1800, aud: "appstoreconnect-v1", bid: c.bundleId }));
  const s = createSign("SHA256");
  s.update(`${cab}.${corpo}`);
  return `${cab}.${corpo}.${s.sign({ key: c.chave, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

// ── O JWS da Apple: a cadeia até a raiz e a assinatura ──────────────────────
export type JwsConferido = { ok: true; carga: Record<string, any> } | { ok: false; erro: string };
export function conferirJwsDaApple(jws: unknown, o: { raizSha256?: string; agora?: Date } = {}): JwsConferido {
  if (typeof jws !== "string" || jws.length > 30_000) return { ok: false, erro: "assinatura ausente" };
  const partes = jws.split(".");
  if (partes.length !== 3) return { ok: false, erro: "não é um JWS" };
  let cab: { alg?: string; x5c?: string[] }, carga: Record<string, any>;
  try {
    cab = JSON.parse(Buffer.from(partes[0]!, "base64url").toString("utf8"));
    carga = JSON.parse(Buffer.from(partes[1]!, "base64url").toString("utf8"));
  } catch { return { ok: false, erro: "JWS ilegível" }; }
  if (cab.alg !== "ES256" || !Array.isArray(cab.x5c) || cab.x5c.length !== 3) return { ok: false, erro: "cabeçalho fora do padrão da Apple" };
  let folha: X509Certificate, meio: X509Certificate, raiz: X509Certificate;
  try {
    [folha, meio, raiz] = cab.x5c.map((c) => new X509Certificate(Buffer.from(String(c), "base64"))) as [X509Certificate, X509Certificate, X509Certificate];
  } catch { return { ok: false, erro: "certificado ilegível" }; }
  const esperada = (o.raizSha256 ?? RAIZ_APPLE_G3_SHA256).replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
  if (raiz.fingerprint256.replace(/:/g, "").toUpperCase() !== esperada) return { ok: false, erro: "a raiz não é a da Apple" };
  if (!raiz.verify(raiz.publicKey) || !meio.verify(raiz.publicKey) || !folha.verify(meio.publicKey)) return { ok: false, erro: "a cadeia de certificados não confere" };
  if (!folha.raw.includes(OID_FOLHA) || !meio.raw.includes(OID_INTERMEDIARIO)) return { ok: false, erro: "os certificados não são os da App Store" };
  // A validade vale na hora em que a Apple assinou (um aviso reenviado depois continua valendo).
  const quando = typeof carga.signedDate === "number" ? new Date(carga.signedDate) : (o.agora ?? new Date());
  for (const c of [folha, meio]) {
    if (quando.getTime() < Date.parse(c.validFrom) || quando.getTime() > Date.parse(c.validTo)) return { ok: false, erro: "certificado fora da validade" };
  }
  const ok = verificarAssinatura("sha256", Buffer.from(`${partes[0]}.${partes[1]}`), { key: folha.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(partes[2]!, "base64url"));
  return ok ? { ok: true, carga } : { ok: false, erro: "a assinatura não confere" };
}

// ── A empresa na compra: o appAccountToken ───────────────────────────────────
/** Um UUID fixo por empresa (HMAC do id com o segredo da plataforma), no formato que a Apple aceita. */
export function tokenDaEmpresa(empresaId: number, segredo: string): string {
  const h = createHmac("sha256", segredo).update(`joe-empresa:${empresaId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x40; // versão 4
  h[8] = (h[8]! & 0x3f) | 0x80; // variante RFC 4122
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}
export function novoSegredo(): string { return randomBytes(24).toString("base64url"); }
export function mesmoToken(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const x = Buffer.from(a.toLowerCase()), y = Buffer.from(b.toLowerCase());
  return x.length === y.length && timingSafeEqual(x, y);
}

// ── O estado: o status da Apple + a transação e a renovação conferidas ──────
export type EstadoApple = {
  produto: ProdutoDaLoja | null;
  produtoId: string | null;
  status: "ativa" | "cancelada";
  planoAte: Date | null;
  expiraEm: Date | null;
  proximoVencimento: string | null;
  renovaSozinha: boolean;
  teste: boolean;
  valor: number | null;
  moeda: string | null;
  original: string | null;
  transacao: string | null;
  appAccountToken: string | null;
  bundleId: string | null;
  texto: string;
};
const STATUS: Record<number, string> = {
  1: "ativa", 2: "encerrada", 3: "com o pagamento falhando (a Apple está tentando de novo)", 4: "no período de carência da Apple (o pagamento falhou)", 5: "estornada pela Apple",
};
/**
 * status: 1 ativa, 2 expirada, 3 em nova tentativa de cobrança, 4 em carência,
 * 5 revogada (Get All Subscription Statuses). Ativa sem renovação automática é
 * a cancelada que vale até o fim do período — como no Google Play.
 */
export function estadoDaAssinaturaApple(status: number, tx: Record<string, any> | null, renovacao: Record<string, any> | null, agora: Date): EstadoApple {
  const t = tx ?? {};
  const produtoId = typeof t.productId === "string" ? t.productId : null;
  const expira = typeof t.expiresDate === "number" ? new Date(t.expiresDate) : null;
  const vale = !!expira && expira.getTime() > agora.getTime();
  const renova = renovacao ? renovacao.autoRenewStatus === 1 : true;
  const revogada = typeof t.revocationDate === "number";
  let st: EstadoApple["status"] = "cancelada";
  let planoAte: Date | null = null;
  let texto = STATUS[status] ?? "em um estado desconhecido na Apple";
  if (!revogada && (status === 1 || status === 4)) {
    if (status === 1 && !renova && vale) { st = "cancelada"; planoAte = expira; texto = "cancelada (vale até o fim do período pago)"; }
    else st = "ativa";
  }
  const preco = typeof t.price === "number" ? Math.round(t.price / 10) / 100 : null;
  return {
    produto: produtoApple(produtoId), produtoId, status: st, planoAte, expiraEm: expira,
    proximoVencimento: expira ? hojeEmBrasilia(expira) : null, renovaSozinha: st === "ativa" && renova,
    teste: t.environment === "Sandbox", valor: preco, moeda: typeof t.currency === "string" ? t.currency : null,
    original: typeof t.originalTransactionId === "string" ? t.originalTransactionId : null,
    transacao: typeof t.transactionId === "string" ? t.transactionId : null,
    appAccountToken: typeof t.appAccountToken === "string" ? t.appAccountToken : null,
    bundleId: typeof t.bundleId === "string" ? t.bundleId : null,
    texto,
  };
}

/** A resposta de Get All Subscription Statuses: o item da assinatura (pelo original). */
export function itemDoStatus(v: unknown, original: string | null): { status: number; transacaoJws: string | null; renovacaoJws: string | null; original: string | null } | null {
  const grupos = Array.isArray((v as { data?: unknown } | null)?.data) ? (v as { data: Record<string, any>[] }).data : [];
  const todos = grupos.flatMap((g) => (Array.isArray(g?.lastTransactions) ? g.lastTransactions as Record<string, any>[] : []));
  const item = (original ? todos.find((x) => x?.originalTransactionId === original) : null) ?? todos[0];
  if (!item) return null;
  return {
    status: Number(item.status), original: typeof item.originalTransactionId === "string" ? item.originalTransactionId : null,
    transacaoJws: typeof item.signedTransactionInfo === "string" ? item.signedTransactionInfo : null,
    renovacaoJws: typeof item.signedRenewalInfo === "string" ? item.signedRenewalInfo : null,
  };
}

// ── O aviso da Apple (App Store Server Notifications V2) ─────────────────────
export type AvisoDaApple = { tipo: string; subtipo: string | null; id: string; bundleId: string | null; ambiente: string | null; transacaoJws: string | null };
export function lerAvisoDaApple(carga: Record<string, any>): AvisoDaApple | null {
  const tipo = typeof carga.notificationType === "string" ? carga.notificationType : null;
  const id = typeof carga.notificationUUID === "string" ? carga.notificationUUID.slice(0, 80) : null;
  if (!tipo || !id) return null;
  const d = (carga.data && typeof carga.data === "object" ? carga.data : {}) as Record<string, any>;
  return {
    tipo, subtipo: typeof carga.subtype === "string" ? carga.subtype : null, id,
    bundleId: typeof d.bundleId === "string" ? d.bundleId : null, ambiente: typeof d.environment === "string" ? d.environment : null,
    transacaoJws: typeof d.signedTransactionInfo === "string" ? d.signedTransactionInfo : null,
  };
}

/** O id da transação que o app manda (só números). */
export function transacaoValida(v: unknown): string | null {
  const t = String(v ?? "").trim();
  return /^\d{6,30}$/.test(t) ? t : null;
}

export function mensagemDoErroDaApple(status: number, codigo: number | null): string {
  if (status === 401) return "A Apple recusou a chave (o Issuer ID, o Key ID ou o arquivo .p8 não conferem, ou a chave foi revogada). Envie de novo no Command Center.";
  if (status === 404 || codigo === 4040010) return "A Apple não achou essa compra.";
  if (status === 429) return "A Apple pediu para esperar um pouco (muitos pedidos). Tente de novo em alguns minutos.";
  if (status >= 500) return "A Apple não respondeu agora. Tente de novo em alguns minutos.";
  return `A Apple recusou o pedido${codigo ? ` (código ${codigo})` : ""}.`;
}
