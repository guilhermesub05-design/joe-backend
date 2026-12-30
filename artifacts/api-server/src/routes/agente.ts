import { Router, type IRouter, type Request } from "express";
import { eq, desc } from "drizzle-orm";
import { db, settingsTable, sellersTable, usersTable, leadHistoryTable } from "@workspace/db";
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
import { consumoDoMes } from "./ia-conta";
import { textoDoContextoVivo, comandoDa, pedidoDoComando } from "../lib/agente/contexto-vivo-regras";
import { alcance } from "../lib/alcance";
import type { ModoDeConfirmacao } from "../lib/agente/politica";
import { acharVendedor, focoDoUsuario, descreverQuemFala } from "../lib/agente/identidade";
import { comATela, lerTela } from "../lib/agente/tela"; // melhorias-113: o JOE em toda tela
import { modeloDoCerebro } from "../lib/ia-cerebro-regras"; // melhorias-117: o cérebro escolhido (o Muse)
import { enderecoGemini } from "../lib/gemini-endereco";
import { encaixarContaDaEmpresa } from "../lib/agente/provedores";
import { chaveReservaGeminiDaPlataforma } from "../lib/gemini";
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
    return descreverQuemFala({ nome, papel, foco: focoDoUsuario({ papel, vendedor, visita }) });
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
  const { propria, plataforma, chaves } = await iaDaEmpresa(oid);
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
    const linhas = await consumoDoMes(oid).catch(() => [] as Awaited<ReturnType<typeof consumoDoMes>>);
    const daEmpresa = linhas.filter((l) => l.origem === "empresa");
    res.json({ propria: true, conta: conta ? NOME_DA_CONTA[conta] : null,
      consumo_empresa: { conversas: daEmpresa.reduce((s, l) => s + l.conversas, 0), chamadas: daEmpresa.reduce((s, l) => s + l.chamadas, 0) } });
    return;
  }
  res.json({ propria: false, carteira: carteiraParaTela(await carteiraDaEmpresa(oid)) });
});

router.post("/agente/conversar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { chaves, propria, plataforma } = await iaDaEmpresa(oid);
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
  const r = await conversar({
    ownerId: oid, chaves, preferido: preferidoDoCorpo(req.body?.provedor),
    operador: req.user?.name ?? "Usuário", alcance: alc, quemFala,
    usuarioId: req.user?.userId ?? null, desativadas,
    mensagem, historico, modo: MODO, voz: porVoz, avisos,
  });
  if (r.estado === "erro") { res.status(502).json({ error: r.texto }); return; }
  if (!propria && !automatico) await contarPerguntaDeIa(oid).catch(() => undefined);
  // A fala (o que vai para o alto-falante) vai sempre: curta e sem marcação, também
  // quando a pessoa digitou e está com o som ligado. A resposta inteira fica na tela.
  const corpo = r.estado === "pronto" ? { ...r, fala: falaDoTexto(r.texto) } : r;
  res.json(avisos.length ? { ...corpo, avisos } : corpo);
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
  const { chaves, plataforma } = await iaDaEmpresa(oid);
  if (provedoresDisponiveis(chaves).length === 0) { if (plataforma) res.status(400).json(SEM_CHAVE); else res.status(402).json(SEM_CONTA); return; }

  const pendenciaId = typeof req.body?.pendencia_id === "string" ? req.body.pendencia_id : "";
  if (!pendenciaId) { res.status(400).json({ error: "pendencia_id é obrigatório." }); return; }
  // `aprovado` precisa vir como true explícito. Qualquer outra coisa — ausente,
  // string, null — conta como "não". É a diferença entre uma mensagem sair por
  // um campo malformado e não sair.
  const aprovado = req.body?.aprovado === true;

  const avisos: string[] = [];
  const r = await responderConfirmacao({
    ownerId: oid, chaves, preferido: preferidoDoCorpo(req.body?.provedor),
    operador: req.user?.name ?? "Usuário", alcance: alcance(req), quemFala: comATela(await quemEstaFalando(req), lerTela(req.body?.tela)),
    usuarioId: req.user?.userId ?? null, desativadas: await ferramentasForaDoAlcance(req),
    pendenciaId, aprovado, modo: MODO, avisos,
  });
  if (r.estado === "erro") { res.status(400).json({ error: r.texto }); return; }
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
