import { pgTable, serial, integer, text, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Os pedidos de exclusão de conta (a exigência do Google Play e o direito do
// titular na LGPD): a pessoa pede pelo app (Meu perfil) ou pela página
// joeapp.com.br/excluir-conta (confirmando pelo e-mail); o Master Admin aprova
// no Command Center. A linha fica depois da exclusão — é o registro de que o
// pedido foi atendido, como a lápide da empresa apagada.
// ─────────────────────────────────────────────────────────────────────────────
export const pedidosExclusaoTable = pgTable("pedidos_exclusao", {
  id: serial("id").primaryKey(),
  /** Quem pediu (fica null depois que a conta sai). */
  userId: integer("user_id"),
  empresaId: integer("empresa_id"),
  email: text("email").notNull(),
  nome: text("nome"),
  papel: text("papel"),
  empresaNome: text("empresa_nome"),
  /** empresa (a pessoa é o único diretor: sai a empresa inteira) | pessoa (só a conta dela) */
  alcance: text("alcance").notNull().default("pessoa"),
  /** app | web */
  origem: text("origem").notNull(),
  motivo: text("motivo"),
  /** aguardando_confirmacao (web: falta clicar no e-mail) | aberto | concluido | recusado | desistiu */
  status: text("status").notNull().default("aberto"),
  /** O link do e-mail (pedido pela web): só o hash fica guardado. */
  tokenHash: text("token_hash"),
  tokenExpiraEm: timestamp("token_expira_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  confirmadoEm: timestamp("confirmado_em", { withTimezone: true }),
  resolvidoEm: timestamp("resolvido_em", { withTimezone: true }),
  resolvidoPor: text("resolvido_por"),
  nota: text("nota"),
},
(t) => [
  index("pedidos_exclusao_status_idx").on(t.status, t.criadoEm),
  index("pedidos_exclusao_user_idx").on(t.userId),
],
);

export type PedidoExclusao = typeof pedidosExclusaoTable.$inferSelect;
