// ─────────────────────────────────────────────────────────────────────────────
// Migração de outro CRM: o assistente "Importar dados (HubSpot / CSV)"
//
//   GET  /migracao/campos?tipo=            os campos do JOE (o "Para"), as colunas do Kanban, o HubSpot
//   POST /migracao/etapas                  as etapas que vieram no arquivo → a coluna sugerida de cada uma
//   POST /migracao/hubspot/conectar        confere (e guarda) o token do aplicativo privado
//   POST /migracao/hubspot/amostra         as propriedades, 3 registros de verdade e as etapas dos funis
//   POST /migracao                         cria a importação (arquivo: "recebendo"; HubSpot: já na fila)
//   POST /migracao/:id/linhas              o arquivo, em partes de até 2.000 linhas
//   POST /migracao/:id/iniciar             fim do envio: entra na fila
//   GET  /migracao/:id                     o progresso (e o relatório, no fim)
//   GET  /migracao[?pendentes=1]           as importações recentes (ou as que a tela ainda não avisou)
//   POST /migracao/:id/visto | cancelar | retomar
//
// Quem grava é o processador em segundo plano (lib/migracao-fila.ts). Aqui só
// se decide quem pode, o que vale, e a empresa de tudo o que entrar — a da
// requisição, guardada na importação: nada do arquivo escolhe empresa.
//
// Quem pode: o arquivo de contatos, quem abre Contatos; o de negócios, quem
// abre o Kanban (o vendedor importa para si). O HubSpot direto é da gestão com
// acesso a Integrações — é o token da empresa.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, importacoesTable, boardListsTable, settingsTable, auditLogsTable, type Importacao } from "@workspace/db";
import { ownerId, isAdmin } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { recadoDoHistorico } from "../lib/historico-regras";
import { podeAbrirModulo } from "../lib/modulos";
import { exigirElevacao } from "../lib/elevacao";
import { ensureLists, ESTAGIO_TO_TITLE } from "./board";
import { acordarFila } from "../lib/migracao-fila";
import { celula, normalizarTexto } from "../lib/planilha";
import {
  clienteDoHubspot, ErroDoHubspot, ESCOPO_DE, PROPRIEDADES_PADRAO, PROPRIEDADES_DA_EMPRESA, PROPRIEDADES_DO_CONTATO_ASSOCIADO,
  propriedadesExtras, type Registro,
} from "../lib/hubspot";
import {
  MAX_LINHAS_ARQUIVO, MAX_REGISTROS_HUBSPOT, LINHAS_POR_ENVIO, POLITICAS, camposDo, chaveDaEtapa, tipoDaEtapa, colunaSugerida,
  etapasDosPipelines, tituloDeColuna, linhaDoHubspot, type TipoDeDado, type TipoDeEtapa, type EtapaResolvida, type Politica,
  type DonoDoHubspot,
} from "../lib/migracao-regras";

const router: IRouter = Router();
const MASCARA = "••••••••";

// O mapeamento que o HubSpot pede, já pronto: as propriedades padrão de lá têm
// sempre o mesmo nome. A tela parte daqui (e do autoMatchColumns para as
// propriedades personalizadas) — o cliente só confere.
const SUGESTAO_HUBSPOT: Readonly<Record<TipoDeDado, Readonly<Record<string, string>>>> = {
  contatos: {
    firstname: "nome", lastname: "sobrenome", email: "email", phone: "telefone", mobilephone: "telefone2", "@empresa.name": "empresa",
    jobtitle: "cargo", "@empresa.industry": "segmento", city: "cidade", state: "uf", address: "endereco", createdate: "criado_em", hubspot_owner_id: "vendedor",
  },
  negocios: {
    dealname: "negocio", amount: "valor", dealstage: "estagio", createdate: "criado_em", closedate: "fechamento", hubspot_owner_id: "vendedor",
    closed_lost_reason: "motivo_perda", description: "obs", hs_analytics_source: "origem", "@empresa.name": "empresa", "@empresa.industry": "segmento",
    "@contato.nome": "nome", "@contato.email": "email", "@contato.phone": "telefone",
  },
};
const ATIVAS = ["recebendo", "na_fila", "processando"];
const FINAIS = ["concluida", "cancelada", "falhou", "abandonada"];
const MODULO_DE: Record<TipoDeDado, { chave: string; nome: string }> = {
  contatos: { chave: "contatos", nome: "Contatos" },
  negocios: { chave: "kanban", nome: "Kanban CRM" },
};

// ── Quem pode ───────────────────────────────────────────────────────────────
async function liberado(req: Request, res: Response, tipos: TipoDeDado[]): Promise<boolean> {
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return false; }
  for (const t of tipos) {
    if (!(await podeAbrirModulo(req, MODULO_DE[t].chave))) {
      res.status(403).json({ error: `Seu acesso a ${MODULO_DE[t].nome} está desligado: sem ele, não dá para importar ${t === "contatos" ? "contatos" : "negócios"}.` });
      return false;
    }
  }
  return true;
}

async function podeHubspot(req: Request): Promise<boolean> {
  return alcance(req).tipo === "todos" && (await podeAbrirModulo(req, "hubspot"));
}

async function exigeHubspot(req: Request, res: Response): Promise<boolean> {
  if (await podeHubspot(req)) return true;
  res.status(403).json({ error: "A conexão direta com o HubSpot é da gestão da empresa, com acesso a Integrações. Você pode importar o arquivo exportado (CSV)." });
  return false;
}

async function tokenDaEmpresa(oid: number): Promise<string | null> {
  const [s] = await db.select({ token: settingsTable.hubspotToken }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return s?.token || null;
}

async function salvarToken(oid: number, token: string): Promise<void> {
  const [s] = await db.select({ id: settingsTable.id }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  if (s) await db.update(settingsTable).set({ hubspotToken: token }).where(eq(settingsTable.id, s.id));
  else await db.insert(settingsTable).values({ ownerId: oid, hubspotToken: token });
}

function erroDoHubspot(res: Response, err: unknown): void {
  if (err instanceof ErroDoHubspot) {
    const status = err.tipo === "token" ? 400 : err.tipo === "escopo" ? 400 : err.tipo === "limite" ? 429 : 502;
    res.status(status).json({ error: err.message, tipo: err.tipo });
    return;
  }
  throw err;
}

// ── O que a tela mostra de uma importação ───────────────────────────────────
function resumo(j: Importacao, comDetalhes = false) {
  const o = (j.opcoes ?? {}) as Record<string, unknown>;
  // Issue #4 (B2): quantos abertos e antigos foram para o Histórico, e o recado de como desarquivar o lote.
  const arquivados = Number((j.detalhes as Record<string, unknown> | null)?.arquivados ?? 0) || 0;
  return {
    arquivados, recado_historico: recadoDoHistorico(arquivados),
    id: j.id, tipo: j.tipo, fonte: j.fonte, status: j.status, arquivo_nome: j.arquivoNome,
    total: j.total, recebidas: j.recebidas, processadas: j.processadas,
    criados: j.criados, atualizados: j.atualizados, ignorados: j.ignorados, erros: j.erros,
    percentual: j.total ? Math.min(100, Math.floor((j.processadas * 100) / j.total)) : 0,
    erro: j.erro, criado_por: j.criadoPorNome, politica: o.politica ?? "atualizar",
    criada_em: j.createdAt, iniciada_em: j.iniciadaEm, concluida_em: j.concluidaEm, avisado: j.avisado,
    ...(comDetalhes ? { detalhes: j.detalhes ?? {} } : {}),
  };
}

/** A importação desta empresa (e, para o vendedor, dele). Senão, 404. */
async function daEmpresa(req: Request, res: Response): Promise<Importacao | null> {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(404).json({ error: "Importação não encontrada." }); return null; }
  const [j] = await db.select().from(importacoesTable).where(and(eq(importacoesTable.id, id), eq(importacoesTable.ownerId, ownerId(req)))).limit(1);
  const a = alcance(req);
  if (!j || (a.tipo !== "todos" && j.criadoPor !== req.user?.userId)) { res.status(404).json({ error: "Importação não encontrada." }); return null; }
  return j;
}

const tipoDoPedido = (v: unknown): TipoDeDado => (v === "negocios" ? "negocios" : "contatos");

// ── Os campos do JOE ────────────────────────────────────────────────────────
router.get("/migracao/campos", async (req, res): Promise<void> => {
  const tipo = tipoDoPedido(req.query.tipo);
  if (!(await liberado(req, res, [tipo]))) return;
  const oid = ownerId(req);
  const gestao = alcance(req).tipo === "todos";
  const colunas = tipo === "negocios" ? (await ensureLists(oid)) : [];
  const disponivel = await podeHubspot(req);
  res.json({
    tipo, gestao,
    campos: camposDo(tipo, gestao).map((c) => ({ chave: c.chave, rotulo: c.rotulo, grupo: c.grupo, obrigatorio: !!c.obrigatorio, dica: c.dica ?? null, sinonimos: c.sinonimos })),
    colunas: colunas.map((l) => ({ id: l.id, titulo: l.title, cor: l.color, ganho: l.isWon, perdido: l.isLost })),
    podeCriarColunas: gestao,
    hubspot: { disponivel, conectado: disponivel ? !!(await tokenDaEmpresa(oid)) : false },
    limites: { linhas: MAX_LINHAS_ARQUIVO, porEnvio: LINHAS_POR_ENVIO },
  });
});

/** As etapas que vieram no arquivo, cada uma com o que ela parece ser e a coluna sugerida. */
router.post("/migracao/etapas", async (req, res): Promise<void> => {
  if (!(await liberado(req, res, ["negocios"]))) return;
  const valores = Array.isArray(req.body?.valores) ? (req.body.valores as unknown[]).slice(0, 300) : [];
  const colunas = (await ensureLists(ownerId(req))).map((l) => ({ id: l.id, title: l.title, isWon: l.isWon, isLost: l.isLost }));
  const etapas = valores.map((v) => {
    const x = (v && typeof v === "object" ? v : { valor: v }) as { valor?: unknown; total?: unknown };
    const rotulo = celula(x.valor, 120) ?? "";
    const tipo = tipoDaEtapa(rotulo);
    return {
      chave: chaveDaEtapa(rotulo), rotulo, total: Number(x.total) || 0, tipo,
      sugestao: colunaSugerida(rotulo, tipo, colunas, ESTAGIO_TO_TITLE),
      // A sugestão é uma coluna parecida de verdade, ou só a de entrada?
      parecida: colunaSugerida(rotulo, tipo, colunas, ESTAGIO_TO_TITLE, { soParecida: true }) !== null,
    };
  }).filter((e) => e.chave);
  res.json({ etapas });
});

// ── HubSpot: conectar ───────────────────────────────────────────────────────
router.post("/migracao/hubspot/conectar", async (req, res): Promise<void> => {
  if (!(await exigeHubspot(req, res))) return;
  const oid = ownerId(req);
  const veio = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const novo = veio && veio !== MASCARA ? veio : null;
  if (novo && (novo.length < 20 || novo.length > 500 || /\s/.test(novo))) {
    res.status(400).json({ error: "Isso não parece um token de aplicativo privado do HubSpot (ele começa com \"pat-\" e não tem espaços)." });
    return;
  }
  const token = novo ?? (await tokenDaEmpresa(oid));
  if (!token) { res.status(400).json({ error: "Cole o token do aplicativo privado do HubSpot para conectar." }); return; }
  const hs = clienteDoHubspot(token);
  let escopos: Awaited<ReturnType<typeof hs.conferir>>;
  try { escopos = await hs.conferir(); } catch (err) { erroDoHubspot(res, err); return; }
  const faltando = [
    !escopos.contatos && ESCOPO_DE.contacts, !escopos.negocios && ESCOPO_DE.deals,
    !escopos.empresas && ESCOPO_DE.companies, !escopos.donos && ESCOPO_DE.owners,
  ].filter(Boolean) as string[];
  if (!escopos.contatos && !escopos.negocios) {
    res.status(400).json({ error: `O token funciona, mas não lê contatos nem negócios. No aplicativo privado, marque os escopos ${ESCOPO_DE.contacts} e ${ESCOPO_DE.deals}.`, escopos, faltando });
    return;
  }
  // O token novo fica nas configurações da empresa, como o de Integrações. No
  // portal da plataforma, trocar uma chave pede a identidade confirmada.
  if (novo && novo !== (await tokenDaEmpresa(oid))) {
    if (isAdmin(req) && !req.visitandoPortal && !exigirElevacao(req, res)) return;
    await salvarToken(oid, novo);
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "HUBSPOT_CONECTADO", detalhes: `Token do HubSpot salvo pelo assistente de importação${faltando.length ? ` (sem os escopos: ${faltando.join(", ")})` : ""}.` });
  }
  const [contatos, negocios] = await Promise.all([
    escopos.contatos ? hs.total("contacts").catch(() => null) : Promise.resolve(null),
    escopos.negocios ? hs.total("deals").catch(() => null) : Promise.resolve(null),
  ]);
  res.json({ conectado: true, escopos, faltando, totais: { contatos, negocios } });
});

// ── HubSpot: o que tem lá (para o mapeamento) ───────────────────────────────
router.post("/migracao/hubspot/amostra", async (req, res): Promise<void> => {
  if (!(await exigeHubspot(req, res))) return;
  const tipo = tipoDoPedido(req.body?.tipo);
  if (!(await liberado(req, res, [tipo]))) return;
  const oid = ownerId(req);
  const token = await tokenDaEmpresa(oid);
  if (!token) { res.status(400).json({ error: "Conecte o HubSpot primeiro." }); return; }
  const hs = clienteDoHubspot(token);
  const objeto = tipo === "negocios" ? "deals" : "contacts";
  try {
    const [props, propsEmpresa, donosLista] = await Promise.all([
      hs.propriedades(objeto),
      hs.propriedades("companies").catch(() => []),
      hs.donos(),
    ]);
    const padrao = PROPRIEDADES_PADRAO[tipo];
    const porNome = new Map(props.map((p) => [p.name, p]));
    const campos: { chave: string; rotulo: string; de: "registro" | "empresa" | "contato" }[] = [];
    for (const n of padrao) { const p = porNome.get(n); if (p && !p.hidden) campos.push({ chave: n, rotulo: p.label || n, de: "registro" }); }
    for (const p of propriedadesExtras(props, padrao)) campos.push({ chave: p.name, rotulo: p.label || p.name, de: "registro" });
    const rotuloEmpresa = new Map(propsEmpresa.map((p) => [p.name, p.label]));
    for (const n of ["name", "industry", "city", "state", "phone", "domain"]) {
      campos.push({ chave: `@empresa.${n}`, rotulo: `${rotuloEmpresa.get(n) ?? n} (empresa associada)`, de: "empresa" });
    }
    for (const p of propriedadesExtras(propsEmpresa, PROPRIEDADES_DA_EMPRESA)) campos.push({ chave: `@empresa.${p.name}`, rotulo: `${p.label || p.name} (empresa associada)`, de: "empresa" });
    if (tipo === "negocios") {
      campos.push(
        { chave: "@contato.nome", rotulo: "Nome (contato associado)", de: "contato" },
        { chave: "@contato.email", rotulo: "E-mail (contato associado)", de: "contato" },
        { chave: "@contato.phone", rotulo: "Telefone (contato associado)", de: "contato" },
        { chave: "@contato.mobilephone", rotulo: "Celular (contato associado)", de: "contato" },
      );
    }
    // Três registros de verdade, com as associações e o proprietário resolvidos.
    const propsDoRegistro = [...new Set(campos.filter((c) => c.de === "registro").map((c) => c.chave).concat(tipo === "contatos" ? ["company"] : []))];
    const pagina = await hs.pagina(objeto, propsDoRegistro, null, tipo === "negocios" ? ["companies", "contacts"] : ["companies"], 3);
    const principal = (r: Registro, t: string) => { const l = r.associations?.[t]?.results ?? []; const p = l.find((a) => a.type && !/unlabeled/i.test(a.type)) ?? l[0]; return p ? String(p.id) : null; };
    const propsEmpresaAmostra = [...new Set(PROPRIEDADES_DA_EMPRESA.concat(campos.filter((c) => c.de === "empresa").map((c) => c.chave.slice(9))))];
    const [empresas, contatos] = await Promise.all([
      hs.lerVarios("companies", pagina.registros.map((r) => principal(r, "companies")).filter((x): x is string => !!x), propsEmpresaAmostra).catch(() => new Map<string, Record<string, unknown>>()),
      tipo === "negocios" ? hs.lerVarios("contacts", pagina.registros.map((r) => principal(r, "contacts")).filter((x): x is string => !!x), PROPRIEDADES_DO_CONTATO_ASSOCIADO).catch(() => new Map<string, Record<string, unknown>>()) : Promise.resolve(new Map<string, Record<string, unknown>>()),
    ]);
    const donos = new Map<string, DonoDoHubspot>((donosLista ?? []).map((d) => [d.id, d]));
    const identidade = Object.fromEntries(campos.map((c) => [c.chave, c.chave]));
    const linhas = pagina.registros.map((r) => {
      const e = principal(r, "companies"), c = principal(r, "contacts");
      const l = linhaDoHubspot(r, identidade, { empresa: e ? empresas.get(e) ?? null : null, contato: c ? (contatos.get(c) as Record<string, unknown> & { id?: string }) ?? null : null }, donos);
      return Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v ?? "").slice(0, 200)]));
    });
    let etapas: unknown[] = [];
    if (tipo === "negocios") {
      const colunas = (await ensureLists(oid)).map((l) => ({ id: l.id, title: l.title, isWon: l.isWon, isLost: l.isLost }));
      etapas = etapasDosPipelines(await hs.pipelines()).map((e) => ({
        ...e,
        sugestao: colunaSugerida(e.rotulo, e.tipo, colunas, ESTAGIO_TO_TITLE),
        parecida: colunaSugerida(e.rotulo, e.tipo, colunas, ESTAGIO_TO_TITLE, { soParecida: true }) !== null,
      }));
    }
    // A sugestão de cada campo: a padrão do HubSpot, e o CNPJ personalizado da empresa associada.
    const validos = new Set(camposDo(tipo, true).map((c) => c.chave));
    const para = (chave: string): string | null => {
      const s = SUGESTAO_HUBSPOT[tipo][chave];
      if (s && validos.has(s)) return s;
      if (tipo === "contatos" && /^@empresa\./.test(chave) && /cnpj/i.test(chave)) return "documento";
      return null;
    };
    res.json({
      tipo, linhas, etapas, donos: donosLista !== null,
      campos: campos.map((c) => ({ ...c, para: para(c.chave), exemplo: linhas.map((l) => l[c.chave]).find((v) => v) ?? "" })),
    });
  } catch (err) { erroDoHubspot(res, err); }
});

// ── Criar a importação ──────────────────────────────────────────────────────
const PROPRIEDADE = /^@?[a-z0-9_.]{1,100}$/i;

function lerMapaDoHubspot(v: unknown, tipo: TipoDeDado, gestao: boolean): Record<string, string> | string {
  if (!v || typeof v !== "object" || Array.isArray(v)) return `Escolha para onde vai cada campo dos ${tipo === "negocios" ? "negócios" : "contatos"}.`;
  const validos = new Set(camposDo(tipo, gestao).map((c) => c.chave));
  const saida: Record<string, string> = {};
  for (const [prop, campo] of Object.entries(v as Record<string, unknown>).slice(0, 200)) {
    if (typeof campo !== "string" || !campo) continue;
    if (!PROPRIEDADE.test(prop)) return `Propriedade inválida no mapeamento: ${prop.slice(0, 40)}.`;
    if (!validos.has(campo)) return `O campo "${campo.slice(0, 40)}" não existe no JOE (ou é só da gestão).`;
    saida[prop] = campo;
  }
  if (!Object.values(saida).some((c) => c === "empresa" || c === "nome" || c === "negocio" || c === "email")) {
    return `Ligue ao menos a empresa (ou o nome) dos ${tipo === "negocios" ? "negócios" : "contatos"}.`;
  }
  return saida;
}

type PedidoDeEtapa = { lista?: unknown; criar?: { titulo?: unknown; tipo?: unknown }; rotulo?: unknown };

/** As etapas → colunas, já resolvidas — criando as colunas que a gestão pediu. */
async function resolverEtapas(req: Request, oid: number, pedido: unknown, padraoPedido: unknown, gestao: boolean):
  Promise<{ etapas: Record<string, EtapaResolvida>; padrao: EtapaResolvida; criadas: string[] } | string> {
  const entradas = pedido && typeof pedido === "object" && !Array.isArray(pedido) ? Object.entries(pedido as Record<string, PedidoDeEtapa>).slice(0, 300) : [];
  let colunas = await ensureLists(oid);
  const criadas: string[] = [];
  const etapas: Record<string, EtapaResolvida> = {};
  const deTipo = (c: { isWon: boolean; isLost: boolean }): TipoDeEtapa => (c.isWon ? "ganho" : c.isLost ? "perdido" : "aberta");
  for (const [chaveBruta, e] of entradas) {
    const chave = chaveDaEtapa(chaveBruta);
    if (!chave || !e || typeof e !== "object") continue;
    const rotulo = celula(e.rotulo, 120) ?? undefined;
    let col = Number.isSafeInteger(Number(e.lista)) ? colunas.find((c) => c.id === Number(e.lista)) : undefined;
    if (!col && e.criar) {
      if (!gestao) return "Só a gestão cria colunas no Kanban. Escolha uma coluna que já existe para cada etapa.";
      const titulo = tituloDeColuna(e.criar.titulo ?? rotulo);
      const tipo: TipoDeEtapa = e.criar.tipo === "ganho" || e.criar.tipo === "perdido" ? e.criar.tipo : "aberta";
      col = colunas.find((c) => normalizarTexto(c.title) === normalizarTexto(titulo));
      if (!col) {
        const posicao = colunas.reduce((m, c) => Math.max(m, c.position), -1) + 1;
        const cor = tipo === "ganho" ? "#2fe08a" : tipo === "perdido" ? "#ff5470" : ["#00e5ff", "#a78bfa", "#22d3ee", "#fbbf24", "#38bdf8", "#f97316"][posicao % 6]!;
        const [nova] = await db.insert(boardListsTable).values({ ownerId: oid, title: titulo, color: cor, position: posicao, isWon: tipo === "ganho", isLost: tipo === "perdido" }).returning();
        colunas = [...colunas, nova!];
        criadas.push(titulo);
        col = nova!;
      }
    }
    if (!col) return `Escolha a coluna do Kanban para a etapa "${rotulo ?? chave}".`;
    etapas[chave] = { listId: col.id, tipo: deTipo(col), titulo: col.title, ...(rotulo ? { rotulo } : {}) };
  }
  const abertas = colunas.filter((c) => !c.isWon && !c.isLost);
  const padraoCol = (Number.isSafeInteger(Number(padraoPedido)) ? colunas.find((c) => c.id === Number(padraoPedido)) : undefined)
    ?? abertas.find((c) => normalizarTexto(c.title) === normalizarTexto(ESTAGIO_TO_TITLE.prospeccao)) ?? abertas[0] ?? colunas[0];
  if (!padraoCol) return "O Kanban desta empresa não tem nenhuma coluna.";
  if (criadas.length) {
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "LISTAS_CRIADAS", detalhes: `Colunas criadas pela migração: ${criadas.join(", ")}.` });
  }
  return { etapas, padrao: { listId: padraoCol.id, tipo: deTipo(padraoCol), titulo: padraoCol.title }, criadas };
}

router.post("/migracao", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const fonte = b.fonte === "hubspot" ? "hubspot" : "arquivo";
  const o = (b.opcoes && typeof b.opcoes === "object" ? b.opcoes : {}) as Record<string, unknown>;
  const oid = ownerId(req);
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  const gestao = a.tipo === "todos";

  let objetos: TipoDeDado[];
  if (fonte === "hubspot") {
    if (!(await exigeHubspot(req, res))) return;
    objetos = (Array.isArray(o.objetos) ? o.objetos : []).filter((x): x is TipoDeDado => x === "contatos" || x === "negocios");
    objetos = [...new Set(objetos)].sort() as TipoDeDado[];
    if (!objetos.length) { res.status(400).json({ error: "Escolha o que trazer do HubSpot: contatos, negócios ou os dois." }); return; }
  } else {
    objetos = [tipoDoPedido(b.tipo)];
  }
  if (!(await liberado(req, res, objetos))) return;

  const politica: Politica = POLITICAS.includes(o.politica as Politica) ? (o.politica as Politica) : "atualizar";
  const formatos: Record<string, "dmy" | "mdy"> = {};
  for (const [k, v] of Object.entries((o.formatos ?? {}) as Record<string, unknown>)) if ((k === "criado_em" || k === "fechamento") && (v === "dmy" || v === "mdy")) formatos[k] = v;

  // Fila curta por empresa: três importações abertas de cada vez.
  const [{ abertas }] = (await db.execute(sql`SELECT count(*)::int AS abertas FROM importacoes WHERE owner_id = ${oid} AND status IN ('recebendo', 'na_fila', 'processando')`)).rows as { abertas: number }[];
  if (Number(abertas) >= 3) { res.status(429).json({ error: "Já há três importações em andamento nesta empresa. Espere uma terminar (ou cancele) para começar outra." }); return; }

  const opcoes: Record<string, unknown> = { politica, formatos, sistema: fonte === "hubspot" || o.sistema === "hubspot" ? "hubspot" : "outro" };
  let mapa: Record<string, unknown> = {};
  let total = 0;
  if (fonte === "hubspot") {
    const m = (b.mapa ?? {}) as Record<string, unknown>;
    for (const t of objetos) {
      const lido = lerMapaDoHubspot(m[t], t, gestao);
      if (typeof lido === "string") { res.status(400).json({ error: lido }); return; }
      mapa[t] = lido;
    }
    opcoes.objetos = objetos;
    const token = await tokenDaEmpresa(oid);
    if (!token) { res.status(400).json({ error: "Conecte o HubSpot primeiro." }); return; }
    try {
      const hs = clienteDoHubspot(token);
      for (const t of objetos) total += Math.min(MAX_REGISTROS_HUBSPOT, await hs.total(t === "contatos" ? "contacts" : "deals"));
    } catch (err) { erroDoHubspot(res, err); return; }
  } else {
    total = Number(b.total);
    if (!Number.isSafeInteger(total) || total < 1) { res.status(400).json({ error: "O arquivo não tem nenhuma linha para importar." }); return; }
    if (total > MAX_LINHAS_ARQUIVO) { res.status(400).json({ error: `São ${total.toLocaleString("pt-BR")} linhas; o máximo por importação é ${MAX_LINHAS_ARQUIVO.toLocaleString("pt-BR")}. Divida o arquivo em partes.` }); return; }
    const m = (b.mapa ?? {}) as { colunas?: unknown; campos?: unknown };
    mapa = {
      colunas: Array.isArray(m.colunas) ? (m.colunas as unknown[]).slice(0, 300).map((x) => String(x ?? "").slice(0, 120)) : [],
      campos: Array.isArray(m.campos) ? (m.campos as unknown[]).slice(0, 300).map((x) => (typeof x === "string" ? x.slice(0, 40) : null)) : [],
    };
  }
  if (objetos.includes("negocios")) {
    const r = await resolverEtapas(req, oid, o.etapas, o.etapaPadrao, gestao);
    if (typeof r === "string") { res.status(400).json({ error: r }); return; }
    opcoes.etapasResolvidas = r.etapas;
    opcoes.etapaPadrao = r.padrao;
    opcoes.colunasCriadas = r.criadas;
  }

  const tipo = fonte === "hubspot" ? (objetos.length === 2 ? "tudo" : objetos[0]!) : objetos[0]!;
  const [job] = await db.insert(importacoesTable).values({
    ownerId: oid, criadoPor: req.user?.userId ?? null, criadoPorNome: req.user?.name ?? "Sistema",
    gestao, vendedorId: a.tipo === "meus" ? a.sellerId : null,
    tipo, fonte, arquivoNome: fonte === "arquivo" ? celula(b.arquivo_nome, 200) : null,
    status: fonte === "hubspot" ? "na_fila" : "recebendo",
    total, mapa, opcoes,
  }).returning();
  await db.insert(auditLogsTable).values({
    ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "MIGRACAO_INICIADA",
    detalhes: `Importação #${job!.id}: ${tipo === "tudo" ? "contatos e negócios" : tipo} ${fonte === "hubspot" ? "do HubSpot (API)" : `do arquivo ${job!.arquivoNome ?? ""}`.trim()}, ${total.toLocaleString("pt-BR")} registro(s), política "${politica}".`,
  });
  if (fonte === "hubspot") acordarFila();
  res.status(201).json({ importacao: resumo(job!) });
});

// ── O arquivo, em partes ────────────────────────────────────────────────────
router.post("/migracao/:id/linhas", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  if (j.status !== "recebendo") { res.status(409).json({ error: "Esta importação já começou: não recebe mais linhas." }); return; }
  const linhas = Array.isArray(req.body?.linhas) ? (req.body.linhas as unknown[]) : [];
  if (!linhas.length) { res.status(400).json({ error: "Nenhuma linha." }); return; }
  if (linhas.length > LINHAS_POR_ENVIO) { res.status(400).json({ error: `Mande no máximo ${LINHAS_POR_ENVIO} linhas por vez.` }); return; }
  if (j.recebidas + linhas.length > Math.min(j.total, MAX_LINHAS_ARQUIVO)) { res.status(400).json({ error: "Chegaram mais linhas do que o arquivo tinha." }); return; }
  const validos = new Set(camposDo(j.tipo === "negocios" ? "negocios" : "contatos", j.gestao).map((c) => c.chave));
  const limpas = linhas.map((l, i) => {
    const o = (l && typeof l === "object" && !Array.isArray(l) ? l : {}) as Record<string, unknown>;
    const n = Number(o.linha);
    const dados: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(o)) {
      if (!validos.has(k) || v === null || v === undefined || v === "") continue;
      dados[k] = typeof v === "number" && Number.isFinite(v) ? v : String(v).slice(0, 2000);
    }
    return { n: Number.isSafeInteger(n) && n > 0 ? n : j.recebidas + i + 2, dados };
  });
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO importacao_linhas (importacao_id, n, dados)
      SELECT ${j.id}, (x->>'n')::int, x->'dados' FROM jsonb_array_elements(${JSON.stringify(limpas)}::jsonb) AS x`);
    await tx.update(importacoesTable).set({ recebidas: sql`${importacoesTable.recebidas} + ${limpas.length}` }).where(eq(importacoesTable.id, j.id));
  });
  res.json({ recebidas: j.recebidas + limpas.length });
});

router.post("/migracao/:id/iniciar", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  if (j.status !== "recebendo") { res.status(409).json({ error: "Esta importação já está na fila." }); return; }
  if (j.recebidas < 1) { res.status(400).json({ error: "Nenhuma linha chegou: envie o arquivo de novo." }); return; }
  const [f] = await db.update(importacoesTable).set({ status: "na_fila", total: j.recebidas })
    .where(and(eq(importacoesTable.id, j.id), eq(importacoesTable.status, "recebendo"))).returning();
  acordarFila();
  res.json({ importacao: resumo(f ?? j) });
});

// ── Acompanhar ──────────────────────────────────────────────────────────────
router.get("/migracao", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const a = alcance(req);
  if (a.tipo === "nada") { res.json({ importacoes: [] }); return; }
  const meu = a.tipo !== "todos" || req.query.pendentes === "1";
  const conds = [eq(importacoesTable.ownerId, oid)];
  if (meu) conds.push(eq(importacoesTable.criadoPor, req.user?.userId ?? -1));
  if (req.query.pendentes === "1") {
    conds.push(sql`(${importacoesTable.status} IN ('recebendo', 'na_fila', 'processando')
      OR (${importacoesTable.avisado} = false AND ${importacoesTable.createdAt} > now() - interval '7 days'))`);
  }
  const lista = await db.select().from(importacoesTable).where(and(...conds)).orderBy(desc(importacoesTable.id)).limit(15);
  res.json({ importacoes: lista.map((j) => resumo(j)) });
});

router.get("/migracao/:id", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  res.json({ importacao: resumo(j, FINAIS.includes(j.status) || req.query.detalhes === "1") });
});

router.post("/migracao/:id/visto", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  await db.update(importacoesTable).set({ avisado: true }).where(eq(importacoesTable.id, j.id));
  res.json({ ok: true });
});

router.post("/migracao/:id/cancelar", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  if (j.status === "recebendo" || j.status === "na_fila") {
    // Ainda não começou: cancela na hora.
    const r = await db.update(importacoesTable).set({ status: "cancelada", concluidaEm: new Date(), avisado: true })
      .where(and(eq(importacoesTable.id, j.id), inArray(importacoesTable.status, ["recebendo", "na_fila"]))).returning({ id: importacoesTable.id });
    if (r.length) {
      await db.execute(sql`DELETE FROM importacao_linhas WHERE importacao_id = ${j.id}`);
      res.json({ importacao: resumo({ ...j, status: "cancelada" }) });
      return;
    }
  }
  if (!ATIVAS.includes(j.status) && j.status !== "processando") { res.status(409).json({ error: "Esta importação já terminou." }); return; }
  await db.update(importacoesTable).set({ cancelar: true }).where(eq(importacoesTable.id, j.id));
  res.json({ importacao: resumo(j), aviso: "Cancelando: o lote em andamento termina e o resto não entra. O que já entrou fica." });
});

router.post("/migracao/:id/retomar", async (req, res): Promise<void> => {
  const j = await daEmpresa(req, res);
  if (!j) return;
  if (j.status !== "falhou") { res.status(409).json({ error: "Só uma importação que falhou pode ser retomada." }); return; }
  const [f] = await db.update(importacoesTable).set({ status: "na_fila", erro: null, avisado: false })
    .where(and(eq(importacoesTable.id, j.id), eq(importacoesTable.status, "falhou"))).returning();
  acordarFila();
  res.json({ importacao: resumo(f ?? j) });
});

export default router;
