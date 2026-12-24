import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Descansos, lerFalha, lerFalhaDeExcecao, type Falha } from "./falhas.ts";
import { revezar, ordenar, type Plano, type ErroRevezado } from "./revezamento.ts";

// ── Um mundo de mentira, com relógio de mentira ─────────────────────────────
//
// `roteiro` diz o que cada plano responde a cada tentativa, em ordem. "ok" é
// sucesso; um número é o status HTTP, com o corpo tirado de CORPOS. `demora`
// avança o relógio falso — nenhum teste espera de verdade.

const CORPOS: Record<number, string> = {
  503: '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}',
  429: JSON.stringify({ error: { code: 429, message: "You exceeded your current quota", status: "RESOURCE_EXHAUSTED", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", quotaValue: "10" }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "7s" },
  ] } }),
  400: '{"error":{"code":400,"message":"Unknown name \\"x\\" at tools[0]","status":"INVALID_ARGUMENT"}}',
  401: '{"error":{"message":"bad key"}}',
};

type ErroFalso = Error & { falha: Falha };

function mundo(roteiro: Record<string, (string | number)[]>, demora: Record<string, number> = {}) {
  let agora = 1_000_000;
  const chamadas: string[] = [];
  const prazos: number[] = [];
  const esperas: number[] = [];
  const nome = (p: Plano) => `${p.modelo}/${p.rotuloChave}`;
  const vezes = new Map<string, number>();
  return {
    chamadas, prazos, esperas,
    agora: () => agora,
    dormir: async (ms: number) => { esperas.push(ms); agora += ms; },
    chamar: async (p: Plano, prazo: number) => {
      const n = nome(p);
      chamadas.push(n);
      prazos.push(prazo);
      const i = vezes.get(n) ?? 0;
      vezes.set(n, i + 1);
      agora += demora[n] ?? 1_000;
      const r = (roteiro[n] ?? ["ok"])[Math.min(i, (roteiro[n] ?? ["ok"]).length - 1)];
      if (r === "ok") return `resposta de ${n}`;
      const e = new Error(`HTTP ${r}`) as ErroFalso;
      e.falha = lerFalha(Number(r), CORPOS[Number(r)] ?? "");
      throw e;
    },
    falhaDe: (err: unknown) => (err as ErroFalso).falha ?? lerFalhaDeExcecao(err),
  };
}

function plano(modelo: string, rotuloChave: "principal" | "reserva" = "principal"): Plano {
  return { provedor: "gemini", modelo, chave: `K_${rotuloChave}`, idChave: `id_${rotuloChave}`, rotuloChave };
}

const M1P = plano("m1");
const M1R = plano("m1", "reserva");

describe("revezamento", () => {
  test("503 rápido numa chave: tenta o MESMO modelo na reserva antes de trocar de modelo (o Google corta por projeto)", async () => {
    const w = mundo({ "m1/principal": [503] }, { "m1/principal": 300 });
    const d = new Descansos(w.agora);
    const r = await revezar({ ...w, planos: [M1P, M1R], descansos: d, maisModelos: async () => ["m2"] });
    assert.equal(r.resultado, "resposta de m1/reserva");
    assert.deepEqual(w.chamadas, ["m1/principal", "m1/reserva"]);
    assert.equal(d.consultar("par:id_principal:m1")?.tipo, "sobrecarga");
    assert.equal(d.consultar("modelo:gemini:m1"), undefined);
  });

  test("não lista modelos reserva enquanto ainda há a outra chave para tentar", async () => {
    let pedidos = 0;
    const w = mundo({ "m1/principal": [503] }, { "m1/principal": 300 });
    const r = await revezar({ ...w, planos: [M1P, M1R], descansos: new Descansos(w.agora), maisModelos: async () => { pedidos++; return ["m2"]; } });
    assert.equal(r.resultado, "resposta de m1/reserva");
    assert.equal(pedidos, 0);
  });

  test("503 que demorou também é da chave: o de 20:01 de 28/09 (17 s na principal, reserva de pé)", async () => {
    const w = mundo({ "m1/principal": [503] }, { "m1/principal": 17_000 });
    const d = new Descansos(w.agora);
    const r = await revezar({ ...w, planos: [M1P, M1R], descansos: d, maisModelos: async () => ["m2"] });
    assert.equal(r.resultado, "resposta de m1/reserva");
    assert.deepEqual(w.chamadas, ["m1/principal", "m1/reserva"]);
  });

  test("503 nas duas chaves do mesmo modelo: aí sim troca de modelo", async () => {
    const w = mundo({ "m1/principal": [503], "m1/reserva": [503] });
    const r = await revezar({ ...w, planos: [M1P, M1R], descansos: new Descansos(w.agora), maisModelos: async () => ["m2"] });
    assert.equal(r.resultado, "resposta de m2/principal");
    assert.deepEqual(w.chamadas, ["m1/principal", "m1/reserva", "m2/principal"]);
  });

  test("prazo estourado é do modelo: não gasta outros 45 s no mesmo modelo com a outra chave", async () => {
    const w = mundo({});
    const chamar = async (p: Plano) => {
      w.chamadas.push(`${p.modelo}/${p.rotuloChave}`);
      if (p.modelo === "m1") { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; }
      return `resposta de ${p.modelo}/${p.rotuloChave}`;
    };
    const r = await revezar({ ...w, chamar, planos: [M1P, M1R], descansos: new Descansos(w.agora), maisModelos: async () => ["m2"] });
    assert.equal(r.resultado, "resposta de m2/principal");
    assert.deepEqual(w.chamadas, ["m1/principal", "m2/principal"]);
  });

  test("429 por minuto → a chave reserva, com o MESMO modelo", async () => {
    const w = mundo({ "m1/principal": [429] });
    const r = await revezar({ ...w, planos: [M1P, M1R], descansos: new Descansos(w.agora), maisModelos: async () => ["m2"] });
    assert.equal(r.resultado, "resposta de m1/reserva");
    assert.deepEqual(w.chamadas, ["m1/principal", "m1/reserva"]);
  });

  test("400 é defeito nosso: para na hora, sem gastar nas outras chaves", async () => {
    const w = mundo({ "m1/principal": [400] });
    await assert.rejects(
      revezar({ ...w, planos: [M1P, M1R], descansos: new Descansos(w.agora), maisModelos: async () => ["m2"] }),
      (e: ErroRevezado) => e.falha?.tipo === "requisicao" && e.tentativas?.length === 1,
    );
    assert.deepEqual(w.chamadas, ["m1/principal"]);
  });

  test("chave recusada: pula todos os planos daquela chave", async () => {
    const w = mundo({ "m1/principal": [401] });
    const r = await revezar({
      ...w, planos: [M1P, M1R, plano("m2"), plano("m2", "reserva")], descansos: new Descansos(w.agora),
    });
    assert.equal(r.resultado, "resposta de m1/reserva");
    assert.deepEqual(w.chamadas, ["m1/principal", "m1/reserva"]);
  });

  test("só um modelo e ele lotado: espera 2 s, depois 6 s, e desiste com o erro do primeiro", async () => {
    const w = mundo({ "m1/principal": [503, 503, 503] });
    await assert.rejects(
      revezar({ ...w, planos: [M1P], descansos: new Descansos(w.agora), maisModelos: async () => [] }),
      (e: ErroRevezado) => e.message === "HTTP 503" && e.tentativas?.length === 3,
    );
    assert.deepEqual(w.esperas, [2_000, 6_000]);
  });

  test("lotado na primeira volta e de pé na segunda: responde", async () => {
    const w = mundo({ "m1/principal": [503, "ok"] });
    const r = await revezar({ ...w, planos: [M1P], descansos: new Descansos(w.agora) });
    assert.equal(r.resultado, "resposta de m1/principal");
    assert.equal(r.tentativas.length, 1);
  });

  test("limite por minuto espera o que o Google pediu (7 s), não o padrão", async () => {
    const w = mundo({ "m1/principal": [429, "ok"] });
    const r = await revezar({ ...w, planos: [M1P], descansos: new Descansos(w.agora) });
    assert.equal(r.resultado, "resposta de m1/principal");
    assert.deepEqual(w.esperas, [7_000]);
  });

  test("espera maior que 20 s não acontece: a pessoa já saiu da tela", async () => {
    const w = mundo({ "m1/principal": [429] });
    const longo = JSON.parse(CORPOS[429]);
    longo.error.details[1].retryDelay = "45s";
    const chamar = async () => {
      const e = new Error("HTTP 429") as ErroFalso;
      e.falha = lerFalha(429, JSON.stringify(longo));
      throw e;
    };
    await assert.rejects(revezar({ ...w, chamar, planos: [M1P], descansos: new Descansos(w.agora) }));
    assert.deepEqual(w.esperas, []);
  });

  test("o orçamento manda: a segunda tentativa recebe só o tempo que sobra", async () => {
    const w = mundo({ "m1/principal": [503], "m2/principal": [503] }, { "m1/principal": 30_000, "m2/principal": 30_000 });
    await assert.rejects(revezar({
      ...w, planos: [M1P], descansos: new Descansos(w.agora), maisModelos: async () => ["m2"], orcamentoMs: 55_000,
    }));
    assert.deepEqual(w.prazos, [45_000, 25_000]);
    assert.deepEqual(w.chamadas, ["m1/principal", "m2/principal"]);
    assert.deepEqual(w.esperas, []);
  });

  test("a PRÓXIMA pergunta já começa pelo que está de pé", async () => {
    const w = mundo({ "m1/principal": [503] }, { "m1/principal": 23_000 });
    const d = new Descansos(w.agora);
    await revezar({ ...w, planos: [M1P], descansos: d, maisModelos: async () => ["m2"] });
    w.chamadas.length = 0;
    const r = await revezar({ ...w, planos: [M1P, plano("m2")], descansos: d });
    assert.equal(r.resultado, "resposta de m2/principal");
    assert.deepEqual(w.chamadas, ["m2/principal"]);
  });

  test("resposta boa tira o castigo do plano que respondeu", async () => {
    const w = mundo({});
    const d = new Descansos(w.agora);
    d.marcar("modelo:gemini:m1", 90_000, "sobrecarga");
    await revezar({ ...w, planos: [M1P], descansos: d });
    assert.equal(d.consultar("modelo:gemini:m1"), undefined);
  });

  test("modelos reserva são pedidos uma vez só, e só quando trocar de modelo ajuda", async () => {
    let pedidos = 0;
    const w = mundo({ "m1/principal": [503, 503, 503], "m2/principal": [503, 503, 503] });
    await assert.rejects(revezar({
      ...w, planos: [M1P], descansos: new Descansos(w.agora), maisModelos: async () => { pedidos++; return ["m2"]; },
    }));
    assert.equal(pedidos, 1);
    // chave recusada não pede modelos: o problema não é o modelo
    const w2 = mundo({ "m1/principal": [401] });
    await assert.rejects(revezar({
      ...w2, planos: [M1P], descansos: new Descansos(w2.agora), maisModelos: async () => { pedidos++; return ["m2"]; },
    }));
    assert.equal(pedidos, 1);
  });

  test("listagem de modelos que falha não troca o erro real", async () => {
    const w = mundo({ "m1/principal": [503, 503, 503] });
    await assert.rejects(
      revezar({ ...w, planos: [M1P], descansos: new Descansos(w.agora), maisModelos: async () => { throw new Error("listagem caiu"); } }),
      (e: ErroRevezado) => e.message === "HTTP 503",
    );
  });
});

describe("ordem no começo da pergunta", () => {
  test("castigo definitivo sai da fila; passageiro vai para o fim", () => {
    const d = new Descansos(() => 0);
    d.marcar("par:id_principal:m1", 60_000, "cota-dia");
    d.marcar("modelo:gemini:m2", 60_000, "sobrecarga");
    const fila = ordenar([M1P, M1R, plano("m2"), plano("m3")], d);
    assert.deepEqual(fila.map((p) => `${p.modelo}/${p.rotuloChave}`), ["m1/reserva", "m3/principal", "m2/principal"]);
  });

  test("tudo de castigo: tenta na ordem original (alguém pode ter ativado o faturamento)", () => {
    const d = new Descansos(() => 0);
    d.marcar("chave:id_principal", 60_000, "chave");
    assert.deepEqual(ordenar([M1P], d), [M1P]);
  });
});
