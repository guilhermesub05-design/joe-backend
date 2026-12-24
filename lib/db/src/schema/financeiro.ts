import { pgTable, serial, text, integer, bigint, numeric, boolean, date, jsonb, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// O Hub Financeiro
//
// Duas tabelas, as duas da empresa (owner_id) e só da gestão:
//
//   fin_recebedores  o diretório de fornecedores e parceiros que recebem
//                    repasses: CNPJ (ou CPF), chave PIX, dados bancários e o %
//                    padrão de repasse — para ninguém redigitar a chave PIX a
//                    cada split. Quem já tem lançamento não é apagado: fica
//                    arquivado (ativo = false), e os lançamentos continuam
//                    dizendo para quem foi o dinheiro.
//
//   fin_lancamentos  tudo o que entra e sai: as contas a pagar e a receber.
//                    "pendente" até alguém confirmar o pagamento ("Aprovar e
//                    Liquidar"); "liquidado" com o dia em que o dinheiro se
//                    moveu. O split de um recebimento vira UMA receita (já
//                    recebida, com o retrato do split em `split`) e um repasse
//                    PENDENTE por parceiro (recebimento_id aponta a receita).
//
// Valores em numeric(15,2): a conta é feita em centavos inteiros
// (lib/financeiro-regras.ts) e só o resultado vem para cá. Datas sem hora
// (vencimento, liquidado_em): são dias do calendário de Brasília.
//
// O que sai do caixa num lançamento de despesa é valor + taxa: `valor` é o que
// o recebedor recebe; `taxa` é o que o banco leva na transferência. Num
// repasse, `fatia` guarda a parte do parceiro — é dela que a taxa sai quando
// quem a absorve é ele (taxa_quem = "parceiro").
// ─────────────────────────────────────────────────────────────────────────────

export const finRecebedoresTable = pgTable("fin_recebedores", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** Nome fantasia: como a empresa chama o parceiro. */
  nome: text("nome").notNull(),
  razaoSocial: text("razao_social"),
  /** O CNPJ (14, pode ter letras) ou o CPF (11), sem pontuação. Único por empresa. */
  documento: text("documento").notNull(),
  documentoTipo: text("documento_tipo").notNull(),
  pixTipo: text("pix_tipo"),
  /** A chave como se cola no app do banco ("+5511987654321", "12ABC34501DE35"...). */
  pixChave: text("pix_chave"),
  banco: text("banco"),
  agencia: text("agencia"),
  conta: text("conta"),
  contaTipo: text("conta_tipo"),
  /** O % que este parceiro costuma receber (preenche a linha do split). */
  repassePadrao: numeric("repasse_padrao", { precision: 5, scale: 2 }),
  /**
   * Quando a chave PIX ou a conta mudaram por último, e quem mudou. Trocar a
   * chave de um parceiro é o golpe clássico de pagamento: a tela de "Aprovar e
   * Liquidar" avisa quando a troca é recente, para alguém confirmar com o
   * parceiro antes de transferir.
   */
  pixAlteradoEm: timestamp("pix_alterado_em", { withTimezone: true }),
  pixAlteradoPorNome: text("pix_alterado_por_nome"),
  ativo: boolean("ativo").notNull().default(true),
  criadoPor: integer("criado_por"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  uniqueIndex("fin_recebedores_documento_uq").on(t.ownerId, t.documento),
],
);

export const finLancamentosTable = pgTable("fin_lancamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** "receita" (entra) ou "despesa" (sai). */
  tipo: text("tipo").notNull(),
  /** "manual" (lançado na mão) ou "split" (nasceu de um recebimento com split). */
  origem: text("origem").notNull().default("manual"),
  descricao: text("descricao").notNull(),
  categoria: text("categoria"),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull(),
  taxa: numeric("taxa", { precision: 15, scale: 2 }).notNull().default("0"),
  taxaQuem: text("taxa_quem"),
  fatia: numeric("fatia", { precision: 15, scale: 2 }),
  vencimento: date("vencimento", { mode: "string" }).notNull(),
  /** "pendente" ou "liquidado". */
  status: text("status").notNull().default("pendente"),
  liquidadoEm: date("liquidado_em", { mode: "string" }),
  liquidadoPor: integer("liquidado_por"),
  liquidadoPorNome: text("liquidado_por_nome"),
  recebedorId: integer("recebedor_id"),
  /** Num repasse: a receita (o recebimento com split) de onde ele saiu. */
  recebimentoId: integer("recebimento_id"),
  /** Na receita de um split: o retrato do que foi combinado (linhas, partes, taxas, retido). */
  split: jsonb("split"),
  /**
   * A chave de envio (idempotência): a tela manda a mesma em toda tentativa de
   * gravar o MESMO cadastro; repetida, o servidor devolve o que já gravou. Única
   * por empresa quando presente — o índice parcial mora em ensure-schema.ts
   * (fin_lancamentos_chave_uq), como o de contacts_externo_uq.
   */
  chave: text("chave"),
  /**
   * O negócio do Kanban que gerou esta receita (melhorias-72): ao virar Ganho, o
   * negócio lança a conta a receber (ou o recebimento) com a chave "negocio:<id>"
   * — uma por negócio; ao sair do Ganho, a pendente sai junto.
   */
  leadId: integer("lead_id"),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  // As contas a pagar e a receber (pendentes, por vencimento) e o caixa (o
  // que foi pago ou recebido, por dia) — as duas leituras da tela.
  index("fin_lancamentos_owner_status_idx").on(t.ownerId, t.status, t.vencimento),
  index("fin_lancamentos_owner_liquidado_idx").on(t.ownerId, t.liquidadoEm),
  index("fin_lancamentos_owner_recebimento_idx").on(t.ownerId, t.recebimentoId),
  index("fin_lancamentos_owner_lead_idx").on(t.ownerId, t.leadId),
],
);

export type FinRecebedor = typeof finRecebedoresTable.$inferSelect;
export type FinLancamento = typeof finLancamentosTable.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// A TRILHA DE AUDITORIA FINANCEIRA (financial_audit_logs)
//
// Uma linha por ação que mexe no dinheiro: quem (o login e o papel naquele
// momento), quando, de onde (IP), o quê (action_type), o antes e o depois.
// É SÓ DE INSERÇÃO: no banco, um gatilho recusa UPDATE, DELETE e TRUNCATE
// para qualquer papel — inclusive o do próprio servidor (ensure-schema.ts). A
// única exceção é apagar a empresa inteira a pedido (LGPD), dentro da
// transação que apaga tudo dela (lib/apagar-empresa.ts).
//
// E é ENCADEADA: cada linha guarda o selo (SHA-256) da anterior da mesma
// empresa e o seu próprio, calculado sobre todo o conteúdo. Quem tivesse
// acesso direto ao banco e desligasse o gatilho para trocar um valor quebraria
// a corrente a partir daquela linha — e a tela de Governança mostra onde.
// O cálculo mora em artifacts/api-server/src/lib/trilha-regras.ts.
// ─────────────────────────────────────────────────────────────────────────────
export const finTrilhaTable = pgTable("financial_audit_logs", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** A posição na corrente da empresa: 1, 2, 3… sem buraco (índice único). */
  seq: integer("seq").notNull(),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
  /** Quem apertou o botão (null só para ações do próprio sistema). */
  userId: integer("user_id"),
  userNome: text("user_nome").notNull(),
  userEmail: text("user_email"),
  userPapel: text("user_papel"),
  ipAddress: text("ip_address"),
  actionType: text("action_type").notNull(),
  alvoTipo: text("alvo_tipo"),
  alvoId: integer("alvo_id"),
  descricao: text("descricao").notNull(),
  valorCentavos: bigint("valor_centavos", { mode: "number" }),
  /** Exclusão, valor alterado, chave PIX trocada, baixa desfeita: o que a Governança destaca. */
  alerta: boolean("alerta").notNull().default(false),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  hashAnterior: text("hash_anterior").notNull(),
  hash: text("hash").notNull(),
},
(t) => [
  uniqueIndex("financial_audit_logs_seq_uq").on(t.ownerId, t.seq),
  index("financial_audit_logs_owner_ts_idx").on(t.ownerId, t.timestamp),
],
);

export type FinTrilha = typeof finTrilhaTable.$inferSelect;
