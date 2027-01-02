// ─────────────────────────────────────────────────────────────────────
// A conexão com a Meta (lib/meta.ts)
//   públicas:  GET /meta/retorno (volta do login), GET|POST /meta/webhook (assinado), POST /meta/exclusao-dados e
//              POST /meta/desautorizar (signed_request), GET /meta/exclusao (situação do pedido de exclusão)
//   com login: GET /meta (situação), POST /meta/conectar, DELETE /meta, PUT /meta/permissoes,
//              GET|POST /meta/acoes, POST /meta/acoes/:id/(aprovar|recusar), GET /meta/auditoria
// Conectar, desconectar, permissões e decisões são da diretoria; a gestão vê.
// ─────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { ehDiretoria, ehGestao } from "../lib/permissoes";
import { assinaturaConfere, lerCookie, lerSignedRequest } from "../lib/meta-regras";
import * as meta from "../lib/meta";

const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol }).replace(/\/+$/, "");
const voltar = (req: Request, q: Record<string, string>) => `${base(req)}/app?${new URLSearchParams({ aba: "settings", ...q }).toString()}`;
const nomeDe = async (uid: number) => (await db.select({ n: usersTable.name }).from(usersTable).where(eq(usersTable.id, uid)).limit(1))[0]?.n ?? "Usuário";

export const metaPublicoRouter: IRouter = Router();
metaPublicoRouter.get("/meta/retorno", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (typeof req.query.error === "string") { res.redirect(302, voltar(req, { meta: "erro", motivo: "negado" })); return; }
  try {
    await meta.concluirConexao(req.query.state, req.query.code, base(req), nomeDe, lerCookie(req.headers.cookie, "joe_meta_v"));
    res.setHeader("Set-Cookie", "joe_meta_v=; Path=/api/meta; Max-Age=0; HttpOnly; SameSite=Lax");
    res.redirect(302, voltar(req, { meta: "conectado" }));
  }
  catch (err) {
    const motivo = err instanceof meta.ErroDaMeta ? err.codigo : "falha";
    req.log?.warn?.({ msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[meta] a conexão não foi concluída");
    res.redirect(302, voltar(req, { meta: "erro", motivo }));
  }
});
metaPublicoRouter.get("/meta/webhook", (req, res): void => {
  const c = meta.config();
  if (c?.verifyToken && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === c.verifyToken) { res.status(200).type("text/plain").send(String(req.query["hub.challenge"] ?? "")); return; }
  res.status(403).type("text/plain").send("O token de verificação não confere.");
});
metaPublicoRouter.post("/meta/webhook", async (req, res): Promise<void> => {
  const c = meta.config();
  const cru = (req as Request & { corpoCru?: Buffer }).corpoCru;
  if (!c || !assinaturaConfere(cru, req.headers["x-hub-signature-256"], c.appSecret)) { res.status(401).json({ ok: false }); return; }
  const b = req.body as { object?: unknown; entry?: unknown[] };
  // Primeiro guarda na fila (banco), depois responde: nada se perde num restart; a fila entrega uma vez só.
  try { await meta.enfileirarAviso(req.body); }
  catch { res.status(500).json({ ok: false }); return; } // 500: a Meta manda de novo
  await meta.guardarAviso(String(b?.object ?? ""), Array.isArray(b?.entry) ? b.entry.length : 0);
  res.json({ ok: true });
  meta.acordarFila();
});
async function porSignedRequest(req: Request, motivo: "exclusao" | "desautorizou") {
  const c = meta.config();
  const dados = c ? lerSignedRequest((req.body as { signed_request?: unknown })?.signed_request, c.appSecret) : null;
  if (!dados?.user_id) return null;
  return meta.excluirDadosDoUsuarioMeta(String(dados.user_id), motivo);
}
metaPublicoRouter.post("/meta/exclusao-dados", async (req, res): Promise<void> => {
  const r = await porSignedRequest(req, "exclusao");
  if (!r) { res.status(400).json({ error: "Pedido inválido." }); return; }
  res.json({ url: `${base(req)}/api/meta/exclusao?codigo=${r.codigo}`, confirmation_code: r.codigo });
});
metaPublicoRouter.post("/meta/desautorizar", async (req, res): Promise<void> => {
  const r = await porSignedRequest(req, "desautorizou");
  res.status(r ? 200 : 400).json({ ok: !!r });
});
metaPublicoRouter.get("/meta/exclusao", async (req, res): Promise<void> => {
  const s = await meta.situacaoDaExclusao(req.query.codigo);
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Exclusão de dados — JOE</title><body style="font-family:system-ui;max-width:560px;margin:40px auto;padding:0 16px">
<h1 style="font-size:20px">Exclusão de dados da Meta</h1><p>${s ? `Pedido concluído: os dados da conexão com a Meta foram apagados do JOE em ${new Date(s.em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` : "Não encontramos esse pedido."}</p></body>`);
});

const router: IRouter = Router();
const erro = (res: import("express").Response, err: unknown) => {
  if (err instanceof meta.ErroDaMeta) { res.status(err.status).json({ error: err.message, codigo: err.codigo }); return; }
  throw err;
};
const diretoria = (req: Request, res: import("express").Response) => {
  if (ehDiretoria(req.user?.role as never) && !req.visitandoPortal) return true;
  res.status(403).json({ error: "Só a diretoria da empresa mexe na conexão com a Meta." }); return false;
};
router.get("/meta", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role as never)) { res.status(403).json({ error: "Só a gestão vê a conexão com a Meta." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json({ ...(await meta.situacaoCompleta(ownerId(req))), podeMexer: ehDiretoria(req.user?.role as never) });
});
router.post("/meta/conectar", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  try {
    const { url, vinculo } = await meta.linkParaConectar(ownerId(req), req.user!.userId, base(req));
    const seguro = req.secure || String(req.headers["x-forwarded-proto"] ?? "").startsWith("https");
    res.setHeader("Set-Cookie", `joe_meta_v=${encodeURIComponent(vinculo)}; Path=/api/meta; Max-Age=900; HttpOnly; SameSite=Lax${seguro ? "; Secure" : ""}`);
    res.json({ url });
  } catch (e) { erro(res, e); }
});
router.delete("/meta", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  const r = await meta.desconectar(ownerId(req), req.user?.name ?? "Usuário");
  res.json({ ok: true, ...r });
});
router.get("/meta/paginas", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  try { res.json({ paginas: await meta.listarPaginas(ownerId(req)) }); } catch (e) { erro(res, e); }
});
router.post("/meta/pagina", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  try { res.json({ ok: true, ...(await meta.escolherPagina(ownerId(req), req.body?.pageId, req.user?.name ?? "Usuário")) }); } catch (e) { erro(res, e); }
});
router.put("/meta/permissoes", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  res.json({ ok: true, permissoes: await meta.salvarPermissoes(ownerId(req), req.body?.permissoes ?? {}, req.user?.name ?? "Usuário") });
});
router.get("/meta/acoes", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role as never)) { res.status(403).json({ error: "Só a gestão." }); return; }
  res.json({ acoes: await meta.listarAcoes(ownerId(req)) });
});
router.post("/meta/acoes", async (req, res): Promise<void> => {
  // Preparar ação também exige papel no servidor (a gestão), com a Meta ligada ou não.
  if (!ehGestao(req.user?.role as never) || req.visitandoPortal) { res.status(403).json({ error: "Só a gestão prepara ações da Meta." }); return; }
  try { res.json({ ok: true, id: await meta.prepararAcao(ownerId(req), req.body ?? {}, `${req.user?.name ?? "Usuário"} (assistente)`) }); } catch (e) { erro(res, e); }
});
router.post("/meta/acoes/:id/:decisao", async (req, res): Promise<void> => {
  if (!diretoria(req, res)) return;
  const d = req.params.decisao;
  if (d !== "aprovar" && d !== "recusar") { res.status(404).json({ error: "?" }); return; }
  try { await meta.decidirAcao(ownerId(req), req.params.id, d === "aprovar", req.user?.name ?? "Usuário"); res.json({ ok: true }); } catch (e) { erro(res, e); }
});
router.get("/meta/auditoria", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role as never)) { res.status(403).json({ error: "Só a gestão." }); return; }
  res.json({ eventos: await meta.auditoria(ownerId(req)) });
});
export default router;
