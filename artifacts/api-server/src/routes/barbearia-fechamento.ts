// ───────────────────────────────────────────────────────────
// melhorias-112 — Barbearia Pro: o fechamento do dia e as metas do mês (lib/barbearia-fechamento.ts).
//
//   GET  /servicos/barbearia/fechamento?data=      as contas do dia, as metas do mês até ele, o dia fechado e o resumo falado
//   POST /servicos/barbearia/fechamento            fecha o dia { data, troco, contado, nota } (a conferência da gaveta)
//   PUT  /servicos/barbearia/metas                 { barbearia, barbeiros: { <id>: valor }, data } — em branco, sem meta
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { agoraEmBrasilia, dataValida } from "../lib/barbearia-agenda-regras";
import { fechamentoDoDia, fecharODia, gravarMetas } from "../lib/barbearia-fechamento";

const router: IRouter = Router();
const corpo = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {});
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/fechamento] falha");
    if (!res.headersSent) res.status(503).json({ error: "Não consegui agora. Tente de novo em instantes." });
  }
};
/** O dia pedido, de hoje para trás (o dia que ainda não chegou abre hoje). */
const diaDe = (v: unknown): string => { const hoje = agoraEmBrasilia().data; return dataValida(v) && v <= hoje ? v : hoje; };

router.get("/servicos/barbearia/fechamento", responder(async (req, res) => {
  res.json(await fechamentoDoDia(ownerId(req), diaDe(req.query.data)));
}));
router.post("/servicos/barbearia/fechamento", responder(async (req, res) => {
  res.status(201).json(await fecharODia(ownerId(req), corpo(req), req.user?.name ?? null));
}));
router.put("/servicos/barbearia/metas", responder(async (req, res) => {
  const b = corpo(req);
  res.json(await gravarMetas(ownerId(req), b, req.user?.name ?? null, diaDe(b.data)));
}));

export default router;
