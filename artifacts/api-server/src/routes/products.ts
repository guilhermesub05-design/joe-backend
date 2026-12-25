import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, productsTable, auditLogsTable, settingsTable, produtoOrcamentosTable } from "@workspace/db";
import {
  lerFicha, lerPorcoes, fichaGuardada, porcoesGuardadas, contaDaFicha, precoDoPeso, embalagemDoPeso, lerQuantidade, textoDoPeso,
  UNIDADES, MAX_GRAMAS, temFicha, type Ficha, type Porcao,
} from "../lib/peso-regras";
import { CORTES, GRUPOS, MODOS, contaDoAssado, quantidadeLegivel, type Assado } from "../lib/assado-regras";
import { ownerId } from "../lib/tenant";
import { operaFinanceiro } from "../lib/permissoes";
import {
  lerCentavos, lerPontos, comPadrao, statusDoProduto, problemaDasEntradas, lerPadrao, reais, porcento, decimalDoBanco, somaDv,
  impostosEfetivos, detalheOuTotal, lerImpostosGuardados, lerImpostosDoPedido, somaDoDetalhe, textoDosImpostos, impostosEmPct,
  ehRegime, REGIMES, calcular,
  impostosDaCategoria, chaveDaCategoria, MAX_CATEGORIAS, MAX_NOME_CATEGORIA,
  lerTaxasGuardadas, taxasOuTotal, lerTaxasDoPedido, taxaEfetiva, formaEfetiva, taxasEmPct, textoDasTaxas, ehForma, nomeDaForma, FORMAS,
  type Entradas, type Padrao, type Impostos, type Taxas, type FormaPagamento,
} from "../lib/precificacao-regras";

const router: IRouter = Router();

// Só a gestão (gestor, diretor, Master Admin) gerencia produtos/comissões; vendedor não.
// Baseado na sessão (req.user vem do requireAuth global), não no header.
// O custo e a margem de cada produto ficam por aqui também: vendedor não vê custo.
function requireManager(req: Request, res: Response, next: NextFunction): void {
  const role = req.user?.role;
  if (!role) { res.status(401).json({ error: "Não autenticado. Faça login novamente." }); return; }
  // O Diretor Financeiro também: custo, imposto e preço são o trabalho dele.
  if (!operaFinanceiro(role)) {
    res.status(403).json({ error: "Você não tem permissão para esta ação." });
    return;
  }
  next();
}

router.use("/products", requireManager);

// ── A precificação de cada produto ──────────────────────────────────────────
// Os campos chegam e saem em reais e em %; por dentro, em centavos e pontos-base
// (lib/precificacao-regras.ts). Percentual vazio = usa o padrão da empresa.
const CAMPOS_DE_PRECO = {
  custo_aquisicao: { chave: "custo", coluna: "custoAquisicao", tipo: "reais" },
  frete_entrada: { chave: "frete", coluna: "freteEntrada", tipo: "reais" },
  dv_frete_saida: { chave: "freteSaida", coluna: "dvFreteSaida", tipo: "pct" },
  df_percentual: { chave: "df", coluna: "dfPercentual", tipo: "pct" },
  margem_alvo: { chave: "margem", coluna: "margemAlvo", tipo: "pct" },
} as const satisfies Record<string, { chave: keyof Entradas; coluna: keyof typeof productsTable.$inferSelect; tipo: "reais" | "pct" }>;
type CampoDePreco = keyof typeof CAMPOS_DE_PRECO;

type Produto = typeof productsTable.$inferSelect;

// Os impostos vêm um a um (products.impostos, pontos-base); o produto de antes
// dos campos separados só tem o total (dv_impostos), que aparece como "Outros".
const detalheDoProduto = (p: Produto): Impostos | null => detalheOuTotal(lerImpostosGuardados(p.impostos), lerPontos(p.dvImpostos));
const detalheDoPadrao = (q: Padrao): Impostos | null => detalheOuTotal(q.detalhe, q.impostos);
/** O padrão para a conta: impostos e taxas já entram resolvidos (do produto, da categoria ou do padrão), não pelos totais antigos. */
const paraConta = (q: Padrao): Padrao => ({ ...q, impostos: null, taxas: null });

// As taxas da adquirente vêm por forma de pagamento (products.taxas); o produto
// de antes só tem a taxa única (dv_taxas), que vale como a do crédito.
const taxasDoProduto = (p: Produto): Taxas | null => taxasOuTotal(lerTaxasGuardadas(p.taxas), lerPontos(p.dvTaxas));
const taxasDoPadrao = (q: Padrao): Taxas | null => taxasOuTotal(q.taxasDetalhe, q.taxas);
const formaDoProduto = (p: Produto): FormaPagamento | null => (ehForma(p.formaPagamento) ? p.formaPagamento : null);

function entradasDo(p: Produto, padrao: Padrao): Entradas {
  return {
    custo: lerCentavos(p.custoAquisicao), frete: lerCentavos(p.freteEntrada),
    impostos: impostosEfetivos(detalheDoProduto(p), detalheDoPadrao(padrao), padrao.regime, impostosDaCategoria(padrao.categorias, p.category)).total,
    comissao: lerPontos(p.commissionRate),
    taxas: taxaEfetiva(taxasDoProduto(p), taxasDoPadrao(padrao), formaEfetiva(formaDoProduto(p), padrao.forma)).pontos,
    freteSaida: lerPontos(p.dvFreteSaida), df: lerPontos(p.dfPercentual), margem: lerPontos(p.margemAlvo),
  };
}

/** O preço sugerido em cada forma de pagamento (a taxa de cada uma no lugar da escolhida). */
function precosPorForma(ent: Entradas, produto: Taxas | null, padrao: Padrao) {
  const out: Record<string, number | null> = {};
  for (const f of FORMAS) {
    const c = calcular({ ...ent, taxas: taxaEfetiva(produto, taxasDoPadrao(padrao), f.chave).pontos });
    out[f.chave] = c.ok && c.preco !== null ? c.preco / 100 : null;
  }
  return out;
}

const emReais = (c: number | null | undefined) => (typeof c === "number" ? c / 100 : null);
const emPct = (b: number | null | undefined) => (typeof b === "number" ? b / 100 : null);
const numeroOuNulo = (v: string | null) => (v === null ? null : parseFloat(v));

async function padraoDaEmpresa(oid: number): Promise<Padrao> {
  const [s] = await db.select({ p: settingsTable.precificacaoPadrao }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return lerPadrao(s?.p);
}

function formatProduct(p: Produto, padrao: Padrao) {
  const ent = comPadrao(entradasDo(p, padrao), paraConta(padrao));
  const precoAtual = lerCentavos(p.price);
  const { status, calculo, simulacao } = statusDoProduto(ent, precoAtual);
  return {
    ...p,
    price: parseFloat(p.price),
    commissionRate: parseFloat(p.commissionRate),
    commission_rate: parseFloat(p.commissionRate),
    createdAt: p.createdAt,
    created_at: p.createdAt,
    custo_aquisicao: numeroOuNulo(p.custoAquisicao),
    frete_entrada: numeroOuNulo(p.freteEntrada),
    dv_impostos: numeroOuNulo(p.dvImpostos),
    // Cada imposto do produto, em % ({ icms: 18, pis: 0.65 }); os vazios seguem o padrão da empresa.
    impostos_detalhe: impostosEmPct(detalheDoProduto(p)),
    dv_taxas: numeroOuNulo(p.dvTaxas),
    // As taxas da adquirente do produto, em % ({ credito: 3.99, pix: 0.99 }); as vazias seguem o padrão.
    taxas_detalhe: taxasEmPct(taxasDoProduto(p)),
    forma_pagamento: formaDoProduto(p),
    dv_frete_saida: numeroOuNulo(p.dvFreteSaida),
    df_percentual: numeroOuNulo(p.dfPercentual),
    margem_alvo: numeroOuNulo(p.margemAlvo),
    precificado_em: p.precificadoEm,
    // O resumo, com o padrão da empresa no que o produto deixou vazio.
    precificacao: {
      status,
      preco_sugerido: emReais(calculo.preco),
      lucro: emReais(calculo.lucro),
      soma: emPct(calculo.soma),
      markup: calculo.multiplicador === null ? null : calculo.multiplicador / 10_000,
      margem_real: emPct(simulacao?.margem ?? null),
      lucro_real: emReais(simulacao?.lucro ?? null),
      equilibrio: emReais(simulacao?.equilibrio ?? null),
      forma_pagamento: formaEfetiva(formaDoProduto(p), padrao.forma),
      precos_por_forma: precosPorForma(ent, taxasDoProduto(p), padrao),
    },
    // A precificação por peso (melhorias-52): a ficha técnica, as porções e o preço de cada uma.
    unidade: p.unidade === "kg" ? "kg" : "un",
    peso: pesoParaTela(fichaGuardada(p.ficha), porcoesGuardadas(p.porcoes), ent),
  };
}

// ── A precificação por peso (melhorias-52, lib/peso-regras.ts) ───────────────
const milesimos = (n: number) => n / 1000;
// A ficha do assado para a tela (melhorias-116): o que a pessoa digitou, a conta do lote e os alertas.
function assadoParaTela(a: Assado) {
  const c = contaDoAssado(a), kg = (g: number) => g / 1000;
  return {
    corte: a.corte, carne: a.carne, bruto_kg: kg(a.bruto), preco_kg: a.precoKg === null ? null : a.precoKg / 100,
    limpeza_pct: a.limpeza / 100, coccao_pct: a.coccao / 100, porcao_g: a.porcao || null,
    insumos: a.insumos.map((i, n) => ({
      nome: i.nome, modo: i.modo, valor: i.modo === "pct" ? i.valor / 100 : i.valor / 1000, unidade: i.unidade,
      sal_pct: i.modo === "pct" && !i.salPuro && i.sal ? i.sal / 100 : null, sal_puro: i.salPuro,
      preco: i.preco === null ? null : i.preco / 100, qtd_compra: i.qtdCompra === null ? null : i.qtdCompra / 1000, unidade_compra: i.unidadeCompra,
      quantidade: quantidadeLegivel(c.linhas[n]!), custo: c.linhas[n]!.custo / 100,
      peso_cmv: c.custoLote > 0 ? Math.round((c.linhas[n]!.custo * 1000) / c.custoLote) / 10 : 0,
    })),
    limpo_kg: kg(c.limpo), pronto_kg: kg(c.pronto), rendimento_pct: c.rendimento / 100, fc: c.fc === null ? null : c.fc / 100, porcoes: c.porcoes,
    custo_carne: c.carne / 100, carne_cmv: c.custoLote > 0 ? Math.round((c.carne * 1000) / c.custoLote) / 10 : 0,
    custo_lote: c.custoLote / 100, custo_kg_pronto: c.custoKgPronto === null ? null : c.custoKgPronto / 100, custo_kg_cru: c.custoKgCru === null ? null : c.custoKgCru / 100,
    grupos: c.grupos.map((g) => ({ grupo: g.grupo, nome: GRUPOS[g.grupo], custo: g.custo / 100, pct: g.pontos / 100 })),
    sal: c.sal ? { gramas: c.sal.mg / 1000, pct: c.sal.pontos / 100, faixa: [c.sal.faixa[0] / 100, c.sal.faixa[1] / 100], do_corte: c.sal.doCorte } : null,
    fogo_por_kg: c.fogoPorKg === null ? null : c.fogoPorKg / 100, alertas: c.alertas,
  };
}
/** O "vou preparar X kg": o que separar na bancada para esse peso de carne bruta. */
function bancadaParaTela(a: Assado, gramas: number) {
  const c = contaDoAssado(a, gramas);
  return {
    bruto_kg: gramas / 1000, limpo_kg: c.limpo / 1000, pronto_kg: c.pronto / 1000, porcoes: c.porcoes,
    itens: c.linhas.filter((l) => l.qtd !== null).map((l) => ({ nome: l.nome, quantidade: quantidadeLegivel(l) })),
  };
}
function fichaParaTela(f: Ficha | null) {
  if (!f) return null;
  const c = contaDaFicha(f);
  if (f.assado) {
    return { modo: "assado", insumos: [], assado: assadoParaTela(f.assado), custo_receita: c.custoReceita / 100, peso_vendavel_kg: c.pesoVendavel / 1000, custo_kg: c.custoKg === null ? null : c.custoKg / 100 };
  }
  return {
    modo: "receita",
    insumos: f.insumos.map((i, n) => ({
      nome: i.nome, qtd: milesimos(i.qtd), unidade: i.unidade, preco: i.preco / 100, qtd_compra: milesimos(i.qtdCompra), unidade_compra: i.unidadeCompra,
      custo: (c.insumos[n]?.custo ?? 0) / 100,
    })),
    rendimento_kg: f.rendimento / 1000, perda_pct: f.perda / 100,
    custo_receita: c.custoReceita / 100, peso_vendavel_kg: c.pesoVendavel / 1000, custo_kg: c.custoKg === null ? null : c.custoKg / 100,
  };
}
/** As porções com o custo e o preço sugerido de cada uma (pelas entradas EFETIVAS do produto, custo por kg). */
function porcoesParaTela(porcoes: Porcao[], ent: Entradas) {
  return porcoes.map((x) => {
    const c = precoDoPeso(ent, x.gramas, x.embalagem);
    return { gramas: x.gramas, texto: textoDoPeso(x.gramas), embalagem: x.embalagem / 100, custo: ent.custo === null ? null : c.custoPeso / 100, preco_sugerido: c.ok && c.preco !== null ? c.preco / 100 : null };
  });
}
function pesoParaTela(f: Ficha | null, porcoes: Porcao[], ent: Entradas) {
  if (!f && !porcoes.length) return null;
  return { ficha: fichaParaTela(f), porcoes: porcoesParaTela(porcoes, ent) };
}
/** Lê o pedido da tela de peso: a unidade, a ficha e as porções (ou o erro). */
function lerPedidoDePeso(body: Record<string, unknown>, tolerante = false): { ok: true; unidade: "kg" | "un"; ficha: Ficha; porcoes: Porcao[] } | { ok: false; erro: string } {
  const unidade = body.unidade === "kg" ? "kg" : body.unidade === "un" ? "un" : null;
  if (!unidade) return { ok: false, erro: "Escolha como o produto é vendido: por unidade ou por peso (kg)." };
  const f = lerFicha(body.ficha, tolerante);
  if (!f.ok) return f;
  const ps = lerPorcoes(body.porcoes);
  if (!ps.ok) return ps;
  return { ok: true, unidade, ficha: f.ficha, porcoes: ps.porcoes };
}
async function produtoDaEmpresa(req: Request, res: Response): Promise<Produto | null> {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return null; }
  const [p] = await db.select().from(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, ownerId(req))));
  if (!p) { res.status(404).json({ error: "Produto não encontrado" }); return null; }
  return p;
}
/** As entradas efetivas do produto com o custo por kg da ficha (quando a ficha tem um). */
function entradasPorKg(p: Produto, padrao: Padrao, custoKg: number | null): Entradas {
  const ent = comPadrao(entradasDo(p, padrao), paraConta(padrao));
  return custoKg === null ? ent : { ...ent, custo: custoKg };
}

/**
 * Os campos de preço que vieram no pedido: undefined = não mexe; null ou "" =
 * limpa (o percentual volta a usar o padrão). Devolve o que gravar e as
 * entradas novas — ou o erro, com o nome do campo.
 */
function lerCamposDePreco(body: Record<string, unknown>, atual: Entradas, detalheAtual: Impostos | null, padrao: Padrao,
  taxasAtuais: Taxas | null = null, formaAtual: FormaPagamento | null = null, categoria: unknown = null):
  { ok: true; colunas: Record<string, unknown>; entradas: Entradas; mexeu: boolean; detalhe: Impostos | null; taxas: Taxas | null; forma: FormaPagamento | null } | { ok: false; erro: string } {
  const colunas: Record<string, unknown> = {};
  const entradas: Entradas = { ...atual };
  let mexeu = false;
  // Os impostos, um a um. dv_impostos (o total de antes) ainda é aceito: vira "Outros impostos".
  let detalhe = detalheAtual, impostosMexeu = false;
  if (body.dv_impostos !== undefined) {
    const b = body.dv_impostos;
    const v = b === null || b === "" ? null : lerPontos(b);
    if (v !== null && Number.isNaN(v)) return { ok: false, erro: 'Valor inválido em "dv_impostos": informe um percentual de 0% a 100%.' };
    detalhe = v === null ? null : { outros: v };
    impostosMexeu = true;
  }
  if (body.impostos_detalhe !== undefined) {
    const r = lerImpostosDoPedido(body.impostos_detalhe, detalhe);
    if (!r.ok) return { ok: false, erro: r.erro };
    detalhe = r.valor;
    impostosMexeu = true;
  }
  if (impostosMexeu) {
    colunas.impostos = detalhe;
    colunas.dvImpostos = decimalDoBanco(somaDoDetalhe(detalhe));
    mexeu = true;
  }
  entradas.impostos = impostosEfetivos(detalhe, detalheDoPadrao(padrao), padrao.regime, impostosDaCategoria(padrao.categorias, categoria)).total;
  // As taxas da adquirente, uma por forma. dv_taxas (a taxa única de antes) ainda é aceita: vira a do crédito.
  let taxas = taxasAtuais, forma = formaAtual, taxasMexeu = false;
  if (body.dv_taxas !== undefined) {
    const b = body.dv_taxas;
    const v = b === null || b === "" ? null : lerPontos(b);
    if (v !== null && Number.isNaN(v)) return { ok: false, erro: 'Valor inválido em "dv_taxas": informe um percentual de 0% a 100%.' };
    const t = { ...(taxas ?? {}) };
    if (v === null) delete t.credito; else t.credito = v;
    taxas = Object.keys(t).length ? t : null;
    taxasMexeu = true;
  }
  if (body.taxas_detalhe !== undefined) {
    const r = lerTaxasDoPedido(body.taxas_detalhe, taxas);
    if (!r.ok) return { ok: false, erro: r.erro };
    taxas = r.valor;
    taxasMexeu = true;
  }
  if (body.forma_pagamento !== undefined) {
    const f = body.forma_pagamento;
    if (f !== null && f !== "" && !ehForma(f)) return { ok: false, erro: "Forma de pagamento inválida: credito, debito ou pix." };
    forma = ehForma(f) ? f : null;
    taxasMexeu = true;
  }
  const formaDaConta = formaEfetiva(forma, padrao.forma);
  if (taxasMexeu) {
    colunas.taxas = taxas;
    colunas.formaPagamento = forma;
    // A taxa da forma escolhida também fica no campo de antes: uma versão anterior do JOE lê a taxa certa.
    colunas.dvTaxas = decimalDoBanco(taxas?.[formaDaConta] ?? null);
    mexeu = true;
  }
  entradas.taxas = taxaEfetiva(taxas, taxasDoPadrao(padrao), formaDaConta).pontos;
  for (const [campo, def] of Object.entries(CAMPOS_DE_PRECO) as [CampoDePreco, (typeof CAMPOS_DE_PRECO)[CampoDePreco]][]) {
    if (!(campo in body) || body[campo] === undefined) continue;
    const bruto = body[campo];
    const valor = bruto === null || bruto === "" ? null : def.tipo === "reais" ? lerCentavos(bruto) : lerPontos(bruto);
    if (valor !== null && Number.isNaN(valor)) {
      return { ok: false, erro: def.tipo === "reais" ? `Valor inválido em "${campo}": informe reais (até R$ 9.999.999.999.999,99).` : `Valor inválido em "${campo}": informe um percentual de 0% a 100%.` };
    }
    entradas[def.chave] = valor;
    colunas[def.coluna] = decimalDoBanco(valor);
    mexeu = true;
  }
  return { ok: true, colunas, entradas, mexeu, detalhe, taxas, forma };
}

function resumoDaPrecificacao(nome: string, ent: Entradas, detalhe: Impostos | null = null, taxas: Taxas | null = null, forma: FormaPagamento | null = null): string {
  const r = statusDoProduto(ent, null).calculo;
  const custo = r.custoBruto ? reais(r.custoBruto) : "sem custo";
  return `Precificação de ${nome}: custo bruto ${custo} · DV ${porcento(somaDv(ent))} · DF ${porcento(ent.df ?? 0)} · margem ${porcento(ent.margem ?? 0)}`
    + (r.ok && r.preco !== null ? ` → preço sugerido ${reais(r.preco)}.` : ".")
    + (detalhe ? ` Impostos do produto: ${textoDosImpostos(detalhe)}.` : "")
    + (taxas ? ` Taxas da adquirente: ${textoDasTaxas(taxas)}.` : "")
    + (forma ? ` Preço pela forma ${nomeDaForma(forma)}.` : "");
}

// ── O padrão da empresa (antes de /products/:id, que pegaria "precificacao") ─
const CAMPOS_DO_PADRAO = { impostos: "impostos", taxas: "taxas", frete_saida: "freteSaida", df: "df", margem: "margem" } as const;

/** O padrão como sai para a tela: o regime, cada imposto (em %), as taxas por forma, as categorias e o que os produtos herdam. */
function padraoParaTela(p: Padrao) {
  const detalhe = detalheDoPadrao(p), taxas = taxasDoPadrao(p), forma = formaEfetiva(null, p.forma);
  return {
    regime: p.regime, regime_nome: p.regime ? REGIMES[p.regime] : null,
    impostos: emPct(impostosEfetivos(null, detalhe, p.regime).total), impostos_detalhe: impostosEmPct(detalhe),
    taxas: emPct(taxaEfetiva(null, taxas, forma).pontos), taxas_detalhe: taxasEmPct(taxas), forma_pagamento: p.forma,
    frete_saida: emPct(p.freteSaida), df: emPct(p.df), margem: emPct(p.margem),
    categorias: Object.values(p.categorias ?? {})
      .map((c) => ({ nome: c.nome, impostos_detalhe: impostosEmPct(c.impostos), impostos: emPct(impostosEfetivos(null, null, p.regime, c.impostos).total), texto: textoDosImpostos(c.impostos) }))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
  };
}

async function gravarPadrao(oid: number, novo: Padrao): Promise<void> {
  const [s] = await db.select({ id: settingsTable.id }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  if (s) await db.update(settingsTable).set({ precificacaoPadrao: novo }).where(eq(settingsTable.id, s.id));
  else await db.insert(settingsTable).values({ ownerId: oid, precificacaoPadrao: novo });
}

router.get("/products/precificacao/padrao", async (req, res): Promise<void> => {
  res.json({ padrao: padraoParaTela(await padraoDaEmpresa(ownerId(req))) });
});

router.put("/products/precificacao/padrao", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const atual = await padraoDaEmpresa(oid);
  const novo: Padrao = { ...atual, detalhe: detalheDoPadrao(atual), impostos: null, taxasDetalhe: taxasDoPadrao(atual), taxas: null };
  for (const [campo, chave] of Object.entries(CAMPOS_DO_PADRAO) as [keyof typeof CAMPOS_DO_PADRAO, "impostos" | "taxas" | "freteSaida" | "df" | "margem"][]) {
    if (!(campo in body) || body[campo] === undefined) continue;
    const v = body[campo] === null || body[campo] === "" ? null : lerPontos(body[campo]);
    if (v !== null && Number.isNaN(v)) { res.status(400).json({ error: `Valor inválido em "${campo}": informe um percentual de 0% a 100%.` }); return; }
    // O total de antes ("impostos": 8) vira "Outros impostos"; os separados chegam em impostos_detalhe.
    if (chave === "impostos") novo.detalhe = v === null ? null : { outros: v };
    // A taxa única de antes ("taxas": 2,5) vira a do crédito; as separadas chegam em taxas_detalhe.
    else if (chave === "taxas") {
      const t = { ...(novo.taxasDetalhe ?? {}) };
      if (v === null) delete t.credito; else t.credito = v;
      novo.taxasDetalhe = Object.keys(t).length ? t : null;
    }
    else novo[chave] = v;
  }
  if (body.taxas_detalhe !== undefined) {
    const r = lerTaxasDoPedido(body.taxas_detalhe, novo.taxasDetalhe);
    if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
    novo.taxasDetalhe = r.valor;
  }
  if (body.forma_pagamento !== undefined) {
    const f = body.forma_pagamento;
    if (f !== null && f !== "" && !ehForma(f)) { res.status(400).json({ error: "Forma de pagamento inválida: credito, debito ou pix." }); return; }
    novo.forma = ehForma(f) ? f : null;
  }
  const taxaDaConta = taxaEfetiva(null, novo.taxasDetalhe, formaEfetiva(null, novo.forma)).pontos;
  // A taxa da forma do padrão também fica no campo de antes (uma versão anterior lê a taxa certa).
  novo.taxas = taxaDaConta;
  if (body.regime !== undefined) {
    if (body.regime !== null && body.regime !== "" && !ehRegime(body.regime)) { res.status(400).json({ error: "Regime tributário inválido: simples, presumido, real ou mei." }); return; }
    novo.regime = ehRegime(body.regime) ? body.regime : null;
  }
  if (body.impostos_detalhe !== undefined) {
    const r = lerImpostosDoPedido(body.impostos_detalhe, novo.detalhe);
    if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
    novo.detalhe = r.valor;
  }
  const totalImpostos = impostosEfetivos(null, novo.detalhe, novo.regime).total ?? 0;
  // O total também fica no campo de antes: uma versão anterior do JOE (numa volta de publicação) lê os impostos certos.
  novo.impostos = novo.detalhe ? totalImpostos : null;
  const soma = totalImpostos + (taxaDaConta ?? 0) + (novo.freteSaida ?? 0) + (novo.df ?? 0) + (novo.margem ?? 0);
  if (soma >= 10_000) {
    res.status(400).json({ error: `Os padrões somam ${porcento(soma)}: nenhum preço cobre isso. Deixe impostos, taxas, frete, DF e margem abaixo de 100% juntos.` });
    return;
  }
  await gravarPadrao(oid, novo);
  const txt = (b: number | null) => (b === null ? "—" : porcento(b));
  await db.insert(auditLogsTable).values({
    ownerId: oid, operador: req.user?.name ?? "Admin", evento: "PRECIFICACAO_PADRAO",
    detalhes: `Padrões da precificação: impostos ${txt(novo.detalhe ? totalImpostos : null)} · taxas ${txt(novo.taxas)} · frete de saída ${txt(novo.freteSaida)} · DF ${txt(novo.df)} · margem ${txt(novo.margem)}.`
      + ` Regime: ${novo.regime ? REGIMES[novo.regime] : "não informado"}. Impostos: ${textoDosImpostos(novo.detalhe)}.`
      + ` Taxas da adquirente: ${textoDasTaxas(novo.taxasDetalhe)} (preço pela forma ${nomeDaForma(formaEfetiva(null, novo.forma))}).`,
  });
  res.json({ padrao: padraoParaTela(novo) });
});

// Os impostos de uma categoria de produto: { nome, impostos_detalhe } grava (o
// conjunto inteiro daquela categoria); impostos_detalhe null tira a categoria.
router.put("/products/precificacao/categorias", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const nome = String(body.nome ?? "").replace(/\s+/g, " ").trim();
  const chave = chaveDaCategoria(nome);
  if (!chave) { res.status(400).json({ error: "Diga o nome da categoria (ex.: Eletrônicos)." }); return; }
  if (nome.length > MAX_NOME_CATEGORIA) { res.status(400).json({ error: `O nome da categoria passa de ${MAX_NOME_CATEGORIA} caracteres.` }); return; }
  const atual = await padraoDaEmpresa(oid);
  const categorias = { ...(atual.categorias ?? {}) };
  let impostos: Impostos | null = null;
  if (body.impostos_detalhe !== null) {
    const r = lerImpostosDoPedido(body.impostos_detalhe ?? {}, null);
    if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
    impostos = r.valor;
  }
  if (impostos) {
    if (!categorias[chave] && Object.keys(categorias).length >= MAX_CATEGORIAS) { res.status(400).json({ error: `Até ${MAX_CATEGORIAS} categorias com impostos.` }); return; }
    categorias[chave] = { nome, impostos };
  } else delete categorias[chave];
  const novo: Padrao = { ...atual, categorias: Object.keys(categorias).length ? categorias : null };
  await gravarPadrao(oid, novo);
  await db.insert(auditLogsTable).values({
    ownerId: oid, operador: req.user?.name ?? "Admin", evento: "PRECIFICACAO_CATEGORIA",
    detalhes: impostos ? `Impostos da categoria ${nome}: ${textoDosImpostos(impostos)}.` : `Categoria ${nome} sem impostos próprios (volta a seguir os padrões).`,
  });
  res.json({ padrao: padraoParaTela(novo) });
});

// ── Produtos ────────────────────────────────────────────────────────────────
router.get("/products", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [products, padrao] = await Promise.all([
    db.select().from(productsTable).where(eq(productsTable.ownerId, oid)).orderBy(desc(productsTable.createdAt)),
    padraoDaEmpresa(oid),
  ]);
  res.json(products.map((p) => formatProduct(p, padrao)));
});

const vazio: Entradas = { custo: null, frete: null, impostos: null, comissao: null, taxas: null, freteSaida: null, df: null, margem: null };

router.post("/products", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { name, category, active } = body;
  const oid = ownerId(req);

  if (!name || String(name).trim() === "") {
    res.status(400).json({ error: "name é obrigatório" });
    return;
  }
  const preco = lerCentavos(body.price ?? 0);
  const comissao = lerPontos(body.commissionRate ?? body.commission_rate ?? 0);
  if (preco === null || Number.isNaN(preco)) { res.status(400).json({ error: "Preço inválido: informe reais (até R$ 9.999.999.999.999,99)." }); return; }
  if (comissao === null || Number.isNaN(comissao)) { res.status(400).json({ error: "Comissão inválida: informe um percentual de 0% a 100%." }); return; }
  const padrao = await padraoDaEmpresa(oid);
  const lido = lerCamposDePreco(body, { ...vazio, comissao, impostos: impostosEfetivos(null, detalheDoPadrao(padrao), padrao.regime, impostosDaCategoria(padrao.categorias, category)).total }, null, padrao, null, null, category);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  if (lido.mexeu) {
    const problema = problemaDasEntradas(lido.entradas, comPadrao(lido.entradas, paraConta(padrao)));
    if (problema) { res.status(400).json({ error: problema }); return; }
  }

  const [product] = await db.insert(productsTable).values({
    ownerId: oid,
    name: String(name).trim(),
    category: (category as string) || null,
    price: decimalDoBanco(preco)!,
    commissionRate: decimalDoBanco(comissao)!,
    active: active === undefined ? true : Boolean(active),
    ...lido.colunas,
    ...(lido.mexeu ? { precificadoEm: new Date() } : {}),
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "PRODUTO_ADICIONADO",
    detalhes: `Produto cadastrado: ${product.name} (comissão ${parseFloat(product.commissionRate)}%)` + (lido.mexeu ? ` · ${resumoDaPrecificacao(product.name, comPadrao(lido.entradas, paraConta(padrao)), lido.detalhe, lido.taxas, lido.forma)}` : ""),
  });

  res.status(201).json(formatProduct(product, padrao));
});

// ── A precificação por peso: a prévia, salvar, o peso livre e os orçamentos ──
//   POST /products/:id/peso/previa       a conta da ficha e das porções, sem salvar (a tela pergunta enquanto a pessoa digita)
//   PUT  /products/:id/peso              salva: unidade, ficha e porções; no kg, o custo por kg vira o custo do produto
//   POST /products/:id/peso/calcular     o preço de um peso qualquer (o que o cliente pedir), sem salvar
//   POST /products/:id/peso/orcamentos   calcula de novo aqui e guarda o orçamento do cliente, com a foto da conta
//   GET  /products/peso/orcamentos       os últimos orçamentos por peso da empresa
router.get("/products/peso/orcamentos", async (req, res): Promise<void> => {
  const lista = await db.select().from(produtoOrcamentosTable).where(eq(produtoOrcamentosTable.ownerId, ownerId(req)))
    .orderBy(desc(produtoOrcamentosTable.criadoEm)).limit(30);
  res.json(lista.map((o) => ({
    id: o.id, produto_id: o.productId, produto: o.produtoNome, cliente: o.cliente, gramas: o.gramas, texto: textoDoPeso(o.gramas),
    embalagem: Number(o.embalagem), custo: Number(o.custo), preco: Number(o.preco), criado_por: o.criadoPor, criado_em: o.criadoEm,
  })));
});

// O padrão técnico dos cortes (melhorias-116): o "Carregar padrão" da ficha do assado e as faixas de cada um.
router.get("/products/peso/cortes", (_req, res): void => {
  const pct = (f: readonly number[]) => f.map((x) => x / 100);
  res.json({
    modos: MODOS,
    cortes: Object.entries(CORTES).map(([chave, c]) => ({
      chave, nome: c.nome, dica: c.dica, liquido_nome: c.liquidoNome,
      limpeza: pct(c.limpeza), coccao: pct(c.coccao), sal: pct(c.sal), rub: pct(c.rub), liquido: pct(c.liquido),
    })),
  });
});

router.post("/products/:id/peso/previa", async (req, res): Promise<void> => {
  const p = await produtoDaEmpresa(req, res);
  if (!p) return;
  const pedido = lerPedidoDePeso((req.body ?? {}) as Record<string, unknown>, true);
  if (!pedido.ok) { res.status(400).json({ error: pedido.erro }); return; }
  const conta = contaDaFicha(pedido.ficha);
  const ent = entradasPorKg(p, await padraoDaEmpresa(p.ownerId!), temFicha(pedido.ficha) ? conta.custoKg : lerCentavos(p.custoAquisicao));
  // O "vou preparar X kg" da ficha do assado: os gramas de cada insumo para esse peso bruto.
  const lote = ((req.body ?? {}) as Record<string, unknown>).lote_kg;
  const loteG = lote === undefined || lote === null || lote === "" ? null : lerQuantidade(lote);
  const bancada = pedido.ficha.assado && loteG !== null && loteG <= MAX_GRAMAS ? bancadaParaTela(pedido.ficha.assado, loteG) : null;
  const kg = calcular(ent);
  // O peso livre do rascunho (o que o cliente pediu), com a embalagem da porção que comporta o peso.
  const lv = ((req.body ?? {}) as Record<string, unknown>).livre as Record<string, unknown> | undefined;
  let livre: Record<string, unknown> | null = null;
  if (lv && lv.gramas !== undefined && lv.gramas !== "" && ent.custo !== null) {
    const q = lerQuantidade(lv.gramas);
    const g = q === null ? NaN : q / 1000;
    const emb = lv.embalagem === undefined || lv.embalagem === null || lv.embalagem === "" ? embalagemDoPeso(pedido.porcoes, g) : lerCentavos(lv.embalagem);
    if (Number.isInteger(g) && g > 0 && g <= MAX_GRAMAS && emb !== null && !Number.isNaN(emb)) {
      const c = precoDoPeso(ent, g, emb);
      livre = { gramas: g, texto: textoDoPeso(g), embalagem: emb / 100, custo: c.custoPeso / 100, preco: c.ok && c.preco !== null ? c.preco / 100 : null };
    } else livre = { erro: "Informe o peso em gramas inteiros (ex.: 350)." };
  }
  res.json({
    ficha: fichaParaTela(pedido.ficha), porcoes: porcoesParaTela(pedido.porcoes, ent), livre, bancada,
    custo_kg: ent.custo === null ? null : ent.custo / 100, preco_kg_sugerido: kg.ok && kg.preco !== null ? kg.preco / 100 : null,
    problema: ent.custo === null || kg.ok ? null : "A soma de DV, DF e margem do produto passa de 100%: não existe preço.",
  });
});

router.put("/products/:id/peso", async (req, res): Promise<void> => {
  const p = await produtoDaEmpresa(req, res);
  if (!p) return;
  const pedido = lerPedidoDePeso((req.body ?? {}) as Record<string, unknown>);
  if (!pedido.ok) { res.status(400).json({ error: pedido.erro }); return; }
  const conta = contaDaFicha(pedido.ficha);
  if (pedido.unidade === "kg" && temFicha(pedido.ficha) && conta.custoKg === null) { res.status(400).json({ error: pedido.ficha.assado ? "Com essas quebras não sobra carne pronta: confira as porcentagens." : "Informe quanto a receita rende, em kg." }); return; }
  const dados: Record<string, unknown> = { unidade: pedido.unidade, ficha: pedido.ficha, porcoes: pedido.porcoes };
  // No kg com ficha, o custo por kg é o custo de aquisição do produto (o resto da Precificação segue igual).
  if (pedido.unidade === "kg" && conta.custoKg !== null) { dados.custoAquisicao = decimalDoBanco(conta.custoKg); dados.precificadoEm = new Date(); }
  const [novo] = await db.update(productsTable).set(dados).where(and(eq(productsTable.id, p.id), eq(productsTable.ownerId, p.ownerId!))).returning();
  const padrao = await padraoDaEmpresa(p.ownerId!);
  await db.insert(auditLogsTable).values({
    ownerId: p.ownerId!, operador: req.user?.name ?? "Admin", evento: "PRECIFICACAO_POR_PESO",
    detalhes: pedido.unidade === "kg"
      ? `${p.name}: vendido por peso — ${pedido.ficha.assado ? `assado de ${textoDoPeso(pedido.ficha.assado.bruto)} brutos, quebra de ${porcento(pedido.ficha.assado.limpeza)} na limpeza e ${porcento(pedido.ficha.assado.coccao)} no fogo` : `${pedido.ficha.insumos.length} insumos, rende ${textoDoPeso(pedido.ficha.rendimento)}, perda ${porcento(pedido.ficha.perda)}`}, custo ${conta.custoKg === null ? "—" : reais(conta.custoKg)}/kg; ${pedido.porcoes.length} porções.`
      : `${p.name}: volta a ser vendido por unidade.`,
  }).catch(() => undefined);
  res.json(formatProduct(novo!, padrao));
});

/** O preço de um peso do produto salvo (o peso livre e o orçamento). */
async function precoDoPedido(p: Produto, body: Record<string, unknown>) {
  if (p.unidade !== "kg") return { erro: "Este produto não é vendido por peso: ligue o \"por peso\" e salve a ficha antes." } as const;
  const q = lerQuantidade(body.gramas);
  const gramas = q === null ? NaN : q / 1000;
  if (!Number.isInteger(gramas) || gramas <= 0 || gramas > MAX_GRAMAS) return { erro: "Informe o peso em gramas inteiros (ex.: 350)." } as const;
  const porcoes = porcoesGuardadas(p.porcoes);
  const emb = body.embalagem === undefined || body.embalagem === null || body.embalagem === "" ? embalagemDoPeso(porcoes, gramas) : lerCentavos(body.embalagem);
  if (emb === null || Number.isNaN(emb)) return { erro: "A embalagem vai em reais (ex.: 0,80)." } as const;
  const padrao = await padraoDaEmpresa(p.ownerId!);
  const ent = entradasPorKg(p, padrao, null);
  if (ent.custo === null) return { erro: "O produto ainda não tem o custo por kg: preencha a ficha técnica e salve." } as const;
  const c = precoDoPeso(ent, gramas, emb);
  if (!c.ok || c.preco === null) return { erro: "A soma de DV, DF e margem do produto passa de 100%: não existe preço." } as const;
  return { gramas, embalagem: emb, custo: c.custoPeso, preco: c.preco, lucro: c.lucro, texto: textoDoPeso(gramas) } as const;
}

router.post("/products/:id/peso/calcular", async (req, res): Promise<void> => {
  const p = await produtoDaEmpresa(req, res);
  if (!p) return;
  const r = await precoDoPedido(p, (req.body ?? {}) as Record<string, unknown>);
  if ("erro" in r) { res.status(400).json({ error: r.erro }); return; }
  res.json({ gramas: r.gramas, texto: r.texto, embalagem: r.embalagem / 100, custo: r.custo / 100, preco: r.preco / 100, lucro: r.lucro === null ? null : r.lucro / 100 });
});

router.post("/products/:id/peso/orcamentos", async (req, res): Promise<void> => {
  const p = await produtoDaEmpresa(req, res);
  if (!p) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const cliente = String(body.cliente ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (cliente.length < 2) { res.status(400).json({ error: "Informe o nome do cliente do orçamento." }); return; }
  const r = await precoDoPedido(p, body);
  if ("erro" in r) { res.status(400).json({ error: r.erro }); return; }
  const [o] = await db.insert(produtoOrcamentosTable).values({
    ownerId: p.ownerId!, productId: p.id, produtoNome: p.name, cliente, gramas: r.gramas,
    embalagem: decimalDoBanco(r.embalagem)!, custo: decimalDoBanco(r.custo)!, preco: decimalDoBanco(r.preco)!,
    detalhe: { custo_kg: lerCentavos(p.custoAquisicao), lucro: r.lucro }, criadoPor: req.user?.name ?? null,
  }).returning();
  res.status(201).json({ orcamento: { id: o!.id, produto: p.name, cliente, gramas: r.gramas, texto: r.texto, embalagem: r.embalagem / 100, custo: r.custo / 100, preco: r.preco / 100, criado_em: o!.criadoEm } });
});

router.get("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [product] = await db.select().from(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid)));
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  res.json(formatProduct(product, await padraoDaEmpresa(oid)));
});

router.put("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const [antes] = await db.select().from(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid)));
  if (!antes) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  const { name, category, active } = body;
  const updateData: Record<string, unknown> = {};
  if (name !== undefined) {
    if (String(name).trim() === "") { res.status(400).json({ error: "O nome do produto não pode ficar vazio." }); return; }
    updateData.name = String(name).trim();
  }
  if (category !== undefined) updateData.category = category || null;
  if (body.price !== undefined) {
    const preco = lerCentavos(body.price);
    if (preco === null || Number.isNaN(preco)) { res.status(400).json({ error: "Preço inválido: informe reais (até R$ 9.999.999.999.999,99)." }); return; }
    updateData.price = decimalDoBanco(preco);
  }
  const comissaoVeio = body.commissionRate !== undefined ? body.commissionRate : body.commission_rate;
  const padrao = await padraoDaEmpresa(oid);
  const atual = entradasDo(antes, padrao);
  if (comissaoVeio !== undefined) {
    const c = lerPontos(comissaoVeio);
    if (c === null || Number.isNaN(c)) { res.status(400).json({ error: "Comissão inválida: informe um percentual de 0% a 100%." }); return; }
    updateData.commissionRate = decimalDoBanco(c);
    atual.comissao = c;
  }
  if (active !== undefined) updateData.active = Boolean(active);

  const categoriaNova = category !== undefined ? category : antes.category;
  const lido = lerCamposDePreco(body, atual, detalheDoProduto(antes), padrao, taxasDoProduto(antes), formaDoProduto(antes), categoriaNova);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  if (lido.mexeu || comissaoVeio !== undefined || category !== undefined) {
    // A conta precisa fechar (abaixo de 100%) com o que vai ficar gravado.
    const problema = problemaDasEntradas(lido.entradas, comPadrao(lido.entradas, paraConta(padrao)));
    if (problema && lido.entradas.custo !== null) { res.status(400).json({ error: problema }); return; }
  }
  Object.assign(updateData, lido.colunas);
  if (lido.mexeu) updateData.precificadoEm = new Date();
  if (!Object.keys(updateData).length) { res.json(formatProduct(antes, padrao)); return; }

  const [product] = await db.update(productsTable).set(updateData).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid))).returning();
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  const eventos: { evento: string; detalhes: string }[] = [];
  if (lido.mexeu) eventos.push({ evento: "PRECIFICACAO_SALVA", detalhes: resumoDaPrecificacao(product.name, comPadrao(lido.entradas, paraConta(padrao)), lido.detalhe, lido.taxas, lido.forma) });
  if (updateData.price !== undefined && product.price !== antes.price) {
    eventos.push({ evento: "PRECO_ALTERADO", detalhes: `Preço de ${product.name}: ${reais(lerCentavos(antes.price) ?? 0)} → ${reais(lerCentavos(product.price) ?? 0)}.` });
  }
  if (eventos.length) await db.insert(auditLogsTable).values(eventos.map((x) => ({ ownerId: oid, operador: req.user?.name ?? "Admin", ...x })));

  res.json(formatProduct(product, padrao));
});

router.delete("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [product] = await db.delete(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid))).returning();
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "PRODUTO_REMOVIDO",
    detalhes: `Produto removido: ${product.name} (ID: ${id})`,
  });

  res.sendStatus(204);
});

export default router;
