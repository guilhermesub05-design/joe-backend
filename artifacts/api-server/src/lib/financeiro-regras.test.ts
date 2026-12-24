import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  dvCnpj, cnpjValido, cpfValido, lerDocumento, formatarDocumento, limparDocumento,
  lerPix, formatarPix, tipoProvavelDaChave, lerBanco, formatarBanco, lerRecebedor,
  calcularSplit, mensagemDoSplit, lerParte, lerTaxa, type LinhaDoSplit,
  lerLancamento, lerDataDaLiquidacao, liquidacaoDoRepasse, lerSaldoInicial, situacao,
  hojeEmBrasilia, lerData, somarDias, diasEntre, mesesAte, ultimoDia, somarMeses, rotuloDoMes, nomeDoMes, lerMes, dataBr,
  linhaDaAuditoria, lerId, MAX_LINHAS_SPLIT, lerChaveDeEnvio,
} from "./financeiro-regras.ts";

const CEM_T = 10_000;
const linha = (o: Partial<LinhaDoSplit>): LinhaDoSplit => ({ recebedor: 1, modo: "pct", parte: 4000, taxa: null, quem: "parceiro", ...o });

describe("CNPJ alfanumérico, CNPJ numérico e CPF", () => {
  test("o exemplo da Receita: 12.ABC.345/01DE tem DV 35", () => {
    assert.equal(dvCnpj("12ABC34501DE"), "35");
    assert.equal(cnpjValido("12ABC34501DE35"), true);
    assert.equal(cnpjValido("12ABC34501DE36"), false);
  });
  test("letra minúscula e pontuação viram o CNPJ limpo; a tela mostra com a máscara", () => {
    const d = lerDocumento("12.abc.345/01de-35");
    assert.deepEqual(d, { ok: true, valor: { tipo: "cnpj", numero: "12ABC34501DE35" } });
    assert.equal(formatarDocumento("12ABC34501DE35"), "12.ABC.345/01DE-35");
    assert.equal(limparDocumento(" 12.ABC.345/01DE-35 "), "12ABC34501DE35");
  });
  test("os CNPJs só de números continuam valendo", () => {
    assert.equal(cnpjValido("11222333000181"), true);
    assert.equal(cnpjValido("11222333000182"), false);
    assert.equal(cnpjValido("00000000000000"), false, "14 caracteres iguais passam na conta mas não existem");
    assert.equal(formatarDocumento("11222333000181"), "11.222.333/0001-81");
  });
  test("dígito verificador com letra é recusado com a explicação", () => {
    const d = lerDocumento("12ABC34501DE3A");
    assert.equal(d.ok, false);
    assert.match((d as { erro: string }).erro, /são sempre números/);
  });
  test("CPF: válido, inválido e repetido", () => {
    assert.equal(cpfValido("52998224725"), true);
    assert.equal(cpfValido("12345678909"), true);
    assert.equal(cpfValido("52998224726"), false);
    assert.equal(cpfValido("11111111111"), false);
    assert.deepEqual(lerDocumento("529.982.247-25"), { ok: true, valor: { tipo: "cpf", numero: "52998224725" } });
    assert.equal(formatarDocumento("52998224725"), "529.982.247-25");
  });
  test("incompleto e vazio", () => {
    assert.match((lerDocumento("1122233300018") as { erro: string }).erro, /14 caracteres e o CPF, 11/);
    assert.deepEqual(lerDocumento(""), { ok: true, valor: null });
    assert.deepEqual(lerDocumento(null), { ok: true, valor: null });
  });
});

describe("chave PIX", () => {
  test("e-mail em minúsculas, com o limite do PIX", () => {
    assert.deepEqual(lerPix("email", " Financeiro@Fabrica.COM.br "), { ok: true, valor: { tipo: "email", chave: "financeiro@fabrica.com.br" } });
    assert.equal(lerPix("email", "a@b").ok, false);
    assert.equal(lerPix("email", `${"a".repeat(70)}@fabrica.com`).ok, false);
  });
  test("celular: DDD válido e o 9 na frente, guardado como +55", () => {
    assert.deepEqual(lerPix("telefone", "(11) 98765-4321"), { ok: true, valor: { tipo: "telefone", chave: "+5511987654321" } });
    assert.deepEqual(lerPix("telefone", "+55 11 98765-4321"), { ok: true, valor: { tipo: "telefone", chave: "+5511987654321" } });
    assert.equal(lerPix("telefone", "(11) 3456-7890").ok, false, "fixo não é chave PIX de celular");
    assert.equal(lerPix("telefone", "(20) 98765-4321").ok, false, "DDD 20 não existe");
    assert.equal(formatarPix("telefone", "+5511987654321"), "+55 (11) 98765-4321");
  });
  test("chave aleatória: com ou sem hífens, em minúsculas", () => {
    const k = "123E4567E89B12D3A456426614174000";
    assert.deepEqual(lerPix("aleatoria", k), { ok: true, valor: { tipo: "aleatoria", chave: "123e4567-e89b-12d3-a456-426614174000" } });
    assert.equal(lerPix("aleatoria", "123e4567-e89b").ok, false);
  });
  test("CNPJ e CPF como chave", () => {
    assert.deepEqual(lerPix("cnpj", "12.ABC.345/01DE-35"), { ok: true, valor: { tipo: "cnpj", chave: "12ABC34501DE35" } });
    assert.equal(lerPix("cnpj", "12.ABC.345/01DE-34").ok, false);
    assert.deepEqual(lerPix("cpf", "529.982.247-25"), { ok: true, valor: { tipo: "cpf", chave: "52998224725" } });
    assert.equal(formatarPix("cnpj", "12ABC34501DE35"), "12.ABC.345/01DE-35");
  });
  test("sem chave não é erro; chave sem tipo é adivinhada", () => {
    assert.deepEqual(lerPix("email", ""), { ok: true, valor: null });
    assert.equal(tipoProvavelDaChave("x@y.com"), "email");
    assert.equal(tipoProvavelDaChave("+55 11 98765-4321"), "telefone");
    assert.equal(tipoProvavelDaChave("(11) 98765-4321"), "telefone");
    assert.equal(tipoProvavelDaChave("529.982.247-25"), "cpf");
    assert.equal(tipoProvavelDaChave("12.ABC.345/01DE-35"), "cnpj");
    assert.equal(tipoProvavelDaChave("123e4567-e89b-12d3-a456-426614174000"), "aleatoria");
    assert.deepEqual(lerPix(undefined, "x@y.com"), { ok: true, valor: { tipo: "email", chave: "x@y.com" } });
  });
});

describe("dados bancários e o recebedor", () => {
  test("banco completo, parcial e vazio", () => {
    const b = lerBanco({ banco: "341 — Itaú", agencia: "1234", conta: "12345-6", conta_tipo: "corrente" });
    assert.deepEqual(b, { ok: true, valor: { banco: "341 — Itaú", agencia: "1234", conta: "12345-6", tipo: "corrente" } });
    assert.equal(formatarBanco((b as unknown as { valor: Parameters<typeof formatarBanco>[0] }).valor), "341 — Itaú · Ag 1234 · CC 12345-6");
    assert.equal(lerBanco({ banco: "Itaú", agencia: "", conta: "" }).ok, false);
    assert.deepEqual(lerBanco({}), { ok: true, valor: null });
  });
  test("o recebedor precisa de nome e de CNPJ/CPF; o % padrão é opcional", () => {
    assert.match((lerRecebedor({ documento: "11222333000181" }) as { erro: string }).erro, /nome fantasia/);
    assert.match((lerRecebedor({ nome: "Fábrica XYZ" }) as { erro: string }).erro, /CNPJ \(ou o CPF\)/);
    assert.match((lerRecebedor({ nome: "Fábrica XYZ", documento: "11222333000181", repasse_padrao: "0" }) as { erro: string }).erro, /% padrão/);
    const r = lerRecebedor({ nome: "  Fábrica   XYZ ", documento: "11.222.333/0001-81", pix_tipo: "cnpj", pix_chave: "11.222.333/0001-81", repasse_padrao: "40" });
    assert.ok(r.ok);
    assert.equal(r.ok && r.valor.nome, "Fábrica XYZ");
    assert.equal(r.ok && r.valor.repassePadrao, 4000);
    assert.equal(r.ok && r.valor.pix?.chave, "11222333000181");
  });
});

describe("o split", () => {
  test("o exemplo do pedido: R$ 5.000, Fábrica 40%, TED de R$ 5 descontado do parceiro", () => {
    const s = calcularSplit(500000, [linha({ parte: 4000, taxa: 500, quem: "parceiro" })]);
    assert.equal(s.ok, true);
    assert.equal(s.linhas[0]!.fatia, 200000);
    assert.equal(s.linhas[0]!.liquido, 199500);
    assert.equal(s.linhas[0]!.saida, 200000);
    assert.equal(s.retido, 300000, "a empresa retém R$ 3.000,00");
    assert.equal(s.somaTaxas, 500, "o banco leva R$ 5,00");
    assert.equal(s.somaLiquido, 199500, "a Fábrica recebe R$ 1.995,00");
    assert.equal(mensagemDoSplit(s, () => "Fábrica"), null);
  });
  test("a mesma taxa assumida pela empresa: o parceiro recebe a fatia inteira", () => {
    const s = calcularSplit(500000, [linha({ parte: 4000, taxa: 500, quem: "empresa" })]);
    assert.equal(s.linhas[0]!.liquido, 200000);
    assert.equal(s.retido, 299500);
    assert.equal(s.taxasEmpresa, 500);
  });
  test("três parceiros de 33,33%: o centavo que sobra fica com a empresa, e tudo fecha", () => {
    const s = calcularSplit(10000, [linha({ recebedor: 1, parte: 3333 }), linha({ recebedor: 2, parte: 3333 }), linha({ recebedor: 3, parte: 3333 })]);
    assert.deepEqual(s.linhas.map((l) => l.fatia), [3333, 3333, 3333]);
    assert.equal(s.retido, 1);
  });
  test("o arredondamento é ao centavo, metade para cima, uma vez por fatia", () => {
    assert.equal(calcularSplit(5, [linha({ parte: 5000 })]).linhas[0]!.fatia, 3, "50% de R$ 0,05 = R$ 0,025 → R$ 0,03");
    assert.equal(calcularSplit(12345, [linha({ parte: 1234 })]).linhas[0]!.fatia, 1523, "12,34% de R$ 123,45 = 15,23373 → R$ 15,23");
    assert.equal(calcularSplit(999_999_999_999_999, [linha({ parte: 1 })]).linhas[0]!.fatia, 100_000_000_000, "valores no limite sem perder centavo");
  });
  test("50% + 50% de R$ 100,01: o arredondamento não inventa o centavo (R$ 50,01 + R$ 50,00)", () => {
    const s = calcularSplit(10001, [linha({ recebedor: 1, parte: 5000 }), linha({ recebedor: 2, parte: 5000 })]);
    assert.equal(s.ok, true, "100% para os parceiros não pode travar por causa de um centavo");
    assert.deepEqual(s.linhas.map((l) => l.fatia), [5001, 5000]);
    assert.equal(s.retido, 0);
    assert.deepEqual(s.ajustadas, [1], "o centavo sai da linha de baixo no empate");
  });
  test("o centavo sai de quem foi arredondado para cima com a menor fração", () => {
    // R$ 0,10 em 3 partes de 33,35% + 33,35% + 33,30%: 3,335 · 3,335 · 3,33 → 3 + 3 + 3 = 9; arredondadas 3+3+3, sem ajuste.
    const a = calcularSplit(10, [linha({ recebedor: 1, parte: 3335 }), linha({ recebedor: 2, parte: 3335 }), linha({ recebedor: 3, parte: 3330 })]);
    assert.deepEqual(a.linhas.map((l) => l.fatia), [3, 3, 3]);
    assert.deepEqual(a.ajustadas, []);
    // R$ 1,01: 60% = 60,6 → 61 (fração ,6) · 40% = 40,4 → 40 · soma exata 101 → sem ajuste.
    const b = calcularSplit(101, [linha({ recebedor: 1, parte: 6000 }), linha({ recebedor: 2, parte: 4000 })]);
    assert.deepEqual(b.linhas.map((l) => l.fatia), [61, 40]);
    // R$ 0,03 em 50% + 25% + 25%: 1,5 · 0,75 · 0,75 → 2 + 1 + 1 = 4 > 3: tira de quem subiu com a menor fração (0,75 < 1,5? as frações são ,5 · ,75 · ,75 → a de ,5).
    const c = calcularSplit(3, [linha({ recebedor: 1, parte: 5000 }), linha({ recebedor: 2, parte: 2500 }), linha({ recebedor: 3, parte: 2500 })]);
    assert.deepEqual(c.linhas.map((l) => l.fatia), [1, 1, 1]);
    assert.deepEqual(c.ajustadas, [0]);
    assert.equal(c.retido, 0);
  });
  test("o ajuste nunca deixa uma fatia de percentual passar da soma: Σ% ≤ 100% sem taxa nunca trava (5 mil sorteios)", () => {
    const r = (n: number) => Math.floor(Math.random() * n);
    for (let i = 0; i < 5000; i++) {
      const total = 1 + r(10 ** (1 + r(9)));
      const n = 1 + r(6);
      let resto = CEM_T;
      const linhas = Array.from({ length: n }, (_, k) => {
        const p = k === n - 1 ? resto : r(resto + 1);
        resto -= p;
        return linha({ recebedor: k + 1, parte: p });
      }).filter((l) => (l.parte ?? 0) > 0);
      const s = calcularSplit(total, linhas);
      if (s.linhas.some((l) => l.problema === "fatia_zero")) continue;
      assert.equal(s.problema, null, `total ${total} ${JSON.stringify(linhas.map((l) => l.parte))}`);
      assert.ok(s.retido! >= 0);
      for (const [k, l] of s.linhas.entries()) {
        const exato = (total * (linhas[k]!.parte ?? 0)) / CEM_T;
        assert.ok(Math.abs(l.fatia! - exato) < 1, "cada fatia fica a menos de um centavo do exato");
      }
    }
  });
  test("passou do valor: o Salvar trava e a mensagem diz quanto", () => {
    const s = calcularSplit(100000, [linha({ recebedor: 1, parte: 6000 }), linha({ recebedor: 2, parte: 5000, taxa: 1000, quem: "empresa" })]);
    assert.equal(s.ok, false);
    assert.equal(s.problema, "passou");
    assert.equal(s.excesso, 11000);
    assert.equal(mensagemDoSplit(s, (i) => ["A", "B"][i]!), "As fatias e as taxas passam do valor recebido em R$ 110,00. Reduza as partes ou deixe a taxa com o parceiro.");
  });
  test("100% para o parceiro e a empresa assumindo a taxa: saldo negativo, trava", () => {
    const s = calcularSplit(10000, [linha({ parte: 10000, taxa: 350, quem: "empresa" })]);
    assert.equal(s.retido, -350);
    assert.equal(s.ok, false);
  });
  test("a taxa que cobre a fatia do parceiro trava a linha", () => {
    const s = calcularSplit(100000, [linha({ modo: "fixo", parte: 300, taxa: 500 })]);
    assert.equal(s.linhas[0]!.problema, "taxa_cobre_fatia");
    assert.equal(mensagemDoSplit(s, () => "Fábrica"), "A taxa de Fábrica (R$ 5,00) cobre a fatia inteira (R$ 3,00): não sobra nada para o parceiro.");
    assert.equal(calcularSplit(100000, [linha({ modo: "fixo", parte: 300, taxa: 500, quem: "empresa" })]).ok, true);
  });
  test("cada problema da linha tem a sua frase", () => {
    const n = () => "Fábrica";
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ recebedor: null })]), n), "Escolha o recebedor da linha 1.");
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ parte: null })]), n), "Informe quanto vai para Fábrica.");
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ parte: NaN })]), n), "A parte de Fábrica não é um valor válido.");
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ parte: 0 })]), n), "A parte de Fábrica precisa ser maior que zero.");
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ parte: 15000 })]), n), "A parte de Fábrica passa de 100%.");
    assert.equal(mensagemDoSplit(calcularSplit(1000, [linha({ taxa: NaN })]), n), "A taxa de Fábrica não é um valor válido.");
    assert.equal(mensagemDoSplit(calcularSplit(100, [linha({ parte: 1 })]), n), "A parte de Fábrica dá R$ 0,00 deste valor.");
  });
  test("o total: vazio, zero, ilegível; e o limite de linhas", () => {
    assert.equal(mensagemDoSplit(calcularSplit(null, []), () => ""), "Informe o valor total recebido.");
    assert.equal(mensagemDoSplit(calcularSplit(0, []), () => ""), "O valor total precisa ser maior que zero.");
    assert.match(mensagemDoSplit(calcularSplit(NaN, []), () => "") ?? "", /não é um valor válido/);
    const muitas = Array.from({ length: MAX_LINHAS_SPLIT + 1 }, (_, i) => linha({ recebedor: i + 1, parte: 1 }));
    assert.equal(calcularSplit(100000, muitas).problema, "linhas_demais");
  });
  test("sem recebedor nenhum, o valor inteiro fica com a empresa", () => {
    const s = calcularSplit(123456, []);
    assert.equal(s.ok, true);
    assert.equal(s.retido, 123456);
  });
  test("a soma fecha sempre: retido + o que os parceiros recebem + o banco = valor bruto (5 mil sorteios)", () => {
    const r = (n: number) => Math.floor(Math.random() * n);
    let conferidos = 0;
    for (let i = 0; i < 5000; i++) {
      const total = 1 + r(10 ** (2 + r(12)));
      const linhas = Array.from({ length: r(6) }, (_, k) => {
        const pct = r(2) === 0;
        return linha({ recebedor: k + 1, modo: pct ? "pct" : "fixo", parte: pct ? 1 + r(3000) : 1 + r(Math.max(1, Math.floor(total / 4))), taxa: r(3) ? r(1000) : null, quem: r(2) ? "parceiro" : "empresa" });
      });
      const s = calcularSplit(total, linhas);
      if (!s.ok) continue;
      conferidos++;
      assert.equal(s.retido! + s.somaLiquido + s.somaTaxas, total);
      assert.ok(s.retido! >= 0);
      for (const l of s.linhas) assert.equal(l.saida, l.liquido! + l.taxa);
    }
    assert.ok(conferidos > 2000, `só ${conferidos} casos válidos`);
  });
  test("a parte e a taxa como chegam da tela", () => {
    assert.equal(lerParte("pct", "40"), 4000);
    assert.equal(lerParte("pct", "33,33"), 3333);
    assert.equal(lerParte("pct", "150"), 15000, "acima de 100% passa para ser apontado");
    assert.ok(Number.isNaN(lerParte("pct", "-5")));
    assert.equal(lerParte("fixo", "2.000,00"), 200000);
    assert.equal(lerParte("pct", ""), null);
    assert.equal(lerTaxa("3,50"), 350);
    assert.equal(lerTaxa(""), null);
  });
  test("o texto da auditoria", () => {
    const l = linha({ parte: 4000, taxa: 500 });
    const c = calcularSplit(500000, [l]).linhas[0]!;
    assert.equal(linhaDaAuditoria("Fábrica XYZ", l, c), "Fábrica XYZ 40% → recebe R$ 1.995,00 (taxa R$ 5,00 descontada do parceiro)");
  });
});

describe("a chave de envio (o mesmo envio não grava duas vezes)", () => {
  test("uuid, vazia e inválida", () => {
    assert.deepEqual(lerChaveDeEnvio("6f1c1d3e-2b7a-4c55-9a0e-8d2f4b1c9e77"), { ok: true, valor: "6f1c1d3e-2b7a-4c55-9a0e-8d2f4b1c9e77" });
    assert.deepEqual(lerChaveDeEnvio(undefined), { ok: true, valor: null });
    assert.deepEqual(lerChaveDeEnvio(""), { ok: true, valor: null });
    assert.equal(lerChaveDeEnvio("curta").ok, false);
    assert.equal(lerChaveDeEnvio("x".repeat(65)).ok, false);
    assert.equal(lerChaveDeEnvio("'; DROP TABLE x;--").ok, false);
  });
});

describe("lançamentos, liquidação e saldo", () => {
  const hoje = "2026-10-17";
  test("o lançamento manual: tipo, descrição, valor e vencimento", () => {
    const r = lerLancamento({ tipo: "despesa", descricao: " Conta de luz ", categoria: "Energia", valor: "500,00", vencimento: "2026-10-20" }, hoje);
    assert.deepEqual(r, { ok: true, valor: { tipo: "despesa", descricao: "Conta de luz", categoria: "Energia", valor: 50000, vencimento: "2026-10-20", liquidadoEm: null, recebedorId: null } });
    assert.match((lerLancamento({ tipo: "x" }, hoje) as { erro: string }).erro, /saída \(despesa\) ou uma entrada/);
    assert.match((lerLancamento({ tipo: "despesa", descricao: "x", valor: "0", vencimento: hoje }, hoje) as { erro: string }).erro, /maior que zero/);
    assert.match((lerLancamento({ tipo: "despesa", descricao: "x", valor: "1", vencimento: "31/02/2026" }, hoje) as { erro: string }).erro, /Data de vencimento inválida/);
    assert.match((lerLancamento({ tipo: "despesa", descricao: "x", valor: "1", vencimento: "2040-01-01" }, hoje) as { erro: string }).erro, /dez anos/);
    assert.match((lerLancamento({ tipo: "receita", descricao: "x", valor: "1", vencimento: hoje, liquidado_em: "2026-10-18" }, hoje) as { erro: string }).erro, /não pode ser depois de hoje/);
    assert.equal(lerLancamento({ tipo: "receita", descricao: "x", valor: "1", vencimento: "17/10/2026", liquidado_em: "17/10/2026" }, hoje).ok, true);
  });
  test("a data do pagamento: vazia é hoje; no futuro, não", () => {
    assert.deepEqual(lerDataDaLiquidacao("", hoje, "despesa"), { ok: true, valor: hoje });
    assert.deepEqual(lerDataDaLiquidacao("2026-10-01", hoje, "despesa"), { ok: true, valor: "2026-10-01" });
    assert.equal(lerDataDaLiquidacao("2026-10-18", hoje, "despesa").ok, false);
  });
  test("a taxa conferida na hora de pagar muda o que o parceiro recebe (só quando é dele)", () => {
    assert.deepEqual(liquidacaoDoRepasse(200000, "parceiro", 350), { ok: true, valor: { valor: 199650, taxa: 350 } });
    assert.deepEqual(liquidacaoDoRepasse(200000, "empresa", 350), { ok: true, valor: { valor: 200000, taxa: 350 } });
    assert.deepEqual(liquidacaoDoRepasse(200000, "parceiro", null), { ok: true, valor: { valor: 200000, taxa: 0 } });
    assert.equal(liquidacaoDoRepasse(300, "parceiro", 300).ok, false);
  });
  test("o saldo inicial: pode ser negativo, nunca no futuro", () => {
    assert.deepEqual(lerSaldoInicial("-1.250,00", "2026-10-01", hoje), { ok: true, valor: { valor: -125000, data: "2026-10-01" } });
    assert.deepEqual(lerSaldoInicial("", "", hoje), { ok: true, valor: null });
    assert.equal(lerSaldoInicial("10", "2026-10-18", hoje).ok, false);
    assert.equal(lerSaldoInicial("10", "", hoje).ok, false);
  });
  test("a situação: pago, recebido, vencido, vence hoje, pendente", () => {
    assert.equal(situacao({ tipo: "despesa", status: "liquidado", vencimento: "2026-10-01" }, hoje), "pago");
    assert.equal(situacao({ tipo: "receita", status: "liquidado", vencimento: "2026-10-01" }, hoje), "recebido");
    assert.equal(situacao({ tipo: "despesa", status: "pendente", vencimento: "2026-10-16" }, hoje), "vencido");
    assert.equal(situacao({ tipo: "despesa", status: "pendente", vencimento: hoje }, hoje), "vence_hoje");
    assert.equal(situacao({ tipo: "despesa", status: "pendente", vencimento: "2026-10-18" }, hoje), "pendente");
  });
  test("ids", () => {
    assert.equal(lerId("12"), 12);
    assert.equal(lerId(null), null);
    assert.ok(Number.isNaN(lerId("12a")));
    assert.ok(Number.isNaN(lerId(-1)));
  });
});

describe("datas no calendário de Brasília", () => {
  test("às 22h30 em Brasília o servidor (UTC) já está no dia seguinte — o hoje é o de Brasília", () => {
    assert.equal(hojeEmBrasilia(new Date("2026-10-18T01:30:00Z")), "2026-10-17");
    assert.equal(hojeEmBrasilia(new Date("2026-10-18T03:00:00Z")), "2026-10-18");
  });
  test("ler, somar e comparar dias", () => {
    assert.deepEqual(lerData("17/10/2026"), { ok: true, valor: "2026-10-17" });
    assert.equal(lerData("2026-02-30").ok, false);
    assert.equal(somarDias("2026-12-31", 1), "2027-01-01");
    assert.equal(diasEntre("2026-10-01", "2026-10-17"), 16);
    assert.equal(dataBr("2026-10-17"), "17/10/2026");
  });
  test("meses: os seis até outubro, o último dia de fevereiro, o rótulo do eixo", () => {
    assert.deepEqual(mesesAte("2026-02", 3), ["2025-12", "2026-01", "2026-02"]);
    assert.equal(ultimoDia("2028-02"), "2028-02-29");
    assert.equal(ultimoDia("2026-02"), "2026-02-28");
    assert.equal(somarMeses("2026-01", -1), "2025-12");
    assert.equal(rotuloDoMes("2025-12", "2026-02"), "dez/25");
    assert.equal(rotuloDoMes("2026-02", "2026-02"), "fev");
    assert.equal(nomeDoMes("2026-10"), "outubro de 2026");
    assert.deepEqual(lerMes("", "2026-10"), { ok: true, valor: "2026-10" });
    assert.equal(lerMes("2026-13", "2026-10").ok, false);
  });
});
