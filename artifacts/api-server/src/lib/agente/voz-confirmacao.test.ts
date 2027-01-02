import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirNaVoz, falaConfirma } from "./voz-confirmacao.ts";

test("voz: pergunta antes; só executa com o sim FALADO depois da pergunta; o modelo não se autoconfirma; o sim vale uma vez", () => {
  const p = new Map<string, number>(), falas: { t: number; texto: string }[] = [];
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X" }, 0, falas), "perguntar");
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X", confirmado: true }, 500, falas), "perguntar_de_novo");
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X", confirmado: true }, 3_000, falas), "sem_fala"); // sem fala nenhuma
  falas.push({ t: 3_500, texto: "sim, pode mover" });
  assert.equal(decidirNaVoz(p, "mover_card", { coluna: "X", lead_id: 1, confirmado: true }, 4_000, falas), "executar");
  assert.equal(decidirNaVoz(p, "mover_card", { lead_id: 1, coluna: "X", confirmado: true }, 5_000, falas), "perguntar_de_novo");
  // Fala antiga (antes da pergunta) não vale
  decidirNaVoz(p, "anotar_lead", { lead_id: 2 }, 10_000, falas);
  assert.equal(decidirNaVoz(p, "anotar_lead", { lead_id: 2, confirmado: true }, 12_000, falas), "sem_fala");
});
test("voz: 'não' derruba; apagar memória pede 'pode apagar'", () => {
  assert.equal(falaConfirma([{ t: 2, texto: "não, espera" }], 1, false), false);
  assert.equal(falaConfirma([{ t: 2, texto: "pode" }], 1, false), true);
  assert.equal(falaConfirma([{ t: 2, texto: "não, espera" }, { t: 3, texto: "sim, pode" }], 1, false), true);
  assert.equal(falaConfirma([{ t: 2, texto: "sim" }, { t: 3, texto: "não" }], 1, false), false);
  assert.equal(falaConfirma([{ t: 2, texto: "sim" }], 1, true), false);
  assert.equal(falaConfirma([{ t: 2, texto: "pode apagar" }], 1, true), true);
  const p = new Map<string, number>();
  decidirNaVoz(p, "esquecer", { id: 7 }, 0, []);
  assert.equal(decidirNaVoz(p, "esquecer", { id: 7, confirmado: true }, 3_000, [{ t: 2_000, texto: "sim" }]), "sem_fala");
  assert.equal(decidirNaVoz(p, "esquecer", { id: 7, confirmado: true }, 4_000, [{ t: 2_000, texto: "sim" }, { t: 3_500, texto: "pode apagar" }]), "executar");
});
