// O JOE edita o card do Kanban: as regras puras (sem banco) — o que muda, o texto do histórico e se dá para desfazer.

/** Os campos do negócio que o JOE edita (e o Desfazer devolve). */
export const CAMPOS_EDITAVEIS = ["empresa", "nome", "valor", "listId", "sellerId", "prioridade", "etiquetas",
  "telefone", "email", "decisor", "segmento", "origem", "obs"] as const;
export type Campo = (typeof CAMPOS_EDITAVEIS)[number];
export type Estado = Partial<Record<Campo, unknown>>;

export const PRIORIDADES = ["baixa", "media", "alta"] as const;
export const NOME_DO_CAMPO: Record<Campo, string> = {
  empresa: "Empresa", nome: "Contato", valor: "Valor", listId: "Etapa", sellerId: "Dono", prioridade: "Prioridade",
  etiquetas: "Etiquetas", telefone: "Telefone", email: "E-mail", decisor: "Decisor", segmento: "Segmento", origem: "Origem", obs: "Observações",
};

/** Normaliza para comparar: número do valor, lista de etiquetas ordenada, texto vazio = nulo. */
export function normal(campo: Campo, v: unknown): unknown {
  if (v === undefined || v === null || v === "") return null;
  if (campo === "valor") return Math.round(Number(v) * 100) / 100;
  if (campo === "listId" || campo === "sellerId") return Number(v);
  if (campo === "etiquetas") {
    const l = (Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean);
    return l.length ? [...new Set(l)].sort((a, b) => a.localeCompare(b)) : null;
  }
  return String(v);
}
export const iguais = (campo: Campo, a: unknown, b: unknown) => JSON.stringify(normal(campo, a)) === JSON.stringify(normal(campo, b));

/** Só o que de fato muda: { antes, depois } com os campos alterados. */
export function diferenca(atual: Estado, desejado: Estado): { antes: Estado; depois: Estado } {
  const antes: Estado = {}, depois: Estado = {};
  for (const c of CAMPOS_EDITAVEIS) {
    if (!(c in desejado)) continue;
    if (iguais(c, atual[c], desejado[c])) continue;
    antes[c] = normal(c, atual[c]); depois[c] = normal(c, desejado[c]);
  }
  return { antes, depois };
}

/** As etiquetas depois de acrescentar e tirar (sem diferenciar maiúscula ao tirar). */
export function novasEtiquetas(atuais: unknown, acrescentar: unknown, tirar: unknown): string[] {
  const lista = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean);
  const fora = new Set(lista(tirar).map((x) => x.toLowerCase()));
  const base = lista(atuais).filter((x) => !fora.has(x.toLowerCase()));
  for (const e of lista(acrescentar)) if (!base.some((x) => x.toLowerCase() === e.toLowerCase())) base.push(e);
  return base.slice(0, 12);
}

/** O Desfazer só vale se ninguém mexeu depois nesses campos: devolve os que mudaram desde a edição. */
export function mexidosDepois(atual: Estado, depois: Estado): Campo[] {
  return (Object.keys(depois) as Campo[]).filter((c) => !iguais(c, atual[c], depois[c]));
}

const brl = (n: unknown) => "R$ " + Number(n ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** O texto de uma mudança, com os nomes (etapa e dono vêm traduzidos em `nomes`). */
export function textoDaMudanca(antes: Estado, depois: Estado, nomes: { listas?: Record<number, string>; vendedores?: Record<number, string> } = {}): string {
  const mostrar = (c: Campo, v: unknown) => {
    if (v === null || v === undefined) return "—";
    if (c === "valor") return brl(v);
    if (c === "listId") return nomes.listas?.[Number(v)] ?? `#${v}`;
    if (c === "sellerId") return nomes.vendedores?.[Number(v)] ?? `#${v}`;
    if (c === "etiquetas") return (v as string[]).join(", ");
    return String(v).slice(0, 60);
  };
  return (Object.keys(depois) as Campo[]).map((c) => `${NOME_DO_CAMPO[c]}: ${mostrar(c, antes[c])} → ${mostrar(c, depois[c])}`).join("; ");
}
