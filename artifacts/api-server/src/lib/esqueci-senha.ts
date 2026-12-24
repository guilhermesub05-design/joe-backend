// ─────────────────────────────────────────────────────────────────────────────
// Esqueci minha senha — as regras, sem banco, para dar para testar
//
// O fluxo: a pessoa digita o e-mail no login → se a conta existe, o JOE grava
// o HASH de um token aleatório com validade de 30 minutos e manda por e-mail um
// link com o token → quem abre o link cria a senha nova → o token é apagado
// (uso único) e as sessões abertas da conta caem.
//
// O que pode dar muito errado, e como este arquivo segura:
//
//   · Descobrir quem tem conta. A resposta é a MESMA exista ou não o e-mail, e
//     sai antes do trabalho (enviar e-mail demora; esperar por ele entregaria a
//     diferença pelo tempo de resposta).
//   · Link envenenado. O endereço do link NUNCA vem do navegador: quem pede o
//     link poderia mandar "https://site-do-golpista" e o e-mail da vítima levaria
//     o token para lá. Ele vem da configuração (APP_URL) ou de uma lista fixa.
//   · Token no banco. Guarda-se só o SHA-256 do token; quem lê o banco não
//     consegue usar o link.
//   · Contas de sistema. admin@joeapp.com e os e-mails antigos do seed não são
//     caixas de correio de ninguém daqui — mandar um link para lá seria entregar
//     o administrador da plataforma a quem for dono daquele domínio.
//   · Pedidos em massa. Limite por e-mail e um teto geral, em memória.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash, randomBytes } from "node:crypto";

export const VALIDADE_MINUTOS = 30;
export const ENDERECO_PADRAO = "https://joeapp.com.br";
const HOSTS_DO_JOE = new Set(["joeapp.com.br", "www.joeapp.com.br"]);

/** Os e-mails que o boot usa para o primeiro admin (lib/seed.ts). Nunca recebem link. */
export const EMAILS_DE_SISTEMA = ["admin@joeapp.com", "admin@b2bapp.com", "admin@ialead.com"];

export const RESPOSTA_GENERICA =
  "Se esse e-mail tiver uma conta no JOE, enviamos um link para criar uma senha nova. " +
  `Ele vale por ${VALIDADE_MINUTOS} minutos. Confira também a caixa de spam.`;

export const LINK_INVALIDO =
  `Este link não vale mais: ele expira em ${VALIDADE_MINUTOS} minutos e só funciona uma vez. ` +
  "Peça outro em Esqueci minha senha.";

/** E-mail como o login guarda: sem espaço nas pontas, minúsculo. Null se não parece e-mail. */
export function normalizarEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  return e;
}

export function ehEmailDeSistema(email: string): boolean {
  return EMAILS_DE_SISTEMA.includes(email.trim().toLowerCase());
}

/** 32 bytes aleatórios; o link leva o token, o banco guarda só o hash. */
export function novoToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashDoToken(token) };
}

export function hashDoToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** O formato exato de novoToken(): 43 caracteres base64url. */
export function tokenComFormatoValido(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);
}

export function validoAte(agora: Date): Date {
  return new Date(agora.getTime() + VALIDADE_MINUTOS * 60_000);
}

/**
 * De onde sai o link. Nunca do corpo da requisição (ver o topo do arquivo):
 * APP_URL quando configurada; senão o próprio host, se for o do JOE ou uma
 * máquina local; senão o endereço oficial.
 */
export function enderecoDoLink(o: { appUrl?: string | null; host?: string | null; protocolo?: string | null }): string {
  const env = (o.appUrl ?? "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(env)) return env;
  const host = (o.host ?? "").trim().toLowerCase();
  if (/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) return `${o.protocolo === "https" ? "https" : "http"}://${host}`;
  if (HOSTS_DO_JOE.has(host)) return `https://${host}`;
  return ENDERECO_PADRAO;
}

/** O token vai no fragmento (#): o navegador não o manda ao servidor nem a quem ele linkar. */
export function linkDeRedefinicao(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/login#redefinir=${token}`;
}

function escapar(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function emailDeRedefinicao(o: { nome: string; email: string; link: string }): { subject: string; text: string; html: string } {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  const subject = "Crie uma senha nova no JOE";
  const text = [
    `Olá, ${primeiro}!`,
    "",
    `Recebemos um pedido para criar uma senha nova para a sua conta no JOE (${o.email}).`,
    "",
    `Para criar a senha, abra este link. Ele vale por ${VALIDADE_MINUTOS} minutos e só funciona uma vez:`,
    o.link,
    "",
    "Se não foi você que pediu, ignore este e-mail: a sua senha atual continua valendo.",
  ].join("\n");
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;color:#172033;line-height:1.55">
<p style="margin:0 0 12px">Olá, ${escapar(primeiro)}!</p>
<p style="margin:0 0 16px">Recebemos um pedido para criar uma senha nova para a sua conta no JOE (${escapar(o.email)}).</p>
<p style="margin:0 0 20px"><a href="${escapar(o.link)}" style="display:inline-block;background:#22d3ee;color:#041418;font-weight:700;padding:11px 20px;border-radius:8px;text-decoration:none">Criar senha nova</a></p>
<p style="margin:0 0 12px;font-size:13px;color:#64748b">O link vale por ${VALIDADE_MINUTOS} minutos e só funciona uma vez. Se o botão não abrir, copie este endereço no navegador:<br><span style="word-break:break-all">${escapar(o.link)}</span></p>
<p style="margin:0;font-size:13px;color:#64748b">Se não foi você que pediu, ignore este e-mail: a sua senha atual continua valendo.</p>
</div>`;
  return { subject, text, html };
}

/** Limite de pedidos por janela deslizante, em memória (um processo só). */
export class Limitador {
  private marcas = new Map<string, number[]>();
  private max: number;
  private janelaMs: number;
  // Sem "parameter properties": o node --experimental-strip-types dos testes
  // não aceita essa sintaxe.
  constructor(max: number, janelaMs: number) {
    this.max = max;
    this.janelaMs = janelaMs;
  }
  permite(chave: string, agora = Date.now()): boolean {
    const desde = agora - this.janelaMs;
    const lista = (this.marcas.get(chave) ?? []).filter((t) => t > desde);
    if (lista.length >= this.max) {
      this.marcas.set(chave, lista);
      return false;
    }
    lista.push(agora);
    this.marcas.set(chave, lista);
    if (this.marcas.size > 5000) this.limpar(agora);
    return true;
  }
  private limpar(agora: number): void {
    const desde = agora - this.janelaMs;
    for (const [k, v] of this.marcas) if (!v.some((t) => t > desde)) this.marcas.delete(k);
  }
}

export const MUITOS_PEDIDOS = "Muitos pedidos para este e-mail. Espere alguns minutos e tente de novo.";

export function textoDoPedido(email: string, resultado: "enviado" | "sem-email" | "sistema" | "falhou"): string {
  const o = {
    enviado: "link enviado por e-mail",
    "sem-email": "envio de e-mail não configurado: chamado aberto para o suporte",
    sistema: "conta de sistema: link não enviado",
    falhou: "o e-mail não saiu: chamado aberto para o suporte",
  }[resultado];
  return `Pedido de senha nova: ${email} (${o})`;
}
