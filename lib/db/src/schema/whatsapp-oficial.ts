import { pgTable, serial, integer, text, boolean, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// O WhatsApp pela API oficial da Meta (Cloud API), com as credenciais do
// próprio cliente (venda de licenças, item 7) — lib/whatsapp-oficial.ts.
//
// Uma linha por empresa. O token e a chave secreta do app nunca voltam para o
// navegador. A chave do endereço do aviso (webhook) e o token de verificação
// são gerados pelo JOE e mostrados à gestão para colar no app dela, na Meta.
// ─────────────────────────────────────────────────────────────────────────────
export const whatsappOficialTable = pgTable("whatsapp_oficial", {
  id: serial("id").primaryKey(),
  empresaId: integer("empresa_id").notNull(),
  phoneNumberId: text("phone_number_id"),
  wabaId: text("waba_id"),
  /** O token permanente (usuário do sistema): nunca sai do servidor. */
  token: text("token"),
  /** A chave secreta do app: confere a assinatura de cada aviso. Nunca sai do servidor. */
  appSecret: text("app_secret"),
  verifyToken: text("verify_token").notNull(),
  /** O pedaço do endereço do aviso que diz de qual empresa ele é (aleatório, não adivinhável). */
  chave: text("chave").notNull(),
  /** Ligada: todo envio do JOE desta empresa vai pela API oficial. */
  ativo: boolean("ativo").notNull().default(false),
  numero: text("numero"),
  nome: text("nome"),
  qualidade: text("qualidade"),
  /** O modelo de abertura: o que vai quando a janela de 24 h está fechada. */
  modeloNome: text("modelo_nome"),
  modeloIdioma: text("modelo_idioma"),
  modeloVariaveis: integer("modelo_variaveis").notNull().default(0),
  ativadoEm: timestamp("ativado_em", { withTimezone: true }),
  ultimoAvisoEm: timestamp("ultimo_aviso_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("whatsapp_oficial_empresa_uk").on(t.empresaId),
  uniqueIndex("whatsapp_oficial_chave_uk").on(t.chave),
],
);

// As conversas pela API oficial (a Caixa de Entrada): na oficial as mensagens
// não moram num celular. O wamid é único — o aviso repetido não duplica.
export const whatsappMensagensTable = pgTable("whatsapp_mensagens", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** Só dígitos, com o nono dígito do celular brasileiro (telefoneCanonico). */
  telefone: text("telefone").notNull(),
  nome: text("nome"),
  /** entrada | saida */
  direcao: text("direcao").notNull(),
  tipo: text("tipo").notNull().default("texto"),
  texto: text("texto").notNull().default(""),
  wamid: text("wamid"),
  /** recebida | enviada | entregue | lida | falhou */
  status: text("status"),
  erro: text("erro"),
  lida: boolean("lida").notNull().default(false),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("whatsapp_mensagens_conversa_idx").on(t.ownerId, t.telefone, t.criadoEm),
  uniqueIndex("whatsapp_mensagens_wamid_uk").on(t.wamid),
],
);

export type WhatsappOficial = typeof whatsappOficialTable.$inferSelect;
export type WhatsappMensagem = typeof whatsappMensagensTable.$inferSelect;
