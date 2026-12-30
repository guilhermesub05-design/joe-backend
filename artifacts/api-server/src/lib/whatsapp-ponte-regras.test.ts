import { test } from "node:test";
import assert from "node:assert/strict";
import { juntarCopia, lerTudo, RELER_TUDO_A_CADA_MS, SQL_COPIA, type LinhaDoEstado } from "./whatsapp-ponte-regras.ts";

const linha = (empresa: number, micro: number, status = "connected", qr: string | null = null): LinhaDoEstado => ({
  empresa_id: empresa, status, qr, numero: "5531", nome: "X", erro: null, atualizado_em: new Date(micro / 1000).toISOString(), marca: `m${micro}`, micro: String(micro),
});

test("egress: a leitura só traz o QR com status qr, e só o que mudou desde a marca", () => {
  assert.match(SQL_COPIA, /CASE WHEN "status" = 'qr' THEN "qr" END/);
  assert.match(SQL_COPIA, /"atualizado_em" > \$2::timestamptz/);
  assert.doesNotMatch(SQL_COPIA, /SELECT [^C]*"qr",/, "o qr cru não é lido");
});

test("egress: lê tudo na primeira vez e de 5 em 5 minutos; no resto, só o incremento", () => {
  assert.equal(lerTudo(null, 0, 1000), true);
  assert.equal(lerTudo("m1", 1000, 1000 + RELER_TUDO_A_CADA_MS - 1), false);
  assert.equal(lerTudo("m1", 1000, 1000 + RELER_TUDO_A_CADA_MS), true);
});

test("egress: o incremento troca só as linhas que vieram e a marca anda para a maior", () => {
  const a = juntarCopia(new Map(), [linha(1, 100), linha(2, 300), linha(3, 200)], true, null);
  assert.deepEqual([...a.copia.keys()], [1, 2, 3]);
  assert.equal(a.marca, "m300");
  const b = juntarCopia(a.copia, [linha(3, 400, "qr", "QRDATA")], false, a.marca);
  assert.equal(b.copia.size, 3);
  assert.equal(b.copia.get(3)?.qr, "QRDATA");
  assert.equal(b.copia.get(1)?.micro, "100", "as outras ficam como estavam");
  assert.equal(b.marca, "m400");
  const c = juntarCopia(b.copia, [], false, b.marca);
  assert.equal(c.copia.size, 3); assert.equal(c.marca, "m400", "sem mudança, nada muda");
  const d = juntarCopia(c.copia, [linha(1, 500)], true, c.marca);
  assert.deepEqual([...d.copia.keys()], [1], "a leitura completa substitui a cópia (linha que sumiu sai)");
});
