// ─────────────────────────────────────────────────────────────────────────────
// O batimento de cada serviço (Command Center › Infraestrutura › Serviços)
//
// Cada rotina e cada saída do JOE avisa aqui quando trabalhou (bater) e
// quando falhou (falhou). A luz verde/amarela/vermelha da tela sai disso, pela
// regra pura estadoDoBatimento (command-center-regras.ts):
//
//   · rotinas com intervalo (o Funil de minuto em minuto, a cobrança de meia
//     em meia hora): em dia, atrasada ou parada, conforme o último batimento;
//   · serviços por evento (e-mail, WhatsApp, Copilot): vale o último
//     resultado — passar uma semana sem mandar e-mail não é defeito.
//
// Fica na memória desta instância, de propósito: é o retrato do processo que
// está respondendo, e um banco a mais para cada batimento de minuto seria
// custo sem ganho. Depois de um reinício, cada serviço começa "aguardando".
//
// A virada para falha (e a volta) vai para a auditoria da plataforma — uma vez
// por virada, não uma por falha: o SMTP fora do ar não vira mil linhas.
// ─────────────────────────────────────────────────────────────────────────────
import { estadoDoBatimento, haQuantoTempo, limparErro, type EstadoDoServico } from "./command-center-regras";
import { auditarPlataforma } from "./auditoria-plataforma";
import { NO_AR_DESDE } from "./saude";

const MIN = 60_000;

export const SERVICOS = {
  whatsapp_envio: { nome: "WhatsApp — envio", grupo: "servico", descricao: "Mensagens que saem pelas sessões conectadas (disparos, respostas, Funil)." },
  whatsapp_recebe: { nome: "WhatsApp — recebimento", grupo: "servico", descricao: "Mensagens que chegam nas sessões conectadas (o que alimenta a Caixa e o Funil)." },
  email: { nome: "Disparo de e-mails", grupo: "servico", descricao: "Os e-mails da plataforma: convites, redefinição de senha e resumo semanal." },
  copilot: { nome: "JOE Copilot — análises", grupo: "servico", descricao: "Análise das reuniões gravadas e do modo ao vivo." },
  ia: { nome: "IA da plataforma", grupo: "servico", descricao: "As chamadas de IA de todas as empresas (Gemini e reservas)." },
  funil: { nome: "Funil — retomadas", grupo: "rotina", intervaloMs: MIN, descricao: "Retoma os leads que pediram para voltar mais tarde (de minuto em minuto)." },
  fluxos: { nome: "Construtor de fluxos — prazos", grupo: "rotina", intervaloMs: MIN, descricao: "Os nós de espera e o “não respondeu em X min” (de minuto em minuto)." },
  resumo_semanal: { nome: "Resumo semanal", grupo: "rotina", intervaloMs: 10 * MIN, descricao: "Confere de 10 em 10 min se é hora de mandar o resumo da semana." },
  teste_lembretes: { nome: "Teste grátis — dicas", grupo: "rotina", intervaloMs: 10 * MIN, descricao: "Manda as dicas do 1º, 3º, 7º e 12º dia para quem se cadastrou pelo site (de 10 em 10 min)." },
  demonstracoes: { nome: "Demonstração — limpeza", grupo: "rotina", intervaloMs: 10 * MIN, descricao: "Apaga as empresas de exemplo das demonstrações vencidas (de 10 em 10 min)." },
  cobranca: { nome: "Cobrança — conferência no Asaas", grupo: "rotina", intervaloMs: 30 * MIN, descricao: "Suspende quem passou da carência e confere pagamentos sem aviso." },
  push: { nome: "Notificações no celular — envio", grupo: "servico", descricao: "Os avisos que vão para os celulares e navegadores (Web Push e a Apple)." },
  notificacoes: { nome: "Notificações — fila", grupo: "rotina", intervaloMs: MIN, descricao: "Manda para os celulares os avisos do sino que chegaram (os lembretes da agenda na hora deles), de 30 em 30 s." },
} as const;
export type Servico = keyof typeof SERVICOS;

// As contas do dia vão por minuto ([minuto, quantos]): um disparo de 5 mil
// mensagens vira algumas dezenas de pares, não 5 mil números.
type Contagem = Array<[number, number]>;
type Registro = { ultimoOk: number | null; ultimaFalha: number | null; ultimoErro: string | null; ok24: Contagem; falhas24: Contagem; estadoAnunciado: "ok" | "falha" | null };
const registros = new Map<Servico, Registro>();
const reg = (s: Servico): Registro => {
  let r = registros.get(s);
  if (!r) { r = { ultimoOk: null, ultimaFalha: null, ultimoErro: null, ok24: [], falhas24: [], estadoAnunciado: null }; registros.set(s, r); }
  return r;
};

const JANELA = 24 * 60 * MIN;
function podar(lista: Contagem, agora: number): void {
  while (lista.length && lista[0]![0] < agora - JANELA) lista.shift();
}
function contar(lista: Contagem, agora: number): void {
  const minuto = Math.floor(agora / MIN) * MIN;
  const ultimo = lista[lista.length - 1];
  if (ultimo && ultimo[0] === minuto) ultimo[1]++;
  else lista.push([minuto, 1]);
  podar(lista, agora);
}
const soma = (lista: Contagem) => lista.reduce((t, [, q]) => t + q, 0);

// Só a VIRADA vai para a auditoria, e no máximo uma a cada 30 min por serviço.
const ultimoAnuncio = new Map<Servico, number>();
function anunciar(s: Servico, estado: "ok" | "falha", erro: string | null, agora: number): void {
  const r = reg(s);
  if (r.estadoAnunciado === estado) return;
  // A primeira notícia depois do boot só é anunciada se for falha.
  if (r.estadoAnunciado === null && estado === "ok") { r.estadoAnunciado = "ok"; return; }
  if ((ultimoAnuncio.get(s) ?? 0) > agora - 30 * MIN && estado === "falha") return;
  r.estadoAnunciado = estado;
  ultimoAnuncio.set(s, agora);
  void auditarPlataforma(estado === "falha"
    ? { evento: "SERVICO_FALHOU", detalhes: `${SERVICOS[s].nome} falhou: ${erro ?? "sem detalhe"}` }
    : { evento: "SERVICO_VOLTOU", detalhes: `${SERVICOS[s].nome} voltou a funcionar.` });
}

export function bater(s: Servico, agora = Date.now()): void {
  const r = reg(s);
  r.ultimoOk = agora;
  contar(r.ok24, agora);
  anunciar(s, "ok", null, agora);
}

export function falhou(s: Servico, err: unknown, agora = Date.now()): void {
  const r = reg(s);
  r.ultimaFalha = agora;
  r.ultimoErro = limparErro(err);
  contar(r.falhas24, agora);
  anunciar(s, "falha", r.ultimoErro, agora);
}

/** Para envolver uma rotina inteira: bate no fim, ou anota a falha. */
export async function comBatimento<T>(s: Servico, fazer: () => Promise<T>): Promise<T> {
  try {
    const r = await fazer();
    bater(s);
    return r;
  } catch (err) {
    falhou(s, err);
    throw err;
  }
}

export type RetratoDoServico = {
  chave: Servico; nome: string; grupo: string; descricao: string; intervaloMs: number | null;
  estado: EstadoDoServico; ultimoOk: string | null; ultimaFalha: string | null; ultimoErro: string | null;
  quando: string; okNasUltimas24h: number; falhasNasUltimas24h: number;
};

export function retratoDosServicos(desligados: ReadonlySet<Servico> = new Set(), agora = Date.now()): RetratoDoServico[] {
  return (Object.keys(SERVICOS) as Servico[]).map((s) => {
    const def = SERVICOS[s] as { nome: string; grupo: string; descricao: string; intervaloMs?: number };
    const r = reg(s);
    podar(r.ok24, agora);
    podar(r.falhas24, agora);
    const estado: EstadoDoServico = desligados.has(s)
      ? "desligado"
      : estadoDoBatimento({ ultimoOk: r.ultimoOk, ultimaFalha: r.ultimaFalha, intervaloMs: def.intervaloMs ?? null, bootEm: NO_AR_DESDE.getTime(), agora });
    const ultimo = Math.max(r.ultimoOk ?? 0, r.ultimaFalha ?? 0) || null;
    return {
      chave: s, nome: def.nome, grupo: def.grupo, descricao: def.descricao, intervaloMs: def.intervaloMs ?? null, estado,
      ultimoOk: r.ultimoOk ? new Date(r.ultimoOk).toISOString() : null,
      ultimaFalha: r.ultimaFalha ? new Date(r.ultimaFalha).toISOString() : null,
      ultimoErro: r.ultimaFalha && (!r.ultimoOk || r.ultimaFalha >= r.ultimoOk) ? r.ultimoErro : null,
      quando: haQuantoTempo(ultimo, agora),
      okNasUltimas24h: soma(r.ok24), falhasNasUltimas24h: soma(r.falhas24),
    };
  });
}

/** Só para os testes. */
export function zerarBatimentos(): void {
  registros.clear();
  ultimoAnuncio.clear();
}
