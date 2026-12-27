// ─────────────────────────────────────────────────────────────────
// O que é OPERAÇÃO (entra nas métricas) e o que não é.
//
// Issue #4 (B2): o negócio arquivado (Histórico) fica fora.
// Issue #11 (B9): os dados de exemplo que o provisionamento semeou dentro de
// uma empresa real (os ids guardados em companies.demo) também ficam fora —
// enquanto estão lá, a empresa vê o funil cheio, mas a receita, o ranking e a
// projeção são só dela. "Tirar os exemplos" apaga esses ids.
// ─────────────────────────────────────────────────────────────────
import { sql } from "drizzle-orm";
import { leadsTable, sellersTable } from "@workspace/db";

/** O negócio conta nas métricas: não está no Histórico e não é dado de exemplo. */
export const negocioOperacional = sql`(${leadsTable.arquivadoEm} IS NULL AND NOT EXISTS (
  SELECT 1 FROM companies c_demo WHERE c_demo.id = ${leadsTable.ownerId} AND c_demo.demo IS NOT NULL
    AND (c_demo.demo -> 'negocios') @> to_jsonb(${leadsTable.id})))`;

/** O vendedor conta no ranking: não é vendedor de exemplo. */
export const vendedorOperacional = sql`(NOT EXISTS (
  SELECT 1 FROM companies c_demo WHERE c_demo.id = ${sellersTable.ownerId} AND c_demo.demo IS NOT NULL
    AND (c_demo.demo -> 'vendedores') @> to_jsonb(${sellersTable.id})))`;
