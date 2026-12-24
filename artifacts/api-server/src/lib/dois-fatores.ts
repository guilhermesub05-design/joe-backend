// ─────────────────────────────────────────────────────────────────────────────
// Verificação em duas etapas (TOTP) — as regras, puras
//
// A senha sozinha abria tudo: a do Master Admin abre as empresas de todos os
// clientes; a de um diretor, a empresa inteira dele. Com a verificação em duas
// etapas, depois da senha o JOE pede o código de 6 dígitos que o app
// autenticador do celular (Google Authenticator, Microsoft Authenticator,
// Authy...) gera a cada 30 segundos. Quem roubou a senha não tem o celular.
//
// O padrão é o TOTP (RFC 6238): HMAC-SHA1 do número do "passo" de 30 s com um
// segredo que o app e o JOE compartilham uma vez, pelo QR. Sem biblioteca: são
// poucas linhas, testadas com os vetores da própria RFC.
//
// Para quem perder o celular, 8 códigos de recuperação, de uso único, mostrados
// uma vez só. O banco guarda só o hash deles.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const PASSO_MS = 30_000;
export const DIGITOS = 6;
/** Quantos passos para trás e para frente valem: o relógio do celular pode estar um pouco fora. */
const JANELA = 1;

export function base32(buf: Buffer): string {
  let bits = 0, valor = 0, s = "";
  for (const byte of buf) {
    valor = (valor << 8) | byte;
    bits += 8;
    while (bits >= 5) { s += BASE32[(valor >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) s += BASE32[(valor << (5 - bits)) & 31];
  return s;
}

export function deBase32(s: string): Buffer {
  const limpo = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, valor = 0;
  const out: number[] = [];
  for (const c of limpo) {
    const i = BASE32.indexOf(c);
    if (i < 0) throw new Error("Segredo em base32 inválido.");
    valor = (valor << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((valor >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Um segredo novo: 160 bits, o tamanho que a RFC recomenda para o SHA-1. */
export function novoSegredo(): string {
  return base32(randomBytes(20));
}

/** O segredo em grupos de 4, para quem digita no app em vez de ler o QR. */
export function segredoLegivel(segredo: string): string {
  return segredo.replace(/(.{4})/g, "$1 ").trim();
}

export function passoDe(ms: number): number {
  return Math.floor(ms / PASSO_MS);
}

/** O código (HOTP, RFC 4226) de um passo. */
export function codigoDoPasso(segredo: string | Buffer, passo: number, digitos = DIGITOS): string {
  const chave = typeof segredo === "string" ? deBase32(segredo) : segredo;
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(passo));
  const h = createHmac("sha1", chave).update(contador).digest();
  const o = h[h.length - 1]! & 0x0f;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 10 ** digitos).padStart(digitos, "0");
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Confere o código de 6 dígitos. Devolve o passo aceito (para guardar) ou null.
 * Um passo já usado não vale de novo: quem viu o código por cima do ombro não
 * entra com ele em seguida.
 */
export function conferirCodigo(segredo: string, codigo: unknown, agoraMs: number, ultimoPasso: number | null): number | null {
  const c = String(codigo ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const atual = passoDe(agoraMs);
  let aceito: number | null = null;
  for (let d = -JANELA; d <= JANELA; d++) {
    const p = atual + d;
    // Confere os três, sempre: o tempo da resposta não diz qual passo bateu.
    if (iguais(codigoDoPasso(segredo, p), c) && (ultimoPasso === null || p > ultimoPasso)) aceito ??= p;
  }
  return aceito;
}

/** O endereço que o QR carrega (o formato que todos os apps autenticadores leem). */
export function uriDoAutenticador(segredo: string, conta: string, emissor = "JOE"): string {
  const rotulo = encodeURIComponent(`${emissor}:${conta}`);
  return `otpauth://totp/${rotulo}?secret=${segredo}&issuer=${encodeURIComponent(emissor)}&algorithm=SHA1&digits=${DIGITOS}&period=${PASSO_MS / 1000}`;
}

// ── Códigos de recuperação ───────────────────────────────────────────────────
// Sem 0/O, 1/I/L: quem copia de um papel não confunde.
const LETRAS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function novosCodigosDeRecuperacao(n = 8): string[] {
  return Array.from({ length: n }, () => {
    const s = Array.from({ length: 8 }, () => LETRAS[randomInt(LETRAS.length)]).join("");
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

export function normalizarRecuperacao(c: unknown): string {
  return String(c ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function hashDaRecuperacao(c: string): string {
  return createHash("sha256").update(normalizarRecuperacao(c), "utf8").digest("hex");
}

/** Usa um código de recuperação: devolve os hashes que sobram, ou null se não bateu. */
export function usarRecuperacao(hashes: readonly string[], codigo: unknown): string[] | null {
  const n = normalizarRecuperacao(codigo);
  if (n.length !== 8) return null;
  const h = hashDaRecuperacao(n);
  const i = hashes.findIndex((x) => iguais(x, h));
  return i < 0 ? null : hashes.filter((_, j) => j !== i);
}

// ── Quem precisa ─────────────────────────────────────────────────────────────
/**
 * melhorias-93: ninguém é obrigado, nem o Master Admin (a pedido dele: o código a cada login dava dor de cabeça).
 * A verificação fica como opção em Meu Perfil para quem quiser, e recomendada à gestão (recomendaDoisFatores).
 */
export function exigeDoisFatores(_papel: string | undefined, _ativa: boolean): boolean {
  return false;
}

/** Recomendada a quem enxerga a empresa inteira. */
export function recomendaDoisFatores(papel: string | undefined): boolean {
  return papel === "admin" || papel === "diretor" || papel === "gestor" || papel === "diretor_financeiro";
}

// ── Desafio do login ─────────────────────────────────────────────────────────
export const DESAFIO_MINUTOS = 5;
export const TENTATIVAS_POR_DESAFIO = 5;
export const FALHAS_ATE_BLOQUEAR = 10;
export const BLOQUEIO_MINUTOS = 15;

export function novoDesafio(): string {
  return randomBytes(32).toString("base64url");
}

export function hashDoDesafio(d: string): string {
  return createHash("sha256").update(d, "utf8").digest("hex");
}

export function desafioComFormatoValido(d: unknown): d is string {
  return typeof d === "string" && /^[A-Za-z0-9_-]{43}$/.test(d);
}
