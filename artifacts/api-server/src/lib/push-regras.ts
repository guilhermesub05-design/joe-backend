// ─────────────────────────────────────────────────────────────────────────────
// As notificações no celular — as regras, sem banco (lib/push.ts usa)
//
// Dois caminhos até o aparelho:
//   · Web Push (o navegador do computador, o Chrome do Android e o app do Google
//     Play, que roda no Chrome): a mensagem vai cifrada para o serviço de push
//     do navegador (RFC 8291, aes128gcm), com a assinatura do JOE (VAPID,
//     RFC 8292). Só o navegador que assinou consegue ler.
//   · APNs (o app do iPhone): a Apple entrega; o JOE assina o pedido com a
//     chave .p8 de notificações (ES256).
// Daqui saem também: quem recebe cada aviso, as preferências de cada pessoa e
// o texto curto que cabe na tela de bloqueio.
// ─────────────────────────────────────────────────────────────────────────────
import { createCipheriv, createECDH, createPrivateKey, createSign, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";

export const b64u = (b: Buffer | string): string => Buffer.from(b).toString("base64url");
export const deB64u = (s: string): Buffer => Buffer.from(String(s ?? ""), "base64url");

// ── O endereço do Web Push: só os serviços de push conhecidos ───────────────
// O endereço vem do navegador da pessoa: aceitar qualquer um faria o servidor
// do JOE mandar pedidos para onde alguém quisesse (inclusive a rede interna).
export const SERVICOS_DE_PUSH = ["fcm.googleapis.com", "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com", "push.apple.com"];
export function enderecoDePushPermitido(endpoint: string, extra?: string | null): boolean {
  if (extra && endpoint.startsWith(extra)) return true;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return SERVICOS_DE_PUSH.some((s) => h === s || h.endsWith(`.${s}`));
}

export type AssinaturaWeb = { endpoint: string; p256dh: string; auth: string };
/** A assinatura que o navegador devolve (PushSubscription.toJSON()), conferida. */
export function lerAssinaturaWeb(v: unknown, extra?: string | null): { ok: true; a: AssinaturaWeb } | { ok: false; erro: string } {
  const o = (v ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof o.endpoint === "string" ? o.endpoint.trim() : "";
  if (!endpoint || endpoint.length > 1000 || !enderecoDePushPermitido(endpoint, extra)) return { ok: false, erro: "Este navegador mandou um endereço de notificações que o JOE não reconhece." };
  const p256dh = typeof o.keys?.p256dh === "string" ? o.keys.p256dh.trim() : "";
  const auth = typeof o.keys?.auth === "string" ? o.keys.auth.trim() : "";
  const chave = deB64u(p256dh), segredo = deB64u(auth);
  if (chave.length !== 65 || chave[0] !== 4 || segredo.length !== 16) return { ok: false, erro: "A assinatura de notificações deste navegador veio incompleta. Tente ligar de novo." };
  return { ok: true, a: { endpoint, p256dh: b64u(chave), auth: b64u(segredo) } };
}

/** O token do iPhone (o que a Apple entrega ao app): hexadecimal. */
export function lerTokenApns(v: unknown): string | null {
  const t = String(v ?? "").trim().toLowerCase().replace(/[\s<>]/g, "");
  return /^[0-9a-f]{64,200}$/.test(t) ? t : null;
}

/** "Chrome no Windows": para a pessoa reconhecer o aparelho na lista. */
export function rotuloDoAparelho(ua: unknown, pedido?: unknown): string {
  const p = typeof pedido === "string" ? pedido.trim().slice(0, 60) : "";
  if (p) return p;
  const s = String(ua ?? "");
  const nav = /Edg\//.test(s) ? "Edge" : /OPR\//.test(s) ? "Opera" : /Firefox\//.test(s) ? "Firefox" : /SamsungBrowser/.test(s) ? "Samsung Internet"
    : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "Navegador";
  const so = /Android/.test(s) ? "Android" : /iPhone|iPad|iPod/.test(s) ? "iPhone" : /Windows/.test(s) ? "Windows" : /Mac OS X|Macintosh/.test(s) ? "Mac"
    : /CrOS/.test(s) ? "Chromebook" : /Linux/.test(s) ? "Linux" : "";
  return so ? `${nav} no ${so}` : nav;
}

// ── A cifra do Web Push (RFC 8291: aes128gcm) ───────────────────────────────
/**
 * O corpo cifrado para o navegador: cabeçalho (sal, tamanho do registro, a
 * chave pública efêmera do JOE) + um registro só. `efemera` e `sal` existem só
 * para o teste reproduzir o exemplo do RFC; no envio de verdade são sorteados.
 */
export function cifrarWebPush(o: { p256dh: string; auth: string; texto: Buffer | string; efemera?: Buffer; sal?: Buffer; rs?: number }): Buffer {
  const uaPublica = deB64u(o.p256dh), segredo = deB64u(o.auth);
  const ecdh = createECDH("prime256v1");
  if (o.efemera) ecdh.setPrivateKey(o.efemera); else ecdh.generateKeys();
  const asPublica = ecdh.getPublicKey();
  const segredoEcdh = ecdh.computeSecret(uaPublica);
  const sal = o.sal ?? randomBytes(16);
  const rs = o.rs ?? 4096;
  const infoChave = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublica, asPublica]);
  const ikm = Buffer.from(hkdfSync("sha256", segredoEcdh, segredo, infoChave, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, sal, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, sal, Buffer.from("Content-Encoding: nonce\0"), 12));
  const texto = Buffer.isBuffer(o.texto) ? o.texto : Buffer.from(o.texto, "utf8");
  if (texto.length + 17 > rs) throw new Error("mensagem grande demais para um registro do Web Push");
  const cifra = createCipheriv("aes-128-gcm", cek, nonce);
  const corpo = Buffer.concat([cifra.update(Buffer.concat([texto, Buffer.from([2])])), cifra.final(), cifra.getAuthTag()]);
  const cab = Buffer.alloc(21);
  sal.copy(cab, 0); cab.writeUInt32BE(rs, 16); cab.writeUInt8(asPublica.length, 20);
  return Buffer.concat([cab, asPublica, corpo]);
}

// ── VAPID (RFC 8292): a assinatura do JOE no pedido ao serviço de push ──────
export function novaChaveVapid(): { publica: string; privada: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  return { publica: b64u(Buffer.concat([Buffer.from([4]), deB64u(jwk.x), deB64u(jwk.y)])), privada: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}
function jwtEs256(cabecalho: Record<string, unknown>, carga: Record<string, unknown>, chavePem: string): string {
  const a = `${b64u(JSON.stringify(cabecalho))}.${b64u(JSON.stringify(carga))}`;
  const s = createSign("SHA256"); s.update(a);
  return `${a}.${s.sign({ key: createPrivateKey(chavePem), dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
/** Authorization: vapid t=<jwt>, k=<chave pública> — o público (aud) é a origem do endereço. */
export function cabecalhoVapid(o: { endpoint: string; publica: string; privada: string; contato: string; agora: Date }): string {
  const aud = new URL(o.endpoint).origin;
  const exp = Math.floor(o.agora.getTime() / 1000) + 12 * 3600;
  const t = jwtEs256({ typ: "JWT", alg: "ES256" }, { aud, exp, sub: o.contato }, o.privada);
  return `vapid t=${t}, k=${o.publica}`;
}

// ── APNs: o token do JOE para a Apple (ES256, vale 1 h; a Apple pede para reusar) ─
export function lerTeamId(v: unknown): string | null {
  const t = String(v ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(t) ? t : null;
}
export function jwtApns(o: { teamId: string; keyId: string; chave: string; agora: Date }): string {
  return jwtEs256({ alg: "ES256", kid: o.keyId }, { iss: o.teamId, iat: Math.floor(o.agora.getTime() / 1000) }, o.chave);
}
export const APNS_PRODUCAO = "https://api.push.apple.com";
export const APNS_SANDBOX = "https://api.sandbox.push.apple.com";

/** O que fazer com o aparelho depois da resposta. */
export type Desfecho = "ok" | "remover" | "falha" | "chave" | "sandbox";
export function desfechoWeb(status: number): Desfecho {
  if (status >= 200 && status < 300) return "ok";
  if (status === 404 || status === 410) return "remover"; // a assinatura acabou (desinstalou, limpou o navegador)
  if (status === 401 || status === 403) return "chave";
  return "falha";
}
export function desfechoApns(status: number, motivo: string | null, ambiente: string | null): Desfecho {
  if (status === 200) return "ok";
  if (status === 410 || motivo === "Unregistered") return "remover";
  // Token de um app de teste (Xcode) mandado à produção: tenta a sandbox uma vez.
  if (motivo === "BadDeviceToken") return ambiente === "sandbox" ? "remover" : "sandbox";
  if (motivo === "DeviceTokenNotForTopic") return "remover";
  if (status === 403 && /ProviderToken|Forbidden/i.test(motivo ?? "")) return "chave";
  return "falha";
}

// ── O aviso: o texto que cabe na tela e para onde leva ──────────────────────
export type Dados = { aba?: string; lead?: number; conversa?: string; proposta?: number; /** Issue #38: abre a Minha IA já no pacote extra. */ pacote?: number };
export const textoCurto = (s: unknown, n: number): string => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
export function urlDoAviso(d: Dados | null | undefined): string {
  const q = new URLSearchParams();
  if (d?.aba && /^[a-z0-9_-]{1,30}$/.test(d.aba)) q.set("aba", d.aba);
  if (d?.lead && Number.isSafeInteger(d.lead)) q.set("lead", String(d.lead));
  if (d?.pacote === 1) q.set("pacote", "1");
  if (d?.conversa) q.set("conversa", String(d.conversa).slice(0, 120));
  const s = q.toString();
  return s ? `/app?${s}` : "/app";
}
/** Para onde leva cada tipo de aviso do sino que não disse (os que já existiam). */
export function dadosDoTipo(tipo: string, dados: Dados | null | undefined): Dados {
  if (dados && typeof dados === "object" && dados.aba) return dados;
  const aba = ({ ia_creditos: "minha-ia", reuniao: "agenda", funil_aprovacao: "funil", funil_handoff: "funil", upgrade: "planos", lead_novo: "kanban", lead_atribuido: "kanban", proposta_aberta: "propostas", proposta_aceita: "propostas" } as Record<string, string>)[tipo];
  return aba ? { ...(dados ?? {}), aba } : { ...(dados ?? {}) };
}
export type Aviso = { titulo: string; texto: string; dados: Dados; tag?: string };
export function cargaWeb(a: Aviso): string {
  return JSON.stringify({ titulo: textoCurto(a.titulo, 80), texto: textoCurto(a.texto, 180), url: urlDoAviso(a.dados), tag: a.tag ?? undefined, dados: a.dados });
}
export function cargaApns(a: Aviso, categoria: string): string {
  return JSON.stringify({
    aps: { alert: { title: textoCurto(a.titulo, 80), body: textoCurto(a.texto, 180) }, sound: "default", "thread-id": categoria },
    url: urlDoAviso(a.dados), dados: a.dados,
  });
}

// ── As preferências de cada pessoa ──────────────────────────────────────────
export const CATEGORIAS = ["leads", "whatsapp", "agenda", "propostas", "avisos"] as const;
export type Categoria = (typeof CATEGORIAS)[number];
export function categoriaDoTipo(tipo: string): Categoria {
  if (tipo === "whatsapp") return "whatsapp";
  if (tipo === "reuniao") return "agenda";
  if (tipo.startsWith("proposta_")) return "propostas";
  if (/^(lead_|funil_)/.test(tipo)) return "leads";
  return "avisos";
}
export function lerPreferencias(v: unknown): Record<Categoria, boolean> {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return Object.fromEntries(CATEGORIAS.map((c) => [c, o[c] !== false])) as Record<Categoria, boolean>;
}
/** Só as categorias conhecidas, só verdadeiro ou falso. */
export function mudarPreferencias(atual: unknown, pedido: unknown): Record<Categoria, boolean> {
  const p = lerPreferencias(atual);
  const o = (pedido && typeof pedido === "object" ? pedido : {}) as Record<string, unknown>;
  for (const c of CATEGORIAS) if (typeof o[c] === "boolean") p[c] = o[c] as boolean;
  return p;
}

// ── Quem recebe ─────────────────────────────────────────────────────────────
/** O aviso de um vendedor vai para o login dele; o da empresa, para a gestão; o da diretoria, só para ela. */
export function quemRecebe(o: { sellerId: number | null; paraDiretoria: boolean }): { modo: "vendedor"; sellerId: number } | { modo: "gestao" } | { modo: "diretoria" } {
  if (o.paraDiretoria) return { modo: "diretoria" };
  if (o.sellerId && o.sellerId > 0) return { modo: "vendedor", sellerId: o.sellerId };
  return { modo: "gestao" };
}

// ── WhatsApp: o resumo da mensagem e o mesmo número ─────────────────────────
export function resumoDaMensagem(texto: unknown, midia: unknown): string {
  const t = textoCurto(texto, 160);
  if (t) return t;
  return ({ image: "📷 Foto", audio: "🎤 Áudio", ptt: "🎤 Áudio", video: "🎬 Vídeo", document: "📄 Documento", sticker: "Figurinha", imagem: "📷 Foto", documento: "📄 Documento" } as Record<string, string>)[String(midia ?? "")] ?? "Mensagem nova";
}
const digitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");
/** Os 8 últimos dígitos: iguais com ou sem o 9, o DDD e o 55 — o filtro grosso no banco. */
export const ultimos8 = (v: unknown): string => digitos(v).slice(-8);
/** O mesmo telefone, com ou sem o 55 e o nono dígito. */
export function mesmoNumero(a: unknown, b: unknown): boolean {
  const formas = (v: unknown): Set<string> => {
    let d = digitos(v);
    if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
    const s = new Set<string>();
    if (d.length === 11 && d[2] === "9") { s.add(d); s.add(d.slice(0, 2) + d.slice(3)); }
    else if (d.length === 10) { s.add(d); s.add(`${d.slice(0, 2)}9${d.slice(2)}`); }
    else if (d.length >= 8) s.add(d);
    return s;
  };
  const fa = formas(a);
  for (const f of formas(b)) if (fa.has(f)) return true;
  return false;
}

/** Um aviso por conversa a cada janela: dez mensagens seguidas não viram dez notificações. */
export function podeAvisar(mapa: Map<string, number>, chave: string, agora: number, janelaMs: number): boolean {
  const ultimo = mapa.get(chave);
  if (ultimo !== undefined && agora - ultimo < janelaMs) return false;
  mapa.set(chave, agora);
  if (mapa.size > 20_000) for (const [k, t] of mapa) if (agora - t >= janelaMs) mapa.delete(k);
  return true;
}
