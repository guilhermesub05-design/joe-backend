import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  podeAbrir, modulosDe, chavesAjustaveis, excecaoValida, padraoDoJoe, perfisQueConfigura,
  ehGestao, ehDiretoria, MODULOS, MODULOS_DA_PLATAFORMA, PAPEIS, NOME_DO_PAPEL, GRUPOS,
  operaFinanceiro, MODULOS_DO_FINANCEIRO,
} from "./permissoes.ts";

const TUDO_LIGADO = Object.fromEntries([...MODULOS.map((m) => m.chave), ...MODULOS_DA_PLATAFORMA].map((c) => [c, true]));
const TUDO_DESLIGADO = Object.fromEntries(Object.keys(TUDO_LIGADO).map((c) => [c, false]));

describe("o teto do papel — o que nenhuma chave levanta", () => {
  test("ESCALAÇÃO: nem exceção nem perfil dão a um vendedor a administração da empresa", () => {
    // O ataque mais óbvio contra esta tela: se uma marcação pudesse liberar
    // "users", um vendedor com acesso a ela criaria o próprio login de diretor.
    for (const perigoso of ["users", "settings", "planos", "hubspot"]) {
      assert.equal(podeAbrir({ papel: "vendedor", chave: perigoso, excecoes: { [perigoso]: true } }), false, `exceção abriu ${perigoso}`);
      assert.equal(podeAbrir({ papel: "vendedor", chave: perigoso, perfil: { [perigoso]: true } }), false, `perfil abriu ${perigoso}`);
    }
  });

  test("ESCALAÇÃO: nenhuma marcação dá ao gestor o plano ou as configurações da empresa", () => {
    // É o que separa o gestor do diretor: o que é do dono da conta.
    for (const doDiretor of ["settings", "planos"]) {
      assert.equal(podeAbrir({ papel: "gestor", chave: doDiretor, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO }), false, doDiretor);
    }
  });

  test("e essas chaves nem aparecem para ajustar", () => {
    const doVendedor = chavesAjustaveis("vendedor").map((m) => m.chave);
    for (const perigoso of ["users", "settings", "planos", "hubspot"]) {
      assert.equal(doVendedor.includes(perigoso), false, perigoso);
      assert.equal(excecaoValida("vendedor", perigoso), false, perigoso);
    }
    const doGestor = chavesAjustaveis("gestor").map((m) => m.chave);
    for (const perigoso of ["settings", "planos"]) {
      assert.equal(doGestor.includes(perigoso), false, perigoso);
      assert.equal(excecaoValida("gestor", perigoso), false, perigoso);
    }
    // O diretor pode dar ao gestor a equipe de vendedores e as integrações.
    assert.equal(excecaoValida("gestor", "users"), true);
    assert.equal(excecaoValida("gestor", "hubspot"), true);
  });

  test("diretor e Master Admin não têm chave: não existe marcação válida para eles", () => {
    for (const papel of ["diretor", "admin", "", "estagiario"]) {
      for (const m of MODULOS) assert.equal(excecaoValida(papel, m.chave), false, `${papel}/${m.chave}`);
    }
  });

  test("o painel da plataforma é só do Master Admin", () => {
    for (const p of ["diretor", "gestor", "vendedor"]) {
      for (const chave of MODULOS_DA_PLATAFORMA) {
        assert.equal(podeAbrir({ papel: p, chave, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO }), false, `${p}/${chave}`);
      }
    }
    for (const chave of MODULOS_DA_PLATAFORMA) assert.equal(podeAbrir({ papel: "admin", chave }), true, chave);
  });

  test("Treinar o JOE é da plataforma: diretor não recebe, nem por marcação", () => {
    // A memória do JOE é uma só para todos os clientes. Um diretor com esta
    // chave reescrevia o agente de todas as outras empresas.
    for (const p of ["diretor", "gestor", "vendedor"]) {
      assert.equal(modulosDe({ papel: p, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO }).includes("treinar"), false, p);
    }
    assert.equal(modulosDe({ papel: "admin" }).includes("treinar"), true, "o Master Admin perdeu a aba Treinar");
  });

  test("módulo inventado não abre nada — nem para o Master Admin", () => {
    // Chave vinda do corpo de uma requisição não pode virar porta.
    for (const p of PAPEIS) {
      assert.equal(podeAbrir({ papel: p, chave: "modulo_que_nao_existe", excecoes: { modulo_que_nao_existe: true } }), false, p);
    }
  });

  test("papel desconhecido não herda nada", () => {
    for (const papel of ["estagiario", "", "Diretor", "ADMIN", "super_admin", "owner"]) {
      for (const chave of ["kanban", "dashboard", "settings", "users"]) {
        assert.equal(podeAbrir({ papel, chave, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO }), false, `${papel}/${chave}`);
      }
    }
  });

  test("PROPRIEDADE: a escada — o que um degrau pode ter, o de cima também pode", () => {
    const ordem = ["vendedor", "gestor", "diretor", "admin"];
    for (const m of [...MODULOS.map((x) => x.chave), ...MODULOS_DA_PLATAFORMA]) {
      for (let i = 0; i < ordem.length - 1; i++) {
        const baixo = podeAbrir({ papel: ordem[i]!, chave: m, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO });
        const cima = podeAbrir({ papel: ordem[i + 1]!, chave: m, excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO });
        assert.ok(!baixo || cima, `${ordem[i]} pode ${m} e ${ordem[i + 1]} não`);
      }
    }
  });
});

describe("diretor e Master Admin mandam", () => {
  test("o diretor abre tudo o que é da empresa, sem depender de chave", () => {
    for (const m of MODULOS) assert.equal(podeAbrir({ papel: "diretor", chave: m.chave }), true, m.chave);
  });

  test("nenhuma marcação tranca o diretor para fora da própria empresa", () => {
    // Um clique errado não pode deixar o dono da conta sem acesso à
    // configuração dela — não haveria como desfazer de dentro do app.
    for (const m of MODULOS) {
      assert.equal(podeAbrir({ papel: "diretor", chave: m.chave, excecoes: TUDO_DESLIGADO, perfil: TUDO_DESLIGADO }), true, m.chave);
    }
  });

  test("o Master Admin abre tudo, inclusive a plataforma", () => {
    const a = modulosDe({ papel: "admin", excecoes: TUDO_DESLIGADO, perfil: TUDO_DESLIGADO });
    for (const m of MODULOS) assert.ok(a.includes(m.chave), m.chave);
    for (const p of MODULOS_DA_PLATAFORMA) assert.ok(a.includes(p), p);
  });
});

describe("o gestor — logo abaixo do diretor", () => {
  test("o padrão: conduz a operação e a equipe de vendedores; integrações vêm desligadas", () => {
    for (const chave of ["kanban", "analytics", "team", "produtos", "funil", "contratos", "ranking", "users"]) {
      assert.equal(podeAbrir({ papel: "gestor", chave }), true, chave);
    }
    assert.equal(podeAbrir({ papel: "gestor", chave: "hubspot" }), false, "integrações vêm desligadas");
  });

  test("o perfil de Gestores vale para todos, e a exceção de um vale só para ele", () => {
    const perfil = { analytics: false, hubspot: true };
    assert.equal(podeAbrir({ papel: "gestor", chave: "analytics", perfil }), false);
    assert.equal(podeAbrir({ papel: "gestor", chave: "hubspot", perfil }), true);
    assert.equal(podeAbrir({ papel: "gestor", chave: "analytics", perfil, excecoes: { analytics: true } }), true);
    assert.equal(podeAbrir({ papel: "gestor", chave: "hubspot", perfil, excecoes: { hubspot: false } }), false);
  });

  test("o diretor pode tirar do gestor a tela de Usuários", () => {
    assert.equal(podeAbrir({ papel: "gestor", chave: "users", perfil: { users: false } }), false);
  });

  test("Dashboard, Kanban e Agenda vêm ligados, e o diretor pode desligar (sem trava de “sempre”)", () => {
    for (const chave of ["dashboard", "kanban", "agenda"]) {
      assert.equal(podeAbrir({ papel: "gestor", chave }), true, chave);
      assert.equal(podeAbrir({ papel: "gestor", chave, perfil: TUDO_DESLIGADO }), false, chave);
      assert.equal(podeAbrir({ papel: "gestor", chave, perfil: TUDO_DESLIGADO, excecoes: { [chave]: true } }), true, chave);
    }
  });
});

describe("o vendedor — padrão, perfil e exceção", () => {
  test("o básico do trabalho vem ligado, mas quem decide é o diretor (out/2026: sem “sempre”)", () => {
    for (const chave of ["dashboard", "kanban", "agenda"]) {
      assert.equal(podeAbrir({ papel: "vendedor", chave }), true, chave);
      assert.equal(podeAbrir({ papel: "vendedor", chave, perfil: TUDO_DESLIGADO }), false, chave);
      assert.equal(podeAbrir({ papel: "vendedor", chave, excecoes: TUDO_DESLIGADO, perfil: TUDO_LIGADO }), false, chave);
      assert.ok(chavesAjustaveis("vendedor").some((m) => m.chave === chave), `${chave} vira chave na tela`);
    }
    assert.ok(MODULOS.every((m) => m.vendedor !== "sempre" && m.gestor !== "sempre"), "nenhum módulo trancado em “sempre”");
  });

  test("o ajustável obedece: exceção > perfil > padrão do JOE", () => {
    assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics" }), false, "padrão é desligado");
    assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", perfil: { analytics: true } }), true, "o perfil ligou para todos");
    assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", perfil: { analytics: true }, excecoes: { analytics: false } }), false, "a exceção tirou de um");
    assert.equal(podeAbrir({ papel: "vendedor", chave: "whatsapp" }), true, "padrão é ligado");
    assert.equal(podeAbrir({ papel: "vendedor", chave: "whatsapp", perfil: { whatsapp: false } }), false, "o perfil desligou");
    assert.equal(podeAbrir({ papel: "vendedor", chave: "whatsapp", perfil: { whatsapp: false }, excecoes: { whatsapp: true } }), true, "a exceção religou para um");
  });

  test("marcação de outro módulo não contamina", () => {
    assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", excecoes: { ranking: true }, perfil: { team: true } }), false);
  });

  test("valor estranho cai no próximo nível, nunca em 'liberado'", () => {
    for (const lixo of ["true", 1, null, undefined, {}, [], "sim"]) {
      const e = { analytics: lixo } as unknown as Record<string, boolean>;
      assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", excecoes: e }), false, `exceção ${JSON.stringify(lixo)}`);
      assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", perfil: e }), false, `perfil ${JSON.stringify(lixo)}`);
      assert.equal(podeAbrir({ papel: "vendedor", chave: "analytics", perfil: { analytics: true }, excecoes: e }), true, "lixo na exceção não derruba o perfil");
    }
  });
});

describe("o menu que a tela monta", () => {
  test("vendedor novo já entra com um app utilizável", () => {
    const m = modulosDe({ papel: "vendedor" });
    assert.ok(m.includes("kanban"));
    assert.ok(m.includes("dashboard"));
    assert.ok(m.length >= 8, `veio com ${m.length} módulos só`);
  });

  test("vendedor nunca recebe administração da empresa", () => {
    const m = modulosDe({ papel: "vendedor", excecoes: TUDO_LIGADO, perfil: TUDO_LIGADO });
    for (const proibido of ["users", "settings", "planos", "hubspot", "funcionalidades", "empresas", "treinar"]) {
      assert.equal(m.includes(proibido), false, proibido);
    }
  });

  test("cada degrau vê mais que o de baixo", () => {
    const v = modulosDe({ papel: "vendedor" }).length;
    const g = modulosDe({ papel: "gestor" }).length;
    const d = modulosDe({ papel: "diretor" }).length;
    const a = modulosDe({ papel: "admin" }).length;
    assert.ok(v < g, `vendedor ${v} não é menos que gestor ${g}`);
    assert.ok(g < d, `gestor ${g} não é menos que diretor ${d}`);
    assert.ok(d < a, `diretor ${d} não é menos que o Master Admin ${a}`);
  });
});

describe("quem configura quem", () => {
  test("o diretor e o Master Admin configuram Gestores e Vendedores", () => {
    for (const p of ["diretor", "admin"]) {
      assert.deepEqual(perfisQueConfigura(p, { temUsuarios: false }), ["gestor", "vendedor"], p);
    }
  });

  test("o gestor configura só Vendedores — e só se tiver Usuários & Acessos", () => {
    assert.deepEqual(perfisQueConfigura("gestor", { temUsuarios: true }), ["vendedor"]);
    assert.deepEqual(perfisQueConfigura("gestor", { temUsuarios: false }), []);
  });

  test("ninguém configura o próprio perfil, e vendedor não configura nada", () => {
    assert.equal(perfisQueConfigura("gestor", { temUsuarios: true }).includes("gestor"), false);
    for (const p of ["vendedor", "", "estagiario"]) assert.deepEqual(perfisQueConfigura(p, { temUsuarios: true }), [], p);
  });
});

describe("as perguntas das rotas", () => {
  test("ehGestao: quem conduz a operação da empresa", () => {
    assert.deepEqual(["admin", "diretor", "gestor", "vendedor", "", "Gestor", null, undefined].map((p) => ehGestao(p)),
      [true, true, true, false, false, false, false, false]);
  });

  test("ehDiretoria: quem administra a empresa", () => {
    assert.deepEqual(["admin", "diretor", "gestor", "vendedor", "", "DIRETOR", null].map((p) => ehDiretoria(p)),
      [true, true, false, false, false, false, false]);
  });
});

describe("o catálogo em si", () => {
  test("nenhuma chave repetida, e nenhuma colide com a plataforma", () => {
    const chaves = MODULOS.map((m) => m.chave);
    assert.equal(new Set(chaves).size, chaves.length);
    for (const p of MODULOS_DA_PLATAFORMA) assert.equal(chaves.includes(p), false, p);
  });

  test("todo módulo tem nome, explicação em linguagem de gente, grupo e regra para os dois perfis", () => {
    const grupos = new Set(GRUPOS.map((g) => g.id));
    const regras = new Set(["sempre", "ligado", "desligado", "nunca"]);
    for (const m of MODULOS) {
      assert.ok(m.nome.length > 2, m.chave);
      assert.ok(m.descricao.length > 10, `${m.chave} sem descrição útil`);
      assert.equal(/[A-Z_]{4,}|null|undefined/.test(m.descricao), false, `${m.chave} com jargão`);
      assert.ok(grupos.has(m.grupo), `${m.chave} sem grupo`);
      assert.ok(regras.has(m.vendedor) && regras.has(m.gestor), `${m.chave} com regra estranha`);
    }
  });

  test("o básico é básico para os dois perfis", () => {
    for (const m of MODULOS) {
      if (m.vendedor === "sempre" || m.gestor === "sempre") {
        assert.equal(m.vendedor, m.gestor, `${m.chave} é básico para um perfil e não para o outro`);
      }
    }
  });

  test("o padrão do JOE é o que a regra diz, sem nada marcado", () => {
    for (const papel of ["gestor", "vendedor"] as const) {
      for (const m of MODULOS) {
        assert.equal(padraoDoJoe(papel, m.chave), podeAbrir({ papel, chave: m.chave }), `${papel}/${m.chave}`);
      }
    }
  });

  test("todo papel tem nome de tela", () => {
    for (const p of PAPEIS) assert.ok(NOME_DO_PAPEL[p].length > 3, p);
    assert.equal(NOME_DO_PAPEL.admin, "Master Admin");
  });
});

describe("o Diretor Financeiro e a Governança", () => {
  test("o Diretor Financeiro abre o conjunto fixo dele — e nada mais, por marcação nenhuma", () => {
    const tudoLigado = Object.fromEntries(MODULOS.map((m) => [m.chave, true]));
    const abre = modulosDe({ papel: "diretor_financeiro", perfil: tudoLigado, excecoes: tudoLigado });
    assert.deepEqual([...abre].sort(), [...MODULOS_DO_FINANCEIRO].sort());
    for (const chave of ["governanca", "kanban", "contatos", "users", "settings", "planos", "infra"]) {
      assert.equal(podeAbrir({ papel: "diretor_financeiro", chave, perfil: tudoLigado, excecoes: tudoLigado }), false, chave);
    }
  });

  test("a Governança é só da diretoria: quem confere não é quem opera", () => {
    assert.equal(podeAbrir({ papel: "diretor", chave: "governanca" }), true);
    assert.equal(podeAbrir({ papel: "admin", chave: "governanca" }), true);
    const tudoLigado = { governanca: true };
    for (const papel of ["gestor", "vendedor", "diretor_financeiro"]) {
      assert.equal(podeAbrir({ papel, chave: "governanca", perfil: tudoLigado, excecoes: tudoLigado }), false, papel);
    }
  });

  test("quem opera o financeiro: a gestão e o Diretor Financeiro; vendedor e papel estranho, não", () => {
    for (const p of ["admin", "diretor", "gestor", "diretor_financeiro"]) assert.equal(operaFinanceiro(p), true, p);
    for (const p of ["vendedor", "estagiario", "", null, undefined]) assert.equal(operaFinanceiro(p as string), false, String(p));
    assert.equal(ehGestao("diretor_financeiro"), false, "o Diretor Financeiro não é gestão de vendas");
    assert.equal(NOME_DO_PAPEL.diretor_financeiro, "Diretor Financeiro");
  });
});
