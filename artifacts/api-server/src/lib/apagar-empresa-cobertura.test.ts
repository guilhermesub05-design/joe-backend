import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { APAGAR_POR, NAO_SAO_DE_EMPRESA } from "./command-center-regras.ts";

// ─────────────────────────────────────────────────────────────────────────────
// "Apagar todos os dados da empresa" só é verdade se TODA tabela do banco
// estiver no plano de apagar — ou declarada como não sendo de empresa. Uma
// tabela nova que ninguém classificou (com owner_id, digamos) ficaria para
// trás com dado do cliente, e a lápide diria que tudo saiu. Este teste falha
// antes do deploy.
// ─────────────────────────────────────────────────────────────────────────────

const PASTA = new URL("../../../../lib/db/src/schema/", import.meta.url);

// O corpo da tabela vai da chave que abre até a que fecha (contando os pares):
// há tabela declarada em várias linhas, com o fecho indentado.
function fechaChave(texto: string, abre: number): number {
  let nivel = 0;
  for (let i = abre; i < texto.length; i++) {
    if (texto[i] === "{") nivel++;
    else if (texto[i] === "}" && --nivel === 0) return i;
  }
  throw new Error("chave sem par");
}

function tabelasDoDrizzle(): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  for (const arq of readdirSync(PASTA).filter((f) => f.endsWith(".ts") && f !== "index.ts")) {
    const texto = readFileSync(new URL(arq, PASTA), "utf8").replace(/\r\n/g, "\n");
    for (const m of texto.matchAll(/pgTable\(\s*"([a-z0-9_]+)"\s*,\s*\{/g)) {
      const abre = m.index! + m[0].length - 1;
      const corpo = texto.slice(abre, fechaChave(texto, abre) + 1);
      const colunas = [...corpo.matchAll(/^\s*\w+\s*:\s*\w+\(\s*"([a-z0-9_]+)"/gm)].map((c) => c[1]!);
      mapa.set(m[1]!, colunas);
    }
  }
  return mapa;
}

test("toda tabela do banco está no plano de apagar uma empresa (ou declarada fora)", () => {
  const tabelas = tabelasDoDrizzle();
  assert.ok(tabelas.size > 30, `li só ${tabelas.size} tabelas — o padrão de leitura quebrou?`);
  const classificadas = new Set<string>([...Object.values(APAGAR_POR).flat(), ...NAO_SAO_DE_EMPRESA]);
  const sem = [...tabelas.keys()].filter((t) => !classificadas.has(t));
  assert.deepEqual(sem, [], `tabela(s) sem classificação no plano de apagar: ${sem.join(", ")} — ponha em APAGAR_POR (command-center-regras.ts) ou em NAO_SAO_DE_EMPRESA`);
  const fantasmas = [...classificadas].filter((t) => !tabelas.has(t));
  assert.deepEqual(fantasmas, [], `o plano cita tabela(s) que não existem: ${fantasmas.join(", ")}`);
});

test("cada tabela do plano tem mesmo a coluna pela qual vai ser apagada", () => {
  const tabelas = tabelasDoDrizzle();
  for (const [coluna, lista] of Object.entries(APAGAR_POR)) {
    for (const t of lista) assert.ok(tabelas.get(t)?.includes(coluna), `${t} não tem a coluna ${coluna}`);
  }
});

test("nenhuma tabela com dono (owner_id, company_id, empresa_id) ficou de fora como 'não é de empresa'", () => {
  const tabelas = tabelasDoDrizzle();
  for (const t of NAO_SAO_DE_EMPRESA) {
    // A própria empresa, a lápide e o registro dos pedidos de exclusão (a prova de
    // que o pedido do titular foi atendido: o user_id fica vazio depois).
    if (t === "companies" || t === "empresas_apagadas" || t === "pedidos_exclusao") continue;
    const cols = tabelas.get(t) ?? [];
    assert.ok(!cols.some((c) => c === "owner_id" || c === "company_id" || c === "empresa_id" || c === "user_id"), `${t} tem coluna de dono e está como "não é de empresa"`);
  }
});
