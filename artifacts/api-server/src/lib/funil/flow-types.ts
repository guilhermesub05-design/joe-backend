// Tipos do grafo salvo pelo Construtor Visual (Canvas de nós/setas) do Funil
// de Vendas via WhatsApp. `flow-engine.ts` é o único consumidor "de verdade"
// destes tipos; routes/funil_flows.ts só passa o JSON adiante.

export type FlowNodeType =
  | "trigger"
  | "sendText"
  | "sendButtons"
  | "sendAudio"
  | "aiAssistant"
  | "condition"
  | "delay"
  | "moveKanban"
  | "scheduleMeeting"
  | "bookingSlots"
  | "askOrigem";

interface FlowNodeBase {
  id: string;
  position?: { x: number; y: number };
}

export interface TriggerNode extends FlowNodeBase {
  type: "trigger";
  data: Record<string, never> | { canal?: "texto" | "voz" | "qualquer" };
}

// `timeoutSegundos`, quando presente, cria um 2º branch de saída reservado
// (edge com sourceHandle "timeout"): se o lead não responder dentro do prazo,
// o motor segue por ali em vez de ficar esperando pra sempre. A edge "resposta
// recebida" é sempre a que tem sourceHandle nulo/ausente.
export interface SendTextNode extends FlowNodeBase {
  type: "sendText";
  // melhorias-96: false = segue para o próximo bloco sem esperar o lead responder (ver espera-regras.ts).
  data: { texto: string; timeoutSegundos?: number; esperarResposta?: boolean };
}

export interface BotaoOpcao {
  id: string;
  label: string;
}

export interface SendButtonsNode extends FlowNodeBase {
  type: "sendButtons";
  data: { texto: string; opcoes: BotaoOpcao[]; timeoutSegundos?: number };
}

export interface SendAudioNode extends FlowNodeBase {
  type: "sendAudio";
  // audioUrl: data URL (base64, mesma convenção usada em funilMensagensTable.audioUrl)
  // ou uma URL http(s) — o motor baixa o conteúdo antes de enviar.
  data: { audioUrl: string; timeoutSegundos?: number; esperarResposta?: boolean };
}

// Nó "Assistente de IA" (equivalente ao GPT Assistant do BotConversa): conversa
// livremente com o lead usando `instrucoes` como prompt de sistema, mantendo um
// histórico curto de turnos (guardado em contexto.aiHistorico pelo motor). Fica
// "em loop" respondendo a cada mensagem recebida até uma das `regras` bater
// (mesmo formato do nó `condition`, avaliadas contra o contexto do lead — ex.:
// { var: "resposta_texto_normalizada" } — pra permitir "se o lead pedir humano,
// vá pro nó de handoff"). Sem `regras` (ou nenhuma bate), o assistente continua
// conversando indefinidamente até o timeout, se houver.
export interface AiAssistantNode extends FlowNodeBase {
  type: "aiAssistant";
  data: {
    nome?: string;
    instrucoes: string;
    mensagemInicial?: string;
    temperatura?: number;
    timeoutSegundos?: number;
    regras?: ConditionRule[];
  };
}

export interface ConditionRule {
  handleId: string;
  expressao: JsonLogicExpr;
}

export interface ConditionNode extends FlowNodeBase {
  type: "condition";
  // Avaliadas em ordem; a 1ª regra verdadeira decide o branch. Sem match,
  // segue pela edge com sourceHandle "else" (obrigatória no editor visual).
  data: { regras: ConditionRule[] };
}

export interface DelayNode extends FlowNodeBase {
  type: "delay";
  // Espera incondicional (sem branch por resposta) — usado em sequências de
  // nutrição, não em pontos onde se espera uma resposta do lead.
  data: { segundos: number };
}

export interface MoveKanbanNode extends FlowNodeBase {
  type: "moveKanban";
  data: { listId: number };
}

// Nó "Agendar Reunião" (integração com o módulo Agenda): cria automaticamente
// um registro em /api/meetings pro lead, `diasAPartirDeAgora` dias a partir do
// momento em que o nó roda, no horário `horario` ("HH:MM"). `titulo`/`descricao`
// aceitam os placeholders {{nome}} e {{empresa}}, substituídos pelos dados do
// lead. Segue sempre pela saída padrão depois de agendar (não há branch aqui).
export interface ScheduleMeetingNode extends FlowNodeBase {
  type: "scheduleMeeting";
  data: {
    titulo: string;
    descricao?: string;
    local?: string;
    diasAPartirDeAgora: number;
    horario: string;
    lembreteMinutos?: number;
  };
}

// Nó "Agendamento Interativo": em vez de marcar um horário fixo sozinho
// (como o nó "Agendar Reunião"), esse nó pergunta pro PRÓPRIO LEAD qual
// horário ele prefere — o motor gera a lista de horários realmente livres
// cruzando o horário de atendimento configurado aqui com o que já está
// ocupado na Agenda (tabela meetings) no momento em que o nó roda, manda
// pro lead numerada e cria o compromisso automaticamente quando ele escolhe
// um número. Serve pra qualquer tipo de comércio: por padrão aceita
// "qualquer horário, todos os dias" (sem horário comercial fixo) — ajuste
// horaInicio/horaFim/diasSemana se o negócio funcionar só em certos
// horários. Handles reservados: "default" (reunião confirmada), "sem_vaga"
// (nenhum horário livre na janela configurada) e "timeout" (se
// timeoutSegundos e o lead não responder a tempo).
export interface BookingSlotsNode extends FlowNodeBase {
  type: "bookingSlots";
  data: {
    titulo: string;
    descricao?: string;
    local?: string;
    mensagemIntro?: string;
    duracaoMinutos: number; // duração de cada horário/reunião, em minutos
    horaInicio: string; // "HH:MM" — início do atendimento; "00:00" = sem limite
    horaFim: string; // "HH:MM" — fim do atendimento; "23:59" = sem limite
    diasSemana: number[]; // 0=domingo..6=sábado; vazio/ausente = todos os dias
    diasParaFrente: number; // até quantos dias no futuro considerar horários
    antecedenciaMinMinutos: number; // não oferece horários daqui a menos que isso
    lembreteMinutos?: number;
    timeoutSegundos?: number;
    // melhorias-98: "barbearia" = pergunta o serviço e o barbeiro e oferece os horários livres
    // na cadeira dele (Produtos › Serviços › Barbearia). Vazio = "reuniao" (o de sempre).
    modo?: "reuniao" | "barbearia";
  };
}

// Nó "Perguntar Origem": pergunta pro PRÓPRIO LEAD de onde ele veio (ex.:
// Instagram, Indicação, Google, WhatsApp direto...) com uma lista numerada de
// opções (mesmo padrão do nó sendButtons) e grava a resposta escolhida
// diretamente em funil_leads.origem — é a fonte do gráfico "por canal de
// origem" do Painel de Controle. Normalmente fica no fim do fluxo ("ao final
// de cada interação"), mas pode ser posicionado em qualquer ponto. Só tem
// saída padrão (não branch por opção — é coleta de dado, não decisão).
export interface AskOrigemNode extends FlowNodeBase {
  type: "askOrigem";
  data: { texto: string; opcoes: string[]; timeoutSegundos?: number };
}

export type FlowNode =
  | TriggerNode
  | SendTextNode
  | SendButtonsNode
  | SendAudioNode
  | AiAssistantNode
  | ConditionNode
  | DelayNode
  | MoveKanbanNode
  | ScheduleMeetingNode
  | BookingSlotsNode
  | AskOrigemNode;

export interface FlowEdge {
  id: string;
  source: string;
  // "default" = saída principal/única do nó (trigger, delay, moveKanban,
  // sendText/sendAudio sem timeout, ou a saída "respondeu" quando há
  // timeout). Handles reservados: "timeout" (nó de mensagem com
  // timeoutSegundos vencido) e "else" (nó condition, quando nenhuma regra
  // bate). Nos nós sendButtons, o handle é o `id` da opção escolhida.
  // null/undefined é tratado como "default" pelo motor (nunca é gravado pelo
  // Canvas, que sempre manda um id explícito, mas mantém compatibilidade).
  sourceHandle?: string | null;
  target: string;
}

export interface FlowDefinition {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

// ── Mini json-logic ──────────────────────────────────────────────────────
// Subconjunto do formato json-logic-js (https://jsonlogic.com/), implementado
// aqui sem dependência nova e SEM eval/new Function — uma expressão salva por
// um usuário nunca vira código executado. O formato é compatível: se um dia
// fizer sentido trocar por json-logic-js de verdade (regras mais ricas), os
// dados já salvos continuam funcionando sem migração.
export type JsonLogicExpr =
  | boolean
  | { var: string }
  | { "==": [JsonLogicExpr, JsonLogicExpr] }
  | { "!=": [JsonLogicExpr, JsonLogicExpr] }
  | { in: [JsonLogicExpr, JsonLogicExpr] }
  | { and: JsonLogicExpr[] }
  | { or: JsonLogicExpr[] }
  | { "!": JsonLogicExpr }
  | { ">": [JsonLogicExpr, JsonLogicExpr] }
  | { "<": [JsonLogicExpr, JsonLogicExpr] }
  | { ">=": [JsonLogicExpr, JsonLogicExpr] }
  | { "<=": [JsonLogicExpr, JsonLogicExpr] };

type Ctx = Record<string, unknown>;

function resolveVar(path: string, contexto: Ctx): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object" && key in (acc as object)) return (acc as Record<string, unknown>)[key];
    return undefined;
  }, contexto);
}

export function evaluateJsonLogic(expr: JsonLogicExpr, contexto: Ctx): unknown {
  if (typeof expr === "boolean") return expr;
  if (expr == null || typeof expr !== "object") return expr;

  if ("var" in expr) return resolveVar(String(expr.var), contexto);
  if ("==" in expr) { const [a, b] = expr["=="]; return evaluateJsonLogic(a, contexto) === evaluateJsonLogic(b, contexto); }
  if ("!=" in expr) { const [a, b] = expr["!="]; return evaluateJsonLogic(a, contexto) !== evaluateJsonLogic(b, contexto); }
  if ("in" in expr) {
    const [needle, haystack] = expr.in;
    const h = evaluateJsonLogic(haystack, contexto);
    const n = evaluateJsonLogic(needle, contexto);
    if (Array.isArray(h)) return h.includes(n);
    if (typeof h === "string") return h.includes(String(n));
    return false;
  }
  if ("and" in expr) return expr.and.every((e) => evaluateJsonLogic(e, contexto));
  if ("or" in expr) return expr.or.some((e) => evaluateJsonLogic(e, contexto));
  if ("!" in expr) return !evaluateJsonLogic(expr["!"], contexto);
  if (">" in expr) { const [a, b] = expr[">"]; return Number(evaluateJsonLogic(a, contexto)) > Number(evaluateJsonLogic(b, contexto)); }
  if ("<" in expr) { const [a, b] = expr["<"]; return Number(evaluateJsonLogic(a, contexto)) < Number(evaluateJsonLogic(b, contexto)); }
  if (">=" in expr) { const [a, b] = expr[">="]; return Number(evaluateJsonLogic(a, contexto)) >= Number(evaluateJsonLogic(b, contexto)); }
  if ("<=" in expr) { const [a, b] = expr["<="]; return Number(evaluateJsonLogic(a, contexto)) <= Number(evaluateJsonLogic(b, contexto)); }
  return false;
}
