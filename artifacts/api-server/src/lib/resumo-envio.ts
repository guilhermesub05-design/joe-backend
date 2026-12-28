// ─────────────────────────────────────────────────────────────────────────────
// Resumo semanal por e-mail: o envio
//
// Uma varredura a cada 10 minutos. Na janela do resumo (segunda 8h até o fim da
// terça, Brasília — lib/resumo-semanal.ts), cada diretor e cada gestor que
// ligou o resumo recebe a semana passada da empresa dele, pela conta de e-mail
// da plataforma (lib/email-plataforma.ts).
//
// Mandar duas vezes é o erro que mais incomoda num e-mail assim, e a Hostinger
// sobe duas ou três instâncias ao mesmo tempo: antes de mandar, cada instância
// tenta GRAVAR a linha da pessoa naquela semana (resumos_semanais, única por
// pessoa e semana). Só quem gravou manda. Um envio que falhou é retomado uma
// hora depois, até três vezes — pela mesma trava, numa UPDATE atômica.
// ─────────────────────────────────────────────────────────────────────────────
import { negocioOperacional } from "./operacional";
import { carregarMetricas } from "./metricas";
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql, desc } from "drizzle-orm";
import {
  db, usersTable, companiesTable, leadsTable, boardListsTable, sellersTable, leadHistoryTable, settingsTable, resumosSemanaisTable,
  objecoesTable,
} from "@workspace/db";
import { logger } from "./logger";
import { contaDaPlataforma, enviarPelaPlataforma } from "./email-plataforma";
import { empresaEhDemo, destinoDeDemo, registrarSuprimido } from "./envio-demo";
import { enderecoDoLink } from "./esqueci-senha";
import { statusDaEmpresa, STATUS_ATIVA } from "./licenca";
import { horaDoResumo, semanaAnterior, recebeResumo, montarResumo, emailDoResumo, type Semana, type Resumo } from "./resumo-semanal";
import { visitasDaEmpresa } from "./acessos-plataforma-banco";
import { bater, falhou } from "./batimentos";
import { soNoDono } from "./processos";
import { relatorioDaEmpresa } from "./valor-banco";
import { blocoDoValor, chaveDoMes, mesAnterior, resumoComValorDoMes } from "./valor-regras";

const MAX_TENTATIVAS = 3;

/** O link do botão "Abrir o JOE": APP_URL, ou o endereço oficial. */
export function linkDoApp(): string {
  return enderecoDoLink({ appUrl: process.env.APP_URL });
}

/** A plataforma tem por onde mandar e-mail? (SMTP do servidor, ou a conta da Matriz.) */
export async function plataformaMandaEmail(): Promise<boolean> {
  return !!(await contaDaPlataforma());
}

export async function nomeDaEmpresa(oid: number): Promise<string> {
  const [c] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  return c?.nome ?? "";
}

/** Os números da semana de uma empresa, prontos para o e-mail. */
export async function resumoDaEmpresa(oid: number, semana: Semana): Promise<Resumo> {
  // O mês do domingo, ao meio-dia de Brasília (o mesmo de resumo-semanal.ts), até o fim da semana.
  const referencia = new Date(semana.fim.getTime() - 86_400_000 + 12 * 3_600_000);
  const [negocios, colunas, vendedores, cfg, atividade, visitas, objecoes, metricas] = await Promise.all([
    db.select({
      id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, listId: leadsTable.listId,
      estagio: leadsTable.estagio, sellerId: leadsTable.sellerId, closedAt: leadsTable.closedAt, dataCriacao: leadsTable.dataCriacao,
    }).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), negocioOperacional)),
    db.select({ id: boardListsTable.id, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost }).from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
    db.select({ id: sellersTable.id, name: sellersTable.name }).from(sellersTable).where(eq(sellersTable.ownerId, oid)),
    db.select({ metaMensal: settingsTable.metaMensal, metaDefinida: settingsTable.metaDefinida })
      .from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1).then((r) => r[0]),
    db.select({ leadId: leadHistoryTable.leadId, ultima: sql<string>`max(${leadHistoryTable.createdAt})` })
      .from(leadHistoryTable).where(eq(leadHistoryTable.ownerId, oid)).groupBy(leadHistoryTable.leadId),
    visitasDaEmpresa(oid, { desde: semana.inicio, ate: semana.fim, limite: 200 }),
    db.select({ leadId: objecoesTable.leadId, categoria: objecoesTable.categoria }).from(objecoesTable)
      .where(and(eq(objecoesTable.ownerId, oid), gte(objecoesTable.criadoEm, semana.inicio), lt(objecoesTable.criadoEm, semana.fim))),
    carregarMetricas(oid, { agora: referencia, ate: semana.fim }),
  ]);
  return montarResumo({
    semana,
    negocios: negocios.map((l) => ({
      id: l.id, nome: l.nome, empresa: l.empresa, valor: parseFloat(l.valor) || 0, listId: l.listId, estagio: l.estagio, sellerId: l.sellerId,
      closedAt: l.closedAt ? new Date(l.closedAt as unknown as string) : null, criadoEm: new Date(l.dataCriacao as unknown as string),
    })),
    colunas,
    vendedores: new Map(vendedores.map((v) => [v.id, v.name])),
    ultimaAtividade: new Map(atividade.map((h) => [h.leadId, new Date(h.ultima).getTime()])),
    meta: cfg?.metaDefinida ? cfg.metaMensal : null,
    receitaDoMes: metricas.receita_mes,
    visitasDoSuporte: visitas,
    objecoesDaSemana: objecoes,
  });
}

/** Grava a vez desta pessoa nesta semana. Devolve o id da linha só para quem deve mandar. */
async function reservar(oid: number, userId: number, semana: string): Promise<number | null> {
  const [nova] = await db.insert(resumosSemanaisTable).values({ ownerId: oid, userId, semana })
    .onConflictDoNothing().returning({ id: resumosSemanaisTable.id });
  if (nova) return nova.id;
  // Já existe: só volta a tentar um envio que falhou — ou que ficou "enviando"
  // porque a instância caiu no meio —, uma hora depois, até três vezes.
  const [retomada] = await db.update(resumosSemanaisTable)
    .set({ status: "enviando", tentativas: sql`${resumosSemanaisTable.tentativas} + 1`, tentativaEm: new Date() })
    .where(and(
      eq(resumosSemanaisTable.userId, userId), eq(resumosSemanaisTable.semana, semana), inArray(resumosSemanaisTable.status, ["erro", "enviando"]),
      lt(resumosSemanaisTable.tentativas, MAX_TENTATIVAS), lt(resumosSemanaisTable.tentativaEm, sql`now() - interval '1 hour'`),
    ))
    .returning({ id: resumosSemanaisTable.id });
  return retomada?.id ?? null;
}

async function marcar(id: number, status: "enviado" | "erro" | "vazio" | "suprimido", erro: string | null = null): Promise<void> {
  await db.update(resumosSemanaisTable)
    .set({ status, erro: erro ? erro.slice(0, 300) : null, ...(status === "enviado" ? { enviadoEm: new Date() } : {}) })
    .where(eq(resumosSemanaisTable.id, id));
}

export type Placar = { enviados: number; vazios: number; erros: number; suprimidos: number; semana: string | null; motivo?: string };

/**
 * Manda o resumo da semana passada para quem deve receber. `forcar` ignora a
 * janela de segunda/terça (o Master Admin pedindo "rodar agora"), mas nunca a
 * trava: quem já recebeu a semana não recebe de novo.
 */
export async function enviarResumosDaSemana(agora = new Date(), o: { forcar?: boolean } = {}): Promise<Placar> {
  const placar: Placar = { enviados: 0, vazios: 0, erros: 0, suprimidos: 0, semana: null };
  if (!o.forcar && !horaDoResumo(agora)) return { ...placar, motivo: "fora da janela (segunda 8h a terça, Brasília)" };
  if (!(await plataformaMandaEmail())) return { ...placar, motivo: "o e-mail da plataforma não está configurado" };
  const semana = semanaAnterior(agora);
  placar.semana = semana.chave;

  const pessoas = await db
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role, companyId: usersTable.companyId, resumoSemanal: usersTable.resumoSemanal })
    .from(usersTable)
    // Convite ainda não aceito (convite_token_hash preenchido): a pessoa nem entrou no JOE.
    .where(and(inArray(usersTable.role, ["diretor", "gestor"]), isNotNull(usersTable.companyId), isNull(usersTable.conviteTokenHash)));

  // Quem já recebeu (ou já se sabe que não há o que mandar) nem passa pela trava.
  const resolvidos = new Set(
    (await db.select({ userId: resumosSemanaisTable.userId, status: resumosSemanaisTable.status, tentativas: resumosSemanaisTable.tentativas })
      .from(resumosSemanaisTable).where(eq(resumosSemanaisTable.semana, semana.chave)))
      .filter((x) => x.status === "enviado" || x.status === "vazio" || x.status === "suprimido" || x.tentativas >= MAX_TENTATIVAS)
      .map((x) => x.userId),
  );

  const resumos = new Map<number, Resumo>();
  const empresas = new Map<number, string>();
  const valores = new Map<number, { text: string; html: string } | null>();
  for (const p of pessoas) {
    if (resolvidos.has(p.id) || !recebeResumo(p.role, p.resumoSemanal)) continue;
    const oid = p.companyId!;
    let reserva: number | null = null;
    try {
      if ((await statusDaEmpresa(oid)) !== STATUS_ATIVA) continue;
      reserva = await reservar(oid, p.id, semana.chave);
      if (reserva === null) continue;
      // Demonstração não recebe e-mail de verdade: fica registrada como suprimida (lib/envio-demo.ts).
      const demoEmp = await empresaEhDemo(oid);
      if (demoEmp || destinoDeDemo(p.email)) {
        await registrarSuprimido({ canal: "email", empresa: oid, motivo: demoEmp ? "empresa_demo" : "destinatario_demo", resumo: `resumo semanal ${semana.chave}`, destinatarios: 1 });
        await marcar(reserva, "suprimido"); placar.suprimidos++; continue;
      }
      let r = resumos.get(oid);
      if (!r) { r = await resumoDaEmpresa(oid, semana); resumos.set(oid, r); }
      // Empresa sem negócio nenhum ainda: não há semana para contar.
      if (r.totalNegocios === 0) { await marcar(reserva, "vazio"); placar.vazios++; continue; }
      if (!empresas.has(oid)) empresas.set(oid, await nomeDaEmpresa(oid));
      // O primeiro resumo do mês leva o valor do mês que acabou (uma conta por empresa).
      if (resumoComValorDoMes(agora) && !valores.has(oid)) {
        valores.set(oid, await relatorioDaEmpresa(oid, mesAnterior(chaveDoMes(agora))).then(blocoDoValor).catch(() => null));
      }
      const e = emailDoResumo(r, { nome: p.name, empresa: empresas.get(oid)!, link: linkDoApp(), valor: valores.get(oid) ?? null });
      await enviarPelaPlataforma({ to: [p.email], subject: e.subject, text: e.text, html: e.html });
      await marcar(reserva, "enviado");
      placar.enviados++;
    } catch (err) {
      placar.erros++;
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ usuario: p.id, empresa: oid, msg }, "[resumo semanal] não consegui mandar");
      if (reserva !== null) await marcar(reserva, "erro", msg).catch(() => undefined);
    }
  }
  if (placar.enviados || placar.erros || placar.suprimidos) logger.info(placar, "[resumo semanal] envio da semana");
  return placar;
}

// ── A varredura ──────────────────────────────────────────────────────────────
let varrendo = false;
export function startResumoSemanalScheduler(): ReturnType<typeof setInterval> {
  const rodar = (): void => {
    // Uma varredura por vez, e só no processo dono (lib/processos.ts).
    if (varrendo || !soNoDono("resumo_semanal")) return;
    varrendo = true;
    enviarResumosDaSemana()
      .then(() => bater("resumo_semanal"))
      .catch((err) => { falhou("resumo_semanal", err); logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[resumo semanal] a varredura falhou"); })
      .finally(() => { varrendo = false; });
  };
  setTimeout(rodar, 60_000).unref?.();
  return setInterval(rodar, 10 * 60_000);
}
