// ─────────────────────────────────────────────────────────────────────────────
// A exclusão de conta a pedido (lib/exclusao.ts)
//
//   GET    /me/exclusao                      o pedido em aberto e o que sairia (quem está logado)
//   POST   /me/exclusao                      pedir pelo app
//   DELETE /me/exclusao                      desistir do pedido
//   POST   /publico/exclusao                 pedir pela página (sem login; vale depois do e-mail)
//   POST   /publico/exclusao/confirmar       o link do e-mail
//   GET    /admin/exclusoes                  os pedidos (Command Center)
//   POST   /admin/exclusoes/:id/concluir     excluir (identidade confirmada; a empresa pede o nome digitado)
//   POST   /admin/exclusoes/:id/recusar      não atender, com o motivo (vai no e-mail)
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { exigirElevacao } from "../lib/elevacao";
import { enderecoDoLink, Limitador } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";
import { confirmacaoDoNome } from "../lib/command-center-regras";
import {
  ErroDaExclusao, PRAZO_DIAS, concluir, confirmarPelaWeb, desistir, listarPedidos, pedidoEmAberto, pedidoJSON, pedirPeloApp, pedirPelaWeb, recusar,
} from "../lib/exclusao";

const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function responderErro(res: Response, err: unknown): void {
  if (err instanceof ErroDaExclusao) { res.status(err.status).json({ error: err.message }); return; }
  throw err;
}

// ── A página pública ────────────────────────────────────────────────────────
export const exclusaoPublicaRouter: IRouter = Router();
const porIp = new Limitador(5, 60 * 60_000);
const porEmail = new Limitador(3, 24 * 60 * 60_000);

exclusaoPublicaRouter.post("/publico/exclusao", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  const email = texto(req.body?.email, 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: "Informe o e-mail da conta." }); return; }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (!porIp.permite(ip)) { res.status(429).json({ error: "Muitos pedidos deste endereço. Tente de novo em uma hora." }); return; }
  // Sempre a mesma resposta: a página não conta se o e-mail tem conta no JOE.
  if (porEmail.permite(email)) {
    const base = enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
    await pedirPelaWeb({ email, motivo: texto(req.body?.motivo, 500), base }).catch((err) => req.log?.warn?.({ msg: (err as Error)?.message }, "[exclusão] pedido pela página não registrado"));
  }
  res.json({ ok: true, mensagem: "Se houver uma conta do JOE com esse e-mail, chega lá um link para confirmar o pedido (vale por 48 horas)." });
});

exclusaoPublicaRouter.post("/publico/exclusao/confirmar", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  const p = await confirmarPelaWeb(texto(req.body?.token, 100));
  if (!p) { res.status(400).json({ error: "Este link não vale mais (já foi usado ou passou de 48 horas). Peça de novo na página." }); return; }
  res.json({ ok: true, prazo_dias: PRAZO_DIAS, alcance: p.alcance });
});

// ── Quem está logado ────────────────────────────────────────────────────────
const router: IRouter = Router();

router.get("/me/exclusao", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const uid = req.user!.userId;
  const [u] = await db.select({ role: usersTable.role, companyId: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, uid)).limit(1);
  const outros = u?.companyId ? await db.select({ role: usersTable.role }).from(usersTable).where(and(eq(usersTable.companyId, u.companyId), sql`${usersTable.id} <> ${uid}`)) : [];
  const empresaInteira = !outros.length || (u?.role === "diretor" && !outros.some((o) => o.role === "diretor"));
  res.json({ pedido: pedidoJSON(await pedidoEmAberto(uid)), alcance: empresaInteira ? "empresa" : "pessoa", outras_pessoas: outros.length, prazo_dias: PRAZO_DIAS, pode: u?.role !== "admin" });
});

router.post("/me/exclusao", async (req, res): Promise<void> => {
  if (req.visitandoPortal) { res.status(403).json({ error: "Visitando o portal de um cliente, não dá para pedir a exclusão da conta dele." }); return; }
  try {
    const p = await pedirPeloApp({ userId: req.user!.userId, motivo: texto(req.body?.motivo, 500) });
    res.status(201).json({ pedido: pedidoJSON(p) });
  } catch (err) { responderErro(res, err); }
});

router.delete("/me/exclusao", async (req, res): Promise<void> => {
  res.json({ ok: await desistir(req.user!.userId) });
});

// ── O Command Center ────────────────────────────────────────────────────────
const quem = (req: Request): string => req.user?.name ?? "Master Admin";

router.get("/admin/exclusoes", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const lista = await listarPedidos();
  const empresas = [...new Set(lista.filter((p) => p.status === "aberto" && p.empresaId).map((p) => p.empresaId!))];
  const pessoas = empresas.length
    ? await db.select({ empresa: usersTable.companyId, n: sql<number>`count(*)::int` }).from(usersTable).where(inArray(usersTable.companyId, empresas)).groupBy(usersTable.companyId)
    : [];
  const nPessoas = new Map(pessoas.map((p) => [p.empresa, Number(p.n)]));
  res.json({ pedidos: lista.map((p) => ({ ...pedidoJSON(p), pessoas_na_empresa: p.empresaId ? nPessoas.get(p.empresaId) ?? 0 : 0 })), prazo_dias: PRAZO_DIAS });
});

router.post("/admin/exclusoes/:id/concluir", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Pedido inválido." }); return; }
  try {
    const p = await concluir({ id, porQuem: quem(req), matrizDoPedido: ownerId(req), confirmacao: req.body?.confirmacao, confereNome: confirmacaoDoNome });
    res.json({ pedido: pedidoJSON(p) });
  } catch (err) { responderErro(res, err); }
});

router.post("/admin/exclusoes/:id/recusar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const id = Number(req.params.id);
  const nota = texto(req.body?.nota, 500);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Pedido inválido." }); return; }
  if (nota.length < 5) { res.status(400).json({ error: "Escreva o motivo: ele vai no e-mail para a pessoa." }); return; }
  try {
    res.json({ pedido: pedidoJSON(await recusar({ id, porQuem: quem(req), nota })) });
  } catch (err) { responderErro(res, err); }
});

export default router;
