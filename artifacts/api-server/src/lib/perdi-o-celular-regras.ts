// ───────────────────────────────────────────────────────────
// melhorias-94 — "Perdi o celular": sem o app autenticador e sem os códigos de
// recuperação, a pessoa desliga a verificação em duas etapas por um link no
// e-mail da conta. Aqui só as regras sem banco (testáveis); o envio fica em
// lib/perdi-o-celular.ts e o hash do link em lib/dois-fatores-banco.ts.
//
// Pedir o link exige a senha certa (o desafio do login) ou a sessão aberta (Meu
// Perfil); desligar exige abrir o e-mail. O link vale 30 minutos, uma vez só, e
// o token vai no fragmento (#) — como o de "criar senha nova".
// ───────────────────────────────────────────────────────────
import { VALIDADE_MINUTOS } from "./esqueci-senha.ts";

export const LINK_DESLIGAR_INVALIDO =
  `Este link não vale mais: ele expira em ${VALIDADE_MINUTOS} minutos e só funciona uma vez. ` +
  "Entre com e-mail e senha e peça outro.";
export const MUITOS_LINKS =
  "Já mandamos links para o seu e-mail agora há pouco. Confira a caixa de entrada e o spam, ou espere alguns minutos para pedir outro.";
export const SEM_VERIFICACAO = "A verificação em duas etapas já está desligada nesta conta. Entre só com a senha.";
export const CONTA_SEM_EMAIL = "Esta conta não recebe e-mail. Fale com o suporte do JOE.";

/** O token no fragmento (#): o navegador não o manda ao servidor nem a quem o link abrir. */
export function linkDeDesligar(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/login#desligar2fa=${token}`;
}

/** "leandro@outlook.com" → "l•••••o@outlook.com": a pessoa reconhece a caixa sem o e-mail inteiro na tela. */
export function emailMascarado(email: string): string {
  const arroba = email.lastIndexOf("@");
  const nome = arroba > 0 ? email.slice(0, arroba) : "";
  const dominio = arroba > 0 ? email.slice(arroba + 1) : "";
  if (!nome || !dominio) return "o e-mail da conta";
  if (nome.length <= 2) return `${nome[0]}•@${dominio}`;
  return `${nome[0]}${"•".repeat(Math.min(6, nome.length - 2))}${nome[nome.length - 1]}@${dominio}`;
}

export function mensagemDoEnvio(email: string): string {
  return `Mandamos um link para ${emailMascarado(email)}. Abra o e-mail e confirme. ` +
    `O link vale ${VALIDADE_MINUTOS} minutos e só funciona uma vez.`;
}

const escapar = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function emailDeDesligar(o: { nome: string; email: string; link: string }): { subject: string; text: string; html: string } {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  const subject = "Desligar a verificação em duas etapas no JOE";
  const text = [
    `Olá, ${primeiro}!`,
    "",
    `Recebemos um pedido para desligar a verificação em duas etapas da sua conta no JOE (${o.email}), porque o código do celular não está à mão.`,
    "",
    `Para desligar, abra este link e confirme. Ele vale por ${VALIDADE_MINUTOS} minutos e só funciona uma vez:`,
    o.link,
    "",
    "Depois disso, você entra só com a senha. Se quiser, ativa de novo em Meu Perfil.",
    "",
    "Se não foi você que pediu, não abra o link e troque a sua senha em Esqueci minha senha.",
  ].join("\n");
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;color:#172033;line-height:1.55">
<p style="margin:0 0 12px">Olá, ${escapar(primeiro)}!</p>
<p style="margin:0 0 16px">Recebemos um pedido para desligar a verificação em duas etapas da sua conta no JOE (${escapar(o.email)}), porque o código do celular não está à mão.</p>
<p style="margin:0 0 20px"><a href="${escapar(o.link)}" style="display:inline-block;background:#22d3ee;color:#041418;font-weight:700;padding:11px 20px;border-radius:8px;text-decoration:none">Desligar a verificação</a></p>
<p style="margin:0 0 12px;font-size:13px;color:#64748b">O link vale por ${VALIDADE_MINUTOS} minutos e só funciona uma vez. Depois disso, você entra só com a senha (e pode ativar de novo em Meu Perfil). Se o botão não abrir, copie este endereço no navegador:<br><span style="word-break:break-all">${escapar(o.link)}</span></p>
<p style="margin:0;font-size:13px;color:#64748b">Se não foi você que pediu, não abra o link e troque a sua senha em Esqueci minha senha.</p>
</div>`;
  return { subject, text, html };
}
