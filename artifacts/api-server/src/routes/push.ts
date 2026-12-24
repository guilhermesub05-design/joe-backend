import { Router, type IRouter, type Request } from "express";
import { db, pushTokensTable, usersTable, auditLogsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { exigePlataforma, ownerId } from "../lib/tenant";
import { exigirElevacao } from "../lib/elevacao";
import { lerChaveP8, lerKeyId } from "../lib/loja-apple-regras";
import { lerAssinaturaWeb, lerPreferencias, lerTeamId, lerTokenApns, mudarPreferencias, rotuloDoAparelho } from "../lib/push-regras";
import {
  aparelhosDe, apagarChaveApns, chavesVapid, configApns, enderecoDeTeste, esquecerAparelhosDaEmpresa, gravarConfigApns, guardarChaveApns,
  registrarApns, registrarWeb, removerAparelho, retratoDoPush, testar,
} from "../lib/push";

const router: IRouter = Router();

// Registra (ou atualiza) o token de push do dispositivo. Usado pelo app de
// celular (Expo) para permitir o envio de notificações no futuro.
router.post("/push/register", async (req, res) => {
  const body = (req.body ?? {}) as { token?: unknown; platform?: unknown };
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) {
    res.status(400).json({ error: "token é obrigatório" });
    return;
  }
  const platform =
    typeof body.platform === "string" && body.platform.trim()
      ? body.platform.trim()
      : "unknown";
  try {
    await db
      .insert(pushTokensTable)
      .values({ token, platform })
      .onConflictDoUpdate({
        target: pushTokensTable.token,
        set: { platform, updatedAt: sql`now()` },
      });
    res.json({ success: true, message: "Token de notificação registrado." });
  } catch (err) {
    req.log.error({ err }, "Falha ao registrar push token");
    res.status(500).json({ error: "Falha ao registrar token de notificação." });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// As notificações no celular (lib/push.ts)
//
//   GET    /push/config              a chave pública do JOE, as preferências e os aparelhos da pessoa
//   POST   /push/web                 liga este navegador (a assinatura do Web Push)
//   POST   /push/apns                liga este iPhone (o token da Apple)
//   POST   /push/sair                desliga este aparelho (ao sair da conta)
//   DELETE /push/aparelhos/:id       tira um aparelho da lista
//   PUT    /push/preferencias        o que a pessoa quer receber
//   POST   /push/testar              manda um aviso de teste para os aparelhos dela
//   GET    /admin/push               Command Center: os aparelhos e a Apple
//   PUT    /admin/push/apns          Team ID e Key ID da chave de notificações da Apple
//   PUT    /admin/push/apns/chave    a chave .p8 (com a identidade confirmada)
//   DELETE /admin/push/apns/chave    tirar a chave (idem)
// ─────────────────────────────────────────────────────────────────────────────
async function empresaDoLogin(req: Request): Promise<number | null> {
  const [u] = await db.select({ companyId: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
  return u?.companyId ?? null;
}
const aparelhoJSON = (a: { id: number; tipo: string; rotulo: string | null; criadoEm: Date; ultimoEnvioEm: Date | null }) => ({
  id: a.id, tipo: a.tipo, rotulo: a.rotulo, criado_em: a.criadoEm.toISOString(), ultimo_envio_em: a.ultimoEnvioEm?.toISOString() ?? null,
});

router.get("/push/config", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const [u] = await db.select({ notificacoes: usersTable.notificacoes }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
  const [v, apns, aparelhos] = await Promise.all([chavesVapid(), configApns(), aparelhosDe(req.user!.userId)]);
  res.json({ web: { vapid_publica: v.publica }, apns: { ligado: apns.ligado }, preferencias: lerPreferencias(u?.notificacoes), aparelhos: aparelhos.map(aparelhoJSON) });
});

router.post("/push/web", async (req, res): Promise<void> => {
  const r = lerAssinaturaWeb(req.body, enderecoDeTeste());
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  const empresaId = await empresaDoLogin(req);
  const ap = await registrarWeb({ userId: req.user!.userId, empresaId, a: r.a, rotulo: rotuloDoAparelho(req.get("user-agent"), (req.body ?? {}).rotulo) });
  esquecerAparelhosDaEmpresa(empresaId);
  res.status(201).json({ ok: true, aparelho: aparelhoJSON(ap) });
});

router.post("/push/apns", async (req, res): Promise<void> => {
  const token = lerTokenApns((req.body ?? {}).token);
  if (!token) { res.status(400).json({ error: "O iPhone mandou um código de notificações inválido. Feche e abra o app do JOE." }); return; }
  const empresaId = await empresaDoLogin(req);
  const ap = await registrarApns({ userId: req.user!.userId, empresaId, token, rotulo: rotuloDoAparelho("", (req.body ?? {}).rotulo) || "iPhone" });
  esquecerAparelhosDaEmpresa(empresaId);
  res.status(201).json({ ok: true, aparelho: aparelhoJSON(ap) });
});

router.post("/push/sair", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as { endpoint?: unknown; token?: unknown };
  const endereco = typeof b.endpoint === "string" ? b.endpoint.trim() : lerTokenApns(b.token);
  const n = endereco ? await removerAparelho(req.user!.userId, { endereco }) : 0;
  res.json({ ok: true, removidos: n });
});

router.delete("/push/aparelhos/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "Aparelho inválido." }); return; }
  const n = await removerAparelho(req.user!.userId, { id });
  if (!n) { res.status(404).json({ error: "Aparelho não encontrado." }); return; }
  res.json({ ok: true });
});

router.put("/push/preferencias", async (req, res): Promise<void> => {
  const [u] = await db.select({ notificacoes: usersTable.notificacoes }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
  const nova = mudarPreferencias(u?.notificacoes, req.body);
  await db.update(usersTable).set({ notificacoes: nova }).where(eq(usersTable.id, req.user!.userId));
  res.json({ ok: true, preferencias: nova });
});

router.post("/push/testar", async (req, res): Promise<void> => {
  const r = await testar(req.user!.userId);
  if (!r.aparelhos) { res.status(400).json({ error: "Nenhum aparelho ligado: ligue as notificações neste aparelho primeiro." }); return; }
  res.json({ ok: r.enviados > 0, ...r });
});

// ── Command Center ──────────────────────────────────────────────────────────
const quem = (req: Request): string => req.user?.name ?? "Master Admin";
async function auditarPlataforma(req: Request, detalhes: string): Promise<void> {
  await db.insert(auditLogsTable).values({ ownerId: ownerId(req), operador: quem(req), evento: "PUSH_APPLE", detalhes, plataforma: true });
}
router.get("/admin/push", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(await retratoDoPush());
});
router.put("/admin/push/apns", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const mudar: { teamId?: string; keyId?: string } = {};
  if (b.team_id !== undefined) { const v = lerTeamId(b.team_id); if (!v) { res.status(400).json({ error: "Team ID inválido: são as 10 letras e números da sua equipe (developer.apple.com › Membership)." }); return; } mudar.teamId = v; }
  if (b.key_id !== undefined) { const v = lerKeyId(b.key_id); if (!v) { res.status(400).json({ error: "Key ID inválido: são as 10 letras e números da chave de notificações (Apple Push Notifications)." }); return; } mudar.keyId = v; }
  await gravarConfigApns(mudar, quem(req));
  if (Object.keys(mudar).length) await auditarPlataforma(req, `Notificações do iPhone: ${[mudar.teamId ? `Team ID ${mudar.teamId}` : null, mudar.keyId ? `Key ID ${mudar.keyId}` : null].filter(Boolean).join("; ")}.`);
  res.json({ ok: true, ...(await retratoDoPush()).apple });
});
router.put("/admin/push/apns/chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const r = lerChaveP8((req.body ?? {}).p8);
  if (!r.ok) { res.status(400).json({ error: r.erro.replace("Compras no App", "notificações") }); return; }
  await guardarChaveApns(r.chave, quem(req));
  await auditarPlataforma(req, "Notificações do iPhone: chave .p8 guardada.");
  res.json({ ok: true, ligado: (await configApns()).ligado });
});
router.delete("/admin/push/apns/chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  if (await apagarChaveApns()) await auditarPlataforma(req, "Notificações do iPhone: chave .p8 removida — o iPhone para de receber até guardar outra.");
  res.json({ ok: true });
});

export default router;
