import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// ─────────────────────────────────────────────────────────────────────────────
// Quem monta o banco de produção é o boot do servidor (ensure-schema.ts), não
// o "pnpm push". O push compara o banco com o schema do Drizzle, e o schema do
// Drizzle não declara o RLS da tranca: rodado hoje, ele desligaria o RLS de
// todas as tabelas. Então a regra é uma só — tudo o que existe no Drizzle
// (tabela, coluna, índice, enum) tem de ter a sua linha no ensure-schema, com
// IF NOT EXISTS. Se alguém criar uma coluna no Drizzle e esquecer o boot, este
// teste falha antes do deploy, em vez do app subir batendo em coluna que não
// existe.
// ─────────────────────────────────────────────────────────────────────────────

const PASTA_SCHEMA = new URL("../../../../lib/db/src/schema/", import.meta.url);
const ler = (u: URL) => readFileSync(u, "utf8").replace(/\r\n/g, "\n");

export type Tabela = { arquivo: string; nome: string; colunas: string[] };

// Posição da chave que fecha a que abre em `abre`.
function fechaChave(texto: string, abre: number): number {
  let nivel = 0;
  for (let i = abre; i < texto.length; i++) {
    if (texto[i] === "{") nivel++;
    else if (texto[i] === "}" && --nivel === 0) return i;
  }
  throw new Error("chave sem par");
}

/** Tabelas, colunas, índices e enums declarados nos arquivos do Drizzle. */
export function lerDrizzle(): { tabelas: Tabela[]; indices: string[]; enums: string[] } {
  const tabelas: Tabela[] = [];
  const indices: string[] = [];
  const enums: string[] = [];
  const arquivos = readdirSync(PASTA_SCHEMA).filter((f) => f.endsWith(".ts") && f !== "index.ts").sort();
  for (const arquivo of arquivos) {
    const texto = ler(new URL(arquivo, PASTA_SCHEMA));
    for (const m of texto.matchAll(/pgTable\(\s*"([a-z0-9_]+)"\s*,\s*\{/g)) {
      const abre = m.index! + m[0].length - 1;
      const corpo = texto.slice(abre, fechaChave(texto, abre) + 1);
      // Uma coluna por linha: `ownerId: integer("owner_id")...`
      const colunas = [...corpo.matchAll(/^\s*\w+\s*:\s*\w+\(\s*"([a-z0-9_]+)"/gm)].map((c) => c[1]!);
      tabelas.push({ arquivo, nome: m[1]!, colunas });
    }
    for (const m of texto.matchAll(/\b(?:uniqueIndex|index|unique)\(\s*"([a-z0-9_]+)"\s*\)/g)) indices.push(m[1]!);
    for (const m of texto.matchAll(/pgEnum\(\s*"([a-z0-9_]+)"/g)) enums.push(m[1]!);
  }
  return { tabelas, indices, enums };
}

/** O que o boot cria: tabelas (com as colunas do CREATE), colunas acrescentadas, índices e tipos. */
export function lerEnsureSchema(texto = ler(new URL("./ensure-schema.ts", import.meta.url))) {
  const tabelas = new Map<string, Set<string>>();
  for (const m of texto.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z0-9_]+)" \(([\s\S]*?)\n\);/g)) {
    const colunas = new Set([...m[2]!.matchAll(/^\s*"([a-z0-9_]+)"/gm)].map((c) => c[1]!));
    tabelas.set(m[1]!, new Set([...(tabelas.get(m[1]!) ?? []), ...colunas]));
  }
  const acrescentadas = new Set(
    [...texto.matchAll(/ALTER TABLE "([a-z0-9_]+)" ADD COLUMN IF NOT EXISTS "([a-z0-9_]+)"/g)].map((m) => `${m[1]}.${m[2]}`),
  );
  const indices = new Set([
    ...[...texto.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([a-z0-9_]+)"/g)].map((m) => m[1]!),
    ...[...texto.matchAll(/CONSTRAINT "([a-z0-9_]+)"/g)].map((m) => m[1]!),
  ]);
  const tipos = new Set([...texto.matchAll(/CREATE TYPE "public"\."([a-z0-9_]+)"/g)].map((m) => m[1]!));
  return { tabelas, acrescentadas, indices, tipos };
}

const drizzle = lerDrizzle();
const boot = lerEnsureSchema();

test("a leitura do Drizzle achou o schema inteiro (o teste não passa por não ter lido nada)", () => {
  assert.ok(drizzle.tabelas.length >= 30, `só ${drizzle.tabelas.length} tabelas`);
  assert.ok(drizzle.tabelas.reduce((n, t) => n + t.colunas.length, 0) >= 300, "poucas colunas");
  assert.ok(drizzle.indices.length >= 20, "poucos índices");
  assert.ok(drizzle.tabelas.every((t) => t.colunas.includes("id") || t.colunas.length > 0));
});

test("toda tabela do Drizzle é criada no boot", () => {
  const faltam = drizzle.tabelas.filter((t) => !boot.tabelas.has(t.nome)).map((t) => `${t.nome} (${t.arquivo})`);
  assert.deepEqual(faltam, [], `tabelas sem CREATE TABLE IF NOT EXISTS no ensure-schema: ${faltam.join(", ")}`);
});

test("toda coluna do Drizzle existe depois do boot, no CREATE TABLE ou num ADD COLUMN IF NOT EXISTS", () => {
  const faltam: string[] = [];
  for (const t of drizzle.tabelas) {
    const noCreate = boot.tabelas.get(t.nome) ?? new Set<string>();
    for (const c of t.colunas) if (!noCreate.has(c) && !boot.acrescentadas.has(`${t.nome}.${c}`)) faltam.push(`${t.nome}.${c}`);
  }
  assert.deepEqual(faltam, [], `colunas que o boot não cria: ${faltam.join(", ")}`);
});

test("todo índice e todo enum do Drizzle são criados no boot", () => {
  assert.deepEqual(drizzle.indices.filter((i) => !boot.indices.has(i)), [], "índices sem CREATE INDEX IF NOT EXISTS");
  assert.deepEqual(drizzle.enums.filter((e) => !boot.tipos.has(e)), [], "enums sem CREATE TYPE");
});

test("o script de deploy não manda mais rodar o pnpm push", { skip: !existsSync(new URL("../../../../../deploy-hostinger.sh", import.meta.url)) }, () => {
  const script = ler(new URL("../../../../../deploy-hostinger.sh", import.meta.url));
  const instrucoes = script.split("\n").filter((l) => /^\s*echo\b/.test(l) && /pnpm push/.test(l) && !/N[ÃA]O rode/i.test(l));
  assert.deepEqual(instrucoes, [], "o deploy ainda sugere rodar o push");
});
