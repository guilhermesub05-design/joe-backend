// ─────────────────────────────────────────────────────────────────────────────
// Command Center — as regras, puras (sem banco, sem relógio escondido)
//
//   · a cota de IA: quanto do mês já foi, e quando acender amarelo e vermelho;
//   · o batimento de cada serviço: em dia, atrasado, parado ou falhando;
//   · os interruptores globais: que módulo cada caminho da API usa;
//   · a gravidade de cada evento da auditoria;
//   · as métricas de receita: MRR, em risco, churn do mês, ARPA e LTV.
//
// Tudo o que decide cor, número ou bloqueio mora aqui, para ser testado sem
// subir servidor — o resto do Command Center só busca os dados e mostra.
// ─────────────────────────────────────────────────────────────────────────────
import { semSegredos } from "./agente/falhas.ts";

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
const BRT = 3 * HORA;

// ── A cota de IA ─────────────────────────────────────────────────────────────
export type EstadoDaCota = { pct: number | null; estado: "sem_cota" | "ok" | "atencao" | "critico" };

/** 80% acende amarelo; 100% (ou mais), vermelho. Sem cota cadastrada, só mostra o consumo. */
export function estadoDaCota(usado: number, cota: number | null | undefined): EstadoDaCota {
  if (!cota || !Number.isFinite(cota) || cota <= 0) return { pct: null, estado: "sem_cota" };
  const pct = Math.round((Math.max(0, usado) / cota) * 1000) / 10;
  return { pct, estado: pct >= 100 ? "critico" : pct >= 80 ? "atencao" : "ok" };
}

/**
 * Projeção do mês: no ritmo de até agora, quanto o mês inteiro vai consumir.
 * É o que avisa "vai estourar dia 24" antes de estourar.
 */
export function projecaoDoMes(usado: number, agora: Date): number {
  const br = new Date(agora.getTime() - BRT);
  const inicio = Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), 1);
  const fim = Date.UTC(br.getUTCFullYear(), br.getUTCMonth() + 1, 1);
  const decorrido = Math.max(HORA, br.getTime() - inicio);
  return Math.round(usado * ((fim - inicio) / decorrido));
}

// ── O batimento dos serviços ─────────────────────────────────────────────────
export type EstadoDoServico = "ok" | "atencao" | "falha" | "aguardando" | "desligado";

/**
 * Serviço periódico (tem intervalo): em dia se bateu dentro de 2,5 intervalos;
 * atrasado (amarelo) até 5; parado (vermelho) depois. A falha mais recente que
 * o último sucesso é vermelho na hora. Logo depois do boot, sem batimento
 * ainda, é "aguardando" — não é falha o agendador não ter rodado no 1º minuto.
 *
 * Serviço por evento (sem intervalo — e-mail, mensagem recebida): vale o
 * último resultado. Nunca usado é "aguardando", não falha.
 */
export function estadoDoBatimento(b: {
  ultimoOk?: number | null;
  ultimaFalha?: number | null;
  intervaloMs?: number | null;
  bootEm: number;
  agora: number;
}): EstadoDoServico {
  const ok = b.ultimoOk ?? 0, falha = b.ultimaFalha ?? 0;
  if (falha && falha >= ok) return "falha";
  if (!b.intervaloMs) return ok ? "ok" : "aguardando";
  if (!ok) return b.agora - b.bootEm <= 2.5 * b.intervaloMs ? "aguardando" : "falha";
  const atraso = b.agora - ok;
  if (atraso <= 2.5 * b.intervaloMs) return "ok";
  if (atraso <= 5 * b.intervaloMs) return "atencao";
  return "falha";
}

/** "há 3 min", "há 2 h", "em 01/10" — para dizer quando foi o último batimento. */
export function haQuantoTempo(instante: number | null | undefined, agora: number): string {
  if (!instante) return "nunca";
  const min = Math.round((agora - instante) / MIN);
  if (min < 1) return "agora há pouco";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `há ${h} h`;
  const d = new Date(instante - BRT).toISOString();
  return `em ${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

// ── Os interruptores globais (kill switches) ─────────────────────────────────
export type ModuloPausavel = {
  nome: string;
  descricao: string;
  /** Prefixos de /api que o módulo usa: pausado, respondem 503. */
  rotas: readonly string[];
  /** Abas do menu que somem para todos enquanto pausado. */
  abas: readonly string[];
};

export const MODULOS_PAUSAVEIS = {
  copilot: {
    nome: "JOE Copilot",
    descricao: "Análise de reuniões, depois da chamada e ao vivo. Pause quando o provedor de IA cair: o Copilot some do menu de todos e ninguém fica esperando uma análise que não vem.",
    rotas: ["/copilot"],
    abas: ["copilot"],
  },
  copilot_vivo: {
    nome: "Copilot ao vivo",
    descricao: "Só o modo ao vivo (o que mais consome: ~45 chamadas por reunião). O Copilot depois da chamada continua.",
    rotas: ["/copilot/vivo"],
    abas: [],
  },
  ia_analises: {
    nome: "JOE AI (análises e redator)",
    descricao: "As análises, o redator e as cópias de disparo da aba JOE AI, e as análises de lead.",
    rotas: ["/b2b", "/analisar-lead", "/chat-comercial", "/gerar-copy"],
    abas: ["b2bai"],
  },
  agente: {
    nome: "Assistente JOE (conversa)",
    descricao: "A conversa com o JOE (texto e voz) e o JOE Ajuda. Pausado, o assistente responde que volta logo.",
    rotas: ["/agente", "/ai/chat", "/support/ai"],
    abas: [],
  },
  funil_ia: {
    nome: "IA do Funil de Vendas",
    descricao: "A IA que conversa com os leads no Funil (respostas, classificação, dossiê do handoff) e o nó Assistente de IA do Construtor. Pausada, o Funil segue só com as mensagens prontas e o nó de IA espera: o vendedor vê as conversas e assume.",
    rotas: ["/funil/leads/:id/copiloto"],
    abas: [],
  },
  whatsapp_envio: {
    nome: "Envio pelo WhatsApp",
    descricao: "Toda mensagem que sai pelo WhatsApp: disparos, respostas e o funil. Receber continua funcionando.",
    rotas: ["/whatsapp/send", "/whatsapp/chats/send", "/whatsapp/test", "/b2b/disparo"],
    abas: [],
  },
  email_envio: {
    nome: "Envio de e-mails",
    descricao: "Todo e-mail que sai do JOE: convites, redefinição de senha, resumo semanal, fechamento de comissão.",
    rotas: ["/inbox/send", "/commissions/dispatch"],
    abas: [],
  },
} as const satisfies Record<string, ModuloPausavel>;

export type ChaveDePausa = keyof typeof MODULOS_PAUSAVEIS;
export const CHAVES_DE_PAUSA = Object.keys(MODULOS_PAUSAVEIS) as ChaveDePausa[];

export function ehChaveDePausa(v: unknown): v is ChaveDePausa {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(MODULOS_PAUSAVEIS, v);
}

/** O caminho (relativo a /api) bate com o prefixo? ":id" casa um segmento qualquer. */
function casaPrefixo(caminho: string, prefixo: string): boolean {
  const p = prefixo.split("/"), c = caminho.split("/");
  if (c.length < p.length) return false;
  for (let i = 0; i < p.length; i++) {
    if (p[i]!.startsWith(":")) { if (!c[i]) return false; continue; }
    if (p[i] !== c[i]) return false;
  }
  return true;
}

/** Que módulo pausado este pedido usa (o primeiro que casar), ou null. */
export function moduloPausadoDoCaminho(caminho: string, pausados: ReadonlySet<string>): ChaveDePausa | null {
  if (!pausados.size) return null;
  const limpo = (caminho.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
  for (const chave of CHAVES_DE_PAUSA) {
    if (!pausados.has(chave)) continue;
    if (MODULOS_PAUSAVEIS[chave].rotas.some((r) => casaPrefixo(limpo, r))) return chave;
  }
  return null;
}

// ── A gravidade dos eventos da auditoria ────────────────────────────────────
export type Gravidade = "critico" | "alerta" | "seguranca" | "info";

const GRAVIDADE: ReadonlyArray<[RegExp, Gravidade]> = [
  [/APAGAD|WIPE|EXCLU[IÍ]|DELET|REMOV/, "critico"],
  [/FALH|ERRO|VENCID|ATRAS|SUSPENS|CONTESTAD|ESTORN|RECUS|BLOQUE|LIMITE/, "alerta"],
  [/LOGIN|SENHA|2FA|DOIS_FATORES|SUDO|IDENTIDADE|CHAVE|SEGREDO|LOGOUT|ACESSO|PERMISS|PERFIL|PAUSA|INTERRUPTOR|PLANO_MANUAL|OVERRIDE/, "seguranca"],
];

export function gravidadeDoEvento(evento: string): Gravidade {
  const e = String(evento ?? "").toUpperCase();
  for (const [re, g] of GRAVIDADE) if (re.test(e)) return g;
  return "info";
}

export const GRAVIDADES: readonly Gravidade[] = ["critico", "alerta", "seguranca", "info"];

/**
 * O mesmo critério em SQL, para filtrar a auditoria no banco (e não depois
 * de paginar): a gravidade é a da PRIMEIRA regra que casa, então "alerta" é
 * casar a de alerta e não casar a de crítico — e assim por diante.
 * Devolve os padrões (regex do Postgres) que precisam casar e os que não.
 */
export function padroesDaGravidade(g: Gravidade): { casa: string | null; naoCasa: string[] } {
  const i = GRAVIDADE.findIndex(([, x]) => x === g);
  const fontes = GRAVIDADE.map(([re]) => re.source);
  if (i < 0) return { casa: null, naoCasa: fontes }; // info: nenhuma casa
  return { casa: fontes[i]!, naoCasa: fontes.slice(0, i) };
}

// ── A receita ───────────────────────────────────────────────────────────────
export type AssinaturaParaMetricas = {
  empresaId: number;
  status: string; // pendente | ativa | atrasada | cancelada
  valor: number; // mensal, em reais
  criadoEm: Date;
  atualizadoEm: Date;
  ultimoPagamentoEm: Date | null;
  /** O 1º pagamento conhecido (avisos do Asaas). Sem ele, vale o último. */
  primeiroPagamentoEm?: Date | null;
  /** A taxa da loja de aplicativo por mês (a assinatura feita no Google Play): custo, sai do MRR líquido. */
  taxa?: number;
};

export type MetricasDeReceita = {
  mrr: number; // assinaturas ativas
  emRisco: number; // assinaturas atrasadas (ainda contam como receita, mas estão em risco)
  pagantes: number;
  atrasadas: number;
  arpa: number; // receita média por conta pagante
  churnMes: number | null; // % das pagantes do início do mês que cancelaram no mês
  canceladasNoMes: number;
  pagantesNoInicioDoMes: number;
  ltv: number | null; // ARPA ÷ churn mensal (médio dos últimos 3 meses); null sem cancelamento nenhum
  churnMedio3m: number | null;
  /** As taxas das lojas de aplicativo sobre as assinaturas ativas, por mês (custo). */
  taxasDasLojas: number;
  /** O MRR menos as taxas das lojas: o que fica para o JOE. */
  mrrLiquido: number;
};

const inicioDoMesBr = (agora: Date, mesesAtras = 0): number => {
  const br = new Date(agora.getTime() - BRT);
  return Date.UTC(br.getUTCFullYear(), br.getUTCMonth() - mesesAtras, 1) + BRT;
};

/**
 * MRR só conta assinatura de verdade (paga pelo Asaas): plano "à mão" para
 * parceiro ou teste não é receita, e somá-lo faria o número mentir para quem
 * olha (inclusive um investidor). Churn é de quem já tinha pago — a assinatura
 * criada e nunca paga que caiu não é cliente perdido, é venda que não fechou.
 */
export function metricasDeReceita(assinaturas: AssinaturaParaMetricas[], agora: Date): MetricasDeReceita {
  const vivas = assinaturas.filter((a) => a.status === "ativa" || a.status === "atrasada");
  const ativas = vivas.filter((a) => a.status === "ativa");
  const atrasadas = vivas.filter((a) => a.status === "atrasada");
  const soma = (l: AssinaturaParaMetricas[]) => Math.round(l.reduce((s, a) => s + (Number.isFinite(a.valor) ? a.valor : 0), 0) * 100) / 100;
  const mrr = soma(ativas);
  const pagantes = vivas.length;
  const arpa = pagantes ? Math.round((soma(vivas) / pagantes) * 100) / 100 : 0;

  // Churn de um mês: das que já tinham pago e estavam vivas no começo do mês,
  // quantas foram canceladas dentro dele.
  const churnDoMes = (mesesAtras: number) => {
    const ini = inicioDoMesBr(agora, mesesAtras), fim = mesesAtras === 0 ? agora.getTime() : inicioDoMesBr(agora, mesesAtras - 1);
    // "Já tinha pago" é pelo 1º pagamento: o último anda todo mês, e quem paga
    // em dia sairia da base justamente no mês em que pagou.
    const pagouAntes = (a: AssinaturaParaMetricas) => {
      const p = a.primeiroPagamentoEm ?? a.ultimoPagamentoEm;
      return !!p && p.getTime() < ini;
    };
    const viviaNoInicio = assinaturas.filter((a) => a.criadoEm.getTime() < ini && pagouAntes(a)
      && (a.status !== "cancelada" || a.atualizadoEm.getTime() >= ini));
    const canceladas = viviaNoInicio.filter((a) => a.status === "cancelada" && a.atualizadoEm.getTime() >= ini && a.atualizadoEm.getTime() < fim);
    return { base: viviaNoInicio.length, canceladas: canceladas.length };
  };
  const este = churnDoMes(0);
  const churnMes = este.base ? Math.round((este.canceladas / este.base) * 1000) / 10 : null;
  const tres = [0, 1, 2].map(churnDoMes);
  const base3 = tres.reduce((s, m) => s + m.base, 0), canc3 = tres.reduce((s, m) => s + m.canceladas, 0);
  const churnMedio3m = base3 ? canc3 / base3 : null; // fração por mês
  const ltv = churnMedio3m && churnMedio3m > 0 && arpa > 0 ? Math.round((arpa / churnMedio3m) * 100) / 100 : null;
  const taxasDasLojas = Math.round(ativas.reduce((s, a) => s + (Number.isFinite(a.taxa) ? a.taxa! : 0), 0) * 100) / 100;
  return {
    taxasDasLojas, mrrLiquido: Math.round((mrr - taxasDasLojas) * 100) / 100,
    mrr, emRisco: soma(atrasadas), pagantes, atrasadas: atrasadas.length, arpa,
    churnMes, canceladasNoMes: este.canceladas, pagantesNoInicioDoMes: este.base,
    ltv, churnMedio3m: churnMedio3m === null ? null : Math.round(churnMedio3m * 1000) / 10,
  };
}

// ── A máquina ───────────────────────────────────────────────────────────────
/** CPU do processo no intervalo, em % da capacidade (núcleos disponíveis). */
export function percentualDeCpu(usadoMicros: number, decorridoMs: number, nucleos: number): number {
  if (!(decorridoMs > 0) || !(nucleos > 0)) return 0;
  const pct = (usadoMicros / 1000 / decorridoMs / nucleos) * 100;
  return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
}

/** O limite do cgroup ("max" é sem limite) — ou null quando não dá para ler. */
export function limiteDoCgroup(texto: string | null | undefined): number | null {
  const t = String(texto ?? "").trim();
  if (!t || t === "max") return null;
  const n = Number(t);
  // cgroup v1 sem limite devolve um número absurdo (~9,2 exabytes).
  return Number.isFinite(n) && n > 0 && n < 2 ** 60 ? n : null;
}

/** "cpu.max" do cgroup v2 ("150000 100000" = 1,5 núcleo) — ou null. */
export function nucleosDoCgroup(texto: string | null | undefined): number | null {
  const [cota, periodo] = String(texto ?? "").trim().split(/\s+/);
  if (!cota || cota === "max" || !periodo) return null;
  const n = Number(cota) / Number(periodo);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** Percentil (0–100) de uma lista de números; null se vazia. */
export function percentil(valores: number[], p: number): number | null {
  if (!valores.length) return null;
  const ord = [...valores].sort((a, b) => a - b);
  const i = Math.min(ord.length - 1, Math.max(0, Math.ceil((p / 100) * ord.length) - 1));
  return ord[i]!;
}

export { DIA as UM_DIA_MS };

// ── O calendário de Brasília ────────────────────────────────────────────────
/** "AAAA-MM-DD" do dia em Brasília (UTC−3). */
export function diaBr(agora: Date | number): string {
  return new Date((typeof agora === "number" ? agora : agora.getTime()) - BRT).toISOString().slice(0, 10);
}
/** "AAAA-MM" do mês em Brasília. */
export function mesBr(agora: Date | number): string {
  return diaBr(agora).slice(0, 7);
}

// ── Os tokens de cada provedor ──────────────────────────────────────────────
// Cada um conta do seu jeito; aqui vira sempre entrada (o que mandamos) e
// saída (o que o modelo gerou — inclusive o "pensamento", que é cobrado como
// saída). Número que não vier, ou vier estragado, conta zero: um campo novo
// na resposta não pode derrubar a chamada que já deu certo.
export type Tokens = { entrada: number; saida: number };
const n = (v: unknown): number => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) && x > 0 ? Math.round(x) : 0;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** usageMetadata do Gemini (SDK ou REST). */
export function tokensDoGemini(uso: unknown): Tokens {
  const u = obj(uso);
  return { entrada: n(u.promptTokenCount) + n(u.toolUsePromptTokenCount), saida: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount) };
}
/** usage da OpenAI e das compatíveis (Groq, OpenRouter). */
export function tokensDaOpenAi(uso: unknown): Tokens {
  const u = obj(uso);
  return { entrada: n(u.prompt_tokens), saida: n(u.completion_tokens) };
}
/** usage da Anthropic: o cache (gravado e lido) também é entrada. */
export function tokensDaAnthropic(uso: unknown): Tokens {
  const u = obj(uso);
  return { entrada: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens), saida: n(u.output_tokens) };
}

// ── O erro que pode aparecer na tela ────────────────────────────────────────
/**
 * Uma linha, curta e sem segredo: a mensagem de um SMTP ou de um provedor de
 * IA às vezes repete o usuário, o endereço com a chave (?key=) ou o token. O
 * Command Center mostra o motivo da falha, nunca a credencial.
 */
export function limparErro(err: unknown, max = 180): string {
  const bruto = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
  const t = semSegredos(bruto)
    .replace(/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*)/g, "…") // JWT
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, "…") // qualquer sequência longa de cara de chave
    .replace(/(postgres(?:ql)?:\/\/)[^\s@]+@/gi, "$1…@") // usuário e senha de uma URL de banco
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t || "erro sem mensagem";
}

// ── Apagar os dados de uma empresa (LGPD) ───────────────────────────────────
/**
 * Toda tabela do banco está numa destas listas — o teste confere contra o
 * schema do Drizzle, e uma tabela nova que ninguém classificou derruba o
 * teste antes do deploy (e não fica esquecida na hora de apagar).
 *
 * A ordem é a de apagar: filhas antes das mães, a empresa por último.
 */
export const APAGAR_POR = {
  /** Dados da empresa, pela coluna owner_id. */
  owner_id: [
    "funil_mensagens", "funil_lead_state", "funil_aprovacoes", "funil_decisoes", "funil_leads", "funil_flows",
    "email_sequencia_leads", "email_sequencias", "visitas", "lead_history", "objecoes", "reunioes", "meetings", "proposta_followups", "followup_config", "email_lembretes", "email_agendados", "email_modelos", "servico_orcamentos", "produto_orcamentos", "barbearia_dias", "barbearia_metas", "barbearia_espera_ofertas", "barbearia_espera", "barbearia_link", "barbearia_cupons_usos", "barbearia_cupons", "consumo_clientes", "barbearia_retorno_contatos", "barbearia_memorias", "barbearia_clube_fechamentos", "barbearia_clube_visitas", "barbearia_clube_mensalidades", "barbearia_clube_assinantes", "barbearia_clube_planos", "barbearia_sinais", "barbearia_agenda_regras", "barbearia_fechamentos", "barbearia_vales", "barbearia_pix", "barbearia_comanda_itens", "barbearia_comandas", "barbearia_produtos", "barbearia_agendamentos", "barbearia_barbeiros", "barbearia_servicos", "barbearia_perfil", "servicos", "servicos_config", "asaas_pagamentos", "proposta_cobrancas", "asaas_contas", "captura_anuncios", "google_agenda_contas", "proposta_aceites", "proposals", "sales", "comissao_envios", "ia_uso_empresa", "ia_consumo_empresa", "ia_recargas", "ia_carteiras",
    "fin_lancamentos", "fin_recebedores", "financial_audit_logs", "mkt_gastos", "mkt_campanhas", "cs_registros", "cs_implantacoes", "teste_lembretes", "cart_registros", "cart_radar", "cart_contas",
    "contacts", "leads", "board_lists", "chat_messages", "private_messages", "notifications", "whatsapp_mensagens",
    "products", "sellers", "metric_snapshots", "resumos_semanais", "support_tickets",
    "plano_testes", "feature_flag_overrides", "settings", "audit_logs", "importacoes",
  ],
  /** Pela empresa (empresa_id). */
  empresa_id: ["acessos_plataforma", "cobranca_eventos", "assinaturas", "whatsapp_estado", "whatsapp_oficial", "feature_flag_empresas", "marca_empresa"],
  /** Pelos usuários da empresa (user_id). */
  user_id: ["sessions", "dois_fatores", "push_aparelhos"],
  /** Pela empresa (company_id) — users por último, a empresa depois. */
  company_id: ["user_permissions", "perfis_de_acesso", "users"],
  /** Pelos fluxos da empresa (flow_id). */
  flow_id: ["funil_flow_versoes"],
  /** Pelas importações da empresa (importacao_id): as linhas de arquivo à espera do processador. */
  importacao_id: ["importacao_linhas"],
  /** Pelos chamados de suporte da empresa (ticket_id): a conversa de cada um (issue #12). */
  ticket_id: ["support_mensagens"],
} as const;

/** Tabelas que não guardam dado de empresa nenhuma — ficam como estão. */
export const NAO_SAO_DE_EMPRESA = [
  "companies", // a própria empresa: apagada por último, à parte
  "feature_flags", "ia_consumo", "voz_consumo", "joe_memoria", "migracoes", "plano_recursos",
  "plataforma_ajustes", "plataforma_marcas", "push_tokens", "empresas_apagadas",
  "processo_dono", "processos", // a eleição do dono do WhatsApp (lib/processos.ts)
  // A demonstração sem cadastro: só os números de cada uma (abriu, mexeu,
  // cadastrou). A empresa de exemplo sai inteira pelo plano acima; esta linha
  // fica, sem dado de pessoa (lib/demonstracao.ts).
  "demonstracoes",
  // A apresentação ao vivo (melhorias-45): uma janela de horas do Command Center,
  // da plataforma, sem empresa nem pessoa (só o fim, o teto e quantos entraram).
  "demonstracao_apresentacoes",
  // O registro dos pedidos de exclusão de conta: fica depois de atendido, como
  // a lápide (lib/exclusao.ts) — a prova de que o pedido do titular foi cumprido.
  "pedidos_exclusao",
] as const;

/** O nome digitado confere com o da empresa? Sem diferença de maiúsculas e espaços nas pontas. */
export function confirmacaoDoNome(digitado: unknown, nome: string): boolean {
  const a = String(digitado ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  const b = String(nome ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  return !!a && a === b;
}

// ── A reautenticação (o "sudo" do Command Center) ──────────────────────────
/** Quanto tempo vale a confirmação da senha + código. */
export const ELEVACAO_MINUTOS = 5;
/** Senhas erradas seguidas até a confirmação esperar. */
export const SENHAS_ERRADAS_ATE_ESPERAR = 5;
export const ESPERA_SENHA_MINUTOS = 15;

/** Quanto falta para a elevação acabar (ms, nunca negativo); 0 = não está elevado. */
export function restanteDaElevacao(elevadoAte: Date | number | null | undefined, agora: number): number {
  const t = elevadoAte instanceof Date ? elevadoAte.getTime() : typeof elevadoAte === "number" ? elevadoAte : 0;
  return t > agora ? t - agora : 0;
}

// ── As chaves que o Command Center guarda (no banco, na linha da Matriz) ────
export type ChaveGuardada = {
  nome: string;
  /** O que para (ou passa a usar o padrão do servidor) sem ela. */
  uso: string;
  grupo: "ia" | "email" | "integracoes";
};
export const CHAVES_GUARDADAS = {
  gemini_key: { nome: "Gemini — chave principal", grupo: "ia", uso: "Copilot, JOE AI, análises e o motor do Funil de TODAS as empresas. Vazia, vale a GEMINI_API_KEY do servidor." },
  gemini_fallback_key: { nome: "Gemini — chave reserva", grupo: "ia", uso: "Entra sozinha quando a principal estoura a cota do dia; na virada do dia volta para a principal." },
  openai_key: { nome: "OpenAI — Command Center", grupo: "ia", uso: "O Agente JOE e as respostas de IA dentro do Command Center (as empresas usam a delas ou a do servidor)." },
  anthropic_key: { nome: "Anthropic — Command Center", grupo: "ia", uso: "O Agente JOE (Claude) dentro do Command Center." },
  email_pass: { nome: "SMTP da plataforma — senha", grupo: "email", uso: "Convites, redefinição de senha e resumo semanal, quando o servidor não tem SMTP_HOST/SMTP_USER/SMTP_PASS." },
  wpp_token: { nome: "WhatsApp Business — token", grupo: "integracoes", uso: "A API oficial do WhatsApp (Meta) da Matriz." },
  hubspot_token: { nome: "HubSpot — token", grupo: "integracoes", uso: "A integração com o HubSpot da Matriz." },
} as const satisfies Record<string, ChaveGuardada>;
export type NomeDaChave = keyof typeof CHAVES_GUARDADAS;
export function ehChaveGuardada(v: unknown): v is NomeDaChave {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(CHAVES_GUARDADAS, v);
}

/**
 * O valor novo de uma chave: uma linha só, sem espaço no meio, até 500
 * caracteres. Vazio é "remover". Devolve o erro em português quando não serve.
 */
export function valorDeChave(v: unknown): { ok: true; valor: string | null } | { ok: false; erro: string } {
  if (v === null || v === undefined) return { ok: true, valor: null };
  if (typeof v !== "string") return { ok: false, erro: "Envie o valor da chave como texto." };
  const t = v.trim();
  if (!t) return { ok: true, valor: null };
  if (t.length > 500) return { ok: false, erro: "Valor longo demais para uma chave (máximo de 500 caracteres)." };
  if (/\s/.test(t)) return { ok: false, erro: "A chave não pode ter espaço ou quebra de linha no meio — confira se colou só a chave." };
  if (t === "••••••••") return { ok: false, erro: "Isso é a máscara, não a chave. Cole o valor de verdade." };
  return { ok: true, valor: t };
}

// ── As variáveis do servidor (só existem ou não; o valor nunca sai) ────────
export type VariavelDoServidor = { nome: string; grupo: string; falta: string; obrigatoria?: boolean };
export const VARIAVEIS_DO_SERVIDOR: readonly VariavelDoServidor[] = [
  { nome: "DATABASE_URL", grupo: "Banco", obrigatoria: true, falta: "Nada funciona: o login e todos os dados moram no banco." },
  { nome: "SESSION_SECRET", grupo: "Segurança", obrigatoria: true, falta: "Os links de mídia do WhatsApp não podem ser assinados." },
  { nome: "SMTP_HOST", grupo: "E-mail", falta: "O e-mail da plataforma cai na conta de e-mail da Matriz (Ajustes & Chaves)." },
  { nome: "SMTP_USER", grupo: "E-mail", falta: "Idem: sem as três (HOST, USER, PASS), vale a conta da Matriz." },
  { nome: "SMTP_PASS", grupo: "E-mail", falta: "Idem: sem a senha, vale a conta da Matriz." },
  { nome: "ASAAS_API_KEY", grupo: "Cobrança", falta: "\u201cAssinar\u201d na tela de Planos abre um chamado em vez de cobrar." },
  { nome: "ASAAS_WEBHOOK_TOKEN", grupo: "Cobrança", falta: "Os avisos do Asaas são recusados; a conferência de 30 em 30 min ainda reconhece os pagamentos." },
  { nome: "GEMINI_API_KEY", grupo: "IA", falta: "Sem chave Gemini salva aqui também, a IA da plataforma para." },
  { nome: "OPENAI_API_KEY", grupo: "IA", falta: "O Agente JOE das empresas sem chave própria não tem a OpenAI." },
  { nome: "ANTHROPIC_API_KEY", grupo: "IA", falta: "O Agente JOE das empresas sem chave própria não tem o Claude." },
  { nome: "GROQ_API_KEY", grupo: "IA", falta: "Sem a reserva gratuita da Groq quando o Gemini cai." },
  { nome: "OPENROUTER_API_KEY", grupo: "IA", falta: "Sem a reserva gratuita da OpenRouter quando o Gemini cai." },
  { nome: "GOOGLE_TTS_API_KEY", grupo: "IA", falta: "A voz do JOE usa a voz do navegador." },
  { nome: "ELEVENLABS_API_KEY", grupo: "IA", falta: "O JOE fala com a voz de reserva, não com a voz dele na ElevenLabs." },
  { nome: "ALERTA_WHATSAPP", grupo: "Alertas", falta: "Vale o WhatsApp cadastrado em Ajustes & Chaves › Alerta de falhas." },
];

// ── Os provedores de IA, na ordem da tela ───────────────────────────────────
export const PROVEDORES_DE_IA = ["gemini", "openai", "anthropic", "groq", "openrouter", "meta"] as const;
export type ProvedorDeIa = (typeof PROVEDORES_DE_IA)[number];
export const NOME_DO_PROVEDOR_DE_IA: Record<ProvedorDeIa, string> = {
  gemini: "Google Gemini", openai: "OpenAI", anthropic: "Anthropic (Claude)", groq: "Groq", openrouter: "OpenRouter", meta: "Meta (Llama)",
};
export function ehProvedorDeIa(v: unknown): v is ProvedorDeIa {
  return typeof v === "string" && (PROVEDORES_DE_IA as readonly string[]).includes(v);
}

/** A cota mensal digitada: inteiro de tokens, 0/vazio = sem cota. */
export function cotaDigitada(v: unknown): { ok: true; cota: number | null } | { ok: false; erro: string } {
  if (v === null || v === undefined || v === "") return { ok: true, cota: null };
  const x = typeof v === "number" ? v : Number(String(v).replace(/[.\s_]/g, ""));
  if (!Number.isFinite(x) || x < 0) return { ok: false, erro: "A cota é um número de tokens por mês (ex.: 50000000)." };
  if (x > 1e13) return { ok: false, erro: "Cota grande demais." };
  return { ok: true, cota: Math.round(x) || null };
}

// ── "Status dos serviços": a lista que a tela mostra, já decidida ──────────
//
// O batimento diz se o serviço funcionou da última vez; a configuração diz se
// ele PODE funcionar. Sem conta de e-mail, o "Disparo de e-mails" nunca falha —
// nem tenta — e ficaria cinza, "aguardando", para sempre; a tela antiga de
// Saúde avisava isso em amarelo. Aqui os dois se juntam: a linha do serviço
// ganha o aviso da configuração que falta, e o que não é batimento (o banco,
// as sessões do WhatsApp, o alerta de falhas, os erros 500) entra como linha
// própria. A tela só desenha: a cor e a frase saem daqui.
export type GrupoDaLinha = "servico" | "rotina" | "config";
export type LinhaDeServico = {
  chave: string;
  nome: string;
  grupo: GrupoDaLinha;
  estado: EstadoDoServico;
  /** O estado em palavra, para a cor nunca falar sozinha: "em ordem", "atrasada", "pausado"… */
  rotulo: string;
  /** O que o serviço faz, ou o que foi medido agora. */
  detalhe: string;
  /** A configuração que falta, ou o que pede atenção. */
  aviso: string | null;
  /** O último erro (já sem segredo), quando o estado é falha. */
  erro: string | null;
  quando: string;
  /** "12 ok · 0 falhas" nas últimas 24 h. */
  conta: string;
};
export type BatimentoParaTela = {
  chave: string; nome: string; grupo: string; descricao: string; estado: EstadoDoServico;
  ultimoErro: string | null; quando: string; okNasUltimas24h: number; falhasNasUltimas24h: number;
};
export type FatosDaInfra = {
  banco: { ok: boolean; ms: number; codigo?: string | null; dica?: string | null; pct?: number | null };
  /** Só as empresas que de fato parearam o WhatsApp (whatsapp.ts, retratoDoWhatsapp); caidas = os nomes de quem caiu. */
  whatsapp: { sessoes: number; conectadas: number; caidas?: readonly string[] };
  /** Por onde sai o e-mail da plataforma agora (lib/email-plataforma.ts). */
  email: "servidor" | "matriz" | null;
  cobranca: { configurada: boolean; producao: boolean; semToken: boolean; ultimoAviso: number | null; avisosComErro: number };
  gemini: { configurada: boolean; reserva: boolean; principalEsgotadaHoje: boolean };
  /** O alerta de falhas (lib/alerta.ts): para onde vai e por onde pode sair agora. */
  alerta: { numero: string | null; email: string | null; whatsappPronto: boolean; emailPronto: boolean };
  erros500: number;
  /**
   * A eleição do dono do WhatsApp entre os processos (lib/processos.ts): o
   * modo, quantos processos estão no ar e quem é o dono. Sem ela, a linha não
   * aparece.
   */
  processos?: { modo: string; vivos: number; donoPid: number | null; sairam24h: number };
};

/** A linha "Dono do WhatsApp" do quadro de status (lib/processos.ts). */
export function linhaDosProcessos(p: NonNullable<FatosDaInfra["processos"]>): LinhaDeServico | null {
  const base = { chave: "processos", nome: "Dono do WhatsApp", grupo: "servico" as GrupoDaLinha, erro: null, quando: "agora" };
  const reinicios = p.sairam24h > 0 ? `${num(p.sairam24h)} ${plural(p.sairam24h, "processo saiu", "processos saíram")} em 24 h` : "";
  if (p.modo === "sem banco") return null;
  if (p.modo === "desligada") {
    return { ...base, estado: "desligado", rotulo: "eleição desligada", conta: "",
      detalhe: "Cada processo do JOE cuida do WhatsApp sozinho (JOE_ELEICAO=desligada nas variáveis do servidor).",
      aviso: "Com mais de um processo no ar, o WhatsApp de cada empresa pode cair e voltar em revezamento. Tire JOE_ELEICAO das variáveis do servidor para ligar a eleição de novo." };
  }
  if (p.modo === "parada por erro") {
    return { ...base, estado: "falha", rotulo: "sem eleição", conta: reinicios,
      detalhe: "A eleição não conseguiu usar o banco: este processo cuida do WhatsApp sozinho, como antes.",
      aviso: "Procure [processos] no log do servidor para ver o erro do banco." };
  }
  if (p.donoPid === null) {
    return { ...base, estado: "falha", rotulo: "sem dono", conta: reinicios,
      detalhe: `${num(p.vivos)} ${plural(p.vivos, "processo no ar", "processos no ar")}, nenhum com o WhatsApp agora.`,
      aviso: "Um deles assume em até 30 segundos. Se continuar assim, confira a conexão com o banco." };
  }
  return { ...base, estado: "ok", rotulo: "em ordem", aviso: null, conta: reinicios,
    detalhe: `${num(p.vivos)} ${plural(p.vivos, "processo no ar", "processos no ar")} · o WhatsApp e as rotinas estão com o processo ${p.donoPid}` };
}

const num = (x: number): string => Math.round(x).toLocaleString("pt-BR");
const plural = (q: number, um: string, varios: string): string => (q === 1 ? um : varios);
const pctBr = (p: number): string => String(Math.round(p * 10) / 10).replace(".", ",");
const juntar = (partes: Array<string | null | false | undefined>): string | null => partes.filter(Boolean).join(" · ") || null;

/** Pede atenção — sem esconder uma falha ou um desligado, que dizem mais. */
export function comAtencao(e: EstadoDoServico): EstadoDoServico {
  return e === "falha" || e === "desligado" ? e : "atencao";
}

/** A palavra de cada estado. Desligado pelo interruptor é "pausado"; a rotina em dia está "em dia". */
export function rotuloDoEstado(e: EstadoDoServico, grupo: GrupoDaLinha): string {
  switch (e) {
    case "ok": return grupo === "rotina" ? "em dia" : "em ordem";
    case "atencao": return "atenção";
    case "falha": return "falhando";
    case "aguardando": return "aguardando";
    case "desligado": return "pausado";
  }
}

export const SEM_EMAIL_DA_PLATAFORMA =
  "Sem conta de e-mail da plataforma: convites, redefinição de senha e resumo semanal não saem por e-mail. " +
  "Conecte uma conta em Ajustes & Chaves (ou defina SMTP_HOST, SMTP_USER e SMTP_PASS no servidor).";

export function servicosDaTela(batimentos: readonly BatimentoParaTela[], f: FatosDaInfra, agora: number): LinhaDeServico[] {
  const linhas: LinhaDeServico[] = [];

  // O banco: medido agora.
  const b = f.banco;
  const lento = b.ok && b.ms > 1_500;
  const cheio = b.ok && b.pct != null && b.pct >= 80;
  linhas.push({
    chave: "banco", nome: "Banco de dados", grupo: "servico",
    estado: !b.ok ? "falha" : lento || cheio ? "atencao" : "ok",
    rotulo: !b.ok ? "fora do ar" : lento ? "lento" : cheio ? "atenção" : "em ordem",
    detalhe: b.ok ? `responde em ${num(b.ms)} ms` : "não respondeu",
    aviso: b.ok ? juntar([
      lento && "lento: as telas vão demorar",
      cheio && `${pctBr(b.pct as number)}% do limite do plano do Supabase — passe de plano ou limpe dados antigos antes que as gravações parem`,
    ]) : null,
    erro: b.ok ? null : `${b.codigo || "sem resposta"}${b.dica ? ` — ${b.dica}` : ""}`,
    quando: "agora", conta: "",
  });

  // As sessões do WhatsApp: contadas agora, só entre as empresas que parearam.
  // Empresa que nunca conectou não é sessão caída — é só quem não usa.
  const w = f.whatsapp;
  const caidas = Math.max(0, w.sessoes - w.conectadas);
  const nomes = (w.caidas ?? []).filter(Boolean);
  const quem = nomes.length ? `${nomes.slice(0, 3).join(", ")}${nomes.length > 3 ? ` e mais ${num(nomes.length - 3)}` : ""}` : null;
  linhas.push({
    chave: "whatsapp_sessoes", nome: "Sessões do WhatsApp", grupo: "servico",
    estado: !w.sessoes ? "aguardando" : caidas ? "atencao" : "ok",
    rotulo: !w.sessoes ? "nenhuma" : caidas ? plural(caidas, "caiu", "caíram") : "em ordem",
    detalhe: !w.sessoes ? "nenhuma empresa com o WhatsApp conectado nesta instância"
      : `${num(w.conectadas)} de ${num(w.sessoes)} ${plural(w.sessoes, "empresa conectada", "empresas conectadas")}`,
    aviso: caidas
      ? `${quem ? `Caiu: ${quem}. ` : ""}O JOE tenta reconectar sozinho; se não voltar em alguns minutos, alguém da empresa precisa ler o QR code de novo na aba WhatsApp.`
      : null,
    erro: null, quando: "agora", conta: "",
  });
  const lp = f.processos ? linhaDosProcessos(f.processos) : null;
  if (lp) linhas.push(lp);

  // Os batimentos, com o que a configuração diz por cima.
  const doBatimento = (s: BatimentoParaTela): LinhaDeServico => {
    const grupo: GrupoDaLinha = s.grupo === "rotina" ? "rotina" : "servico";
    const l: LinhaDeServico = {
      chave: s.chave, nome: s.nome, grupo, estado: s.estado, rotulo: "",
      detalhe: s.descricao, aviso: null, erro: s.estado === "falha" ? s.ultimoErro : null, quando: s.quando,
      conta: s.okNasUltimas24h || s.falhasNasUltimas24h
        ? `${num(s.okNasUltimas24h)} ok · ${num(s.falhasNasUltimas24h)} ${plural(s.falhasNasUltimas24h, "falha", "falhas")}` : "",
    };
    let rotulo: string | null = null;
    if (l.grupo === "rotina" && !l.erro) {
      if (l.estado === "atencao") { rotulo = "atrasada"; l.aviso = `atrasada: rodou pela última vez ${s.quando}`; }
      else if (l.estado === "falha") { rotulo = "parada"; l.aviso = s.quando === "nunca" ? "parada: não rodou desde que o servidor subiu" : `parada: rodou pela última vez ${s.quando}`; }
    }
    switch (s.chave) {
      case "email":
        if (!f.email) {
          l.estado = comAtencao(l.estado);
          l.aviso = SEM_EMAIL_DA_PLATAFORMA;
          if (l.estado === "atencao") rotulo = "falta configurar";
        }
        else l.detalhe += f.email === "servidor" ? " Saem pelo SMTP do servidor." : " Saem pela conta de e-mail da Matriz.";
        break;
      case "ia": {
        const g = f.gemini;
        if (!g.configurada) {
          l.estado = comAtencao(l.estado);
          l.aviso = "Sem chave do Gemini da plataforma: o JOE e as análises só funcionam para quem cadastrou a própria chave.";
          if (l.estado === "atencao") rotulo = "falta configurar";
        } else if (g.principalEsgotadaHoje) {
          if (!g.reserva) { l.estado = comAtencao(l.estado); if (l.estado === "atencao") rotulo = "sem cota"; }
          l.aviso = g.reserva ? "A cota da chave principal do Gemini acabou hoje; a chave reserva está segurando."
            : "A cota da chave principal do Gemini acabou hoje e não há chave reserva.";
        }
        break;
      }
      case "resumo_semanal":
        if (!f.email) l.aviso = juntar([l.aviso, "sem conta de e-mail da plataforma, confere mas não tem por onde mandar"]);
        break;
      case "cobranca": {
        const c = f.cobranca;
        if (!c.configurada) {
          l.estado = "desligado";
          rotulo = "desligada";
          l.aviso = "Falta ASAAS_API_KEY: “Assinar” na tela de Planos abre um chamado no Suporte, como antes.";
          break;
        }
        l.detalhe = juntar([
          c.producao ? "Asaas em produção" : "Asaas em sandbox (cobranças de teste)",
          c.ultimoAviso ? `último aviso do Asaas ${haQuantoTempo(c.ultimoAviso, agora)}` : "nenhum aviso do Asaas recebido ainda",
        ]) as string;
        const avisos = juntar([
          c.semToken && "Falta ASAAS_WEBHOOK_TOKEN: os avisos do Asaas são recusados (a conferência de 30 em 30 minutos ainda reconhece os pagamentos)",
          c.avisosComErro > 0 && `${num(c.avisosComErro)} ${plural(c.avisosComErro, "aviso do Asaas", "avisos do Asaas")} com erro nos últimos 7 dias — o Asaas reenvia sozinho`,
        ]);
        if (avisos) { l.estado = comAtencao(l.estado); l.aviso = juntar([l.aviso, avisos]); }
        break;
      }
    }
    l.rotulo = rotulo ?? rotuloDoEstado(l.estado, grupo);
    return l;
  };
  for (const s of batimentos) if (s.grupo !== "rotina") linhas.push(doBatimento(s));
  for (const s of batimentos) if (s.grupo === "rotina") linhas.push(doBatimento(s));

  // A configuração que vigia o resto.
  linhas.push({ chave: "alerta", nome: "Alerta de falhas", grupo: "config", erro: null, quando: "", conta: "", ...estadoDoAlerta(f.alerta) });
  const e5 = Math.max(0, f.erros500 | 0);
  linhas.push({
    chave: "erros500", nome: "Erros do servidor", grupo: "config", estado: e5 ? "atencao" : "ok", rotulo: e5 ? "atenção" : "nenhum",
    detalhe: e5 ? "Respostas de erro (500) nesta instância." : "Nenhuma resposta de erro (500) nas últimas 24 h nesta instância.",
    aviso: e5 ? `${num(e5)} ${plural(e5, "resposta de erro (500)", "respostas de erro (500)")} nas últimas 24 h — o detalhe está no log do servidor` : null,
    erro: null, quando: "", conta: e5 ? `${num(e5)} em 24 h` : "",
  });
  return linhas;
}

/** O resumo no canto do painel: "2 falhando · 1 pede atenção", ou "tudo em ordem". */
export function resumoDosServicos(linhas: readonly Pick<LinhaDeServico, "estado">[]): { falhando: number; atencao: number; texto: string } {
  const falhando = linhas.filter((l) => l.estado === "falha").length;
  const atencao = linhas.filter((l) => l.estado === "atencao").length;
  const pede = atencao ? `${atencao} ${plural(atencao, "pede", "pedem")} atenção` : "";
  const texto = falhando ? juntar([`${falhando} falhando`, pede]) as string : pede || "tudo em ordem";
  return { falhando, atencao, texto };
}

// ── O alerta de falhas: para onde vai e por onde sai ────────────────────────
//
// Uma falha grave do servidor (exceção não tratada) vira uma mensagem no
// WhatsApp do Master Admin. Sai pelo WhatsApp de uma empresa de Master Admin
// (a Matriz) — NUNCA pelo de um cliente: antes saía pela "primeira empresa
// conectada", e um erro do servidor podia ir parar no WhatsApp de um cliente.
// Sem WhatsApp da Matriz conectado, vai por e-mail (a conta da plataforma).

/** O WhatsApp digitado, no formato do envio: 55 + DDD + número ("31991727502" → "5531991727502"). */
export function numeroDoAlerta(v: unknown): { ok: true; numero: string | null } | { ok: false; erro: string } {
  if (v === null || v === undefined) return { ok: true, numero: null };
  if (typeof v !== "string" && typeof v !== "number") return { ok: false, erro: "Envie o número como texto." };
  const d = String(v).replace(/\D/g, "");
  const invalido = { ok: false as const, erro: "Número inválido: use DDD + número, como 31 99999-8888." };
  if (!d) return String(v).trim() ? invalido : { ok: true, numero: null };
  const brasil = (n: string) => {
    const ddd = n.slice(2, 4), resto = n.slice(4);
    if (!/^[1-9][1-9]$/.test(ddd)) return invalido;
    if (resto.length === 9 && resto[0] !== "9") return invalido; // celular começa com 9
    if (resto.length === 8 && !/^[2-5]/.test(resto)) return invalido; // fixo: 2 a 5
    return { ok: true as const, numero: n };
  };
  // Com "+" na frente, o código do país já veio: de fora do Brasil, vale como está.
  if (String(v).trim().startsWith("+")) {
    if (d.startsWith("55")) return d.length === 12 || d.length === 13 ? brasil(d) : invalido;
    return d.length >= 8 && d.length <= 15 ? { ok: true, numero: d } : invalido;
  }
  if (d.length === 10 || d.length === 11) return brasil("55" + d);
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) return brasil(d);
  if (!d.startsWith("55") && d.length >= 12 && d.length <= 15) return { ok: true, numero: d }; // de fora, com o código do país
  return invalido;
}

/** "5531991727502" → "+55 31 99172-7502". */
export function numeroFormatado(n: string): string {
  const d = n.replace(/\D/g, "");
  if (d.startsWith("55") && d.length === 13) return `+55 ${d.slice(2, 4)} ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.startsWith("55") && d.length === 12) return `+55 ${d.slice(2, 4)} ${d.slice(4, 8)}-${d.slice(8)}`;
  return `+${d}`;
}

/** O e-mail de reserva do alerta (vazio = nenhum). */
export function emailDoAlerta(v: unknown): { ok: true; email: string | null } | { ok: false; erro: string } {
  if (v === null || v === undefined) return { ok: true, email: null };
  if (typeof v !== "string") return { ok: false, erro: "Envie o e-mail como texto." };
  const t = v.trim();
  if (!t) return { ok: true, email: null };
  if (t.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { ok: false, erro: "E-mail inválido." };
  return { ok: true, email: t.toLowerCase() };
}

/** Por qual WhatsApp o alerta sai: a primeira empresa de Master Admin que estiver conectada — nunca um cliente. */
export function escolherRemetenteDoAlerta(conectadas: readonly number[], daCasa: readonly number[]): number | null {
  const ligadas = new Set(conectadas);
  for (const id of daCasa) if (ligadas.has(id)) return id;
  return null;
}

const MESMO_NUMERO = "use na Matriz um número diferente do seu: mensagem de você para você chega sem notificação";

/** A linha "Alerta de falhas" do Status dos serviços. */
export function estadoDoAlerta(a: FatosDaInfra["alerta"]): Pick<LinhaDeServico, "estado" | "rotulo" | "detalhe" | "aviso"> {
  const zap = a.numero ? `WhatsApp ${numeroFormatado(a.numero)}` : null;
  const emailOk = !!a.email && a.emailPronto;
  if (!a.numero && !a.email) {
    return { estado: "atencao", rotulo: "falta configurar", detalhe: "Avisa no seu WhatsApp quando o servidor tem uma falha grave.",
      aviso: "Cadastre o seu WhatsApp em Ajustes & Chaves › Alerta de falhas: hoje uma falha grave do servidor só fica no log." };
  }
  if (a.numero && a.whatsappPronto) {
    return { estado: "ok", rotulo: "ligado", detalhe: `Falhas graves chegam no ${zap}${a.email ? ` (e-mail ${a.email} de reserva)` : ""}.`, aviso: null };
  }
  if (a.numero) {
    if (emailOk) {
      return { estado: "atencao", rotulo: "só por e-mail", detalhe: `Destino: ${zap}; até a Matriz conectar o WhatsApp, vai para ${a.email}.`,
        aviso: `A Matriz não tem WhatsApp conectado: até conectar, o alerta vai por e-mail. Conecte na aba WhatsApp da Matriz — ${MESMO_NUMERO}.` };
    }
    return { estado: "falha", rotulo: "sem canal", detalhe: `Destino: ${zap}.`,
      aviso: `Nenhum alerta sai: a Matriz não tem WhatsApp conectado${a.email ? " e o e-mail da plataforma não está configurado" : " e não há e-mail de reserva"}.` };
  }
  return emailOk
    ? { estado: "ok", rotulo: "por e-mail", detalhe: `Falhas graves chegam no e-mail ${a.email}.`, aviso: null }
    : { estado: "falha", rotulo: "sem canal", detalhe: `Destino: e-mail ${a.email}.`, aviso: "Nenhum alerta sai: o e-mail da plataforma não está configurado." };
}

