// A conexão com a Meta (Facebook e Instagram). Puro: o cofre dos tokens, o PKCE, a assinatura dos avisos e o
// signed_request da exclusão de dados. Nada aqui fala com a rede nem com o banco.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const AREAS = ["crm", "agenda", "precificacao", "financeiro", "marketing"] as const;
export type Area = (typeof AREAS)[number];
export const NIVEIS = ["nada", "ler", "preparar"] as const;
export type Nivel = (typeof NIVEIS)[number];
export const NOME_DA_AREA: Record<Area, string> = { crm: "CRM e clientes", agenda: "Serviços e agenda", precificacao: "Precificação", financeiro: "Financeiro", marketing: "Marketing" };
/** O padrão: o assistente lê o CRM e a agenda; o resto fica fechado até a gestão abrir. */
export const PADRAO: Record<Area, Nivel> = { crm: "ler", agenda: "ler", precificacao: "nada", financeiro: "nada", marketing: "nada" };

export type ConfigMeta = { appId: string; appSecret: string; chaveDoCofre: Buffer; verifyToken: string | null };
/** Lê o ambiente. Sem META_APP_ID e META_APP_SECRET a conexão fica desligada. A chave do cofre vem de
 *  META_COFRE_CHAVE (32 bytes em hex ou base64) ou, sem ela, é derivada do segredo do app (HKDF). */
export function configDaMeta(env: Record<string, string | undefined>): ConfigMeta | null {
  // Desligada até a liberação explícita (META_CONEXAO=ligada): as credenciais da Meta já existem no servidor por causa
  // do WhatsApp oficial, e isso NÃO pode ligar esta conexão sozinho.
  if ((env.META_CONEXAO ?? "").trim().toLowerCase() !== "ligada") return null;
  const appId = (env.META_APP_ID ?? "").trim(), appSecret = (env.META_APP_SECRET ?? "").trim();
  if (!appId || !appSecret) return null;
  const bruta = (env.META_COFRE_CHAVE ?? "").trim();
  let chave: Buffer | null = null;
  if (/^[0-9a-f]{64}$/i.test(bruta)) chave = Buffer.from(bruta, "hex");
  else if (bruta) { const b = Buffer.from(bruta, "base64"); if (b.length === 32) chave = b; }
  if (!chave) chave = Buffer.from(hkdfSync("sha256", appSecret, "joe-meta-cofre", "tokens-da-meta", 32));
  return { appId, appSecret, chaveDoCofre: chave, verifyToken: (env.META_VERIFY_TOKEN ?? "").trim() || null };
}

/** Cofre: AES-256-GCM com AAD ligando o token à empresa (um token copiado para outra empresa não abre). */
export function cifrar(chave: Buffer, texto: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", chave, iv);
  c.setAAD(Buffer.from(aad));
  const corpo = Buffer.concat([c.update(texto, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), corpo.toString("base64url")].join(".");
}
export function decifrar(chave: Buffer, cofre: string, aad: string): string | null {
  const [v, iv, tag, corpo] = String(cofre).split(".");
  if (v !== "v1" || !iv || !tag || !corpo) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", chave, Buffer.from(iv, "base64url"));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(corpo, "base64url")), d.final()]).toString("utf8");
  } catch { return null; }
}
export const aadDaEmpresa = (oid: number) => `joe-meta:empresa:${oid}`;

/** O vínculo do retorno do login com o navegador de quem clicou em Conectar (cookie HttpOnly; no banco, só o hash). */
export const hashDoVinculo = (v: string) => createHash("sha256").update(`joe-meta-vinculo:${v}`).digest("hex");
export function lerCookie(cabecalho: unknown, nome: string): string | null {
  for (const parte of String(cabecalho ?? "").split(";")) { const [k, ...v] = parte.trim().split("="); if (k === nome) return decodeURIComponent(v.join("=")); }
  return null;
}

/** PKCE (S256): o verificador fica no servidor; só o desafio vai no endereço. */
export function novoPkce(): { verificador: string; desafio: string } {
  const verificador = randomBytes(48).toString("base64url");
  return { verificador, desafio: createHash("sha256").update(verificador).digest("base64url") };
}

/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(corpo cru, segredo do app). */
export function assinaturaConfere(cru: Buffer | undefined, cabecalho: unknown, segredo: string): boolean {
  if (!cru || typeof cabecalho !== "string" || !cabecalho.startsWith("sha256=")) return false;
  const veio = cabecalho.slice(7), esperada = createHmac("sha256", segredo).update(cru).digest("hex");
  if (!/^[0-9a-f]{64}$/i.test(veio)) return false;
  return timingSafeEqual(Buffer.from(veio, "hex"), Buffer.from(esperada, "hex"));
}

/** signed_request da Meta (exclusão de dados e desautorização): "assinatura.payload", HMAC-SHA256 em base64url. */
export function lerSignedRequest(sr: unknown, segredo: string): { user_id?: string; algorithm?: string; issued_at?: number } | null {
  const [sig, payload] = String(sr ?? "").split(".");
  if (!sig || !payload) return null;
  const esperada = createHmac("sha256", segredo).update(payload).digest();
  const veio = Buffer.from(sig, "base64url");
  if (veio.length !== esperada.length || !timingSafeEqual(veio, esperada)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return String(dados.algorithm ?? "").toUpperCase() === "HMAC-SHA256" ? dados : null;
  } catch { return null; }
}

/** As permissões salvas, completas (o que não foi salvo fica no padrão; valor estranho vira "nada"). */
export function permissoesCompletas(salvas: Partial<Record<string, string>>): Record<Area, Nivel> {
  const r = { ...PADRAO };
  for (const a of AREAS) { const v = salvas[a]; if (v !== undefined) r[a] = (NIVEIS as readonly string[]).includes(v) ? (v as Nivel) : "nada"; }
  return r;
}

// ── O JOE usa a Meta: o que chega pelos avisos (mensagens e comentários) ──────
export type EventoDaMeta = { canal: "facebook" | "instagram"; tipo: "mensagem" | "comentario"; contaId: string; remetenteId: string; nome: string | null; texto: string; chave: string };

/** Lê o corpo do aviso da Meta (página ou Instagram) e devolve mensagens e comentários de outras pessoas. */
export function eventosDoAviso(corpo: unknown): EventoDaMeta[] {
  const b = corpo as { object?: string; entry?: unknown[] };
  const canal = b?.object === "instagram" ? "instagram" : b?.object === "page" ? "facebook" : null;
  if (!canal || !Array.isArray(b.entry)) return [];
  const saida: EventoDaMeta[] = [];
  for (const e of b.entry as { id?: unknown; messaging?: unknown[]; changes?: unknown[] }[]) {
    const contaId = String(e?.id ?? "");
    for (const m of (Array.isArray(e?.messaging) ? e.messaging : []) as { sender?: { id?: unknown }; timestamp?: unknown; message?: { mid?: unknown; text?: unknown; is_echo?: unknown } }[]) {
      const rem = String(m?.sender?.id ?? ""), texto = String(m?.message?.text ?? "").trim();
      if (!rem || rem === contaId || m?.message?.is_echo || !texto) continue;
      const chave = m?.message?.mid ? `mid:${String(m.message.mid)}` : `msg:${contaId}:${rem}:${String(m?.timestamp ?? "")}:${texto.slice(0, 40)}`;
      saida.push({ canal, tipo: "mensagem", contaId, remetenteId: rem, nome: null, texto: texto.slice(0, 1000), chave });
    }
    for (const c of (Array.isArray(e?.changes) ? e.changes : []) as { field?: string; value?: Record<string, unknown> }[]) {
      const v = c?.value ?? {};
      const de = (v.from ?? {}) as { id?: unknown; name?: unknown; username?: unknown };
      const ehComentario = (c?.field === "feed" && v.item === "comment" && v.verb === "add") || c?.field === "comments";
      const texto = String(v.message ?? v.text ?? "").trim(), rem = String(de.id ?? "");
      if (!ehComentario || !rem || rem === contaId || !texto) continue;
      const cid = v.comment_id ?? v.id;
      const chave = cid ? `comentario:${String(cid)}` : `com:${contaId}:${rem}:${texto.slice(0, 40)}`;
      saida.push({ canal, tipo: "comentario", contaId, remetenteId: rem, nome: String(de.name ?? de.username ?? "").trim() || null, texto: texto.slice(0, 1000), chave });
    }
  }
  return saida;
}

/** Comentário com cara de interesse (mensagem direta sempre conta). */
export function ehInteresse(texto: string): boolean {
  return /\?|pre[çc]o|valor|quanto|or[çc]amento|interess|comprar|contratar|agendar|hor[áa]rio|dispon[íi]vel|info|whats|zap|contato|entrega|card[áa]pio/i.test(texto);
}
