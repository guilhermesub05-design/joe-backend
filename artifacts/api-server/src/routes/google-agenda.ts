// ─────────────────────────────────────────────────────────────────────────────
// O Google Agenda + Meet (lib/google-agenda.ts)
//
//   GET    /google/agenda/retorno    público: o Google devolve o navegador aqui
//   GET    /google/agenda            a situação da conta de quem pergunta
//   POST   /google/agenda/conectar   o endereço do consentimento do Google
//   DELETE /google/agenda            desconectar (revoga no Google e apaga)
//   POST   /meetings/:id/google      tentar de novo pôr a reunião no Google
//
// Cada um conecta a PRÓPRIA conta: ninguém conecta nem desconecta a de outro.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { and, eq } from "drizzle-orm";
import { db, meetingsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { ErroDoGoogle, linkParaConectar, concluirConexao, situacaoDaConta, desconectar, sincronizarReuniao } from "../lib/google-agenda";

const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
const voltar = (req: Request, q: Record<string, string>) => `${base(req).replace(/\/+$/, "")}/app?${new URLSearchParams({ aba: "agenda", ...q }).toString()}`;

// ── A volta do Google (o navegador, sem a sessão do JOE: quem é vem no "state" assinado) ──
export const googleAgendaPublicoRouter: IRouter = Router();
googleAgendaPublicoRouter.get("/google/agenda/retorno", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (typeof req.query.error === "string") {
    res.redirect(302, voltar(req, { google: "erro", motivo: req.query.error === "access_denied" ? "negado" : "falha" }));
    return;
  }
  try {
    await concluirConexao(req.query.state, req.query.code, base(req));
    res.redirect(302, voltar(req, { google: "conectado" }));
  } catch (err) {
    const motivo = err instanceof ErroDoGoogle ? err.codigo : "falha";
    if (!(err instanceof ErroDoGoogle)) req.log?.warn?.({ msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[google agenda] a conexão não foi concluída");
    res.redirect(302, voltar(req, { google: "erro", motivo }));
  }
});

// ── A tela ──────────────────────────────────────────────────────────────────
const router: IRouter = Router();
router.get("/google/agenda", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const s = await situacaoDaConta(req.user!.userId);
  res.json({ ...s, plataforma: req.user?.role === "admin" });
});
router.post("/google/agenda/conectar", async (req, res): Promise<void> => {
  if (req.visitandoPortal) { res.status(403).json({ error: "Visitando o portal de um cliente, não dá para conectar uma agenda." }); return; }
  try { res.json({ url: linkParaConectar(req.user!.userId, ownerId(req), base(req)) }); }
  catch (err) {
    if (err instanceof ErroDoGoogle) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
});
router.delete("/google/agenda", async (req, res): Promise<void> => {
  await desconectar(req.user!.userId);
  res.json({ ok: true, ...(await situacaoDaConta(req.user!.userId)) });
});
router.post("/meetings/:id/google", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id));
  const oid = ownerId(req);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido" }); return; }
  const [m] = await db.select().from(meetingsTable).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid), condDoAlcance(alcance(req), meetingsTable.sellerId))).limit(1);
  if (!m) { res.status(404).json({ error: "Reunião não encontrada" }); return; }
  const g = await sincronizarReuniao(oid, m, { criador: req.user!.userId, quer: true, convidar: true });
  if (!g) { res.status(409).json({ error: "Conecte o Google Agenda (em Agenda & Reuniões) para pôr a reunião na agenda." }); return; }
  if (!g.ok) { res.status(502).json({ error: g.erro, google: g }); return; }
  res.json({ ok: true, google: g });
});

export default router;
