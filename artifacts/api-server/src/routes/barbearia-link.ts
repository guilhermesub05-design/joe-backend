// ───────────────────────────────────────────────────────────
// melhorias-110 — O link para o cliente marcar sozinho, do lado da barbearia (Barbearia › Agenda › o cartão do link).
//
//   GET /servicos/barbearia/link    ligado, o endereço (ou a sugestão), a antecedência, os dias, o WhatsApp e o endereço
//   PUT /servicos/barbearia/link    muda (o que não vier fica como está)
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { gravarLink, painelDoLink } from "../lib/barbearia-link";

const router: IRouter = Router();
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/link] falha");
    if (!res.headersSent) res.status(503).json({ error: "Não consegui agora. Tente de novo em instantes." });
  }
};

router.get("/servicos/barbearia/link", responder(async (req, res) => {
  res.json(await painelDoLink(ownerId(req)));
}));
router.put("/servicos/barbearia/link", responder(async (req, res) => {
  res.json(await gravarLink(ownerId(req), req.body, req.user?.name ?? null));
}));

export default router;
