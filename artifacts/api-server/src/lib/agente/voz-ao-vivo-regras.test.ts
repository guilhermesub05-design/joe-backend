import { test } from "node:test";
import assert from "node:assert/strict";
import { corpoDoToken, setupDaConversa, tokensDoUso, enderecosAoVivo } from "./voz-ao-vivo-regras.ts";

test("token efêmero: uma conversa, 30 min de ligação, 2 min para abrir, sem travar o setup (o JOE vai no setup)", () => {
  const c = corpoDoToken("gemini-3.8-live", Date.parse("2026-12-31T00:00:00Z"));
  assert.equal(c.uses, 1);
  assert.equal(c.expireTime, "2026-12-31T00:30:00.000Z");
  assert.equal(c.newSessionExpireTime, "2026-12-31T00:02:00.000Z");
  assert.deepEqual(Object.keys(c).sort(), ["expireTime", "newSessionExpireTime", "uses"]);
  assert.match(enderecosAoVivo({}, "v1alpha").ws, /v1alpha\.GenerativeService\.BidiGenerateContentConstrained$/);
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
