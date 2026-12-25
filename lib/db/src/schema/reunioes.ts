import { pgTable, serial, text, integer, jsonb, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// ── Reuniões analisadas pelo JOE Copilot ───────────────────────────────────
//
// É a memória de longo prazo da negociação — o que transforma o produto em
// fonte única de verdade: se o vendedor sai de férias ou desliga, quem assume
// abre o lead e lê o histórico completo em vez de começar do zero.
//
// Por que uma tabela própria e não mais linhas em lead_history:
// lead_history guarda EVENTOS (curtos, homogêneos, só texto). Aqui guardamos
// dois artefatos pesados e de natureza diferente — a transcrição inteira e o
// JSON estruturado da análise. Enfiar isso em lead_history inflaria toda
// consulta de timeline (que hoje é leve) e perderia a tipagem do JSON.
// As duas convivem: a reunião entra aqui E deixa um evento curto lá, então a
// linha do tempo continua mostrando tudo em ordem.
export const reunioesTable = pgTable(
  "reunioes",
  {
    id: serial("id").primaryKey(),
    ownerId: integer("owner_id"),
    leadId: integer("lead_id").notNull(),

    titulo: text("titulo").notNull(),
    // Transcrição literal. Fica separada da análise de propósito: a análise
    // pode ser refeita com um prompt melhor no futuro, a transcrição é o
    // registro primário e não se reprocessa.
    transcricao: text("transcricao"),
    // JSON completo devolvido pelo Copilot (schema em lib/copilot-prompt.ts).
    // jsonb e não text para permitir consulta por campo depois — ex.: achar
    // todos os leads cujo BANT de budget está ausente.
    analise: jsonb("analise"),

    // Campos desnormalizados do JSON para listar e ordenar sem abrir o jsonb.
    score: integer("score"),
    classificacao: text("classificacao"), // frio | morno | quente
    fonte: text("fonte").notNull().default("audio"), // audio (gravação enviada) | texto (transcrição colada) | vivo (acompanhamento em tempo quase real)
    duracaoSeg: integer("duracao_seg"),

    operador: text("operador").notNull().default("JOE Copilot"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A consulta quente é sempre "reuniões deste lead, mais recente primeiro".
    index("reunioes_lead_idx").on(t.leadId, t.createdAt),
  ],
);

export const insertReuniaoSchema = createInsertSchema(reunioesTable).omit({ id: true, createdAt: true });
export type InsertReuniao = z.infer<typeof insertReuniaoSchema>;
export type Reuniao = typeof reunioesTable.$inferSelect;
