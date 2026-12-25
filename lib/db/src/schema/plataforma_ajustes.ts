import { pgTable, text, jsonb, timestamp } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Ajustes da plataforma, decididos no Command Center (lib/ajustes-plataforma.ts)
//
// Uma linha por ajuste, com quem mudou e quando:
//   · "pausa:<módulo>"   — o interruptor global: o módulo some para todos os
//                          clientes (ex.: o Copilot, quando o provedor de IA cai);
//   · "cota_ia:<provedor>" — a cota mensal de tokens, para o alerta de consumo;
//   · "limite_banco_mb"  — o tamanho do plano do banco, para o medidor.
// ─────────────────────────────────────────────────────────────────────────────
export const plataformaAjustesTable = pgTable("plataforma_ajustes", {
  chave: text("chave").primaryKey(),
  valor: jsonb("valor").notNull(),
  alteradoPor: text("alterado_por").notNull().default(""),
  alteradoEm: timestamp("alterado_em", { withTimezone: true }).notNull().defaultNow(),
});

export type PlataformaAjuste = typeof plataformaAjustesTable.$inferSelect;
