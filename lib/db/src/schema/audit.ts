import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const auditLogsTable = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
  operador: text("operador").notNull(),
  evento: text("evento").notNull(),
  detalhes: text("detalhes").notNull(),
});

export const insertAuditLogSchema = createInsertSchema(auditLogsTable).omit({ id: true });
export type InsertAuditLog = z.infer<typeof insertAuditLogSchema>;
export type AuditLog = typeof auditLogsTable.$inferSelect;
