import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { acharVendedor, focoDoUsuario, descreverQuemFala, type VendedorConhecido } from "./identidade.ts";

const EQUIPE: VendedorConhecido[] = [
  { id: 1, nome: "Carlos Silva", email: "carlos@empresa.com" },
  { id: 2, nome: "Ana Souza", email: "Ana@Empresa.com " },
  { id: 3, nome: "Carlos Mendes", email: null },
];

describe("acharVendedor", () => {
  test("casa pelo e-mail", () => {
    assert.equal(acharVendedor("carlos@empresa.com", EQUIPE)?.id, 1);
  });

  test("ignora maiúsculas e espaço — é o caso mais comum, não a exceção", () => {
    assert.equal(acharVendedor("ANA@empresa.com", EQUIPE)?.id, 2);
    assert.equal(acharVendedor("  ana@empresa.com  ", EQUIPE)?.id, 2);
  });

  test("e-mail que não está na equipe não casa com ninguém", () => {
    assert.equal(acharVendedor("outro@empresa.com", EQUIPE), null);
  });

  test("NUNCA casa pelo nome — dois Carlos numa equipe é banal", () => {
    // Casar por nome colocaria o brief de um vendedor na tela do outro.
    assert.equal(acharVendedor("Carlos Silva", EQUIPE), null);
    assert.equal(acharVendedor("carlos", EQUIPE), null);
  });

  test("vendedor sem e-mail cadastrado nunca é escolhido por acidente", () => {
    assert.equal(acharVendedor("", EQUIPE), null);
    assert.equal(acharVendedor(null, EQUIPE), null);
    assert.equal(acharVendedor("   ", EQUIPE), null);
  });

  test("equipe vazia não explode", () => {
    assert.equal(acharVendedor("carlos@empresa.com", []), null);
  });
});

describe("focoDoUsuario", () => {
  const carlos = EQUIPE[0];

  test("admin, diretor e gestor falam da operação inteira", () => {
    for (const papel of ["admin", "diretor", "gestor"]) {
      const f = focoDoUsuario({ papel, vendedor: carlos });
      assert.equal(f.tipo, "tudo", papel);
    }
  });

  test("gestor continua vendo tudo MESMO tendo cadastro de vendedor", () => {
    // Um gestor que também vende não pode receber só os próprios negócios —
    // ele acharia que o brief está quebrado.
    assert.equal(focoDoUsuario({ papel: "gestor", vendedor: carlos }).tipo, "tudo");
  });

  test("vendedor com cadastro começa pelos negócios dele", () => {
    const f = focoDoUsuario({ papel: "vendedor", vendedor: carlos });
    assert.equal(f.tipo, "meus");
    assert.equal((f as { sellerId: number }).sellerId, 1);
    assert.equal((f as { nome: string }).nome, "Carlos Silva");
  });

  test("CASO DE BORDA: vendedor SEM cadastro vê tudo, não vê nada", () => {
    // Um brief vazio na primeira semana mata a funcionalidade. Amplo demais
    // se corrige; vazio é abandonado.
    const f = focoDoUsuario({ papel: "vendedor", vendedor: null });
    assert.equal(f.tipo, "tudo");
    assert.match((f as { motivo: string }).motivo, /não encontrei o cadastro/i);
  });

  test("papel desconhecido é tratado como vendedor, não como gestor", () => {
    // Falha fechado no PODER: papel estranho não ganha visão de gestão por
    // acidente — ganha o mesmo tratamento de quem não foi identificado.
    const f = focoDoUsuario({ papel: "estagiario", vendedor: carlos });
    assert.equal(f.tipo, "meus", "com cadastro, foca nele");
    assert.equal(focoDoUsuario({ papel: "estagiario", vendedor: null }).tipo, "tudo");
  });
});

describe("descreverQuemFala — o que o modelo lê", () => {
  const carlos = EQUIPE[0];

  test("vendedor: manda focar nele, sem proibir o resto", () => {
    const t = descreverQuemFala({
      nome: "Carlos", papel: "vendedor",
      foco: focoDoUsuario({ papel: "vendedor", vendedor: carlos }),
    });
    assert.match(t, /Carlos Silva/);
    assert.match(t, /ATRIBUÍDOS A ELE/);
    assert.match(t, /pode consultar o resto/i, "foco não é permissão — ler o resto continua permitido");
  });

  test("gestor: fala da operação", () => {
    const t = descreverQuemFala({
      nome: "Leandro", papel: "gestor",
      foco: focoDoUsuario({ papel: "gestor", vendedor: null }),
    });
    assert.match(t, /operação inteira/i);
    assert.match(t, /gestor comercial/);
  });

  test("vendedor sem cadastro: pede para AVISAR do vínculo faltando", () => {
    // É assim que o gestor descobre o problema, sem a gente construir uma tela
    // de diagnóstico para isso.
    const t = descreverQuemFala({
      nome: "Júnior", papel: "vendedor",
      foco: focoDoUsuario({ papel: "vendedor", vendedor: null }),
    });
    assert.match(t, /não corresponde a nenhum vendedor/i);
    assert.match(t, /uma vez/i, "avisar toda hora vira ruído");
  });

  test("as três descrições são diferentes entre si", () => {
    const tres = [
      descreverQuemFala({ nome: "A", papel: "vendedor", foco: focoDoUsuario({ papel: "vendedor", vendedor: carlos }) }),
      descreverQuemFala({ nome: "B", papel: "gestor", foco: focoDoUsuario({ papel: "gestor", vendedor: null }) }),
      descreverQuemFala({ nome: "C", papel: "vendedor", foco: focoDoUsuario({ papel: "vendedor", vendedor: null }) }),
    ];
    assert.equal(new Set(tres).size, 3);
  });

  test("sempre diz o nome de quem está falando", () => {
    for (const papel of ["admin", "gestor", "vendedor"]) {
      const t = descreverQuemFala({ nome: "Fulano", papel, foco: focoDoUsuario({ papel, vendedor: carlos }) });
      assert.match(t, /Fulano/, papel);
    }
  });
});

test("o diretor é apresentado ao agente como diretor da empresa, falando da operação inteira", () => {
  const t = descreverQuemFala({ nome: "Roberto", papel: "diretor", foco: focoDoUsuario({ papel: "diretor", vendedor: null }) });
  assert.match(t, /diretor da empresa/);
  assert.match(t, /operação inteira/);
});
