// ───────────────────────────────────────────────────────────
// melhorias-111 — A fila de espera relâmpago, do lado da barbearia (Barbearia › Agenda › o cartão da lista).
//
//   GET    /servicos/barbearia/espera?data=     a lista do dia (com a vaga oferecida a cada um e o "Mandar pelo WhatsApp")
//   POST   /servicos/barbearia/espera           põe alguém na lista { cliente/nome, telefone, servico, barbeiro (0 = tanto faz), data, periodo }
//   DELETE /servicos/barbearia/espera/:id       tira da lista
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { agoraEmBrasilia, dataValida } from "../lib/barbearia-agenda-regras";
import { entrarPelaTela, esperaDoDia, tirarDaEspera } from "../lib/barbearia-espera";

const router: IRouter = Router();
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/espera] falha");
    if (!res.headersSent) res.status(503).json({ error: "Não consegui agora. Tente de novo em instantes." });
  }
};

router.get("/servicos/barbearia/espera", responder(async (req, res) => {
  const data = dataValida(req.query.data) ? req.query.data : agoraEmBrasilia().data;
  res.json({ data, entradas: await esperaDoDia(ownerId(req), data) });
}));
router.post("/servicos/barbearia/espera", responder(async (req, res) => {
  const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  res.status(201).json(await entrarPelaTela(ownerId(req), { ...b, nome: b.nome ?? b.cliente }, req.user?.name ?? null));
}));
router.delete("/servicos/barbearia/espera/:id", responder(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(404).json({ error: "Esta pessoa já não está na lista." }); return; }
  res.json(await tirarDaEspera(ownerId(req), id));
}));

export default router;
