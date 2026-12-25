// ───────────────────────────────────────────────────────────
// melhorias-94 — "Perdi o celular": mandar o link que desliga a verificação em
// duas etapas e confirmar pelo link. As regras e os textos estão em
// lib/perdi-o-celular-regras.ts.
// ───────────────────────────────────────────────────────────
import { eq } from "drizzle-orm";
import type { Request } from "express";
import { db, usersTable, auditLogsTable } from "@workspace/db";
import { enviarPelaPlataforma } from "./email-plataforma";
import { novoToken, hashDoToken, validoAte, enderecoDoLink, ehEmailDeSistema, Limitador } from "./esqueci-senha";
import { guardarLinkDeDesligar, desligarPeloLink } from "./dois-fatores-banco";
import { marcaDoHost } from "./dominio";
import { linkDeDesligar, emailDeDesligar, mensagemDoEnvio, MUITOS_LINKS, SEM_VERIFICACAO, CONTA_SEM_EMAIL } from "./perdi-o-celular-regras";

// Três e-mails por conta a cada meia hora: ninguém lota a caixa de ninguém.
const porConta = new Limitador(3, 30 * 60_000);
const noTotal = new Limitador(300, 10 * 60_000);

export type Resposta = { status: number; corpo: Record<string, unknown> };

const daConta = async (userId: number) =>
  (await db.select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role, companyId: usersTable.companyId })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1))[0];

/** Manda o link para o e-mail da conta. Quem chama já provou a senha (o desafio do login) ou tem a sessão aberta. */
export async function mandarLinkDeDesligar(req: Request, userId: number): Promise<Resposta> {
  const u = await daConta(userId);
  if (!u) return { status: 401, corpo: { error: "Conta não encontrada. Entre de novo.", recomecar: true } };
  if (ehEmailDeSistema(u.email)) return { status: 422, corpo: { error: CONTA_SEM_EMAIL } };
  if (!porConta.permite(String(u.id)) || !noTotal.permite("*")) return { status: 429, corpo: { error: MUITOS_LINKS } };
  const { token, hash } = novoToken();
  if (!(await guardarLinkDeDesligar(u.id, hash, validoAte(new Date())))) return { status: 409, corpo: { error: SEM_VERIFICACAO } };
  // O link volta para o endereço onde a pessoa está (o da empresa, se for o caso), como o de "criar senha nova".
  const doEndereco = await marcaDoHost(req.get("host")).catch(() => null);
  const base = doEndereco ? `https://${doEndereco.host}` : enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
  try {
    await enviarPelaPlataforma({ to: [u.email], ...emailDeDesligar({ nome: u.name, email: u.email, link: linkDeDesligar(base, token) }) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    req.log.error({ err }, "[2fa] não consegui mandar o link de desligar a verificação");
    return { status: 503, corpo: { error: /não configurado/i.test(msg)
      ? "O envio de e-mail do JOE não está configurado. Use um código de recuperação ou fale com o suporte."
      : "Não consegui mandar o e-mail agora. Tente de novo em instantes." } };
  }
  await db.insert(auditLogsTable).values({
    ownerId: u.companyId ?? null, operador: u.name, evento: "2FA_LINK_ENVIADO", plataforma: u.role === "admin",
    detalhes: `Pediu o link para desligar a verificação em duas etapas (sem o celular): ${u.email}`,
  }).catch((err) => req.log.error({ err }, "[2fa] falha ao gravar a auditoria do link"));
  return { status: 200, corpo: { success: true, mensagem: mensagemDoEnvio(u.email) } };
}

/** O link aberto e confirmado: desliga a verificação. null = link vencido, já usado ou de mentira. */
export async function desligarPeloLinkDoEmail(token: string): Promise<{ email: string } | null> {
  const userId = await desligarPeloLink(hashDoToken(token));
  if (!userId) return null;
  const u = await daConta(userId);
  await db.insert(auditLogsTable).values({
    ownerId: u?.companyId ?? null, operador: u?.name ?? "JOE", evento: "2FA_DESLIGADA_PELO_LINK", plataforma: u?.role === "admin",
    detalhes: `Verificação em duas etapas desligada pelo link do e-mail: ${u?.email ?? `conta #${userId}`}`,
  }).catch(() => { /* a auditoria não desfaz o que a pessoa pediu */ });
  return { email: u?.email ?? "" };
}
