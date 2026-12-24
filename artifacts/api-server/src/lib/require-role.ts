import type { Request, Response, NextFunction } from "express";

/** Quem está pedindo — só o que as rotas usam (id, nome, e-mail e papel). */
export type UsuarioDoPedido = { id: number; name: string; email: string; role: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: UsuarioDoPedido;
    }
  }
}

// Resolves the requesting user from the AUTHENTICATED session (req.user, set by
// requireAuth). The role comes from the DB on every request (getSession joins
// `users`). The legacy `x-user-email` header is intentionally ignored: it is
// client-supplied and was spoofable (privilege escalation).
//
// Sem consulta a mais: a sessão desta requisição (getSession, lib/auth.ts) já
// leu id, nome, e-mail e papel de `users` — agora mesmo, não no dia do login.
// Reler a linha inteira aqui era uma ida a mais ao banco (um vaivém inteiro em
// produção) em toda tela de Configurações, Usuários e Perfis, para chegar aos
// mesmos três campos que as rotas usam.
export async function resolveUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const s = req.user;
  if (s && s.role !== "media" && Number.isSafeInteger(s.userId) && s.userId > 0) {
    req.authUser = { id: s.userId, name: s.name, email: s.email, role: s.role };
  }
  next();
}

// Guards a route so only the listed roles may access it.
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: "Não autenticado. Faça login novamente." });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: "Você não tem permissão para esta ação." });
      return;
    }
    next();
  };
}
