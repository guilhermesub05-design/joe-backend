import { pgTable, serial, integer, text, boolean, jsonb, timestamp, index } from "drizzle-orm/pg-core";

// Fluxo desenhado no Construtor Visual (Canvas de nós/setas) — grafo completo
// salvo como JSON em `definicao` (ver FlowDefinition em
// artifacts/api-server/src/lib/funil/flow-types.ts, que fica no app, não aqui,
// pra não inverter a dependência entre os pacotes @workspace/db e api-server).
export const funilFlowsTable = pgTable("funil_flows", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  definicao: jsonb("definicao").notNull(),
  ativo: boolean("ativo").notNull().default(true),
  versao: integer("versao").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type FunilFlow = typeof funilFlowsTable.$inferSelect;

// Histórico de versões — toda vez que o fluxo é salvo (PUT), a versão anterior
// é copiada pra cá antes de sobrescrever, permitindo reverter uma publicação
// ruim mais tarde (a UI de reverter fica como próxima etapa, fora deste v1).
export const funilFlowVersoesTable = pgTable("funil_flow_versoes", {
  id: serial("id").primaryKey(),
  flowId: integer("flow_id").notNull(),
  versao: integer("versao").notNull(),
  definicao: jsonb("definicao").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type FunilFlowVersao = typeof funilFlowVersoesTable.$inferSelect;

// melhorias-80: o que o JOE fez com cada mensagem que chegou no WhatsApp (respondeu, começou o fluxo, ou por que
// ficou calado). Alimenta o quadro "Respostas automáticas no WhatsApp" do Funil de Vendas. Guarda só os 4 últimos
// dígitos do número (dá para reconhecer o contato sem guardar o número de novo) e as 40 mais recentes por empresa.
export const funilDecisoesTable = pgTable("funil_decisoes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  telefoneFinal: text("telefone_final"),
  nome: text("nome"),
  leadId: integer("lead_id"),
  motivo: text("motivo").notNull(),
  detalhe: text("detalhe"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("funil_decisoes_owner_idx").on(t.ownerId, t.criadoEm)]);

export type FunilDecisao = typeof funilDecisoesTable.$inferSelect;

// Em que nó exato cada lead está parado dentro do fluxo — 1 linha por lead do
// funil (um lead só participa de um fluxo por vez; `funil_lead_id` é único).
// status:
//  - 'ativo'               → acabou de avançar sem precisar esperar nada (transitório).
//  - 'aguardando_resposta' → parado num nó de mensagem (sendText/sendButtons/
//    sendAudio), esperando o lead responder. `waiting_until`, se preenchido,
//    é o prazo de um branch de timeout embutido nesse mesmo nó.
//  - 'aguardando_tempo'    → parado num nó `delay` (espera incondicional, sem
//    branch por resposta). `waiting_until` é obrigatório aqui.
//  - 'aguardando_horario_comercial' → o nó já ia rodar (mandar mensagem) mas
//    está fora do expediente (flag funil_horario_comercial); `waiting_until`
//    é o próximo horário de abertura. O scheduler roda o MESMO nó de novo
//    quando chega a hora (não avança pra frente, diferente dos outros dois).
//  - 'processando'         → reivindicado pelo scheduler, em processamento
//    (estado transitório, usado só pra evitar processar a mesma linha 2x).
//  - 'concluido'           → chegou num nó sem edge de saída correspondente,
//    ou o lead pediu opt-out (contexto.optout: true — nesse caso nunca mais
//    reinicia, mesmo com "reinicia após concluído" ligada).
//  - 'erro'                → um executor lançou exceção; `ultimo_erro` guarda
//    a mensagem. Fica parado aqui até alguém reiniciar o fluxo pro lead.
export const funilLeadStateTable = pgTable("funil_lead_state", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  funilLeadId: integer("funil_lead_id").notNull().unique(),
  flowId: integer("flow_id").notNull(),
  currentNodeId: text("current_node_id").notNull(),
  status: text("status").notNull().default("ativo"),
  // Variáveis coletadas ao longo do fluxo (respostas, valores calculados por
  // nós de condição) — lidas pelas expressões json-logic dos nós `condition`.
  contexto: jsonb("contexto").notNull().$type<Record<string, unknown>>(),
  waitingUntil: timestamp("waiting_until", { withTimezone: true }),
  ultimoErro: text("ultimo_erro"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type FunilLeadState = typeof funilLeadStateTable.$inferSelect;
