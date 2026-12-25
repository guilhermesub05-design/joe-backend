import { Router, type IRouter, type Request } from "express";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { ehGestao } from "../lib/permissoes";
import {
  followupsAguardando, enviarFollowup, descartarFollowup, configDoFollowup, salvarConfigDoFollowup, marcarEnviadoNoCelular, type Recorte,
} from "../lib/followup";

// ── O follow-up automático de propostas (lib/followup.ts) ────────────────────
// Fica em /proposals/..., atrás das mesmas portas das Propostas (o plano e o
// módulo). Registrado ANTES do router das propostas: lá, /proposals/:id pegaria
// "followups" como se fosse um número.
const router: IRouter = Router();

function recorte(req: Request): Recorte {
  const a = alcance(req);
  if (a.tipo === "todos") return { todos: true };
  if (a.tipo === "nada") return null;
  return { todos: false, sellerId: a.sellerId, nome: req.user?.name ?? "" };
}
const quem = (req: Request) => req.user?.name ?? "Usuário";
const idDe = (req: Request) => { const n = Number(req.params.id); return Number.isSafeInteger(n) && n > 0 ? n : null; };

router.get("/proposals/followups", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await followupsAguardando(ownerId(req), recorte(req)));
});

router.get("/proposals/followups/config", async (req, res): Promise<void> => {
  res.json({ ...(await configDoFollowup(ownerId(req))), pode_editar: ehGestao(req.user?.role) });
});

router.post("/proposals/followups/config", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role)) { res.status(403).json({ error: "Só a gestão muda a cadência do follow-up." }); return; }
  res.json({ ...(await salvarConfigDoFollowup(ownerId(req), req.body ?? {})), pode_editar: true });
});

router.post("/proposals/followups/:id/enviar", async (req, res): Promise<void> => {
  const id = idDe(req);
  if (!id) { res.status(400).json({ error: "Qual follow-up?" }); return; }
  const r = await enviarFollowup(ownerId(req), id, recorte(req), quem(req), { mensagem: req.body?.mensagem, assunto: req.body?.assunto });
  if ("erro" in r) { res.status(r.status).json({ error: r.erro, manual: r.manual === true }); return; }
  res.json({ ok: true });
});

// O WhatsApp do JOE estava desconectado: a pessoa mandou pelo celular e confirma aqui.
router.post("/proposals/followups/:id/enviado-no-celular", async (req, res): Promise<void> => {
  const id = idDe(req);
  if (!id) { res.status(400).json({ error: "Qual follow-up?" }); return; }
  const r = await marcarEnviadoNoCelular(ownerId(req), id, recorte(req), quem(req), { mensagem: req.body?.mensagem });
  if ("erro" in r) { res.status(r.status).json({ error: r.erro }); return; }
  res.json({ ok: true });
});

router.post("/proposals/followups/:id/descartar", async (req, res): Promise<void> => {
  const id = idDe(req);
  if (!id) { res.status(400).json({ error: "Qual follow-up?" }); return; }
  if (!(await descartarFollowup(ownerId(req), id, recorte(req), quem(req)))) { res.status(404).json({ error: "Este follow-up não está mais esperando aprovação." }); return; }
  res.json({ ok: true });
});

export default router;
