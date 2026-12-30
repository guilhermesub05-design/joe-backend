// ─────────────────────────────────────────────────────────────────────────────
// A cópia do estado do WhatsApp nos processos que não são o dono (regras puras)
//
// Antes, cada processo relia a tabela whatsapp_estado INTEIRA a cada 2 s, com o
// QR code junto (texto grande). Eram ~190 MB por dia de tráfego do banco, e foi
// isso que passou a cota do Supabase (dez/2026). Agora a cópia é incremental:
//   · a cada 2 s, só as linhas que mudaram desde a última leitura (a "marca" é o
//     maior atualizado_em já visto) — quase sempre nenhuma;
//   · o QR só vem quando o status é "qr" (fora disso ele não é mostrado);
//   · de 5 em 5 minutos, uma leitura completa (sem a marca), por garantia.
// A idade do estado (o QR que expirou) é calculada na hora de usar, não na de ler.
// ─────────────────────────────────────────────────────────────────────────────

/** Uma linha como vem do banco (a cópia guarda a linha crua). */
export type LinhaDoEstado = {
  empresa_id: number | string;
  status: string;
  qr: string | null;
  numero: string | null;
  nome: string | null;
  erro: string | null;
  atualizado_em: string | Date;
  /** atualizado_em em texto, como o Postgres escreve (volta para ele sem perder os microssegundos). */
  marca: string;
  /** atualizado_em em microssegundos desde 1970 (para achar o maior aqui). */
  micro: string | number;
};

export const RELER_TUDO_A_CADA_MS = 5 * 60_000;

/** A leitura: $1 = grupo, $2 = a marca (null lê tudo). O QR só vem com status "qr". */
export const SQL_COPIA = `SELECT "empresa_id", "status", CASE WHEN "status" = 'qr' THEN "qr" END AS "qr", "numero", "nome", "erro",
  "atualizado_em", "atualizado_em"::text AS "marca",
  (extract(epoch FROM "atualizado_em") * 1000000)::bigint AS "micro"
  FROM "whatsapp_estado" WHERE "grupo" = $1 AND ($2::timestamptz IS NULL OR "atualizado_em" > $2::timestamptz)`;

/** Ler tudo de novo? Na primeira vez, sem marca, ou passados 5 minutos da última leitura completa. */
export function lerTudo(marca: string | null, ultimaCompletaEm: number, agora: number): boolean {
  return marca === null || agora - ultimaCompletaEm >= RELER_TUDO_A_CADA_MS;
}

/**
 * Junta as linhas lidas na cópia. Leitura completa: a cópia passa a ser exatamente as linhas lidas.
 * Incremental: só troca as que vieram. A marca nova é a maior entre a antiga e as lidas.
 */
export function juntarCopia(
  atual: ReadonlyMap<number, LinhaDoEstado>, linhas: readonly LinhaDoEstado[], completa: boolean, marca: string | null,
): { copia: Map<number, LinhaDoEstado>; marca: string | null } {
  const copia = completa ? new Map<number, LinhaDoEstado>() : new Map(atual);
  let maior: LinhaDoEstado | null = null;
  for (const l of linhas) {
    copia.set(Number(l.empresa_id), l);
    if (!maior || BigInt(l.micro) > BigInt(maior.micro)) maior = l;
  }
  if (maior) return { copia, marca: maior.marca };
  // Leitura completa sem linha: a tabela do grupo está vazia; a marca fica (a próxima completa confere).
  return { copia, marca };
}
