// ───────────────────────────────────────────────────────────
// melhorias-108 — Central 360º, pacote 1: a Ficha 360º do cliente (lib/clientes-360.ts)
//
//   GET /servicos/barbearia/clientes?busca&filtro&ordem     todos os clientes (pelo WhatsApp), com a situação
//   GET /servicos/barbearia/clientes/:chave                 a ficha: o consumo, o tempo de volta, as preferências e a linha do tempo
//                                                           (:chave é o DDD e os 8 últimos números, ou o WhatsApp inteiro)
//   PUT /servicos/barbearia/clientes/:chave                 { nome, email, dia, mes, ano, preferencia }
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { fichaDoCliente, gravarDadosDoCliente, listaDeClientes } from "../lib/clientes-360";

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[clientes-360] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

router.get("/servicos/barbearia/clientes", responder(async (req, res) => {
  res.json(await listaDeClientes(ownerId(req), { busca: req.query.busca, filtro: req.query.filtro, ordem: req.query.ordem }));
}));
router.get("/servicos/barbearia/clientes/:chave", responder(async (req, res) => {
  res.json(await fichaDoCliente(ownerId(req), req.params.chave));
}));
router.put("/servicos/barbearia/clientes/:chave", responder(async (req, res) => {
  res.json(await gravarDadosDoCliente(req, ownerId(req), req.params.chave, req.body));
}));

export default router;
