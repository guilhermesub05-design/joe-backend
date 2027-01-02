import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirNaVoz } from "./voz-confirmacao.ts";

test("voz: pergunta antes, exige o sim depois de um tempo e com os mesmos dados, e o sim vale uma vez", () => {
  const p = new Map<string, number>();
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X" }, 0), "perguntar");
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X", confirmado: true }, 500), "perguntar_de_novo");
  assert.equal(decidirNaVoz(p, "mover_card", { coluna: "X", lead_id: 1, confirmado: true }, 2_500), "executar");
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X", confirmado: true }, 3_000), "perguntar_de_novo");
  decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X" }, 10_000);
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "Y", confirmado: true }, 12_000), "perguntar_de_novo");
  decidirNaVoz(p, "anotar_lead", { lead_id: 2 }, 20_000);
  assert.equal(decidirNaVoz(p, "anotar_lead", { lead_id: 2, confirmado: true }, 200_000), "perguntar_de_novo");
});
