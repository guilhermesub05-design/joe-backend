// melhorias-106 — Barbearia Pro, pacote 3: o Clube de assinatura.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lerPlano, resumoDoPlano, somarMes, mesAnterior, diasDoMes, pagoAteDepois, situacaoDoAssinante, cobertura, comissaoDoClube,
  fechamentoDoBolo, assinanteDaReferencia, referenciaDoAssinante, type PlanoDoClube,
} from "./barbearia-clube-regras.ts";

const erro = (v: unknown): string => { const r = lerPlano(v); return r.ok ? "" : r.erro; };
const CORTE: PlanoDoClube = { nome: "Clube do corte", preco: 9900, categorias: ["corte"], dias: [1, 2, 3], limiteMes: 4, regra: "bolo", bolo: 4500, ficha: 0 };

test("o plano: nome, mensalidade, o que cobre, os dias, o limite e como o barbeiro recebe", () => {
  const ok = lerPlano({ nome: " Clube do corte ", preco: "99,00", categorias: ["barba", "corte", "x"], dias: [3, 1, 2, 2], limiteMes: "4", regra: "bolo", bolo: "45" });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.valor, { nome: "Clube do corte", preco: 9900, categorias: ["corte", "barba"], dias: [1, 2, 3], limiteMes: 4, regra: "bolo", bolo: 4500, ficha: 0 });
  const ficha = lerPlano({ nome: "VIP", preco: "150", categorias: ["combo"], dias: [0, 1, 2, 3, 4, 5, 6], limiteMes: "", regra: "ficha", ficha: "25,00" });
  assert.ok(ficha.ok && ficha.valor.limiteMes === null && ficha.valor.ficha === 2500 && ficha.valor.bolo === 0);
  assert.match(erro({ nome: "C", preco: "99" }), /nome/);
  assert.match(erro({ nome: "Clube", preco: "4,99", categorias: ["corte"], dias: [1] }), /R\$ 5,00/);
  assert.match(erro({ nome: "Clube", preco: "99", categorias: [], dias: [1] }), /cobre/);
  assert.match(erro({ nome: "Clube", preco: "99", categorias: ["corte"], dias: [] }), /dias/);
  assert.match(erro({ nome: "Clube", preco: "99", categorias: ["corte"], dias: [1], limiteMes: "0" }), /1 a 62/);
  assert.match(erro({ nome: "Clube", preco: "99", categorias: ["corte"], dias: [1], regra: "bolo", bolo: "0" }), /bolo/);
  assert.match(erro({ nome: "Clube", preco: "99", categorias: ["corte"], dias: [1], regra: "ficha", ficha: "120" }), /ficha/);
  assert.match(resumoDoPlano(CORTE), /R\$\s?99,00 por mês · corte · seg, ter e qua · até 4 visitas por mês · barbeiro: bolo de 45%/);
});

test("as datas: o mês seguinte (no fim do mês, o último dia) e até quando a mensalidade cobre", () => {
  assert.equal(somarMes("2026-01-31", 1), "2026-02-28");
  assert.equal(somarMes("2026-12-10", 1), "2027-01-10");
  assert.equal(mesAnterior("2027-01"), "2026-12");
  assert.deepEqual(diasDoMes("2026-02"), { de: "2026-02-01", ate: "2026-02-28" });
  assert.equal(pagoAteDepois(null, "2026-12-10"), "2027-01-09");
  // Paga adiantado: a próxima conta do dia seguinte ao que já estava pago.
  assert.equal(pagoAteDepois("2027-01-09", "2026-12-20"), "2027-02-09");
  // Paga atrasado: conta do vencimento que pagou.
  assert.equal(pagoAteDepois("2026-11-09", "2026-12-10"), "2027-01-09");
});

test("o assinante: em dia, aguardando a primeira, atrasado e cancelado", () => {
  assert.equal(situacaoDoAssinante({ status: "ativo", pagoAte: "2026-12-20" }, "2026-12-14"), "em_dia");
  assert.equal(situacaoDoAssinante({ status: "ativo", pagoAte: null }, "2026-12-14"), "aguardando");
  assert.equal(situacaoDoAssinante({ status: "ativo", pagoAte: "2026-12-13" }, "2026-12-14"), "atrasado");
  assert.equal(situacaoDoAssinante({ status: "cancelado", pagoAte: "2026-12-20" }, "2026-12-14"), "cancelado");
});

test("a cobertura: em dia, no dia do plano, na categoria e dentro do limite do mês", () => {
  const base = { plano: CORTE, status: "ativo", pagoAte: "2026-12-31", data: "2026-12-14", categoria: "corte", visitasNoMes: 1 }; // segunda
  assert.equal(cobertura(base).coberto, true);
  assert.match(cobertura({ ...base, pagoAte: "2026-12-13" }).motivo, /não está em dia/);
  assert.match(cobertura({ ...base, data: "2026-12-19" }).motivo, /não vale no sábado/);
  assert.match(cobertura({ ...base, data: "2026-12-18" }).motivo, /não vale na sexta/);
  assert.match(cobertura({ ...base, categoria: "barba" }).motivo, /não cobre barba/);
  assert.match(cobertura({ ...base, visitasNoMes: 4 }).motivo, /as 4 visitas do mês/);
  assert.equal(cobertura({ ...base, visitasNoMes: 3 }).coberto, true);
  assert.equal(cobertura({ ...base, visitasNoMes: 3, quantidade: 2 }).coberto, false);
  assert.equal(cobertura({ ...base, plano: { ...CORTE, limiteMes: null }, visitasNoMes: 40 }).coberto, true);
  // Cancelada: o que já foi pago vale até o fim; depois, não.
  assert.equal(cobertura({ ...base, status: "cancelado" }).coberto, true);
  assert.match(cobertura({ ...base, status: "cancelado", pagoAte: "2026-12-13" }).motivo, /cancelada/);
});

test("o barbeiro: a ficha fixa na comanda; no bolo, nada agora (o dono na cadeira, nada)", () => {
  assert.equal(comissaoDoClube({ regra: "ficha", ficha: 2500 }, 2, false), 5000);
  assert.equal(comissaoDoClube({ regra: "ficha", ficha: 2500 }, 1, true), 0);
  assert.equal(comissaoDoClube({ regra: "bolo", ficha: 0 }, 1, false), 0);
});

test("o bolo do mês: a % do que o plano rendeu, dividida pelas visitas; o que não divide fica com a casa", () => {
  const f = fechamentoDoBolo(29_500, 4500, [
    { barbeiroId: 1, barbeiro: "Lucas" }, { barbeiroId: 2, barbeiro: "Rafa" }, { barbeiroId: 1, barbeiro: "Lucas" }, { barbeiroId: 2, barbeiro: "Rafa", quantidade: 2 },
  ]);
  // 45% de R$ 295,00 = R$ 132,75; 5 visitas → ficha de R$ 26,55; Lucas 2 (R$ 53,10), Rafa 3 (R$ 79,65); sobra 0.
  assert.deepEqual({ bolo: f.bolo, visitas: f.visitas, ficha: f.ficha, sobra: f.sobra }, { bolo: 13_275, visitas: 5, ficha: 2655, sobra: 0 });
  assert.deepEqual(f.porBarbeiro.map((x) => [x.barbeiro, x.visitas, x.valor]), [["Lucas", 2, 5310], ["Rafa", 3, 7965]]);
  const tresVisitas = fechamentoDoBolo(10_000, 5000, [{ barbeiroId: 1, barbeiro: "A" }, { barbeiroId: 2, barbeiro: "B" }, { barbeiroId: 3, barbeiro: "C" }]);
  assert.deepEqual([tresVisitas.ficha, tresVisitas.sobra], [1666, 2]);
  assert.deepEqual([fechamentoDoBolo(10_000, 5000, []).ficha, fechamentoDoBolo(10_000, 5000, []).sobra], [0, 5000]);
});

test("a referência do assinante no Asaas", () => {
  assert.equal(referenciaDoAssinante(42), "joe-clube-42");
  assert.equal(assinanteDaReferencia("joe-clube-42"), 42);
  assert.equal(assinanteDaReferencia("joe-sinal-42"), null);
});
