import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { podeMexerEmUsuario, empresaDoNovoUsuario, protecaoDaEmpresaVale, type Pessoa } from "./equipe.ts";

const ACME = 2, VERTEX = 5;
const LEANDRO: Pessoa = { id: 1, papel: "admin", empresa: 1 };
const ROBERTO: Pessoa = { id: 20, papel: "diretor", empresa: ACME };
const SOCIA: Pessoa = { id: 21, papel: "diretor", empresa: ACME };
const MARINA: Pessoa = { id: 25, papel: "gestor", empresa: ACME };
const OUTRO_GESTOR: Pessoa = { id: 26, papel: "gestor", empresa: ACME };
const CARLOS: Pessoa = { id: 30, papel: "vendedor", empresa: ACME };
const BRUNA: Pessoa = { id: 40, papel: "diretor", empresa: VERTEX };
const LUCAS_VERTEX: Pessoa = { id: 45, papel: "gestor", empresa: VERTEX };
const ANA_VERTEX: Pessoa = { id: 50, papel: "vendedor", empresa: VERTEX };

const status = (v: ReturnType<typeof podeMexerEmUsuario>) => (v as { status?: number }).status;
const motivo = (v: ReturnType<typeof podeMexerEmUsuario>) => (v as { motivo?: string }).motivo ?? "";

describe("o diretor administra a empresa dele", () => {
  test("edita vendedores, gestores e outros diretores da própria empresa", () => {
    for (const alvo of [CARLOS, MARINA, SOCIA, ROBERTO]) {
      assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo }).ok, true, `${alvo.id}`);
    }
  });

  test("cria diretor, gestor e vendedor", () => {
    for (const papel of ["diretor", "gestor", "vendedor"]) {
      assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: null, papelDesejado: papel }).ok, true, papel);
    }
  });

  test("promove e rebaixa dentro da empresa", () => {
    assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: CARLOS, papelDesejado: "gestor" }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: MARINA, papelDesejado: "diretor" }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: SOCIA, papelDesejado: "gestor" }).ok, true);
  });
});

describe("o gestor administra só os vendedores", () => {
  test("edita e cria vendedor", () => {
    assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: CARLOS }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: null, papelDesejado: "vendedor" }).ok, true);
  });

  test("edita o próprio cadastro, sem trocar o papel — nem para baixo", () => {
    assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: MARINA }).ok, true);
    const v = podeMexerEmUsuario({ ator: MARINA, alvo: MARINA, papelDesejado: "vendedor" });
    assert.equal(v.ok, false);
    assert.match(motivo(v), /diretor/);
  });

  test("ESCALAÇÃO: não cria gestor, diretor nem admin", () => {
    for (const papel of ["gestor", "diretor", "admin"]) {
      const v = podeMexerEmUsuario({ ator: MARINA, alvo: null, papelDesejado: papel });
      assert.equal(v.ok, false, papel);
      assert.equal(status(v), 403, papel);
      assert.match(motivo(v), /vendedores/i);
    }
  });

  test("ESCALAÇÃO: não promove vendedor, nem se promove", () => {
    for (const papel of ["gestor", "diretor", "admin"]) {
      assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: CARLOS, papelDesejado: papel }).ok, false, `vendedor→${papel}`);
      assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: MARINA, papelDesejado: papel }).ok, false, `ela→${papel}`);
    }
  });

  test("não encosta em outro gestor nem num diretor — mesmo na empresa dela", () => {
    for (const alvo of [OUTRO_GESTOR, ROBERTO, SOCIA]) {
      const v = podeMexerEmUsuario({ ator: MARINA, alvo });
      assert.equal(v.ok, false, `${alvo.id}`);
      assert.equal(status(v), 403, "é da mesma empresa e aparece na lista: 404 aqui só confundiria");
    }
    assert.equal(podeMexerEmUsuario({ ator: MARINA, alvo: OUTRO_GESTOR, papelDesejado: "vendedor" }).ok, false, "nem para rebaixar");
  });
});

describe("ESCALAÇÃO — o que a tela de equipe não pode virar", () => {
  test("ninguém de dentro de uma empresa cria administrador da plataforma", () => {
    for (const ator of [ROBERTO, MARINA]) {
      const v = podeMexerEmUsuario({ ator, alvo: null, papelDesejado: "admin" });
      assert.equal(v.ok, false);
      assert.equal(status(v), 403);
    }
  });

  test("o diretor NÃO promove ninguém a admin, nem a si mesmo", () => {
    assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: CARLOS, papelDesejado: "admin" }).ok, false);
    assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: ROBERTO, papelDesejado: "admin" }).ok, false);
    assert.match(motivo(podeMexerEmUsuario({ ator: ROBERTO, alvo: null, papelDesejado: "admin" })), /Master Admin, não/);
  });

  test("ninguém de dentro encosta em quem JÁ é admin, nem para editar o nome", () => {
    // O suporte entra nas contas dos clientes; esse login não pode ser editável
    // por dentro delas.
    for (const ator of [ROBERTO, MARINA]) {
      const v = podeMexerEmUsuario({ ator, alvo: { ...LEANDRO, empresa: ACME } });
      assert.equal(v.ok, false);
      assert.equal(status(v), 404, "403 confirmaria que o admin existe");
    }
  });

  test("papel inventado não passa", () => {
    for (const p of ["super_admin", "ADMIN", "Admin", "root", "", "owner", "Diretor", "master"]) {
      assert.equal(podeMexerEmUsuario({ ator: ROBERTO, alvo: null, papelDesejado: p }).ok, false, p);
    }
  });
});

describe("A PAREDE — a equipe de outro cliente", () => {
  test("ninguém edita gente de outra empresa — e o 404 não confirma que existe", () => {
    for (const ator of [ROBERTO, MARINA]) {
      for (const alvo of [ANA_VERTEX, LUCAS_VERTEX, BRUNA]) {
        const v = podeMexerEmUsuario({ ator, alvo });
        assert.equal(v.ok, false, `${ator.id}→${alvo.id}`);
        assert.equal(status(v), 404, "um 403 diria que aquele id existe");
      }
    }
  });

  test("nem a diretora de lá vem para cá", () => {
    assert.equal(podeMexerEmUsuario({ ator: BRUNA, alvo: CARLOS }).ok, false);
    assert.equal(podeMexerEmUsuario({ ator: LUCAS_VERTEX, alvo: CARLOS }).ok, false);
  });

  test("vendedor não administra ninguém, nem a si mesmo por esta porta", () => {
    for (const alvo of [CARLOS, MARINA, ROBERTO, null]) {
      assert.equal(podeMexerEmUsuario({ ator: CARLOS, alvo, papelDesejado: "vendedor" }).ok, false);
    }
  });

  test("papel desconhecido não administra nada", () => {
    for (const papel of ["supervisor", "", "Gestor", "DIRETOR", "gerente"]) {
      const ator: Pessoa = { id: 9, papel, empresa: ACME };
      assert.equal(podeMexerEmUsuario({ ator, alvo: CARLOS }).ok, false, papel);
    }
  });

  test("sem empresa resolvida ninguém administra ninguém", () => {
    // Sem isto, comparar "mesma empresa" viraria comparar null com null — e
    // dois usuários órfãos passariam a poder se editar.
    for (const papel of ["diretor", "gestor"]) {
      for (const e of [null, undefined, 0, -1]) {
        const orfao: Pessoa = { id: 20, papel, empresa: e as number };
        assert.equal(podeMexerEmUsuario({ ator: orfao, alvo: { id: 99, papel: "vendedor", empresa: e as number } }).ok,
          false, `${papel} empresa=${e}`);
      }
    }
  });
});

describe("o Master Admin — cada empresa é uma, inclusive para ele", () => {
  // A Matriz é a empresa 1, a dele. Visitando, `empresa` é o portal aberto.
  const GESTORA_DA_MATRIZ: Pessoa = { id: 3, papel: "gestor", empresa: 1 };
  const NA_ACME: Pessoa = { id: 1, papel: "admin", empresa: ACME, visitando: true };
  const NA_VERTEX: Pessoa = { id: 1, papel: "admin", empresa: VERTEX, visitando: true };

  test("na Matriz, administra a gente da Matriz", () => {
    assert.equal(podeMexerEmUsuario({ ator: LEANDRO, alvo: GESTORA_DA_MATRIZ }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: LEANDRO, alvo: GESTORA_DA_MATRIZ, papelDesejado: "diretor" }).ok, true);
    for (const papel of ["diretor", "gestor", "vendedor"]) {
      assert.equal(podeMexerEmUsuario({ ator: LEANDRO, alvo: null, papelDesejado: papel }).ok, true, papel);
    }
  });

  test("da Matriz, NÃO mexe na gente dos clientes — ela se administra de dentro do portal de cada um", () => {
    for (const alvo of [CARLOS, MARINA, ROBERTO, BRUNA, ANA_VERTEX]) {
      const v = podeMexerEmUsuario({ ator: LEANDRO, alvo });
      assert.equal(v.ok, false, `${alvo.id}`);
      assert.equal(status(v), 404);
    }
  });

  test("dentro do portal de um cliente, administra todo mundo de lá, em todos os degraus", () => {
    for (const alvo of [CARLOS, MARINA, OUTRO_GESTOR, ROBERTO, SOCIA]) {
      assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo }).ok, true, `${alvo.id}`);
    }
    assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: ROBERTO, papelDesejado: "vendedor" }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: CARLOS, papelDesejado: "diretor" }).ok, true);
    for (const papel of ["diretor", "gestor", "vendedor"]) {
      assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: null, papelDesejado: papel }).ok, true, papel);
    }
  });

  test("A PAREDE vale para ele também: do portal da Acme não encosta na Vertex — e o 404 não confirma", () => {
    for (const alvo of [BRUNA, ANA_VERTEX, LUCAS_VERTEX]) {
      const v = podeMexerEmUsuario({ ator: NA_ACME, alvo });
      assert.equal(v.ok, false, `${alvo.id}`);
      assert.equal(status(v), 404);
    }
    assert.equal(podeMexerEmUsuario({ ator: NA_VERTEX, alvo: BRUNA }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: NA_VERTEX, alvo: CARLOS }).ok, false);
  });

  test("Master Admin é um só: ninguém cria nem promove outro — nem ele, nem da Matriz", () => {
    for (const ator of [LEANDRO, NA_ACME, NA_VERTEX]) {
      for (const alvo of [null, CARLOS, GESTORA_DA_MATRIZ, BRUNA]) {
        const v = podeMexerEmUsuario({ ator, alvo, papelDesejado: "admin" });
        assert.equal(v.ok, false, `${ator.empresa}→${alvo?.id}`);
        assert.equal(status(v), 403);
      }
    }
    assert.match(motivo(podeMexerEmUsuario({ ator: LEANDRO, alvo: null, papelDesejado: "admin" })), /um só/);
  });

  test("uma conta de admin que esteja na empresa em que ele está (a criada pelo sistema) ele edita, rebaixa ou exclui", () => {
    const DE_FABRICA: Pessoa = { id: 99, papel: "admin", empresa: ACME };
    assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: DE_FABRICA }).ok, true);
    assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: DE_FABRICA, papelDesejado: "diretor" }).ok, true);
    // ...mas quem é de dentro continua sem enxergá-la.
    assert.equal(status(podeMexerEmUsuario({ ator: ROBERTO, alvo: DE_FABRICA })), 404);
  });

  test("não troca o próprio papel — a plataforma ficaria sem dono —, mas edita o próprio cadastro", () => {
    const v = podeMexerEmUsuario({ ator: LEANDRO, alvo: LEANDRO, papelDesejado: "diretor" });
    assert.equal(v.ok, false);
    assert.equal(status(v), 403);
    assert.match(motivo(v), /sem dono/);
    assert.equal(podeMexerEmUsuario({ ator: LEANDRO, alvo: LEANDRO }).ok, true);
  });

  test("papel inventado não passa nem para ele", () => {
    for (const p of ["super_admin", "ADMIN", "root", "", "owner", "master"]) {
      assert.equal(podeMexerEmUsuario({ ator: NA_ACME, alvo: null, papelDesejado: p }).ok, false, p);
    }
  });

  test("a marca de visita não dá poder a quem não é admin", () => {
    // `visitando` vem do servidor, mas a função não pode depender disso.
    assert.equal(podeMexerEmUsuario({ ator: { ...CARLOS, visitando: true }, alvo: CARLOS }).ok, false);
    assert.equal(podeMexerEmUsuario({ ator: { ...MARINA, visitando: true }, alvo: null, papelDesejado: "gestor" }).ok, false);
    assert.equal(empresaDoNovoUsuario({ ...ROBERTO, visitando: true }, VERTEX), ACME);
  });
});

describe("as travas de proteção da empresa", () => {
  test("valem para quem é de dentro — e não para o Master Admin", () => {
    assert.equal(protecaoDaEmpresaVale(LEANDRO), false);
    assert.equal(protecaoDaEmpresaVale({ ...LEANDRO, empresa: ACME, visitando: true }), false);
    for (const ator of [ROBERTO, MARINA, CARLOS]) assert.equal(protecaoDaEmpresaVale(ator), true, ator.papel);
  });
});

describe("em qual empresa o novo usuário nasce", () => {
  test("o diretor e o gestor criam na deles — e o corpo da requisição é ignorado", () => {
    // Aceitar company_id do cliente seria oferecer um jeito de plantar um login
    // dentro de outra empresa.
    for (const ator of [ROBERTO, MARINA]) {
      for (const tentativa of [VERTEX, "5", 999, null, undefined, "abc"]) {
        assert.equal(empresaDoNovoUsuario(ator, tentativa), ACME, JSON.stringify(tentativa));
      }
    }
  });

  test("o Master Admin cria onde está: na Matriz, ou no portal aberto — o corpo não escolhe", () => {
    for (const tentativa of [VERTEX, "5", 1, null, undefined, "abc", -3]) {
      assert.equal(empresaDoNovoUsuario(LEANDRO, tentativa), 1, JSON.stringify(tentativa));
      assert.equal(empresaDoNovoUsuario({ ...LEANDRO, empresa: ACME, visitando: true }, tentativa), ACME, JSON.stringify(tentativa));
    }
  });

  test("PROPRIEDADE: ninguém cria fora da empresa em que está", () => {
    for (const papel of ["admin", "diretor", "gestor", "vendedor", "gerente", ""]) {
      for (const tentativa of [VERTEX, "5", 0, -1, "abc", null]) {
        const ator: Pessoa = { id: 20, papel, empresa: ACME };
        assert.equal(empresaDoNovoUsuario(ator, tentativa), ACME, `${papel} / ${tentativa}`);
      }
    }
  });
});
