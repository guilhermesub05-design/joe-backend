// ─────────────────────────────────────────────────────────────────────────────
//   GET /acessos-da-plataforma — as visitas do suporte JOE (o Master Admin) a
//   esta empresa: quando, o que foi visto, quantas alterações. É da gestão.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter } from "express";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { visitasDaEmpresa } from "../lib/acessos-plataforma-banco";

const router: IRouter = Router();

router.get("/acessos-da-plataforma", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role)) { res.status(403).json({ error: "Os acessos do suporte à empresa são da gestão." }); return; }
  res.json({ visitas: await visitasDaEmpresa(ownerId(req)) });
});

export default router;
