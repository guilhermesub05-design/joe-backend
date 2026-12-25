import { test } from "node:test";
import assert from "node:assert/strict";
import { integer, pgTable } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { alcanceDe, condDoAlcance, vendedorDoQueSeCria } from "./alcance.ts";

const negocios = pgTable("leads", { sellerId: integer("seller_id") });
const dialeto = new PgDialect();
const comoSql = (c: ReturnType<typeof condDoAlcance>) => {
  if (!c) return undefined;
  const { sql, params } = dialeto.sqlToQuery(c);
  return { sql, params };
};

test("a gestão vê a operação inteira, com qualquer recorte", () => {
  for (const papel of ["admin", "diretor", "gestor"]) {
    assert.deepEqual(alcanceDe(papel, { tipo: "empresa" }), { tipo: "todos" });
    assert.deepEqual(alcanceDe(papel, undefined), { tipo: "todos" });
  }
});

test("o vendedor ligado à Equipe vê só o cadastro dele", () => {
  assert.deepEqual(alcanceDe("vendedor", { tipo: "meus", sellerId: 100 }), { tipo: "meus", sellerId: 100 });
});

test("vendedor sem vínculo não vê nada, e o motivo vai junto", () => {
  const a = alcanceDe("vendedor", { tipo: "nenhum", motivo: "Peça o vínculo." });
  assert.deepEqual(a, { tipo: "nada", motivo: "Peça o vínculo." });
  const b = alcanceDe("vendedor", undefined);
  assert.equal(b.tipo, "nada");
  assert.ok(b.tipo === "nada" && b.motivo.length > 10);
});

test("falha fechado: papel desconhecido ou vínculo quebrado não abre nada", () => {
  assert.equal(alcanceDe("estagiario", { tipo: "empresa" }).tipo, "nada");
  assert.equal(alcanceDe(undefined, { tipo: "empresa" }).tipo, "nada");
  assert.equal(alcanceDe("vendedor", { tipo: "empresa" }).tipo, "nada");
  for (const sellerId of [0, -1, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    assert.equal(alcanceDe("vendedor", { tipo: "meus", sellerId }).tipo, "nada", `sellerId ${sellerId}`);
  }
});

test("a condição do WHERE: nenhuma para a gestão, o próprio id para o vendedor, false para quem não tem vínculo", () => {
  assert.equal(condDoAlcance({ tipo: "todos" }, negocios.sellerId), undefined);
  assert.deepEqual(comoSql(condDoAlcance({ tipo: "meus", sellerId: 100 }, negocios.sellerId)), {
    sql: '"leads"."seller_id" = $1',
    params: [100],
  });
  assert.deepEqual(comoSql(condDoAlcance({ tipo: "nada", motivo: "x" }, negocios.sellerId)), { sql: "false", params: [] });
});

test("o vendedor não escolhe o dono do que cria; a gestão escolhe", () => {
  assert.equal(vendedorDoQueSeCria({ tipo: "meus", sellerId: 100 }, 101), 100);
  assert.equal(vendedorDoQueSeCria({ tipo: "meus", sellerId: 100 }, undefined), 100);
  assert.equal(vendedorDoQueSeCria({ tipo: "todos" }, "101"), 101);
  assert.equal(vendedorDoQueSeCria({ tipo: "todos" }, undefined), null);
  assert.equal(vendedorDoQueSeCria({ tipo: "todos" }, "abc"), null);
  assert.equal(vendedorDoQueSeCria({ tipo: "todos" }, -3), null);
});
