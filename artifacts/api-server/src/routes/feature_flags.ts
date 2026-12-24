// Feature flags por conta — ver lib/feature-flags.ts pro catálogo e a lógica
// de resolução. GET /feature-flags/effective é pra qualquer usuário logado
// (o próprio frontend decide o que mostrar); os /admin/feature-flags* são só
// pra quem é admin, usados pela tela /admin-funcionalidades.html.
//
// "Só pra quem é admin" quer dizer admin NO PORTAL DELE (exigePlataforma). A
// lista de contas daqui é a de todos os usuários de todas as empresas; de
// dentro da empresa de um cliente, ela não pode aparecer.
import { Router, type IRouter } from "express";
import { eq, and, asc } from "drizzle-orm";
import { db, featureFlagsTable, featureFlagOverridesTable, usersTable } from "@workspace/db";
import { exigePlataforma, ownerId } from "../lib/tenant";
import { effectiveFlagsForOwner } from "../lib/feature-flags";

const router: IRouter = Router();

router.get("/feature-flags/effective", async (req, res): Promise<void> => {
  const flags = await effectiveFlagsForOwner(ownerId(req));
  res.json(flags);
});

// GET /admin/feature-flags — catálogo completo + overrides de todas as
// contas + lista de contas (reaproveitando o mesmo formato de /portals).
router.get("/admin/feature-flags", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;

  const flags = await db.select().from(featureFlagsTable).orderBy(asc(featureFlagsTable.nome));
  const overrides = await db.select().from(featureFlagOverridesTable);
  const contas = await db
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role })
    .from(usersTable)
    .orderBy(asc(usersTable.name));

  res.json({
    flags: flags.map((f) => ({ key: f.key, nome: f.nome, descricao: f.descricao, ativo_padrao: f.ativoPadrao })),
    overrides: overrides.map((o) => ({ flag_key: o.flagKey, owner_id: o.ownerId, habilitado: o.habilitado })),
    contas,
  });
});

// PUT /admin/feature-flags/:key — body { ativo_padrao: boolean } — muda o
// padrão geral da flag (afeta toda conta sem override próprio).
router.put("/admin/feature-flags/:key", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const key = String(req.params.key);
  const ativoPadrao = Boolean(req.body?.ativo_padrao);

  const [row] = await db.update(featureFlagsTable).set({ ativoPadrao }).where(eq(featureFlagsTable.key, key)).returning();
  if (!row) { res.status(404).json({ error: "Funcionalidade não encontrada." }); return; }
  res.json({ success: true });
});

// PUT /admin/feature-flags/:key/overrides/:contaId — body
// { habilitado: true | false | null } — null remove a exceção (a conta
// volta a seguir o padrão geral); true/false força ligado/desligado só pra
// essa conta, independente do padrão geral.
router.put("/admin/feature-flags/:key/overrides/:contaId", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const key = String(req.params.key);
  const contaId = parseInt(String(req.params.contaId), 10);
  if (isNaN(contaId)) { res.status(400).json({ error: "Conta inválida." }); return; }

  if (req.body?.habilitado === null) {
    await db
      .delete(featureFlagOverridesTable)
      .where(and(eq(featureFlagOverridesTable.flagKey, key), eq(featureFlagOverridesTable.ownerId, contaId)));
    res.json({ success: true });
    return;
  }

  const habilitado = Boolean(req.body?.habilitado);
  const [existente] = await db
    .select({ id: featureFlagOverridesTable.id })
    .from(featureFlagOverridesTable)
    .where(and(eq(featureFlagOverridesTable.flagKey, key), eq(featureFlagOverridesTable.ownerId, contaId)));

  if (existente) {
    await db.update(featureFlagOverridesTable).set({ habilitado }).where(eq(featureFlagOverridesTable.id, existente.id));
  } else {
    await db.insert(featureFlagOverridesTable).values({ flagKey: key, ownerId: contaId, habilitado });
  }
  res.json({ success: true });
});

export default router;
