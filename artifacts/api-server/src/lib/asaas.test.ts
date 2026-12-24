import { test } from "node:test";
import assert from "node:assert/strict";
import { ambienteAsaas, asaasConfigurado, baseDoAsaas } from "./asaas.ts";

function com(env: Record<string, string | undefined>, fn: () => void) {
  const antes: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) { antes[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { fn(); } finally { for (const k of Object.keys(antes)) { if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k]; } }
}

test("o ambiente sai da variável ou, sem ela, do prefixo da chave", () => {
  com({ ASAAS_API_KEY: "$aact_prod_x", ASAAS_AMBIENTE: undefined }, () => assert.equal(ambienteAsaas(), "producao"));
  com({ ASAAS_API_KEY: "$aact_hmlg_x", ASAAS_AMBIENTE: undefined }, () => assert.equal(ambienteAsaas(), "sandbox"));
  com({ ASAAS_API_KEY: "$aact_hmlg_x", ASAAS_AMBIENTE: "produção" }, () => assert.equal(ambienteAsaas(), "producao"));
  com({ ASAAS_API_KEY: "  ", ASAAS_AMBIENTE: undefined }, () => assert.equal(asaasConfigurado(), false));
});

test("os endereços oficiais da API (docs.asaas.com) — e ASAAS_URL manda quando existe", () => {
  com({ ASAAS_API_KEY: "$aact_prod_x", ASAAS_AMBIENTE: undefined, ASAAS_URL: undefined }, () => assert.equal(baseDoAsaas(), "https://api.asaas.com/v3"));
  com({ ASAAS_API_KEY: "$aact_hmlg_x", ASAAS_AMBIENTE: undefined, ASAAS_URL: undefined }, () => assert.equal(baseDoAsaas(), "https://api-sandbox.asaas.com/v3"));
  com({ ASAAS_API_KEY: "$aact_hmlg_x", ASAAS_URL: "http://127.0.0.1:2620/v3/" }, () => assert.equal(baseDoAsaas(), "http://127.0.0.1:2620/v3"));
});
