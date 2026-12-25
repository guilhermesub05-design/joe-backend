import { Router, type IRouter, type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, usersTable, userPermissionsTable, perfisDeAcessoTable, auditLogsTable } from "@workspace/db";
import { resolveUser, requireRole } from "../lib/require-role";
import { ownerId } from "../lib/tenant";
import {
  MODULOS, GRUPOS, DEPARTAMENTOS, NOME_DO_PAPEL, excecaoValida, perfisQueConfigura, ehPapelConfiguravel,
  type PapelConfiguravel,
} from "../lib/permissoes";
import { esquecerPerfil, podeAbrirModulo } from "../lib/modulos";

// ─────────────────────────────────────────────────────────────────────────────
// Perfis de acesso — a tela do diretor
//
// Em vez de uma chave por pessoa por módulo (a matriz que ninguém conseguia
// ler), a empresa decide por PAPEL: o que todos os vendedores abrem, o que
// todos os gestores abrem. A pessoa que foge da regra vira uma exceção, à parte.
//
// Quem mexe em quê segue a escada de lib/permissoes.ts: o diretor (e o Master
// Admin) ajusta Gestores e Vendedores; o gestor, se tiver Usuários & Acessos,
// ajusta só Vendedores. Ninguém ajusta o próprio degrau.
//
// A decisão de acesso continua no mesmo lugar de sempre — lib/modulos.ts, em
// toda requisição. Esta rota só lê e grava as escolhas.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();

router.use("/perfis", resolveUser, requireRole("admin", "diretor", "gestor"));

const NOME_DO_PERFIL: Record<PapelConfiguravel, string> = { vendedor: "Vendedores", gestor: "Gestores" };

async function perfisDoAtor(req: Request): Promise<PapelConfiguravel[]> {
  const papel = req.authUser!.role;
  const temUsuarios = papel === "gestor" ? await podeAbrirModulo(req, "users") : true;
  return perfisQueConfigura(papel, { temUsuarios });
}

/** As escolhas gravadas, lidas do banco sem cache: esta é a tela que edita, ela precisa ver o que acabou de gravar. */
async function perfisGravados(empresa: number): Promise<Record<PapelConfiguravel, Record<string, boolean>>> {
  const linhas = await db
    .select({ papel: perfisDeAcessoTable.papel, modulo: perfisDeAcessoTable.modulo, permitido: perfisDeAcessoTable.permitido })
    .from(perfisDeAcessoTable)
    .where(eq(perfisDeAcessoTable.companyId, empresa));
  const perfis: Record<PapelConfiguravel, Record<string, boolean>> = { gestor: {}, vendedor: {} };
  for (const l of linhas) {
    // Linha de papel que não existe mais, ou de módulo que não é ajustável para
    // ele: não entra na tela. A decisão também a ignoraria.
    if (ehPapelConfiguravel(l.papel) && excecaoValida(l.papel, l.modulo)) perfis[l.papel][l.modulo] = l.permitido;
  }
  return perfis;
}

// GET /perfis — tudo o que a tela precisa, numa ida só.
router.get("/perfis", async (req, res): Promise<void> => {
  const configura = await perfisDoAtor(req);
  if (configura.length === 0) {
    res.status(403).json({ error: "Seu acesso a Usuários & Acessos está desligado. Peça ao diretor da sua empresa para liberar.", modulo: "users" });
    return;
  }
  const empresa = ownerId(req);
  const [perfis, pessoas] = await Promise.all([
    perfisGravados(empresa),
    db.select({ id: usersTable.id, nome: usersTable.name, email: usersTable.email, papel: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.companyId, empresa))
      .orderBy(usersTable.name),
  ]);

  const ids = pessoas.map((p) => p.id);
  const linhas = ids.length
    ? await db.select({ userId: userPermissionsTable.userId, modulo: userPermissionsTable.modulo, permitido: userPermissionsTable.permitido })
      .from(userPermissionsTable)
      .where(inArray(userPermissionsTable.userId, ids))
    : [];
  const papelDe = new Map(pessoas.map((p) => [p.id, p.papel]));
  const excecoes: Record<number, Record<string, boolean>> = {};
  for (const l of linhas) {
    const papel = papelDe.get(l.userId) ?? "";
    if (!excecaoValida(papel, l.modulo)) continue;
    (excecoes[l.userId] ??= {})[l.modulo] = l.permitido;
  }

  res.json({
    eu: { id: req.authUser!.id, papel: req.authUser!.role },
    configura,
    papeis: NOME_DO_PAPEL,
    grupos: GRUPOS,
    departamentos: DEPARTAMENTOS,
    catalogo: MODULOS.map((m) => ({
      chave: m.chave, nome: m.nome, descricao: m.descricao, grupo: m.grupo, vendedor: m.vendedor, gestor: m.gestor,
    })),
    perfis,
    // O Master Admin aparece só como o que é na empresa dele; visitando um
    // cliente, a lista é a do cliente (ownerId) e ele não está nela.
    pessoas: pessoas.map((p) => ({ id: p.id, nome: p.nome, email: p.email, papel: p.papel })),
    excecoes,
  });
});

// PUT /perfis/:papel — grava as escolhas de um papel.
//
//   { chaves: { analytics: true, whatsapp: false, contratos: null } }
//     true/false grava a escolha; null apaga (volta ao padrão do JOE).
//   { restaurar: true }
//     apaga todas as escolhas do papel — "Padrão do JOE".
router.put("/perfis/:papel", async (req, res): Promise<void> => {
  const papel = String(req.params.papel);
  if (!ehPapelConfiguravel(papel)) {
    res.status(404).json({ error: "Perfil não encontrado. Os perfis ajustáveis são Vendedores e Gestores." });
    return;
  }
  const configura = await perfisDoAtor(req);
  if (!configura.includes(papel)) {
    res.status(403).json({
      error: papel === "gestor"
        ? "O perfil de Gestores quem ajusta é o diretor da empresa."
        : "Seu acesso a Usuários & Acessos está desligado. Peça ao diretor da sua empresa para liberar.",
    });
    return;
  }

  const empresa = ownerId(req);
  if (!empresa) { res.status(400).json({ error: "Seu login não está vinculado a uma empresa." }); return; }

  const restaurar = req.body?.restaurar === true;
  const aGravar: { modulo: string; permitido: boolean }[] = [];
  const aApagar: string[] = [];
  if (!restaurar) {
    const corpo = req.body?.chaves;
    if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) {
      res.status(400).json({ error: "Envie as chaves a gravar." });
      return;
    }
    for (const [modulo, valor] of Object.entries(corpo)) {
      // Só o que o papel deixa ajustar. "settings" para Gestores, "users" para
      // Vendedores, um módulo inventado: nada disso vira linha.
      if (!excecaoValida(papel, modulo)) continue;
      if (valor === null) aApagar.push(modulo);
      else if (typeof valor === "boolean") aGravar.push({ modulo, permitido: valor });
    }
    if (aGravar.length === 0 && aApagar.length === 0) {
      res.status(400).json({ error: "Nenhuma chave válida no pedido." });
      return;
    }
  }

  await db.transaction(async (tx) => {
    const doPapel = and(eq(perfisDeAcessoTable.companyId, empresa), eq(perfisDeAcessoTable.papel, papel));
    if (restaurar) {
      await tx.delete(perfisDeAcessoTable).where(doPapel);
      return;
    }
    const mexidas = [...aGravar.map((x) => x.modulo), ...aApagar];
    await tx.delete(perfisDeAcessoTable).where(and(doPapel, inArray(perfisDeAcessoTable.modulo, mexidas)));
    if (aGravar.length) {
      await tx.insert(perfisDeAcessoTable).values(aGravar.map((x) => ({
        companyId: empresa, papel, modulo: x.modulo, permitido: x.permitido, updatedBy: req.authUser!.id,
      })));
    }
  });

  // Vale na hora nesta instância; nas outras, em até meio minuto (lib/modulos.ts).
  esquecerPerfil(empresa);

  const detalhes = restaurar
    ? `Perfil ${NOME_DO_PERFIL[papel]}: voltou ao padrão do JOE`
    : `Perfil ${NOME_DO_PERFIL[papel]}: ${[
      ...aGravar.map((x) => `${x.modulo}=${x.permitido ? "on" : "off"}`),
      ...aApagar.map((m) => `${m}=padrão`),
    ].join(", ")}`;
  await db.insert(auditLogsTable).values({ ownerId: empresa, operador: req.authUser!.name, evento: "PERFIL_ACESSO", detalhes });

  const perfis = await perfisGravados(empresa);
  res.json({ ok: true, papel, perfil: perfis[papel] });
});

export default router;
