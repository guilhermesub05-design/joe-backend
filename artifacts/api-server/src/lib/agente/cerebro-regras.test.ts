import { test } from "node:test";
import assert from "node:assert/strict";
import { opcoesDeCerebro, cerebroEmVigor, lerCerebro } from "./cerebro-regras.ts";

const estados = (o: ReturnType<typeof opcoesDeCerebro>) => Object.fromEntries(o.map((x) => [x.id, x.estado]));
test("estado de cada cérebro: conectado, recusado, sem chave, IA do JOE inclusa, esgotada e fora do plano", () => {
  assert.deepEqual(estados(opcoesDeCerebro({ conta: "google", recusada: false, franquia: { disponiveis: 280, esgotada: false } })),
    { anthropic: "sem_chave", meta: "sem_chave", openai: "sem_chave", google: "ok", joe: "inclusa" });
  const r = opcoesDeCerebro({ conta: "google", recusada: true, franquia: { disponiveis: 0, esgotada: true } });
  assert.deepEqual(estados(r), { anthropic: "sem_chave", meta: "sem_chave", openai: "sem_chave", google: "recusada", joe: "esgotada" });
  assert.ok(r.every((o) => !o.escolhivel && /Minha IA/.test(o.detalhe)));
  assert.equal(opcoesDeCerebro({ conta: null, recusada: false, franquia: null }).find((o) => o.id === "joe")!.estado, "fora_do_plano");
  assert.match(opcoesDeCerebro({ conta: null, recusada: false, franquia: { disponiveis: 1234, esgotada: false } })[4]!.detalhe, /1\.234 conversas restantes/);
});
test("o cérebro em vigor: a escolha válida; senão a conta da empresa; senão a IA do JOE", () => {
  const o = opcoesDeCerebro({ conta: "anthropic", recusada: false, franquia: { disponiveis: 10, esgotada: false } });
  assert.equal(cerebroEmVigor("joe", o), "joe");
  assert.equal(cerebroEmVigor("anthropic", o), "anthropic");
  assert.equal(cerebroEmVigor("google", o), "anthropic", "sem chave do Google: vale a conta da empresa");
  assert.equal(cerebroEmVigor(null, o), "anthropic");
  const rec = opcoesDeCerebro({ conta: "anthropic", recusada: true, franquia: { disponiveis: 10, esgotada: false } });
  assert.equal(cerebroEmVigor("anthropic", rec), "joe", "chave recusada: a IA do JOE");
  assert.equal(cerebroEmVigor(null, opcoesDeCerebro({ conta: null, recusada: false, franquia: null })), null);
  assert.equal(lerCerebro("meta"), "meta"); assert.equal(lerCerebro("claude"), null);
});
