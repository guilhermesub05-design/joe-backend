// ─────────────────────────────────────────────────────────────────────────────
// A migração nos bastidores: a fila no Postgres e o processador em lotes
//
// POR QUE NÃO BULLMQ: o BullMQ precisa de um Redis, e a hospedagem (Node.js
// gerenciado da Hostinger) não tem. A fila mora no próprio Postgres, que já
// está lá, é durável e é compartilhado pelos processos:
//
//   · cada processo do JOE tem um trabalhador que REIVINDICA a próxima
//     importação com FOR UPDATE SKIP LOCKED — dois processos nunca pegam a
//     mesma; uma empresa processa uma de cada vez (índice único parcial);
//   · o trabalho anda em lotes de 500 registros. Cada lote é UMA transação que
//     grava os registros E o ponto onde parou — se o processo cair no meio
//     (reinício, publicação), o lote volta atrás inteiro e outro processo
//     continua dali, sem duplicar nem pular nada;
//   · o trabalhador dá sinal de vida a cada lote; sem sinal por 90 s, a
//     importação é dada como órfã e outro processo assume.
//
// Memória: um lote de 500 por vez, e um índice das chaves que já existem na
// empresa (id externo, e-mail, CNPJ, telefone → id) — dezenas de MB para
// 50 mil registros, nunca a base inteira com todos os campos.
//
// Poucas idas ao banco por lote (o banco de produção fica a ~120 ms): um
// INSERT com todas as linhas novas, um UPDATE ... FROM (VALUES ...) com todas
// as que mudaram, um INSERT com o histórico. 50 mil registros levam poucos
// minutos.
//
// MULTIEMPRESA: o owner_id de TUDO o que se grava vem da importação (a empresa
// de quem pediu, na hora de pedir) — nunca do arquivo nem do HubSpot. As
// atualizações têm "AND owner_id = $empresa" no próprio UPDATE.
// ─────────────────────────────────────────────────────────────────────────────
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  db, isDatabaseConfigured, importacoesTable, importacaoLinhasTable, contactsTable, leadsTable, leadHistoryTable,
  boardListsTable, sellersTable, settingsTable, auditLogsTable, type Importacao,
} from "@workspace/db";
import { logger } from "./logger";
import { acharVendedor, celula } from "./planilha";
import {
  LINHAS_POR_LOTE, MAX_OCORRENCIAS, MAX_REGISTROS_HUBSPOT, POLITICAS, chavesDoContato, chavesDoNegocio, linhaDoHubspot, mesclar, acharContato, acharNegocio,
  normalizarContato, normalizarNegocio, type ContatoNormalizado, type EtapaResolvida, type FormatoDeData, type NegocioNormalizado,
  type Ocorrencia, type Politica, type DonoDoHubspot,
} from "./migracao-regras";
import { clienteDoHubspot, ErroDoHubspot, PROPRIEDADES_DA_EMPRESA, PROPRIEDADES_DO_CONTATO_ASSOCIADO, type ClienteDoHubspot, type Registro } from "./hubspot";
import { vaiParaHistorico, MOTIVO } from "./historico-regras";

export const INSTANCIA_DA_FILA = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
// As variáveis JOE_TESTE_* existem só para os testes de ponta a ponta (derrubar
// um processo no meio e ver outro continuar sem esperar minutos); em produção não existem.
const BATIMENTO_VENCE_S = Math.max(3, Number(process.env.JOE_TESTE_MIGRACAO_BATIMENTO_S) || 90);
const OCIOSO_MS = Math.max(500, Number(process.env.JOE_TESTE_MIGRACAO_OCIOSO_MS) || 15_000);
const PAUSA_ENTRE_LOTES_MS = Math.max(0, Number(process.env.JOE_TESTE_MIGRACAO_PAUSA_MS) || 0);
/** A mesma trava das importações de planilha (routes/importacao.ts): uma escrita em massa por empresa de cada vez. */
export const TRAVA_IMPORTACAO = 7343;

type Linha = { n: number; dados: Record<string, unknown> };
type Ocorrencias = { erros: Ocorrencia[]; ignorados: Ocorrencia[]; avisos: Ocorrencia[] };
type Contas = { processadas: number; criados: number; atualizados: number; ignorados: number; erros: number; arquivados?: number };
type Membro = { id: number; name: string; email: string | null };

type Contexto = {
  job: Importacao;
  owner: number;
  quem: string;
  politica: Politica;
  gestao: boolean;
  vendedorId: number | null;
  formatos: Record<string, FormatoDeData>;
  etapas: Record<string, EtapaResolvida>;
  etapaPadrao: EtapaResolvida | null;
  origemPadrao: string;
  /** "hubspot" (a API, ou uma exportação do HubSpot) ou "planilha": o par (origem, id) é a chave do registro. */
  externoOrigem: string;
  fonteNoTexto: string;
  equipe: Membro[];
  idxContatos: Map<string, number>;
  idxNegocios: Map<string, number>;
  /** Os registros que ESTA importação já criou ou mudou: se aparecem de novo no arquivo, a repetição só completa. */
  tocadosContatos: Set<number>;
  tocadosNegocios: Set<number>;
  posicao: Map<number, number>;
  ocorr: Ocorrencias;
  agora: Date;
};

// ── Ligar, acordar, parar ───────────────────────────────────────────────────
let ligada = false;
let parado = false;
let acordar: (() => void) | null = null;
let atual: number | null = null;
let ultimaManutencao = 0;

/** Liga o trabalhador deste processo (uma vez, no arranque, depois do schema pronto). */
export function iniciarFilaDaMigracao(): void {
  if (ligada || !isDatabaseConfigured) return;
  ligada = true;
  // Desligando (publicação, reinício): solta a importação na hora, para outro
  // processo continuar sem esperar os 90 s de silêncio.
  const soltar = () => {
    parado = true;
    acordar?.();
    if (atual !== null) {
      void db.update(importacoesTable).set({ worker: null, batimento: null })
        .where(and(eq(importacoesTable.id, atual), eq(importacoesTable.worker, INSTANCIA_DA_FILA))).catch(() => undefined);
    }
  };
  process.once("SIGTERM", soltar);
  process.once("SIGINT", soltar);
  void laco();
}

/** Uma importação entrou na fila por este processo: começa já, sem esperar a próxima volta. */
export function acordarFila(): void { acordar?.(); }

async function laco(): Promise<void> {
  while (!parado) {
    let job: Importacao | null = null;
    try {
      job = await reivindicar();
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[migração] não consegui consultar a fila");
    }
    if (job) {
      atual = job.id;
      try { await processar(job); } catch (err) { await falhar(job, err); }
      atual = null;
      continue;
    }
    if (Date.now() - ultimaManutencao > 10 * 60_000) { ultimaManutencao = Date.now(); await manutencao().catch(() => undefined); }
    await new Promise<void>((r) => { const t = setTimeout(r, OCIOSO_MS); t.unref?.(); acordar = () => { clearTimeout(t); r(); }; });
    acordar = null;
  }
}

/**
 * A próxima importação desta fila: uma na fila de uma empresa que não tem
 * outra processando, ou uma processando cujo trabalhador sumiu.
 */
async function reivindicar(): Promise<Importacao | null> {
  try {
    const r = await db.execute(sql`
      UPDATE importacoes SET status = 'processando', worker = ${INSTANCIA_DA_FILA}, batimento = now(),
             iniciada_em = COALESCE(iniciada_em, now())
      WHERE id = (
        SELECT c.id FROM importacoes c
        WHERE (c.status = 'na_fila' AND NOT EXISTS (
                 SELECT 1 FROM importacoes o WHERE o.owner_id = c.owner_id AND o.status = 'processando'))
           OR (c.status = 'processando' AND (c.batimento IS NULL OR c.batimento < now() - make_interval(secs => ${BATIMENTO_VENCE_S})))
        ORDER BY c.id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id`);
    const id = (r.rows[0] as { id?: number } | undefined)?.id;
    if (!id) return null;
    const [job] = await db.select().from(importacoesTable).where(eq(importacoesTable.id, id)).limit(1);
    return job ?? null;
  } catch (err) {
    // Duas empresas iguais ao mesmo tempo esbarram no índice único: fica para a próxima volta.
    if ((err as { code?: string })?.code === "23505" || (err as { cause?: { code?: string } })?.cause?.code === "23505") return null;
    throw err;
  }
}

// ── O processamento ─────────────────────────────────────────────────────────
async function processar(job: Importacao): Promise<void> {
  const ctx = await montarContexto(job);
  logger.info({ importacao: job.id, empresa: job.ownerId, tipo: job.tipo, fonte: job.fonte, total: job.total }, "[migração] processando");
  if (job.fonte === "hubspot") await processarHubspot(ctx);
  else await processarArquivo(ctx);
}

async function montarContexto(job: Importacao): Promise<Contexto> {
  const o = (job.opcoes ?? {}) as Record<string, unknown>;
  const owner = job.ownerId;
  const politica = POLITICAS.includes(o.politica as Politica) ? (o.politica as Politica) : "atualizar";
  const sistema = o.sistema === "hubspot" || job.fonte === "hubspot" ? "hubspot" : "planilha";
  // Os contatos sempre: até numa importação só de negócios, eles se ligam ao
  // contato que já está na base (pelo id do HubSpot ou pelo e-mail).
  const precisaContatos = true;
  const precisaNegocios = job.tipo !== "contatos";
  const [equipe, contatos, negocios, fins] = await Promise.all([
    db.select({ id: sellersTable.id, name: sellersTable.name, email: sellersTable.email }).from(sellersTable).where(eq(sellersTable.ownerId, owner)),
    precisaContatos
      ? db.select({ id: contactsTable.id, email: contactsTable.email, documento: contactsTable.documento, telefone: contactsTable.telefone, empresa: contactsTable.empresa, nome: contactsTable.nome, externoId: contactsTable.externoId, externoOrigem: contactsTable.externoOrigem })
        .from(contactsTable).where(eq(contactsTable.ownerId, owner))
      : Promise.resolve([]),
    precisaNegocios
      ? db.select({ id: leadsTable.id, empresa: leadsTable.empresa, nome: leadsTable.nome, email: leadsTable.email, telefone: leadsTable.telefone, valor: leadsTable.valor, externoId: leadsTable.externoId, externoOrigem: leadsTable.externoOrigem })
        .from(leadsTable).where(eq(leadsTable.ownerId, owner))
      : Promise.resolve([]),
    precisaNegocios
      ? db.select({ listId: leadsTable.listId, maxPos: sql<number>`max(${leadsTable.position})::int` }).from(leadsTable).where(eq(leadsTable.ownerId, owner)).groupBy(leadsTable.listId)
      : Promise.resolve([]),
  ]);
  const idxContatos = new Map<string, number>();
  for (const c of contatos) for (const k of chavesDoContato(c)) if (!idxContatos.has(k)) idxContatos.set(k, c.id);
  const idxNegocios = new Map<string, number>();
  for (const n of negocios) for (const k of chavesDoNegocio({ ...n, valor: Number(n.valor) })) if (!idxNegocios.has(k)) idxNegocios.set(k, n.id);
  const posicao = new Map<number, number>();
  for (const f of fins) if (f.listId !== null) posicao.set(f.listId, Number(f.maxPos) + 1);
  const d = (job.detalhes ?? {}) as Partial<Ocorrencias>;
  return {
    job, owner, quem: job.criadoPorNome, politica,
    gestao: job.gestao, vendedorId: job.vendedorId,
    formatos: (o.formatos ?? {}) as Record<string, FormatoDeData>,
    etapas: (o.etapasResolvidas ?? {}) as Record<string, EtapaResolvida>,
    etapaPadrao: (o.etapaPadrao ?? null) as EtapaResolvida | null,
    origemPadrao: sistema === "hubspot" ? "HubSpot" : "Planilha",
    externoOrigem: sistema,
    fonteNoTexto: sistema === "hubspot" ? "no HubSpot" : "na planilha",
    equipe, idxContatos, idxNegocios, posicao, tocadosContatos: new Set(), tocadosNegocios: new Set(),
    ocorr: { erros: d.erros ?? [], ignorados: d.ignorados ?? [], avisos: d.avisos ?? [] },
    agora: new Date(),
  };
}

const anotar = (lista: Ocorrencia[], linha: number, motivo: string) => { if (lista.length < MAX_OCORRENCIAS) lista.push({ linha, motivo }); };
/** O mesmo registro duas vezes na mesma importação: a linha do arquivo, ou o registro do HubSpot. */
const repetidoDe = (ctx: Contexto, primeira: number) => ctx.job.fonte === "hubspot" ? `Repetido no HubSpot (registro ${primeira}): juntado com ele.` : `Repetido no arquivo (linha ${primeira}): juntado com ela.`;

/**
 * A mesma pessoa (ou o mesmo negócio) duas vezes no arquivo: a primeira vez
 * vale, e a repetição só preenche o que ficou em branco nela.
 */
function completarCom<T extends object>(alvo: T, novo: T, ignorar: readonly string[] = []): void {
  const a = alvo as Record<string, unknown>;
  for (const [k, v] of Object.entries(novo as Record<string, unknown>)) {
    if (ignorar.includes(k) || v === null || v === undefined || v === "") continue;
    if (a[k] === null || a[k] === undefined || a[k] === "") a[k] = v;
  }
}

/** O arquivo: as linhas guardadas, de 500 em 500, a partir de onde parou. */
async function processarArquivo(ctx: Contexto): Promise<void> {
  let cursor = Number((ctx.job.cursor as { linha?: number })?.linha ?? 0) || 0;
  for (;;) {
    if (parado) return;
    const linhas = await db.select({ id: importacaoLinhasTable.id, n: importacaoLinhasTable.n, dados: importacaoLinhasTable.dados })
      .from(importacaoLinhasTable)
      .where(and(eq(importacaoLinhasTable.importacaoId, ctx.job.id), sql`${importacaoLinhasTable.id} > ${cursor}`))
      .orderBy(asc(importacaoLinhasTable.id))
      .limit(LINHAS_POR_LOTE);
    if (!linhas.length) break;
    const ultimo = linhas[linhas.length - 1]!.id;
    const ok = await gravarLote(ctx, ctx.job.tipo === "contatos" ? "contatos" : "negocios", linhas.map((l) => ({ n: l.n, dados: l.dados ?? {} })), { linha: ultimo });
    if (!ok) return;
    cursor = ultimo;
    if (PAUSA_ENTRE_LOTES_MS) await new Promise((r) => setTimeout(r, PAUSA_ENTRE_LOTES_MS));
  }
  await concluir(ctx);
}

/** O HubSpot: os contatos (com a empresa associada) e depois os negócios (com empresa e contato). */
async function processarHubspot(ctx: Contexto): Promise<void> {
  const [s] = await db.select({ token: settingsTable.hubspotToken }).from(settingsTable).where(eq(settingsTable.ownerId, ctx.owner)).orderBy(sql`${settingsTable.id} desc`).limit(1);
  if (!s?.token) throw new ErroDoHubspot(401, "token", "O token do HubSpot não está mais salvo nesta empresa. Conecte de novo pelo assistente de importação.");
  const hs = clienteDoHubspot(s.token);
  const o = (ctx.job.opcoes ?? {}) as Record<string, unknown>;
  const mapa = (ctx.job.mapa ?? {}) as { contatos?: Record<string, string>; negocios?: Record<string, string> };
  const objetos = (Array.isArray(o.objetos) ? o.objetos : []).filter((x): x is "contatos" | "negocios" => x === "contatos" || x === "negocios");
  const donos = new Map<string, DonoDoHubspot>();
  const lista = await hs.donos();
  for (const d of lista ?? []) donos.set(d.id, d);

  let cur = (ctx.job.cursor ?? {}) as { fase?: "contatos" | "negocios"; depois?: string | null; feitos?: number; fim?: boolean };
  // Caiu depois do último lote e antes de fechar: só falta fechar.
  if (cur.fim) { await concluir(ctx); return; }
  const fases = objetos.length ? objetos : (ctx.job.tipo === "tudo" ? ["contatos", "negocios"] as const : [ctx.job.tipo as "contatos" | "negocios"]);
  let i = cur.fase ? Math.max(0, fases.indexOf(cur.fase)) : 0;
  for (; i < fases.length; i++) {
    const fase = fases[i]!;
    let depois = cur.fase === fase ? cur.depois ?? null : null;
    let feitos = cur.fase === fase ? cur.feitos ?? 0 : 0;
    const m = mapa[fase] ?? {};
    const props = [...new Set(Object.keys(m).filter((p) => !p.startsWith("@")).concat(fase === "contatos" ? ["createdate", "company"] : ["dealstage", "createdate"]))];
    for (;;) {
      if (parado) return;
      if (!(await bater(ctx))) return;
      const pagina = await hs.pagina(fase === "contatos" ? "contacts" : "deals", props, depois, fase === "contatos" ? ["companies"] : ["companies", "contacts"]);
      const linhas = await linhasDaPagina(hs, fase, pagina.registros, m, donos, feitos);
      const proximo = pagina.depois;
      const fim = !proximo || feitos + linhas.length >= MAX_REGISTROS_HUBSPOT;
      const novoCursor = fim
        ? (i + 1 < fases.length ? { fase: fases[i + 1], depois: null, feitos: 0 } : { fase, depois: null, feitos: feitos + linhas.length, fim: true })
        : { fase, depois: proximo, feitos: feitos + linhas.length };
      if (linhas.length) {
        const ok = await gravarLote(ctx, fase, linhas, novoCursor);
        if (!ok) return;
      } else if (!(await salvarCursor(ctx, novoCursor))) return;
      feitos += linhas.length;
      depois = proximo;
      if (fim) break;
    }
    cur = {};
  }
  await concluir(ctx);
}

/** As associações de uma página (a empresa e o contato principais), lidas em lote. */
async function linhasDaPagina(hs: ClienteDoHubspot, fase: "contatos" | "negocios", registros: Registro[], mapa: Record<string, string>, donos: ReadonlyMap<string, DonoDoHubspot>, base: number): Promise<Linha[]> {
  const principal = (r: Registro, tipo: string): string | null => {
    const lista = r.associations?.[tipo]?.results ?? [];
    const p = lista.find((a) => a.type && !/unlabeled/i.test(a.type)) ?? lista[0];
    return p ? String(p.id) : null;
  };
  const precisaEmpresa = Object.keys(mapa).some((p) => p.startsWith("@empresa."));
  const precisaContato = fase === "negocios";
  const idsEmpresa = precisaEmpresa ? registros.map((r) => principal(r, "companies")).filter((x): x is string => !!x) : [];
  const idsContato = precisaContato ? registros.map((r) => principal(r, "contacts")).filter((x): x is string => !!x) : [];
  const propsEmpresa = [...new Set(PROPRIEDADES_DA_EMPRESA.concat(Object.keys(mapa).filter((p) => p.startsWith("@empresa.")).map((p) => p.slice(9))))];
  const [empresas, contatos] = await Promise.all([
    idsEmpresa.length ? hs.lerVarios("companies", idsEmpresa, propsEmpresa).catch((err) => { if (err instanceof ErroDoHubspot && err.tipo === "escopo") return new Map<string, Record<string, unknown>>(); throw err; }) : Promise.resolve(new Map<string, Record<string, unknown>>()),
    idsContato.length ? hs.lerVarios("contacts", idsContato, PROPRIEDADES_DO_CONTATO_ASSOCIADO).catch((err) => { if (err instanceof ErroDoHubspot && err.tipo === "escopo") return new Map<string, Record<string, unknown>>(); throw err; }) : Promise.resolve(new Map<string, Record<string, unknown>>()),
  ]);
  return registros.map((r, i) => {
    const e = principal(r, "companies"), c = principal(r, "contacts");
    return {
      n: base + i + 1,
      dados: linhaDoHubspot(r, mapa, { empresa: e ? empresas.get(e) ?? null : null, contato: c ? (contatos.get(c) as Record<string, unknown> & { id?: string }) ?? { id: c } : null }, donos),
    };
  });
}

// ── Um lote: uma transação ──────────────────────────────────────────────────
type DepoisDoCommit = (() => void)[];

/**
 * Grava um lote e o ponto onde parou, numa transação só. Devolve false quando
 * a importação deixou de ser deste processo (outro assumiu) ou foi cancelada.
 */
async function gravarLote(ctx: Contexto, fase: "contatos" | "negocios", linhas: Linha[], cursor: Record<string, unknown>): Promise<boolean> {
  for (let tentativa = 0; ; tentativa++) {
    const depois: DepoisDoCommit = [];
    const ocorr: Ocorrencias = { erros: [...ctx.ocorr.erros], ignorados: [...ctx.ocorr.ignorados], avisos: [...ctx.ocorr.avisos] };
    const contas: Contas = { processadas: linhas.length, criados: 0, atualizados: 0, ignorados: 0, erros: 0 };
    try {
      const resultado = await db.transaction(async (tx) => {
        const [eu] = await tx.select({ worker: importacoesTable.worker, status: importacoesTable.status, cancelar: importacoesTable.cancelar })
          .from(importacoesTable).where(eq(importacoesTable.id, ctx.job.id)).for("update");
        if (!eu || eu.worker !== INSTANCIA_DA_FILA || eu.status !== "processando") return "perdi" as const;
        if (eu.cancelar) {
          await tx.update(importacoesTable).set({ status: "cancelada", worker: null, concluidaEm: new Date(), batimento: new Date() }).where(eq(importacoesTable.id, ctx.job.id));
          return "cancelada" as const;
        }
        await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_IMPORTACAO}, ${ctx.owner})`);
        const antes = { erros: ocorr.erros.length, ignorados: ocorr.ignorados.length, avisos: ocorr.avisos.length };
        if (fase === "contatos") await gravarContatos(tx, ctx, linhas, contas, ocorr, depois);
        else await gravarNegocios(tx, ctx, linhas, contas, ocorr, depois);
        // Contatos E negócios na mesma migração: o relatório diz de qual é cada "registro 12".
        if (ctx.job.tipo === "tudo") {
          for (const k of ["erros", "ignorados", "avisos"] as const) {
            for (let i = antes[k]; i < ocorr[k].length; i++) ocorr[k][i] = { ...ocorr[k][i]!, objeto: fase };
          }
        }
        await tx.update(importacoesTable).set({
          processadas: sql`${importacoesTable.processadas} + ${contas.processadas}`,
          criados: sql`${importacoesTable.criados} + ${contas.criados}`,
          atualizados: sql`${importacoesTable.atualizados} + ${contas.atualizados}`,
          ignorados: sql`${importacoesTable.ignorados} + ${contas.ignorados}`,
          erros: sql`${importacoesTable.erros} + ${contas.erros}`,
          cursor, batimento: new Date(),
          // Issue #4: quantos negócios abertos e antigos foram para o Histórico neste lote (somados ao que já havia).
          detalhes: sql`${JSON.stringify(ocorr)}::jsonb || jsonb_build_object('arquivados', coalesce((${importacoesTable.detalhes}->>'arquivados')::int, 0) + ${contas.arquivados ?? 0}::int)`,
        }).where(eq(importacoesTable.id, ctx.job.id));
        return "ok" as const;
      });
      if (resultado === "ok") {
        for (const f of depois) f();
        ctx.ocorr = ocorr;
        return true;
      }
      if (resultado === "cancelada") {
        await db.delete(importacaoLinhasTable).where(eq(importacaoLinhasTable.importacaoId, ctx.job.id)).catch(() => undefined);
        await auditar(ctx, "MIGRACAO_CANCELADA", `Importação #${ctx.job.id} cancelada por quem pediu; o que já tinha entrado ficou.`);
        logger.info({ importacao: ctx.job.id }, "[migração] cancelada");
      }
      return false;
    } catch (err) {
      // Um id externo que outro caminho gravou no meio do caminho (índice
      // único): o índice em memória ficou velho — refaz e tenta o lote de novo.
      const codigo = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (tentativa < 3) {
        logger.warn({ importacao: ctx.job.id, tentativa, codigo, err: err instanceof Error ? err.message : String(err) }, "[migração] o lote falhou; tentando de novo");
        if (codigo === "23505") {
          const novo = await montarContexto(ctx.job);
          ctx.idxContatos = novo.idxContatos; ctx.idxNegocios = novo.idxNegocios; ctx.posicao = novo.posicao;
        }
        await new Promise((r) => setTimeout(r, 1000 * (tentativa + 1)));
        continue;
      }
      throw err;
    }
  }
}

/** O lote sem registros (uma página vazia do HubSpot): só o ponto onde parou. */
async function salvarCursor(ctx: Contexto, cursor: Record<string, unknown>): Promise<boolean> {
  const r = await db.update(importacoesTable).set({ cursor, batimento: new Date() })
    .where(and(eq(importacoesTable.id, ctx.job.id), eq(importacoesTable.worker, INSTANCIA_DA_FILA), eq(importacoesTable.status, "processando")))
    .returning({ id: importacoesTable.id });
  return r.length > 0;
}

/** O sinal de vida entre uma página e outra do HubSpot (que pode demorar). */
async function bater(ctx: Contexto): Promise<boolean> {
  const r = await db.update(importacoesTable).set({ batimento: new Date() })
    .where(and(eq(importacoesTable.id, ctx.job.id), eq(importacoesTable.worker, INSTANCIA_DA_FILA), eq(importacoesTable.status, "processando")))
    .returning({ cancelar: importacoesTable.cancelar });
  if (!r.length) return false;
  if (r[0]!.cancelar) {
    // O próximo lote encerra; sem lote (página vazia), encerra aqui.
    await db.update(importacoesTable).set({ status: "cancelada", worker: null, concluidaEm: new Date() }).where(eq(importacoesTable.id, ctx.job.id));
    await auditar(ctx, "MIGRACAO_CANCELADA", `Importação #${ctx.job.id} cancelada por quem pediu; o que já tinha entrado ficou.`);
    return false;
  }
  return true;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function donoDaLinha(ctx: Contexto, vendedor: string | null, linha: number, ocorr: Ocorrencias): number | null {
  if (!ctx.gestao) return ctx.vendedorId;
  if (!vendedor) return null;
  const id = acharVendedor(vendedor, ctx.equipe);
  if (id === null) anotar(ocorr.avisos, linha, `Proprietário "${celula(vendedor, 60)}" não está na Equipe do JOE: ficou sem dono.`);
  return id;
}

// ── Contatos ────────────────────────────────────────────────────────────────
type CamposDoContato = {
  empresa: string; nome: string | null; email: string | null; telefone: string | null; documento: string | null; cargo: string | null;
  segmento: string | null; endereco: string | null; observacoes: string | null; sellerId: number | null; createdAt: Date | null;
  externoId: string | null; externoOrigem: string | null;
};
const ATUALIZAVEIS_CONTATO: (keyof CamposDoContato)[] = ["empresa", "nome", "email", "telefone", "documento", "cargo", "segmento", "endereco", "sellerId", "createdAt"];

function camposDoContato(ctx: Contexto, c: ContatoNormalizado, sellerId: number | null): CamposDoContato {
  return {
    empresa: c.empresa, nome: c.nome, email: c.email, telefone: c.telefone, documento: c.documento, cargo: c.cargo,
    segmento: c.segmento, endereco: c.endereco, observacoes: c.observacoes, sellerId, createdAt: c.criadoEm,
    externoId: c.externoId, externoOrigem: c.externoId ? ctx.externoOrigem : null,
  };
}

async function gravarContatos(tx: Tx, ctx: Contexto, linhas: Linha[], contas: Contas, ocorr: Ocorrencias, depois: DepoisDoCommit): Promise<void> {
  type Novo = { linha: number; c: CamposDoContato; chaves: string[] };
  const novos: Novo[] = [];
  const pendente = new Map<string, Novo>();
  const atualizar = new Map<number, { linha: number; c: CamposDoContato; avisos: string[]; repetido: boolean }>();
  for (const { n, dados } of linhas) {
    const r = normalizarContato(dados, { gestao: ctx.gestao, formatos: ctx.formatos, agora: ctx.agora });
    if (!r.ok) { contas.erros++; anotar(ocorr.erros, n, r.erro); continue; }
    const c = camposDoContato(ctx, r.contato, null);
    const chaves = chavesDoContato(c);
    const repetido = acharContato(pendente, chaves);
    if (repetido) {
      completarCom(repetido.c, c);
      contas.ignorados++; anotar(ocorr.ignorados, n, repetidoDe(ctx, repetido.linha));
      continue;
    }
    const existente = acharContato(ctx.idxContatos, chaves);
    c.sellerId = donoDaLinha(ctx, r.contato.vendedor, n, ocorr);
    if (existente !== undefined) {
      const ja = atualizar.get(existente);
      if (ja) {
        completarCom(ja.c, c);
        contas.ignorados++; anotar(ocorr.ignorados, n, repetidoDe(ctx, ja.linha));
        continue;
      }
      if (ctx.politica === "pular") { contas.ignorados++; anotar(ocorr.ignorados, n, "Já estava no JOE: deixado como estava."); continue; }
      atualizar.set(existente, { linha: n, c, avisos: r.avisos, repetido: ctx.tocadosContatos.has(existente) });
      continue;
    }
    const novo = { linha: n, c, chaves };
    novos.push(novo);
    for (const k of chaves) pendente.set(k, novo);
    r.avisos.forEach((a) => anotar(ocorr.avisos, n, a));
  }

  if (atualizar.size) {
    const atuais = await tx.select().from(contactsTable).where(and(eq(contactsTable.ownerId, ctx.owner), inArray(contactsTable.id, [...atualizar.keys()])));
    const mudados: (CamposDoContato & { id: number })[] = [];
    for (const a of atuais) {
      const pedido = atualizar.get(a.id)!;
      if (!ctx.gestao && a.sellerId !== ctx.vendedorId) {
        contas.ignorados++; anotar(ocorr.ignorados, pedido.linha, "Já existe na base da empresa, com outro vendedor: não mexi.");
        continue;
      }
      const base: CamposDoContato = {
        empresa: a.empresa, nome: a.nome, email: a.email, telefone: a.telefone, documento: a.documento, cargo: a.cargo, segmento: a.segmento,
        endereco: a.endereco, observacoes: a.observacoes, sellerId: a.sellerId, createdAt: a.createdAt, externoId: a.externoId, externoOrigem: a.externoOrigem,
      };
      const mud = mesclar(base, pedido.c, pedido.repetido ? "completar" : ctx.politica, ATUALIZAVEIS_CONTATO);
      // As anotações do JOE nunca são trocadas pelas do arquivo: só completadas.
      if (!base.observacoes && pedido.c.observacoes) mud.observacoes = pedido.c.observacoes;
      if (!base.externoId && pedido.c.externoId) { mud.externoId = pedido.c.externoId; mud.externoOrigem = pedido.c.externoOrigem; }
      if (!Object.keys(mud).length) { contas.ignorados++; anotar(ocorr.ignorados, pedido.linha, "Já estava no JOE, igual."); continue; }
      const final = { ...base, ...mud, id: a.id };
      mudados.push(final);
      contas.atualizados++;
      pedido.avisos.forEach((x) => anotar(ocorr.avisos, pedido.linha, x));
      depois.push(() => { ctx.tocadosContatos.add(a.id); for (const k of chavesDoContato(final)) if (!ctx.idxContatos.has(k)) ctx.idxContatos.set(k, a.id); });
    }
    for (const id of atualizar.keys()) if (!atuais.some((a) => a.id === id)) contas.ignorados++; // apagado no meio do caminho
    if (mudados.length) {
      await tx.execute(sql`
        UPDATE contacts AS t SET empresa = v.empresa, nome = v.nome, email = v.email, telefone = v.telefone, documento = v.documento,
          cargo = v.cargo, segmento = v.segmento, endereco = v.endereco, observacoes = v.observacoes, seller_id = v.seller_id,
          created_at = v.created_at, externo_id = v.externo_id, externo_origem = v.externo_origem, updated_at = now()
        FROM (VALUES ${sql.join(mudados.map((m) => sql`(${m.id}::int, ${m.empresa}::text, ${m.nome}::text, ${m.email}::text, ${m.telefone}::text, ${m.documento}::text,
          ${m.cargo}::text, ${m.segmento}::text, ${m.endereco}::text, ${m.observacoes}::text, ${m.sellerId}::int, ${m.createdAt}::timestamptz,
          ${m.externoId}::text, ${m.externoOrigem}::text)`), sql`, `)})
          AS v(id, empresa, nome, email, telefone, documento, cargo, segmento, endereco, observacoes, seller_id, created_at, externo_id, externo_origem)
        WHERE t.id = v.id AND t.owner_id = ${ctx.owner}`);
    }
  }

  if (novos.length) {
    const feitos = await tx.insert(contactsTable).values(novos.map(({ c }) => ({
      ownerId: ctx.owner, empresa: c.empresa, nome: c.nome, email: c.email, telefone: c.telefone, documento: c.documento,
      cargo: c.cargo, segmento: c.segmento, endereco: c.endereco, observacoes: c.observacoes, sellerId: c.sellerId,
      ...(c.createdAt ? { createdAt: c.createdAt } : {}),
      externoId: c.externoId, externoOrigem: c.externoOrigem, importacaoId: ctx.job.id,
    }))).returning({ id: contactsTable.id });
    if (feitos.length !== novos.length) throw new Error("o banco devolveu menos contatos do que foram gravados");
    contas.criados += feitos.length;
    depois.push(() => feitos.forEach((f, i) => { ctx.tocadosContatos.add(f.id); for (const k of novos[i]!.chaves) if (!ctx.idxContatos.has(k)) ctx.idxContatos.set(k, f.id); }));
  }
}

// ── Negócios ────────────────────────────────────────────────────────────────
type CamposDoNegocio = {
  nome: string; empresa: string; email: string | null; telefone: string | null; valor: number;
  listId: number; segmento: string | null; origem: string | null; obs: string | null; sellerId: number | null; contactId: number | null;
  dataCriacao: Date | null; closedAt: Date | null; motivoPerda: NegocioNormalizado["motivoPerda"]; motivoPerdaDetalhe: string | null;
  externoId: string | null; externoOrigem: string | null;
};
const ATUALIZAVEIS_NEGOCIO: (keyof CamposDoNegocio)[] = ["nome", "empresa", "email", "telefone", "valor", "listId", "segmento", "sellerId", "contactId", "dataCriacao", "closedAt", "motivoPerda", "motivoPerdaDetalhe"];

const dataBr = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

async function gravarNegocios(tx: Tx, ctx: Contexto, linhas: Linha[], contas: Contas, ocorr: Ocorrencias, depois: DepoisDoCommit): Promise<void> {
  type Novo = { linha: number; c: CamposDoNegocio; chaves: string[]; etapa: EtapaResolvida; fechadoEm: Date | null };
  const novos: Novo[] = [];
  const pendente = new Map<string, Novo>();
  const atualizar = new Map<number, { linha: number; c: CamposDoNegocio; etapa: EtapaResolvida; fechadoEm: Date | null; avisos: string[]; origemVeio: boolean; repetido: boolean }>();
  const ctxN = { gestao: ctx.gestao, formatos: ctx.formatos, agora: ctx.agora, etapas: ctx.etapas, etapaPadrao: ctx.etapaPadrao, origemPadrao: ctx.origemPadrao };
  for (const { n, dados } of linhas) {
    const r = normalizarNegocio(dados, ctxN);
    if (!r.ok) { contas.erros++; anotar(ocorr.erros, n, r.erro); continue; }
    const g = r.negocio;
    const etapa = g.etapa!;
    // O contato do negócio, quando ele já está na base: pelo id no HubSpot, ou pelo e-mail.
    const contactId = (g.contatoExternoId ? ctx.idxContatos.get(`x:${ctx.externoOrigem}:${g.contatoExternoId}`) : undefined)
      ?? (g.email ? ctx.idxContatos.get("e:" + g.email) : undefined) ?? null;
    const c: CamposDoNegocio = {
      nome: g.nome, empresa: g.empresa, email: g.email, telefone: g.telefone, valor: g.valor, listId: etapa.listId,
      segmento: g.segmento, origem: g.origem, obs: g.obs, sellerId: null, contactId,
      dataCriacao: g.criadoEm, closedAt: etapa.tipo === "ganho" ? g.fechadoEm : null,
      motivoPerda: g.motivoPerda, motivoPerdaDetalhe: g.motivoPerdaDetalhe,
      externoId: g.externoId, externoOrigem: g.externoId ? ctx.externoOrigem : null,
    };
    const chaves = chavesDoNegocio(c);
    const repetido = acharNegocio(pendente, chaves);
    if (repetido) {
      completarCom(repetido.c, c, ["listId"]);
      contas.ignorados++; anotar(ocorr.ignorados, n, repetidoDe(ctx, repetido.linha));
      continue;
    }
    c.sellerId = donoDaLinha(ctx, g.vendedor, n, ocorr);
    const existente = acharNegocio(ctx.idxNegocios, chaves);
    if (existente !== undefined) {
      const ja = atualizar.get(existente);
      if (ja) {
        completarCom(ja.c, c, ["listId"]);
        contas.ignorados++; anotar(ocorr.ignorados, n, repetidoDe(ctx, ja.linha));
        continue;
      }
      if (ctx.politica === "pular") { contas.ignorados++; anotar(ocorr.ignorados, n, "Já estava no funil: deixado como estava."); continue; }
      atualizar.set(existente, { linha: n, c, etapa, fechadoEm: g.fechadoEm, avisos: r.avisos, origemVeio: dados.origem !== undefined && dados.origem !== "", repetido: ctx.tocadosNegocios.has(existente) });
      continue;
    }
    const novo = { linha: n, c, chaves, etapa, fechadoEm: g.fechadoEm };
    novos.push(novo);
    for (const k of chaves) pendente.set(k, novo);
    r.avisos.forEach((a) => anotar(ocorr.avisos, n, a));
  }

  // As posições: cada coluna recebe os importados depois dos cards que já tinha.
  const posicao = new Map(ctx.posicao);
  const proxima = (listId: number) => { const p = posicao.get(listId) ?? 0; posicao.set(listId, p + 1); return p; };
  const agora = new Date();
  const historico: (typeof leadHistoryTable.$inferInsert)[] = [];

  if (atualizar.size) {
    const atuais = await tx.select().from(leadsTable).where(and(eq(leadsTable.ownerId, ctx.owner), inArray(leadsTable.id, [...atualizar.keys()])));
    const colunas = await tx.select({ id: boardListsTable.id, title: boardListsTable.title, isWon: boardListsTable.isWon }).from(boardListsTable).where(eq(boardListsTable.ownerId, ctx.owner));
    const ganhos = new Set(colunas.filter((c) => c.isWon).map((c) => c.id));
    const mudados: (CamposDoNegocio & { id: number; position: number; estagio: "ganho" | "prospeccao" })[] = [];
    for (const a of atuais) {
      const p = atualizar.get(a.id)!;
      if (!ctx.gestao && a.sellerId !== ctx.vendedorId) {
        contas.ignorados++; anotar(ocorr.ignorados, p.linha, "Já está no funil da empresa, com outro vendedor: não mexi.");
        continue;
      }
      const base: CamposDoNegocio = {
        nome: a.nome, empresa: a.empresa, email: a.email, telefone: a.telefone, valor: Number(a.valor), listId: a.listId ?? 0,
        segmento: a.segmento, origem: a.origem, obs: a.obs, sellerId: a.sellerId, contactId: a.contactId,
        dataCriacao: a.dataCriacao, closedAt: a.closedAt, motivoPerda: a.motivoPerda, motivoPerdaDetalhe: a.motivoPerdaDetalhe,
        externoId: a.externoId, externoOrigem: a.externoOrigem,
      };
      // "Só completar": valor R$ 0 conta como em branco.
      const politica = p.repetido ? "completar" : ctx.politica;
      const comparar = politica === "completar" && base.valor === 0 ? { ...base, valor: null as unknown as number } : base;
      const mud = mesclar(comparar, p.c, politica, ATUALIZAVEIS_NEGOCIO);
      if (p.origemVeio && p.c.origem && (politica === "atualizar" ? base.origem !== p.c.origem : !base.origem)) mud.origem = p.c.origem;
      if (!base.obs && p.c.obs) mud.obs = p.c.obs;
      if (!base.externoId && p.c.externoId) { mud.externoId = p.c.externoId; mud.externoOrigem = p.c.externoOrigem; }
      if (a.listId === null) mud.listId = p.c.listId;
      if (!Object.keys(mud).length) { contas.ignorados++; anotar(ocorr.ignorados, p.linha, "Já estava no funil, igual."); continue; }
      const final = { ...base, ...mud };
      const moveu = mud.listId !== undefined && mud.listId !== a.listId;
      const position = moveu ? proxima(final.listId) : a.position;
      mudados.push({ ...final, id: a.id, position, estagio: ganhos.has(final.listId) ? "ganho" : "prospeccao" });
      contas.atualizados++;
      p.avisos.forEach((x) => anotar(ocorr.avisos, p.linha, x));
      if (moveu) {
        const quando = p.etapa.tipo !== "aberta" && p.fechadoEm ? p.fechadoEm : agora;
        historico.push({ ownerId: ctx.owner, leadId: a.id, tipo: "estagio", titulo: p.etapa.titulo, descricao: `Atualizado pela importação (${ctx.origemPadrao})`, operador: ctx.quem, createdAt: quando });
      }
      depois.push(() => { ctx.tocadosNegocios.add(a.id); for (const k of chavesDoNegocio(final)) if (!ctx.idxNegocios.has(k)) ctx.idxNegocios.set(k, a.id); });
    }
    for (const id of atualizar.keys()) if (!atuais.some((a) => a.id === id)) contas.ignorados++;
    if (mudados.length) {
      await tx.execute(sql`
        UPDATE leads AS t SET nome = v.nome, empresa = v.empresa, email = v.email, telefone = v.telefone, valor = v.valor,
          list_id = v.list_id, position = v.position, estagio = v.estagio, segmento = v.segmento, origem = v.origem, obs = v.obs,
          seller_id = v.seller_id, contact_id = v.contact_id, data_criacao = COALESCE(v.data_criacao, t.data_criacao), closed_at = v.closed_at,
          motivo_perda = v.motivo_perda, motivo_perda_detalhe = v.motivo_perda_detalhe, externo_id = v.externo_id, externo_origem = v.externo_origem,
          updated_at = now()
        FROM (VALUES ${sql.join(mudados.map((m) => sql`(${m.id}::int, ${m.nome}::text, ${m.empresa}::text, ${m.email}::text, ${m.telefone}::text,
          ${String(m.valor)}::numeric, ${m.listId}::int, ${m.position}::int, ${m.estagio}::estagio, ${m.segmento}::text, ${m.origem}::text, ${m.obs}::text,
          ${m.sellerId}::int, ${m.contactId}::int, ${m.dataCriacao}::timestamptz, ${m.closedAt}::timestamptz, ${m.motivoPerda}::motivo_perda,
          ${m.motivoPerdaDetalhe}::text, ${m.externoId}::text, ${m.externoOrigem}::text)`), sql`, `)})
          AS v(id, nome, empresa, email, telefone, valor, list_id, position, estagio, segmento, origem, obs, seller_id, contact_id,
               data_criacao, closed_at, motivo_perda, motivo_perda_detalhe, externo_id, externo_origem)
        WHERE t.id = v.id AND t.owner_id = ${ctx.owner}`);
    }
  }

  if (novos.length) {
    const linhasNovas = novos.map(({ c, etapa }) => ({
      ownerId: ctx.owner, nome: c.nome, empresa: c.empresa, email: c.email, telefone: c.telefone, valor: String(c.valor),
      estagio: etapa.tipo === "ganho" ? "ganho" as const : "prospeccao" as const,
      listId: c.listId, position: proxima(c.listId),
      segmento: c.segmento, origem: c.origem, obs: c.obs, sellerId: c.sellerId, contactId: c.contactId,
      ...(c.dataCriacao ? { dataCriacao: c.dataCriacao } : {}),
      closedAt: c.closedAt, motivoPerda: c.motivoPerda, motivoPerdaDetalhe: c.motivoPerdaDetalhe,
      externoId: c.externoId, externoOrigem: c.externoOrigem, importacaoId: ctx.job.id,
      // Issue #4 (B2): marcado como importado; aberto com a data original de mais de 180 dias vai para o Histórico.
      importadoEm: agora,
      ...(vaiParaHistorico({ aberto: etapa.tipo === "aberta", dataOriginal: c.dataCriacao, agora }) ? { arquivadoEm: agora, arquivadoMotivo: MOTIVO.importacao } : {}),
    }));
    contas.arquivados = (contas.arquivados ?? 0) + linhasNovas.filter((x) => "arquivadoEm" in x).length;
    const feitos = await tx.insert(leadsTable).values(linhasNovas).returning({ id: leadsTable.id });
    if (feitos.length !== novos.length) throw new Error("o banco devolveu menos negócios do que foram gravados");
    contas.criados += feitos.length;
    const hoje = dataBr(agora);
    feitos.forEach((f, i) => {
      const { c, etapa, fechadoEm } = novos[i]!;
      // A MÁQUINA DO TEMPO na Timeline: o negócio nasce na data em que nasceu
      // lá; fecha (ganho ou perda) na data em que fechou; o que está aberto
      // entra na coluna hoje — é daqui que o JOE passa a contar o tempo na etapa.
      historico.push({
        ownerId: ctx.owner, leadId: f.id, tipo: "importacao",
        titulo: `Negócio criado ${ctx.fonteNoTexto}`,
        descricao: `Importado para o JOE em ${hoje} por ${ctx.quem}${c.dataCriacao ? "" : " (sem a data original: ficou a da importação)"}`,
        operador: ctx.quem, createdAt: c.dataCriacao ?? agora,
      });
      const etapaOriginal = etapa.rotulo && etapa.rotulo !== etapa.titulo ? ` (${etapa.rotulo})` : "";
      if (etapa.tipo === "aberta") {
        historico.push({ ownerId: ctx.owner, leadId: f.id, tipo: "estagio", titulo: etapa.titulo, descricao: `Etapa ${ctx.fonteNoTexto}${etapaOriginal}`, operador: ctx.quem, createdAt: agora });
      } else {
        const motivo = c.motivoPerdaDetalhe ? `: ${c.motivoPerdaDetalhe}` : "";
        historico.push({
          ownerId: ctx.owner, leadId: f.id, tipo: "estagio", titulo: etapa.titulo,
          descricao: `${etapa.tipo === "ganho" ? "Ganho" : "Perdido"} ${ctx.fonteNoTexto}${etapaOriginal}${etapa.tipo === "perdido" ? motivo : ""}`,
          operador: ctx.quem, createdAt: fechadoEm ?? agora,
        });
      }
    });
    depois.push(() => feitos.forEach((f, i) => { ctx.tocadosNegocios.add(f.id); for (const k of novos[i]!.chaves) if (!ctx.idxNegocios.has(k)) ctx.idxNegocios.set(k, f.id); }));
  }
  if (historico.length) {
    for (let i = 0; i < historico.length; i += 1000) await tx.insert(leadHistoryTable).values(historico.slice(i, i + 1000));
  }
  depois.push(() => { ctx.posicao = posicao; });
}

// ── Fim ─────────────────────────────────────────────────────────────────────
async function concluir(ctx: Contexto): Promise<void> {
  const [fim] = await db.update(importacoesTable).set({ status: "concluida", worker: null, concluidaEm: new Date(), batimento: new Date() })
    .where(and(eq(importacoesTable.id, ctx.job.id), eq(importacoesTable.worker, INSTANCIA_DA_FILA), eq(importacoesTable.status, "processando")))
    .returning();
  if (!fim) return;
  await db.delete(importacaoLinhasTable).where(eq(importacaoLinhasTable.importacaoId, ctx.job.id)).catch(() => undefined);
  const o = (fim.opcoes ?? {}) as Record<string, unknown>;
  const oque = fim.tipo === "contatos" ? "contatos" : fim.tipo === "negocios" ? "negócios" : "contatos e negócios";
  const de = fim.fonte === "hubspot" ? "do HubSpot (API)" : `do arquivo ${fim.arquivoNome ?? ""}`.trim();
  await auditar(ctx, "MIGRACAO_CONCLUIDA",
    `Migração de ${oque} ${de}: ${fim.criados} criado(s), ${fim.atualizados} atualizado(s), ${fim.ignorados} ignorado(s), ${fim.erros} não entraram. Política: ${String(o.politica ?? "atualizar")}.`);
  logger.info({ importacao: fim.id, empresa: fim.ownerId, criados: fim.criados, atualizados: fim.atualizados, ignorados: fim.ignorados, erros: fim.erros }, "[migração] concluída");
}

async function falhar(job: Importacao, err: unknown): Promise<void> {
  const msg = err instanceof ErroDoHubspot ? err.message : "A importação parou por um erro no servidor. O que já tinha entrado ficou; use \"Tentar de novo\" para continuar de onde parou.";
  logger.error({ importacao: job.id, err }, "[migração] falhou");
  await db.update(importacoesTable).set({ status: "falhou", erro: msg, worker: null, batimento: new Date() })
    .where(and(eq(importacoesTable.id, job.id), eq(importacoesTable.worker, INSTANCIA_DA_FILA))).catch(() => undefined);
  await db.insert(auditLogsTable).values({ ownerId: job.ownerId, operador: job.criadoPorNome, evento: "MIGRACAO_FALHOU", detalhes: `Importação #${job.id}: ${msg}` }).catch(() => undefined);
}

async function auditar(ctx: Contexto, evento: string, detalhes: string): Promise<void> {
  await db.insert(auditLogsTable).values({ ownerId: ctx.owner, operador: ctx.quem, evento, detalhes }).catch(() => undefined);
}

/** As linhas de envios que nunca terminaram (a aba fechou no meio) saem depois de um dia. */
async function manutencao(): Promise<void> {
  await db.execute(sql`
    WITH velhas AS (
      UPDATE importacoes SET status = 'abandonada', concluida_em = now()
      WHERE status = 'recebendo' AND created_at < now() - interval '24 hours'
      RETURNING id)
    DELETE FROM importacao_linhas WHERE importacao_id IN (SELECT id FROM velhas)`);
  await db.execute(sql`
    DELETE FROM importacao_linhas WHERE importacao_id IN (
      SELECT id FROM importacoes WHERE status IN ('falhou', 'cancelada', 'abandonada', 'concluida') AND COALESCE(concluida_em, created_at) < now() - interval '7 days')`);
}
