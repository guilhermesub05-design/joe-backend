// ───────────────────────────────────────────────────────────
// O que cada plano abre, no servidor (issue #9) — as regras puras.
//
//   • a oferta de upgrade que acompanha todo bloqueio: o plano fechado acima
//     que tem a funcionalidade (com o preço) ou, no Personalizado, o módulo que
//     falta (com o preço do módulo);
//   • o modo leitura dos módulos que saíram do plano: o dado continua
//     visível (GET), só não se usa (decisão de 26/12/2026);
//   • o que um pacote dá (funcionalidades, usuários, conversas de IA) e, numa
//     troca, o que se ganha e o que se perde: subir só vale depois do
//     pagamento; descer é na hora, com o aviso do que some;
//   • a mudança pendente que o pagamento confirma.
// Sem banco: testado em milissegundos.
// ───────────────────────────────────────────────────────────
import { PLANOS, NOME_PLANO, RECURSOS, planosDoRecurso, cotasEfetivasPorPlano, type Matriz, type Plano, type Recurso } from "./plano-regras.ts";
import {
  PRECO_MENSAL, PRECO_VENDEDOR_AVULSO, VENDEDORES_DO_PERSONALIZADO, catalogoDosModulos, recursosDosModulos, PAGA,
  type Modulos, type PlanoPago, type Ciclo,
} from "./cobranca-regras.ts";
import { tokensPorPlano, TOKENS_POR_CONVERSA, CONVERSAS_DO_PERSONALIZADO } from "./ia-carteira-regras.ts";

// ── A oferta de upgrade ───────────────────────────────────────────────────
export type Oferta =
  | { tipo: "plano"; plano: Plano; nome: string; preco: number | null }
  | { tipo: "modulo"; modulo: string; nome: string; preco: number }
  | null;

/**
 * Personalizado: o módulo do catálogo que libera o recurso. Plano fechado: o
 * primeiro plano à venda acima do atual que o tem (Essential, Pro, Scale).
 */
export function ofertaDeUpgrade(o: { plano: Plano; recurso: Recurso; matriz?: Matriz; personalizado?: boolean }): Oferta {
  if (o.personalizado) {
    for (const [k, def] of Object.entries(catalogoDosModulos())) {
      if (def.preco != null && def.preco > 0 && (def.recursos ?? []).includes(o.recurso)) return { tipo: "modulo", modulo: k, nome: def.nome, preco: def.preco };
    }
  }
  const tem = planosDoRecurso(o.recurso, o.matriz);
  const acima = PLANOS.slice(PLANOS.indexOf(o.plano) + 1).filter((p) => p !== "standard");
  const p = acima.find((x) => tem.includes(x));
  return p ? { tipo: "plano", plano: p, nome: NOME_PLANO[p], preco: PRECO_MENSAL[p as PlanoPago] ?? null } : null;
}

/** A frase do bloqueio, com o caminho: "Analytics BI faz parte do plano Pro (R$ 697/mês)." */
export function fraseDoBloqueio(recurso: Recurso, oferta: Oferta): string {
  const nome = RECURSOS[recurso]?.nome ?? recurso;
  if (!oferta) return `${nome} não faz parte do plano da sua empresa.`;
  const preco = (v: number | null) => (v == null ? "" : ` (R$ ${v.toLocaleString("pt-BR")}/mês)`);
  return oferta.tipo === "modulo"
    ? `${nome} não está no seu Personalizado: acrescente o módulo ${oferta.nome}${preco(oferta.preco)} em Planos.`
    : `${nome} faz parte do plano ${oferta.nome}${preco(oferta.preco)}. Faça o upgrade em Planos.`;
}

// ── A oferta quando uma cota acaba ────────────────────────────────────────
export type Cota = "usuarios" | "vendedores" | "propostas" | "reunioes";
export type OfertaDeCota =
  | { tipo: "plano"; plano: Plano; nome: string; preco: number | null; limite: number | null }
  | { tipo: "extra"; nome: string; preco: number }
  | null;

/**
 * Personalizado sem lugar para mais gente: o usuário extra (R$ 39). Plano
 * fechado: o primeiro plano à venda acima com mais (ou sem limite).
 */
export function ofertaDeCota(o: { plano: Plano; cota: Cota; matriz?: Matriz; personalizado?: boolean }): OfertaDeCota {
  if (o.personalizado && (o.cota === "usuarios" || o.cota === "vendedores")) return { tipo: "extra", nome: "usuário extra", preco: PRECO_VENDEDOR_AVULSO };
  const cotas = cotasEfetivasPorPlano(o.matriz);
  const agora = cotas[o.plano]?.[o.cota] ?? null;
  if (agora === null) return null;
  const acima = PLANOS.slice(PLANOS.indexOf(o.plano) + 1).filter((p) => p !== "standard");
  const p = acima.find((x) => { const l = cotas[x]?.[o.cota]; return l === null || (l ?? 0) > agora; });
  return p ? { tipo: "plano", plano: p, nome: NOME_PLANO[p], preco: PRECO_MENSAL[p as PlanoPago] ?? null, limite: cotas[p]?.[o.cota] ?? null } : null;
}

/** O complemento da frase: o caminho para continuar. */
export function caminhoDaCota(oferta: OfertaDeCota): string {
  if (!oferta) return " Fale com a equipe do JOE para ampliar.";
  if (oferta.tipo === "extra") return ` Acrescente ${oferta.nome} (R$ ${oferta.preco.toLocaleString("pt-BR")}/mês cada) em Planos.`;
  return ` No plano ${oferta.nome}${oferta.preco != null ? ` (R$ ${oferta.preco.toLocaleString("pt-BR")}/mês)` : ""} ${oferta.limite === null ? "não há limite" : `vai até ${oferta.limite}`}: faça o upgrade em Planos.`;
}

// ── O modo leitura dos módulos que saíram do plano ───────────────────────
/** Ler o dado é livre; criar, mudar e apagar pedem o módulo. */
export function soLeitura(metodo: string): boolean {
  const m = String(metodo || "").toUpperCase();
  return m === "GET" || m === "HEAD" || m === "OPTIONS";
}

// ── O que um pacote dá ────────────────────────────────────────────────────
export type PacoteDaTroca = { plano: string; modulos?: Modulos | null; avulsos?: number };
export type Direitos = { recursos: Set<string>; usuarios: number | null; conversas: number };

export function direitosDoPacote(p: PacoteDaTroca, matriz?: Matriz): Direitos {
  const cotas = cotasEfetivasPorPlano(matriz);
  const tokens = tokensPorPlano();
  if (p.plano === "personalizado") {
    const doGratuito = (Object.keys(RECURSOS) as Recurso[]).filter((r) => planosDoRecurso(r, matriz).includes("free"));
    return {
      recursos: new Set([...doGratuito, ...recursosDosModulos(p.modulos ?? {})]),
      usuarios: VENDEDORES_DO_PERSONALIZADO + Math.max(0, Math.trunc(p.avulsos ?? 0)),
      conversas: CONVERSAS_DO_PERSONALIZADO,
    };
  }
  const plano = p.plano as Plano;
  return {
    recursos: new Set((Object.keys(RECURSOS) as Recurso[]).filter((r) => planosDoRecurso(r, matriz).includes(plano))),
    usuarios: cotas[plano]?.usuarios ?? null,
    conversas: Math.floor((tokens[plano] ?? 0) / TOKENS_POR_CONVERSA),
  };
}

export type Troca = {
  /** Ganha alguma coisa (funcionalidade, usuários, conversas): só vale depois de pago. */
  sobe: boolean;
  ganha: string[];
  perde: string[];
  usuarios: { de: number | null; para: number | null };
  conversas: { de: number; para: number };
};

const mais = (a: number | null, b: number | null) => (b === null ? a !== null : a !== null && b > a);

export function trocaDePacote(de: PacoteDaTroca, para: PacoteDaTroca, matriz?: Matriz): Troca {
  const a = direitosDoPacote(de, matriz), b = direitosDoPacote(para, matriz);
  const nome = (r: string) => RECURSOS[r as Recurso]?.nome ?? r;
  const ganha = [...b.recursos].filter((r) => !a.recursos.has(r)).map(nome);
  const perde = [...a.recursos].filter((r) => !b.recursos.has(r)).map(nome);
  const sobe = ganha.length > 0 || mais(a.usuarios, b.usuarios) || b.conversas > a.conversas;
  return { sobe, ganha, perde, usuarios: { de: a.usuarios, para: b.usuarios }, conversas: { de: a.conversas, para: b.conversas } };
}

/** O aviso antes de confirmar o rebaixamento: o que some na hora. Nada some: null. */
export function avisoDoRebaixamento(t: Troca): string | null {
  const partes: string[] = [];
  if (t.perde.length) partes.push(`deixa de usar ${t.perde.join(", ")} (os dados ficam guardados, só para ler)`);
  if (t.conversas.para < t.conversas.de) partes.push(`a franquia de IA cai de ${t.conversas.de.toLocaleString("pt-BR")} para ${t.conversas.para.toLocaleString("pt-BR")} conversas por mês`);
  if (t.usuarios.de !== t.usuarios.para && (t.usuarios.de === null || (t.usuarios.para !== null && t.usuarios.para < t.usuarios.de))) {
    partes.push(`o limite cai para ${t.usuarios.para} usuários (quem já está continua; só não entra gente nova acima disso)`);
  }
  return partes.length ? `Ao confirmar, na hora: ${partes.join("; ")}.` : null;
}

// ── A mudança pendente ────────────────────────────────────────────────────
export type Pendente = { plano: string; ciclo: Ciclo; avulsos: number; modulos: Modulos | null; valor: number; em: string };
type Cobranca = { status: string; value: number; paymentDate?: string | null; clientPaymentDate?: string | null; dueDate: string; deleted?: boolean };

/**
 * A subida foi paga? Uma cobrança paga, com o valor novo (ou mais), paga no dia
 * do pedido ou depois. Antes disso, o acesso segue o pacote de antes.
 */
export function pendenteFoiPago(p: Pendente | null | undefined, cobrancas: readonly Cobranca[]): boolean {
  if (!p) return false;
  const dia = String(p.em).slice(0, 10);
  return cobrancas.some((c) => !c.deleted && PAGA.has(c.status) && c.value + 0.005 >= p.valor
    && String(c.paymentDate ?? c.clientPaymentDate ?? c.dueDate).slice(0, 10) >= dia);
}

export function lerPendente(v: unknown): Pendente | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.plano !== "string" || typeof o.valor !== "number" || typeof o.em !== "string") return null;
  return {
    plano: o.plano, ciclo: o.ciclo === "anual" ? "anual" : "mensal", avulsos: Math.max(0, Math.trunc(Number(o.avulsos) || 0)),
    modulos: o.modulos && typeof o.modulos === "object" ? (o.modulos as Modulos) : null, valor: o.valor, em: o.em,
  };
}
