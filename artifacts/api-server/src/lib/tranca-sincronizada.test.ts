import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// O bloco que fecha a API pública do Supabase existe em dois lugares: no boot
// do servidor (SEGURANCA_SQL, em ensure-schema.ts) e no script que se roda à
// mão para fechar sem esperar o deploy (lib/db/supabase-exposto.mjs
// --trancar). Se um for corrigido e o outro não, o script passa a "trancar"
// de um jeito diferente do servidor — e ninguém percebe. Os dois têm de ser o
// MESMO texto.
function blocoUnico(arquivo: URL, padrao: RegExp, nome: string): string {
  const texto = readFileSync(arquivo, "utf8").replace(/\r\n/g, "\n");
  const achados = texto.match(padrao) ?? [];
  assert.equal(achados.length, 1, `esperava exatamente um bloco de ${nome} em ${arquivo.pathname}`);
  return achados[0]!;
}
const blocoDaTranca = (arquivo: URL) => blocoUnico(arquivo, /DO \$tranca\$[\s\S]*?\$tranca\$;/g, "tranca");
const tabelaDaMemoria = (arquivo: URL) => blocoUnico(arquivo, /CREATE TABLE IF NOT EXISTS "joe_memoria" \([\s\S]*?\);/g, "joe_memoria");

test("a tranca do script manual é a mesma que o servidor roda no boot", () => {
  const doServidor = blocoDaTranca(new URL("./ensure-schema.ts", import.meta.url));
  const doScript = blocoDaTranca(new URL("../../../../lib/db/supabase-exposto.mjs", import.meta.url));
  assert.equal(doScript, doServidor);
  // E é mesmo a tranca: liga o RLS e tira anon/authenticated, inclusive dos privilégios padrão.
  for (const trecho of ["ENABLE ROW LEVEL SECURITY", "REVOKE ALL ON TABLE", "REVOKE ALL ON SEQUENCE", "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES"]) {
    assert.ok(doServidor.includes(trecho), trecho);
  }
});

// A memória do JOE copiada do projeto antigo (lib/db/projeto-antigo.mjs) entra
// numa tabela criada pelo script, e o servidor cria a MESMA tabela no boot. Se
// as duas divergirem, o servidor lê uma tabela com outra forma.
test("a tabela da memória que o script de cópia cria é a mesma do boot", () => {
  assert.equal(
    tabelaDaMemoria(new URL("../../../../lib/db/projeto-antigo.mjs", import.meta.url)),
    tabelaDaMemoria(new URL("./ensure-schema.ts", import.meta.url)),
  );
});
