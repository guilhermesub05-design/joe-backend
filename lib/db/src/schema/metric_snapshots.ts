import { pgTable, serial, text, integer, numeric, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// "Foto" mensal dos indicadores do Dashboard, uma linha por portal por mês
// (year_month = "2026-09"). Atualizada a cada carregamento do Dashboard com
// os valores AO VIVO do mês corrente (upsert) — assim, quando o mês vira, o
// snapshot do mês anterior fica congelado com o último valor real que ele
// teve. É a base honesta pra calcular variação mês a mês (MoM) de métricas
// que não têm histórico próprio (CAC, LTV, ROI, Churn) — ao contrário do MRR
// informado manualmente, elas são calculadas na hora, então só dá pra
// comparar com o mês anterior se alguém "fotografou" o valor durante aquele
// mês. Por isso o 1º mês depois de existir essa tabela não tem comparação
// ainda (não há snapshot do mês anterior a ele).
export const metricSnapshotsTable = pgTable("metric_snapshots", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  yearMonth: text("year_month").notNull(),
  mrr: numeric("mrr", { precision: 15, scale: 2 }).notNull().default("0"),
  cac: numeric("cac", { precision: 15, scale: 2 }).notNull().default("0"),
  ltv: numeric("ltv", { precision: 15, scale: 2 }).notNull().default("0"),
  roi: numeric("roi", { precision: 8, scale: 2 }).notNull().default("0"),
  churnRate: numeric("churn_rate", { precision: 5, scale: 2 }),
  receita: numeric("receita", { precision: 15, scale: 2 }).notNull().default("0"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertMetricSnapshotSchema = createInsertSchema(metricSnapshotsTable).omit({ id: true, updatedAt: true });
export type InsertMetricSnapshot = z.infer<typeof insertMetricSnapshotSchema>;
export type MetricSnapshot = typeof metricSnapshotsTable.$inferSelect;
