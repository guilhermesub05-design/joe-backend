import { pgTable, serial, integer, text, timestamp } from "drizzle-orm/pg-core";

// Fila de aprovação manual — só ganha linhas quando a conta liga a feature
// flag funil_exige_aprovacao (ver artifacts/api-server/src/lib/feature-flags.ts).
// Enquanto ligada, toda vez que uma mensagem nova dispararia um início (ou
// reinício) automático do fluxo, o motor cria uma linha aqui em vez de
// chamar iniciarFluxo direto — só entra no fluxo quando o admin aprovar na
// tela "Aprovações pendentes" (dentro do Funil de Vendas). Ver
// pedirAprovacaoParaIniciar em lib/funil/flow-engine.ts.
export const funilAprovacoesTable = pgTable("funil_aprovacoes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  funilLeadId: integer("funil_lead_id").notNull(),
  flowId: integer("flow_id").notNull(),
  telefone: text("telefone"),
  leadNome: text("lead_nome"),
  status: text("status").notNull().default("pendente"), // pendente | aprovado | recusado
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});

export type FunilAprovacao = typeof funilAprovacoesTable.$inferSelect;
