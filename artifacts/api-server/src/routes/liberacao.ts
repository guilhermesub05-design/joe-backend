// ───────────────────────────────────────────────────────────
// Os cadastros que esperam a liberação do Master Admin (melhorias-50, lib/liberacao.ts)
//
//   GET  /admin/cadastros                 os cadastros pelo site (os pendentes primeiro) e quantos esperam
//   POST /admin/cadastros/:id/aprovar     libera o teste do Pro de 14 dias
//   POST /admin/cadastros/:id/recusar     continua no Gratuito, sem teste
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { exigePlataforma } from "../lib/tenant";
import { listarCadastros, aprovarCadastro, recusarCadastro, ErroLiberacao } from "../lib/liberacao";

const router: IRouter = Router();

router.get("/admin/cadastros", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(await listarCadastros());
});

async function decidirPedido(req: Request, res: Response, acao: "aprovar" | "recusar"): Promise<void> {
  if (!exigePlataforma(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const quem = { id: req.user!.userId, nome: req.user?.name ?? "Master Admin" };
  try {
    if (acao === "aprovar") res.json({ ok: true, ...(await aprovarCadastro(id, quem)) });
    else { await recusarCadastro(id, quem); res.json({ ok: true }); }
  } catch (err) {
    if (err instanceof ErroLiberacao) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
}
router.post("/admin/cadastros/:id/aprovar", (req, res) => decidirPedido(req, res, "aprovar"));
router.post("/admin/cadastros/:id/recusar", (req, res) => decidirPedido(req, res, "recusar"));

export default router;
