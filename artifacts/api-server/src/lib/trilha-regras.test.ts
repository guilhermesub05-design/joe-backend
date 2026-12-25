import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  GENESE, canonico, paraJson, hashDoRegistro, conferirCadeia, codigoDoSelo, lerCodigo,
  limparIp, ipInterno, ipDoPedido, lerFiltrosDaTrilha, ACOES, ehAcao,
  type ConteudoDoRegistro, type LinhaGravada,
} from "./trilha-regras.ts";

function conteudo(seq: number, extra: Partial<ConteudoDoRegistro> = {}): ConteudoDoRegistro {
  return {
    ownerId: 8, seq, timestamp: `2026-10-17T14:3${seq % 10}:00.123Z`,
    userId: 12, userNome: "Carla Souza", userEmail: "carla@acme.com", userPapel: "diretor_financeiro", ipAddress: "203.0.113.9",
    actionType: "PAGAMENTO_CONTA", alvoTipo: "lancamento", alvoId: 100 + seq,
    descricao: `pagou a conta “Luz” — R$ 850,00 (${seq})`, valorCentavos: 85000, alerta: false,
    oldValue: { status: "pendente", valor_centavos: 85000 }, newValue: { status: "liquidado", valor_centavos: 85000 },
    ...extra,
  };
}
function corrente(n: number): LinhaGravada[] {
  const out: LinhaGravada[] = [];
  let ant = GENESE;
  for (let i = 1; i <= n; i++) {
    const c = conteudo(i);
    const hash = hashDoRegistro(ant, c);
    out.push({ ...c, hashAnterior: ant, hash });
    ant = hash;
  }
  return out;
}

describe("o selo de cada registro", () => {
  test("não depende da ordem das chaves (o jsonb devolve noutra ordem)", () => {
    assert.equal(canonico({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }), canonico({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }));
    const c = conteudo(1);
    const virado = { ...c, oldValue: { valor_centavos: 85000, status: "pendente" } };
    assert.equal(hashDoRegistro(GENESE, c), hashDoRegistro(GENESE, virado));
  });

  test("qualquer campo que muda muda o selo — inclusive o IP, o papel e o antes", () => {
    const base = hashDoRegistro(GENESE, conteudo(1));
    const mudancas: Partial<ConteudoDoRegistro>[] = [
      { valorCentavos: 85001 }, { ipAddress: "203.0.113.10" }, { userPapel: "diretor" }, { alerta: true },
      { oldValue: { status: "pendente", valor_centavos: 80000 } }, { timestamp: "2026-10-17T14:31:00.124Z" }, { descricao: "outra" },
    ];
    for (const m of mudancas) assert.notEqual(hashDoRegistro(GENESE, conteudo(1, m)), base, JSON.stringify(m));
    assert.notEqual(hashDoRegistro("f".repeat(64), conteudo(1)), base, "o selo anterior também entra");
    assert.match(base, /^[0-9a-f]{64}$/);
  });

  test("o que vai para o banco é o mesmo que entra no selo (sem undefined, sem caractere nulo)", () => {
    assert.deepEqual(paraJson({ a: undefined, b: "x\u0000y", c: [undefined, 1], d: new Date("2026-01-02T03:04:05.000Z") }), { b: "xy", c: [null, 1], d: "2026-01-02T03:04:05.000Z" });
    assert.equal(paraJson(undefined), null);
  });
});

describe("a corrente", () => {
  test("inteira, confere", () => {
    const c = conferirCadeia(corrente(6), null);
    assert.equal(c.ok, true);
    assert.equal(c.conferidas, 6);
  });

  test("em lotes, continua de onde parou", () => {
    const tudo = corrente(7);
    const a = conferirCadeia(tudo.slice(0, 3), null);
    assert.ok(a.ok);
    const b = conferirCadeia(tudo.slice(3), a.ok ? a.ultimo : null);
    assert.ok(b.ok);
    assert.equal(b.conferidas, 4);
  });

  test("um valor trocado depois de gravado: acusa o registro exato", () => {
    const t = corrente(5);
    t[2] = { ...t[2]!, valorCentavos: 1 };
    const c = conferirCadeia(t, null);
    assert.deepEqual({ ok: c.ok, seq: !c.ok && c.seq, motivo: !c.ok && c.motivo, conferidas: c.conferidas }, { ok: false, seq: 3, motivo: "conteudo", conferidas: 2 });
  });

  test("um registro apagado: acusa o buraco", () => {
    const t = corrente(5);
    t.splice(1, 1);
    const c = conferirCadeia(t, null);
    assert.equal(c.ok, false);
    assert.equal(!c.ok && c.seq, 2);
    assert.equal(!c.ok && c.motivo, "sequencia");
  });

  test("um registro recalculado por quem não tem a corrente inteira: o elo seguinte quebra", () => {
    const t = corrente(4);
    const falso = { ...conteudo(2), descricao: "pagou outra coisa" };
    t[1] = { ...falso, hashAnterior: t[0]!.hash, hash: hashDoRegistro(t[0]!.hash, falso) };
    const c = conferirCadeia(t, null);
    assert.equal(!c.ok && c.seq, 3);
    assert.equal(!c.ok && c.motivo, "elo");
  });

  test("a primeira linha precisa apontar para a gênese", () => {
    const t = corrente(2);
    t[0] = { ...t[0]!, hashAnterior: "1".repeat(64) };
    const c = conferirCadeia(t, null);
    assert.equal(!c.ok && c.motivo, "elo");
  });
});

describe("o código de verificação do relatório", () => {
  test("16 caracteres do selo, em quatro grupos; e a leitura aceita com ou sem traço", () => {
    const h = "9f3a0c217b44e1d0" + "a".repeat(48);
    assert.equal(codigoDoSelo(h), "9F3A-0C21-7B44-E1D0");
    assert.equal(lerCodigo("9F3A-0C21-7B44-E1D0"), "9f3a0c217b44e1d0");
    assert.equal(lerCodigo(" 9f3a0c217b44e1d0 "), "9f3a0c217b44e1d0");
    for (const ruim of ["9F3A-0C21-7B44", "9F3A-0C21-7B44-E1DZ", "", null, "' OR 1=1 --"]) assert.equal(lerCodigo(ruim), null, String(ruim));
  });
});

describe("o IP de quem apertou o botão", () => {
  test("limpa o endereço", () => {
    assert.equal(limparIp("::ffff:189.40.12.7"), "189.40.12.7");
    assert.equal(limparIp("189.40.12.7:51234"), "189.40.12.7");
    assert.equal(limparIp("[2804:14c::1]:443"), "2804:14c::1");
    assert.equal(limparIp("não é ip"), null);
  });

  test("rede interna é de proxy, não de pessoa", () => {
    for (const ip of ["10.1.2.3", "172.20.0.1", "192.168.0.10", "127.0.0.1", "169.254.1.1", "100.64.0.5", "::1", "fd00::1", "fe80::1"]) assert.equal(ipInterno(ip), true, ip);
    for (const ip of ["189.40.12.7", "172.32.0.1", "8.8.8.8", "2804:14c::1"]) assert.equal(ipInterno(ip), false, ip);
  });

  test("atrás do proxy: o público mais à direita; o que o cliente escreveu à esquerda não vale", () => {
    assert.equal(ipDoPedido({ remoto: "127.0.0.1", encaminhado: "203.0.113.9" }), "203.0.113.9");
    assert.equal(ipDoPedido({ remoto: "::ffff:10.0.0.2", encaminhado: "1.2.3.4, 203.0.113.9" }), "203.0.113.9");
    assert.equal(ipDoPedido({ remoto: "10.0.0.2", encaminhado: "203.0.113.9, 10.0.0.7" }), "203.0.113.9");
    assert.equal(ipDoPedido({ remoto: "127.0.0.1" }), "127.0.0.1");
  });

  test("sem proxy (soquete público): o soquete, e o cabeçalho é ignorado", () => {
    assert.equal(ipDoPedido({ remoto: "189.40.12.7", encaminhado: "1.2.3.4" }), "189.40.12.7");
  });
});

describe("os filtros da tela", () => {
  test("lê datas, pessoa, alertas, página e limite", () => {
    const f = lerFiltrosDaTrilha({ de: "2026-10-01", ate: "17/10/2026", usuario: "12", so_alertas: "1", antes_de: "57", limite: "500" });
    assert.deepEqual(f, { ok: true, valor: { de: "2026-10-01", ate: "2026-10-17", usuario: 12, soAlertas: true, antesDe: 57, limite: 200 } });
    assert.deepEqual(lerFiltrosDaTrilha({}), { ok: true, valor: { de: null, ate: null, usuario: null, soAlertas: false, antesDe: null, limite: 60 } });
  });

  test("recusa o que não faz sentido", () => {
    for (const q of [{ de: "2026-10-18", ate: "2026-10-01" }, { de: "2026-02-30" }, { usuario: "abc" }, { usuario: "-1" }, { antes_de: "1.5" }, { limite: "0" }]) {
      assert.equal(lerFiltrosDaTrilha(q).ok, false, JSON.stringify(q));
    }
  });
});

test("toda ação tem nome; e ação inventada não passa", () => {
  for (const [k, v] of Object.entries(ACOES)) assert.ok(v.nome.length > 3, k);
  assert.equal(ehAcao("PAGAMENTO_CONTA"), true);
  assert.equal(ehAcao("toString"), false);
});
