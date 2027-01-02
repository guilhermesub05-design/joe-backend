import { Router, type IRouter, type Request } from "express";
import { logger } from "../lib/logger";
import { randomUUID } from "node:crypto";
import { lerLeitura, gravarLeitura, alertarRiscos } from "../lib/agente/briefing";
import { executarAcaoDoBriefing, acoesFeitasHoje } from "../lib/agente/briefing-acoes";
import { jaFeitaHoje } from "../lib/agente/briefing-regras";
import { blocoDaMemoria, lerMemorias, guardarMemoria, apagarMemoria, podeApagar, tokensDaMemoria, TETO_EMPRESA, TETO_PESSOAL } from "../lib/agente/memoria";
import { NA_VOZ_QUE_GRAVA, decidirNaVoz, REFORCADAS } from "../lib/agente/voz-confirmacao";
import { painelDoJoe } from "../lib/agente/painel";
import { desfazerEdicao } from "../lib/agente/edicao-card";
import { linhaDaMetaNoBriefing } from "../lib/meta";
import { fotoDoBriefing, deltaDoBriefing, deltaVazio, dadosDoBriefingCompleto, dadosDoDelta, PEDIDO_DO_BRIEFING } from "../lib/agente/briefing-regras";
import { FERRAMENTAS, acharFerramenta } from "../lib/agente/ferramentas";
import { promptDaVozAoVivo, RECURSO_DA_FERRAMENTA } from "../lib/agente/agente";
import { limparEsquemaGemini } from "../lib/agente/provedores";
import { anotarIa } from "../lib/consumo-ia";
import { MODELO_AO_VIVO_PADRAO, VOZ_AO_VIVO_PADRAO, MINUTOS_DO_TOKEN, enderecosAoVivo, corpoDoToken, setupDaConversa, tokensDoUso, tokensPeloTempo } from "../lib/agente/voz-ao-vivo-regras";

import { eq, desc } from "drizzle-orm";
import { db, pool, settingsTable, sellersTable, usersTable, leadHistoryTable, boardListsTable } from "@workspace/db";
import { ownerId, isAdmin } from "../lib/tenant";
import { empresaTemRecurso } from "../lib/plano";
import type { Recurso } from "../lib/plano-regras";
import { podeAbrirModulo } from "../lib/modulos";
import { conversar, responderConfirmacao, diagnosticarIA, cerebroComChaveRecusada, type Mensagem } from "../lib/agente/agente";
import { falaDoTexto, dialogoDaAnalise, notaDaAnalise } from "../lib/agente/voz";
import { temIaPropria } from "../lib/ia-limite-regras";
import { contarPerguntaDeIa } from "../lib/ia-limite";
import { carteiraDaEmpresa, recadoDaCarteira, carteiraParaTela, ehEmpresaCliente } from "../lib/ia-carteira";
import { RECADO_SEM_CONTA, contaDaChave, NOME_DA_CONTA } from "../lib/ia-assinatura-regras";
import { CATALOGO, leadDoDono } from "../lib/agente/ferramentas";
import { carregarContextoVivo } from "../lib/agente/contexto-vivo";
import { consumoDoMes, totaisDoConsumo } from "./ia-conta";
import { textoDoContextoVivo, comandoDa, pedidoDoComando } from "../lib/agente/contexto-vivo-regras";
import { alcance } from "../lib/alcance";
import type { ModoDeConfirmacao } from "../lib/agente/politica";
import { acharVendedor, focoDoUsuario, descreverQuemFala } from "../lib/agente/identidade";
import { comATela, lerTela } from "../lib/agente/tela"; // melhorias-113: o JOE em toda tela
import { modeloDoCerebro } from "../lib/ia-cerebro-regras"; // melhorias-117: o cérebro escolhido (o Muse)
import { enderecoGemini } from "../lib/gemini-endereco";
import { encaixarContaDaEmpresa } from "../lib/agente/provedores";
import { opcoesDeCerebro, cerebroEmVigor, lerCerebro, PROVEDOR_DO_CEREBRO, NOME_DO_CEREBRO, type Cerebro, type OpcaoDeCerebro } from "../lib/agente/cerebro-regras";
import { chaveReservaGeminiDaPlataforma, chavePrincipalGeminiDaPlataforma } from "../lib/gemini";
import {
  provedoresDisponiveis,
  NOME_DO_PROVEDOR,
  type Chaves,
  type Provedor,
} from "../lib/agente/provedores";

// ── Agente JOE ──────────────────────────────────────────────────────
// Duas rotas e nada mais: uma para conversar, outra para responder ao pedido
// de confirmação. O estado da conversa viaja com o cliente (`historico`), então
// o servidor não guarda sessão de chat — só as pendências, que têm meia hora
// de validade e são checadas contra o dono.

const router: IRouter = Router();

/**
 * As chaves de IA desta empresa, para o agente escolher com qual trabalhar.
 *
 * Cai nas variáveis de ambiente quando a empresa não cadastrou a sua: é o que
 * permite você testar sem obrigar cada cliente a ter conta em três lugares.
 */
async function chavesDaEmpresa(oid: number): Promise<Chaves> {
  return (await iaDaEmpresa(oid)).chaves;
}

/**
 * A IA que esta empresa usa: a PRÓPRIA (cadastrou alguma chave — aí só as dela,
 * sem cair nas da plataforma, e sem limite do JOE) ou a da PLATAFORMA (as do
 * ambiente, com o limite de perguntas do plano).
 */
async function iaDaEmpresa(oid: number): Promise<{ chaves: Chaves; propria: boolean; plataforma: boolean }> {
  const [row] = await db
    .select({
      anthropic: settingsTable.anthropicKey,
      openai: settingsTable.openaiKey,
      gemini: settingsTable.geminiKey,
      geminiReserva: settingsTable.geminiFallbackKey,
      cerebro: settingsTable.iaCerebro,
    })
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  const propria = temIaPropria(row);
  // melhorias-101: as chaves do ambiente (as da plataforma) só valem para a empresa da plataforma. A
  // empresa cliente usa só a conta de IA dela — sem conta, o Agente pede para conectar (402 iaSemConta).
  // Issue #7: a IA da plataforma (com a franquia do plano) vale para toda empresa; a chave própria é opcional.
  const plataforma = true;
  const ou = (a: string | null | undefined, env: string | undefined) =>
    (a ?? "").trim() || (propria || !plataforma ? null : (env ?? "").trim() || null);
  const conta = contaDaChave(row?.openai);
  return { propria, plataforma, chaves: encaixarContaDaEmpresa({
    modeloOpenRouter: modeloDoCerebro(row?.cerebro),
    anthropic: ou(row?.anthropic, process.env.ANTHROPIC_API_KEY),
    openai: ou(row?.openai, process.env.OPENAI_API_KEY),
    // A chave do Gemini combina com o ENDEREÇO: com proxy, é a do proxy; sem
    // proxy, a do Google. Mandar uma contra o outro dá 401, e o erro na tela
    // falaria de "chave recusada" quando o problema é o endereço.
    gemini: ou(row?.gemini, enderecoGemini().chave),
    // A reserva da empresa, se ela cadastrou uma. Se não, e ela está usando a
    // chave da PLATAFORMA, vale a reserva da plataforma — a mesma que o resto
    // do app já usa quando a principal estoura a cota. Empresa com chave
    // própria não herda a reserva da plataforma: a conta dela é dela.
    geminiReserva: (row?.geminiReserva ?? "").trim()
      || ((row?.gemini ?? "").trim() || propria || !plataforma ? null : chaveReservaGeminiDaPlataforma() || null),
  }, conta) };
}

// ── O cérebro escolhido (por empresa e usuário) ─────────────────────────
// Ajuste da validação do Jarvis 1: o cliente escolhe o cérebro do JOE AI na hora — um dos quatro provedores pela
// conta da empresa (Minha IA) ou a IA do JOE inclusa (a franquia). A escolha fica em ia_cerebro_escolha.
async function escolhaSalva(oid: number, uid: number | null | undefined): Promise<Cerebro | null> {
  if (!uid) return null;
  const r = await pool.query(`SELECT cerebro FROM ia_cerebro_escolha WHERE owner_id = $1 AND user_id = $2`, [oid, uid]).catch(() => null);
  return lerCerebro(r?.rows[0]?.cerebro);
}
async function salvarEscolha(oid: number, uid: number, cerebro: Cerebro): Promise<void> {
  await pool.query(`INSERT INTO ia_cerebro_escolha (owner_id, user_id, cerebro, atualizado_em) VALUES ($1, $2, $3, now())
    ON CONFLICT (owner_id, user_id) DO UPDATE SET cerebro = EXCLUDED.cerebro, atualizado_em = now()`, [oid, uid, cerebro]);
}
/** As chaves da IA do JOE (as da plataforma, com a franquia do plano). */
function chavesDaPlataforma(base: Chaves): Chaves {
  const env = (v: string | undefined) => (v ?? "").trim() || null;
  return { modeloOpenRouter: base.modeloOpenRouter, anthropic: env(process.env.ANTHROPIC_API_KEY), openai: env(process.env.OPENAI_API_KEY),
    gemini: (enderecoGemini().chave ?? "").trim() || null, geminiReserva: chaveReservaGeminiDaPlataforma() || null };
}
type IaDoCerebro = { chaves: Chaves; plataforma: boolean; propria: boolean; escolhido: Cerebro | null; efetivo: Cerebro | null; opcoes: OpcaoDeCerebro[] };
async function iaDoCerebro(req: Request, pedido?: unknown): Promise<IaDoCerebro> {
  const oid = ownerId(req);
  const base = await iaDaEmpresa(oid);
  const [row] = await db.select({ openai: settingsTable.openaiKey }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  const conta = contaDaChave(row?.openai);
  const daConta = conta && conta !== "openrouter" ? (conta as Exclude<Cerebro, "joe">) : null;
  const c = await carteiraDaEmpresa(oid).catch(() => null);
  const tela = c ? carteiraParaTela(c) : null;
  const franquia = !tela || (tela.plano === "free" && !tela.personalizado) ? null
    : { disponiveis: tela.conversas.disponiveis, esgotada: !c!.isenta && c!.nivel === "esgotado" };
  const recusada = !!daConta && cerebroComChaveRecusada(PROVEDOR_DO_CEREBRO[daConta], base.chaves);
  const opcoes = opcoesDeCerebro({ conta: daConta, recusada, franquia });
  const escolhido = lerCerebro(pedido) ?? (await escolhaSalva(oid, req.user?.userId));
  const efetivo = cerebroEmVigor(escolhido, opcoes);
  // Sem conta da empresa e sem franquia: fica como era (a rota decide o recado de sempre).
  if (!efetivo) return { ...base, escolhido, efetivo, opcoes };
  if (efetivo === "joe") return { chaves: chavesDaPlataforma(base.chaves), plataforma: true, propria: false, escolhido, efetivo, opcoes };
  // A conta da empresa; a IA do JOE entra só como reserva, se a franquia permitir (o aviso diz quando ela respondeu).
  const joeDisponivel = opcoes.some((o) => o.id === "joe" && o.escolhivel);
  const p = chavesDaPlataforma(base.chaves);
  const chaves: Chaves = { ...base.chaves };
  if (joeDisponivel) {
    // A reserva da própria empresa (se ela cadastrou uma) vem antes; a IA do JOE só entra quando não há.
    if (PROVEDOR_DO_CEREBRO[efetivo] === "gemini") { if (!(chaves.geminiReserva ?? "").trim()) chaves.geminiReserva = p.gemini; }
    else if (!(chaves.gemini ?? "").trim()) { chaves.gemini = p.gemini; chaves.geminiReserva = p.geminiReserva; }
  }
  return { chaves, plataforma: true, propria: true, escolhido, efetivo, opcoes };
}
/** O cérebro em vigor para a tela (Minha IA e rodapé contam a mesma história do seletor). */
export async function cerebroParaTela(req: Request): Promise<{ escolhido: Cerebro | null; em_vigor: Cerebro | null; nome: string | null }> {
  const ia = await iaDoCerebro(req);
  return { escolhido: ia.escolhido, em_vigor: ia.efetivo, nome: ia.efetivo ? NOME_DO_CEREBRO[ia.efetivo] : null };
}
const preferidoDoCerebro = (e: Cerebro | null, corpo: unknown): Provedor | null =>
  e && e !== "joe" ? PROVEDOR_DO_CEREBRO[e] : preferidoDoCorpo(corpo);

/**
 * Descobre quem está falando e devolve a frase que vai para o modelo.
 *
 * O vínculo é o e-mail do login com o e-mail do cadastro na Equipe — é o único
 * que existe hoje (a tabela `sellers` não guarda o id do usuário).
 *
 * Isto define FOCO, não permissão. A permissão é o alcance (lib/alcance.ts),
 * o mesmo do Kanban: o vendedor só alcança os negócios dele, e as ferramentas
 * do agente recebem esse alcance em cada execução (ferramentas.ts).
 *
 * Se qualquer coisa der errado na consulta, o agente segue sem identidade, do
 * jeito que funcionava antes. Uma tabela lenta não pode deixar a pessoa sem
 * resposta.
 */
async function quemEstaFalando(req: Request): Promise<string | null> {
  const nome = req.user?.name?.trim();
  if (!nome) return null;
  const oid = ownerId(req);
  const papel = req.user?.role ?? "vendedor";
  try {
    // Portal de outra pessoa: o agente precisa saber de quem, para falar "os
    // negócios do Carlos" em vez de "seus negócios". O nome vem do cadastro do
    // dono do portal — e se não vier, a visita continua valendo sem o nome, que
    // é melhor que tratar um visitante como dono.
    let visita: { donoDoPortal: string } | null = null;
    if (req.visitandoPortal) {
      const [dono] = await db
        .select({ nome: usersTable.name })
        .from(usersTable)
        .where(eq(usersTable.id, oid))
        .limit(1);
      visita = { donoDoPortal: dono?.nome?.trim() || "outro usuário" };
    }

    const equipe = await db
      .select({ id: sellersTable.id, nome: sellersTable.name, email: sellersTable.email })
      .from(sellersTable)
      .where(eq(sellersTable.ownerId, oid));
    const vendedor = acharVendedor(req.user?.email, equipe);
    // Rodada 4: a memória do JOE (da empresa e desta pessoa) entra em toda conversa, no briefing e na voz.
    const memoria = await blocoDaMemoria(oid, req.user?.userId ?? null);
    return [descreverQuemFala({ nome, papel, foco: focoDoUsuario({ papel, vendedor, visita }) }), memoria].filter(Boolean).join("\n\n");
  } catch {
    return null;
  }
}

function preferidoDoCorpo(v: unknown): Provedor | null {
  return v === "claude" || v === "openai" || v === "gemini" ? v : null;
}

const SEM_CHAVE = {
  error:
    "O Agente JOE precisa de uma chave de API. Cadastre a da Anthropic, da OpenAI ou do Google em " +
    "Configurações → Sua assinatura de IA. Atenção: assinatura de ChatGPT Plus ou Claude Pro/Max não serve — " +
    "é preciso uma chave de API, com cobrança por uso separada.",
};

/** melhorias-101: a empresa cliente sem conta de IA conectada — a tela abre o "Conectar" (402 iaSemConta). */
const SEM_CONTA = { error: RECADO_SEM_CONTA, iaSemConta: true };

// O modo de confirmação é do servidor, não do cliente: aceitar "modo" vindo do
// navegador seria oferecer um jeito de desligar a trava pelo DevTools.
const MODO: ModoDeConfirmacao = "externo";

router.get("/agente/ferramentas", async (req, res): Promise<void> => {
  // Serve a tela: o que o agente pode e não pode fazer, e com quais cérebros
  // esta conta consegue trabalhar. Confiança se constrói mostrando.
  const chaves = await chavesDaEmpresa(ownerId(req));
  const disponiveis = provedoresDisponiveis(chaves);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ferramentas: CATALOGO.map((f) => ({ nome: f.nome, nivel: f.nivel, descricao: f.descricao })),
    confirma: "Tudo que sai para o cliente (WhatsApp, e-mail) pede sua confirmação antes.",
    // Validação do Jarvis 1: o cérebro com a chave recusada vem marcado, e a tela oferece trocar.
    provedores: disponiveis.map((p) => ({ id: p, nome: NOME_DO_PROVEDOR[p], recusada: cerebroComChaveRecusada(p, chaves) })),
  });
});

// Diagnóstico das chaves e modelos de IA: cada combinação que o agente
// tentaria, com o que o provedor respondeu. Só administrador — cada linha é uma
// chamada paga — e nunca devolve chave, só "principal"/"reserva".
router.get("/agente/diagnostico", async (req, res): Promise<void> => {
  if (req.user?.role !== "admin") { res.status(403).json({ error: "Só administrador pode rodar o diagnóstico da IA." }); return; }
  const chaves = await chavesDaEmpresa(ownerId(req));
  if (provedoresDisponiveis(chaves).length === 0) { res.status(400).json(SEM_CHAVE); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(await diagnosticarIA(chaves));
});

// Os créditos de IA da empresa (a linha na aba do JOE e em Configurações) — melhorias-50.
router.get("/agente/uso", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { propria, plataforma, chaves, efetivo } = await iaDoCerebro(req);
  res.setHeader("Cache-Control", "no-store");
  // melhorias-101: a empresa cliente não tem créditos do JOE — tem (ou não) a conta de IA dela.
  if (!plataforma) {
    const conta = contaDaChave(chaves.openai);
    res.json({ propria, cliente: true, conectada: propria, conta: conta ? NOME_DA_CONTA[conta] : propria ? "própria" : null });
    return;
  }
  if (propria) {
    // Validação do Jarvis 1: o rodapé conta a mesma história da tabela da Minha IA (o que saiu pela conta da empresa).
    // A conta da Minha IA pode ter ido para o lugar do provedor dela (encaixarContaDaEmpresa).
    const conta = contaDaChave(chaves.openai || chaves.gemini || chaves.anthropic);
    const { linhas } = await consumoDoMes(oid);
    res.json({ propria: true, cerebro: efetivo, conta: conta ? NOME_DA_CONTA[conta] : null, consumo_empresa: totaisDoConsumo(linhas).empresa });
    return;
  }
  res.json({ propria: false, cerebro: efetivo, carteira: carteiraParaTela(await carteiraDaEmpresa(oid)) });
});

router.get("/agente/cerebros", async (req, res): Promise<void> => {
  const ia = await iaDoCerebro(req);
  res.setHeader("Cache-Control", "no-store");
  res.json({ escolhido: ia.escolhido, em_vigor: ia.efetivo, opcoes: ia.opcoes });
});
router.put("/agente/cerebro", async (req, res): Promise<void> => {
  const pedido = lerCerebro(req.body?.cerebro);
  if (!pedido) { res.status(400).json({ error: "Escolha um dos cérebros da lista." }); return; }
  const uid = req.user?.userId;
  if (!uid) { res.status(401).json({ error: "Entre de novo para escolher o cérebro." }); return; }
  const ia = await iaDoCerebro(req);
  const o = ia.opcoes.find((x) => x.id === pedido)!;
  // Sem chave, chave recusada ou franquia acabada: não troca, e diz o motivo e o caminho.
  if (!o.escolhivel) { res.status(409).json({ error: o.detalhe, estado: o.estado, caminho: "minha-ia", em_vigor: ia.efetivo }); return; }
  await salvarEscolha(ownerId(req), uid, pedido);
  res.json({ ok: true, escolhido: pedido, em_vigor: pedido, opcoes: ia.opcoes });
});

router.post("/agente/conversar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { chaves, propria, plataforma, efetivo } = await iaDoCerebro(req, req.body?.cerebro);
  if (provedoresDisponiveis(chaves).length === 0) { if (plataforma) res.status(400).json(SEM_CHAVE); else res.status(402).json(SEM_CONTA); return; }
  // A IA da plataforma tem o limite do plano; a da empresa, não. O resumo de
  // abertura (automático) não conta, mas também não passa do limite.
  const automatico = req.body?.automatico === true;
  // A IA da plataforma desconta da carteira da empresa; a própria, não.
  if (!propria && plataforma) {
    const c = await carteiraDaEmpresa(oid).catch(() => null);
    if (c && !c.isenta && c.nivel === "esgotado") { res.status(402).json({ error: recadoDaCarteira(c), iaSemSaldo: true, carteira: carteiraParaTela(c) }); return; }
  }

  const digitada = typeof req.body?.mensagem === "string" ? req.body.mensagem.trim() : "";
  // Rodada 1 do Jarvis: /status, /plano e /review viram o pedido completo, e só com as ferramentas de leitura.
  const comando = comandoDa(digitada);
  const mensagem = comando ? pedidoDoComando(comando) : digitada;
  const historico = Array.isArray(req.body?.historico) ? (req.body.historico as Mensagem[]) : [];
  if (!mensagem && historico.length === 0) { res.status(400).json({ error: "Escreva alguma coisa." }); return; }
  if (mensagem.length > 4000) { res.status(400).json({ error: "Mensagem longa demais." }); return; }

  // A conversa por voz (o microfone do cockpit): respostas curtas, no tom do JOE, e a fala limpa para ouvir.
  const porVoz = req.body?.modo === "voz";
  const avisos: string[] = [];
  // O contexto vivo: os números do Dashboard no recorte de quem fala (a empresa dele, e só o dele se for vendedor).
  const alc = alcance(req);
  const vivo = await carregarContextoVivo(oid, alc).then(textoDoContextoVivo).catch(() => "");
  const quemFala = [comATela(await quemEstaFalando(req), lerTela(req.body?.tela)), vivo].filter(Boolean).join("\n\n");
  const desativadas = await ferramentasForaDoAlcance(req);
  if (comando) desativadas.push(...CATALOGO.filter((f) => f.nivel !== "leitura").map((f) => f.nome));
  const origem: { v: "empresa" | "plataforma" | null } = { v: null };
  const r = await conversar({
    ownerId: oid, chaves, preferido: preferidoDoCerebro(efetivo, req.body?.provedor), origem, chaveDaEmpresa: !!efetivo && efetivo !== "joe",
    operador: req.user?.name ?? "Usuário", alcance: alc, quemFala,
    usuarioId: req.user?.userId ?? null, desativadas,
    mensagem, historico, modo: MODO, voz: porVoz, avisos,
  });
  if (r.estado === "erro") { res.status(502).json({ error: r.texto }); return; }
  // A franquia conta quando quem respondeu foi a IA do JOE (escolhida, ou de reserva da conta da empresa).
  if ((origem.v === "plataforma" || (origem.v === null && !propria)) && !automatico) await contarPerguntaDeIa(oid).catch(() => undefined);
  // A fala (o que vai para o alto-falante) vai sempre: curta e sem marcação, também
  // quando a pessoa digitou e está com o som ligado. A resposta inteira fica na tela.
  const corpo = r.estado === "pronto" ? { ...r, fala: falaDoTexto(r.texto) } : r;
  res.json(avisos.length ? { ...corpo, avisos } : corpo);
});

// ── Rodada 2 do Jarvis: o briefing do dia ───────────────────────────────
// Ao abrir o JOE AI: a primeira abertura do dia traz o briefing completo; as seguintes, só o que mudou desde a
// última leitura (ou uma linha dizendo que nada mudou, sem gastar IA). Tudo da fonte única, no recorte de quem abre.
router.post("/agente/briefing", async (req, res): Promise<void> => {
  const oid = ownerId(req), uid = req.user?.userId ?? null;
  res.setHeader("Cache-Control", "no-store");
  // O botão Parar fecha a conexão: aí o briefing não conta na franquia nem fica marcado como lido.
  let parou = false;
  const parar = new AbortController();
  res.on("close", () => { if (!res.writableEnded) { parou = true; parar.abort(); } });
  const alc = alcance(req);
  if (alc.tipo === "nada") { res.json({ modo: "sem_vinculo", texto: `Sem números para o seu briefing: ${alc.motivo}` }); return; }
  if (!uid) { res.status(401).json({ error: "Entre de novo." }); return; }
  const ia = await iaDoCerebro(req, req.body?.cerebro);
  if (provedoresDisponiveis(ia.chaves).length === 0) { res.status(400).json(SEM_CHAVE); return; }
  // Franquia acabada com a IA do JOE: avisa e oferece o pacote extra ou a chave própria (o resto do JOE segue).
  if (ia.efetivo === "joe" || (!ia.propria && ia.plataforma)) {
    const c = await carteiraDaEmpresa(oid).catch(() => null);
    if (c && !c.isenta && c.nivel === "esgotado") {
      res.status(402).json({ error: `${recadoDaCarteira(c)} O briefing de hoje fica para quando houver conversas: compre o pacote extra em Minha IA ou conecte a conta de IA da empresa.`, iaSemSaldo: true, carteira: carteiraParaTela(c) });
      return;
    }
  }
  // O alerta de risco da empresa roda junto (uma vez por entrada em risco; o sino recebe).
  await alertarRiscos(oid).catch(() => 0);
  const dados = await carregarContextoVivo(oid, alc).catch(() => null);
  if (!dados || dados.tipo !== "ok") { res.json({ modo: "sem_vinculo", texto: "Sem números para o seu briefing agora." }); return; }
  const agora = new Date();
  const foto = fotoDoBriefing(dados, agora);
  const leitura = await lerLeitura(oid, uid);
  const mesmoDia = leitura?.dia === foto.dia;
  const delta = deltaDoBriefing(leitura?.foto ?? null, foto);
  if (mesmoDia && deltaVazio(delta)) {
    await gravarLeitura(oid, uid, foto).catch(() => undefined);
    const hora = leitura!.lidoEm.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
    res.json({ modo: "nada", texto: `Nada mudou desde a sua última leitura, às ${hora}.`, ...(await proximasDoBriefing(oid, foto)) }); return;
  }
  // O JOE usa a Meta: no briefing completo, os seguidores e os leads que chegaram pela Meta (marketing em "ler").
  const daMeta = mesmoDia ? null : await linhaDaMetaNoBriefing(oid).catch(() => null);
  const pedido = PEDIDO_DO_BRIEFING([mesmoDia ? dadosDoDelta(delta) : dadosDoBriefingCompleto(foto, leitura ? delta : null), daMeta].filter(Boolean).join("\n"), mesmoDia);
  const avisos: string[] = [];
  const origem: { v: "empresa" | "plataforma" | null } = { v: null };
  const r = await conversar({
    ownerId: oid, chaves: ia.chaves, preferido: preferidoDoCerebro(ia.efetivo, req.body?.provedor), origem, chaveDaEmpresa: !!ia.efetivo && ia.efetivo !== "joe",
    operador: req.user?.name ?? "Usuário", alcance: alc, quemFala: await quemEstaFalando(req),
    usuarioId: uid, desativadas: CATALOGO.map((f) => f.nome), abortar: parar.signal, // só escrever: os números já vieram da fonte única
    mensagem: pedido, historico: [], modo: MODO, avisos,
  });
  if (parou) { req.log?.info?.({ ownerId: oid }, "[briefing] parado pela pessoa: não conta nem marca como lido"); return; }
  if (r.estado !== "pronto") { res.status(502).json({ error: r.estado === "erro" ? r.texto : "O briefing não saiu agora." }); return; }
  // Conta na franquia como qualquer resposta, quando quem respondeu foi a IA do JOE.
  if (origem.v === "plataforma" || (origem.v === null && !ia.propria)) await contarPerguntaDeIa(oid).catch(() => undefined);
  await gravarLeitura(oid, uid, foto).catch(() => undefined);
  res.json({ modo: mesmoDia ? "delta" : "completo", texto: r.texto, historico: r.historico, ...(avisos.length ? { avisos } : {}), ...(await proximasDoBriefing(oid, foto)) });
});

// Rodada 3: as ações do briefing com o que o JOE pode fazer por cada uma (a tela pede o ok antes de chamar /acao).
async function proximasDoBriefing(oid: number, foto: ReturnType<typeof fotoDoBriefing>) {
  const feitas = await acoesFeitasHoje(oid).catch(() => new Set<string>());
  const proximas = foto.acoes.filter((a) => a.exec && !jaFeitaHoje(a.exec, feitas));
  if (!proximas.length) return {};
  const etapas = proximas.some((a) => a.exec?.tipo === "retomar")
    ? (await db.select({ id: boardListsTable.id, titulo: boardListsTable.title, ganho: boardListsTable.isWon, perdido: boardListsTable.isLost, pos: boardListsTable.position })
      .from(boardListsTable).where(eq(boardListsTable.ownerId, oid))).filter((l) => !l.ganho && !l.perdido).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0)).map((l) => ({ id: l.id, titulo: l.titulo }))
    : [];
  return { proximas, etapas, ...(foto.equipe ? { equipe: foto.equipe } : {}) };
}

// ── Rodada 4: o que o JOE lembra (Minha IA › O que o JOE lembra) ──────────
router.get("/agente/memoria", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const uid = req.user?.userId ?? null, gestao = alcance(req).tipo === "todos";
  const itens = await lerMemorias(ownerId(req), uid);
  // O custo da memória em cada conversa (vai junto no consumo de quem responde), e os tetos.
  const emp = itens.filter((i) => i.empresa), pes = itens.filter((i) => !i.empresa);
  res.json({ gestao, tokensPorConversa: tokensDaMemoria(itens),
    uso: { empresa: emp.reduce((s, i) => s + i.texto.length, 0), tetoEmpresa: TETO_EMPRESA, pessoal: pes.reduce((s, i) => s + i.texto.length, 0), tetoPessoal: TETO_PESSOAL },
    itens: itens.map((i) => ({ id: i.id, texto: i.texto, empresa: i.empresa, criadoPor: i.criadoPor, criadoEm: i.criadoEm, podeApagar: podeApagar(i, uid, gestao) })) });
});
router.post("/agente/memoria", async (req, res): Promise<void> => {
  const r = await guardarMemoria({ oid: ownerId(req), uid: req.user?.userId ?? null, gestao: alcance(req).tipo === "todos", empresa: req.body?.empresa === true, texto: req.body?.texto, operador: req.user?.name ?? "Usuário" });
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  res.json({ ok: true, item: r.item });
});
router.delete("/agente/memoria/:id", async (req, res): Promise<void> => {
  const r = await apagarMemoria({ oid: ownerId(req), uid: req.user?.userId ?? null, gestao: alcance(req).tipo === "todos", id: req.params.id });
  if (!r.ok) { res.status(404).json({ error: r.erro }); return; }
  res.json({ ok: true });
});

// ── Painel do Jarvis: o que o JOE fez no período e o que deu resultado ─────
router.get("/agente/painel", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  // O painel só onde o plano libera o JOE AI, como na tela de Planos.
  if (!isAdmin(req) && !(await empresaTemRecurso(ownerId(req), "b2bai").catch(() => false))) {
    res.status(403).json({ error: "O painel do JOE faz parte do Módulo JOE AI, que não está no plano da sua empresa.", plano: true }); return;
  }
  res.json(await painelDoJoe(ownerId(req), alcance(req), req.user?.userId ?? null, Number(req.query.dias) || 7));
});

router.post("/agente/briefing/acao", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  if (req.body?.confirmado !== true) { res.status(400).json({ error: "Confirme a ação antes." }); return; }
  const r = await executarAcaoDoBriefing(ownerId(req), alcance(req), req.user?.name ?? "Usuário", req.body ?? {});
  if (!r.ok) { res.status(r.status).json({ error: r.erro, ...(r.trocarDono ? { trocarDono: r.trocarDono } : {}) }); return; }
  res.json({ ok: true, texto: r.texto, ...(r.jaFeito ? { jaFeito: true } : {}) });
});

// O Desfazer das edições de card feitas pelo JOE (melhorias-151): uma ou várias (as de um lote).
router.post("/agente/edicoes/desfazer", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const ids = (Array.isArray(req.body?.edicoes) ? req.body.edicoes : []).map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0).slice(0, 50);
  if (!ids.length) { res.status(400).json({ error: "Nada para desfazer." }); return; }
  const quem = { operador: req.user?.name ?? "Usuário", alcance: alcance(req), usuarioId: req.user?.userId ?? null };
  const feitos: string[] = [], erros: string[] = [];
  let status = 200;
  for (const id of ids) {
    const r = await desfazerEdicao(ownerId(req), id, quem);
    if (r.ok) feitos.push(r.texto); else { erros.push(r.erro); status = r.status ?? 400; }
  }
  if (!feitos.length) { res.status(status).json({ error: erros.join(" ") }); return; }
  res.json({ ok: true, desfeitos: feitos.length, texto: feitos.length === 1 ? feitos[0] : `${feitos.length} alterações desfeitas.`, ...(erros.length ? { naoDesfeitos: erros } : {}) });
});

// ── A conversa por voz ao vivo (Gemini Live) ────────────────────────────
// O navegador fala direto com o Google por um token efêmero (a chave nunca sai do servidor); as ferramentas, só de
// leitura, rodam aqui com o alcance de quem fala; o uso volta para a carteira e a tabela por provedor.
type SessaoDeVoz = { oid: number; uid: number | null; origem: "empresa" | "plataforma"; modelo: string; inicio: number; ultimoSinal: number; fim: number; uso: number;
  desativadas: string[]; pendencias: Map<string, number>; falas: { t: number; texto: string }[]; parado?: ReturnType<typeof setTimeout>; encerrar?: string };
const MAX_LIGACOES_POR_EMPRESA = 3;
const SEM_SINAL_MS = 90_000; // sem sinal do navegador por 90 s: a ligação acabou (cobrada até o último sinal)
/** Fecha a ligação e cobra pelo relógio do servidor: do início ao último sinal (+20 s), com teto no tempo do token. */
function finalizarLigacao(id: string, motivo: string) {
  const s0 = sessoesDeVoz.get(id);
  if (!s0) return;
  sessoesDeVoz.delete(id);
  if (s0.parado) clearTimeout(s0.parado);
  const segundos = Math.max(0, (Math.min(s0.ultimoSinal + 20_000, s0.fim) - s0.inicio) / 1000);
  const t = tokensPeloTempo(segundos);
  const total = t.entrada + t.saida;
  const piso = s0.origem === "plataforma" && total < TOKENS_MINIMOS_DA_CONVERSA ? TOKENS_MINIMOS_DA_CONVERSA - total : 0;
  anotarIa({ provedor: "gemini", modelo: s0.modelo, origem: s0.origem, tokens: { entrada: t.entrada + piso, saida: t.saida }, ok: true });
  logger.info({ ownerId: s0.oid, segundos: Math.round(segundos), tokens: total + piso, declarado: s0.uso, motivo }, "[voz ao vivo] ligação encerrada e cobrada pelo relógio do servidor");
}
function sinalDaLigacao(id: string, s0: SessaoDeVoz) {
  s0.ultimoSinal = Math.min(Date.now(), s0.fim);
  if (s0.parado) clearTimeout(s0.parado);
  s0.parado = setTimeout(() => finalizarLigacao(id, "sem sinal"), SEM_SINAL_MS);
  s0.parado.unref?.();
}
/** A franquia acabou no meio da ligação da IA do JOE: a ligação é encerrada. */
async function franquiaAcabou(s0: SessaoDeVoz): Promise<boolean> {
  if (s0.origem !== "plataforma") return false;
  const c = await carteiraDaEmpresa(s0.oid).catch(() => null);
  return !!c && !c.isenta && c.nivel === "esgotado";
}
const GRAVA_NA_VOZ = new Set<string>(NA_VOZ_QUE_GRAVA);
const sessoesDeVoz = new Map<string, SessaoDeVoz>();
const TOKENS_MINIMOS_DA_CONVERSA = 4000; // uma conversa: o mínimo que uma ligação da IA do JOE desconta

router.post("/agente/voz/sessao", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const ia = await iaDoCerebro(req);
  const modelo = (process.env.IA_MODELO_AO_VIVO ?? "").trim() || MODELO_AO_VIVO_PADRAO;
  // O Live é do Gemini: com o Gemini da empresa, vai pela chave dela; com outro cérebro (ou a IA do JOE), pela IA do JOE.
  const daEmpresa = ia.efetivo === "google" && (ia.chaves.gemini ?? "").trim();
  const joe = ia.opcoes.find((o) => o.id === "joe");
  let chave: string, origem: "empresa" | "plataforma", aviso: string | null = null;
  if (daEmpresa) { chave = String(ia.chaves.gemini).trim(); origem = "empresa"; }
  else {
    if (!joe?.escolhivel) { res.status(402).json({ error: `A conversa ao vivo usa o Gemini. ${joe?.detalhe ?? ""} Ou conecte uma chave do Google em Minha IA.`.trim(), caminho: "minha-ia" }); return; }
    chave = chavePrincipalGeminiDaPlataforma() || (process.env.GEMINI_API_KEY ?? "").trim();
    origem = "plataforma";
    if (ia.efetivo && ia.efetivo !== "joe") aviso = `A conversa ao vivo usa o Gemini: com o ${NOME_DO_CEREBRO[ia.efetivo]} escolhido, ela vai pela IA do JOE e desconta da franquia.`;
  }
  if (!chave) { res.status(503).json({ error: "A conversa ao vivo ainda não está configurada no servidor." }); return; }
  // Sessões paralelas: uma por pessoa (a nova encerra a anterior) e no máximo MAX_LIGACOES_POR_EMPRESA na empresa.
  const uidV = req.user?.userId ?? null;
  for (const [sid, s1] of sessoesDeVoz) if (s1.oid === oid && s1.uid === uidV) finalizarLigacao(sid, "nova ligação da mesma pessoa");
  if ([...sessoesDeVoz.values()].filter((s1) => s1.oid === oid && s1.fim > Date.now()).length >= MAX_LIGACOES_POR_EMPRESA) {
    res.status(429).json({ error: `Já há ${MAX_LIGACOES_POR_EMPRESA} ligações ao vivo abertas nesta empresa. Tente de novo quando uma terminar.` }); return;
  }
  // O setup vai TRAVADO no token: monta antes (o JOE, as ferramentas e a voz).
  const alcV = alcance(req);
  const vivoV = await carregarContextoVivo(oid, alcV).then(textoDoContextoVivo).catch(() => "");
  const quemFalaV = [comATela(await quemEstaFalando(req), lerTela(req.body?.tela)), vivoV].filter(Boolean).join("\n\n");
  const desativadasV = await ferramentasForaDoAlcance(req);
  const ferramentasV = FERRAMENTAS.filter((f) => (f.nivel === "leitura" || GRAVA_NA_VOZ.has(f.nome)) && !desativadasV.includes(f.nome))
    .map((f) => {
      const esquema = limparEsquemaGemini(f.parametros) as { properties?: Record<string, unknown> };
      if (!GRAVA_NA_VOZ.has(f.nome)) return { name: f.nome, description: f.descricao, parameters: esquema };
      return { name: f.nome, description: `${f.descricao} GRAVA: pergunte antes e só mande confirmado=true depois que a pessoa disser sim.${REFORCADAS.has(f.nome) ? ' Para apagar, a pessoa precisa dizer "pode apagar".' : ""}`,
        parameters: { ...esquema, properties: { ...(esquema.properties ?? {}), confirmado: { type: "boolean", description: "true só depois que a pessoa disse sim à sua pergunta." } } } };
    });
  const setupV = setupDaConversa({ modelo, voz: (process.env.VOZ_AO_VIVO ?? "").trim() || VOZ_AO_VIVO_PADRAO, instrucao: promptDaVozAoVivo(quemFalaV), ferramentas: ferramentasV });
  // O token: primeiro na v1beta (a da documentação); se o Google recusar o pedido (400/404), tenta a v1alpha. A
  // conexão usa a mesma versão do token. O erro do Google vai para o log (sem a chave) e para a tela, resumido.
  let end = enderecosAoVivo(), token: string | null = null, status = 0, detalhe = "";
  for (const versao of ["v1beta", "v1alpha"] as const) {
    end = enderecosAoVivo(process.env, versao);
    try {
      const r = await fetch(end.token, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": chave }, body: JSON.stringify(corpoDoToken(setupV.setup as Record<string, unknown>)), signal: AbortSignal.timeout(15_000) });
      status = r.status;
      const j = (await r.json().catch(() => null)) as { name?: string; error?: { message?: string; status?: string } } | null;
      if (r.ok && j?.name) { token = j.name; break; }
      detalhe = String(j?.error?.message ?? j?.error?.status ?? "").replace(/AIza[0-9A-Za-z_-]{20,}|AQ\.[A-Za-z0-9._-]{10,}/g, "[chave]").slice(0, 300);
    } catch (e) { status = 0; detalhe = (e as Error)?.name ?? "erro de rede"; }
    req.log?.warn({ versao, status, detalhe }, `[voz ao vivo] o Google não criou o token (${versao}): HTTP ${status} ${detalhe}`);
    if (status !== 400 && status !== 404) break;
  }
  if (!token) {
    const msg = status === 401 || status === 403 ? "O Google recusou a chave para a conversa ao vivo. Confira em Minha IA."
      : status === 429 ? "O Google pediu para esperar (limite). Tente de novo em instantes."
      : `Não consegui abrir a conversa ao vivo com o Google agora (HTTP ${status || "sem resposta"}${detalhe ? `: ${detalhe}` : ""}).`;
    anotarIa({ provedor: "gemini", modelo, origem, ok: false, erro: `Live: HTTP ${status} ${detalhe}` });
    res.status(502).json({ error: msg }); return;
  }
  req.log?.info({ origem, modelo }, "[voz ao vivo] conversa aberta (setup travado no token)");
  const id = randomUUID(), agoraV = Date.now();
  const nova: SessaoDeVoz = { oid, uid: uidV, origem, modelo, inicio: agoraV, ultimoSinal: agoraV, fim: agoraV + MINUTOS_DO_TOKEN * 60_000, uso: 0, desativadas: desativadasV, pendencias: new Map(), falas: [] };
  sessoesDeVoz.set(id, nova);
  sinalDaLigacao(id, nova);
  setTimeout(() => finalizarLigacao(id, "fim do prazo do token"), MINUTOS_DO_TOKEN * 60_000 + 5_000).unref?.();
  if (origem === "plataforma") await contarPerguntaDeIa(oid).catch(() => undefined);
  res.setHeader("Cache-Control", "no-store");
  res.json({ sessao: id, ws: `${end.ws}?access_token=${encodeURIComponent(token)}`, origem, aviso, setup: setupV });
});

// A fala da pessoa (a transcrição do áudio DELA, que o Live devolve à parte da fala do modelo): é a prova do "pode".
router.post("/agente/voz/fala", async (req, res): Promise<void> => {
  const id = String(req.body?.sessao ?? ""), s0 = sessoesDeVoz.get(id);
  if (!s0 || s0.oid !== ownerId(req) || s0.uid !== (req.user?.userId ?? null)) { res.status(404).json({ error: "Conversa encerrada." }); return; }
  const texto = String(req.body?.texto ?? "").trim().slice(0, 500);
  if (texto) { s0.falas.push({ t: Date.now(), texto }); if (s0.falas.length > 30) s0.falas.splice(0, s0.falas.length - 30); }
  sinalDaLigacao(id, s0);
  res.json({ ok: true });
});

router.post("/agente/voz/ferramenta", async (req, res): Promise<void> => {
  const s0 = sessoesDeVoz.get(String(req.body?.sessao ?? ""));
  if (!s0 || s0.oid !== ownerId(req) || s0.uid !== (req.user?.userId ?? null) || s0.fim < Date.now()) { res.status(404).json({ error: "Conversa encerrada." }); return; }
  sinalDaLigacao(String(req.body?.sessao), s0);
  if (await franquiaAcabou(s0)) { res.json({ error: "A franquia de conversas da IA do JOE acabou: a ligação vai ser encerrada.", encerrar: true }); return; }
  const f = acharFerramenta(String(req.body?.nome ?? ""));
  // Na ligação: leitura, e o que grava dentro do CRM com o "pode" falado. O que sai para o cliente é no JOE AI escrito.
  const grava = !!f && GRAVA_NA_VOZ.has(f.nome);
  if (!f || (f.nivel !== "leitura" && !grava) || s0.desativadas.includes(f.nome)) { res.json({ error: "Isso não está disponível na conversa ao vivo." }); return; }
  const recurso = RECURSO_DA_FERRAMENTA[f.nome];
  if (recurso && !(await empresaTemRecurso(s0.oid, recurso).catch(() => false))) { res.json({ error: "O plano desta empresa não inclui isso." }); return; }
  try {
    const args = req.body?.args && typeof req.body.args === "object" ? (req.body.args as Record<string, unknown>) : {};
    if (grava) {
      const { confirmado: _c, ...limpo } = args;
      const resumo = f.resumir ? f.resumir(limpo) : `${f.descricao} (${JSON.stringify(limpo).slice(0, 120)})`;
      const d = decidirNaVoz(s0.pendencias, f.nome, args, Date.now(), s0.falas);
      if (d !== "executar") {
        const reforco = REFORCADAS.has(f.nome) ? ' Para apagar, a pessoa precisa dizer "pode apagar".' : "";
        res.json({ pendente: resumo, result: { precisa_confirmar: true, resumo,
          diga: d === "sem_fala"
            ? `Ainda não fiz: não ouvi a pessoa confirmar. Pergunte de novo: "${resumo}, posso?" e espere ela dizer sim.${reforco}`
            : `Ainda não fiz. Pergunte em uma frase: "${resumo}, posso?" e espere o sim. Com o sim, chame de novo com os mesmos dados e confirmado=true. Com o não, deixe pra lá.${reforco}` } });
        return;
      }
      const saida = await f.executar(s0.oid, limpo, { operador: `${req.user?.name ?? "Usuário"}, por voz`, alcance: alcance(req), usuarioId: req.user?.userId ?? null });
      res.json({ result: saida, ...((saida as { ok?: boolean })?.ok ? { feito: (saida as { mensagem?: string }).mensagem ?? resumo } : {}) });
      return;
    }
    const saida = await f.executar(s0.oid, args, { operador: req.user?.name ?? "Usuário", alcance: alcance(req), usuarioId: req.user?.userId ?? null });
    res.json({ result: saida });
  } catch { res.json({ error: "Não consegui ler isso agora." }); }
});

router.post("/agente/voz/uso", async (req, res): Promise<void> => {
  const id = String(req.body?.sessao ?? ""), s0 = sessoesDeVoz.get(id);
  if (!s0 || s0.oid !== ownerId(req) || s0.uid !== (req.user?.userId ?? null)) { res.status(404).json({ error: "Conversa encerrada." }); return; }
  if (typeof req.body?.erro === "string" && req.body.erro) req.log?.warn({ erro: req.body.erro.slice(0, 300) }, `[voz ao vivo] o Google fechou a conversa: ${req.body.erro.slice(0, 300)}`);
  // O que o navegador declara fica só no log (comparação): a cobrança é pelo relógio do servidor (finalizarLigacao).
  const t = tokensDoUso(req.body);
  s0.uso = t.entrada + t.saida;
  if (req.body?.fim === true) { sinalDaLigacao(id, s0); finalizarLigacao(id, "encerrada pela pessoa"); res.json({ ok: true }); return; }
  sinalDaLigacao(id, s0);
  if (await franquiaAcabou(s0)) { finalizarLigacao(id, "franquia acabou"); res.json({ ok: true, encerrar: "A franquia de conversas da IA do JOE acabou: a ligação foi encerrada. Compre o pacote extra ou conecte a conta de IA da empresa em Minha IA." }); return; }
  res.json({ ok: true });
});

// A análise de um negócio por voz terminou ("Fechar e concluir" na ficha): as
// perguntas do JOE e as respostas da pessoa vão para a timeline do negócio.
router.post("/agente/analise/concluir", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.body?.negocio_id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Qual negócio?" }); return; }
  if (!(await leadDoDono(oid, id, alcance(req)))) { res.status(404).json({ error: "Não achei esse negócio." }); return; }
  const dialogo = dialogoDaAnalise(req.body?.dialogo);
  if (!dialogo.length) { res.json({ ok: true, gravado: false }); return; }
  await db.insert(leadHistoryTable).values({
    ownerId: oid, leadId: id, tipo: "nota", titulo: "Análise com o JOE",
    descricao: notaDaAnalise(dialogo), operador: `Agente JOE (${req.user?.name ?? "Usuário"})`,
  });
  res.json({ ok: true, gravado: true });
});

router.post("/agente/confirmar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { chaves, plataforma, efetivo, propria: propriaC } = await iaDoCerebro(req, req.body?.cerebro);
  if (provedoresDisponiveis(chaves).length === 0) { if (plataforma) res.status(400).json(SEM_CHAVE); else res.status(402).json(SEM_CONTA); return; }

  const pendenciaId = typeof req.body?.pendencia_id === "string" ? req.body.pendencia_id : "";
  if (!pendenciaId) { res.status(400).json({ error: "pendencia_id é obrigatório." }); return; }
  // `aprovado` precisa vir como true explícito. Qualquer outra coisa — ausente,
  // string, null — conta como "não". É a diferença entre uma mensagem sair por
  // um campo malformado e não sair.
  const aprovado = req.body?.aprovado === true;

  const avisos: string[] = [];
  const origemC: { v: "empresa" | "plataforma" | null } = { v: null };
  const r = await responderConfirmacao({
    ownerId: oid, chaves, preferido: preferidoDoCerebro(efetivo, req.body?.provedor),
    operador: req.user?.name ?? "Usuário", alcance: alcance(req), quemFala: comATela(await quemEstaFalando(req), lerTela(req.body?.tela)),
    usuarioId: req.user?.userId ?? null, desativadas: await ferramentasForaDoAlcance(req),
    pendenciaId, aprovado, modo: MODO, avisos, origem: origemC, chaveDaEmpresa: !!efetivo && efetivo !== "joe",
  });
  if (r.estado === "erro") { res.status(400).json({ error: r.texto }); return; }
  if (origemC.v === "plataforma" && propriaC) await contarPerguntaDeIa(oid).catch(() => undefined);
  res.json(avisos.length ? { ...r, avisos } : r);
});

// As ferramentas que dependem de uma tela que esta pessoa não abre — o plano da empresa ou o acesso dela (Equipe
// > acessos): o JOE nem as oferece ao modelo, e a chamada pelo nome é recusada (politica.decidir). Mesma porta das
// rotas: exigeRecurso (o Master Admin passa) e exigeModulo.
const PORTAS_DAS_FERRAMENTAS: { recurso: Recurso; modulo: string; ferramentas: string[] }[] = [
  { recurso: "caixa", modulo: "caixa", ferramentas: ["ler_emails", "ler_email", "enviar_email"] },
  { recurso: "propostas", modulo: "propostas", ferramentas: ["ler_propostas", "criar_proposta"] },
  { recurso: "financeiro", modulo: "financeiro", ferramentas: ["resumo_financeiro"] },
];
async function ferramentasForaDoAlcance(req: Request): Promise<string[]> {
  const fora: string[] = [];
  for (const p of PORTAS_DAS_FERRAMENTAS) {
    const abre = (isAdmin(req) || (await empresaTemRecurso(ownerId(req), p.recurso).catch(() => false))) && (await podeAbrirModulo(req, p.modulo).catch(() => false));
    if (!abre) fora.push(...p.ferramentas);
  }
  return fora;
}

export default router;
