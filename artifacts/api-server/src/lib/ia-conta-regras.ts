// ─────────────────────────────────────────────────────────────────────────
// melhorias-101 — a ponte com a OpenRouter em 1 clique (OAuth PKCE), as regras
//
// O cliente toca "Conectar com a OpenRouter", entra (ou cria a conta) lá, toca
// "Autorizar", e volta ao JOE com a conta conectada: a OpenRouter cria uma chave
// da conta DELE, e o JOE guarda essa chave. Os tokens são cobrados direto na
// conta dele; o crédito ele põe lá, por si.
//
// O PEDIDO MORA NUM COOKIE DO NAVEGADOR QUE PEDIU
// O cookie (HttpOnly, SameSite=Lax, 10 minutos) leva quem pediu, de qual empresa
// e um número único, assinados com o SESSION_SECRET. O verificador do PKCE não
// é guardado em lugar nenhum: sai do número único e do segredo (HMAC), e o
// desafio (o hash dele) é o que vai para a OpenRouter. Assim:
//   · vale nos dois processos do servidor (nada em memória);
//   · um link de conexão aberto em OUTRO navegador não conecta nada — sem o
//     cookie de quem pediu, não há verificador, e a OpenRouter recusa a troca
//     (ninguém consegue pôr a conta de outra pessoa na própria empresa).
// Sem banco e sem rede: testado em milissegundos.
// ─────────────────────────────────────────────────────────────────────────
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const COOKIE_DO_PEDIDO = "joe_ia_conexao";
export const CAMINHO_DO_COOKIE = "/api/ia/openrouter";
export const VALIDADE_DO_PEDIDO_MS = 10 * 60_000;

export type Pedido = { u: number; o: number; e: number; n: string };
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function novoNumeroUnico(): string {
  return randomBytes(24).toString("base64url");
}

/** O verificador do PKCE (43 caracteres de base64url), tirado do número único e do segredo do servidor. */
export function verificadorDoPedido(segredo: string, n: string): string {
  return createHmac("sha256", segredo).update(`openrouter-pkce:${n}`).digest("base64url");
}

/** O desafio S256: o SHA-256 do verificador, em base64url. */
export function desafioDoVerificador(verificador: string): string {
  return createHash("sha256").update(verificador).digest("base64url");
}

export function assinarPedido(segredo: string, usuario: number, empresa: number, n: string, agora = Date.now()): string {
  const corpo = b64(JSON.stringify({ u: usuario, o: empresa, e: agora + VALIDADE_DO_PEDIDO_MS, n } satisfies Pedido));
  return `${corpo}.${createHmac("sha256", segredo).update(`ia-conexao:${corpo}`).digest("base64url")}`;
}

export function lerPedido(segredo: string, valor: unknown, agora = Date.now()): Pedido | null {
  const s = String(valor ?? "");
  const partes = s.split(".");
  if (partes.length !== 2 || !partes[0] || !partes[1] || !segredo) return null;
  const certa = Buffer.from(createHmac("sha256", segredo).update(`ia-conexao:${partes[0]}`).digest("base64url"));
  const veio = Buffer.from(partes[1]);
  if (certa.length !== veio.length || !timingSafeEqual(certa, veio)) return null;
  try {
    const p = JSON.parse(Buffer.from(partes[0], "base64url").toString("utf8")) as Pedido;
    if (!Number.isSafeInteger(p.u) || !Number.isSafeInteger(p.o) || typeof p.n !== "string" || p.n.length < 16 || !(p.e > agora)) return null;
    return p;
  } catch {
    return null;
  }
}

/** O endereço da autorização na OpenRouter: para onde voltar e o desafio S256. */
export function urlDaAutorizacao(base: string, voltarPara: string, desafio: string): string {
  const q = new URLSearchParams({ callback_url: voltarPara, code_challenge: desafio, code_challenge_method: "S256" });
  return `${base.replace(/\/+$/, "")}?${q.toString()}`;
}

/** Um cookie do cabeçalho Cookie (sem biblioteca: o app não lê cookies em outro lugar). */
export function lerCookie(cabecalho: string | undefined, nome: string): string | null {
  for (const parte of String(cabecalho ?? "").split(";")) {
    const i = parte.indexOf("=");
    if (i < 0) continue;
    if (parte.slice(0, i).trim() !== nome) continue;
    try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch { return null; }
  }
  return null;
}

/** O código que a OpenRouter devolve: texto curto, sem espaço. */
export function codigoValido(v: unknown): v is string {
  return typeof v === "string" && v.length >= 8 && v.length <= 512 && /^[A-Za-z0-9._~-]+$/.test(v);
}
