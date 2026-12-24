import { pgTable, serial, text, integer, numeric, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Implantação (Customer Success)
//
//   cs_implantacoes  um card por negócio ganho: a passagem de bastão das vendas
//                    para quem implanta, nas fases Aguardando Kick-off → Em
//                    Treinamento → Em Configuração → Adoção Concluída. Nasce
//                    sozinho do negócio ganho (um por negócio: índice único).
//   cs_registros     o histórico de cada implantação: a criação, as mudanças de
//                    fase, o responsável, o sentimento e cada contato com o
//                    cliente (que alimenta o health score).
// ─────────────────────────────────────────────────────────────────────────────
export const csImplantacoesTable = pgTable("cs_implantacoes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  leadId: integer("lead_id").notNull(),
  /** A empresa cliente e a pessoa de contato, copiadas do negócio quando ele foi ganho. */
  cliente: text("cliente").notNull(),
  contato: text("contato"),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull().default("0"),
  vendedorId: integer("vendedor_id"),
  responsavelId: integer("responsavel_id"),
  /** kickoff | treinamento | configuracao | adocao */
  fase: text("fase").notNull().default("kickoff"),
  faseDesde: timestamp("fase_desde", { withTimezone: true }).notNull().defaultNow(),
  kickoffEm: date("kickoff_em", { mode: "string" }),
  /** positivo | neutro | negativo */
  sentimento: text("sentimento"),
  ultimoContatoEm: timestamp("ultimo_contato_em", { withTimezone: true }),
  notas: text("notas"),
  ganhoEm: timestamp("ganho_em", { withTimezone: true }).notNull(),
  concluidaEm: timestamp("concluida_em", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  uniqueIndex("cs_implantacoes_lead_uq").on(t.ownerId, t.leadId),
  index("cs_implantacoes_owner_fase_idx").on(t.ownerId, t.fase),
],
);

export const csRegistrosTable = pgTable("cs_registros", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  implantacaoId: integer("implantacao_id").notNull(),
  /** criada | fase | contato | responsavel | sentimento */
  tipo: text("tipo").notNull(),
  /** No contato: reuniao | ligacao | whatsapp | email | outro */
  canal: text("canal"),
  texto: text("texto").notNull(),
  userId: integer("user_id"),
  userNome: text("user_nome"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("cs_registros_impl_idx").on(t.ownerId, t.implantacaoId, t.createdAt),
],
);

export type CsImplantacao = typeof csImplantacoesTable.$inferSelect;
export type CsRegistro = typeof csRegistrosTable.$inferSelect;
