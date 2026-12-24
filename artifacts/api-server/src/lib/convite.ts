// ─────────────────────────────────────────────────────────────────────────────
// O convite — como alguém entra no JOE sem que ninguém saiba a senha dele
//
// O fluxo: o diretor (ou o gestor, ou você) cadastra a pessoa só com nome,
// e-mail e papel. O JOE cria o login já preso à empresa de quem convidou, com
// uma senha aleatória que ninguém conhece, e um CONVITE: um token de 32 bytes
// que vale 48 horas e uma vez só. O link vai por e-mail (e fica para copiar,
// para quem prefere mandar pelo WhatsApp). Quem abre o link define a própria
// senha e entra direto no portal da empresa dele, no papel que recebeu.
//
// As mesmas proteções do "Esqueci minha senha" (lib/esqueci-senha.ts):
//
//   · Token no banco, só o hash. Quem lê o banco não consegue usar o convite.
//   · Token no FRAGMENTO do link (#convite=...): o navegador não o manda ao
//     servidor ao abrir a página, então ele não cai em log de acesso nenhum.
//   · Endereço do link fora do alcance do navegador (APP_URL ou o host do JOE).
//   · Uso único, conferido no próprio UPDATE: dois cliques ao mesmo tempo não
//     criam duas senhas.
//
// O que NÃO mora aqui: quem pode convidar quem. Isso é a escada de
// lib/equipe.ts, a mesma do cadastro — o convite só muda COMO a senha nasce.
// ─────────────────────────────────────────────────────────────────────────────
import { novoToken, hashDoToken, tokenComFormatoValido } from "./esqueci-senha.ts";

export { novoToken, hashDoToken, tokenComFormatoValido };

export const VALIDADE_CONVITE_HORAS = 48;

export const CONVITE_INVALIDO =
  `Este convite não vale mais: ele expira em ${VALIDADE_CONVITE_HORAS} horas e só funciona uma vez. ` +
  "Peça a quem te convidou para reenviar.";

export function conviteValidoAte(agora: Date): Date {
  return new Date(agora.getTime() + VALIDADE_CONVITE_HORAS * 3600_000);
}

/** O token vai no fragmento (#): o navegador não o manda ao servidor nem a quem ele linkar. */
export function linkDoConvite(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/login#convite=${token}`;
}

/** Em que pé está o convite de uma conta: nenhum, esperando a pessoa, ou vencido. */
export function situacaoDoConvite(
  u: { conviteExpiraEm?: Date | string | null },
  agora: Date = new Date(),
): "pendente" | "expirado" | null {
  if (!u.conviteExpiraEm) return null;
  return new Date(u.conviteExpiraEm).getTime() > agora.getTime() ? "pendente" : "expirado";
}

// ── A senha que a pessoa cria ao aceitar ───────────────────────────────────
//
// Uma conta nova nasce com uma regra um pouco mais firme que a do resto do app
// (6): oito caracteres, com letras e números. A tela mostra as duas condições
// ficando verdes enquanto a pessoa digita, então a regra nunca é surpresa.
export const SENHA_MINIMA_CONVITE = 8;
export const SENHA_MAXIMA_CONVITE = 128;

export type LeituraDeSenha = { ok: true; senha: string } | { ok: false; erro: string };

export function lerSenhaDoConvite(v: unknown): LeituraDeSenha {
  if (typeof v !== "string" || !v) return { ok: false, erro: "Crie a sua senha." };
  if (v.length > SENHA_MAXIMA_CONVITE) {
    return { ok: false, erro: `A senha pode ter no máximo ${SENHA_MAXIMA_CONVITE} caracteres.` };
  }
  if (v.trim().length < SENHA_MINIMA_CONVITE) {
    return { ok: false, erro: `A senha precisa de pelo menos ${SENHA_MINIMA_CONVITE} caracteres.` };
  }
  if (!/[A-Za-zÀ-ÿ]/.test(v) || !/\d/.test(v)) {
    return { ok: false, erro: "Use letras e números na senha." };
  }
  return { ok: true, senha: v };
}

// ── O e-mail ───────────────────────────────────────────────────────────────

const O_QUE_O_PAPEL_FAZ: Record<string, string> = {
  diretor: "dirigir a operação comercial",
  gestor: "gerir a equipe de vendas",
  vendedor: "vender com a equipe",
};

function escapar(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function emailDeConvite(o: {
  nome: string;
  email: string;
  empresa: string;
  papel: string;
  convidante: string;
  link: string;
}): { subject: string; text: string; html: string } {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  const empresa = o.empresa.trim() || "sua empresa";
  const faz = O_QUE_O_PAPEL_FAZ[o.papel] ?? "fazer parte da equipe";
  const subject = `Você foi convidado para a equipe da ${empresa} no JOE`;
  const text = [
    `Olá, ${primeiro}!`,
    "",
    `${o.convidante} convidou você para ${faz} da ${empresa} no JOE.`,
    "",
    `Para ativar o seu acesso e criar a sua senha, abra este link. Ele vale por ${VALIDADE_CONVITE_HORAS} horas e só funciona uma vez:`,
    o.link,
    "",
    `O seu login é ${o.email}. Ninguém além de você vai saber a senha.`,
  ].join("\n");
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;color:#172033;line-height:1.55">
<p style="margin:0 0 12px">Olá, ${escapar(primeiro)}!</p>
<p style="margin:0 0 16px"><strong>${escapar(o.convidante)}</strong> convidou você para ${escapar(faz)} da <strong>${escapar(empresa)}</strong> no JOE.</p>
<p style="margin:0 0 20px"><a href="${escapar(o.link)}" style="display:inline-block;background:#22d3ee;color:#041418;font-weight:700;padding:11px 20px;border-radius:8px;text-decoration:none">Ativar meu acesso</a></p>
<p style="margin:0 0 12px;font-size:13px;color:#64748b">O link vale por ${VALIDADE_CONVITE_HORAS} horas e só funciona uma vez. Se o botão não abrir, copie este endereço no navegador:<br><span style="word-break:break-all">${escapar(o.link)}</span></p>
<p style="margin:0;font-size:13px;color:#64748b">O seu login é ${escapar(o.email)}. Ninguém além de você vai saber a senha.</p>
</div>`;
  return { subject, text, html };
}

/** A mensagem pronta para quem convidou mandar pelo WhatsApp, quando preferir. */
export function mensagemDoConvite(o: { nome: string; empresa: string; link: string }): string {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  return `Olá, ${primeiro}! Você foi convidado para a equipe da ${o.empresa.trim() || "empresa"} no JOE. ` +
    `Ative o seu acesso e crie a sua senha por este link (vale ${VALIDADE_CONVITE_HORAS}h): ${o.link}`;
}
