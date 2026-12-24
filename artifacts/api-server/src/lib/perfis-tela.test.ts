import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { podeAbrir, MODULOS, MODULOS_DA_PLATAFORMA, NOME_DO_PAPEL } from "./permissoes.ts";

// ─────────────────────────────────────────────────────────────────────────────
// A tela Perfis de acesso decide, no navegador, o que a prévia do menu mostra
// (paDecide no index.html). O servidor decide o que de fato abre
// (podeAbrir em permissoes.ts). São duas cópias da mesma regra — e duas cópias
// que discordam são exatamente o bug que já aconteceu neste projeto: a tela
// dizendo uma coisa, a rota fazendo outra.
//
// Este teste lê a função de dentro do HTML e a compara com a do servidor em
// todas as combinações que importam. Mudou uma e esqueceu a outra, quebra aqui.
// ─────────────────────────────────────────────────────────────────────────────

const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function funcaoDaTela(): (cat: unknown, papel: string, chave: string, perfil: unknown, excecoes: unknown) => boolean {
  const m = html.match(/\/\/ ═══ DECISÃO DE ACESSO[^\n]*\n([\s\S]*?)\/\/ ═══ FIM DA DECISÃO DE ACESSO ═══/);
  assert.ok(m, "não achei o bloco da decisão de acesso no index.html");
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${m![1]}\nreturn paDecide;`)() as ReturnType<typeof funcaoDaTela>;
}

// O catálogo como a tela o recebe de GET /api/perfis.
const CATALOGO = MODULOS.map((m) => ({ chave: m.chave, nome: m.nome, descricao: m.descricao, grupo: m.grupo, vendedor: m.vendedor, gestor: m.gestor }));

// Marcações de todo tipo: vazias, tudo ligado, tudo desligado, alternadas, e lixo.
function marcacoes(): Record<string, unknown>[] {
  const chaves = MODULOS.map((m) => m.chave);
  const lixo: unknown[] = ["true", 1, null, {}, [], "sim", 0];
  return [
    {},
    Object.fromEntries(chaves.map((c) => [c, true])),
    Object.fromEntries(chaves.map((c) => [c, false])),
    Object.fromEntries(chaves.map((c, i) => [c, i % 2 === 0])),
    Object.fromEntries(chaves.map((c, i) => [c, i % 3 === 0])),
    Object.fromEntries(chaves.map((c, i) => [c, lixo[i % lixo.length]])),
  ];
}

describe("a prévia da tela e o servidor decidem igual", () => {
  const paDecide = funcaoDaTela();

  test("em todo papel, todo módulo, toda combinação de perfil e exceção", () => {
    let casos = 0;
    for (const papel of ["admin", "diretor", "diretor_financeiro", "gestor", "vendedor", "estagiario", ""]) {
      for (const m of MODULOS) {
        for (const perfil of marcacoes()) {
          for (const excecoes of marcacoes()) {
            const servidor = podeAbrir({ papel, chave: m.chave, perfil, excecoes });
            const tela = paDecide(CATALOGO, papel, m.chave, perfil, excecoes);
            assert.equal(tela, servidor, `${papel}/${m.chave} perfil=${JSON.stringify(perfil[m.chave])} exceção=${JSON.stringify(excecoes[m.chave])}`);
            casos++;
          }
        }
      }
    }
    assert.ok(casos > 4000, `só ${casos} casos`);
  });

  test("módulo que não está no catálogo não abre na tela", () => {
    for (const papel of ["admin", "diretor", "gestor", "vendedor"]) {
      assert.equal(paDecide(CATALOGO, papel, "modulo_inventado", {}, { modulo_inventado: true }), false, papel);
    }
  });
});

// As abas que moram dentro de um módulo (melhorias-67: a Atividade é parte da Equipe): o servidor as conhece pelo
// módulo de cima, que tem de ser do catálogo.
const ABA_DENTRO_DE = (() => {
  const m = html.match(/const ABA_DENTRO_DE=(\{[^}]*\});/);
  return (m ? new Function(`return ${m[1]};`)() : {}) as Record<string, string>;
})();
const moduloDaAba = (aba: string) => ABA_DENTRO_DE[aba] ?? aba;

describe("a tela conhece os mesmos módulos e papéis do servidor", () => {
  test("a aba que mora dentro de um módulo aponta para um módulo do catálogo", () => {
    assert.ok(Object.keys(ABA_DENTRO_DE).includes("atividade"), "não achei ABA_DENTRO_DE com a atividade");
    const doCatalogo = MODULOS.map((m) => m.chave);
    assert.deepEqual(Object.entries(ABA_DENTRO_DE).filter(([aba, mod]) => doCatalogo.includes(aba) || !doCatalogo.includes(mod)), []);
  });

  test("todo módulo do catálogo tem o seu botão no menu, e todo botão do menu é módulo ou plataforma", () => {
    const botoes = [...html.matchAll(/<button id="nav-([a-z0-9_]+)" class="nav-btn/g)].map((m) => moduloDaAba(m[1]!));
    const doCatalogo = MODULOS.map((m) => m.chave);
    const plataforma = MODULOS_DA_PLATAFORMA as readonly string[];
    assert.deepEqual(doCatalogo.filter((c) => !botoes.includes(c)), [], "módulo sem botão no menu");
    assert.deepEqual(botoes.filter((b) => !doCatalogo.includes(b) && !plataforma.includes(b)), [], "botão do menu que o servidor não conhece");
  });

  test("os nomes dos papéis na tela são os do servidor", () => {
    const m = html.match(/const ROLE_LABELS=(\{[^}]*\});/);
    assert.ok(m, "não achei ROLE_LABELS");
    const daTela = new Function(`return ${m![1]};`)() as Record<string, string>;
    assert.deepEqual(daTela, { ...NOME_DO_PAPEL });
  });

  test("toda aba com trava de plano é um módulo do catálogo", () => {
    const m = html.match(/const RECURSO_DA_ABA=(\{[\s\S]*?\});/);
    assert.ok(m, "não achei RECURSO_DA_ABA");
    const abas = Object.keys(new Function(`return ${m![1]};`)() as Record<string, string>).map(moduloDaAba);
    const doCatalogo = MODULOS.map((x) => x.chave);
    assert.deepEqual(abas.filter((a) => !doCatalogo.includes(a)), []);
  });
});
