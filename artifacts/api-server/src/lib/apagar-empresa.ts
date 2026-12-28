// ─────────────────────────────────────────────────────────────────────────────
// Apagar TODOS os dados de uma empresa — o pedido do titular (LGPD, art. 18)
//
// A ação mais destrutiva do Command Center, e por isso a mais cercada:
//   · só com a identidade confirmada (lib/elevacao.ts) e o NOME da empresa
//     digitado de novo;
//   · nunca a Matriz, nem empresa que tenha um Master Admin;
//   · nunca com assinatura viva no Asaas (pendente, em dia ou em atraso): o
//     cliente seria cobrado por uma conta que não existe mais. Cancele antes.
//
// O que sai: TODA linha da empresa, tabela por tabela, na ordem do plano
// (APAGAR_POR, em command-center-regras.ts — um teste confere que nenhuma
// tabela do banco ficou sem classificação). Tudo numa transação: ou sai
// inteiro, ou nada sai. Depois do commit, os anexos das propostas no disco e
// a sessão do WhatsApp (credenciais e conversas) da empresa.
//
// O que fica:
//   · a LÁPIDE (empresas_apagadas): id, nome, quantas linhas de cada tabela,
//     quem apagou, quando e por quê — a prova de que o pedido foi atendido;
//   · os eventos da PLATAFORMA sobre a empresa (cobrança, limites), que não
//     têm dado pessoal: mudam para a Matriz, com a empresa anotada.
// ─────────────────────────────────────────────────────────────────────────────
import path from "node:path";
import { rm } from "node:fs/promises";
import { and, eq, sql } from "drizzle-orm";
import { db, companiesTable, usersTable, assinaturasTable, proposalsTable, funilFlowsTable, auditLogsTable, empresasApagadasTable, importacoesTable, supportTicketsTable } from "@workspace/db";
import { APAGAR_POR } from "./command-center-regras";
import { auditarPlataforma } from "./auditoria-plataforma";
import { getPlatformOwnerId, esquecerVinculo } from "./tenant";
import { esquecerLicenca } from "./licenca";
import { esquecerChaveDoDono } from "./ia-assinatura";
import { esquecerDoisFatores } from "./dois-fatores-banco";
import { esquecerPermissoes, esquecerPerfil } from "./modulos";
import { disconnectWppSession } from "./whatsapp";
import { logger } from "./logger";

const STATUS_VIVOS = ["pendente", "ativa", "atrasada"];

const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();
const PASTA_DOS_ANEXOS = path.resolve(workspaceRoot, "uploads");

export type BloqueioDoApagar = { status: number; erro: string };

/** Pode apagar? null = pode; senão, o motivo (e o status HTTP). */
async function bloqueio(empresaId: number, matrizDoPedido: number): Promise<BloqueioDoApagar | null> {
  const [e] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.id, empresaId)).limit(1);
  if (!e) return { status: 404, erro: "Empresa não encontrada." };
  const plataforma = await getPlatformOwnerId();
  if (empresaId === matrizDoPedido || empresaId === plataforma) return { status: 400, erro: "Esta é a empresa da plataforma (a Matriz): ela não pode ser apagada por aqui." };
  const [admin] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.companyId, empresaId), eq(usersTable.role, "admin"))).limit(1);
  if (admin) return { status: 400, erro: "Esta empresa tem um Master Admin: mude o login dele de empresa antes de apagar." };
  const [a] = await db.select({ status: assinaturasTable.status }).from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresaId)).limit(1);
  if (a && STATUS_VIVOS.includes(a.status)) {
    return { status: 409, erro: "A empresa tem uma assinatura viva no Asaas. Cancele a assinatura primeiro (senão o cliente continua sendo cobrado por uma conta apagada) e depois apague." };
  }
  return null;
}

/** As linhas de cada tabela que sairiam — para a tela mostrar antes do clique. */
export async function previaDoApagar(empresaId: number, matrizDoPedido: number) {
  const b = await bloqueio(empresaId, matrizDoPedido);
  const contagens: Record<string, number> = {};
  if (b?.status === 404) return { bloqueio: b, contagens, total: 0, anexos: 0 };
  const usuarios = (await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.companyId, empresaId))).map((u) => u.id);
  const fluxos = (await db.select({ id: funilFlowsTable.id }).from(funilFlowsTable).where(eq(funilFlowsTable.ownerId, empresaId))).map((f) => f.id);
  const importacoes = (await db.select({ id: importacoesTable.id }).from(importacoesTable).where(eq(importacoesTable.ownerId, empresaId))).map((i) => i.id);
  const chamados = (await db.select({ id: supportTicketsTable.id }).from(supportTicketsTable).where(eq(supportTicketsTable.ownerId, empresaId))).map((i) => i.id);
  const conta = async (tabela: string, coluna: string, ids: number[]) => {
    if (!ids.length) return 0;
    const r = await db.execute(sql`select count(*)::int as n from ${sql.identifier(tabela)} where ${sql.identifier(coluna)} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
    return Number((r.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
  };
  for (const t of APAGAR_POR.owner_id) contagens[t] = await conta(t, "owner_id", [empresaId]);
  for (const t of APAGAR_POR.empresa_id) contagens[t] = await conta(t, "empresa_id", [empresaId]);
  for (const t of APAGAR_POR.user_id) contagens[t] = await conta(t, "user_id", usuarios);
  for (const t of APAGAR_POR.company_id) contagens[t] = await conta(t, "company_id", [empresaId]);
  for (const t of APAGAR_POR.flow_id) contagens[t] = await conta(t, "flow_id", fluxos);
  for (const t of APAGAR_POR.importacao_id) contagens[t] = await conta(t, "importacao_id", importacoes);
  for (const t of APAGAR_POR.ticket_id) contagens[t] = await conta(t, "ticket_id", chamados);
  // As linhas da plataforma que mudam para a Matriz não contam como apagadas.
  const [plat] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogsTable)
    .where(and(eq(auditLogsTable.ownerId, empresaId), eq(auditLogsTable.plataforma, true)));
  contagens.audit_logs = Math.max(0, (contagens.audit_logs ?? 0) - Number(plat?.n ?? 0));
  const anexos = (await nomesDosAnexos(empresaId)).length;
  return { bloqueio: b, contagens, total: Object.values(contagens).reduce((s, n) => s + n, 0), anexos };
}

async function nomesDosAnexos(empresaId: number, banco: Pick<typeof db, "select"> = db): Promise<string[]> {
  const linhas = await banco.select({ anexos: proposalsTable.attachments }).from(proposalsTable).where(eq(proposalsTable.ownerId, empresaId));
  const nomes = new Set<string>();
  for (const l of linhas) {
    for (const a of (Array.isArray(l.anexos) ? l.anexos : [])) {
      const nome = path.basename(String((a as { name?: unknown })?.name ?? ""));
      if (nome && /^[\w.\-]+$/.test(nome)) nomes.add(nome);
    }
  }
  return [...nomes];
}

export type ResultadoDoApagar =
  | { ok: true; nome: string; linhas: Record<string, number>; total: number; anexos: number }
  | { ok: false; status: number; erro: string };

/**
 * `registrar: false` é só para a limpeza da demonstração sem cadastro
 * (lib/demonstracao.ts): a empresa de exemplo de um visitante não é pedido de
 * titular nenhum, e uma lápide e um evento por visitante soterrariam a
 * Auditoria do Command Center. O apagar em si é o mesmo, tabela por tabela.
 */
export async function apagarEmpresa(o: { empresaId: number; matrizDoPedido: number; motivo: string; porQuem: string; registrar?: boolean }): Promise<ResultadoDoApagar> {
  const b = await bloqueio(o.empresaId, o.matrizDoPedido);
  if (b) return { ok: false, ...b };
  const plataforma = (await getPlatformOwnerId()) ?? o.matrizDoPedido;

  const feito = await db.transaction(async (tx) => {
    // A empresa fica trancada do começo ao fim: ninguém cria nada nela no meio.
    const [e] = await tx.select().from(companiesTable).where(eq(companiesTable.id, o.empresaId)).for("update");
    if (!e) return null;
    // A assinatura pode ter nascido entre a conferência e a tranca.
    const [a] = await tx.select({ status: assinaturasTable.status }).from(assinaturasTable).where(eq(assinaturasTable.empresaId, o.empresaId)).limit(1);
    if (a && STATUS_VIVOS.includes(a.status)) return "assinatura" as const;

    const usuarios = (await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.companyId, o.empresaId))).map((u) => u.id);
    const fluxos = (await tx.select({ id: funilFlowsTable.id }).from(funilFlowsTable).where(eq(funilFlowsTable.ownerId, o.empresaId))).map((f) => f.id);
    const importacoes = (await tx.select({ id: importacoesTable.id }).from(importacoesTable).where(eq(importacoesTable.ownerId, o.empresaId))).map((i) => i.id);
    const chamados = (await tx.select({ id: supportTicketsTable.id }).from(supportTicketsTable).where(eq(supportTicketsTable.ownerId, o.empresaId))).map((i) => i.id);
    const anexos = await nomesDosAnexos(o.empresaId, tx);

    // Os eventos da plataforma sobre a empresa mudam para a Matriz.
    await tx.update(auditLogsTable).set({ ownerId: plataforma, empresaId: o.empresaId })
      .where(and(eq(auditLogsTable.ownerId, o.empresaId), eq(auditLogsTable.plataforma, true)));

    const linhas: Record<string, number> = {};
    const apagar = async (tabela: string, coluna: string, ids: number[]) => {
      if (!ids.length) { linhas[tabela] = 0; return; }
      const r = await tx.execute(sql`delete from ${sql.identifier(tabela)} where ${sql.identifier(coluna)} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
      linhas[tabela] = (linhas[tabela] ?? 0) + Number(r.rowCount ?? 0);
    };
    // A trilha de auditoria financeira é só de inserção (um gatilho recusa
    // apagar). A única porta é esta: a empresa inteira saindo, nesta mesma
    // transação — a marca vale só até o fim dela, e só para as linhas desta empresa.
    await tx.execute(sql`select set_config('joe.apagar_trilha_de', ${String(o.empresaId)}, true)`);
    for (const t of APAGAR_POR.flow_id) await apagar(t, "flow_id", fluxos);
    for (const t of APAGAR_POR.importacao_id) await apagar(t, "importacao_id", importacoes);
    for (const t of APAGAR_POR.ticket_id) await apagar(t, "ticket_id", chamados);
    for (const t of APAGAR_POR.owner_id) await apagar(t, "owner_id", [o.empresaId]);
    for (const t of APAGAR_POR.empresa_id) await apagar(t, "empresa_id", [o.empresaId]);
    for (const t of APAGAR_POR.user_id) await apagar(t, "user_id", usuarios);
    // As permissões também por usuário: uma linha antiga sem company_id não fica órfã.
    if (usuarios.length) {
      const r = await tx.execute(sql`delete from "user_permissions" where "user_id" in (${sql.join(usuarios.map((i) => sql`${i}`), sql`, `)})`);
      linhas.user_permissions = Number(r.rowCount ?? 0);
    }
    for (const t of APAGAR_POR.company_id) await apagar(t, "company_id", [o.empresaId]);
    await tx.delete(companiesTable).where(eq(companiesTable.id, o.empresaId));
    linhas.companies = 1;

    const total = Object.values(linhas).reduce((s, n) => s + n, 0);
    if (o.registrar !== false) {
      await tx.insert(empresasApagadasTable).values({
        empresaId: o.empresaId, nome: e.nome, motivo: o.motivo.slice(0, 500) || null, linhas, apagadaPor: o.porQuem.slice(0, 120),
      });
      await auditarPlataforma({
        evento: "EMPRESA_APAGADA", operador: o.porQuem, empresaId: o.empresaId,
        detalhes: `Todos os dados de ${e.nome} (#${e.id}) foram apagados a pedido (LGPD): ${total} linha(s) em ${Object.values(linhas).filter((n) => n > 0).length} tabela(s), ${usuarios.length} login(s), ${anexos.length} anexo(s). Motivo: ${o.motivo || "não informado"}.`,
      }, tx);
    }
    return { nome: e.nome, linhas, total, anexos, usuarios };
  });

  if (feito === null) return { ok: false, status: 404, erro: "Empresa não encontrada." };
  if (feito === "assinatura") return { ok: false, status: 409, erro: "A empresa ganhou uma assinatura agora há pouco. Cancele a assinatura primeiro e depois apague." };

  // Depois do commit: o que mora fora do banco. Falhar aqui não desfaz o
  // apagar (já está feito); fica no log para limpar à mão.
  let anexosApagados = 0;
  for (const nome of feito.anexos) {
    const abs = path.join(PASTA_DOS_ANEXOS, nome);
    if (!abs.startsWith(PASTA_DOS_ANEXOS + path.sep)) continue;
    try { await rm(abs, { force: true }); anexosApagados++; } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[apagar empresa] um anexo não saiu do disco"); }
  }
  try { await disconnectWppSession(o.empresaId); } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[apagar empresa] a sessão do WhatsApp não saiu"); }
  esquecerLicenca(o.empresaId);
  esquecerChaveDoDono(o.empresaId);
  esquecerPerfil(o.empresaId);
  for (const u of feito.usuarios) { esquecerVinculo(u); esquecerDoisFatores(u); esquecerPermissoes(u); }
  return { ok: true, nome: feito.nome, linhas: feito.linhas, total: feito.total, anexos: anexosApagados };
}

/** Assinatura viva? (a tela desabilita o botão e explica). */
export async function temAssinaturaViva(empresaId: number): Promise<boolean> {
  const [a] = await db.select({ status: assinaturasTable.status }).from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresaId)).limit(1);
  return !!a && STATUS_VIVOS.includes(a.status);
}
