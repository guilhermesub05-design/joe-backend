// ───────────────────────────────────────────────────────────
// melhorias-97 — Produtos › Serviços › Barbearia, etapa 1: o precificador.
// Sem banco, para dar para testar (routes/barbearia.ts guarda e devolve).
// Dinheiro em centavos; porcentagem em pontos-base (4500 = 45%).
//
//   Minutos produtivos = cadeiras × horas por dia × dias no mês × 60 × ocupação real
//   Custo do minuto    = custos fixos do mês ÷ minutos produtivos
//   Custo direto       = custo do minuto × (execução + limpeza) + produtos + cortesia
//   Comissão           = % × base — o valor cheio, ou o valor depois da taxa da
//                        maquininha e dos produtos (escolha da barbearia)
//   Imposto            = alíquota × (preço − comissão) com a Lei do Salão-Parceiro
//                        (Lei 13.352/2016) e barbeiro parceiro; alíquota × preço
//                        nos outros casos (dono na cadeira, ou sem a lei)
//   Preço sugerido     = o preço em que sobra a margem desejada, depois de tudo
//                        isso (o "markup divisor", resolvido na conta). Se as
//                        porcentagens passam de 95%, não há preço possível.
//
// O dono na cadeira: a % dele é a remuneração pela mão de obra — um custo do
// serviço, separado do lucro da barbearia — e não entra na Lei do Salão-Parceiro.
// ───────────────────────────────────────────────────────────
import { lerCentavos, lerPontos, lerDecimal, CEM } from "./precificacao-regras.ts";

export type BaseComissao = "cheio" | "liquido";
export type Atende = "parceiro" | "dono";
export const CATEGORIAS = ["corte", "barba", "combo", "quimica", "acabamento", "outro"] as const;
export type Categoria = (typeof CATEGORIAS)[number];

export interface PerfilBarbearia {
  custosFixos: number; // centavos por mês
  cadeiras: number;
  horasDia: number; // centésimos de hora (1050 = 10h30)
  diasMes: number;
  ocupacao: number; // pontos
  imposto: number; // pontos (Simples, ISS)
  taxaCartao: number; // pontos (maquininha e Pix)
  salaoParceiro: boolean;
  baseComissao: BaseComissao;
  passoAgenda: number; // melhorias-98: a grade da agenda, em minutos (15, 20, 30 ou 60)
}

export interface ServicoBarbearia {
  nome: string;
  categoria: Categoria;
  execMin: number;
  limpezaMin: number;
  produtos: number; // centavos (lâmina, gola, shampoo, pomada…)
  cortesia: number; // centavos (café, água, cerveja)
  atende: Atende;
  comissao: number; // pontos: a do barbeiro parceiro, ou a remuneração do dono pela mão de obra
  margem: number; // pontos: a margem de lucro desejada
  precoCobrado: number | null; // centavos; null = ainda não informado
}

export const PERFIL_PADRAO: PerfilBarbearia = {
  custosFixos: 650_000, cadeiras: 3, horasDia: 1000, diasMes: 26, ocupacao: 7000,
  imposto: 600, taxaCartao: 250, salaoParceiro: true, baseComissao: "cheio", passoAgenda: 30,
};
const PASSOS_DA_AGENDA = [15, 20, 30, 60];
const lerPasso = (v: unknown): number => (PASSOS_DA_AGENDA.includes(Number(v)) ? Number(v) : 30);

/** Acima disso, as porcentagens não deixam espaço para o custo: não há preço possível. */
export const TETO_DESCONTOS = 9500;

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };

/** Número inteiro de lim[0] a lim[1] (aceita "26", 26, "26,0"). Vazio → null; inválido → NaN. */
function lerInteiro(v: unknown, min: number, max: number): number | null {
  const n = lerDecimal(v, 2);
  if (n === null) return null;
  if (Number.isNaN(n) || n % 100 !== 0) return NaN;
  const i = n / 100;
  return i < min || i > max ? NaN : i;
}
const ok = (n: number | null): n is number => n !== null && !Number.isNaN(n);
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});

export function lerPerfil(corpo: unknown): Lido<PerfilBarbearia> {
  const o = campo(corpo);
  const custosFixos = lerCentavos(o.custosFixos);
  if (!ok(custosFixos) || custosFixos <= 0) return { ok: false, erro: "Digite os custos fixos do mês (aluguel, luz, água, internet, contador, sistemas…)." };
  const cadeiras = lerInteiro(o.cadeiras, 1, 50);
  if (!ok(cadeiras)) return { ok: false, erro: "Cadeiras: de 1 a 50." };
  const horas = lerDecimal(o.horasDia, 2);
  if (!ok(horas) || horas < 100 || horas > 2400) return { ok: false, erro: "Horas abertas por dia: de 1 a 24." };
  const diasMes = lerInteiro(o.diasMes, 1, 31);
  if (!ok(diasMes)) return { ok: false, erro: "Dias trabalhados no mês: de 1 a 31." };
  const ocupacao = lerPontos(o.ocupacao);
  if (!ok(ocupacao) || ocupacao < 1000) return { ok: false, erro: "Ocupação real: de 10% a 100%. Se não souber, use 70%." };
  const imposto = lerPontos(o.imposto ?? 0);
  if (!ok(imposto)) return { ok: false, erro: "Imposto: de 0% a 100%." };
  const taxaCartao = lerPontos(o.taxaCartao ?? 0);
  if (!ok(taxaCartao)) return { ok: false, erro: "Taxa da maquininha e do Pix: de 0% a 100%." };
  return {
    ok: true,
    valor: {
      custosFixos, cadeiras, horasDia: horas, diasMes, ocupacao, imposto, taxaCartao,
      salaoParceiro: o.salaoParceiro === true || o.salaoParceiro === "true",
      baseComissao: o.baseComissao === "liquido" ? "liquido" : "cheio",
      passoAgenda: lerPasso(o.passoAgenda),
    },
  };
}

export function lerServico(corpo: unknown): Lido<ServicoBarbearia> {
  const o = campo(corpo);
  const nome = typeof o.nome === "string" ? o.nome.trim().replace(/\s+/g, " ") : "";
  if (!nome || nome.length > 80) return { ok: false, erro: "Dê um nome ao serviço (até 80 letras)." };
  const execMin = lerInteiro(o.execMin, 1, 600);
  if (!ok(execMin)) return { ok: false, erro: "Tempo de execução: de 1 a 600 minutos." };
  const limpezaMin = lerInteiro(o.limpezaMin ?? 0, 0, 120);
  if (!ok(limpezaMin)) return { ok: false, erro: "Limpeza e preparo da cadeira: de 0 a 120 minutos." };
  const produtos = lerCentavos(o.produtos ?? 0) ?? 0;
  if (Number.isNaN(produtos)) return { ok: false, erro: "Produtos usados: digite um valor em reais." };
  const cortesia = lerCentavos(o.cortesia ?? 0) ?? 0;
  if (Number.isNaN(cortesia)) return { ok: false, erro: "Cortesia: digite um valor em reais." };
  const atende: Atende = o.atende === "dono" ? "dono" : "parceiro";
  const comissao = lerPontos(o.comissao ?? 0) ?? 0;
  if (Number.isNaN(comissao)) return { ok: false, erro: atende === "dono" ? "Sua remuneração pela mão de obra: de 0% a 100%." : "Comissão do barbeiro: de 0% a 100%." };
  const margem = lerPontos(o.margem ?? 0) ?? 0;
  if (Number.isNaN(margem) || margem > 9000) return { ok: false, erro: "Margem de lucro desejada: de 0% a 90%." };
  const preco = lerCentavos(o.precoCobrado);
  if (preco !== null && (Number.isNaN(preco) || preco <= 0)) return { ok: false, erro: "Preço cobrado hoje: digite um valor em reais (ou deixe em branco)." };
  const categoria = (CATEGORIAS as readonly string[]).includes(String(o.categoria)) ? (o.categoria as Categoria) : "outro";
  return { ok: true, valor: { nome, categoria, execMin, limpezaMin, produtos, cortesia, atende, comissao, margem, precoCobrado: preco } };
}

/** O que está guardado no banco volta como perfil válido (dado antigo ou estranho cai no padrão). */
export function perfilGuardado(dados: unknown): PerfilBarbearia {
  const d = campo(dados);
  const num = (k: keyof PerfilBarbearia, min: number, max: number) => {
    const v = d[k];
    return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : (PERFIL_PADRAO[k] as number);
  };
  return {
    custosFixos: num("custosFixos", 1, Number.MAX_SAFE_INTEGER), cadeiras: num("cadeiras", 1, 50), horasDia: num("horasDia", 100, 2400),
    diasMes: num("diasMes", 1, 31), ocupacao: num("ocupacao", 1000, CEM), imposto: num("imposto", 0, CEM), taxaCartao: num("taxaCartao", 0, CEM),
    salaoParceiro: typeof d.salaoParceiro === "boolean" ? d.salaoParceiro : PERFIL_PADRAO.salaoParceiro,
    baseComissao: d.baseComissao === "liquido" ? "liquido" : "cheio",
    passoAgenda: lerPasso(d.passoAgenda),
  };
}

export function servicoGuardado(nome: string, dados: unknown): ServicoBarbearia {
  const d = campo(dados);
  const lido = lerServico({
    nome, categoria: d.categoria, execMin: d.execMin ?? 30, limpezaMin: d.limpezaMin ?? 0, produtos: (Number(d.produtos) || 0) / 100,
    cortesia: (Number(d.cortesia) || 0) / 100, atende: d.atende, comissao: (Number(d.comissao) || 0) / 100, margem: (Number(d.margem) || 0) / 100,
    precoCobrado: typeof d.precoCobrado === "number" ? d.precoCobrado / 100 : null,
  });
  if (lido.ok) return lido.valor;
  return { nome: nome || "Serviço", categoria: "outro", execMin: 30, limpezaMin: 0, produtos: 0, cortesia: 0, atende: "parceiro", comissao: 0, margem: 0, precoCobrado: null };
}

/** O que vai para a coluna `dados` (o nome tem coluna própria). */
export function dadosDoServico(s: ServicoBarbearia): Omit<ServicoBarbearia, "nome"> {
  const { nome: _nome, ...resto } = s;
  return resto;
}

// ── A conta ───────────────────────────────────────────────────────────
export interface Cadeira { minutosProdutivos: number; custoMinuto: number } // custoMinuto em centavos, com fração

export function cadeira(p: PerfilBarbearia): Cadeira {
  const minutos = p.cadeiras * (p.horasDia / 100) * p.diasMes * 60 * (p.ocupacao / CEM);
  return { minutosProdutivos: Math.round(minutos), custoMinuto: minutos > 0 ? p.custosFixos / minutos : 0 };
}

export type Situacao = "saudavel" | "abaixo" | "prejuizo" | "sem_preco";

/** Para onde vai o dinheiro de um atendimento, num preço (centavos). */
export interface Partes { preco: number; cadeira: number; produtos: number; barbeiro: number; impostosTaxas: number; lucro: number }

export interface Calculo {
  minutos: number; // na cadeira: execução + limpeza
  custoCadeira: number;
  custoDireto: number;
  descontos: number; // pontos: comissão + taxa + imposto efetivo + margem, no preço sugerido
  sugerido: number | null; // null = as porcentagens não deixam espaço para o custo
  cobrado: number | null;
  partes: Partes | null; // no preço cobrado; sem ele, no sugerido
  lucro: number | null; // no preço cobrado
  margemReal: number | null; // pontos, no preço cobrado
  porMinuto: number | null; // centavos de lucro por minuto de cadeira, no preço cobrado
  equilibrio: number | null; // atendimentos no mês para pagar os custos fixos; null = nunca (não sobra nada)
  contribuicao: number | null; // o que sobra de cada atendimento para os custos fixos
  situacao: Situacao;
}

/** Comissão, imposto, taxa e lucro num preço (sem arredondar). */
function noPreco(p: PerfilBarbearia, s: ServicoBarbearia, custoDireto: number, preco: number) {
  const t = p.taxaCartao / CEM, a = p.imposto / CEM, c = s.comissao / CEM;
  const base = p.baseComissao === "liquido" ? Math.max(0, preco * (1 - t) - s.produtos) : preco;
  const comissao = c * base;
  const imposto = p.salaoParceiro && s.atende === "parceiro" ? a * (preco - comissao) : a * preco;
  const taxa = t * preco;
  const lucro = preco - comissao - imposto - taxa - custoDireto;
  const contribuicao = preco - comissao - imposto - taxa - (s.produtos + s.cortesia);
  return { comissao, imposto, taxa, lucro, contribuicao };
}

export function calcular(p: PerfilBarbearia, s: ServicoBarbearia): Calculo {
  const { custoMinuto } = cadeira(p);
  const minutos = s.execMin + s.limpezaMin;
  const custoCadeira = custoMinuto * minutos;
  const custoDireto = custoCadeira + s.produtos + s.cortesia;

  // O preço em que o lucro é a margem desejada: lucro(P) = m·P é linear em P.
  const t = p.taxaCartao / CEM, a = p.imposto / CEM, c = s.comissao / CEM, m = s.margem / CEM;
  const k1 = p.baseComissao === "liquido" ? 1 - t : 1; // comissão = c·(k1·P − k0)
  const k0 = p.baseComissao === "liquido" ? s.produtos : 0;
  const lei = p.salaoParceiro && s.atende === "parceiro";
  const impostoNoPreco = lei ? a * (1 - c * k1) : a;
  const denominador = 1 - c * k1 - impostoNoPreco - t - m;
  const numerador = custoDireto - c * k0 + (lei ? a * c * k0 : 0);
  const descontos = Math.round((1 - denominador) * CEM);
  const sugeridoBruto = denominador >= 1 - TETO_DESCONTOS / CEM && numerador > 0 ? numerador / denominador : null;
  const sugerido = sugeridoBruto === null ? null : Math.round(sugeridoBruto);

  const cobrado = s.precoCobrado;
  const alvo = cobrado ?? sugeridoBruto;
  let partes: Partes | null = null;
  if (alvo !== null) {
    const r = noPreco(p, s, custoDireto, alvo);
    partes = {
      preco: Math.round(alvo), cadeira: Math.round(custoCadeira), produtos: s.produtos + s.cortesia,
      barbeiro: Math.round(r.comissao), impostosTaxas: Math.round(r.imposto + r.taxa), lucro: Math.round(r.lucro),
    };
  }
  let lucro: number | null = null, margemReal: number | null = null, porMinuto: number | null = null;
  let equilibrio: number | null = null, contribuicao: number | null = null;
  let situacao: Situacao = "sem_preco";
  if (cobrado !== null) {
    const r = noPreco(p, s, custoDireto, cobrado);
    lucro = Math.round(r.lucro);
    margemReal = Math.round((r.lucro / cobrado) * CEM);
    porMinuto = minutos > 0 ? Math.round(r.lucro / minutos) : null;
    contribuicao = Math.round(r.contribuicao);
    equilibrio = r.contribuicao > 0 ? Math.ceil(p.custosFixos / r.contribuicao) : null;
    situacao = r.lucro < 0 ? "prejuizo" : margemReal < s.margem ? "abaixo" : "saudavel";
  }
  return {
    minutos, custoCadeira: Math.round(custoCadeira), custoDireto: Math.round(custoDireto), descontos,
    sugerido, cobrado, partes, lucro, margemReal, porMinuto, equilibrio, contribuicao, situacao,
  };
}

export interface Resumo {
  custoMinuto: number; // centavos por minuto, com fração
  minutosProdutivos: number;
  lucroMedioMinuto: number | null; // centavos por minuto, na média do cardápio com preço
  equilibrio: number | null; // atendimentos no mês, na média do cardápio com preço
  comPreco: number;
  abaixo: number; // no prejuízo ou abaixo da meta
}

export interface ItemDoPainel { id: number; servico: ServicoBarbearia; calculo: Calculo }

/** O cardápio do mais lucrativo por minuto de cadeira ao menos; os sem preço no fim, por nome. */
export function painel(p: PerfilBarbearia, servicos: { id: number; servico: ServicoBarbearia }[]): { perfil: PerfilBarbearia; cadeira: Cadeira; servicos: ItemDoPainel[]; resumo: Resumo } {
  const cad = cadeira(p);
  const itens = servicos.map((x) => ({ id: x.id, servico: x.servico, calculo: calcular(p, x.servico) }));
  itens.sort((x, y) => {
    const a = x.calculo.porMinuto, b = y.calculo.porMinuto;
    if (a === null && b === null) return x.servico.nome.localeCompare(y.servico.nome, "pt-BR");
    if (a === null) return 1;
    if (b === null) return -1;
    return b - a || x.servico.nome.localeCompare(y.servico.nome, "pt-BR");
  });
  const comPreco = itens.filter((i) => i.calculo.cobrado !== null);
  const media = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const lucroMedio = media(comPreco.map((i) => i.calculo.lucro! / Math.max(1, i.calculo.minutos)));
  const contribMedia = media(comPreco.map((i) => i.calculo.contribuicao!));
  return {
    perfil: p,
    cadeira: cad,
    servicos: itens,
    resumo: {
      custoMinuto: cad.custoMinuto, minutosProdutivos: cad.minutosProdutivos,
      lucroMedioMinuto: lucroMedio === null ? null : Math.round(lucroMedio),
      equilibrio: contribMedia !== null && contribMedia > 0 ? Math.ceil(p.custosFixos / contribMedia) : null,
      comPreco: comPreco.length,
      abaixo: comPreco.filter((i) => i.calculo.situacao === "prejuizo" || i.calculo.situacao === "abaixo").length,
    },
  };
}

// ── O kit da barbearia em 1 clique ──────────────────────────────────────
// Valores de exemplo para a barbearia ajustar: tempos, produtos e preços comuns.
const k = (nome: string, categoria: Categoria, execMin: number, limpezaMin: number, produtos: number, cortesia: number, comissao: number, margem: number, precoCobrado: number): ServicoBarbearia =>
  ({ nome, categoria, execMin, limpezaMin, produtos, cortesia, atende: "parceiro", comissao, margem, precoCobrado });
export const KIT: readonly ServicoBarbearia[] = [
  k("Corte social (máquina e tesoura)", "corte", 30, 5, 150, 90, 4500, 2000, 4000),
  k("Corte degradê / navalhado", "corte", 40, 5, 240, 90, 4500, 2000, 5000),
  k("Barboterapia com toalha quente", "barba", 30, 5, 320, 90, 4500, 2000, 4000),
  k("Sobrancelha na navalha", "acabamento", 10, 3, 60, 0, 4500, 2000, 1500),
  k("Acabamento / pezinho", "acabamento", 10, 3, 50, 0, 4500, 2000, 1500),
  k("Pigmentação", "quimica", 20, 5, 400, 0, 4500, 2000, 3000),
  k("Selagem masculina", "quimica", 60, 10, 1800, 90, 4000, 2000, 9000),
  k("Platinado", "quimica", 110, 10, 2450, 350, 4000, 2000, 15000),
  k("Combo corte + barba", "combo", 65, 5, 510, 350, 4500, 2000, 8200),
];

/** Do kit, os que a barbearia ainda não tem (pelo nome, sem diferença de maiúsculas). */
export function kitQueFalta(nomesQueJaTem: string[]): ServicoBarbearia[] {
  const tem = new Set(nomesQueJaTem.map((n) => n.trim().toLocaleLowerCase("pt-BR")));
  return KIT.filter((s) => !tem.has(s.nome.toLocaleLowerCase("pt-BR")));
}
