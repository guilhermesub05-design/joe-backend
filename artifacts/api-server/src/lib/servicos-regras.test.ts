import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIG_VAZIA, SERVICO_EXTRAS, configGuardada, custoDoDia, custoPorM2, derivados, impostosEfetivos, lerConfig, lerPedido, lerServico,
  materialPorM2, orcar, precificarServico, precoDeTabela, servicoGuardado,
  type Config, type Contexto, type Material, type Servico,
} from "./servicos-regras.ts";

// O exemplo do LEIA-ME: uma pintora com ajudante, 40 m² prontos por dia.
const CONFIG: Config = {
  ...CONFIG_VAZIA,
  equipe: [
    { id: "pintor", funcao: "Pintor", forma: "mensal", valor: 320_000, encargos: 3_000, extras: 60_000 },
    { id: "ajudante", funcao: "Ajudante", forma: "mensal", valor: 200_000, encargos: 3_000, extras: 60_000 },
    { id: "diarista", funcao: "Diarista", forma: "diaria", valor: 25_000, encargos: 0, extras: 3_000 },
  ],
  fixos: [
    { id: "f1", categoria: "pessoas", nome: "Pró-labore", valor: 500_000 },
    { id: "f2", categoria: "estrutura", nome: "Contador", valor: 40_000 },
    { id: "f3", categoria: "estrutura", nome: "Sistemas", valor: 20_000 },
    { id: "f4", categoria: "estrutura", nome: "Internet e telefone", valor: 15_000 },
    { id: "f5", categoria: "comercial", nome: "Marketing", valor: 50_000 },
    { id: "f6", categoria: "veiculos", nome: "Veículo (seguro, IPVA, manutenção)", valor: 60_000 },
    { id: "f7", categoria: "outros", nome: "Ferramentas pequenas", valor: 10_000 },
    { id: "f8", categoria: "estrutura", nome: "Depósito", valor: 80_000 },
  ],
  equipamentos: [{ id: "e1", nome: "Máquina airless", compra: 600_000, revenda: 100_000, meses: 60 }],
  kmPorLitro: 1_000, precoLitro: 620, extraPorKm: 0,
  diasMes: 22, equipes: 1, ocupacao: 7_500,
  impostos: 800, comissao: 500, reserva: 200, margem: 2_000,
  precoMinimo: 0, arredondar: 0,
};
const TINTA: Material = { id: "t", nome: "Tinta acrílica 18 L", modo: "rende", preco: 42_000, rende: 25_000, volume: null, dose: null, cobre: null, demaos: 2, perda: 1_000 };
const SELADOR: Material = { id: "s", nome: "Selador 18 L", modo: "rende", preco: 18_000, rende: 30_000, volume: null, dose: null, cobre: null, demaos: 1, perda: 1_000 };
const PINTURA: Servico = {
  nome: "Pintura interna, 2 demãos", descricao: "", materiais: [TINTA, SELADOR], outrosPorM2: 50,
  equipe: [{ profissional: "pintor", quantidade: 1 }, { profissional: "ajudante", quantidade: 1 }],
  m2PorDia: 4_000, epiPorPessoaDia: 400, margem: null, precoMinimo: null, ...SERVICO_EXTRAS,
};
const TAXAS = { credito: 300, debito: 150, pix: 0 };
const CTX: Contexto = { regime: null, taxas: TAXAS, forma: "pix" };

test("o dia de cada profissional: mensal com encargos e extras; diária com o extra do dia", () => {
  assert.equal(Number(custoDoDia(CONFIG.equipe[0], 22)), 216_363_636); // R$ 216,3636… (× 10⁴ centavos)
  assert.equal(Number(custoDoDia(CONFIG.equipe[2], 22)), 280_000_000); // R$ 280,00
  const d = derivados(CONFIG);
  assert.deepEqual([d.diaDe.pintor, d.diaDe.ajudante, d.diaDe.diarista], [21_636, 14_545, 28_000]);
  assert.equal(d.fixosDoMes, 775_000);
  assert.equal(d.desgasteDoMes, 8_333);
  assert.equal(d.diasProdutivos, 1_650); // 22 × 1 × 75% = 16,5 dias
  assert.equal(d.fixoPorDia, 47_475); // R$ 7.833,33 ÷ 16,5
  assert.equal(d.custoKm, 620_000); // R$ 0,62 por km (× 10⁴)
});

test("o material por m²: a embalagem que rende e o concentrado que se dilui", () => {
  assert.equal(Number(materialPorM2(TINTA)), 3_696_000); // 420 ÷ 250 × 2 × 1,10 = R$ 3,696
  const veneno: Material = { id: "v", nome: "Inseticida 1 L", modo: "dilui", preco: 30_000, rende: null, volume: 100_000, dose: 1_000, cobre: 2_000, demaos: 1, perda: 0 };
  assert.equal(Number(materialPorM2(veneno)), 150_000); // R$ 300 ÷ 1000 ml × 10 ml/L ÷ 20 m²/L = R$ 0,15
  assert.equal(materialPorM2({ ...veneno, cobre: null }), null);
});

test("o orçamento de 100 m²: custos parte a parte, o preço pelo markup divisor e as fatias somando o preço", () => {
  const p = custoPorM2(PINTURA, CONFIG);
  assert.ok(typeof p !== "string");
  assert.equal(p.material, 4_856_000); // 3,696 + 0,66 + 0,50
  assert.equal(p.maoDeObra, 9_045_455); // R$ 361,82 por dia ÷ 40 m²
  assert.equal(p.epi, 200_000); // R$ 4 × 2 pessoas ÷ 40 m²
  assert.equal(p.fixos, 11_868_682); // R$ 474,75 por dia ÷ 40 m²
  const r = orcar(PINTURA, CONFIG, { area: 10_000, dificuldade: 0, km: 3_000, outros: 0, forma: "credito", margem: null }, CTX);
  assert.ok(r.ok);
  assert.equal(r.dias, 3);
  assert.deepEqual(r.custos, { material: 48_560, maoDeObra: 90_455, epi: 2_000, fixos: 118_687, deslocamento: 5_580, outros: 0, total: 265_282 });
  assert.equal(r.percentuais.soma, 3_800);
  assert.equal(r.preco, 427_874); // 2.652,82 ÷ 0,62
  assert.equal(r.precoM2, 4_279);
  assert.equal(r.divisor, 6_200);
  assert.equal(r.multiplicador, 16_129);
  const soma = r.custos.total + r.partes.impostos + r.partes.taxa + r.partes.comissao + r.partes.reserva + r.partes.lucro;
  assert.equal(soma, r.preco);
  assert.equal(r.margemReal, 2_000);
  assert.equal(precoDeTabela(PINTURA, CONFIG, CTX, "credito"), 4_189); // R$ 25,97 ÷ 0,62 = R$ 41,89 por m²
});

test("a dificuldade alonga o trabalho (mão de obra, EPI, fixos e dias), não o material", () => {
  const base = orcar(PINTURA, CONFIG, { area: 10_000, dificuldade: 0, km: 0, outros: 0, forma: "pix", margem: null }, CTX);
  const dificil = orcar(PINTURA, CONFIG, { area: 10_000, dificuldade: 3_000, km: 0, outros: 0, forma: "pix", margem: null }, CTX);
  assert.ok(base.ok && dificil.ok);
  assert.equal(dificil.custos.material, base.custos.material);
  assert.ok(Math.abs(dificil.custos.maoDeObra - base.custos.maoDeObra * 1.3) <= 1);
  assert.equal(dificil.dias, 4); // 130 m² de tempo ÷ 40 por dia
  assert.ok(dificil.preco > base.preco);
});

test("o valor mínimo, o arredondamento para cima e a soma de 100% sem preço", () => {
  const pequeno = orcar(PINTURA, { ...CONFIG, precoMinimo: 50_000 }, { area: 500, dificuldade: 0, km: 0, outros: 0, forma: "pix", margem: null }, CTX);
  assert.ok(pequeno.ok);
  assert.equal(pequeno.preco, 50_000);
  assert.ok(pequeno.minimoAplicado);
  assert.equal(pequeno.custos.total + pequeno.partes.impostos + pequeno.partes.taxa + pequeno.partes.comissao + pequeno.partes.reserva + pequeno.partes.lucro, 50_000);
  const redondo = orcar(PINTURA, { ...CONFIG, arredondar: 500 }, { area: 10_000, dificuldade: 0, km: 3_000, outros: 0, forma: "credito", margem: null }, CTX);
  assert.ok(redondo.ok);
  assert.equal(redondo.preco, 428_000);
  assert.ok(redondo.arredondado);
  const impossivel = orcar(PINTURA, CONFIG, { area: 10_000, dificuldade: 0, km: 0, outros: 0, forma: "credito", margem: 8_500 }, CTX);
  assert.equal(impossivel.ok, false);
  assert.equal(!impossivel.ok && impossivel.motivo, "soma_100");
});

test("a leitura da tela: reais e percentuais em texto, a equipe que existe, os erros com o nome do campo", () => {
  const c = lerConfig({
    equipe: [{ id: "pintor", funcao: "Pintor", forma: "mensal", valor: "3.200,00", encargos: "30", extras: "600" }],
    fixos: [{ categoria: "estrutura", nome: "Contador", valor: "400" }, { nome: "", valor: "" }],
    equipamentos: [{ nome: "Airless", compra: "6.000", revenda: "1.000", meses: "60" }],
    kmPorLitro: "10", precoLitro: "6,20", diasMes: "22", equipes: "1", ocupacao: "75",
    impostos: "8", comissao: "5", reserva: "2", margem: "20", precoMinimo: "300", arredondar: 100,
  });
  assert.ok(c.ok);
  assert.equal(c.valor.equipe[0].valor, 320_000);
  assert.equal(c.valor.fixos.length, 1);
  assert.equal(c.valor.kmPorLitro, 1_000);
  assert.equal(c.valor.ocupacao, 7_500);
  assert.equal(c.valor.precoMinimo, 30_000);
  const ruim = lerConfig({ impostos: "120" });
  assert.equal(ruim.ok, false);
  assert.match(!ruim.ok ? ruim.erro : "", /Imposto da nota/);
  const s = lerServico({ nome: "Pintura", materiais: [{ nome: "Tinta", modo: "rende", preco: "420", rende: "250", demaos: "2", perda: "10" }],
    equipe: [{ profissional: "pintor", quantidade: 1 }], m2PorDia: "40", epiPorPessoaDia: "4" }, c.valor);
  assert.ok(s.ok);
  const semEquipe = lerServico({ nome: "Pintura", equipe: [{ profissional: "sumiu", quantidade: 1 }], m2PorDia: "40" }, c.valor);
  assert.equal(semEquipe.ok, false);
  const semRende = lerServico({ nome: "Pintura", materiais: [{ nome: "Tinta", modo: "rende", preco: "420" }], m2PorDia: "40" }, c.valor);
  assert.match(!semRende.ok ? semRende.erro : "", /rende por demão/);
  const p = lerPedido({ area: "125,5", dificuldade: "15", km: "30", forma: "debito" });
  assert.ok(p.ok);
  assert.deepEqual(p.valor, { area: 12_550, dificuldade: 1_500, km: 3_000, outros: 0, forma: "debito", margem: null });
  assert.equal(lerPedido({ area: "" }).ok, false);
});

test("o pintor por m² (empreitada): o valor por m² entra uma vez por função, os extras do dia e o EPI contam cada pessoa", () => {
  const c: Config = {
    ...CONFIG,
    equipe: [
      { id: "pm2", funcao: "Pintor", forma: "m2", valor: 1_500, encargos: 0, extras: 2_000 },
      { id: "aj", funcao: "Ajudante", forma: "diaria", valor: 12_000, encargos: 0, extras: 0 },
    ],
  };
  const s: Servico = { ...PINTURA, materiais: [], outrosPorM2: 0, equipe: [{ profissional: "pm2", quantidade: 2 }, { profissional: "aj", quantidade: 1 }] };
  const p = custoPorM2(s, c);
  assert.ok(typeof p !== "string");
  // R$ 15 por m² + (2 × R$ 20 de extras + R$ 120 da diária) ÷ 40 m² = R$ 19,00
  assert.equal(p.maoDeObra, 19_000_000);
  assert.equal(p.pessoas, 3);
  assert.equal(p.epi, 300_000); // R$ 4 × 3 pessoas ÷ 40 m²
  const r = orcar(s, c, { area: 10_000, dificuldade: 0, km: 0, outros: 0, forma: "pix", margem: null }, CTX);
  assert.ok(r.ok);
  assert.equal(r.custos.maoDeObra, 190_000); // 100 m² × R$ 19
  const lido = lerConfig({ equipe: [{ id: "pm2", funcao: "Pintor", forma: "m2", valor: "15", encargos: "30", extras: "20" }] });
  assert.ok(lido.ok);
  assert.deepEqual(lido.valor.equipe[0], { id: "pm2", funcao: "Pintor", forma: "m2", valor: 1_500, encargos: 0, extras: 2_000 });
});

// ── melhorias-44: a calculadora por m², como a Precificação de produtos ──

test("a calculadora por m²: o preço sugerido, o lucro, as fatias somando o preço e o markup", () => {
  const r = precificarServico(PINTURA, CONFIG, CTX);
  assert.equal(r.status, "sem_preco"); // ainda sem preço praticado
  assert.equal(r.forma, "pix");
  assert.equal(r.custo, 1_410); // R$ 4,856 + R$ 9,045 + R$ 0,20 de custo direto por m²
  assert.equal(r.df, 1_187); // R$ 11,87 de despesas fixas por m²
  assert.equal(r.dv, 1_500); // imposto 8% + PIX 0% + comissão 5% + reserva 2%
  assert.equal(r.margem, 2_000);
  assert.equal(r.preco, 3_995); // R$ 25,97 ÷ 0,65 = R$ 39,95 por m²
  assert.equal(r.lucro, 799);
  assert.equal(r.multiplicador, 15_385);
  assert.equal(r.divisor, 6_500);
  assert.equal(r.markupSobreCusto, 5_383);
  const pt = r.partes!;
  assert.equal(pt.custo.centavos + pt.dv.centavos + pt.df.centavos + pt.lucro.centavos, 3_995);
  assert.equal(pt.custo.pontos + pt.dv.pontos + pt.df.pontos + pt.lucro.pontos, 10_000);
  assert.deepEqual(r.porForma.map((x) => [x.forma, x.preco]), [["credito", 4_189], ["debito", 4_090], ["pix", 3_995], ["nenhuma", 3_995]]);
  assert.equal(r.porForma[0].preco, precoDeTabela(PINTURA, CONFIG, CTX, "credito"));
  assert.equal(r.materiais.total, 4_856_000);
  assert.equal(r.materiais.porMaterial.t, 3_696_000);
});

test("o preço praticado por m²: a margem real, abaixo da margem, o prejuízo e o preço mínimo sem prejuízo", () => {
  const abaixo = precificarServico({ ...PINTURA, precoPraticado: 3_500 }, CONFIG, CTX);
  assert.equal(abaixo.status, "abaixo");
  assert.deepEqual(abaixo.sim, { preco: 3_500, dv: 525, lucro: 378, margem: 1_080, prejuizo: false, equilibrio: 3_055, diferenca: -495, abaixoDoAlvo: true });
  const prejuizo = precificarServico({ ...PINTURA, precoPraticado: 3_000 }, CONFIG, CTX);
  assert.equal(prejuizo.status, "prejuizo");
  assert.equal(prejuizo.sim!.lucro, -47);
  const ok = precificarServico({ ...PINTURA, precoPraticado: 4_200 }, CONFIG, CTX);
  assert.equal(ok.status, "ok");
  assert.equal(ok.sim!.margem, 2_317);
  // No ponto de equilíbrio não sobra nem falta; um centavo abaixo já é prejuízo.
  const eq = abaixo.sim!.equilibrio!;
  assert.ok(precificarServico({ ...PINTURA, precoPraticado: eq }, CONFIG, CTX).sim!.lucro >= 0);
  assert.ok(precificarServico({ ...PINTURA, precoPraticado: eq - 1 }, CONFIG, CTX).sim!.lucro < 0);
});

test("os impostos da nota um por um: o regime escolhe os campos e o do serviço vale sobre o padrão", () => {
  const c: Config = { ...CONFIG, impostos: 565, impostosDetalhe: { das: 600, iss: 500, pis: 65 } };
  assert.equal(impostosEfetivos(PINTURA, c, "simples").total, 600); // só o DAS (e "Outros")
  assert.equal(impostosEfetivos(PINTURA, c, "presumido").total, 565); // ISS + PIS
  const proprio = impostosEfetivos({ ...PINTURA, impostos: { iss: 300 } }, c, "presumido");
  assert.equal(proprio.total, 365);
  assert.deepEqual(proprio.linhas.filter((l) => l.pontos !== null).map((l) => [l.chave, l.origem]), [["iss", "servico"], ["pis", "padrao"]]);
  assert.deepEqual(impostosEfetivos(PINTURA, c, "mei").linhas.map((l) => l.chave), ["outros"]);
  // Os custos salvos antes do detalhe: o total vale como "Outros".
  assert.equal(impostosEfetivos(PINTURA, CONFIG, "simples").total, 800);
  const r = precificarServico({ ...PINTURA, impostos: { iss: 300 } }, c, { ...CTX, regime: "presumido" });
  assert.equal(r.dv, 365 + 500 + 200);
});

test("a trava (DV + ML em 100% ou mais), o que falta para ter custo e a mão de obra por empreitada", () => {
  const trava = precificarServico({ ...PINTURA, margem: 8_500, precoPraticado: 5_000 }, CONFIG, CTX);
  assert.equal(trava.status, "impossivel");
  assert.equal(trava.preco, null);
  assert.equal(trava.motivo, "soma_100");
  assert.ok(trava.sim && trava.sim.lucro > 0); // o caminho de volta ainda mostra o que sobra a R$ 50
  const semProducao = precificarServico({ ...PINTURA, m2PorDia: 0 }, CONFIG, CTX);
  assert.equal(semProducao.status, "sem_custo");
  assert.equal(semProducao.motivo, "sem_producao");
  assert.equal(semProducao.materiais.total, 4_856_000); // o material sai mesmo sem a produção
  const empreitada = custoPorM2({ ...PINTURA, empreitadaPorM2: 1_500 }, CONFIG);
  assert.ok(typeof empreitada !== "string");
  assert.equal(empreitada.maoDeObra, 9_045_455 + 15_000_000);
  const minimo = precificarServico({ ...PINTURA, precoMinimo: 30_000 }, CONFIG, CTX);
  assert.equal(minimo.minimoAte, 751); // até 7,51 m², vale o mínimo de R$ 300
  // O cartão no serviço: a forma do serviço passa por cima da padrão.
  assert.equal(precificarServico({ ...PINTURA, forma: "credito" }, CONFIG, CTX).preco, 4_189);
  assert.equal(precificarServico(PINTURA, { ...CONFIG, forma: "debito" }, CTX).preco, 4_090);
});

test("a leitura da calculadora: impostos por campo, forma, praticado, o rascunho e o que estava guardado", () => {
  const c = lerConfig({ impostosDetalhe: { iss: "5", pis: "0,65", cofins: "" }, impostos: "99", forma: "nenhuma", margem: "20" });
  assert.ok(c.ok);
  assert.deepEqual(c.valor.impostosDetalhe, { iss: 500, pis: 65 });
  assert.equal(c.valor.impostos, 565); // o total acompanha o detalhe
  assert.equal(c.valor.forma, "nenhuma");
  const icms = lerConfig({ impostosDetalhe: { icms: "18" } });
  assert.match(!icms.ok ? icms.erro : "", /não é imposto de nota de serviço/);
  const s = lerServico({ nome: "Pintura", m2PorDia: "40", impostos: { iss: "2" }, comissao: "3", reserva: "", forma: "credito", precoPraticado: "35,00", empreitadaPorM2: "12" }, CONFIG);
  assert.ok(s.ok);
  assert.deepEqual([s.valor.impostos, s.valor.comissao, s.valor.reserva, s.valor.forma, s.valor.precoPraticado, s.valor.empreitadaPorM2], [{ iss: 200 }, 300, null, "credito", 3_500, 1_200]);
  assert.equal(lerServico({}, CONFIG).ok, false);
  const rascunho = lerServico({ materiais: [{ nome: "Tinta", preco: "420" }], equipe: [{ profissional: "sumiu" }] }, CONFIG, { rascunho: true });
  assert.ok(rascunho.ok);
  assert.equal(precificarServico(rascunho.valor, CONFIG, CTX).motivo, "sem_producao");
  assert.equal(precificarServico({ ...rascunho.valor, m2PorDia: 4_000 }, CONFIG, CTX).motivo, "material_incompleto");
  const guardada = configGuardada({ impostos: 800, impostosDetalhe: { iss: 500, icms: 1_800 }, forma: "boleto" });
  assert.deepEqual([guardada.impostosDetalhe, guardada.forma], [{ iss: 500 }, null]);
  const antigo = servicoGuardado("Pintura", { m2PorDia: 4_000, margem: 2_500 });
  assert.deepEqual([antigo.m2PorDia, antigo.margem, antigo.empreitadaPorM2, antigo.impostos, antigo.precoPraticado], [4_000, 2_500, 0, null, null]);
});
