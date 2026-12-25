// melhorias-117 — o cérebro do JOE: o Muse só na versão que não treina a Meta com os dados.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CEREBROS, MUSE_PADRAO, lerCerebro, modeloDoCerebro, modeloDoMuse } from "./ia-cerebro-regras.ts";

test("o cérebro: padrão ou Muse; a versão contributor (que treina a Meta) nunca entra, nem pelo ambiente", () => {
  assert.deepEqual(CEREBROS.map((c) => c.chave), ["padrao", "muse"]);
  assert.equal(lerCerebro("muse"), "muse");
  assert.equal(lerCerebro("gpt"), null);
  assert.equal(modeloDoCerebro("padrao"), null);
  assert.equal(modeloDoCerebro(null), null);
  assert.equal(MUSE_PADRAO, "meta/muse-spark-1.3");
  assert.equal(modeloDoMuse(""), MUSE_PADRAO);
  assert.equal(modeloDoMuse("meta/muse-spark-1.4"), "meta/muse-spark-1.4");
  assert.equal(modeloDoMuse("meta/muse-spark-1.3-contributor"), MUSE_PADRAO);
  assert.equal(modeloDoMuse("openai/gpt-4o"), MUSE_PADRAO);
});
