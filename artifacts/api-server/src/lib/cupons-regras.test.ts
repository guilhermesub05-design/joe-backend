// melhorias-109 — Central 360º, pacote 2: os cupons.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lerCupom, resumoDoCupom, descontoDoCupom, cupomVale, msgDeAniversario, presenteDoCupom, type Cupom, type ItemDaConta } from "./cupons-regras.ts";

const nomes = new Map([["produto:9", "Pomada modeladora"], ["servico:1", "Corte social"]]);
const erro = (o: unknown) => { const r = lerCupom(o, nomes); return r.ok ? "" : r.erro; };

test("o cupom: nome, o desconto (%, R$ ou leve 2), em que vale, quando vale, uma vez e o mínimo", () => {
  const niver = lerCupom({ nome: " Aniversário ", tipo: "percentual", valor: "20", alvo: "tudo", quando: "aniversario" }, nomes);
  assert.ok(niver.ok);
  if (niver.ok) assert.deepEqual(niver.valor, { nome: "Aniversário", tipo: "percentual", valor: 2000, alvo: "tudo", alvoRef: null, alvoNome: null, quando: "aniversario", de: null, ate: null, umaVez: true, minimo: 0 });
  const pais = lerCupom({ nome: "Dia dos Pais", tipo: "valor", valor: "10,00", alvo: "categoria", alvoRef: "corte", quando: "periodo", de: "2026-08-01", ate: "2026-08-09", umaVez: false, minimo: "50" }, nomes);
  assert.ok(pais.ok && pais.valor.valor === 1000 && pais.valor.alvoNome === "corte" && pais.valor.umaVez === false && pais.valor.minimo === 5000);
  const leve = lerCupom({ nome: "Leve 2 pomadas", tipo: "leve2", alvo: "item", alvoRef: "produto:9", quando: "sempre", umaVez: false }, nomes);
  assert.ok(leve.ok && leve.valor.valor === 0 && leve.valor.alvoNome === "Pomada modeladora");
  assert.match(erro({ nome: "A" }), /nome/);
  assert.match(erro({ nome: "Cupom", tipo: "percentual", valor: "0" }), /1% a 100%/);
  assert.match(erro({ nome: "Cupom", tipo: "valor", valor: "" }), /reais/);
  assert.match(erro({ nome: "Cupom", tipo: "percentual", valor: "10", alvo: "categoria", alvoRef: "xyz" }), /categoria/);
  assert.match(erro({ nome: "Cupom", tipo: "percentual", valor: "10", alvo: "item", alvoRef: "produto:77" }), /serviço ou o produto/);
  assert.match(erro({ nome: "Cupom", tipo: "leve2", alvo: "tudo" }), /em que vale/);
  assert.match(erro({ nome: "Cupom", tipo: "percentual", valor: "10", quando: "periodo", de: "2026-08-09", ate: "2026-08-01" }), /período/);
});

test("o resumo do cupom e o presente", () => {
  const c: Cupom = { nome: "Dia dos Pais", tipo: "valor", valor: 1000, alvo: "categoria", alvoRef: "corte", alvoNome: "corte", quando: "periodo", de: "2026-08-01", ate: "2026-08-09", umaVez: true, minimo: 5000 };
  assert.match(resumoDoCupom(c), /^R\$\s?10,00 de desconto em corte · de 01\/08 a 09\/08 · comanda a partir de R\$\s?50,00 · 1 vez por cliente$/);
  assert.equal(presenteDoCupom({ tipo: "percentual", valor: 2000, alvo: "tudo", alvoNome: null }), "20% de desconto em tudo");
  assert.match(resumoDoCupom({ ...c, tipo: "leve2", valor: 0, alvo: "produtos", alvoNome: null, quando: "aniversario", minimo: 0 }), /^leve 2, pague 1 nos produtos de revenda · no mês do aniversário do cliente · 1 vez por ano por cliente$/);
});

const item = (tipo: string, ref: number, preco: number, quantidade = 1, categoria: string | null = null, clube = 0): ItemDaConta =>
  ({ tipo, ref, categoria, preco, quantidade, total: preco * quantidade, clube });
const corte = item("servico", 1, 4000, 1, "corte"), barba = item("servico", 2, 3500, 1, "barba"), pomada2 = item("produto", 9, 3990, 2), cerveja = item("bar", 7, 1200);

test("o desconto: % e R$ sobre o que entra (sem o que o clube cobriu); leve 2: a mais barata de cada 2 sai de graça", () => {
  assert.equal(descontoDoCupom({ tipo: "percentual", valor: 2000, alvo: "tudo", alvoRef: null }, [corte, barba, cerveja]), Math.round(8700 * 0.2));
  assert.equal(descontoDoCupom({ tipo: "percentual", valor: 2000, alvo: "categoria", alvoRef: "corte" }, [corte, barba]), 800);
  assert.equal(descontoDoCupom({ tipo: "valor", valor: 5000, alvo: "servicos", alvoRef: null }, [corte, cerveja]), 4000, "não passa do que entra");
  assert.equal(descontoDoCupom({ tipo: "percentual", valor: 5000, alvo: "tudo", alvoRef: null }, [item("servico", 1, 4000, 1, "corte", 4000), cerveja]), 600, "o corte do clube não entra");
  assert.equal(descontoDoCupom({ tipo: "leve2", valor: 0, alvo: "item", alvoRef: "produto:9" }, [pomada2, cerveja]), 3990);
  assert.equal(descontoDoCupom({ tipo: "leve2", valor: 0, alvo: "servicos", alvoRef: null }, [corte, barba]), 3500, "a mais barata");
  assert.equal(descontoDoCupom({ tipo: "leve2", valor: 0, alvo: "servicos", alvoRef: null }, [corte]), 0);
  assert.equal(descontoDoCupom({ tipo: "leve2", valor: 0, alvo: "produtos", alvoRef: null }, [item("produto", 9, 3990, 3)]), 3990, "3 unidades: 1 de graça");
});

test("vale ou não vale: o período, o mês do aniversário, uma vez por cliente, o mínimo", () => {
  const niver: Cupom = { nome: "Aniversário", tipo: "percentual", valor: 2000, alvo: "tudo", alvoRef: null, alvoNome: null, quando: "aniversario", de: null, ate: null, umaVez: true, minimo: 0 };
  const x = { hoje: "2026-12-10", temWhatsapp: true, aniversario: { dia: 25, mes: 12 }, usosDoCliente: 0, itens: [corte] };
  assert.deepEqual(cupomVale(niver, x), { vale: true, motivo: "", desconto: 800 });
  assert.match(cupomVale(niver, { ...x, aniversario: null }).motivo, /Anote o aniversário/);
  assert.match(cupomVale(niver, { ...x, aniversario: { dia: 3, mes: 1 } }).motivo, /mês do aniversário \(03\/01\)/);
  assert.match(cupomVale(niver, { ...x, usosDoCliente: 1 }).motivo, /já usou este cupom neste ano/);
  assert.match(cupomVale(niver, { ...x, temWhatsapp: false }).motivo, /WhatsApp/);
  assert.match(cupomVale({ ...niver, ativo: false }, x).motivo, /desligado/);
  const pais: Cupom = { ...niver, nome: "Pais", quando: "periodo", de: "2026-08-01", ate: "2026-08-09", umaVez: false, minimo: 5000 };
  assert.match(cupomVale(pais, x).motivo, /de 01\/08 a 09\/08/);
  assert.match(cupomVale(pais, { ...x, hoje: "2026-08-05" }).motivo, /a partir de R\$\s?50,00/);
  assert.equal(cupomVale(pais, { ...x, hoje: "2026-08-05", temWhatsapp: false, itens: [corte, barba] }).vale, true, "sem “uma vez”, vale sem o WhatsApp");
  assert.match(cupomVale({ ...pais, tipo: "leve2", alvo: "servicos" }, { ...x, hoje: "2026-08-05", itens: [corte, item("bar", 7, 4000)] }).motivo, /Ponha 2 itens/);
});

test("a mensagem dos parabéns", () => {
  assert.equal(msgDeAniversario("Ana Paula", "20% de desconto em tudo", "Barbearia do Zé"), "Feliz aniversário, Ana! Neste mês você tem um presente aqui: 20% de desconto em tudo. É só vir. — Barbearia do Zé");
  assert.match(msgDeAniversario("Cliente avulso", "x", "B"), /^Feliz aniversário! /);
});
