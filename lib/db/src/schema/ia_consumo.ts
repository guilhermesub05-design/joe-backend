import { pgTable, text, integer, bigint, timestamp, primaryKey } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Consumo de IA por dia (lib/consumo-ia.ts)
//
// Uma linha por dia (Brasília), provedor, modelo e origem da chave — a da
// plataforma ou a da própria empresa. Os números somam: cada chamada soma
// tokens de entrada e de saída, e as que falharam contam à parte. É daqui que
// sai o "estamos perto da cota do mês?" do Command Center.
// ─────────────────────────────────────────────────────────────────────────────
export const iaConsumoTable = pgTable("ia_consumo", {
  dia: text("dia").notNull(), // AAAA-MM-DD, calendário de Brasília
  provedor: text("provedor").notNull(), // gemini | openai | anthropic | groq | openrouter
  modelo: text("modelo").notNull().default(""),
  origem: text("origem").notNull().default("plataforma"), // plataforma | empresa
  chamadas: integer("chamadas").notNull().default(0),
  falhas: integer("falhas").notNull().default(0),
  tokensEntrada: bigint("tokens_entrada", { mode: "number" }).notNull().default(0),
  tokensSaida: bigint("tokens_saida", { mode: "number" }).notNull().default(0),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  primaryKey({ columns: [t.dia, t.provedor, t.modelo, t.origem] }),
],
);

export type IaConsumo = typeof iaConsumoTable.$inferSelect;
