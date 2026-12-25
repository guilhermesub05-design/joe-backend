import { pgTable, serial, integer, text, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A memória de objeções de cada negócio (lib/objecoes.ts — o 4º motor do JOE)
//
// Uma linha por vez que o cliente levantou uma objeção: numa reunião analisada
// pelo Copilot, numa nota da timeline ou registrada à mão pelo vendedor. A
// categoria (preço, concorrente, timing, decisor...) é calculada no código, não
// pela IA. Contornar uma objeção fecha as ocorrências abertas daquela
// categoria; uma ocorrência nova reabre. É o que a ficha do negócio mostra em
// "Objeções do cliente" e o que o JOE recebe para sugerir a próxima ação.
// ─────────────────────────────────────────────────────────────────────────────
export const objecoesTable = pgTable("objecoes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  leadId: integer("lead_id").notNull(),
  /** preco | concorrente | timing | decisor | confianca | necessidade | condicoes | outra */
  categoria: text("categoria").notNull(),
  /** A objeção, nas palavras do cliente (ou do resumo do Copilot). */
  texto: text("texto").notNull(),
  /** aberta | contornada */
  status: text("status").notNull().default("aberta"),
  /** A avaliação do Copilot para a resposta dada na reunião: resolvida | fraca | nao_respondida. */
  avaliacao: text("avaliacao"),
  /** A resposta dada na reunião, como o Copilot registrou. */
  resposta: text("resposta"),
  /** Como foi contornada: a nota de quem marcou, ou a resposta que o Copilot avaliou como resolvida. */
  contorno: text("contorno"),
  /** copilot | manual | nota */
  origem: text("origem").notNull().default("manual"),
  reuniaoId: integer("reuniao_id"),
  historicoId: integer("historico_id"),
  userId: integer("user_id"),
  operador: text("operador").notNull().default("JOE"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  resolvidaEm: timestamp("resolvida_em", { withTimezone: true }),
  resolvidaPor: text("resolvida_por"),
},
(t) => [
  // A ficha do negócio: as objeções DESTE lead.
  index("objecoes_lead_idx").on(t.leadId, t.criadoEm),
  // O resumo do funil (Kanban e JOE): as da empresa inteira.
  index("objecoes_owner_idx").on(t.ownerId, t.status),
  // A migração das reuniões antigas confere, por reunião, se já importou.
  index("objecoes_reuniao_idx").on(t.reuniaoId),
],
);

export type Objecao = typeof objecoesTable.$inferSelect;
