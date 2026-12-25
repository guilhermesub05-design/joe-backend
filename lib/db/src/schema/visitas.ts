import { pgTable, serial, text, integer, doublePrecision, timestamp, index } from "drizzle-orm/pg-core";

// As visitas na rua (melhorias-65; routes/prospeccao.ts): o vendedor registra a visita no local do cliente, com o
// ponto do GPS, a precisão e a distância até o ponto do negócio. Cada visita também vira um registro "visita" no
// Histórico do negócio; aqui fica o ponto, para o gestor ver as visitas da equipe no mapa.
export const visitasTable = pgTable("visitas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  leadId: integer("lead_id").notNull(),
  /** O vendedor do negócio na hora da visita (o alcance do vendedor). */
  sellerId: integer("seller_id"),
  userId: integer("user_id"),
  quem: text("quem").notNull().default(""),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  /** Metros. */
  precisao: integer("precisao"),
  /** Metros até o ponto do negócio (nulo quando o negócio não tem ponto no mapa). */
  distancia: integer("distancia"),
  /** falou | ausente | voltar | "" */
  resultado: text("resultado").notNull().default(""),
  nota: text("nota"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("visitas_owner_idx").on(t.ownerId, t.criadoEm),
  index("visitas_lead_idx").on(t.leadId),
]);
