// Scripts humanizados do Funil de Vendas — a parte do módulo que mais precisa
// soar como gente e não como automação. Usados nos dois momentos de maior risco
// de soar robótico: a primeira abordagem e a transição pro humano.
//
// São o fallback que SEMPRE funciona, mesmo sem Gemini disponível — o engine.ts
// tenta gerar algo mais dinâmico com IA nos estágios intermediários, mas a
// primeira mensagem e a mensagem de handoff usam sempre estes templates, porque
// são os dois pontos onde uma resposta atrasada ou genérica custa mais caro.

export interface ScriptContext {
  primeiroNome: string;
  empresaVendedora: string;
  origemLead?: string | null;
  segmento?: string | null;
}

function primeiroNomeDe(nomeCompleto: string): string {
  return (nomeCompleto || "").trim().split(/\s+/)[0] || "tudo bem";
}

export function buildContext(nomeLead: string, empresaVendedora: string, origemLead?: string | null, segmento?: string | null): ScriptContext {
  return { primeiroNome: primeiroNomeDe(nomeLead), empresaVendedora, origemLead, segmento };
}

// Primeira mensagem — dispara assim que o lead entra na Prospecção (ToFu).
export function primeiraAbordagem(ctx: ScriptContext): string {
  const origem = ctx.origemLead ? ` Vi que você deu uma olhada em ${ctx.origemLead} —` : "";
  const dor = ctx.segmento ? `com ${ctx.segmento}` : "nessa área";
  return `Oi, ${ctx.primeiroNome}! Aqui é o JOE, da ${ctx.empresaVendedora}.${origem} antes de mais nada: hoje, o que mais pesa aí no dia a dia ${dor}? Falta de tempo, de processo, ou de gente pra tocar isso?`;
}

// Disparada quando o lead não responde em 24h — reengaja sem soar cobrando.
export function reengajamento(ctx: ScriptContext): string {
  const assunto = ctx.segmento ? `sobre ${ctx.segmento}` : "sobre aquilo";
  return `Oi, ${ctx.primeiroNome}, tudo bem? Não quero encher sua caixa de mensagem — só passando pra saber se ainda faz sentido pra você a gente continuar essa conversa ${assunto}.`;
}

// Transição pro humano — dispara no exato instante do Smart Handoff. É a última
// coisa que o bot diz antes de ficar em silêncio.
export function mensagemHandoff(ctx: ScriptContext, nomeVendedor: string): string {
  const seg = ctx.segmento ? `, que cuida de ${ctx.segmento} por aqui` : "";
  return `Perfeito, ${ctx.primeiroNome}. Pelo que você me contou, já faz sentido eu te colocar direto com ${nomeVendedor}${seg} — ela(e) já está vendo nossa conversa e continua com você a partir daqui.`;
}

// Resposta neutra usada só quando a IA (Gemini + fallback gratuito) falha por
// completo no meio da conversa — garante que o lead NUNCA fica sem resposta,
// mesmo numa indisponibilidade total dos provedores de IA.
export function respostaDeContingencia(ctx: ScriptContext): string {
  return `Entendi, ${ctx.primeiroNome}. Só um instante que eu confirmo isso com nosso time e já te retorno por aqui.`;
}

// Fallback de áudio — transcrição vazia ou de baixa confiança. Nunca vira uma
// classificação "no escuro"; pede pra repetir ou digitar, sem gastar um turno
// da árvore de decisão.
export function respostaFallbackAudio(ctx: ScriptContext): string {
  return `${ctx.primeiroNome}, não consegui entender direito esse áudio — pode repetir, ou prefere só digitar mesmo? Do jeito que for melhor pra você.`;
}

// Memória temporal — o lead deu um horário claro pra voltar ("volto às 14h").
// O funil pausa sem soar como se estivesse ignorando ou cobrando resposta.
export function respostaAdiada(ctx: ScriptContext): string {
  return `Combinado, ${ctx.primeiroNome}. Te chamo de novo nesse horário, sem pressa.`;
}
