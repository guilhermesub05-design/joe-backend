import { pgTable, serial, text, integer, timestamp, boolean, jsonb, pgEnum, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Estágio da conversa AUTOMATIZADA do lead — independente do "estagio" do board
// (prospeccao/qualificado/negociacao/ganho), que é o pipeline manual do vendedor.
// Este é o estágio da automação: até "mofu_handoff" quem fala é o JOE; a partir
// daí a automação pausa e o humano assume.
export const funilStageEnum = pgEnum("funil_stage", [
  "tofu_novo",
  "tofu_nutricao",
  "mofu_aquecimento",
  "mofu_handoff",
  "bofu_humano",
  "fechado_agendado",
  "perdido",
]);

export const funilChannelEnum = pgEnum("funil_channel", ["texto", "voz"]);

export const funilLeadsTable = pgTable("funil_leads", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  leadId: integer("lead_id").notNull(),
  channel: funilChannelEnum("channel").notNull().default("texto"),
  stage: funilStageEnum("stage").notNull().default("tofu_novo"),
  warmthScore: integer("warmth_score").notNull().default(0),
  // De onde esse lead veio ("Instagram", "indicação", "site"...) — texto livre,
  // digitado na inserção manual ou mandado por quem chama a API. Alimenta as
  // estatísticas de origem/canal da página Funil de Vendas.
  origem: text("origem"),
  // Resumo corrente (1 parágrafo) gerado pela IA a cada resposta do lead — poupa o
  // vendedor de reler a conversa inteira quando o Smart Handoff dispara.
  contextSummary: text("context_summary"),
  assignedSellerId: integer("assigned_seller_id"),
  handoffAt: timestamp("handoff_at", { withTimezone: true }),
  meetingScheduledAt: timestamp("meeting_scheduled_at", { withTimezone: true }),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  // ── Camada de tempo real (Modo Sombra / Takeover / Dossiê / Memória temporal) ──
  // Liga/desliga o sussurro do copiloto pro vendedor — independente do `stage`.
  // O handoff (score cruzou o limiar) já pausa a fala pro LEAD; o copiloto continua
  // ligado por padrão até o vendedor assumir de fato (takeover) ou desligar manual.
  copilotoAtivo: boolean("copiloto_ativo").notNull().default(true),
  // Kill switch manual, por conversa: o vendedor desliga a resposta automática
  // do JOE pra este lead a qualquer momento (botão no Modo Sombra), sem mudar
  // `stage` nem tocar no vendedor atribuído — reversível, ao contrário do
  // handoff. Enquanto true, o motor (engine.ts/processarMensagem) só registra
  // a mensagem do lead e fica em silêncio, mesmo em estágio ainda automatizado.
  automacaoPausada: boolean("automacao_pausada").notNull().default(false),
  // Gerado 1x, no instante do handoff: { resumo, dores[], orcamento_mencionado,
  // decisor, objecoes[], nivel_urgencia, proxima_acao_sugerida }.
  dossie: jsonb("dossie"),
  // Memória temporal: "volto às 14h" pausa o funil até este horário.
  pausedUntil: timestamp("paused_until", { withTimezone: true }),
  pauseMotivo: text("pause_motivo"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Fila do funil por portal, e busca do registro a partir do lead do CRM.
  index("funil_leads_owner_idx").on(t.ownerId, t.createdAt),
  index("funil_leads_lead_idx").on(t.leadId),
],
);

export const insertFunilLeadSchema = createInsertSchema(funilLeadsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertFunilLead = z.infer<typeof insertFunilLeadSchema>;
export type FunilLead = typeof funilLeadsTable.$inferSelect;

// Transcrição completa, mensagem a mensagem — o `lead_history` guarda só 1 linha
// por transição de estágio (leitura humana ocasional); Modo Sombra e o dossiê
// precisam de granularidade de conversa inteira.
export const funilRemetenteEnum = pgEnum("funil_remetente", ["lead", "bot", "vendedor", "sistema"]);

export const funilMensagensTable = pgTable("funil_mensagens", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  funilLeadId: integer("funil_lead_id").notNull(),
  remetente: funilRemetenteEnum("remetente").notNull(),
  canal: funilChannelEnum("canal").notNull().default("texto"),
  texto: text("texto").notNull(),
  audioUrl: text("audio_url"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
});

export const insertFunilMensagemSchema = createInsertSchema(funilMensagensTable).omit({ id: true, criadoEm: true });
export type InsertFunilMensagem = z.infer<typeof insertFunilMensagemSchema>;
export type FunilMensagem = typeof funilMensagensTable.$inferSelect;
