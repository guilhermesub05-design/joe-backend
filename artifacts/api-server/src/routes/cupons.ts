// ───────────────────────────────────────────────────────────
// melhorias-109 — Central 360º, pacote 2: os cupons (lib/cupons.ts)
//
//   GET  /servicos/barbearia/cupons                 os cupons, os usos e o desconto dado (e os itens que podem ser alvo)
//   POST /servicos/barbearia/cupons                 novo cupom
//   PUT  /servicos/barbearia/cupons/:id             muda o cupom
//   POST /servicos/barbearia/cupons/:id/ligar       { ativo } — desliga (sai das comandas) ou liga de novo
//
// O cupom na comanda (aplicar e tirar) fica em routes/barbearia-caixa.ts, junto da comanda.
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { criarCupom, editarCupom, ligarCupom, painelDosCupons } from "../lib/cupons";

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";
const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[cupons] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

router.get("/servicos/barbearia/cupons", responder(async (req, res) => {
  res.json(await painelDosCupons(ownerId(req)));
}));
router.post("/servicos/barbearia/cupons", responder(async (req, res) => {
  const dono = ownerId(req);
  await criarCupom(dono, req.body);
  res.status(201).json(await painelDosCupons(dono));
}));
router.put("/servicos/barbearia/cupons/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Cupom não encontrado." }); return; }
  const dono = ownerId(req);
  await editarCupom(dono, id, req.body);
  res.json(await painelDosCupons(dono));
}));
router.post("/servicos/barbearia/cupons/:id/ligar", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Cupom não encontrado." }); return; }
  const dono = ownerId(req);
  await ligarCupom(dono, id, (req.body as { ativo?: unknown } | undefined)?.ativo !== false);
  res.json(await painelDosCupons(dono));
}));

export default router;
