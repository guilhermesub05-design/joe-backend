import { test } from "node:test";
import assert from "node:assert/strict";
import { corpoDoToken, setupDaConversa, tokensDoUso, enderecosAoVivo } from "./voz-ao-vivo-regras.ts";

test("token efêmero: uma conversa, 15 min de ligação, 1 min para abrir, com o setup TRAVADO (modelo, instrução, ferramentas)", () => {
  const setup = setupDaConversa({ modelo: "m", voz: "Charon", instrucao: "JOE", ferramentas: [{ name: "ler_funil", description: "d", parameters: {} }], retomar: "h" }).setup;
  const c = corpoDoToken(setup, Date.parse("2026-12-31T00:00:00Z"));
  assert.equal(c.uses, 1);
  assert.equal(c.expireTime, "2026-12-31T00:15:00.000Z");
  assert.equal(c.newSessionExpireTime, "2026-12-31T00:01:00.000Z");
  assert.equal((c.bidiGenerateContentSetup as { model: string }).model, "models/m");
  assert.equal(((c.bidiGenerateContentSetup as { systemInstruction: { parts: { text: string }[] } }).systemInstruction.parts[0]).text, "JOE");
  assert.ok(!("sessionResumption" in c.bidiGenerateContentSetup));
  assert.match(c.fieldMask, /model/); assert.match(c.fieldMask, /systemInstruction/); assert.match(c.fieldMask, /tools/);
  assert.match(enderecosAoVivo({}, "v1alpha").ws, /v1alpha\.GenerativeService\.BidiGenerateContentConstrained$/);
});
test("consumo pelo relógio do servidor, com teto no tempo do token", async () => {
  const { tokensPeloTempo } = await import("./voz-ao-vivo-regras.ts");
  assert.deepEqual(tokensPeloTempo(60), { entrada: 1500, saida: 720 });
  assert.deepEqual(tokensPeloTempo(-5), { entrada: 0, saida: 0 });
  assert.deepEqual(tokensPeloTempo(99_999), tokensPeloTempo(15 * 60));
});
test("setup: modelo, voz, instrução, ferramentas, transcrição, interrupção e retomada", () => {
  const s = setupDaConversa({ modelo: "m", voz: "Charon", instrucao: "oi", ferramentas: [{ name: "ler_funil", description: "d", parameters: {} }], retomar: "h1" }).setup;
  assert.equal(s.model, "models/m");
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Charon");
  assert.equal(s.tools[0]!.functionDeclarations[0]!.name, "ler_funil");
  assert.equal(s.realtimeInputConfig.activityHandling, "START_OF_ACTIVITY_INTERRUPTS");
  assert.equal(s.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity, "START_SENSITIVITY_LOW");
  assert.equal(s.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 800);
  assert.deepEqual(s.sessionResumption, { handle: "h1" });
  assert.ok(s.inputAudioTranscription && s.outputAudioTranscription);
});
test("uso: só números inteiros e positivos, com teto; endereços trocáveis por variável", () => {
  assert.deepEqual(tokensDoUso({ entrada: "1200.7", saida: -5 }), { entrada: 1200, saida: 0 });
  assert.deepEqual(tokensDoUso({ entrada: 1e12, saida: 1 }), { entrada: 5_000_000, saida: 1 });
  const e = enderecosAoVivo({ IA_LIVE_BASE: "http://x/live/" });
  assert.equal(e.token, "http://x/live/v1beta/auth_tokens");
  assert.match(e.ws, /^ws:\/\/x\/live\/ws\/google\.ai\.generativelanguage\.v1beta\.GenerativeService\.BidiGenerateContentConstrained$/);
});
