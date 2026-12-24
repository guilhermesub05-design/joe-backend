import { test } from "node:test";
import assert from "node:assert/strict";
import { describeDbError } from "./db-error.ts";

const erro = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});

test("a dica certa para cada erro do banco", () => {
  assert.match(describeDbError(erro('password authentication failed for user "postgres.x"', "28P01")).hint ?? "", /Senha incorreta/);
  assert.match(describeDbError(erro('role "postgres.segredoref" does not exist', "28000")).hint ?? "", /usuário da DATABASE_URL não existe/, "usuário errado não é 'tabelas ausentes'");
  assert.match(describeDbError(erro('database "joe" does not exist', "3D000")).hint ?? "", /nome do fim da DATABASE_URL/);
  assert.match(describeDbError(erro('relation "leads" does not exist', "42P01")).hint ?? "", /Tabelas ausentes/);
  assert.match(describeDbError(erro("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED")).hint ?? "", /Não foi possível alcançar o banco/);
  assert.match(describeDbError(erro("Tenant or user not found")).hint ?? "", /Usuário ou host errado/);
  assert.equal(describeDbError(erro("algo inesperado")).hint, undefined);
});

test("desembrulha a causa (o Drizzle aninha o erro do driver)", () => {
  const e = Object.assign(new Error("Failed query: select 1"), { cause: erro('relation "x" does not exist', "42P01") });
  const info = describeDbError(e);
  assert.equal(info.code, "42P01");
  assert.equal(info.messages.length, 2);
});
