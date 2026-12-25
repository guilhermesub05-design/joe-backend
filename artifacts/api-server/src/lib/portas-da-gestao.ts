// ─────────────────────────────────────────────────────────────────────────────
// O que é da gestão, valendo no servidor
//
// A auditoria de outubro/2026 achou, dentro de uma mesma empresa, rotas que
// mexem na operação inteira respondendo a qualquer login: um vendedor apagava o
// funil todo (DELETE /leads/all), lançava venda para si mesmo, inflava a
// própria receita e excluía colegas da Equipe. A tela só mostra esses botões
// para a gestão — mas a rota atendia quem chamasse, pelo console do navegador.
//
// Estas portas são montadas em routes/index.ts, cada uma no MÉTODO e no CAMINHO
// exatos que guarda, antes dos subrouters. Nada vizinho fecha junto: GET
// /sellers continua aberto, porque é ele que põe o nome do vendedor no card do
// Kanban.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { ehGestao, ehDiretoria, operaFinanceiro } from "./permissoes.ts";

export const SO_GESTAO = "Só a gestão da empresa (diretor ou gestor) pode fazer isso.";

/** Diretor, gestor ou o Master Admin. Vendedor (e papel desconhecido) recebe 403. */
export function soGestao(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.role) {
    res.status(401).json({ error: "Não autenticado. Faça login novamente." });
    return;
  }
  if (!ehGestao(req.user.role)) {
    res.status(403).json({ error: SO_GESTAO });
    return;
  }
  next();
}

export const SO_FINANCEIRO = "Só a gestão da empresa ou o Diretor Financeiro pode fazer isso.";

/** O Hub Financeiro: a gestão (diretor, gestor, Master Admin) e o Diretor Financeiro. */
export function soQuemOperaOFinanceiro(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.role) {
    res.status(401).json({ error: "Não autenticado. Faça login novamente." });
    return;
  }
  if (!operaFinanceiro(req.user.role)) {
    res.status(403).json({ error: SO_FINANCEIRO });
    return;
  }
  next();
}

export const SO_DIRETORIA = "Só a diretoria da empresa pode ver isso.";

/** Diretor ou o Master Admin: a Governança (quem confere não é quem opera). */
export function soDiretoria(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.role) {
    res.status(401).json({ error: "Não autenticado. Faça login novamente." });
    return;
  }
  if (!ehDiretoria(req.user.role)) {
    res.status(403).json({ error: SO_DIRETORIA });
    return;
  }
  next();
}

/**
 * Para rotas /sellers/:id/...: a pessoa pode mexer no PRÓPRIO cadastro da
 * Equipe (o login ligado a ele pelo e-mail); no dos outros, só passando pela
 * porta indicada.
 */
export function oProprioOu(porta: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const id = Number(req.params.id);
    if (typeof req.sellerId === "number" && req.sellerId > 0 && id === req.sellerId) {
      next();
      return;
    }
    return porta(req, res, next);
  };
}
