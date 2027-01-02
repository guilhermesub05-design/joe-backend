// ───────────────────────────────────────────────────────────
// melhorias-104 — os segmentos da aba Serviços (Produtos › Serviços).
//
// Pedido do dono da plataforma: Serviços tem vários segmentos — a Barbearia (pronta) e os que ele
// cria no botão "+ Novo segmento" (o Delivery, que ele ainda vai construir, e os outros). Segmento
// novo nasce em construção: só o Master Admin vê, até o módulo dele ficar pronto no JOE e ele
// liberar. Quem vê cada segmento é a lista de abas de cada categoria (Command Center › Categorias),
// a mesma em que já mora a Barbearia. Sem banco, para dar para testar.
// ───────────────────────────────────────────────────────────
import { ABAS_DE_SERVICOS, RAMOS, type ConfigDosRamos, type Ramo } from "./ramo-regras.ts";

/** Os segmentos que já têm módulo no JOE (a tela sabe abrir). A Barbearia vem com o JOE. */
export const MODULOS_PRONTOS: Readonly<Record<string, { nome: string; icone: string }>> = {
  barbearia: { nome: "Barbearia", icone: "fa-scissors" },
  restaurante: { nome: "Restaurantes & Impressão", icone: "fa-print" },
};
export const ehPronto = (codigo: string): boolean => Object.prototype.hasOwnProperty.call(MODULOS_PRONTOS, codigo);

/** Os ícones que o botão oferece (Font Awesome 6, sólidos). */
export const ICONES_DE_SEGMENTO = [
  "fa-motorcycle", "fa-utensils", "fa-burger", "fa-pizza-slice", "fa-mug-hot", "fa-store", "fa-shirt", "fa-spa",
  "fa-paw", "fa-car", "fa-dumbbell", "fa-tooth", "fa-stethoscope", "fa-graduation-cap", "fa-house", "fa-broom",
  "fa-screwdriver-wrench", "fa-camera", "fa-music", "fa-bell-concierge",
] as const;
const ICONE_PADRAO = "fa-bell-concierge";

export const MAX_SEGMENTOS = 20;
export const MAX_NOME = 40;
export const MAX_DESCRICAO = 200;
/** Os códigos que não viram segmento: as abas da página Produtos e as palavras da própria tela. */
const RESERVADOS: ReadonlySet<string> = new Set<string>([...ABAS_DE_SERVICOS, "obras", "servicos", "todas", "todos", "novo"]);

export interface Segmento {
  codigo: string;
  nome: string;
  icone: string;
  /** O que ele vai fazer (só o Master Admin vê). */
  descricao: string;
  /** O Master Admin liberou para os clientes (só vale com o módulo pronto). */
  liberado: boolean;
  criadoEm: string;
  criadoPor: string;
}

/** "Delivery de Açaí" → "delivery-de-acai". */
export function codigoDoNome(nome: string): string {
  return String(nome ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 30).replace(/-+$/, "");
}
const limparNome = (v: unknown): string => String(v ?? "").replace(/\s+/g, " ").trim();
const codigoValido = (c: string): boolean => /^[a-z0-9][a-z0-9-]{0,29}$/.test(c) && /[a-z]/.test(c) && !RESERVADOS.has(c);

/** O que está guardado. Tolerante: o que não presta fica de fora, sem derrubar o resto. */
export function lerSegmentosGuardados(v: unknown): Segmento[] {
  if (!Array.isArray(v)) return [];
  const vistos = new Set<string>();
  const lista: Segmento[] = [];
  for (const b of v) {
    if (!b || typeof b !== "object") continue;
    const o = b as Record<string, unknown>;
    const codigo = String(o.codigo ?? "");
    const nome = limparNome(o.nome);
    if (!codigoValido(codigo) || vistos.has(codigo) || !nome) continue;
    vistos.add(codigo);
    lista.push({
      codigo,
      nome: nome.slice(0, MAX_NOME),
      icone: (ICONES_DE_SEGMENTO as readonly string[]).includes(String(o.icone)) ? String(o.icone) : ICONE_PADRAO,
      descricao: String(o.descricao ?? "").trim().slice(0, MAX_DESCRICAO),
      liberado: o.liberado === true,
      criadoEm: String(o.criadoEm ?? ""),
      criadoPor: String(o.criadoPor ?? ""),
    });
  }
  return lista;
}

export interface PedidoDeSegmento { nome: string; icone: string; descricao: string; ramos: string[] }

/** O formulário do segmento. `codigoAtual`: editando (o código não muda, mesmo trocando o nome). */
export function lerPedidoDeSegmento(
  v: unknown, existentes: readonly Segmento[], codigoAtual: string | null = null, ramos: readonly Ramo[] = RAMOS,
): { ok: true; codigo: string; valor: PedidoDeSegmento } | { ok: false; erro: string } {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const nome = limparNome(o.nome);
  if (nome.length < 2) return { ok: false, erro: "Dê um nome ao segmento (pelo menos 2 letras)." };
  if (nome.length > MAX_NOME) return { ok: false, erro: `O nome vai até ${MAX_NOME} letras.` };
  const doNome = codigoDoNome(nome);
  if (!/[a-z]/.test(doNome)) return { ok: false, erro: "O nome precisa ter letras." };
  if (RESERVADOS.has(doNome)) return { ok: false, erro: "Esse nome já é usado no JOE. Escolha outro." };
  if (existentes.some((s) => s.codigo !== codigoAtual && (s.codigo === doNome || codigoDoNome(s.nome) === doNome))) {
    return { ok: false, erro: "Já existe um segmento com esse nome." };
  }
  if (codigoAtual === null && existentes.length >= MAX_SEGMENTOS) return { ok: false, erro: `Dá para ter até ${MAX_SEGMENTOS} segmentos novos.` };
  const icone = String(o.icone ?? "");
  if (!(ICONES_DE_SEGMENTO as readonly string[]).includes(icone)) return { ok: false, erro: "Escolha o ícone na lista." };
  const descricao = String(o.descricao ?? "").trim();
  if (descricao.length > MAX_DESCRICAO) return { ok: false, erro: `A descrição vai até ${MAX_DESCRICAO} letras.` };
  const pedidas = Array.isArray(o.ramos) ? [...new Set(o.ramos.map(String))] : [];
  if (pedidas.some((c) => !ramos.some((r) => r.codigo === c))) return { ok: false, erro: "Escolha as categorias na lista." };
  return {
    ok: true,
    codigo: codigoAtual ?? doNome,
    valor: { nome, icone, descricao, ramos: ramos.filter((r) => pedidas.includes(r.codigo)).map((r) => r.codigo) },
  };
}

export interface SegmentoTela {
  codigo: string; nome: string; icone: string; descricao: string;
  /** O módulo existe no JOE (a tela sabe abrir). */
  pronto: boolean;
  /** Os clientes das categorias marcadas veem. */
  liberado: boolean;
  /** Vem com o JOE (a Barbearia): não se edita nem se apaga aqui. */
  fixo: boolean;
}

/** Todos os segmentos: os que vêm com o JOE primeiro, depois os criados no botão (na ordem de criação). */
export function segmentosDaTela(guardados: readonly Segmento[]): SegmentoTela[] {
  const fixos = Object.entries(MODULOS_PRONTOS).filter(([c]) => !guardados.some((s) => s.codigo === c))
    .map(([codigo, m]) => ({ codigo, nome: m.nome, icone: m.icone, descricao: "", pronto: true, liberado: true, fixo: true }));
  return [
    ...fixos,
    ...guardados.map((s) => ({
      codigo: s.codigo, nome: s.nome, icone: s.icone, descricao: s.descricao,
      pronto: ehPronto(s.codigo), liberado: ehPronto(s.codigo) && s.liberado, fixo: false,
    })),
  ];
}

/**
 * Os segmentos que a pessoa vê em Serviços. Na plataforma (o Master Admin): todos, os em construção também.
 * Na empresa: os prontos e liberados que estão nas abas da categoria dela (sem categoria, todos os liberados).
 */
export function segmentosQueVe(todos: readonly SegmentoTela[], ramo: { servicos: readonly string[] } | null, plataforma: boolean): SegmentoTela[] {
  if (plataforma) return todos.map((s) => ({ ...s }));
  return todos.filter((s) => s.pronto && s.liberado && (!ramo || ramo.servicos.includes(s.codigo))).map((s) => ({ ...s, descricao: "" }));
}

/** As categorias que veem o segmento (o código está na lista de abas delas). */
export const categoriasDoSegmento = (ramos: readonly Ramo[], codigo: string): string[] =>
  ramos.filter((r) => r.servicos.includes(codigo)).map((r) => r.codigo);

/** O que fica gravado nas categorias com o segmento só nas escolhidas (mexe só nas que mudam). */
export function configComSegmento(config: ConfigDosRamos, emVigor: readonly Ramo[], codigo: string, escolhidas: readonly string[]): ConfigDosRamos {
  const nova: ConfigDosRamos = { ...config };
  for (const r of emVigor) {
    const tem = r.servicos.includes(codigo), quer = escolhidas.includes(r.codigo);
    if (tem === quer) continue;
    nova[r.codigo] = { ve: [...r.ve], servicos: quer ? [...r.servicos, codigo] : r.servicos.filter((x) => x !== codigo) };
  }
  return nova;
}

/** Apagar o segmento: ele sai da lista de abas de todas as categorias gravadas. */
export function configSemSegmento(config: ConfigDosRamos, codigo: string): ConfigDosRamos {
  return Object.fromEntries(Object.entries(config).map(([c, v]) => [c, { ve: [...v.ve], servicos: v.servicos.filter((x) => x !== codigo) }]));
}
