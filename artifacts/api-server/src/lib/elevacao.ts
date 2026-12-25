// ─────────────────────────────────────────────────────────────────────────────
// A reautenticação do Master Admin — o "sudo" do Command Center
//
// A sessão do Master Admin vale 30 dias. Uma aba esquecida aberta num
// computador emprestado não pode revelar a chave do Gemini, apagar os dados
// de um cliente nem tirar o Copilot do ar de todo mundo. Para essas ações, o
// padrão da AWS: redigitar a senha E o código do app autenticador. Confirmado,
// vale por ELEVACAO_MINUTOS nesta sessão (e só nela — outra aba, outro
// navegador, outro login confirmam de novo).
//
// O que exige: revelar ou trocar uma chave, ligar ou desligar um interruptor
// global, forçar o logout de uma empresa, mudar um plano à mão e apagar os
// dados de uma empresa. Cada confirmação (e cada recusa) vai para a auditoria.
//
// A mensagem de erro não diz QUAL dos dois errou: quem roubou a sessão não
// ganha um oráculo para testar senhas. A auditoria guarda o motivo.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, sessionsTable, usersTable } from "@workspace/db";
import { verifyPassword } from "./password";
import { conferirCodigoDoApp, doisFatoresAtiva } from "./dois-fatores-banco";
import { ELEVACAO_MINUTOS, ESPERA_SENHA_MINUTOS, SENHAS_ERRADAS_ATE_ESPERAR, restanteDaElevacao } from "./command-center-regras";
import { auditarPlataforma } from "./auditoria-plataforma";

const MIN = 60_000;
const NAO_CONFEREM = "A senha ou o código não conferem. Confira os dois e tente de novo.";

export function tokenDaRequisicao(req: Request): string | null {
  const h = req.headers.authorization;
  return h && h.startsWith("Bearer ") ? h.slice(7).trim() || null : null;
}

export function restanteDaSessao(req: Request, agora = Date.now()): number {
  return restanteDaElevacao(req.user?.elevadoAte ?? null, agora);
}

/** Para as rotas sensíveis: sem a confirmação recente, 403 com o pedido de confirmar. */
export function exigirElevacao(req: Request, res: Response): boolean {
  if (restanteDaSessao(req) > 0) return true;
  res.status(403).json({
    error: "Confirme sua identidade (senha e código do app) para continuar. A confirmação vale 5 minutos.",
    exigeIdentidade: true,
  });
  return false;
}

// Senhas erradas por pessoa (nesta instância). O código do app tem a conta
// dele no banco (dez erros e a conta espera); a senha ganha esta.
const senhasErradas = new Map<number, { n: number; ate: number }>();

export type ResultadoDaConfirmacao = { ok: true; ate: Date } | { ok: false; status: number; erro: string };

export async function confirmarIdentidade(req: Request, senha: unknown, codigo: unknown, agora = Date.now()): Promise<ResultadoDaConfirmacao> {
  const u = req.user!;
  const token = tokenDaRequisicao(req);
  if (!token) return { ok: false, status: 401, erro: "Sessão não encontrada. Entre de novo." };
  if (typeof senha !== "string" || !senha || typeof codigo !== "string" || !codigo.trim()) {
    return { ok: false, status: 400, erro: "Digite a sua senha e o código de 6 dígitos do app autenticador." };
  }

  const espera = senhasErradas.get(u.userId);
  if (espera && espera.ate > agora) {
    const min = Math.max(1, Math.ceil((espera.ate - agora) / MIN));
    return { ok: false, status: 429, erro: `Muitas tentativas erradas. Por segurança, espere ${min} ${min === 1 ? "minuto" : "minutos"} e tente de novo.` };
  }
  if (!(await doisFatoresAtiva(u.userId))) {
    return { ok: false, status: 409, erro: "Ative a verificação em duas etapas em Meu Perfil: sem ela não dá para confirmar sua identidade." };
  }

  const [linha] = await db.select({ senha: usersTable.password }).from(usersTable).where(eq(usersTable.id, u.userId)).limit(1);
  const senhaCerta = !!linha && (await verifyPassword(senha, linha.senha));
  if (!senhaCerta) {
    const n = (espera && espera.ate <= agora ? 0 : espera?.n ?? 0) + 1;
    const bloqueou = n >= SENHAS_ERRADAS_ATE_ESPERAR;
    senhasErradas.set(u.userId, { n: bloqueou ? 0 : n, ate: bloqueou ? agora + ESPERA_SENHA_MINUTOS * MIN : 0 });
    await auditarPlataforma({ evento: "SUDO_RECUSADO", operador: u.name, detalhes: `Confirmação de identidade recusada: senha incorreta${bloqueou ? ` (${SENHAS_ERRADAS_ATE_ESPERAR}ª seguida — espera de ${ESPERA_SENHA_MINUTOS} min)` : ""}.` });
    return bloqueou
      ? { ok: false, status: 429, erro: `Muitas tentativas erradas. Por segurança, espere ${ESPERA_SENHA_MINUTOS} minutos e tente de novo.` }
      : { ok: false, status: 401, erro: NAO_CONFEREM };
  }

  const c = await conferirCodigoDoApp(u.userId, codigo.trim(), agora);
  if (!c.ok) {
    await auditarPlataforma({ evento: "SUDO_RECUSADO", operador: u.name, detalhes: `Confirmação de identidade recusada: código do app ${c.bloqueada ? "bloqueado por erros seguidos" : "incorreto"}.` });
    if (c.status === 429) return { ok: false, status: 429, erro: c.erro.replace(/ e entre de novo\.$/, " e tente de novo.") };
    if (c.status === 409) return { ok: false, status: 409, erro: c.erro };
    return { ok: false, status: 401, erro: NAO_CONFEREM };
  }

  senhasErradas.delete(u.userId);
  const ate = new Date(agora + ELEVACAO_MINUTOS * MIN);
  const r = await db.update(sessionsTable).set({ elevadoAte: ate })
    .where(and(eq(sessionsTable.token, token), eq(sessionsTable.userId, u.userId)))
    .returning({ ate: sessionsTable.elevadoAte });
  if (!r.length) return { ok: false, status: 401, erro: "Sessão não encontrada. Entre de novo." };
  await auditarPlataforma({ evento: "SUDO_CONFIRMADO", operador: u.name, detalhes: `Identidade confirmada (senha + código do app): ações sensíveis liberadas por ${ELEVACAO_MINUTOS} minutos nesta sessão.` });
  return { ok: true, ate };
}

/** "Bloquear agora": a elevação acaba antes do prazo. */
export async function encerrarElevacao(req: Request): Promise<void> {
  const token = tokenDaRequisicao(req);
  if (!token || !req.user) return;
  await db.update(sessionsTable).set({ elevadoAte: null }).where(and(eq(sessionsTable.token, token), eq(sessionsTable.userId, req.user.userId)));
}

/** Só para os testes. */
export function zerarSenhasErradas(): void {
  senhasErradas.clear();
}
