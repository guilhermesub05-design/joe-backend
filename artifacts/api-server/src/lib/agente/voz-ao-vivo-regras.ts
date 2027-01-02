// A conversa por voz ao vivo do JOE AI (Gemini Live): o navegador fala direto com o Google por um token efêmero
// que o servidor cria; as ferramentas (só leitura) rodam no servidor, com o alcance de quem fala. Puro.
export const MODELO_AO_VIVO_PADRAO = "gemini-3.8-live";
export const VOZ_AO_VIVO_PADRAO = "Charon";
/** O token vale para abrir UMA conversa em até 1 minuto, e a conversa dura até 15 minutos. */
export const MINUTOS_DO_TOKEN = 15;
/** Consumo medido no servidor pelo relógio da ligação (não pelo que o navegador declara): tokens de áudio por segundo. */
export const TOKENS_POR_SEGUNDO = { entrada: 25, saida: 12 };
/** Tokens de uma ligação pelo tempo que ela durou (segundos, no relógio do servidor). */
export function tokensPeloTempo(segundos: number) {
  const s = Math.max(0, Math.min(segundos, MINUTOS_DO_TOKEN * 60));
  return { entrada: Math.round(s * TOKENS_POR_SEGUNDO.entrada), saida: Math.round(s * TOKENS_POR_SEGUNDO.saida) };
}

export function enderecosAoVivo(env: Record<string, string | undefined> = process.env, versao: "v1beta" | "v1alpha" = "v1beta") {
  const base = (env.IA_LIVE_BASE ?? "https://generativelanguage.googleapis.com").trim().replace(/\/+$/, "");
  const ws = (env.IA_LIVE_WS ?? base.replace(/^http/, "ws")).trim().replace(/\/+$/, "");
  return {
    token: `${base}/${versao}/auth_tokens`,
    ws: `${ws}/ws/google.ai.generativelanguage.${versao}.GenerativeService.BidiGenerateContentConstrained`,
  };
}

/**
 * O pedido do token efêmero, com a configuração TRAVADA no token (bidiGenerateContentSetup + fieldMask): quem recebe
 * o token não troca o modelo, a instrução, as ferramentas nem a voz. Só a retomada da conversa fica livre. O token vale
 * uma conversa, aberta em até 1 minuto, com até MINUTOS_DO_TOKEN de ligação.
 */
export const CAMPOS_TRAVADOS = ["model", "generationConfig", "systemInstruction", "tools", "inputAudioTranscription", "outputAudioTranscription", "realtimeInputConfig", "contextWindowCompression"];
export function corpoDoToken(setup: Record<string, unknown>, agora: number = Date.now()) {
  const travado = Object.fromEntries(Object.entries(setup).filter(([k]) => CAMPOS_TRAVADOS.includes(k)));
  return {
    uses: 1,
    expireTime: new Date(agora + MINUTOS_DO_TOKEN * 60_000).toISOString(),
    newSessionExpireTime: new Date(agora + 60_000).toISOString(),
    bidiGenerateContentSetup: travado,
    fieldMask: Object.keys(travado).join(","),
  };
}

type Declaracao = { name: string; description: string; parameters: Record<string, unknown> };
/** A primeira mensagem da conversa (setup): o JOE, a voz, as ferramentas de leitura e a transcrição dos dois lados. */
export function setupDaConversa(o: { modelo: string; voz: string; instrucao: string; ferramentas: Declaracao[]; retomar?: string | null }) {
  return {
    setup: {
      model: `models/${o.modelo}`,
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voz } } } },
      systemInstruction: { parts: [{ text: o.instrucao }] },
      tools: o.ferramentas.length ? [{ functionDeclarations: o.ferramentas }] : [],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Menos falso "você me interrompeu" (ruído, eco da própria voz) e sem cortar quem faz uma pausa curta.
      realtimeInputConfig: {
        automaticActivityDetection: { startOfSpeechSensitivity: "START_SENSITIVITY_LOW", endOfSpeechSensitivity: "END_SENSITIVITY_LOW", prefixPaddingMs: 120, silenceDurationMs: 800 },
        activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
      },
      sessionResumption: o.retomar ? { handle: o.retomar } : {},
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}

/** Uso da conversa (o usageMetadata do Live) em tokens de entrada e saída, para a carteira e a tabela por provedor. */
export function tokensDoUso(u: unknown): { entrada: number; saida: number } {
  const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  const x = (u ?? {}) as Record<string, unknown>;
  return { entrada: Math.min(n(x.entrada), 5_000_000), saida: Math.min(n(x.saida), 5_000_000) };
}
