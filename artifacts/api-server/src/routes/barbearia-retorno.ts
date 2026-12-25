// ───────────────────────────────────────────────────────────
// melhorias-107 — Barbearia Pro, pacote 4: Retenção e vendas (lib/barbearia-retorno.ts)
//
//   GET  /servicos/barbearia/retorno                         "Hora de voltar" e "Recompra", com a mensagem pronta
//   POST /servicos/barbearia/retorno/contato                 { telefone, cliente, tipo: voltar|recompra, produto_id }
//   GET  /servicos/barbearia/comandas/:id/cliente            a memória do corte, o tempo de volta e as sugestões
//   PUT  /servicos/barbearia/comandas/:id/memoria            { nota } — como foi feito hoje (em branco, apaga)
//   PUT  /servicos/barbearia/comandas/:id/preferencia        { texto } — a preferência fixa do cliente
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { clienteDaComanda, gravarMemoria, gravarPreferencia, painelDoRetorno, registrarContato } from "../lib/barbearia-retorno";

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";
const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const corpo = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {});
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/retorno] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

router.get("/servicos/barbearia/retorno", responder(async (req, res) => {
  res.json(await painelDoRetorno(ownerId(req)));
}));
router.post("/servicos/barbearia/retorno/contato", responder(async (req, res) => {
  const dono = ownerId(req);
  await registrarContato(req, dono, corpo(req));
  res.status(201).json(await painelDoRetorno(dono));
}));

router.get("/servicos/barbearia/comandas/:id/cliente", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.json(await clienteDaComanda(ownerId(req), id));
}));
router.put("/servicos/barbearia/comandas/:id/memoria", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.json(await gravarMemoria(req, ownerId(req), id, corpo(req).nota));
}));
router.put("/servicos/barbearia/comandas/:id/preferencia", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.json(await gravarPreferencia(req, ownerId(req), id, corpo(req).texto));
}));

export default router;
