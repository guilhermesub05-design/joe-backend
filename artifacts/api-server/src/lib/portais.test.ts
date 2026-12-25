import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { lerEmpresaPedida, decidirAcesso } from "./portais.ts";

// Duas empresas assinantes: a Acme (id 2) e a Vertex (id 5). O Leandro (id 1)
// é o dono da plataforma (Master Admin). Roberto é o diretor da Acme e Marina a
// gestora dela; Carlos e Ana, vendedores. Bruna é diretora da Vertex.
const ACME = 2, VERTEX = 5, PLATAFORMA = 1;
const LEANDRO = { usuarioId: 1, empresaDoUsuario: PLATAFORMA, papel: "admin" };
const ROBERTO = { usuarioId: 20, empresaDoUsuario: ACME, papel: "diretor" };
const MARINA = { usuarioId: 25, empresaDoUsuario: ACME, papel: "gestor" };
const CARLOS = { usuarioId: 30, empresaDoUsuario: ACME, papel: "vendedor", sellerId: 7 };
const BRUNA = { usuarioId: 40, empresaDoUsuario: VERTEX, papel: "diretor" };

describe("lerEmpresaPedida — o cabeçalho vem de fora", () => {
  test("id normal passa, com ou sem espaço em volta", () => {
    assert.equal(lerEmpresaPedida("5"), 5);
    assert.equal(lerEmpresaPedida(5), 5);
    assert.equal(lerEmpresaPedida(" 5\n"), 5);
    assert.equal(lerEmpresaPedida(["5", "9"]), 5, "o Express entrega array quando o cabeçalho vem repetido");
  });

  test("ausente ou vazio é 'fica na sua empresa'", () => {
    for (const v of [undefined, null, "", "   ", [], {}]) {
      assert.equal(lerEmpresaPedida(v), null, JSON.stringify(v));
    }
  });

  test("REJEITA o que parseInt e Number aceitariam calados", () => {
    for (const v of ["12abc", "1e3", "0x10", "1 2", "1.5", "+5", "-5", "0", "NaN", "5;DROP"]) {
      assert.equal(lerEmpresaPedida(v), null, v);
    }
  });
});

describe("A PAREDE — entre empresas assinantes", () => {
  test("o diretor e o gestor de um cliente NÃO entram na empresa de outro", () => {
    // É a linha que separa dois contratos. Se ela falhar, a Acme vê o funil da
    // Vertex, e não há conversa depois disso.
    for (const quem of [ROBERTO, MARINA]) {
      const d = decidirAcesso({ ...quem, pedido: VERTEX });
      assert.equal(d.empresa, ACME);
      assert.equal(d.visitando, false);
      assert.match(d.motivo, /só o dono da plataforma/i);
    }
  });

  test("nem o vendedor, nem um papel inventado", () => {
    assert.equal(decidirAcesso({ ...CARLOS, pedido: VERTEX }).empresa, ACME);
    assert.equal(decidirAcesso({ usuarioId: 9, empresaDoUsuario: ACME, papel: "supervisor", pedido: VERTEX }).empresa, ACME);
  });

  test("não existe exceção que atravesse: nenhum argumento muda isso", () => {
    // Varre as combinações que um dia alguém tentaria passar para "liberar".
    for (const papel of ["diretor", "gestor", "vendedor", "supervisor", "", "ADMIN", "Admin", "master"]) {
      for (const sellerId of [undefined, null, 0, 7, -1]) {
        const d = decidirAcesso({ usuarioId: 20, empresaDoUsuario: ACME, papel, pedido: VERTEX, sellerId });
        assert.equal(d.empresa, ACME, `papel=${papel} sellerId=${sellerId} atravessou a parede`);
      }
    }
  });

  test("só o dono da plataforma atravessa, e sai marcado como visita", () => {
    const d = decidirAcesso({ ...LEANDRO, pedido: ACME });
    assert.equal(d.empresa, ACME);
    assert.equal(d.visitando, true);
    assert.equal(d.recorte.tipo, "empresa", "suporte que vê metade do funil não resolve nada");
  });

  test("o admin sem pedir nada fica na empresa dele", () => {
    const d = decidirAcesso({ ...LEANDRO, pedido: null });
    assert.equal(d.empresa, PLATAFORMA);
    assert.equal(d.visitando, false);
  });

  test("pedir a própria empresa não conta como visita", () => {
    assert.equal(decidirAcesso({ ...ROBERTO, pedido: ACME }).visitando, false);
    assert.equal(decidirAcesso({ ...BRUNA, pedido: VERTEX }).visitando, false);
  });
});

describe("O RECORTE — dentro da empresa", () => {
  test("o diretor e o gestor veem a operação inteira da empresa deles", () => {
    for (const quem of [ROBERTO, MARINA]) {
      const d = decidirAcesso({ ...quem, pedido: null });
      assert.equal(d.empresa, ACME);
      assert.deepEqual(d.recorte, { tipo: "empresa" });
    }
  });

  test("o vendedor vê os negócios dele", () => {
    const d = decidirAcesso({ ...CARLOS, pedido: null });
    assert.equal(d.empresa, ACME);
    assert.equal(d.recorte.tipo, "meus");
    assert.equal((d.recorte as { sellerId: number }).sellerId, 7);
  });

  test("CRÍTICO: vendedor sem vínculo vê NADA, não vê tudo", () => {
    // Cair em "a empresa inteira" aqui entregaria o funil completo justamente
    // no caso em que o sistema não sabe quem é a pessoa.
    for (const s of [undefined, null, 0, -1, 1.5, NaN]) {
      const d = decidirAcesso({ usuarioId: 30, empresaDoUsuario: ACME, papel: "vendedor", pedido: null, sellerId: s as number });
      assert.equal(d.recorte.tipo, "nenhum", `sellerId=${s}`);
    }
  });

  test("e a explicação diz o que fazer, não só que está vazio", () => {
    const d = decidirAcesso({ usuarioId: 30, empresaDoUsuario: ACME, papel: "vendedor", pedido: null, sellerId: null });
    const m = (d.recorte as { motivo: string }).motivo;
    assert.match(m, /peça ao gestor/i, "tela vazia sem saída vira chamado de suporte");
  });

  test("papel desconhecido não recebe visão de gestão", () => {
    for (const papel of ["supervisor", "", "Gestor", "GESTOR", "Diretor", "gerente"]) {
      const d = decidirAcesso({ usuarioId: 9, empresaDoUsuario: ACME, papel, pedido: null, sellerId: 7 });
      assert.equal(d.recorte.tipo, "nenhum", papel);
    }
  });
});

describe("estados impossíveis", () => {
  test("usuário sem empresa não cai em empresa nenhuma", () => {
    for (const e of [null, undefined, 0, -1, NaN]) {
      const d = decidirAcesso({ usuarioId: 30, empresaDoUsuario: e as number, papel: "gestor", pedido: ACME });
      assert.equal(d.empresa, 0, `empresa=${e}`);
      assert.equal(d.recorte.tipo, "nenhum");
      assert.equal(d.visitando, false);
    }
  });

  test("PROPRIEDADE: só o admin sai com empresa diferente da dele", () => {
    // Dita direto, varrendo tudo — é a invariante que sustenta o contrato.
    for (const papel of ["admin", "diretor", "gestor", "vendedor", "supervisor", ""]) {
      for (const pedido of [null, ACME, VERTEX, 999]) {
        for (const sellerId of [undefined, 7]) {
          const d = decidirAcesso({ usuarioId: 20, empresaDoUsuario: ACME, papel, pedido, sellerId });
          if (d.empresa !== ACME && d.empresa !== 0) {
            assert.equal(papel, "admin", `${papel} saiu na empresa ${d.empresa}`);
            assert.equal(d.visitando, true, "trocou de empresa sem marcar visita");
          }
        }
      }
    }
  });

  test("PROPRIEDADE: quem não é diretor, gestor nem admin nunca recebe o recorte da empresa", () => {
    for (const papel of ["vendedor", "supervisor", "estagiario", "", "Diretor"]) {
      for (const sellerId of [undefined, null, 7, 0]) {
        const d = decidirAcesso({ usuarioId: 30, empresaDoUsuario: ACME, papel, pedido: null, sellerId: sellerId as number });
        assert.notEqual(d.recorte.tipo, "empresa", `${papel} com sellerId=${sellerId}`);
      }
    }
  });
});
