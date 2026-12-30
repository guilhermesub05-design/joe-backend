import { test } from "node:test";
import assert from "node:assert/strict";
import { encaixarContaDaEmpresa } from "./provedores.ts";

test("a conta de Minha IA vai para o lugar do provedor dela, sem a reserva da plataforma", () => {
  const base = { openai: "AQ.chave-da-empresa", gemini: null, geminiReserva: "reserva-da-plataforma", anthropic: null };
  assert.deepEqual(encaixarContaDaEmpresa(base, "google"), { ...base, openai: null, gemini: "AQ.chave-da-empresa", geminiReserva: null });
  assert.deepEqual(encaixarContaDaEmpresa({ openai: "sk-ant-x" }, "anthropic"), { openai: null, anthropic: "sk-ant-x" });
  assert.deepEqual(encaixarContaDaEmpresa({ openai: "sk-proj-x" }, "openai"), { openai: "sk-proj-x" });
  assert.deepEqual(encaixarContaDaEmpresa({ openai: null, gemini: "plat" }, null), { openai: null, gemini: "plat" });
});
