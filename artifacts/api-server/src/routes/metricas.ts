// GET /metricas?mes=AAAA-MM — a fonte única de receita, meta e MRR (issue #3).
// A gestão vê a empresa; o vendedor ligado à Equipe vê só a parte dele (os
// negócios e vendas dele, a cota dele). Sem vínculo, 403.
import { Router, type IRouter } from "express";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { carregarMetricas } from "../lib/metricas";
import { lerMes } from "../lib/metricas-regras";

const router: IRouter = Router();

router.get("/metricas", async (req, res): Promise<void> => {
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  const mes = req.query.mes == null ? null : lerMes(req.query.mes);
  if (req.query.mes != null && !mes) { res.status(400).json({ error: "mes inválido: use AAAA-MM." }); return; }
  res.json(await carregarMetricas(ownerId(req), { mes, sellerId: a.tipo === "meus" ? a.sellerId : null }));
});

export default router;
