import { pgTable, serial, text, integer, boolean, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const auditLogsTable = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
  operador: text("operador").notNull(),
  evento: text("evento").notNull(),
  detalhes: text("detalhes").notNull(),
  // ── A auditoria da PLATAFORMA (Command Center › Auditoria) ──────────────
  // O que interessa ao dono do JOE, e não à empresa: as ações do Master
  // Admin, a cobrança, os limites de plano, os serviços que falharam. Fica na
  // mesma tabela (uma linha pode ser da empresa E da plataforma, como o
  // pagamento vencido), marcada aqui — o feed lê só as marcadas, e nunca o
  // dia a dia de uma empresa (negócios, contatos, mensagens).
  plataforma: boolean("plataforma").notNull().default(false),
  /** A empresa de que o evento da plataforma trata (forçar logout da Acme, por exemplo). */
  empresaId: integer("empresa_id"),
},
(t) => [
  index("audit_logs_plataforma_idx").on(t.plataforma, t.id),
],
);

export const insertAuditLogSchema = createInsertSchema(auditLogsTable).omit({ id: true });
export type InsertAuditLog = z.infer<typeof insertAuditLogSchema>;
export type AuditLog = typeof auditLogsTable.$inferSelect;
