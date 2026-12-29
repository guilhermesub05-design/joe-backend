// ─────────────────────────────────────────────────────────────────────────────
// Importar planilha de clientes e de negócios
//
//   POST /importar/mapa      { tipo, cabecalhos } → os campos e a coluna sugerida
//   POST /importar/contatos  { linhas: [{ linha, empresa, nome, ... }] }
//   POST /importar/negocios  { linhas: [{ linha, empresa, nome, valor, ... }] }
//
// A tela lê o arquivo no navegador e manda as linhas em lotes (no máximo
// MAX_LINHAS_POR_PEDIDO). Aqui cada valor é limpo de novo (lib/planilha.ts),
// duplicados são ignorados com o motivo, e o dono de cada cadastro segue o
// alcance de quem importa: o vendedor importa para si; a gestão escolhe pela
// coluna "Vendedor" (nome ou e-mail de alguém da Equipe).
//
// Negócio ganho só ganha data de venda pela coluna "Data de fechamento", que é
// da gestão. Sem ela, entra na coluna de ganhos SEM data: aparece como ganho,
// mas não infla a receita nem o ranking do mês da importação — uma base de
// anos de vendas não vira "vendas de hoje".
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter } from "express";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, contactsTable, leadsTable, sellersTable, boardListsTable, auditLogsTable, leadHistoryTable, importacoesTable } from "@workspace/db";
import { vaiParaHistorico, recadoDoHistorico, MOTIVO } from "../lib/historico-regras";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import {
  MAX_LINHAS_POR_PEDIDO, CAMPOS_CONTATO, CAMPOS_NEGOCIO, mapearAutomatico, celula, emailValido,
  lerValor, lerEstagio, lerData, depoisDeHoje, chavesDoContato, chaveDoNegocio, acharVendedor, colunaDoEstagio,
} from "../lib/planilha";
import { ESTAGIO_TO_TITLE } from "./board";
import { bloqueioDoTetoDeNegocios, ativosQueEntram } from "../lib/plano";

const router: IRouter = Router();

type Ocorrencia = { linha: number; motivo: string };
const MAX_OCORRENCIAS = 100;

// Duas importações da mesma empresa ao mesmo tempo (duas abas, dois gestores)
// leriam a mesma base "de antes" e deixariam passar os mesmos repetidos. A
// trava por empresa, presa à transação, põe uma atrás da outra.
const TRAVA_IMPORTACAO = 7343;

function linhasDoPedido(body: unknown): { linhas: Record<string, unknown>[] } | { erro: string } {
  const linhas = (body as { linhas?: unknown })?.linhas;
  if (!Array.isArray(linhas) || linhas.length === 0) return { erro: "Nenhuma linha para importar." };
  if (linhas.length > MAX_LINHAS_POR_PEDIDO) return { erro: `Mande no máximo ${MAX_LINHAS_POR_PEDIDO} linhas por vez.` };
  return { linhas: linhas.map((l) => (l && typeof l === "object" && !Array.isArray(l) ? (l as Record<string, unknown>) : {})) };
}

function numeroDaLinha(l: Record<string, unknown>, i: number): number {
  const n = Number(l.linha);
  return Number.isSafeInteger(n) && n > 0 ? n : i + 2;
}

function anotar(lista: Ocorrencia[], o: Ocorrencia): void {
  if (lista.length < MAX_OCORRENCIAS) lista.push(o);
}

const preenchido = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== "";

/** Issue #35: a planilha passaria do teto de negócios ativos do plano (desfaz a transação inteira). */
class TetoDeNegocios extends Error {
  constructor(readonly resposta: NonNullable<Awaited<ReturnType<typeof bloqueioDoTetoDeNegocios>>>) { super(resposta.error); }
}

router.post("/importar/mapa", (req, res): void => {
  const tipo = req.body?.tipo === "negocios" ? "negocios" : "contatos";
  const cabecalhos = Array.isArray(req.body?.cabecalhos) ? (req.body.cabecalhos as unknown[]).slice(0, 200) : [];
  const campos = tipo === "negocios" ? CAMPOS_NEGOCIO : CAMPOS_CONTATO;
  const gestao = alcance(req).tipo === "todos";
  // O vendedor não escolhe dono nem data de venda: esses campos nem aparecem.
  const visiveis = campos.filter((c) => gestao || !c.gestao);
  res.json({
    campos: visiveis.map((c) => ({ chave: c.chave, rotulo: c.rotulo, obrigatorio: !!c.obrigatorio })),
    mapa: mapearAutomatico(cabecalhos, visiveis),
    maxPorPedido: MAX_LINHAS_POR_PEDIDO,
  });
});

async function equipeDaEmpresa(oid: number) {
  return db.select({ id: sellersTable.id, name: sellersTable.name, email: sellersTable.email }).from(sellersTable).where(eq(sellersTable.ownerId, oid));
}

/** O dono do cadastro: o vendedor é dono do que importa; a gestão escolhe pela coluna. */
function donoDaLinha(
  a: ReturnType<typeof alcance>, l: Record<string, unknown>, linha: number,
  equipe: Awaited<ReturnType<typeof equipeDaEmpresa>>, avisos: Ocorrencia[],
): number | null {
  if (a.tipo === "meus") return a.sellerId;
  if (!celula(l.vendedor)) return null;
  const id = acharVendedor(l.vendedor, equipe);
  if (id === null) anotar(avisos, { linha, motivo: `Vendedor "${celula(l.vendedor, 60)}" não está na Equipe: ficou sem dono.` });
  return id;
}

router.post("/importar/contatos", async (req, res): Promise<void> => {
  const pedido = linhasDoPedido(req.body);
  if ("erro" in pedido) { res.status(400).json({ error: pedido.erro }); return; }
  const oid = ownerId(req);
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  const equipe = a.tipo === "todos" ? await equipeDaEmpresa(oid) : [];

  const ignorados: Ocorrencia[] = [], erros: Ocorrencia[] = [], avisos: Ocorrencia[] = [];
  let nIgnorados = 0, nErros = 0;
  const criados = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_IMPORTACAO}, ${oid})`);
    const existentes = await tx
      .select({ empresa: contactsTable.empresa, nome: contactsTable.nome, email: contactsTable.email, telefone: contactsTable.telefone })
      .from(contactsTable)
      .where(eq(contactsTable.ownerId, oid));
    const vistas = new Set(existentes.flatMap((c) => chavesDoContato(c)));

    const novos: (typeof contactsTable.$inferInsert)[] = [];
    pedido.linhas.forEach((l, i) => {
      const linha = numeroDaLinha(l, i);
      const empresa = celula(l.empresa);
      if (!empresa) { nErros++; anotar(erros, { linha, motivo: "Sem empresa." }); return; }
      const c = { empresa, nome: celula(l.nome), email: emailValido(l.email), telefone: celula(l.telefone, 40) };
      // Com e-mail ou telefone, é por eles que se reconhece a pessoa: dois
      // contatos da mesma empresa, com e-mails diferentes, são duas pessoas.
      // Sem nenhum dos dois, vale empresa + nome.
      const chaves = chavesDoContato(c);
      const proprias = chaves.filter((k) => !k.startsWith("n:"));
      if ((proprias.length ? proprias : chaves).some((k) => vistas.has(k))) {
        nIgnorados++; anotar(ignorados, { linha, motivo: "Já existe na base (mesmo e-mail, telefone ou empresa e contato)." }); return;
      }
      chaves.forEach((k) => vistas.add(k));
      // Os avisos só de quem entra: a linha repetida já disse por que não entrou.
      if (preenchido(l.email) && !c.email) anotar(avisos, { linha, motivo: "E-mail inválido: ficou em branco." });
      novos.push({
        ownerId: oid, ...c,
        documento: celula(l.documento, 40),
        cargo: celula(l.cargo, 120),
        segmento: celula(l.segmento, 120),
        endereco: celula(l.endereco, 300),
        observacoes: celula(l.observacoes, 2000),
        sellerId: donoDaLinha(a, l, linha, equipe, avisos),
      });
    });

    if (!novos.length) return 0;
    await tx.insert(contactsTable).values(novos);
    await tx.insert(auditLogsTable).values({
      ownerId: oid,
      operador: req.user?.name ?? "Sistema",
      evento: "IMPORTACAO_PLANILHA",
      detalhes: `${novos.length} cliente(s) importado(s) de planilha; ${nIgnorados} repetido(s) ignorado(s); ${nErros} linha(s) não entraram.`,
    });
    return novos.length;
  });
  res.json({ criados, ignorados: nIgnorados, erros: nErros, detalhes: { ignorados, erros, avisos } });
});

router.post("/importar/negocios", async (req, res): Promise<void> => {
  const pedido = linhasDoPedido(req.body);
  if ("erro" in pedido) { res.status(400).json({ error: pedido.erro }); return; }
  const oid = ownerId(req);
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  const gestao = a.tipo === "todos";
  const equipe = gestao ? await equipeDaEmpresa(oid) : [];
  const quem = req.user?.name ?? "Sistema";

  const ignorados: Ocorrencia[] = [], erros: Ocorrencia[] = [], avisos: Ocorrencia[] = [];
  let nIgnorados = 0, nErros = 0, ganhosSemData = 0, datasCompletadas = 0, arquivados = 0, loteId: number | null = null;
  const agora = new Date();
  let criados: number;
  try { criados = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_IMPORTACAO}, ${oid})`);
    const existentes = await tx
      .select({
        id: leadsTable.id, empresa: leadsTable.empresa, nome: leadsTable.nome, email: leadsTable.email, telefone: leadsTable.telefone,
        valor: leadsTable.valor, estagio: leadsTable.estagio, listId: leadsTable.listId, closedAt: leadsTable.closedAt,
        externoOrigem: leadsTable.externoOrigem, externoId: leadsTable.externoId,
      })
      .from(leadsTable)
      .where(eq(leadsTable.ownerId, oid));
    // Issue #4: o id da planilha deduplica a reimportação (mesmo com valor ou contato mudado).
    const idsExternos = new Set(existentes.filter((x) => x.externoOrigem === "planilha" && x.externoId).map((x) => x.externoId!));

    // As colunas do Kanban (lib/planilha.ts, colunaDoEstagio). Empresa que
    // ainda não abriu o Kanban não tem nenhuma: o negócio fica sem coluna e o
    // Kanban o encaixa pelo estágio quando as listas nascerem (board.ts).
    const colunas = await tx
      .select({ id: boardListsTable.id, title: boardListsTable.title, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost })
      .from(boardListsTable)
      .where(eq(boardListsTable.ownerId, oid))
      .orderBy(asc(boardListsTable.position), asc(boardListsTable.id));
    // Cada coluna recebe os importados depois dos cards que já tinha.
    const proxima = new Map<number, number>();
    const fins = await tx
      .select({ listId: leadsTable.listId, maxPos: sql<number>`max(${leadsTable.position})::int` })
      .from(leadsTable)
      .where(eq(leadsTable.ownerId, oid))
      .groupBy(leadsTable.listId);
    for (const f of fins) if (f.listId !== null) proxima.set(f.listId, Number(f.maxPos) + 1);

    // O que já está no funil, pela chave de duplicado. O ganho que entrou sem
    // data (uma importação anterior sem a coluna) pode recebê-la agora: é o
    // "importe de novo com a data" que a tela sugere — sem repetir o card.
    // "Ganho" como nos relatórios (analytics.ts): pela coluna de ganhos, ou
    // pelo estágio quando a empresa não tem coluna de ganhos.
    const colunasDeGanho = new Set(colunas.filter((c) => c.isWon).map((c) => c.id));
    const vistas = new Set<string>();
    const ganhoSemData = new Map<string, number>();
    for (const x of existentes) {
      const k = chaveDoNegocio({ ...x, valor: Number(x.valor) });
      vistas.add(k);
      const ganho = colunasDeGanho.size ? x.listId !== null && colunasDeGanho.has(x.listId) : x.estagio === "ganho";
      if (ganho && !x.closedAt) ganhoSemData.set(k, x.id);
    }
    const completar: { id: number; closedAt: Date }[] = [];

    const novos: (typeof leadsTable.$inferInsert)[] = [];
    pedido.linhas.forEach((l, i) => {
      const linha = numeroDaLinha(l, i);
      // Sem um dos dois, o outro serve para os dois: é melhor um card "ACME / ACME"
      // do que perder a linha.
      const empresa = celula(l.empresa) ?? celula(l.nome);
      const nome = celula(l.nome) ?? empresa;
      if (!empresa || !nome) { nErros++; anotar(erros, { linha, motivo: "Sem empresa nem contato." }); return; }
      // Os avisos só valem para quem entra: a linha repetida já diz por que não entrou.
      const ajustes: string[] = [];
      const email = emailValido(l.email);
      if (preenchido(l.email) && !email) ajustes.push("E-mail inválido: ficou em branco.");
      const telefone = celula(l.telefone, 40);
      let valor = 0;
      if (preenchido(l.valor)) {
        const v = lerValor(l.valor);
        if (v === null) ajustes.push(`Valor "${celula(l.valor, 40)}" não é um número: ficou R$ 0.`);
        else valor = v;
      }
      const lido = lerEstagio(l.estagio);
      if (preenchido(l.estagio) && !lido) ajustes.push(`Estágio "${celula(l.estagio, 40)}" desconhecido: entrou em Prospecção.`);
      const estagio = lido ?? "prospeccao";
      const listId = colunaDoEstagio(estagio, colunas, ESTAGIO_TO_TITLE);
      if (estagio === "perdido" && listId === null) {
        nErros++;
        anotar(erros, { linha, motivo: "Negócio perdido, e o Kanban não tem coluna marcada como Perdido. Marque uma (menu da coluna) e importe de novo: só o que falta entra." });
        return;
      }
      // A data de venda: só do ganho, só pela gestão, nunca no futuro.
      let closedAt: Date | null = null;
      if (estagio === "ganho" && gestao && preenchido(l.fechamento)) {
        const dt = lerData(l.fechamento);
        if (!dt) ajustes.push(`Data de fechamento "${celula(l.fechamento, 40)}" não é uma data: entrou como ganho, sem data.`);
        else if (depoisDeHoje(dt)) ajustes.push(`Data de fechamento no futuro (${celula(l.fechamento, 40)}): entrou como ganho, sem data.`);
        else closedAt = dt;
      }
      const chave = chaveDoNegocio({ empresa, nome, email, telefone, valor });
      const externoId = celula(l.id_externo, 120);
      if (externoId && idsExternos.has(externoId)) {
        nIgnorados++; anotar(ignorados, { linha, motivo: `Esse negócio já foi importado (ID ${externoId} da planilha).` });
        return;
      }
      if (vistas.has(chave)) {
        const semData = ganhoSemData.get(chave);
        if (closedAt && semData !== undefined) {
          ganhoSemData.delete(chave);
          completar.push({ id: semData, closedAt });
          nIgnorados++; anotar(ignorados, { linha, motivo: "Já estava no funil como ganho sem data: ganhou a data de fechamento." });
          return;
        }
        nIgnorados++; anotar(ignorados, { linha, motivo: "Esse negócio já está no funil (mesma empresa, contato e valor)." });
        return;
      }
      vistas.add(chave);
      if (externoId) idsExternos.add(externoId);
      if (estagio === "ganho" && !closedAt) ganhosSemData++;
      // Issue #4: a data original (nunca no futuro). Sem ela, vale a de hoje, como antes.
      let dataCriacao: Date | null = null;
      if (preenchido(l.criacao)) {
        const dt = lerData(l.criacao);
        if (!dt) ajustes.push(`Data de criação "${celula(l.criacao, 40)}" não é uma data: ficou a de hoje.`);
        else if (depoisDeHoje(dt)) ajustes.push(`Data de criação no futuro (${celula(l.criacao, 40)}): ficou a de hoje.`);
        else dataCriacao = dt;
      }
      // Aberto e antigo (mais de 180 dias) vai para o Histórico; ganho e perdido contam só no mês deles.
      const historico = vaiParaHistorico({ aberto: estagio !== "ganho" && estagio !== "perdido", dataOriginal: dataCriacao, agora });
      if (historico) arquivados++;
      ajustes.forEach((motivo) => anotar(avisos, { linha, motivo }));
      const position = listId !== null ? proxima.get(listId) ?? 0 : 0;
      if (listId !== null) proxima.set(listId, position + 1);
      novos.push({
        ownerId: oid, nome, empresa, email, telefone, valor: String(valor),
        // O perdido fica "prospeccao", como resolveList() (leads.ts) faz com toda
        // coluna que não é a de ganhos.
        estagio: estagio === "perdido" ? "prospeccao" : estagio,
        segmento: celula(l.segmento, 120), origem: celula(l.origem, 120) ?? "Planilha", obs: celula(l.obs, 2000),
        sellerId: donoDaLinha(a, l, linha, equipe, avisos), listId, position, closedAt,
        ...(dataCriacao ? { dataCriacao } : {}),
        ...(externoId ? { externoOrigem: "planilha", externoId } : {}),
        importadoEm: agora,
        ...(historico ? { arquivadoEm: agora, arquivadoMotivo: MOTIVO.importacao } : {}),
      });
    });

    // A data só entra onde ainda falta: quem já tem data de venda não muda.
    for (const c of completar) {
      const r = await tx.update(leadsTable).set({ closedAt: c.closedAt })
        .where(and(eq(leadsTable.id, c.id), eq(leadsTable.ownerId, oid), isNull(leadsTable.closedAt)))
        .returning({ id: leadsTable.id });
      datasCompletadas += r.length;
    }
    if (!novos.length) {
      if (datasCompletadas) {
        await tx.insert(auditLogsTable).values({ ownerId: oid, operador: quem, evento: "IMPORTACAO_PLANILHA", detalhes: `Planilha: ${datasCompletadas} negócio(s) ganho(s) receberam a data de fechamento.` });
      }
      return 0;
    }
    // Issue #35: no Gratuito, os negócios ativos que a planilha traz respeitam o teto (o Histórico não conta).
    // Revisão do #36: o perdido (na coluna de perda) também não conta — só bloqueia quem entra ativo.
    const colunasDePerda = new Set((await tx.select({ id: boardListsTable.id }).from(boardListsTable)
      .where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isLost, true)))).map((c) => c.id));
    const ativosNovos = ativosQueEntram(novos.map((n) => ({ estagio: n.estagio, arquivado: !!n.arquivadoEm, perdido: n.listId != null && colunasDePerda.has(n.listId) })));
    if (ativosNovos) {
      const teto = await bloqueioDoTetoDeNegocios(req, ativosNovos);
      if (teto) throw new TetoDeNegocios(teto);
    }
    // Issue #4: a importação vira um lote (o mesmo registro da migração): é por ele que se desarquiva tudo de uma vez.
    const [lote] = await tx.insert(importacoesTable).values({
      ownerId: oid, criadoPor: req.user?.userId ?? null, criadoPorNome: quem, gestao, vendedorId: a.tipo === "meus" ? a.sellerId : null,
      tipo: "negocios", fonte: "planilha", status: "concluida", total: pedido.linhas.length, recebidas: pedido.linhas.length,
      processadas: pedido.linhas.length, criados: novos.length, ignorados: nIgnorados, erros: nErros,
      detalhes: { arquivados }, iniciadaEm: agora, concluidaEm: agora, avisado: true,
    }).returning({ id: importacoesTable.id });
    loteId = lote!.id;
    for (const n of novos) n.importacaoId = loteId;
    const feitos = await tx.insert(leadsTable).values(novos).returning({ id: leadsTable.id, listId: leadsTable.listId });
    // A entrada na coluna vai para o histórico, como no card criado à mão
    // (leads.ts): é dela que o Gargalo por Etapa conta o tempo em cada etapa.
    const tituloDa = new Map(colunas.map((c) => [c.id, c.title]));
    const historico = feitos
      .filter((f) => f.listId !== null && tituloDa.has(f.listId))
      .map((f) => ({ ownerId: oid, leadId: f.id, tipo: "estagio", titulo: tituloDa.get(f.listId!)!, descricao: "Importado de planilha", operador: quem }));
    if (historico.length) await tx.insert(leadHistoryTable).values(historico);
    await tx.insert(auditLogsTable).values({
      ownerId: oid,
      operador: quem,
      evento: "IMPORTACAO_PLANILHA",
      detalhes: `Lote #${loteId}: ${feitos.length} negócio(s) importado(s) de planilha${arquivados ? ` (${arquivados} aberto(s) com mais de 180 dias foram para o Histórico)` : ""}; ${nIgnorados} repetido(s) ignorado(s)${datasCompletadas ? ` (${datasCompletadas} receberam a data de fechamento)` : ""}; ${nErros} linha(s) não entraram.`,
    });
    return feitos.length;
  }); } catch (e) {
    if (e instanceof TetoDeNegocios) { res.status(403).json(e.resposta); return; }
    throw e;
  }
  res.json({ criados, ignorados: nIgnorados, erros: nErros, ganhosSemData, datasCompletadas, arquivados, importacao_id: loteId, recado_historico: recadoDoHistorico(arquivados), detalhes: { ignorados, erros, avisos } });
});

export default router;
