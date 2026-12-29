// Motor de execução dos fluxos desenhados no Construtor Visual (Canvas de
// nós/setas). Independente do motor antigo (engine.ts, com IA classificando
// intenção em cima de um estágio fixo) — um funil_lead roda em UM dos dois
// sistemas por vez, nunca nos dois. Ver flow-types.ts pro shape do grafo.
//
// Duas formas de retomar um lead parado:
//  1. Mensagem recebida de verdade no WhatsApp → handleInboundMessage(), via
//     o registro em lib/whatsapp.ts (onInboundText).
//  2. Timeout vencido (nó de mensagem com timeoutSegundos, ou nó `delay`) →
//     processarTimeouts(), rodando num scheduler leve (setInterval), igual ao
//     padrão já usado em engine.ts pra memória temporal do funil antigo.
//
// Início automático: quando chega mensagem de um número que NUNCA entrou em
// nenhum fluxo (sem linha em funil_lead_state), handleInboundMessage() tenta
// iniciar sozinho o fluxo `ativo` mais recente — ver tentarAutoIniciarFluxo().
// Isso vale tanto pra um lead que já existe no Kanban (cria a linha funil_leads
// na hora, sem precisar ter passado pelo motor antigo/"Iniciar funil") quanto
// pra um número NUNCA visto antes — um cliente novo que manda mensagem direto
// no WhatsApp: o lead é criado automaticamente (aparece no Kanban) e o fluxo
// já começa pra ele. O teste manual ("Testar em um lead") segue o mesmo
// caminho — qualquer lead do Kanban serve, não precisa "ser lead do funil".
import { comEmpresa } from "../ia-carteira";
import { eq, and, gte, desc } from "drizzle-orm";
import {
  db,
  pool,
  funilLeadsTable,
  funilFlowsTable,
  funilLeadStateTable,
  funilAprovacoesTable,
  leadsTable,
  boardListsTable,
  meetingsTable,
  notificationsTable,
  settingsTable,
  usersTable,
  type FunilLeadState,
} from "@workspace/db";
import { logger } from "../logger";
import { sendWppText as sendWppTextBruto, sendWppAudio as sendWppAudioBruto, sendWppButtonsOuFallback as sendWppButtonsOuFallbackBruto, sendWppPresence, onInboundText, nomeNaAgendaWpp } from "../whatsapp";
import { comTipoDeEnvio } from "../whatsapp-canal";
import { moverLeadParaLista } from "../kanban";
import { getModel } from "../gemini";
import { isFeatureEnabled } from "../feature-flags";
import { registrarMensagem } from "./engine";
import { esperaResposta } from "./espera-regras";
import { anotarDecisao } from "./decisoes";
import { notificar } from "../push";
import { ehErroDoCanal } from "../whatsapp-canal";
import { bater, falhou } from "../batimentos";
import { estaPausado } from "../pausas";
import { soNoDono } from "../processos";
import { sincronizarReuniao } from "../google-agenda";
import { ErroDaAgenda, barbeirosDe, diasComVaga, gradeDoDia, servicosDaAgenda } from "../barbearia-agenda";
import { msgBarbeiros, msgConfirmado, msgDias, msgHorarios, msgServicos, msgSinal, ateQuando, agoraEmBrasilia as agoraNaBarbearia } from "../barbearia-agenda-regras";
import { marcarComSinal } from "../barbearia-sinal"; // melhorias-105: quem já faltou paga o sinal pelo Pix
import { evaluateJsonLogic, type FlowDefinition, type FlowNode, type ConditionRule, type AiAssistantNode, type ScheduleMeetingNode, type BookingSlotsNode, type AskOrigemNode } from "./flow-types";

// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("agente", () => sendWppTextBruto(...a));
// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppAudio = (...a: Parameters<typeof sendWppAudioBruto>) => comTipoDeEnvio("agente", () => sendWppAudioBruto(...a));
// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppButtonsOuFallback = (...a: Parameters<typeof sendWppButtonsOuFallbackBruto>) => comTipoDeEnvio("agente", () => sendWppButtonsOuFallbackBruto(...a));

// ── Telefone: casar o dígitos do JID recebido com o telefone salvo no lead ──
// BR: remove o "55" de país se sobrar dígito demais, e compara só os últimos
// 11 (DDD + número) — não resolve 100% a ambiguidade do 9º dígito opcional em
// números antigos de 8 dígitos, mas cobre o caso real de longe mais comum.
function normalizarTelefone(v: string): string {
  const digits = v.replace(/\D/g, "");
  const semDDI = digits.length > 11 && digits.startsWith("55") ? digits.slice(2) : digits;
  return semDDI.slice(-11);
}
function mesmoTelefone(a: string | null, b: string): boolean {
  if (!a) return false;
  const na = normalizarTelefone(a);
  const nb = normalizarTelefone(b);
  return na.length >= 8 && na === nb;
}

// ── Interruptor manual da automação (botão "Automação: Ligada/Desligada" na
// aba Funil de Vendas) — reaproveita o campo settings.modules.automacao, que
// já existia (editável em Configurações) mas nunca era checado em lugar
// nenhum. Desligado: o bot não inicia nem continua NENHUM fluxo pra essa
// conta — nem reponde lead parado esperando, nem cria lead novo pra contato
// nunca visto. Não mexe no restante do CRM (inbox, kanban, etc.), só na
// automação do funil. Default ligado (true) — quem nunca tocou no botão não
// percebe diferença nenhuma.
export async function automacaoAtiva(oid: number): Promise<boolean> {
  const [row] = await db
    .select({ v: settingsTable.modulesAutomacao })
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  return row?.v ?? true;
}

/** Issue #38: a franquia de IA acabou no meio da conversa — pausa o agente e passa para atendimento humano. */
export const RECADO_DA_PAUSA = "IA pausada: as conversas de IA do mês acabaram. A conversa passou para atendimento humano.";
async function pausarParaHumano(rt: Runtime): Promise<void> {
  await marcarErro(rt.stateId, RECADO_DA_PAUSA);
  await anotarDecisao(rt.ownerId, { telefone: rt.telefone ?? "", nome: rt.leadNome ?? null, leadId: rt.leadId ?? null, motivo: "ia_sem_franquia" }).catch(() => undefined);
  await notificar({
    empresaId: rt.ownerId, paraDiretoria: true, tipo: "ia_creditos", titulo: "Conversa passou para atendimento humano",
    mensagem: `${rt.leadNome || rt.leadEmpresa || "Um contato"} mandou mensagem e o agente está pausado: as conversas de IA do mês acabaram. Responda pelo WhatsApp; para o agente voltar, compre o pacote extra em Minha IA.`,
    dados: { aba: "minha-ia", pacote: 1 },
  }).catch(() => undefined);
}

interface Runtime {
  stateId: number;
  ownerId: number;
  funilLeadId: number;
  leadId: number;
  telefone: string | null;
  leadNome: string | null;
  leadEmpresa: string | null;
  donoNome: string | null;
  contexto: Record<string, unknown>;
}

// Nome de quem é dono da conta (o vendedor/titular usando o JOE como
// ferramenta) — pra interpolar {{meu_nome}} nas mensagens, já que o app é
// multi-conta e cada vendedor deve aparecer com o próprio nome pro lead, não
// com um nome de bot fixo. Cache simples em memória (nome de usuário muda
// raríssimo) pra não bater no banco a cada mensagem.
const nomeDonoCache = new Map<number, string | null>();
async function buscarNomeDono(ownerId: number): Promise<string | null> {
  if (nomeDonoCache.has(ownerId)) return nomeDonoCache.get(ownerId) ?? null;
  const [row] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, ownerId));
  const nome = row?.name ?? null;
  nomeDonoCache.set(ownerId, nome);
  return nome;
}

// Placeholders {{nome}}/{{empresa}} (do LEAD) e {{meu_nome}} (do vendedor
// dono da conta) — disponíveis em qualquer texto que o motor manda pro lead
// (mensagens, botões, mensagem inicial do Assistente de IA, instruções do
// Assistente de IA, e título/descrição da Agenda).
function interpolarLead(texto: string, rt: Pick<Runtime, "leadNome" | "leadEmpresa" | "donoNome">): string {
  return texto.replace(/\{\{\s*(nome|empresa|meu_nome)\s*\}\}/g, (_m, chave: "nome" | "empresa" | "meu_nome") => {
    if (chave === "nome") return String(rt.leadNome ?? "");
    if (chave === "empresa") return String(rt.leadEmpresa ?? "");
    return String(rt.donoNome ?? "");
  });
}

const MAX_HOPS = 25; // guarda contra loop infinito (condition → condition sem nó de espera no meio)

// Convenção de handle único pro Canvas: TODA saída "sem ramificação real" (só
// existe 1 jeito de sair do nó, ou é a saída "principal" entre outras) usa
// este id fixo — nunca null/undefined. Isso deixa o Canvas simples (todo
// Handle sempre tem um id explícito) e o motor sem 2 formas de representar a
// mesma coisa. Handles especiais reservados: "timeout" (nó de mensagem com
// timeoutSegundos) e "else" (nó condition, quando nenhuma regra bate).
const DEFAULT_HANDLE = "default";

async function marcarErro(stateId: number, mensagem: string): Promise<void> {
  await db.update(funilLeadStateTable).set({ status: "erro", ultimoErro: mensagem, waitingUntil: null }).where(eq(funilLeadStateTable.id, stateId));
  logger.error({ stateId, mensagem }, "[flow-engine] fluxo marcado com erro");
}

async function marcarConcluido(stateId: number): Promise<void> {
  await db.update(funilLeadStateTable).set({ status: "concluido", waitingUntil: null }).where(eq(funilLeadStateTable.id, stateId));
}

async function parkNode(stateId: number, nodeId: string, timeoutSegundos?: number): Promise<void> {
  await db
    .update(funilLeadStateTable)
    .set({
      currentNodeId: nodeId,
      status: "aguardando_resposta",
      waitingUntil: timeoutSegundos ? new Date(Date.now() + timeoutSegundos * 1000) : null,
    })
    .where(eq(funilLeadStateTable.id, stateId));
}

// ── Presença ("digitando...", "gravando áudio...") — efeito humano antes de
// cada envio do bot. Best-effort: se a sessão não estiver conectada ou o
// Baileys recusar, apenas ignora e segue o envio normalmente (nunca trava o
// fluxo por causa disso). Duração proporcional ao tamanho do texto (35ms por
// caractere), entre 0,7s e 4s.
async function simularDigitando(ownerId: number, telefone: string, texto: string): Promise<void> {
  try {
    await sendWppPresence(ownerId, telefone, "composing");
    const ms = Math.min(4000, Math.max(700, texto.length * 35));
    await new Promise((resolve) => setTimeout(resolve, ms));
  } catch {
    /* best-effort — presença é só cosmético */
  }
}
async function simularGravando(ownerId: number, telefone: string, ms = 1800): Promise<void> {
  try {
    await sendWppPresence(ownerId, telefone, "recording");
    await new Promise((resolve) => setTimeout(resolve, ms));
  } catch {
    /* best-effort — presença é só cosmético */
  }
}

async function resolveAudioSource(audioUrl: string): Promise<{ buffer: Buffer; mimetype: string }> {
  const match = /^data:([^;]+);base64,([\s\S]+)$/.exec(audioUrl);
  if (match) return { buffer: Buffer.from(match[2], "base64"), mimetype: match[1] };
  const resp = await fetch(audioUrl);
  if (!resp.ok) throw new Error(`Falha ao baixar áudio do nó (HTTP ${resp.status})`);
  const arrayBuf = await resp.arrayBuffer();
  const mimetype = resp.headers.get("content-type") || "audio/ogg; codecs=opus";
  return { buffer: Buffer.from(arrayBuf), mimetype };
}

function resolveCondicaoVencedora(regras: ConditionRule[], contexto: Record<string, unknown>): string {
  for (const r of regras) {
    if (evaluateJsonLogic(r.expressao, contexto)) return r.handleId;
  }
  return "else";
}

// ── Nó "Assistente de IA" ────────────────────────────────────────────────
// `entradaUsuario === null` = 1ª ativação do nó (sem resposta do lead ainda);
// qualquer outro valor = uma nova mensagem do lead chegou enquanto o nó já
// estava "em loop" conversando. Guarda um histórico curto (contexto.aiHistorico,
// já no formato {role,parts} que o Gemini espera) pra manter continuidade sem
// reconsultar o banco de mensagens a cada turno.
type GeminiHistItem = { role: "user" | "model"; parts: { text: string }[] };

// Se o lead ainda não tem nome cadastrado no CRM, tenta puxar o primeiro nome
// da mensagem que ele acabou de mandar (chamada de IA avulsa, sem entrar no
// histórico da conversa principal). Best-effort: qualquer falha só faz o
// motor seguir sem nome, como já fazia antes — nunca trava o fluxo.
async function tentarExtrairNomeDoLead(texto: string): Promise<string | null> {
  const extrator = getModel({ generationConfig: { temperature: 0, maxOutputTokens: 12 } });
  if (!extrator) return null;
  try {
    const result = await extrator.generateContent(
      `A mensagem abaixo é a resposta de um lead numa conversa de WhatsApp. Se ela contiver o primeiro nome da pessoa, responda SÓ com esse primeiro nome (sem sobrenome, sem pontuação, sem mais nada). Se não houver um nome de pessoa nela, responda SÓ com a palavra NADA.\n\nMensagem: "${texto.replace(/"/g, "'")}"`,
    );
    const bruto = (result.response.text() ?? "").trim();
    const nome = bruto.replace(/[.,!?"'“”]/g, "").split(/\s+/)[0] ?? "";
    if (!nome || /^nada$/i.test(nome) || nome.length < 2 || nome.length > 30) return null;
    return nome.charAt(0).toUpperCase() + nome.slice(1).toLowerCase();
  } catch {
    return null;
  }
}

async function gerarEEnviarRespostaIA(node: AiAssistantNode, rt: Runtime, entradaUsuario: string | null): Promise<void> {
  // A IA do Funil pausada pelo Command Center: o nó espera, sem erro — a
  // conversa fica no WhatsApp para o vendedor, e a próxima mensagem do lead
  // depois da pausa retoma daqui (lib/pausas.ts).
  if (await estaPausado("funil_ia")) {
    logger.info({ stateId: rt.stateId }, "[flow-engine] IA do Funil pausada pela plataforma — o nó de IA espera");
    return;
  }
  // Ainda não sabemos o nome do lead (não veio cadastrado no CRM) e ele acabou
  // de responder algo: tenta extrair o nome da própria resposta antes de
  // montar o prompt, e já grava no cadastro — fica disponível pro {{nome}} em
  // qualquer nó daqui pra frente, neste fluxo e nos próximos.
  if (!rt.leadNome && entradaUsuario) {
    const nomeExtraido = await tentarExtrairNomeDoLead(entradaUsuario);
    if (nomeExtraido) {
      rt.leadNome = nomeExtraido;
      try {
        await db.update(leadsTable).set({ nome: nomeExtraido }).where(and(eq(leadsTable.id, rt.leadId), eq(leadsTable.ownerId, rt.ownerId)));
      } catch (err) {
        logger.error({ err, leadId: rt.leadId }, "[flow-engine] falha ao salvar nome extraído do lead");
      }
    }
  }

  const precisaPerguntarNome = !rt.leadNome;
  let instrucoes = interpolarLead(node.data.instrucoes, rt);
  if (precisaPerguntarNome) {
    instrucoes += `\n\n(Instrução do sistema, não repasse isso pro lead) Você ainda não sabe o nome da pessoa com quem está falando. Logo no início da conversa, cumprimente e pergunte o nome dela de forma natural e simpática, antes de seguir com o restante do assunto.`;
  }
  const model = getModel({ systemInstruction: instrucoes, generationConfig: { temperature: node.data.temperatura ?? 0.7 } });
  if (!model) {
    await marcarErro(rt.stateId, "Nó Assistente de IA sem Gemini configurado — defina GEMINI_API_KEY em Configurações.");
    return;
  }

  const historico = (rt.contexto.aiHistorico as GeminiHistItem[] | undefined) ?? [];
  let textoResposta: string;
  try {
    if (entradaUsuario === null && historico.length === 0) {
      if (node.data.mensagemInicial && node.data.mensagemInicial.trim()) {
        textoResposta = interpolarLead(node.data.mensagemInicial.trim(), rt);
      } else {
        const result = await model.generateContent("Inicie a conversa com o lead seguindo suas instruções.");
        textoResposta = (result.response.text() ?? "").trim();
      }
    } else {
      const chat = model.startChat({ history: historico });
      const result = await chat.sendMessage(entradaUsuario ?? "");
      textoResposta = (result.response.text() ?? "").trim();
    }
  } catch (err) {
    // Issue #38: acabou a franquia de IA — o agente pausa e a conversa passa para um humano (sem mensagem quebrada
    // para o lead); a gestão é avisada com o caminho para o pacote extra.
    if ((err as { iaSemSaldo?: boolean } | null)?.iaSemSaldo) { await pausarParaHumano(rt); return; }
    await marcarErro(rt.stateId, err instanceof Error ? `Falha na IA do nó Assistente: ${err.message}` : "Falha na IA do nó Assistente.");
    return;
  }

  if (!textoResposta) textoResposta = "Desculpe, não consegui gerar uma resposta agora.";

  await simularDigitando(rt.ownerId, rt.telefone!, textoResposta);
  await sendWppText(rt.ownerId, rt.telefone!, textoResposta);
  await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", textoResposta);

  const novoHistorico: GeminiHistItem[] = [...historico];
  if (entradaUsuario !== null) novoHistorico.push({ role: "user", parts: [{ text: entradaUsuario }] });
  novoHistorico.push({ role: "model", parts: [{ text: textoResposta }] });
  rt.contexto = { ...rt.contexto, aiHistorico: novoHistorico.slice(-20) };

  await db.update(funilLeadStateTable).set({ contexto: rt.contexto }).where(eq(funilLeadStateTable.id, rt.stateId));
  await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
}

// ── Criação de compromisso na Agenda — compartilhado pelo nó "Agendar
// Reunião" (data fixa) e pelo nó "Agendamento Interativo" (data escolhida
// pelo lead). Sempre puxa o vendedor responsável do lead do funil. ────────
async function criarCompromisso(
  rt: Runtime,
  opts: { titulo: string; descricao?: string | null; local?: string | null; quando: Date; lembreteMinutos: number },
): Promise<typeof meetingsTable.$inferSelect> {
  const [funilLead] = await db.select().from(funilLeadsTable).where(eq(funilLeadsTable.id, rt.funilLeadId));

  const [meeting] = await db
    .insert(meetingsTable)
    .values({
      ownerId: rt.ownerId,
      leadId: rt.leadId,
      sellerId: funilLead?.assignedSellerId ?? null,
      titulo: opts.titulo,
      descricao: opts.descricao ?? null,
      local: opts.local ?? null,
      scheduledAt: opts.quando,
      reminderMinutes: opts.lembreteMinutos,
    })
    .returning();

  await db.insert(notificationsTable).values({
    ownerId: rt.ownerId,
    sellerId: funilLead?.assignedSellerId ?? null,
    tipo: "reuniao",
    titulo: "Lembrete de reunião",
    mensagem: `${meeting.titulo} — agendada automaticamente pelo fluxo de WhatsApp`,
    meetingId: meeting.id,
    remindAt: new Date(opts.quando.getTime() - opts.lembreteMinutos * 60_000),
  });

  // Na agenda Google do vendedor (se ele conectou), com o Meet e o convite ao cliente; o fluxo não espera.
  void sincronizarReuniao(rt.ownerId, meeting, { criador: null, quer: true, convidar: true }).catch(() => undefined);
  return meeting;
}

// ── Nó "Agendar Reunião" (data fixa: X dias a partir de agora) ───────────
async function agendarReuniao(node: ScheduleMeetingNode, rt: Runtime): Promise<void> {
  const titulo = interpolarLead(node.data.titulo, rt) || "Reunião";
  const descricao = node.data.descricao ? interpolarLead(node.data.descricao, rt) : null;

  const quando = new Date();
  quando.setDate(quando.getDate() + Math.max(0, node.data.diasAPartirDeAgora ?? 0));
  const [hh, mm] = (node.data.horario ?? "09:00").split(":").map((n) => parseInt(n, 10) || 0);
  quando.setHours(hh, mm, 0, 0);

  await criarCompromisso(rt, { titulo, descricao, local: node.data.local || null, quando, lembreteMinutos: node.data.lembreteMinutos ?? 30 });
}

// ── Nó "Agendamento Interativo" ───────────────────────────────────────────
// Mostra pro lead uma lista numerada dos horários realmente livres —
// cruzando o horário de atendimento configurado no nó com o que já está
// ocupado na Agenda — e deixa ele escolher, sem precisar de um humano
// checando a agenda. Serve pra qualquer tipo de comércio: por padrão aceita
// "qualquer horário, todos os dias".
type SlotDisponivel = { n: number; iso: string };

// Limite de segurança: mesmo com "todos os horários" configurado, uma
// mensagem de WhatsApp com centenas de linhas fica ilegível (e o WhatsApp
// pode recusar mensagens gigantes). Combinações razoáveis (ex.: de hora em
// hora, 7 dias pra frente) nunca chegam perto disso — o limite só protege
// configs extremas (ex.: slots de 15 em 15min, 30 dias pra frente, todo
// horário do dia).
const MAX_SLOTS_LISTADOS = 60;

// Compromissos existentes não guardam a própria duração no banco — usa a
// duração configurada no nó como aproximação de quanto cada um "ocupa" pra
// decidir se dois horários se sobrepõem. É uma aproximação razoável: evita
// oferecer um horário colado em cima de outro compromisso já marcado.
function slotConflita(inicio: Date, duracaoMin: number, existentes: { scheduledAt: Date | string; status: string }[]): boolean {
  const fimNovo = inicio.getTime() + duracaoMin * 60_000;
  return existentes.some((m) => {
    if (m.status === "cancelada") return false;
    const inicioExistente = new Date(m.scheduledAt).getTime();
    const fimExistente = inicioExistente + duracaoMin * 60_000;
    return inicio.getTime() < fimExistente && fimNovo > inicioExistente;
  });
}

// Em 2 passos, igual escolher data/hora num Google Meet/Agenda: primeiro o
// lead escolhe o DIA (só os dias que têm pelo menos 1 horário livre entram
// na lista — um "calendário" em formato de lista, já que o WhatsApp não
// renderiza um calendário de verdade), depois escolhe o HORÁRIO daquele dia.
type DiaDisponivel = { n: number; iso: string }; // iso = meia-noite local do dia

async function buscarCompromissosExistentes(ownerId: number): Promise<{ scheduledAt: Date | string; status: string }[]> {
  return db
    .select({ scheduledAt: meetingsTable.scheduledAt, status: meetingsTable.status })
    .from(meetingsTable)
    .where(and(eq(meetingsTable.ownerId, ownerId), gte(meetingsTable.scheduledAt, new Date())));
}

function gerarSlotsParaDia(node: BookingSlotsNode, dia: Date, existentes: { scheduledAt: Date | string; status: string }[]): SlotDisponivel[] {
  const agora = new Date();
  const antecedencia = Math.max(0, node.data.antecedenciaMinMinutos ?? 60);
  const inicioMin = new Date(agora.getTime() + antecedencia * 60_000);
  const duracaoMin = Math.max(15, node.data.duracaoMinutos || 60);
  const [hIni, mIni] = (node.data.horaInicio || "00:00").split(":").map((n) => parseInt(n, 10) || 0);
  const [hFim, mFim] = (node.data.horaFim || "23:59").split(":").map((n) => parseInt(n, 10) || 0);

  const slots: SlotDisponivel[] = [];
  let cursor = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), hIni, mIni, 0, 0);
  const fimDia = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), hFim, mFim, 0, 0);
  while (cursor.getTime() <= fimDia.getTime() && slots.length < MAX_SLOTS_LISTADOS) {
    if (cursor.getTime() >= inicioMin.getTime() && !slotConflita(cursor, duracaoMin, existentes)) {
      slots.push({ n: slots.length + 1, iso: cursor.toISOString() });
    }
    cursor = new Date(cursor.getTime() + duracaoMin * 60_000);
  }
  return slots;
}

// Limite de dias mostrados na lista — 20 dias já cobre folgado qualquer
// diasParaFrente configurado com bom senso (o padrão é 7).
const MAX_DIAS_LISTADOS = 20;

async function gerarDiasComVaga(node: BookingSlotsNode, ownerId: number): Promise<DiaDisponivel[]> {
  const agora = new Date();
  const diasSemana = node.data.diasSemana && node.data.diasSemana.length ? node.data.diasSemana : [0, 1, 2, 3, 4, 5, 6];
  const diasParaFrente = Math.max(1, node.data.diasParaFrente ?? 7);
  const existentes = await buscarCompromissosExistentes(ownerId);

  const dias: DiaDisponivel[] = [];
  for (let d = 0; d < diasParaFrente && dias.length < MAX_DIAS_LISTADOS; d++) {
    const dia = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + d);
    if (!diasSemana.includes(dia.getDay())) continue;
    if (gerarSlotsParaDia(node, dia, existentes).length > 0) {
      dias.push({ n: dias.length + 1, iso: dia.toISOString() });
    }
  }
  return dias;
}

const DIAS_SEMANA_ABREV = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function formatarDia(iso: string): string {
  const d = new Date(iso);
  return `${DIAS_SEMANA_ABREV[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function formatarHorario(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function formatarSlot(iso: string): string {
  return `${formatarDia(iso)} às ${formatarHorario(iso)}`;
}

function montarMensagemDeDias(node: BookingSlotsNode, dias: DiaDisponivel[]): string {
  const intro = node.data.mensagemIntro?.trim() || "📅 Vamos marcar! Escolha o dia que você prefere — responda com o número:";
  const linhas = dias.map((d) => `${d.n}) ${formatarDia(d.iso)}`);
  return `${intro}\n\n${linhas.join("\n")}`;
}

function montarMensagemDeHorarios(diaIso: string, horarios: SlotDisponivel[]): string {
  const linhas = horarios.map((s) => `${s.n}) ${formatarHorario(s.iso)}`);
  return `Horários livres pra ${formatarDia(diaIso)} — responda com o número (ou 0 pra ver outros dias):\n\n${linhas.join("\n")}`;
}

// Resposta do lead ao nó "Agendamento Interativo" — 2 fases guardadas em
// contexto.bookingFase ("dia" → "horario"). Revalida a disponibilidade na
// hora de confirmar, mesmo já tendo checado antes: evita dois leads
// roubando o mesmo horário entre o envio da lista e a resposta.
async function processarRespostaAgendamento(node: BookingSlotsNode, rt: Runtime, texto: string, flow: FlowDefinition): Promise<void> {
  const salvarContexto = async (patch: Record<string, unknown>) => {
    rt.contexto = { ...rt.contexto, ...patch };
    await db.update(funilLeadStateTable).set({ contexto: rt.contexto }).where(eq(funilLeadStateTable.id, rt.stateId));
  };
  const avisar = async (msg: string) => {
    await simularDigitando(rt.ownerId, rt.telefone!, msg);
    await sendWppText(rt.ownerId, rt.telefone!, msg);
    await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", msg);
  };

  const fase = (rt.contexto.bookingFase as string | undefined) ?? "dia";
  const numero = parseInt(texto.trim(), 10);

  if (fase === "dia") {
    const dias = (rt.contexto.bookingDias as DiaDisponivel[] | undefined) ?? [];
    const diaEscolhido = Number.isNaN(numero) ? undefined : dias.find((d) => d.n === numero);
    if (!diaEscolhido) {
      await avisar("Não entendi — responda só com o número do dia que você quer, da lista que te mandei.");
      return; // fica esperando, lead tenta de novo
    }

    const existentes = await buscarCompromissosExistentes(rt.ownerId);
    const horarios = gerarSlotsParaDia(node, new Date(diaEscolhido.iso), existentes);
    if (horarios.length === 0) {
      // Vaga sumiu entre a lista de dias e agora — pede pra escolher outro dia.
      await avisar("Esse dia acabou de ficar sem horários livres 😕 Escolha outro dia da lista, por favor.");
      return;
    }

    await avisar(montarMensagemDeHorarios(diaEscolhido.iso, horarios));
    await salvarContexto({ bookingFase: "horario", bookingHorarios: horarios, bookingDiaEscolhido: diaEscolhido.iso });
    return; // fica esperando o horário
  }

  // fase === "horario"
  if (texto.trim() === "0") {
    const dias = (rt.contexto.bookingDias as DiaDisponivel[] | undefined) ?? [];
    await avisar(montarMensagemDeDias(node, dias));
    await salvarContexto({ bookingFase: "dia" });
    return;
  }

  const horarios = (rt.contexto.bookingHorarios as SlotDisponivel[] | undefined) ?? [];
  const escolhido = Number.isNaN(numero) ? undefined : horarios.find((s) => s.n === numero);
  if (!escolhido) {
    await avisar("Não entendi — responda com o número do horário, ou 0 pra ver outros dias.");
    return;
  }

  const quando = new Date(escolhido.iso);
  const duracaoMin = Math.max(15, node.data.duracaoMinutos || 60);
  const existentes = await buscarCompromissosExistentes(rt.ownerId);
  if (slotConflita(quando, duracaoMin, existentes)) {
    await avisar("Esse horário acabou de ser preenchido 😕 Escolha outro número da lista, por favor.");
    return;
  }

  const titulo = interpolarLead(node.data.titulo, rt) || "Reunião";
  const descricao = node.data.descricao ? interpolarLead(node.data.descricao, rt) : null;
  await criarCompromisso(rt, { titulo, descricao, local: node.data.local || null, quando, lembreteMinutos: node.data.lembreteMinutos ?? 30 });

  await avisar(`Prontinho! ✅ Marcado pra ${formatarSlot(escolhido.iso)}.`);
  await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, 0);
}

// ── "Agendamento Interativo" no modo Barbearia (melhorias-98) ─────────────
// Serviço → barbeiro → dia → horário, com 0 para voltar um passo (com um barbeiro
// só, ele não pergunta "com quem"). Os horários são os livres na cadeira de cada
// barbeiro — o turno, o almoço e o que já está marcado — e o horário marcado entra
// na agenda da barbearia e na Agenda do JOE (lib/barbearia-agenda.ts, que trava a
// cadeira e confere de novo: dois clientes nunca ficam com o mesmo horário).
type BrbServico = { n: number; id: number; nome: string; preco: number; minutos: number };
type BrbBarbeiro = { n: number; id: number; nome: string; especialidade: string };

async function brbFalar(rt: Runtime, msg: string): Promise<void> {
  await simularDigitando(rt.ownerId, rt.telefone!, msg);
  await sendWppText(rt.ownerId, rt.telefone!, msg);
  await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", msg);
}
async function brbGuardar(rt: Runtime, patch: Record<string, unknown>): Promise<void> {
  rt.contexto = { ...rt.contexto, ...patch };
  await db.update(funilLeadStateTable).set({ contexto: rt.contexto }).where(eq(funilLeadStateTable.id, rt.stateId));
}

/** A lista de serviços. Sem serviço com preço ou sem barbeiro, devolve false (o fluxo segue pela saída "sem vaga"). */
async function brbMostrarServicos(node: BookingSlotsNode, rt: Runtime): Promise<boolean> {
  const [servicos, barbeiros] = await Promise.all([servicosDaAgenda(rt.ownerId), barbeirosDe(rt.ownerId)]);
  if (!servicos.length || !barbeiros.length) return false;
  const itens: BrbServico[] = servicos.slice(0, 30).map((s, i) => ({ n: i + 1, id: s.id, nome: s.nome, preco: s.preco, minutos: s.minutos }));
  await brbFalar(rt, msgServicos(node.data.mensagemIntro ? interpolarLead(node.data.mensagemIntro, rt) : "", itens));
  await brbGuardar(rt, { brbFase: "servico", brbServicos: itens });
  return true;
}

async function brbMostrarDias(node: BookingSlotsNode, rt: Runtime, servico: BrbServico, barbeiro: BrbBarbeiro, unico: boolean): Promise<void> {
  const dias = await diasComVaga(rt.ownerId, barbeiro.id, servico.id, Math.min(MAX_DIAS_LISTADOS, Math.max(1, node.data.diasParaFrente ?? 7)));
  if (!dias.length) {
    await brbFalar(rt, unico
      ? `${barbeiro.nome} não tem horário livre para ${servico.nome} nos próximos dias 😕 Escolha outro serviço (o número), por favor.`
      : `${barbeiro.nome} não tem horário livre para ${servico.nome} nos próximos dias 😕 Escolha outro barbeiro (o número), ou 0 para trocar o serviço.`);
    await brbGuardar(rt, { brbFase: unico ? "servico" : "barbeiro" }); // volta para a pergunta anterior (as listas ficam no contexto)
    return;
  }
  const itens = dias.map((data, i) => ({ n: i + 1, data }));
  await brbFalar(rt, msgDias(barbeiro.nome, itens, unico ? "trocar o serviço" : "trocar de barbeiro"));
  await brbGuardar(rt, { brbFase: "dia", brbServico: servico, brbBarbeiro: barbeiro, brbUnico: unico, brbDias: itens });
}

/** Depois do serviço: com quem (ou direto aos dias, se a barbearia tem um barbeiro só). False = não há barbeiro. */
async function brbMostrarBarbeiros(node: BookingSlotsNode, rt: Runtime, servico: BrbServico): Promise<boolean> {
  const lista = await barbeirosDe(rt.ownerId);
  if (!lista.length) return false;
  const itens: BrbBarbeiro[] = lista.slice(0, 30).map((b, i) => ({ n: i + 1, id: b.id, nome: b.barbeiro.nome, especialidade: b.barbeiro.especialidade }));
  if (itens.length === 1) { await brbMostrarDias(node, rt, servico, itens[0]!, true); return true; }
  await brbFalar(rt, msgBarbeiros(servico.nome, itens));
  await brbGuardar(rt, { brbFase: "barbeiro", brbServico: servico, brbBarbeiros: itens });
  return true;
}

async function processarRespostaBarbearia(node: BookingSlotsNode, rt: Runtime, texto: string, flow: FlowDefinition): Promise<void> {
  const ctx = rt.contexto;
  const fase = (ctx.brbFase as string | undefined) ?? "servico";
  const t = texto.trim();
  const n = /^\d{1,3}$/.test(t) ? Number(t) : NaN;
  const servico = ctx.brbServico as BrbServico | undefined;
  const barbeiro = ctx.brbBarbeiro as BrbBarbeiro | undefined;
  const recomecar = async () => { if (!(await brbMostrarServicos(node, rt))) await advanceChain(rt, flow, node.id, "sem_vaga", 0); };
  try {
    if (fase === "servico") {
      const s = ((ctx.brbServicos as BrbServico[] | undefined) ?? []).find((i) => i.n === n);
      if (!s) { await brbFalar(rt, "Não entendi — responda só com o número do serviço, da lista que te mandei."); return; }
      if (!(await brbMostrarBarbeiros(node, rt, s))) await advanceChain(rt, flow, node.id, "sem_vaga", 0);
      return;
    }
    if (fase === "barbeiro") {
      if (t === "0" || !servico) { await recomecar(); return; }
      const b = ((ctx.brbBarbeiros as BrbBarbeiro[] | undefined) ?? []).find((i) => i.n === n);
      if (!b) { await brbFalar(rt, "Não entendi — responda com o número do barbeiro, ou 0 para trocar o serviço."); return; }
      await brbMostrarDias(node, rt, servico, b, false);
      return;
    }
    if (!servico || !barbeiro) { await recomecar(); return; }
    if (fase === "dia") {
      if (t === "0") {
        if (ctx.brbUnico === true) await recomecar();
        else if (!(await brbMostrarBarbeiros(node, rt, servico))) await advanceChain(rt, flow, node.id, "sem_vaga", 0);
        return;
      }
      const d = ((ctx.brbDias as { n: number; data: string }[] | undefined) ?? []).find((i) => i.n === n);
      if (!d) { await brbFalar(rt, "Não entendi — responda só com o número do dia, da lista que te mandei."); return; }
      const g = await gradeDoDia(rt.ownerId, barbeiro.id, servico.id, d.data);
      const livres = g.horarios.filter((h) => h.livre).slice(0, MAX_SLOTS_LISTADOS).map((h, i) => ({ n: i + 1, inicio: h.inicio }));
      if (!livres.length) { await brbFalar(rt, "Esse dia acabou de ficar sem horários livres 😕 Escolha outro dia da lista, por favor."); return; }
      await brbFalar(rt, msgHorarios(barbeiro.nome, d.data, livres));
      await brbGuardar(rt, { brbFase: "horario", brbData: d.data, brbHorarios: livres });
      return;
    }
    // fase === "horario"
    if (t === "0") { await brbMostrarDias(node, rt, servico, barbeiro, ctx.brbUnico === true); return; }
    const h = ((ctx.brbHorarios as { n: number; inicio: number }[] | undefined) ?? []).find((i) => i.n === n);
    const data = ctx.brbData as string | undefined;
    if (!h || !data) { await brbFalar(rt, "Não entendi — responda com o número do horário, ou 0 para ver outros dias."); return; }
    let sinal: Awaited<ReturnType<typeof marcarComSinal>>["sinal"] = null;
    try {
      sinal = (await marcarComSinal(rt.ownerId, {
        barbeiroId: barbeiro.id, servicoId: servico.id, data, inicio: h.inicio, cliente: rt.leadNome?.trim() || "Cliente do WhatsApp",
        telefone: rt.telefone, leadId: rt.leadId, origem: "whatsapp", quem: "WhatsApp",
      })).sinal;
    } catch (err) {
      if (err instanceof ErroDaAgenda && err.status === 409 && /preenchido|grade/.test(err.message)) {
        await brbFalar(rt, "Esse horário acabou de ser preenchido 😕 Escolha outro número da lista, ou 0 para ver outros dias.");
        return;
      }
      if (err instanceof ErroDaAgenda && err.status !== 404) {
        // melhorias-105: o Pix do sinal não saiu (o Asaas da barbearia): o horário não ficou marcado.
        await brbFalar(rt, "Não consegui garantir esse horário agora 😕 Responda o número do horário de novo em instantes, ou 0 para ver outros dias.");
        return;
      }
      throw err;
    }
    if (sinal && sinal.payload) {
      await brbFalar(rt, msgSinal(servico.nome, barbeiro.nome, data, h.inicio, sinal.valor_centavos, ateQuando(sinal.prazo, agoraNaBarbearia().data)));
      await brbFalar(rt, sinal.payload);
    } else {
      await brbFalar(rt, msgConfirmado(servico.nome, barbeiro.nome, data, h.inicio));
    }
    await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, 0);
  } catch (err) {
    // O serviço ou o barbeiro saiu da barbearia no meio da conversa: começa de novo pelos serviços.
    if (err instanceof ErroDaAgenda && err.status === 404) {
      await brbFalar(rt, "Essa opção acabou de sair da agenda 😕 Vamos de novo:");
      await recomecar();
      return;
    }
    throw err;
  }
}

// ── Núcleo: executa 1 nó e, se ele não precisa esperar nada, encadeia pro
// próximo automaticamente (recursivo, limitado por MAX_HOPS). ──────────────
// ── Rastro de nós visitados na execução atual — guardado dentro do próprio
// contexto (sem migração nova), como uma lista {nodeId, tipo, em}. É a fonte
// do funil de conversão do Painel de Controle: "quantos leads chegaram até
// aqui" é, pra cada nó, quantos estados têm esse nodeId no histórico. Reseta
// a cada reinício do fluxo (mesma hora em que contexto reseta em
// iniciarFluxo) — o funil reflete sempre a última rodada de cada lead.
async function registrarEntradaNode(rt: Runtime, node: FlowNode): Promise<void> {
  const historico = Array.isArray(rt.contexto._historicoNodes) ? (rt.contexto._historicoNodes as unknown[]) : [];
  const entrada = { nodeId: node.id, tipo: node.type, em: new Date().toISOString() };
  rt.contexto = { ...rt.contexto, _historicoNodes: [...historico, entrada].slice(-200) };
  await db.update(funilLeadStateTable).set({ contexto: rt.contexto }).where(eq(funilLeadStateTable.id, rt.stateId));
}

// ── Nó "Perguntar Origem": casa a resposta com o número ou o texto de uma
// das opções configuradas e grava em funil_leads.origem — não há branch por
// opção (sempre segue pela saída padrão depois), por isso tratado à parte do
// resolverHandleDaResposta genérico, igual ao bookingSlots.
async function processarRespostaOrigem(node: AskOrigemNode, rt: Runtime, texto: string, flow: FlowDefinition): Promise<void> {
  const opcoes = node.data.opcoes ?? [];
  const textoNorm = texto.trim().toLowerCase();
  const porNumero = parseInt(texto.trim(), 10);
  let escolhida: string | undefined;
  if (!Number.isNaN(porNumero) && porNumero >= 1 && porNumero <= opcoes.length) {
    escolhida = opcoes[porNumero - 1];
  } else {
    escolhida = opcoes.find((o) => o.trim().toLowerCase() === textoNorm);
  }

  if (!escolhida) {
    const msg = "Não entendi — responda só com o número de uma das opções que te mandei.";
    await simularDigitando(rt.ownerId, rt.telefone!, msg);
    await sendWppText(rt.ownerId, rt.telefone!, msg);
    await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", msg);
    return; // fica esperando, lead tenta de novo
  }

  await db.update(funilLeadsTable).set({ origem: escolhida }).where(eq(funilLeadsTable.id, rt.funilLeadId));
  await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, 0);
}

async function runNode(node: FlowNode, rt: Runtime, flow: FlowDefinition, hops: number): Promise<void> {
  if (hops > MAX_HOPS) {
    await marcarErro(rt.stateId, "Loop detectado no fluxo (limite de saltos sem espera excedido) — revise as setas de condição.");
    return;
  }

  await registrarEntradaNode(rt, node);

  if ((node.type === "sendText" || node.type === "sendButtons" || node.type === "sendAudio" || node.type === "aiAssistant" || node.type === "bookingSlots" || node.type === "askOrigem") && !rt.telefone) {
    await marcarErro(rt.stateId, "Lead sem telefone cadastrado — não é possível enviar mensagem no WhatsApp.");
    return;
  }

  switch (node.type) {
    case "trigger": {
      await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, hops + 1);
      return;
    }
    case "sendText": {
      const texto = interpolarLead(node.data.texto, rt);
      await simularDigitando(rt.ownerId, rt.telefone!, texto);
      await sendWppText(rt.ownerId, rt.telefone!, texto);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", texto);
      if (esperaResposta(node, flow)) {
        await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
        return;
      }
      // melhorias-96: "seguir direto" — o próximo bloco sai em seguida, sem esperar o lead responder.
      await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, hops + 1);
      return;
    }
    case "sendButtons": {
      const textoBase = interpolarLead(node.data.texto, rt);
      const opcoesTexto = node.data.opcoes.map((o, i) => `${i + 1}. ${o.label}`).join("\n");
      const textoCompleto = opcoesTexto ? `${textoBase}\n\n${opcoesTexto}` : textoBase;
      await simularDigitando(rt.ownerId, rt.telefone!, textoCompleto);
      await sendWppButtonsOuFallback(rt.ownerId, rt.telefone!, textoBase, node.data.opcoes, textoCompleto);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", textoCompleto);
      await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
      return;
    }
    case "sendAudio": {
      const { buffer, mimetype } = await resolveAudioSource(node.data.audioUrl);
      await simularGravando(rt.ownerId, rt.telefone!);
      await sendWppAudio(rt.ownerId, rt.telefone!, buffer, mimetype);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "voz", "[áudio do fluxo]", node.data.audioUrl);
      if (esperaResposta(node, flow)) {
        await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
        return;
      }
      await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, hops + 1); // melhorias-96: seguir direto
      return;
    }
    case "condition": {
      const handle = resolveCondicaoVencedora(node.data.regras, rt.contexto);
      await advanceChain(rt, flow, node.id, handle, hops + 1);
      return;
    }
    case "delay": {
      await db
        .update(funilLeadStateTable)
        .set({ currentNodeId: node.id, status: "aguardando_tempo", waitingUntil: new Date(Date.now() + node.data.segundos * 1000) })
        .where(eq(funilLeadStateTable.id, rt.stateId));
      return;
    }
    case "moveKanban": {
      await moverLeadParaLista(rt.ownerId, rt.leadId, node.data.listId);
      await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, hops + 1);
      return;
    }
    case "aiAssistant": {
      await gerarEEnviarRespostaIA(node, rt, null);
      return;
    }
    case "scheduleMeeting": {
      await agendarReuniao(node, rt);
      await advanceChain(rt, flow, node.id, DEFAULT_HANDLE, hops + 1);
      return;
    }
    case "bookingSlots": {
      if (node.data.modo === "barbearia") {
        if (!(await brbMostrarServicos(node, rt))) { await advanceChain(rt, flow, node.id, "sem_vaga", hops + 1); return; }
        await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
        return;
      }
      const dias = await gerarDiasComVaga(node, rt.ownerId);
      if (dias.length === 0) {
        await advanceChain(rt, flow, node.id, "sem_vaga", hops + 1);
        return;
      }
      const texto = montarMensagemDeDias(node, dias);
      await simularDigitando(rt.ownerId, rt.telefone!, texto);
      await sendWppText(rt.ownerId, rt.telefone!, texto);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", texto);
      rt.contexto = { ...rt.contexto, bookingFase: "dia", bookingDias: dias };
      await db.update(funilLeadStateTable).set({ contexto: rt.contexto }).where(eq(funilLeadStateTable.id, rt.stateId));
      await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
      return;
    }
    case "askOrigem": {
      const textoBase = interpolarLead(node.data.texto, rt);
      const opcoes = node.data.opcoes ?? [];
      const opcoesTexto = opcoes.map((label, i) => `${i + 1}. ${label}`).join("\n");
      const textoCompleto = opcoesTexto ? `${textoBase}\n\n${opcoesTexto}` : textoBase;
      await simularDigitando(rt.ownerId, rt.telefone!, textoCompleto);
      await sendWppButtonsOuFallback(rt.ownerId, rt.telefone!, textoBase, opcoes.map((label, i) => ({ id: "op" + i, label })), textoCompleto);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", textoCompleto);
      await parkNode(rt.stateId, node.id, node.data.timeoutSegundos);
      return;
    }
  }
}

async function advanceChain(rt: Runtime, flow: FlowDefinition, fromNodeId: string, sourceHandle: string, hops: number): Promise<void> {
  const edge = flow.edges.find((e) => e.source === fromNodeId && (e.sourceHandle ?? DEFAULT_HANDLE) === sourceHandle);
  if (!edge) {
    await marcarConcluido(rt.stateId);
    return;
  }
  const next = flow.nodes.find((n) => n.id === edge.target);
  if (!next) {
    await marcarErro(rt.stateId, `Nó de destino "${edge.target}" não existe mais no fluxo.`);
    return;
  }
  await runNode(next, rt, flow, hops);
}

// `ownerId` é obrigatório de propósito: sem ele, esta função carregava o fluxo
// de qualquer empresa por id, e era o segundo degrau do furo que a rota
// /funil/flows/:id/iniciar abria. A rota agora confere a posse antes de
// chamar; isto aqui é a rede embaixo — se um dia outra rota esquecer, o motor
// não executa o fluxo de estranho. Os três chamadores já tinham o dono em
// mãos, então o parâmetro não custou nada.
async function loadFlow(flowId: number, ownerId: number): Promise<FlowDefinition | null> {
  const [row] = await db
    .select()
    .from(funilFlowsTable)
    .where(and(eq(funilFlowsTable.id, flowId), eq(funilFlowsTable.ownerId, ownerId)));
  if (!row) return null;
  return row.definicao as FlowDefinition;
}

// ── Entrada: inicia (ou reinicia) um lead do funil num fluxo, a partir do
// nó `trigger`. Chamado pela rota POST /funil/flows/:id/iniciar. ───────────
export async function iniciarFluxo(oid: number, funilLeadId: number, flowId: number): Promise<FunilLeadState> {
  const flow = await loadFlow(flowId, oid);
  if (!flow) throw new Error("Fluxo não encontrado.");
  const triggerNode = flow.nodes.find((n) => n.type === "trigger");
  if (!triggerNode) throw new Error("Fluxo sem nó de início (trigger) — desenhe um no canvas antes de iniciar.");

  const [funilLead] = await db.select().from(funilLeadsTable).where(and(eq(funilLeadsTable.id, funilLeadId), eq(funilLeadsTable.ownerId, oid)));
  if (!funilLead) throw new Error("Lead do funil não encontrado.");

  const [existente] = await db.select().from(funilLeadStateTable).where(eq(funilLeadStateTable.funilLeadId, funilLeadId));
  let stateRow: FunilLeadState;
  if (existente) {
    [stateRow] = await db
      .update(funilLeadStateTable)
      .set({ flowId, currentNodeId: triggerNode.id, status: "ativo", contexto: {}, waitingUntil: null, ultimoErro: null })
      .where(eq(funilLeadStateTable.id, existente.id))
      .returning();
  } else {
    [stateRow] = await db
      .insert(funilLeadStateTable)
      .values({ ownerId: oid, funilLeadId, flowId, currentNodeId: triggerNode.id, status: "ativo", contexto: {} })
      .returning();
  }

  const [lead] = await db
    .select({ telefone: leadsTable.telefone, nome: leadsTable.nome, empresa: leadsTable.empresa })
    .from(leadsTable)
    .where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, oid)));
  const rt: Runtime = {
    stateId: stateRow.id,
    ownerId: oid,
    funilLeadId,
    leadId: funilLead.leadId,
    telefone: lead?.telefone ?? null,
    leadNome: lead?.nome ?? null,
    leadEmpresa: lead?.empresa ?? null,
    donoNome: await buscarNomeDono(oid),
    contexto: {},
  };
  await runNode(triggerNode, rt, flow, 0);
  return stateRow;
}

// ── Resposta recebida do lead: casa com o nó atual e decide o próximo passo.
// sendButtons: casa o texto com o label da opção ou com o número dela ("1",
// "2"...); NO_MATCH deixa o lead parado no mesmo nó pra tentar de novo, em vez
// de seguir por um branch errado. aiAssistant: avalia as `regras` do nó contra
// o contexto (igual ao nó `condition`); sem match, AI_CONTINUE sinaliza pra
// gerar mais uma resposta da IA e continuar no mesmo nó (conversa em loop). ──
const AI_CONTINUE = "AI_CONTINUE" as const;

function resolverHandleDaResposta(
  node: FlowNode,
  textoNormalizado: string,
  contexto: Record<string, unknown>,
): string | "NO_MATCH" | typeof AI_CONTINUE {
  if (node.type === "sendButtons") {
    const porLabel = node.data.opcoes.findIndex((o) => o.label.trim().toLowerCase() === textoNormalizado);
    if (porLabel >= 0) return node.data.opcoes[porLabel].id;
    const porNumero = parseInt(textoNormalizado, 10);
    if (!Number.isNaN(porNumero) && porNumero >= 1 && porNumero <= node.data.opcoes.length) {
      return node.data.opcoes[porNumero - 1].id;
    }
    return "NO_MATCH";
  }
  if (node.type === "aiAssistant") {
    for (const r of node.data.regras ?? []) {
      if (evaluateJsonLogic(r.expressao, contexto)) return r.handleId;
    }
    return AI_CONTINUE; // nenhuma regra bateu — o assistente continua conversando
  }
  return DEFAULT_HANDLE; // sendText/sendAudio: edge padrão
}

// ── Garante uma linha em funil_leads pro lead informado — cria uma linha
// "vazia" (mesmos defaults do schema: canal texto, estágio tofu_novo, sem
// disparar NENHUMA mensagem do motor antigo) se ainda não existir. Com isso,
// qualquer lead do Kanban pode ser usado no Construtor Visual (testar ou
// auto-iniciar) mesmo sem nunca ter passado pelo botão "Iniciar funil" do
// motor antigo — os dois sistemas continuam independentes, isso só evita que
// o lead precise "existir duas vezes" pra funcionar num dos dois.
export async function garantirFunilLead(oid: number, leadId: number): Promise<number> {
  // O lead tem de ser DESTA empresa. Sem esta conferência, POST
  // /funil/flows/:id/iniciar com o id de um lead de outro cliente criava a
  // linha no funil de quem pediu — e a lista do funil mostrava o nome, a
  // empresa e o telefone do lead alheio (auditoria de outubro/2026).
  const [lead] = await db.select({ id: leadsTable.id }).from(leadsTable)
    .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid))).limit(1);
  if (!lead) throw new Error("Lead não encontrado nesta empresa.");
  const [existente] = await db
    .select({ id: funilLeadsTable.id })
    .from(funilLeadsTable)
    .where(and(eq(funilLeadsTable.leadId, leadId), eq(funilLeadsTable.ownerId, oid)));
  if (existente) return existente.id;

  const [criado] = await db.insert(funilLeadsTable).values({ ownerId: oid, leadId }).returning({ id: funilLeadsTable.id });
  return criado.id;
}

// ── Acha o fluxo `ativo` mais recente — de um dono específico, ou (sem
// ownerId) o mais recente entre TODOS os donos. Usado no início automático:
// pra um número que já é lead de alguém, procura só o fluxo desse dono; pra
// um número nunca visto, não tem dono ainda pra procurar, então usa o dono
// de quem quer que tenha o fluxo ativo mais recente — é o único jeito de
// decidir isso, já que a conexão de WhatsApp é uma só pra conta inteira.
async function encontrarFlowAtivoMaisRecente(ownerIdFiltro?: number): Promise<{ id: number; ownerId: number; nome: string } | undefined> {
  const [flow] = await db
    .select({ id: funilFlowsTable.id, ownerId: funilFlowsTable.ownerId, nome: funilFlowsTable.nome })
    .from(funilFlowsTable)
    .where(ownerIdFiltro != null ? and(eq(funilFlowsTable.ownerId, ownerIdFiltro), eq(funilFlowsTable.ativo, true)) : eq(funilFlowsTable.ativo, true))
    .orderBy(desc(funilFlowsTable.updatedAt))
    .limit(1);
  return flow;
}

// ── Nome do perfil do WhatsApp ─────────────────────────────────────────────
//
// O pushName é o nome que a própria pessoa cadastrou no WhatsApp dela. Chega
// junto com a primeira mensagem, sem custo e sem precisar perguntar. Só que é
// texto livre: vem emoji puro, vem o próprio telefone, vem "Promoções Loja X".
// Por isso nada entra no CRM sem passar por aqui.
const NOMES_GENERICOS = new Set([
  "novo contato", "contato", "cliente", "whatsapp", "grupo", "canal", "usuario", "usuário",
]);

function nomeDePerfilUtilizavel(bruto?: string | null): string | null {
  const n = (bruto ?? "").trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 60) return null;
  if (!/\p{L}/u.test(n)) return null;                       // só emoji/símbolo
  if (/^\+?[\d\s().-]{6,}$/.test(n)) return null;            // é um telefone
  if (NOMES_GENERICOS.has(n.toLowerCase())) return null;
  return n;
}

// Só sobrescrevemos o nome do lead quando o que está lá não é um nome de
// verdade. Se o vendedor digitou, ou se o nó de IA já perguntou e a pessoa
// respondeu, aquilo vale mais que o perfil do WhatsApp — que muita gente
// deixa como apelido ou nome da empresa.
function nomeEhPlaceholder(atual?: string | null): boolean {
  const n = (atual ?? "").trim();
  return n.length === 0 || /^\+?\d/.test(n) || NOMES_GENERICOS.has(n.toLowerCase());
}

// Grava o nome do perfil no lead — só quando o que está lá não é nome de
// verdade. Lê o nome atual do banco quando o chamador não tem: é uma consulta
// por chave primária, e errar aqui significa apagar o nome que o vendedor
// digitou à mão, o que é bem pior que uma consulta a mais.
async function adotarNomeDoPerfil(
  ownerId: number,
  leadId: number,
  nomeConhecido: string | null,
  pushName?: string,
  telefoneDigits?: string,
): Promise<void> {
  // O nome que VOCÊ salvou na agenda do WhatsApp ganha do nome que a pessoa
  // pôs no perfil dela — é o que você reconhece quando bate o olho no Kanban.
  const daAgenda = telefoneDigits ? nomeDePerfilUtilizavel(nomeNaAgendaWpp(ownerId, telefoneDigits)) : null;
  const candidato = daAgenda ?? nomeDePerfilUtilizavel(pushName);
  if (!candidato) return;

  let atual = nomeConhecido;
  if (atual === null) {
    const [l] = await db.select({ nome: leadsTable.nome }).from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId)));
    atual = l?.nome ?? null;
  }
  if (!nomeEhPlaceholder(atual)) return;
  if (atual === candidato) return;

  await db.update(leadsTable).set({ nome: candidato }).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId)));
  logger.info({ leadId, de: atual, para: candidato }, "[flow-engine] nome do lead preenchido pelo perfil do WhatsApp");
}

// ── Número que mandou mensagem nunca apareceu em nenhum lead cadastrado →
// cria um lead de verdade no Kanban pra ele (nome ainda desconhecido — o nó
// "Assistente de IA" já sabe perguntar e preencher isso na conversa), na 1ª
// lista do quadro do dono informado.
async function criarLeadDeContatoNovo(
  telefoneDigitsDoJid: string,
  ownerId: number,
  pushName?: string,
): Promise<number> {
  const [primeiraLista] = await db
    .select({ id: boardListsTable.id })
    .from(boardListsTable)
    .where(eq(boardListsTable.ownerId, ownerId))
    .orderBy(boardListsTable.position)
    .limit(1);

  const [lead] = await db
    .insert(leadsTable)
    .values({
      ownerId,
      nome:
        nomeDePerfilUtilizavel(nomeNaAgendaWpp(ownerId, telefoneDigitsDoJid)) ??
        nomeDePerfilUtilizavel(pushName) ??
        "Novo contato",
      empresa: "WhatsApp",
      telefone: telefoneDigitsDoJid,
      listId: primeiraLista?.id ?? null,
    })
    .returning({ id: leadsTable.id });

  return lead.id;
}

// ── Início automático: número que mandou mensagem nunca entrou em nenhum
// fluxo (sem linha em funil_lead_state) → inicia sozinho o fluxo `ativo` mais
// recente, a partir do nó de início. Cobre os dois casos: (1) o número já é
// um lead do Kanban (de qualquer dono) — garante a linha funil_leads na hora
// e usa o fluxo ativo DESSE dono; (2) número nunca visto — não tem como
// saber de qual dono é, então usa o dono de quem tiver o fluxo ativo mais
// recente entre todos (o WhatsApp conectado é um recurso único da conta) e
// cria o lead automaticamente pra ele. Lead que já passou (ou está passando)
// por algum fluxo não reinicia sozinho — só via "Testar em um lead" ou
// reabrindo manualmente. Cada passo loga o motivo de parar, pra dar pra
// achar no terminal por que uma mensagem específica não disparou nada.
// `donoDaSessao` é a empresa cujo WhatsApp recebeu a mensagem.
//
// Esta função existia adivinhando: varria os leads de TODAS as contas
// procurando o telefone e, quando não achava, pegava "o fluxo ativo mais
// recente de qualquer conta" para decidir de quem era o contato novo. Era o
// melhor possível quando havia uma sessão só no processo — e era também um
// jeito de um contato novo virar lead na empresa errada.
//
// Agora a sessão diz de quem é. A busca fica dentro da conta, e o fluxo ativo
// procurado é o DELA.
async function tentarAutoIniciarFluxo(donoDaSessao: number, telefoneDigitsDoJid: string, pushName?: string): Promise<void> {
  const leadsExistentes = await db
    .select({ leadId: leadsTable.id, ownerId: leadsTable.ownerId, telefone: leadsTable.telefone, nome: leadsTable.nome })
    .from(leadsTable)
    .where(eq(leadsTable.ownerId, donoDaSessao));
  const match = leadsExistentes.find((l) => mesmoTelefone(l.telefone, telefoneDigitsDoJid));
  // melhorias-80: o que aconteceu com esta mensagem, para o quadro do Funil de Vendas.
  const anotar = (dono: number, motivo: Parameters<typeof anotarDecisao>[1]["motivo"], extra: { leadId?: number | null; detalhe?: string } = {}) =>
    anotarDecisao(dono, { telefone: telefoneDigitsDoJid, nome: match?.nome ?? pushName ?? null, leadId: extra.leadId ?? match?.leadId ?? null, motivo, detalhe: extra.detalhe });

  let ownerId: number;
  let leadId: number;
  let flowAtivo: { id: number; ownerId: number; nome: string } | undefined;

  if (match && match.ownerId != null) {
    ownerId = match.ownerId;
    leadId = match.leadId;

    if (!(await automacaoAtiva(ownerId))) {
      logger.info({ telefoneDigitsDoJid, ownerId }, "[flow-engine] auto-início: automação desligada manualmente pra essa conta — não mexe");
      await anotar(ownerId, "automacao_desligada");
      return;
    }

    flowAtivo = await encontrarFlowAtivoMaisRecente(ownerId);
    await adotarNomeDoPerfil(ownerId, leadId, null, pushName, telefoneDigitsDoJid);
  } else {
    // Contato novo: o fluxo tem que ser da empresa cujo WhatsApp recebeu a
    // mensagem, e de mais ninguém.
    flowAtivo = await encontrarFlowAtivoMaisRecente(donoDaSessao);
    if (!flowAtivo) {
      logger.warn({ telefoneDigitsDoJid, donoDaSessao }, "[flow-engine] auto-início: essa conta não tem fluxo ativo — nada a fazer");
      await anotar(donoDaSessao, "sem_fluxo");
      return;
    }

    if (!(await automacaoAtiva(flowAtivo.ownerId))) {
      logger.info({ telefoneDigitsDoJid, ownerId: flowAtivo.ownerId }, "[flow-engine] auto-início: automação desligada manualmente pra essa conta — não cria lead nem inicia fluxo");
      await anotar(flowAtivo.ownerId, "automacao_desligada");
      return;
    }

    // "Auto-início pra contato novo" é uma feature flag por conta (ver
    // lib/feature-flags.ts) — enquanto desligada pra essa conta, um número
    // nunca visto antes não cria lead nem começa fluxo sozinho (comportamento
    // de antes da funcionalidade existir). Liga em /admin-funcionalidades.html.
    const habilitado = await isFeatureEnabled(flowAtivo.ownerId, "funil_auto_inicio_contato_novo");
    if (!habilitado) {
      logger.info(
        { telefoneDigitsDoJid, ownerId: flowAtivo.ownerId },
        "[flow-engine] auto-início: funcionalidade 'auto-início pra contato novo' desligada pra essa conta — nada a fazer",
      );
      await anotar(flowAtivo.ownerId, "contato_novo_desligado");
      return;
    }

    ownerId = flowAtivo.ownerId;
    leadId = await criarLeadDeContatoNovo(telefoneDigitsDoJid, ownerId, pushName);
    logger.info({ telefoneDigitsDoJid, leadId, ownerId }, "[flow-engine] auto-início: contato novo — lead criado no Kanban");
  }

  const funilLeadId = await garantirFunilLead(ownerId, leadId);

  const [estadoExistente] = await db
    .select({ id: funilLeadStateTable.id, status: funilLeadStateTable.status })
    .from(funilLeadStateTable)
    .where(eq(funilLeadStateTable.funilLeadId, funilLeadId));

  if (estadoExistente) {
    // "ativo" só deveria existir de passagem (vira outro status assim que o
    // 1º nó termina de rodar) — se ainda estiver assim, é sinal de que travou
    // no meio (ex.: processo caiu); trata igual a concluído/erro, pode reiniciar.
    const STATUSES_REINICIAVEIS = new Set(["concluido", "erro", "ativo"]);
    if (!STATUSES_REINICIAVEIS.has(estadoExistente.status)) {
      // aguardando_tempo (delay em andamento) ou processando (scheduler
      // acabou de reivindicar): o lead já está de verdade dentro de um fluxo
      // em curso — não mexe, só atrapalharia o que já está rolando.
      logger.info(
        { telefoneDigitsDoJid, funilLeadId, status: estadoExistente.status },
        "[flow-engine] auto-início: lead já está em andamento num fluxo — não mexe",
      );
      await anotar(ownerId, "em_andamento", { leadId });
      return;
    }

    const podeReiniciar = await isFeatureEnabled(ownerId, "funil_reinicia_apos_concluido");
    if (!podeReiniciar) {
      logger.info(
        { telefoneDigitsDoJid, funilLeadId, status: estadoExistente.status },
        "[flow-engine] auto-início: fluxo já tinha terminado e 'reinicia após concluído' está desligada pra essa conta — não reinicia",
      );
      await anotar(ownerId, "ja_concluiu", { leadId });
      return;
    }
    logger.info(
      { telefoneDigitsDoJid, funilLeadId, status: estadoExistente.status },
      "[flow-engine] auto-início: fluxo já tinha terminado — reiniciando por causa da nova mensagem",
    );
  }

  if (!flowAtivo) {
    logger.warn({ telefoneDigitsDoJid, ownerId }, "[flow-engine] auto-início: nenhum fluxo ativo pra esse dono — nada a fazer");
    await anotar(ownerId, "sem_fluxo", { leadId });
    return;
  }

  const exigeAprovacao = await isFeatureEnabled(ownerId, "funil_exige_aprovacao");
  if (exigeAprovacao) {
    await pedirAprovacaoParaIniciar(ownerId, funilLeadId, flowAtivo.id, leadId, telefoneDigitsDoJid);
    await anotar(ownerId, "aprovacao", { leadId });
    return;
  }

  try {
    await iniciarFluxo(ownerId, funilLeadId, flowAtivo.id);
    logger.info({ telefoneDigitsDoJid, funilLeadId, flowId: flowAtivo.id, ownerId }, "[flow-engine] auto-início: fluxo iniciado com sucesso");
    await anotar(ownerId, "iniciou", { leadId, detalhe: flowAtivo.nome });
  } catch (err) {
    // Issue #35: o agente pelo QR não é falha do sistema, é regra (só pela API oficial): registra o motivo, sem erro no log.
    if (ehErroDoCanal(err) && err.oficialNecessaria) {
      logger.info({ funilLeadId, ownerId, codigo: err.codigo }, "[flow-engine] auto-início segurado: o agente só responde pela API oficial (a empresa está no QR)");
      await anotar(ownerId, "precisa_oficial", { leadId });
      return;
    }
    logger.error({ err, funilLeadId }, "[flow-engine] falha ao auto-iniciar fluxo pro lead");
    await anotar(ownerId, "erro", { leadId, detalhe: (err as Error)?.message ?? "não consegui começar o fluxo" });
  }
}

// ── "Exige aprovação antes de iniciar" (feature flag funil_exige_aprovacao):
// em vez de chamar iniciarFluxo direto, cria um pedido pendente em
// funil_aprovacoes + uma notificação, e só entra no fluxo quando o admin
// aprovar (ver POST /funil/aprovacoes/:id/aprovar em routes/funil_aprovacoes.ts).
// Não duplica pedido: se já existe um pendente pra esse funilLeadId, uma
// mensagem repetida enquanto espera a decisão não empilha vários pedidos.
async function pedirAprovacaoParaIniciar(
  ownerId: number,
  funilLeadId: number,
  flowId: number,
  leadId: number,
  telefoneDigitsDoJid: string,
): Promise<void> {
  const [jaPendente] = await db
    .select({ id: funilAprovacoesTable.id })
    .from(funilAprovacoesTable)
    .where(and(eq(funilAprovacoesTable.funilLeadId, funilLeadId), eq(funilAprovacoesTable.status, "pendente")));
  if (jaPendente) {
    logger.info(
      { telefoneDigitsDoJid, funilLeadId },
      "[flow-engine] auto-início: já existe um pedido de aprovação pendente pra esse lead — não duplica",
    );
    return;
  }

  const [lead] = await db.select({ nome: leadsTable.nome }).from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId)));

  const [pedido] = await db
    .insert(funilAprovacoesTable)
    .values({ ownerId, funilLeadId, flowId, telefone: telefoneDigitsDoJid, leadNome: lead?.nome ?? null })
    .returning({ id: funilAprovacoesTable.id });

  await db.insert(notificationsTable).values({
    ownerId,
    tipo: "funil_aprovacao",
    titulo: "Novo lead esperando aprovação",
    mensagem: `${lead?.nome || "Um contato"} mandou mensagem no WhatsApp — aprove em Funil de Vendas pra iniciar o fluxo automático.`,
  });

  logger.info(
    { telefoneDigitsDoJid, funilLeadId, pedidoId: pedido.id },
    "[flow-engine] auto-início: pedido de aprovação criado — esperando decisão manual",
  );
}

// ── Entrada: mensagem de verdade chegou no WhatsApp. Se o telefone bater
// com um lead PARADO esperando resposta, continua o fluxo dele; senão,
// tenta um início automático (ver tentarAutoIniciarFluxo). Qualquer outra
// mensagem (motor antigo, conversa comum) passa direto. ───────────────────
// `ownerId` é de qual empresa é a sessão de WhatsApp que recebeu a mensagem —
// informação que passou a existir quando cada empresa ganhou a sua sessão.
//
// Antes, esta função varria os estados "aguardando_resposta" de TODAS as
// contas e casava por telefone. Com uma sessão só isso era inevitável; com
// várias, é um vazamento: dois clientes do JOE com o mesmo número na base
// (um fornecedor em comum, por exemplo) faziam a resposta que chegou no
// WhatsApp de um avançar o funil do outro. O filtro por dono fecha isso.
export async function handleInboundMessage(
  ownerId: number,
  telefoneDigitsDoJid: string,
  texto: string,
  pushName?: string,
): Promise<void> {
  const candidatos = await db
    .select({
      state: funilLeadStateTable,
      telefone: leadsTable.telefone,
      leadId: funilLeadsTable.leadId,
      nome: leadsTable.nome,
      empresa: leadsTable.empresa,
    })
    .from(funilLeadStateTable)
    .innerJoin(funilLeadsTable, eq(funilLeadStateTable.funilLeadId, funilLeadsTable.id))
    .innerJoin(leadsTable, and(eq(funilLeadsTable.leadId, leadsTable.id), eq(leadsTable.ownerId, funilLeadsTable.ownerId)))
    .where(and(eq(funilLeadStateTable.status, "aguardando_resposta"), eq(funilLeadStateTable.ownerId, ownerId)));

  const match = candidatos.find((c) => mesmoTelefone(c.telefone, telefoneDigitsDoJid));
  if (!match) {
    await tentarAutoIniciarFluxo(ownerId, telefoneDigitsDoJid, pushName);
    return;
  }

  // Lead que já existe mas continua com nome de enfeite ("Novo contato", ou o
  // próprio telefone): agora que o perfil do WhatsApp chegou, aproveita. Vale
  // também pros leads criados antes desta mudança — eles se corrigem sozinhos
  // na próxima mensagem que a pessoa mandar.
  await adotarNomeDoPerfil(ownerId, match.leadId, match.nome, pushName, telefoneDigitsDoJid);

  if (!(await automacaoAtiva(match.state.ownerId))) {
    logger.info(
      { telefoneDigitsDoJid, ownerId: match.state.ownerId },
      "[flow-engine] automação desligada manualmente pra essa conta — mensagem recebida, mas o bot não vai responder",
    );
    await anotarDecisao(match.state.ownerId, { telefone: telefoneDigitsDoJid, nome: match.nome ?? pushName, leadId: match.leadId, motivo: "automacao_desligada" });
    return;
  }

  const rt: Runtime = {
    stateId: match.state.id,
    ownerId: match.state.ownerId,
    funilLeadId: match.state.funilLeadId,
    leadId: match.leadId,
    telefone: match.telefone,
    leadNome: match.nome ?? null,
    leadEmpresa: match.empresa ?? null,
    donoNome: await buscarNomeDono(match.state.ownerId),
    contexto: (match.state.contexto as Record<string, unknown>) ?? {},
  };

  const anotar = (motivo: Parameters<typeof anotarDecisao>[1]["motivo"], detalhe?: string) =>
    anotarDecisao(rt.ownerId, { telefone: telefoneDigitsDoJid, nome: match.nome ?? pushName, leadId: rt.leadId, motivo, detalhe });
  const flow = await loadFlow(match.state.flowId, match.state.ownerId);
  if (!flow) { await marcarErro(rt.stateId, "Fluxo não encontrado ao processar a resposta do lead."); await anotar("erro", "o fluxo em que o contato estava foi apagado"); return; }
  const node = flow.nodes.find((n) => n.id === match.state.currentNodeId);
  if (!node) { await marcarErro(rt.stateId, "Nó atual não existe mais no fluxo ao processar a resposta do lead."); await anotar("erro", "o passo em que o contato estava saiu do fluxo"); return; }

  await registrarMensagem(rt.ownerId, rt.funilLeadId, "lead", "texto", texto);

  const textoNormalizado = texto.trim().toLowerCase();
  rt.contexto = { ...rt.contexto, resposta_texto: texto, resposta_texto_normalizada: textoNormalizado };
  await db.update(funilLeadStateTable).set({ contexto: rt.contexto, waitingUntil: null }).where(eq(funilLeadStateTable.id, rt.stateId));

  // "Agendamento Interativo" tem lógica própria (casa número + revalida
  // disponibilidade + cria o compromisso), fora do resolverHandleDaResposta
  // genérico — por isso é tratado à parte, igual ao loop do Assistente de IA.
  if (node.type === "bookingSlots") {
    if (node.data.modo === "barbearia") await processarRespostaBarbearia(node, rt, texto, flow);
    else await processarRespostaAgendamento(node, rt, texto, flow);
    return;
  }
  if (node.type === "askOrigem") {
    await processarRespostaOrigem(node, rt, texto, flow);
    return;
  }

  const handle = resolverHandleDaResposta(node, textoNormalizado, rt.contexto);
  // melhorias-80 (delivery): o cliente que volta depois de horas com uma mensagem que não é resposta da pergunta
  // antiga ("oi, quero pedir") começa o fluxo de novo, em vez de receber as opções velhas — se a empresa deixou
  // "Responder de novo quem já terminou" ligado. Resposta certa, mesmo atrasada, continua de onde parou.
  if (handle === "NO_MATCH" && Date.now() - new Date(match.state.updatedAt).getTime() > CONVERSA_PARADA_MS
      && (await isFeatureEnabled(rt.ownerId, "funil_reinicia_apos_concluido"))) {
    try {
      await iniciarFluxo(rt.ownerId, rt.funilLeadId, match.state.flowId);
      await anotar("recomecou");
    } catch (err) {
      logger.error({ err, funilLeadId: rt.funilLeadId }, "[flow-engine] falha ao recomeçar o fluxo da conversa parada");
      await anotar("erro", (err as Error)?.message ?? "não consegui recomeçar o fluxo");
    }
    return;
  }
  await anotar("respondeu");
  if (handle === "NO_MATCH") {
    // Antes o bot só ficava calado quando a resposta não batia com nenhum
    // botão — parecia travado/quebrado pra quem respondia normalmente em vez
    // de digitar o número exato. Reenvia as opções com um aviso, igual já
    // fazia o nó "Perguntar Origem".
    if (node.type === "sendButtons") {
      const opcoesTexto = node.data.opcoes.map((o, i) => `${i + 1}. ${o.label}`).join("\n");
      const msg = `Não entendi — responda com o número de uma das opções:\n\n${opcoesTexto}`;
      await simularDigitando(rt.ownerId, rt.telefone!, msg);
      await sendWppText(rt.ownerId, rt.telefone!, msg);
      await registrarMensagem(rt.ownerId, rt.funilLeadId, "bot", "texto", msg);
    }
    return; // fica esperando, lead tenta de novo
  }
  if (handle === AI_CONTINUE) {
    if (node.type === "aiAssistant") await gerarEEnviarRespostaIA(node, rt, texto);
    return;
  }

  await advanceChain(rt, flow, node.id, handle, 0);
}

// Depois de tanto tempo esperando a resposta, uma mensagem que não responde a pergunta é uma conversa nova.
const CONVERSA_PARADA_MS = 6 * 3_600_000;

// Registra a ponte com o WhatsApp — chamar 1x no boot (index.ts). Fica num
// initializer separado (em vez de rodar no import) pra deixar explícito na
// ordem de startup, igual initFunilSocket/startFunilScheduler já fazem.
export function initFlowEngineWhatsappBridge(): void {
  // melhorias-101: a mensagem do WhatsApp chega fora de qualquer requisição — comEmpresa põe a empresa e
  // a conta de IA dela no contexto, e o nó de IA responde pela conta dela (a IA dos clientes é deles).
  onInboundText((ownerId, telefoneDigits, texto, pushName) => {
    void comEmpresa(ownerId, () => handleInboundMessage(ownerId, telefoneDigits, texto, pushName)).catch((err) => {
      logger.error({ err, ownerId }, "[flow-engine] falha ao processar mensagem inbound");
    });
  });
}

// ── Timeouts (nó `delay`, ou nó de mensagem com timeoutSegundos vencido) ──
// Sem infraestrutura de fila (mesma escolha de engine.ts) — reivindica linhas
// pendentes com UPDATE...WHERE id IN (SELECT...FOR UPDATE SKIP LOCKED), um
// único statement atômico (não precisa de transação explícita), seguro mesmo
// se este processo algum dia rodar com mais de uma réplica.
const FLOW_SCHEDULER_INTERVAL_MS = 60_000;
const CLAIM_BATCH_SIZE = 50;

interface ClaimedRow {
  id: number;
  owner_id: number;
  funil_lead_id: number;
  flow_id: number;
  current_node_id: string;
  contexto: Record<string, unknown>;
}

async function processarTimeoutDeUmaLinha(row: ClaimedRow): Promise<void> {
  const flow = await loadFlow(row.flow_id, row.owner_id);
  if (!flow) { await marcarErro(row.id, "Fluxo não encontrado ao processar timeout."); return; }
  const node = flow.nodes.find((n) => n.id === row.current_node_id);
  if (!node) { await marcarErro(row.id, "Nó atual não existe mais no fluxo ao processar timeout."); return; }

  const [funilLead] = await db.select().from(funilLeadsTable).where(eq(funilLeadsTable.id, row.funil_lead_id));
  if (!funilLead) { await marcarErro(row.id, "Lead do funil não existe mais ao processar timeout."); return; }
  const [lead] = await db
    .select({ telefone: leadsTable.telefone, nome: leadsTable.nome, empresa: leadsTable.empresa })
    .from(leadsTable)
    .where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, row.owner_id)));
  const rt: Runtime = {
    stateId: row.id,
    ownerId: row.owner_id,
    funilLeadId: row.funil_lead_id,
    leadId: funilLead.leadId,
    telefone: lead?.telefone ?? null,
    leadNome: lead?.nome ?? null,
    leadEmpresa: lead?.empresa ?? null,
    donoNome: await buscarNomeDono(row.owner_id),
    contexto: row.contexto ?? {},
  };

  // Nó `delay`: espera incondicional, sempre segue a edge padrão.
  // Nó de mensagem com timeoutSegundos vencido: segue o handle reservado "timeout".
  const handle = node.type === "delay" ? DEFAULT_HANDLE : "timeout";
  await advanceChain(rt, flow, node.id, handle, 0);
}

async function processarTimeouts(): Promise<void> {
  // Só o processo dono (lib/processos.ts): é ele que tem o WhatsApp para mandar
  // a mensagem do nó. Num processo sem WhatsApp, o prazo seria reivindicado e
  // marcado como erro ("sessão não conectada").
  if (!soNoDono("fluxos")) return;
  let claimed: ClaimedRow[] = [];
  try {
    const result = await pool.query<ClaimedRow>(
      `UPDATE funil_lead_state
       SET status = 'processando'
       WHERE id IN (
         SELECT id FROM funil_lead_state
         WHERE waiting_until IS NOT NULL AND waiting_until <= now()
           AND status IN ('aguardando_tempo', 'aguardando_resposta')
         ORDER BY waiting_until ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, owner_id, funil_lead_id, flow_id, current_node_id, contexto`,
      [CLAIM_BATCH_SIZE],
    );
    claimed = result.rows;
    bater("fluxos");
  } catch (err) {
    falhou("fluxos", err);
    logger.error({ err }, "[flow-engine] falha ao reivindicar timeouts pendentes");
    return;
  }

  for (const row of claimed) {
    try {
      await comEmpresa(row.owner_id, () => processarTimeoutDeUmaLinha(row));
    } catch (err) {
      logger.error({ err, id: row.id }, "[flow-engine] erro ao processar timeout do fluxo");
      await marcarErro(row.id, err instanceof Error ? err.message : String(err));
    }
  }
}

export function startFlowEngineScheduler(): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void processarTimeouts();
  }, FLOW_SCHEDULER_INTERVAL_MS);
}
