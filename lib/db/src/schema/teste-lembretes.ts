import { pgTable, serial, text, integer, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Os lembretes do teste grátis: as dicas do 1º, 3º, 7º e 12º dia para quem se
// cadastrou pelo site (lib/teste-ativacao-banco.ts). Uma linha por teste, dia
// e canal (e-mail ou WhatsApp), única: é ela que impede mandar duas vezes
// quando a Hostinger sobe duas instâncias — só quem grava a linha manda.
// ─────────────────────────────────────────────────────────────────────────────
export const testeLembretesTable = pgTable("teste_lembretes", {
  id: serial("id").primaryKey(),
  /** plano_testes.id */
  testeId: integer("teste_id").notNull(),
  ownerId: integer("owner_id").notNull(),
  /** 1, 3, 7 ou 12 */
  dia: integer("dia").notNull(),
  /** email | whatsapp */
  canal: text("canal").notNull(),
  /** enviando | enviado | erro | pulado | sem_canal */
  status: text("status").notNull().default("enviando"),
  tentativas: integer("tentativas").notNull().default(1),
  tentativaEm: timestamp("tentativa_em", { withTimezone: true }).notNull().defaultNow(),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }),
  erro: text("erro"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("teste_lembretes_uq").on(t.testeId, t.dia, t.canal),
  index("teste_lembretes_owner_idx").on(t.ownerId),
],
);

export type TesteLembrete = typeof testeLembretesTable.$inferSelect;
