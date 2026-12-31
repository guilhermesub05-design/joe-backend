// A conversa por voz ao vivo do JOE AI (Gemini Live): o navegador fala direto com o Google por um token efêmero
// que o servidor cria; as ferramentas (só leitura) rodam no servidor, com o alcance de quem fala. Puro.
export const MODELO_AO_VIVO_PADRAO = "gemini-3.8-live";
export const VOZ_AO_VIVO_PADRAO = "Charon";
/** O token vale para abrir UMA conversa em até 2 minutos, e a conversa dura até 30 minutos (o Live reconecta com o mesmo). */
export const MINUTOS_DO_TOKEN = 30;

export function enderecosAoVivo(env: Record<string, string | undefined> = process.env, versao: "v1beta" | "v1alpha" = "v1beta") {
  const base = (env.IA_LIVE_BASE ?? "https://generativelanguage.googleapis.com").trim().replace(/\/+$/, "");
  const ws = (env.IA_LIVE_WS ?? base.replace(/^http/, "ws")).trim().replace(/\/+$/, "");
  return {
    token: `${base}/${versao}/auth_tokens`,
    ws: `${ws}/ws/google.ai.generativelanguage.${versao}.GenerativeService.BidiGenerateContentConstrained`,
  };
}

/**
 * O pedido do token efêmero. Sem travar a configuração no token: na API REST, mandar a configuração no token
 * (bidiGenerateContentSetup) faz o Google ignorar o setup da conversa — e é no setup que vão o JOE, a voz e as
 * ferramentas. O token vale uma conversa, aberta em até 2 minutos, com até 30 minutos de ligação.
 */
export function corpoDoToken(_modelo: string, agora: number = Date.now()) {
  return {
    uses: 1,
    expireTime: new Date(agora + MINUTOS_DO_TOKEN * 60_000).toISOString(),
    newSessionExpireTime: new Date(agora + 2 * 60_000).toISOString(),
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
