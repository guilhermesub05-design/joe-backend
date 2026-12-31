// ─────────────────────────────────────────────────────────────────────────────
// O Command Center do Master Admin — as quatro abas de governança
//
//   Infraestrutura & Saúde   GET  /admin/infra
//   Empresas & Receita       GET  /admin/carteira
//                            POST /admin/empresas/:id/personificar | deslogar | plano | apagar
//                            GET  /admin/empresas/:id/apagar  (a prévia)
//   Ajustes & Chaves         GET  /admin/segredos · POST /admin/segredos/:chave/revelar
//                            PUT  /admin/segredos/:chave · PUT /admin/email-plataforma
//                            GET/PUT /admin/pausas(/:chave) · GET/PUT /admin/ajustes
//   Auditoria                GET  /admin/auditoria (com cursor, para o "ao vivo")
//
//   A reautenticação         GET/POST/DELETE /admin/identidade
//   Para todo mundo logado   GET  /pausas (o que está pausado e que abas somem)
//
// Toda rota /admin/* começa por exigePlataforma (só o Master Admin, no portal
// dele). As sensíveis exigem a identidade confirmada há menos de 5 minutos
// (lib/elevacao.ts) e deixam a sua linha na auditoria da plataforma. As regras
// (cores, cotas, métricas, gravidade) moram em command-center-regras.ts.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { and, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import {
  db, companiesTable, usersTable, sessionsTable, settingsTable, assinaturasTable, cobrancaEventosTable, auditLogsTable,
} from "@workspace/db";
import { exigePlataforma, ownerId, getPlatformOwnerId, esquecerVinculo } from "../lib/tenant";
import {
  CHAVES_DE_PAUSA, CHAVES_GUARDADAS, GRAVIDADES, MODULOS_PAUSAVEIS, PROVEDORES_DE_IA, VARIAVEIS_DO_SERVIDOR,
  confirmacaoDoNome, cotaDigitada, ehChaveDePausa, ehChaveGuardada, ehProvedorDeIa, gravidadeDoEvento, metricasDeReceita,
  limparErro, padroesDaGravidade, valorDeChave, servicosDaTela, resumoDosServicos, numeroDoAlerta, numeroFormatado, emailDoAlerta,
  type Gravidade, type NomeDaChave,
} from "../lib/command-center-regras";
import { AJUSTE_DO_ALERTA, configDoAlerta, enviarAlertaDeTeste } from "../lib/alerta";
import { remetenteVistoDaqui } from "../lib/remetente-visto";
import { lerDadosLegais, validarDadosLegais, dadosParaOPublico } from "../lib/documentos-legais";
import { formatarCnpj } from "../lib/provisionamento-regras";
import { confirmarIdentidade, encerrarElevacao, exigirElevacao, restanteDaSessao } from "../lib/elevacao";
import { auditarPlataforma } from "../lib/auditoria-plataforma";
import { pausasAtivas, pausar, retomar, pausasParaTela } from "../lib/pausas";
import { gravarAjuste, lerAjuste, ajustesComPrefixo, apagarAjuste } from "../lib/ajustes-plataforma";
import { retratoDaIa, cotasDeIa, PREFIXO_COTA, registrarChavesDaPlataforma } from "../lib/consumo-ia";
import { margensDoMes, tabelaDeCustos, gravarTabelaDeCustos, pacoteEmConversas } from "../lib/ia-custo";
import { retratoDosServicos, type Servico } from "../lib/batimentos";
import { retratoDaMaquina, retratoDoBanco } from "../lib/maquina";
import { previaDoApagar, apagarEmpresa, temAssinaturaViva } from "../lib/apagar-empresa";
import { NO_AR_DESDE, erros500NasUltimas24h, versaoDoServidor } from "../lib/saude";
import { situacaoDasEmpresas, NOME_PLANO, PLANOS, type Plano } from "../lib/plano";
import { BASE_DO_ENTERPRISE, ESCOLHAS, escolhaDaEmpresa, gravarEscolha, nomeDaEscolha } from "../lib/enterprise-regras";
import { configureGeminiKeys, temChaveGemini, hasGeminiFallback, cotaPrincipalGeminiEsgotadaHoje } from "../lib/gemini";
import { esquecerChaveDoDono } from "../lib/ia-assinatura";
import { isEmailConfigured } from "../lib/email";
import { contaDaPlataforma, enviarPelaPlataforma } from "../lib/email-plataforma";
import { asaasConfigurado, ambienteAsaas } from "../lib/asaas";
import { mensalEquivalente } from "../lib/cobranca-regras";
import { configGoogle } from "../lib/loja-google";
import { configApple } from "../lib/loja-apple";
import { taxaSobre } from "../lib/loja-regras";
import { retratoDoWhatsapp } from "../lib/whatsapp";
import { processosParaATela, souDono } from "../lib/processos";
import { velocidadesParaATela } from "../lib/velocidade";
import { retratoNoBanco } from "../lib/whatsapp-ponte";
import { dominioPublico } from "../lib/ambiente-regras";
import { lerLimites, lerRecursosSobMedida, temSobMedida, LIMITES_CHAVES, NOME_DO_LIMITE } from "../lib/provisionamento-regras";
import { cotasEfetivasPorPlano, matrizDePlanos, RECURSOS } from "../lib/plano";

const router: IRouter = Router();

const idValido = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const quem = (req: Request): string => req.user?.name ?? "Master Admin";

/** Empresas com um Master Admin dentro: a casa da plataforma (podem ser duas: a conta de fábrica e a Matriz). */
async function empresasDaPlataforma(req: Request): Promise<number[]> {
  const ids = new Set<number>([ownerId(req)]);
  const p = await getPlatformOwnerId();
  if (p) ids.add(p);
  const admins = await db.selectDistinct({ c: usersTable.companyId }).from(usersTable).where(eq(usersTable.role, "admin"));
  for (const a of admins) if (a.c) ids.add(a.c);
  return [...ids];
}

// ═════════════════════════════════════════════════════════════════════════════
// A REAUTENTICAÇÃO
// ═════════════════════════════════════════════════════════════════════════════
router.get("/admin/identidade", (req, res): void => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const restante = restanteDaSessao(req);
  res.json({ elevado: restante > 0, restante_ms: restante, ate: restante > 0 ? req.user?.elevadoAte?.toISOString() ?? null : null });
});

router.post("/admin/identidade", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const r = await confirmarIdentidade(req, req.body?.senha, req.body?.codigo);
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  res.json({ elevado: true, ate: r.ate.toISOString(), restante_ms: r.ate.getTime() - Date.now() });
});

router.delete("/admin/identidade", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  await encerrarElevacao(req);
  res.json({ elevado: false });
});

// ═════════════════════════════════════════════════════════════════════════════
// INFRAESTRUTURA & SAÚDE
// ═════════════════════════════════════════════════════════════════════════════
export const LIMITE_BANCO_PADRAO_MB = 500; // o plano gratuito do Supabase

// ── Issue #7: o custo da IA inclusa por empresa e a margem do mês ──────────────────
router.get("/admin/ia/custos", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const q = String(req.query.mes ?? "");
  const mes = /^\d{4}-\d{2}$/.test(q) ? q : new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 7);
  const [linhas, tabela] = await Promise.all([margensDoMes(mes), tabelaDeCustos()]);
  const soma = (k: "custo" | "mensalidade" | "receitaPacotes" | "margem") => Math.round(linhas.reduce((s, l) => s + l[k], 0) * 100) / 100;
  res.json({ mes, linhas, tabela, pacote: pacoteEmConversas(),
    total: { custo: soma("custo"), mensalidade: soma("mensalidade"), pacotes: soma("receitaPacotes"), margem: soma("margem"), no_prejuizo: linhas.filter((l) => l.noPrejuizo).length } });
});

router.put("/admin/ia/precos", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const r = await gravarTabelaDeCustos(req.body, req.user?.name ?? "Master Admin");
  if (r.erros.length) { res.status(400).json({ error: r.erros.join(" ") }); return; }
  await auditarPlataforma({ evento: "IA_PRECOS", operador: req.user?.name ?? "Master Admin", detalhes: `Preços da IA atualizados: dólar R$ ${r.tabela.dolar}; ${Object.keys(r.tabela.modelos).length} modelos.` }).catch(() => undefined);
  res.json({ tabela: r.tabela });
});

router.get("/admin/infra", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const limiteBancoMb = Number(await lerAjuste("limite_banco_mb")) || LIMITE_BANCO_PADRAO_MB;
  const [banco, ia, pausas, contaDeEmail, alerta, remetenteDoAviso, processos] = await Promise.all([
    retratoDoBanco(limiteBancoMb),
    retratoDaIa().catch(() => null),
    pausasAtivas().catch(() => new Map()),
    contaDaPlataforma().catch(() => null),
    configDoAlerta().catch(() => ({ numero: null, email: null, numeroDoServidor: false })),
    // Visto de qualquer processo (o dono olha a conexão; os outros, o espelho no banco).
    remetenteVistoDaqui().catch(() => null),
    // Os processos do JOE e o dono do WhatsApp (lib/processos.ts).
    processosParaATela().catch(() => null),
  ]);
  const desligados = new Set<Servico>();
  if (pausas.has("whatsapp_envio")) desligados.add("whatsapp_envio");
  if (pausas.has("email_envio")) desligados.add("email");
  if (pausas.has("copilot")) desligados.add("copilot");

  // Só quem pareou o WhatsApp conta (retratoDoWhatsapp). Quem caiu vai com o
  // nome: é para quem o Master Admin liga.
  // As sessões estão no processo dono; um processo que não é o dono lê o que
  // o dono publicou no banco (lib/whatsapp-ponte.ts).
  const wpp = souDono() ? retratoDoWhatsapp() : await retratoNoBanco().catch(() => retratoDoWhatsapp());
  let nomesQueCairam: string[] = [];
  if (wpp.caidas.length) {
    try {
      const linhas = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(inArray(companiesTable.id, wpp.caidas));
      const porId = new Map(linhas.map((l) => [l.id, l.nome]));
      nomesQueCairam = wpp.caidas.map((id) => porId.get(id) ?? `empresa ${id}`);
    } catch { /* segue sem os nomes */ }
  }
  const asaas = asaasConfigurado();
  let cobranca: { configurada: boolean; ambiente: string | null; ultimoAviso: string | null; avisosComErro: number } = { configurada: asaas, ambiente: asaas ? ambienteAsaas() : null, ultimoAviso: null, avisosComErro: 0 };
  if (cobranca.configurada) {
    try {
      const [ultimo] = await db.select({ em: cobrancaEventosTable.recebidoEm }).from(cobrancaEventosTable).orderBy(desc(cobrancaEventosTable.recebidoEm)).limit(1);
      const [erro] = await db.select({ n: sql<number>`count(*)::int` }).from(cobrancaEventosTable)
        .where(and(eq(cobrancaEventosTable.processado, false), sql`${cobrancaEventosTable.erro} is not null`, gt(cobrancaEventosTable.recebidoEm, sql`now() - interval '7 days'`)));
      cobranca = { configurada: true, ambiente: ambienteAsaas(), ultimoAviso: ultimo?.em?.toISOString() ?? null, avisosComErro: Number(erro?.n ?? 0) };
    } catch { /* segue sem o detalhe */ }
  }
  const host = req.get("host") ?? "";
  const publico = dominioPublico(host);
  const gemini = { configurada: temChaveGemini(), reserva: hasGeminiFallback(), principalEsgotadaHoje: cotaPrincipalGeminiEsgotadaHoje() };
  const erros500 = erros500NasUltimas24h();
  const agora = Date.now();
  // A lista do painel "Status dos serviços": o batimento de cada serviço com o
  // que a configuração diz por cima (command-center-regras.ts, servicosDaTela).
  const servicos = servicosDaTela(retratoDosServicos(desligados, agora), {
    banco: { ok: banco.ok, ms: banco.ms, codigo: banco.codigo, dica: banco.dica, pct: banco.pct },
    whatsapp: { sessoes: wpp.pareadas.length, conectadas: wpp.conectadas.length, caidas: nomesQueCairam },
    email: contaDeEmail?.origem ?? null,
    cobranca: {
      configurada: cobranca.configurada, producao: cobranca.ambiente === "producao", semToken: !process.env.ASAAS_WEBHOOK_TOKEN?.trim(),
      ultimoAviso: cobranca.ultimoAviso ? Date.parse(cobranca.ultimoAviso) : null, avisosComErro: cobranca.avisosComErro,
    },
    gemini,
    alerta: { numero: alerta.numero, email: alerta.email, whatsappPronto: remetenteDoAviso !== null, emailPronto: !!contaDeEmail },
    erros500,
    processos: processos ? {
      modo: processos.modo, vivos: processos.vivos?.length ?? 1,
      donoPid: processos.dono?.pid ?? (processos.modo === "ligada" ? null : processos.este.pid),
      sairam24h: processos.sairam24h?.length ?? 0,
    } : undefined,
  }, agora);
  res.json({
    agora: new Date(agora).toISOString(),
    servidor: { versao: versaoDoServidor(), no_ar_desde: NO_AR_DESDE.toISOString(), erros500_24h: erros500 },
    maquina: retratoDaMaquina(),
    banco: { ...banco, limiteMb: limiteBancoMb },
    ia,
    gemini,
    servicos,
    servicos_resumo: resumoDosServicos(servicos),
    whatsapp: { sessoes: wpp.pareadas.length, conectadas: wpp.conectadas.length, caidas: nomesQueCairam },
    email: { servidor: isEmailConfigured(), origem: contaDeEmail?.origem ?? null },
    cobranca,
    pausas: [...pausas.keys()],
    monitor: { url: publico ? `https://${publico}/api/health/db` : `${req.protocol}://${host}/api/health/db` },
    processos,
    // As rotas mais lentas da última hora neste processo (lib/velocidade.ts).
    velocidade: velocidadesParaATela(),
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// EMPRESAS & RECEITA
// ═════════════════════════════════════════════════════════════════════════════
router.get("/admin/carteira", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const agora = new Date();
  const casa = await empresasDaPlataforma(req);
  const [situacoes, empresas, pessoas, sessoes, assinaturas, pagamentos, loja, apple] = await Promise.all([
    situacaoDasEmpresas(agora),
    db.select({
      id: companiesTable.id, obs: companiesTable.obs, criadaEm: companiesTable.createdAt,
      cnpj: companiesTable.cnpj, subdominio: companiesTable.subdominio, razaoSocial: companiesTable.razaoSocial,
      limites: companiesTable.limites, recursos: companiesTable.recursos, enterprise: companiesTable.enterprise,
      temDemo: sql<boolean>`("companies"."demo" is not null)`,
      fundador: sql<string | null>`(select u."name" from "users" u where u."id" = "companies"."fundador_id")`,
      email: sql<string | null>`(select u."email" from "users" u where u."id" = "companies"."fundador_id")`,
    }).from(companiesTable),
    db.select({ empresa: usersTable.companyId, n: sql<number>`count(*)::int` }).from(usersTable).groupBy(usersTable.companyId),
    db.select({
      empresa: usersTable.companyId,
      ultimo: sql<Date | null>`max(${sessionsTable.createdAt})`,
      ativas: sql<number>`count(*) filter (where ${sessionsTable.expiresAt} > now())::int`,
    }).from(sessionsTable).innerJoin(usersTable, eq(usersTable.id, sessionsTable.userId)).groupBy(usersTable.companyId),
    db.select().from(assinaturasTable),
    // O 1º pagamento de cada empresa (os avisos do Asaas que pagaram).
    db.select({ empresa: cobrancaEventosTable.empresaId, primeiro: sql<Date | null>`min(${cobrancaEventosTable.recebidoEm})` })
      .from(cobrancaEventosTable).where(sql`${cobrancaEventosTable.efeito} like 'pago%'`).groupBy(cobrancaEventosTable.empresaId),
    configGoogle(),
    configApple(),
  ]);
  // A taxa da loja (Google Play) por mês: custo, que sai do MRR líquido.
  const taxaDaLoja = (a: (typeof assinaturas)[number]) => a.gateway === "google_play" ? taxaSobre(mensalEquivalente(Number(a.valor), a.ciclo), loja.taxa)
    : a.gateway === "app_store" ? taxaSobre(mensalEquivalente(Number(a.valor), a.ciclo), apple.taxa) : 0;
  const extra = new Map(empresas.map((e) => [e.id, e]));
  const nPessoas = new Map(pessoas.map((p) => [p.empresa, Number(p.n)]));
  const nSessoes = new Map(sessoes.map((s) => [s.empresa, s]));
  const assinaturaDe = new Map(assinaturas.map((a) => [a.empresaId, a]));
  const primeiroPagamento = new Map(pagamentos.map((p) => [p.empresa, p.primeiro ? new Date(p.primeiro) : null]));

  const lista = situacoes.filter((s) => !casa.includes(s.id)).map((s) => {
    const e = extra.get(s.id);
    const a = assinaturaDe.get(s.id);
    const ses = nSessoes.get(s.id);
    return {
      id: s.id, nome: s.nome, status: s.status, obs: e?.obs ?? null, criada_em: e?.criadaEm ?? null,
      fundador: e?.fundador ?? null, email: e?.email ?? null, pessoas: nPessoas.get(s.id) ?? 0,
      // O Enterprise é o Ultra com a marca (melhorias-69).
      plano_contratado: escolhaDaEmpresa(s.contratado as Plano, e?.enterprise), plano: s.plano,
      plano_nome: nomeDaEscolha(escolhaDaEmpresa(s.plano as Plano, e?.enterprise)), em_teste: s.emTeste, dias_restantes: s.diasRestantes,
      assinatura: a ? {
        // asaas (o site), google_play ou app_store (o app da loja), com a taxa da loja por mês; a compra de teste da loja fica fora do MRR.
        origem: a.gateway, taxa_loja_mensal: taxaDaLoja(a), teste: a.teste,
        status: a.status, plano: a.plano, valor: Number(a.valor), proximo_vencimento: a.proximoVencimento,
        // O anual cobra o ano (valor); o MRR usa o equivalente por mês.
        ciclo: a.ciclo, valor_mensal: mensalEquivalente(Number(a.valor), a.ciclo), vendedores_avulsos: a.vendedoresExtras,
        vencida_desde: a.vencidaDesde?.toISOString() ?? null, suspendeu_empresa: a.suspendeuEmpresa,
        ultimo_pagamento_em: a.ultimoPagamentoEm?.toISOString() ?? null,
        // Cancelada: o plano pago vale até aqui; depois a empresa volta ao Gratuito.
        plano_ate: a.planoAte?.toISOString() ?? null,
      } : null,
      inadimplente: a?.status === "atrasada",
      assinatura_viva: !!a && ["pendente", "ativa", "atrasada"].includes(a.status),
      ultimo_login: ses?.ultimo ? new Date(ses.ultimo).toISOString() : null,
      sessoes_ativas: Number(ses?.ativas ?? 0),
      demo: /\(DEMO\)\s*$/.test(s.nome),
      // O cadastro do provisionamento e a licença sob medida (a chave ausente segue o plano).
      cnpj: e?.cnpj ?? null, subdominio: e?.subdominio ?? null, razao_social: e?.razaoSocial ?? null,
      limites: lerLimites(e?.limites), recursos: lerRecursosSobMedida(e?.recursos),
      sob_medida: temSobMedida(lerLimites(e?.limites), lerRecursosSobMedida(e?.recursos)),
      dados_demo: e?.temDemo === true,
    };
  });

  // Issue #11 (B9): as empresas (DEMO) não são clientes — ficam fora dos totais e da receita (a lista as mostra marcadas).
  const demos = new Set(lista.filter((e) => e.demo).map((e) => e.id));
  const reais = lista.filter((e) => !e.demo);
  const receita = metricasDeReceita(
    assinaturas.filter((a) => !casa.includes(a.empresaId) && !a.teste && !demos.has(a.empresaId)).map((a) => ({
      empresaId: a.empresaId, status: a.status, valor: mensalEquivalente(Number(a.valor), a.ciclo), criadoEm: a.criadoEm, atualizadoEm: a.atualizadoEm,
      ultimoPagamentoEm: a.ultimoPagamentoEm, primeiroPagamentoEm: primeiroPagamento.get(a.empresaId) ?? null, taxa: taxaDaLoja(a),
    })),
    agora,
  );
  res.json({
    empresas: lista,
    receita: {
      ...receita,
      empresas: reais.length, ativas: reais.filter((e) => e.status === "ativa").length,
      suspensas: reais.filter((e) => e.status !== "ativa").length, em_teste: reais.filter((e) => e.em_teste).length,
      por_plano: Object.fromEntries(PLANOS.map((p) => [p, reais.filter((e) => e.plano === p).length])),
      demonstracoes: demos.size,
    },
    // Os planos e o Enterprise (o Ultra com a licença sob medida), para Mudar plano à mão e a Nova empresa.
    planos: ESCOLHAS.map((p) => ({ chave: p, nome: nomeDaEscolha(p) })),
    // O que o formulário de provisionar (e o de licença sob medida) precisa para
    // mostrar o padrão de cada plano antes de alguém mexer: as cotas, o plano
    // mínimo de cada funcionalidade e os nomes.
    licenca: await (async () => {
      const matriz = await matrizDePlanos();
      const cotas = cotasEfetivasPorPlano(matriz);
      return {
        cotas_por_plano: { ...cotas, enterprise: cotas[BASE_DO_ENTERPRISE] },
        matriz: Object.fromEntries(Object.keys(RECURSOS).map((r) => [r, matriz[r] ?? RECURSOS[r as keyof typeof RECURSOS].minimo])),
        recursos: Object.entries(RECURSOS).map(([chave, d]) => ({ chave, nome: d.nome })),
        limites: LIMITES_CHAVES.map((chave) => ({ chave, nome: NOME_DO_LIMITE[chave] })),
      };
    })(),
  });
});

/** A empresa-alvo de uma ação: existe e não é a casa da plataforma. */
async function alvo(req: Request, res: import("express").Response): Promise<{ id: number; nome: string; status: string } | null> {
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return null; }
  const [e] = await db.select({ id: companiesTable.id, nome: companiesTable.nome, status: companiesTable.status }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return null; }
  if ((await empresasDaPlataforma(req)).includes(id)) { res.status(400).json({ error: "Esta é a empresa da plataforma, não a de um cliente." }); return null; }
  return e;
}

// Entrar como suporte: o portal da empresa se abre pelo seletor (o mesmo de
// sempre, com cada visita registrada para o diretor dela). Aqui só fica a
// linha na auditoria da plataforma — quem entrou, onde e quando.
router.post("/admin/empresas/:id/personificar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const e = await alvo(req, res);
  if (!e) return;
  await auditarPlataforma({ evento: "PERSONIFICACAO", operador: quem(req), empresaId: e.id, detalhes: `Entrou no portal de ${e.nome} como suporte. A visita fica registrada para o diretor da empresa.` });
  res.json({ ok: true });
});

router.post("/admin/empresas/:id/deslogar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const e = await alvo(req, res);
  if (!e) return;
  const motivo = texto(req.body?.motivo, 300);
  const usuarios = (await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.companyId, e.id))).map((u) => u.id);
  const caiu = usuarios.length
    ? await db.delete(sessionsTable).where(inArray(sessionsTable.userId, usuarios)).returning({ u: sessionsTable.userId })
    : [];
  for (const u of usuarios) esquecerVinculo(u);
  const pessoas = new Set(caiu.map((c) => c.u)).size;
  await auditarPlataforma({
    evento: "FORCE_LOGOUT", operador: quem(req), empresaId: e.id,
    detalhes: `Logout forçado em ${e.nome}: ${caiu.length} ${caiu.length === 1 ? "sessão encerrada" : "sessões encerradas"} de ${pessoas} ${pessoas === 1 ? "pessoa" : "pessoas"}.${motivo ? ` Motivo: ${motivo}` : ""}`,
  });
  res.json({ ok: true, sessoes: caiu.length, pessoas });
});

router.post("/admin/empresas/:id/plano", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const e = await alvo(req, res);
  if (!e) return;
  // Os planos e o Enterprise (o Ultra com a licença sob medida — melhorias-69).
  const g = gravarEscolha(req.body?.plano);
  if (!g) { res.status(400).json({ error: "Plano inválido." }); return; }
  const plano = g.plano;
  const motivo = texto(req.body?.motivo, 300);
  if (motivo.length < 3) { res.status(400).json({ error: "Escreva o motivo da mudança (fica na auditoria)." }); return; }
  if (await temAssinaturaViva(e.id)) {
    res.status(409).json({ error: "Esta empresa paga pelo Asaas: o plano dela segue a assinatura. Mude pela assinatura (ou cancele) antes de mexer à mão — senão a próxima cobrança desfaz a mudança." });
    return;
  }
  const [antes] = await db.select({ plan: settingsTable.plan }).from(settingsTable).where(eq(settingsTable.ownerId, e.id)).orderBy(desc(settingsTable.id)).limit(1);
  const [marca] = await db.select({ enterprise: companiesTable.enterprise }).from(companiesTable).where(eq(companiesTable.id, e.id)).limit(1);
  const de = escolhaDaEmpresa((antes?.plan ?? "free") as Plano, marca?.enterprise);
  if (de === g.escolha) { res.status(409).json({ error: `${e.nome} já está no ${nomeDaEscolha(g.escolha)}.` }); return; }
  const r = await db.update(settingsTable).set({ plan: plano }).where(eq(settingsTable.ownerId, e.id)).returning({ id: settingsTable.id });
  if (!r.length) await db.insert(settingsTable).values({ ownerId: e.id, plan: plano });
  await db.update(companiesTable).set({ enterprise: g.enterprise }).where(eq(companiesTable.id, e.id));
  await auditarPlataforma({
    evento: "PLANO_MANUAL", operador: quem(req), empresaId: e.id,
    detalhes: `Plano de ${e.nome} mudado à mão: ${nomeDaEscolha(de) ?? de} → ${nomeDaEscolha(g.escolha)}. Motivo: ${motivo}`,
  });
  res.json({ ok: true, de, para: g.escolha });
});

router.get("/admin/empresas/:id/apagar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const p = await previaDoApagar(id, ownerId(req));
  if (p.bloqueio?.status === 404) { res.status(404).json({ error: p.bloqueio.erro }); return; }
  res.json({ bloqueio: p.bloqueio?.erro ?? null, contagens: p.contagens, total: p.total, anexos: p.anexos });
});

router.post("/admin/empresas/:id/apagar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const [e] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  if (!confirmacaoDoNome(req.body?.confirmacao, e.nome)) {
    res.status(400).json({ error: `Para confirmar, digite o nome da empresa exatamente como aparece: ${e.nome}` });
    return;
  }
  const motivo = texto(req.body?.motivo, 500);
  if (motivo.length < 5) { res.status(400).json({ error: "Escreva o motivo (por exemplo, o pedido do titular e a data): ele fica na lápide e na auditoria." }); return; }
  const r = await apagarEmpresa({ empresaId: id, matrizDoPedido: ownerId(req), motivo, porQuem: quem(req) });
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  req.log?.warn?.({ admin: req.user!.userId, empresa: id, total: r.total }, "[command center] empresa apagada a pedido");
  res.json(r);
});

// ═════════════════════════════════════════════════════════════════════════════
// AJUSTES GLOBAIS & CHAVES DE API
// ═════════════════════════════════════════════════════════════════════════════
type ColunaDaChave = "geminiKey" | "geminiFallbackKey" | "openaiKey" | "anthropicKey" | "emailPass" | "wppToken" | "hubspotToken";
const COLUNA: Record<NomeDaChave, ColunaDaChave> = {
  gemini_key: "geminiKey", gemini_fallback_key: "geminiFallbackKey", openai_key: "openaiKey", anthropic_key: "anthropicKey",
  email_pass: "emailPass", wpp_token: "wppToken", hubspot_token: "hubspotToken",
};

async function linhaDaMatriz(req: Request) {
  const [l] = await db.select().from(settingsTable).where(eq(settingsTable.ownerId, ownerId(req))).orderBy(desc(settingsTable.id)).limit(1);
  return l ?? null;
}

router.get("/admin/segredos", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const [l, marcas, emUso] = await Promise.all([
    linhaDaMatriz(req), ajustesComPrefixo("segredo:"), contaDaPlataforma().catch(() => null),
  ]);
  res.json({
    // Nenhum valor sai daqui — nem mascarado. Só se existe, e quando mudou.
    chaves: (Object.keys(CHAVES_GUARDADAS) as NomeDaChave[]).map((k) => {
      const m = marcas.get(`segredo:${k}`);
      const v = (m?.valor ?? {}) as { em?: string };
      return {
        chave: k, ...CHAVES_GUARDADAS[k], configurada: !!(l && l[COLUNA[k]]),
        alterada_em: v.em ?? null, alterada_por: m?.alteradoPor ?? null,
      };
    }),
    variaveis: VARIAVEIS_DO_SERVIDOR.map((v) => ({ ...v, definida: !!process.env[v.nome]?.trim() })),
    email: {
      provedor: l?.emailProvider ?? null, host: l?.emailHost ?? null, porta: l?.emailPort ?? null,
      usuario: l?.emailUser ?? null, remetente: l?.emailFrom ?? null, senha: !!l?.emailPass,
      servidor_tem_smtp: isEmailConfigured(),
      // Por onde os e-mails da plataforma saem AGORA (a mesma regra de quem manda):
      // o SMTP do servidor, esta conta, a conta de outra empresa de admin, ou nada.
      em_uso: emUso?.origem ?? null,
      esta_conta_em_uso: emUso?.origem === "matriz" && emUso.empresa === ownerId(req),
    },
    elevado_ms: restanteDaSessao(req),
  });
});

router.post("/admin/segredos/:chave/revelar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const chave = req.params.chave;
  if (!ehChaveGuardada(chave)) { res.status(404).json({ error: "Chave desconhecida." }); return; }
  const l = await linhaDaMatriz(req);
  const valor = l ? (l[COLUNA[chave]] as string | null) : null;
  if (!valor) { res.status(404).json({ error: "Esta chave não está configurada." }); return; }
  await auditarPlataforma({ evento: "CHAVE_REVELADA", operador: quem(req), detalhes: `${CHAVES_GUARDADAS[chave].nome}: valor revelado na tela (some sozinho em 30 s).` });
  res.setHeader("Cache-Control", "no-store");
  res.json({ chave, valor });
});

router.put("/admin/segredos/:chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const chave = req.params.chave;
  if (!ehChaveGuardada(chave)) { res.status(404).json({ error: "Chave desconhecida." }); return; }
  const v = valorDeChave(req.body?.valor);
  if (!v.ok) { res.status(400).json({ error: v.erro }); return; }
  const oid = ownerId(req);
  const l = await linhaDaMatriz(req);
  const coluna = COLUNA[chave];
  if (l) await db.update(settingsTable).set({ [coluna]: v.valor }).where(eq(settingsTable.id, l.id));
  else await db.insert(settingsTable).values({ ownerId: oid, [coluna]: v.valor });
  // Vale na hora: o Gemini da plataforma no runtime; a chave da Matriz no cache dela.
  if (chave === "gemini_key" || chave === "gemini_fallback_key") {
    const novo = await linhaDaMatriz(req);
    configureGeminiKeys({ primary: novo?.geminiKey ?? null, fallback: novo?.geminiFallbackKey ?? null });
  }
  if (v.valor && chave !== "openai_key") registrarChavesDaPlataforma([v.valor]); // openai_key é a Minha IA da Matriz
  if (chave === "openai_key") esquecerChaveDoDono(oid);
  await gravarAjuste(`segredo:${chave}`, { em: new Date().toISOString() }, quem(req));
  await auditarPlataforma({
    evento: v.valor ? "CHAVE_ALTERADA" : "CHAVE_REMOVIDA", operador: quem(req),
    detalhes: `${CHAVES_GUARDADAS[chave].nome}: ${v.valor ? "valor novo salvo" : "removida"} pelo Command Center.`,
  });
  res.json({ ok: true, configurada: !!v.valor });
});

const PROVEDORES_DE_EMAIL = new Set(["gmail", "outlook", "smtp"]);
router.put("/admin/email-plataforma", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const provedor = String(b.provedor ?? "").trim().toLowerCase();
  if (provedor && !PROVEDORES_DE_EMAIL.has(provedor)) { res.status(400).json({ error: "Provedor inválido (Gmail, Outlook ou outro SMTP)." }); return; }
  const usuario = texto(b.usuario, 200), host = texto(b.host, 200), remetente = texto(b.remetente, 200);
  const porta = b.porta === null || b.porta === "" || b.porta === undefined ? null : Number(b.porta);
  if (porta !== null && (!Number.isInteger(porta) || porta < 1 || porta > 65535)) { res.status(400).json({ error: "Porta inválida." }); return; }
  if (provedor === "smtp" && !host) { res.status(400).json({ error: "Para outro SMTP, informe o servidor." }); return; }
  if (usuario && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(usuario)) { res.status(400).json({ error: "O usuário do e-mail precisa ser um endereço de e-mail." }); return; }
  const dados = { emailProvider: provedor || null, emailUser: usuario || null, emailHost: provedor === "smtp" ? host || null : null, emailPort: provedor === "smtp" ? porta : null, emailFrom: remetente || null };
  const l = await linhaDaMatriz(req);
  if (l) await db.update(settingsTable).set(dados).where(eq(settingsTable.id, l.id));
  else await db.insert(settingsTable).values({ ownerId: ownerId(req), ...dados });
  await auditarPlataforma({ evento: "SMTP_ALTERADO", operador: quem(req), detalhes: `Conta de e-mail da plataforma: ${provedor || "desligada"}${dados.emailHost ? ` (${dados.emailHost})` : ""}${usuario ? `, usuário ${usuario}` : ""}.` });
  res.json({ ok: true });
});

router.post("/admin/email-plataforma/teste", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const para = req.user?.email;
  if (!para) { res.status(400).json({ error: "Sua conta não tem e-mail." }); return; }
  try {
    await enviarPelaPlataforma({
      to: [para], subject: "Teste do e-mail da plataforma — JOE",
      text: "Este é um teste do Command Center: o e-mail da plataforma está funcionando.",
      html: "<p>Este é um teste do <b>Command Center</b>: o e-mail da plataforma está funcionando.</p>",
    });
    res.json({ ok: true, para });
  } catch (err) {
    res.status(502).json({ error: `O e-mail não saiu: ${limparErro(err)}` });
  }
});

// ── O alerta de falhas (lib/alerta.ts) ──────────────────────────────────────
// Para onde vai uma falha grave do servidor: o seu WhatsApp, e um e-mail de
// reserva. Não é segredo (é o seu número), então não pede a confirmação de
// identidade — mas fica na Auditoria, como todo ajuste.
router.get("/admin/alerta", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const [cfg, remetente, conta] = await Promise.all([
    configDoAlerta(), remetenteVistoDaqui().catch(() => null), contaDaPlataforma().catch(() => null),
  ]);
  let nomeDoRemetente: string | null = null;
  if (remetente !== null) {
    const [c] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, remetente)).limit(1);
    nomeDoRemetente = c?.nome ?? null;
  }
  res.json({
    numero: cfg.numero, numero_formatado: cfg.numero ? numeroFormatado(cfg.numero) : null, numero_do_servidor: cfg.numeroDoServidor,
    email: cfg.email, email_sugerido: req.user?.email ?? null,
    whatsapp: { remetente: remetente !== null ? { id: remetente, nome: nomeDoRemetente } : null },
    email_pronto: !!conta,
  });
});

router.put("/admin/alerta", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const b = (req.body ?? {}) as { numero?: unknown; email?: unknown };
  const n = numeroDoAlerta(b.numero);
  if (!n.ok) { res.status(400).json({ error: n.erro }); return; }
  const e = emailDoAlerta(b.email);
  if (!e.ok) { res.status(400).json({ error: e.erro }); return; }
  if (!n.numero && !e.email) await apagarAjuste(AJUSTE_DO_ALERTA);
  else await gravarAjuste(AJUSTE_DO_ALERTA, { numero: n.numero, email: e.email }, quem(req));
  await auditarPlataforma({
    evento: "AJUSTE_ALTERADO", operador: quem(req),
    detalhes: `Alerta de falhas: WhatsApp ${n.numero ? numeroFormatado(n.numero) : "nenhum"}; e-mail de reserva ${e.email ?? "nenhum"}.`,
  });
  res.json({ ok: true, numero: n.numero, numero_formatado: n.numero ? numeroFormatado(n.numero) : null, email: e.email });
});

router.post("/admin/alerta/teste", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const r = await enviarAlertaDeTeste(quem(req));
  if (!r.canal) { res.status(502).json({ error: `O alerta não saiu: ${r.motivo ?? "sem canal"}.` }); return; }
  await auditarPlataforma({ evento: "ALERTA_DE_TESTE", operador: quem(req), detalhes: `Alerta de teste enviado por ${r.canal === "whatsapp" ? "WhatsApp" : "e-mail"}${r.motivo ? ` (${r.motivo})` : ""}.` });
  res.json({ ok: true, canal: r.canal, motivo: r.motivo ?? null });
});

// ── Os interruptores ────────────────────────────────────────────────────────
router.get("/admin/pausas", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const p = await pausasAtivas();
  res.json({
    modulos: CHAVES_DE_PAUSA.map((k) => {
      const x = p.get(k);
      return { chave: k, nome: MODULOS_PAUSAVEIS[k].nome, descricao: MODULOS_PAUSAVEIS[k].descricao, pausado: !!x, motivo: x?.motivo ?? null, desde: x?.desde ?? null, por: x?.por ?? null };
    }),
    elevado_ms: restanteDaSessao(req),
  });
});

router.put("/admin/pausas/:chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const chave = req.params.chave;
  if (!ehChaveDePausa(chave)) { res.status(404).json({ error: "Módulo desconhecido." }); return; }
  const pausado = req.body?.pausado === true;
  const motivo = texto(req.body?.motivo, 300);
  const nome = MODULOS_PAUSAVEIS[chave].nome;
  if (pausado) {
    if (motivo.length < 3) { res.status(400).json({ error: "Escreva o motivo da pausa (fica na auditoria; o cliente vê só uma mensagem de manutenção)." }); return; }
    await pausar(chave, motivo, quem(req));
    await auditarPlataforma({ evento: "PAUSA_LIGADA", operador: quem(req), detalhes: `${nome} pausado para todas as empresas. Motivo: ${motivo}` });
  } else {
    const estava = await retomar(chave);
    if (estava) await auditarPlataforma({ evento: "PAUSA_DESLIGADA", operador: quem(req), detalhes: `${nome} voltou para todas as empresas.${motivo ? ` ${motivo}` : ""}` });
  }
  res.json({ ok: true, chave, pausado });
});

// ── Cotas e limites ─────────────────────────────────────────────────────────
router.get("/admin/ajustes", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const cotas = await cotasDeIa();
  res.json({
    cotas: Object.fromEntries(PROVEDORES_DE_IA.map((p) => [p, cotas[p] ?? null])),
    limite_banco_mb: Number(await lerAjuste("limite_banco_mb")) || LIMITE_BANCO_PADRAO_MB,
  });
});

router.put("/admin/ajustes", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const b = (req.body ?? {}) as { cotas?: Record<string, unknown>; limite_banco_mb?: unknown };
  const mudou: string[] = [];
  if (b.cotas && typeof b.cotas === "object") {
    for (const [p, v] of Object.entries(b.cotas)) {
      if (!ehProvedorDeIa(p)) continue;
      const c = cotaDigitada(v);
      if (!c.ok) { res.status(400).json({ error: `${p}: ${c.erro}` }); return; }
      if (c.cota) await gravarAjuste(PREFIXO_COTA + p, { tokens: c.cota }, quem(req));
      else await apagarAjuste(PREFIXO_COTA + p);
      mudou.push(`cota ${p}: ${c.cota ? c.cota.toLocaleString("pt-BR") + " tokens/mês" : "sem cota"}`);
    }
  }
  if (b.limite_banco_mb !== undefined) {
    const mb = Number(b.limite_banco_mb);
    if (!Number.isFinite(mb) || mb < 50 || mb > 1_000_000) { res.status(400).json({ error: "O limite do banco vai de 50 MB a 1 TB (em MB)." }); return; }
    await gravarAjuste("limite_banco_mb", Math.round(mb), quem(req));
    mudou.push(`limite do banco: ${Math.round(mb).toLocaleString("pt-BR")} MB`);
  }
  if (mudou.length) await auditarPlataforma({ evento: "AJUSTE_ALTERADO", operador: quem(req), detalhes: `Ajustes da plataforma: ${mudou.join("; ")}.` });
  res.json({ ok: true, mudou });
});

// ── Os documentos legais (lib/documentos-legais.ts) ─────────────────────────
// Quem é a empresa por trás do JOE: os Termos de Uso e a Política de
// Privacidade leem daqui (GET /api/publico/legal). Não é segredo — fica na
// Auditoria como todo ajuste, sem pedir a confirmação de identidade.
router.get("/admin/legal", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const d = lerDadosLegais(await lerAjuste("dados_legais"));
  const p = dadosParaOPublico(d);
  res.json({
    razao_social: d.razaoSocial ?? "", cnpj: d.cnpj ? formatarCnpj(d.cnpj) : "", email: d.email ?? "",
    cidade: d.cidade ?? "", uf: d.uf ?? "", endereco: d.endereco ?? "",
    completo: p.completo, versao: p.versao, vigencia: p.vigencia,
  });
});

router.put("/admin/legal", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const v = validarDadosLegais(req.body);
  if (!v.ok) { res.status(400).json({ error: v.erro }); return; }
  await gravarAjuste("dados_legais", v.dados, quem(req));
  const p = dadosParaOPublico(v.dados);
  await auditarPlataforma({
    evento: "AJUSTE_ALTERADO", operador: quem(req),
    detalhes: `Documentos legais: ${p.razao_social ?? "sem razão social"}${p.cnpj ? `, CNPJ ${p.cnpj}` : ""}${p.email ? `, encarregado ${p.email}` : ""}${p.foro ? `, foro de ${p.foro}` : ""}.`,
  });
  res.json({ ok: true, completo: p.completo });
});

// ═════════════════════════════════════════════════════════════════════════════
// AUDITORIA
// ═════════════════════════════════════════════════════════════════════════════
router.get("/admin/auditoria", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const depois = idValido(req.query.depois);
  const antes = idValido(req.query.antes);
  const limite = Math.min(300, Math.max(1, idValido(req.query.limite) ?? 120));
  const empresa = idValido(req.query.empresa);
  const busca = texto(req.query.q, 80);
  const g = String(req.query.gravidade ?? "") as Gravidade;
  const casa = await empresasDaPlataforma(req);

  const conds: SQL[] = [eq(auditLogsTable.plataforma, true)];
  if (depois) conds.push(gt(auditLogsTable.id, depois));
  if (antes) conds.push(lt(auditLogsTable.id, antes));
  if (empresa) conds.push(or(eq(auditLogsTable.empresaId, empresa), eq(auditLogsTable.ownerId, empresa))!);
  if (busca) {
    const like = `%${busca.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(or(sql`${auditLogsTable.evento} ilike ${like}`, sql`${auditLogsTable.detalhes} ilike ${like}`, sql`${auditLogsTable.operador} ilike ${like}`)!);
  }
  if ((GRAVIDADES as readonly string[]).includes(g)) {
    const p = padroesDaGravidade(g);
    if (p.casa) conds.push(sql`${auditLogsTable.evento} ~* ${p.casa}`);
    for (const nao of p.naoCasa) conds.push(sql`${auditLogsTable.evento} !~* ${nao}`);
  }
  // A empresa de que o evento trata: a anotada; senão a dona da linha, se não for a casa da plataforma.
  const empresaDoEvento = sql<number | null>`case when ${auditLogsTable.empresaId} is not null then ${auditLogsTable.empresaId}
    when ${auditLogsTable.ownerId} in (${sql.join(casa.map((c) => sql`${c}`), sql`, `)}) then null else ${auditLogsTable.ownerId} end`;
  const linhas = await db.select({
    id: auditLogsTable.id, quando: auditLogsTable.timestamp, operador: auditLogsTable.operador, evento: auditLogsTable.evento,
    detalhes: auditLogsTable.detalhes, empresaId: empresaDoEvento,
  }).from(auditLogsTable).where(and(...conds)).orderBy(desc(auditLogsTable.id)).limit(limite);

  const ids = [...new Set(linhas.map((l) => l.empresaId).filter((x): x is number => x != null))];
  const nomes = ids.length ? await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(inArray(companiesTable.id, ids)) : [];
  const nomeDe = new Map(nomes.map((n) => [n.id, n.nome]));
  // Empresa apagada: o nome sai da lápide.
  const faltam = ids.filter((i) => !nomeDe.has(i));
  if (faltam.length) {
    const r = await db.execute(sql`select distinct on (empresa_id) empresa_id, nome from empresas_apagadas where empresa_id in (${sql.join(faltam.map((i) => sql`${i}`), sql`, `)}) order by empresa_id, id desc`);
    for (const x of r.rows as { empresa_id: number; nome: string }[]) nomeDe.set(Number(x.empresa_id), `${x.nome} (apagada)`);
  }
  res.json({
    eventos: linhas.map((l) => ({
      id: l.id, quando: l.quando, operador: l.operador, evento: l.evento, detalhes: l.detalhes,
      gravidade: gravidadeDoEvento(l.evento),
      empresa: l.empresaId != null ? { id: Number(l.empresaId), nome: nomeDe.get(Number(l.empresaId)) ?? `#${l.empresaId}` } : null,
    })),
    ultimo_id: linhas[0]?.id ?? depois ?? null,
    tem_mais: !depois && linhas.length === limite,
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// PARA QUALQUER PESSOA LOGADA: o que está pausado
// ═════════════════════════════════════════════════════════════════════════════
router.get("/pausas", async (_req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ pausas: await pausasParaTela() });
});

export default router;
