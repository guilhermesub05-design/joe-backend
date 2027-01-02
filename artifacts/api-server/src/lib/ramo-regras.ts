// ───────────────────────────────────────────────────────────
// O ramo (a categoria) da empresa. Sem banco, para dar para testar.
//
// melhorias-99: o ramo sai do CNAE principal do CNPJ (a Receita) e decide o que
// aparece no MENU. melhorias-100 (pedido do dono da plataforma): cada categoria vê
// SÓ as funcionalidades dela — a lista é do que ela VÊ (o resto some do menu, sem
// cadeado), quem escolhe a categoria de cada empresa e o que cada categoria vê é o
// Master Admin no Command Center, e o cadastro já entra na categoria do CNAE (sem
// CNAE que bata, "Comércio e serviços em geral"). O cliente não troca a categoria.
//
// Quem libera o uso continua sendo o plano (lib/plano-regras.ts): a categoria só
// tira do menu o que não é do ramo. Sem categoria (null) = todas as funcionalidades,
// como as empresas de antes da 99, até o Master Admin escolher a delas.
// ───────────────────────────────────────────────────────────
import { RECURSOS, type Recurso } from "./plano-regras.ts";

/**
 * As abas da página Produtos que a categoria vê. melhorias-103: a página se separa por segmento —
 * Produtos (o catálogo e a precificação), Obras (o preço por m² e o orçamento por cliente) e
 * Serviços (a barbearia). O nome continua "servicos" no banco e na tela (é a mesma lista).
 */
export const ABAS_DE_SERVICOS = ["produtos", "preco", "orcamento", "barbearia", "restaurante"] as const;
export type AbaDeServicos = (typeof ABAS_DE_SERVICOS)[number];
export const NOME_DA_ABA: Record<AbaDeServicos, string> = {
  produtos: "Produtos (catálogo e precificação)", preco: "Obras › Preço por m²", orcamento: "Obras › Orçamento por cliente", barbearia: "Serviços › Barbearia", restaurante: "Serviços › Restaurantes & Impressão",
};

/** O que toda categoria vê (não dá para tirar): a casa de quem usa o JOE. */
export const SEMPRE: readonly Recurso[] = ["kanban", "dashboard", "contatos", "agenda", "team", "suporte"];
const ehSempre = (r: string) => (SEMPRE as readonly string[]).includes(r);
/** As funcionalidades que a categoria liga e desliga (todas menos as de sempre). */
export const DA_CATEGORIA = (Object.keys(RECURSOS) as Recurso[]).filter((r) => !ehSempre(r));

export interface Ramo {
  codigo: string;
  nome: string;
  /** O ícone do Font Awesome (sem o "fa-solid"). */
  icone: string;
  /** Os começos de CNAE (só dígitos) que caem nesta categoria. */
  cnaes: string[];
  /** O que a categoria VÊ além das de sempre (as chaves de RECURSOS). */
  ve: Recurso[];
  /** As abas da página Produtos que aparecem (Produtos, Obras e Serviços) e, desde a 104, os segmentos de Serviços criados no botão. */
  servicos: string[];
}

export const RAMO_GERAL = "geral";

/** As categorias com o que cada uma vê (o padrão; o Command Center muda). */
export const RAMOS: readonly Ramo[] = [
  {
    codigo: "beleza", nome: "Barbearia, salão e estética", icone: "fa-scissors", cnaes: ["9602"],
    ve: ["caixa", "whatsapp", "b2bai", "ranking", "produtos", "chat", "funil", "financeiro", "governanca", "marca_propria"],
    servicos: ["barbearia"],
  },
  {
    codigo: "vendas_externas", nome: "Distribuidora, atacado e vendas externas", icone: "fa-truck-fast", cnaes: ["45", "46"],
    ve: ["caixa", "whatsapp", "contratos", "analytics_bi", "b2bai", "ranking", "copilot", "produtos", "chat", "funil", "propostas", "integracoes", "financeiro", "governanca", "prospeccao", "marca_propria"],
    servicos: ["produtos"],
  },
  {
    codigo: "sob_medida", nome: "Marcenaria, esquadrias, gráficas e serviços por m²", icone: "fa-ruler-combined", cnaes: ["16", "18", "25", "31", "43"],
    ve: ["caixa", "whatsapp", "contratos", "analytics_bi", "b2bai", "ranking", "produtos", "chat", "funil", "propostas", "integracoes", "financeiro", "governanca", "prospeccao", "marca_propria"],
    servicos: ["produtos", "preco", "orcamento"],
  },
  {
    codigo: "alimentacao", nome: "Restaurante, delivery, empório e varejo", icone: "fa-utensils", cnaes: ["10", "47", "56"],
    ve: ["caixa", "whatsapp", "b2bai", "ranking", "produtos", "chat", "funil", "integracoes", "financeiro", "governanca", "marketing", "marca_propria"],
    servicos: ["produtos", "restaurante"],
  },
  {
    codigo: "b2b", nome: "Agência, consultoria, eventos e tecnologia", icone: "fa-building", cnaes: ["62", "63", "70", "73", "74", "82"],
    ve: ["caixa", "whatsapp", "contratos", "analytics_bi", "b2bai", "ranking", "copilot", "copilot_vivo", "produtos", "chat", "funil", "propostas", "integracoes", "financeiro", "governanca", "marketing", "cs", "carteira", "marca_propria"],
    servicos: ["produtos"],
  },
  {
    codigo: RAMO_GERAL, nome: "Comércio e serviços em geral", icone: "fa-store", cnaes: [],
    ve: ["caixa", "whatsapp", "b2bai", "ranking", "produtos", "chat", "funil", "propostas", "financeiro", "governanca", "marca_propria"],
    servicos: ["produtos", "preco", "orcamento"],
  },
];

export const ramoDoCodigo = (codigo: unknown, ramos: readonly Ramo[] = RAMOS): Ramo | null =>
  (typeof codigo === "string" && ramos.find((r) => r.codigo === codigo)) || null;

/** O CNAE principal (7 dígitos) da ficha da Receita, ou null. */
export function cnaeDaFicha(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length === 7 ? d : null;
}

/** "9602501" → "9602-5/01". */
export const formatarCnae = (c: string): string => (/^\d{7}$/.test(c) ? `${c.slice(0, 4)}-${c.slice(4, 5)}/${c.slice(5)}` : c);

/** A categoria do CNAE: o começo mais longo que bate. Nenhum = null. */
export function ramoPeloCnae(cnae: string | null | undefined, ramos: readonly Ramo[] = RAMOS): Ramo | null {
  const c = cnaeDaFicha(cnae);
  if (!c) return null;
  let achou: Ramo | null = null, tamanho = 0;
  for (const r of ramos) for (const p of r.cnaes) {
    if (p && c.startsWith(p) && p.length > tamanho) { achou = r; tamanho = p.length; }
  }
  return achou;
}

/** A categoria do cadastro: a do CNAE; sem CNAE (ou sem um que bata), a geral. Nunca "todas". */
export const ramoDoCadastro = (cnae: string | null | undefined, ramos: readonly Ramo[] = RAMOS): string =>
  ramoPeloCnae(cnae, ramos)?.codigo ?? RAMO_GERAL;

/** O que o Command Center manda para uma empresa: "" / null / "todas" = todas as funcionalidades; um código da lista; o resto não vale. */
export function lerRamo(v: unknown, ramos: readonly Ramo[] = RAMOS): { ok: true; valor: string | null } | { ok: false; erro: string } {
  if (v === null || v === undefined || v === "" || v === "todas" || v === "todos") return { ok: true, valor: null };
  const r = ramoDoCodigo(v, ramos);
  return r ? { ok: true, valor: r.codigo } : { ok: false, erro: "Escolha a categoria na lista." };
}

// ── O que o Command Center grava: o que cada categoria vê ────────────────
export type ConfigDosRamos = Record<string, { ve: Recurso[]; servicos: string[] }>;

/**
 * Lê o que veio da tela (ou do banco): só categorias, funcionalidades e abas que existem. melhorias-104: `extras` são
 * os segmentos de Serviços criados no botão (também viram abas da categoria); `tolerante` (o que veio do banco) deixa
 * de fora a aba que não existe mais (um segmento apagado) sem derrubar a categoria.
 */
export function lerConfigDosRamos(v: unknown, opcoes: { extras?: readonly string[]; tolerante?: boolean } = {}): { config: ConfigDosRamos; erros: string[] } {
  const validas: string[] = [...ABAS_DE_SERVICOS, ...(opcoes.extras ?? []).filter((x) => !(ABAS_DE_SERVICOS as readonly string[]).includes(x))];
  const config: ConfigDosRamos = {};
  const erros: string[] = [];
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  for (const [codigo, bruto] of Object.entries(o)) {
    const r = ramoDoCodigo(codigo);
    if (!r) { erros.push(`a categoria "${codigo}" não existe`); continue; }
    const b = bruto && typeof bruto === "object" ? (bruto as Record<string, unknown>) : {};
    if (!Array.isArray(b.ve) || !Array.isArray(b.servicos)) { erros.push(`${r.nome}: faltou a lista do que ela vê`); continue; }
    const ve = [...new Set(b.ve.map(String))];
    const fora = ve.filter((x) => !(DA_CATEGORIA as string[]).includes(x));
    if (fora.length) { erros.push(`${r.nome}: "${fora[0]}" não é uma funcionalidade que a categoria liga e desliga`); continue; }
    const servicos = [...new Set(b.servicos.map(String))];
    const abaFora = servicos.find((x) => !validas.includes(x));
    if (abaFora && !opcoes.tolerante) { erros.push(`${r.nome}: a aba "${abaFora}" não existe em Produtos`); continue; }
    // Na ordem do catálogo, para a comparação e a auditoria ficarem estáveis.
    config[codigo] = {
      ve: DA_CATEGORIA.filter((x) => ve.includes(x)),
      servicos: validas.filter((x) => servicos.includes(x)),
    };
  }
  return { config, erros };
}

/** melhorias-103: a marca do que foi gravado já com a aba Produtos na lista. */
export const VERSAO_DAS_ABAS = 2;
/**
 * O que estava gravado antes da 103 não tinha a aba Produtos (o catálogo aparecia para todas):
 * na leitura do banco, essas categorias continuam vendo o catálogo.
 */
export function migrarConfigGuardada(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([codigo, bruto]) => {
    const b = bruto && typeof bruto === "object" ? (bruto as Record<string, unknown>) : null;
    if (!b || b.versao === VERSAO_DAS_ABAS || !Array.isArray(b.servicos)) return [codigo, bruto];
    return [codigo, { ...b, servicos: b.servicos.includes("produtos") ? b.servicos : ["produtos", ...b.servicos] }];
  }));
}

/** As categorias em vigor: o padrão do código com o que o Command Center gravou por cima. */
export function ramosComConfig(config: ConfigDosRamos | null | undefined): Ramo[] {
  return RAMOS.map((r) => {
    const c = config?.[r.codigo];
    return c ? { ...r, ve: [...c.ve], servicos: [...c.servicos] } : { ...r, ve: [...r.ve], servicos: [...r.servicos] };
  });
}

/** A categoria como a tela usa: o que sai do menu e as abas da página Produtos. */
export function ramoParaTela(r: Ramo | null): { codigo: string; nome: string; icone: string; esconde: Recurso[]; servicos: string[] } | null {
  if (!r) return null;
  return { codigo: r.codigo, nome: r.nome, icone: r.icone, esconde: DA_CATEGORIA.filter((x) => !r.ve.includes(x)), servicos: [...r.servicos] };
}

/** A lista para o Command Center (e para o cadastro mostrar o nome). */
export const listaDeRamos = (ramos: readonly Ramo[] = RAMOS) => ramos.map((r) => ({ codigo: r.codigo, nome: r.nome, icone: r.icone }));
