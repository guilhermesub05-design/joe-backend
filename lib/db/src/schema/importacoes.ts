import { pgTable, serial, bigserial, text, integer, boolean, jsonb, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A migração de outro CRM (HubSpot, planilha) — a fila de importações
//
// Cada importação é uma linha aqui, e o trabalho pesado acontece nos
// bastidores (lib/migracao-fila.ts): o navegador manda o arquivo em partes, ou
// o servidor busca direto no HubSpot, e a tela fica livre enquanto uma linha de
// progresso ("Importando dados… 45%") acompanha. A fila mora no próprio
// Postgres — não há Redis na hospedagem — e sobrevive a reinício e publicação:
// cada lote grava, na MESMA transação, os registros e o ponto onde parou.
//
// Status: recebendo (o arquivo ainda está chegando) → na_fila → processando →
// concluida | cancelada | falhou. "abandonada": o envio do arquivo não terminou.
//
// Uma empresa tem no máximo UMA importação processando de cada vez (índice
// único parcial em ensure-schema): dois cliques em "Importar" viram duas na
// fila, uma depois da outra — e a segunda acha o que a primeira gravou, em vez
// de duplicar.
// ─────────────────────────────────────────────────────────────────────────────

export const importacoesTable = pgTable("importacoes", {
  id: serial("id").primaryKey(),
  /** A empresa. Todo registro que a importação grava leva ESTE owner_id — nunca um que venha do arquivo. */
  ownerId: integer("owner_id").notNull(),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome").notNull(),
  /** Quem importa enxerga a empresa inteira (gestão)? Senão, é o vendedor `vendedorId`, dono de tudo o que entra. */
  gestao: boolean("gestao").notNull().default(false),
  vendedorId: integer("vendedor_id"),
  /** "contatos" ou "negocios"; no HubSpot, "tudo" (os contatos e depois os negócios). */
  tipo: text("tipo").notNull(),
  /** "arquivo" (CSV/Excel lido no navegador) ou "hubspot" (a API, direto do servidor). */
  fonte: text("fonte").notNull(),
  arquivoNome: text("arquivo_nome"),
  status: text("status").notNull().default("recebendo"),
  total: integer("total").notNull().default(0),
  recebidas: integer("recebidas").notNull().default(0),
  processadas: integer("processadas").notNull().default(0),
  criados: integer("criados").notNull().default(0),
  atualizados: integer("atualizados").notNull().default(0),
  ignorados: integer("ignorados").notNull().default(0),
  erros: integer("erros").notNull().default(0),
  /** De → Para: a coluna (ou propriedade do HubSpot) que vai para cada campo do JOE. */
  mapa: jsonb("mapa").$type<Record<string, unknown>>().notNull().default({}),
  /** A política para o que já existe, as etapas → colunas do Kanban, o formato das datas… */
  opcoes: jsonb("opcoes").$type<Record<string, unknown>>().notNull().default({}),
  /** Onde parou: a última linha do arquivo, ou a fase e a página do HubSpot. */
  cursor: jsonb("cursor").$type<Record<string, unknown>>().notNull().default({}),
  /** O relatório: as linhas que não entraram, as ignoradas e as que entraram com ajuste (amostras). */
  detalhes: jsonb("detalhes").$type<Record<string, unknown>>().notNull().default({}),
  erro: text("erro"),
  cancelar: boolean("cancelar").notNull().default(false),
  /** O processo que está trabalhando nela, e o último sinal de vida dele. */
  worker: text("worker"),
  batimento: timestamp("batimento", { withTimezone: true }),
  iniciadaEm: timestamp("iniciada_em", { withTimezone: true }),
  concluidaEm: timestamp("concluida_em", { withTimezone: true }),
  /** A tela já avisou quem importou que terminou? (o aviso aparece mesmo se ela fechou a aba) */
  avisado: boolean("avisado").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("importacoes_owner_idx").on(t.ownerId, t.createdAt),
  index("importacoes_status_idx").on(t.status, t.id),
],
);

// As linhas do arquivo, guardadas como chegaram do navegador (já com os nomes
// dos campos do JOE), à espera do processador. Saem quando a importação acaba.
export const importacaoLinhasTable = pgTable("importacao_linhas", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  importacaoId: integer("importacao_id").notNull(),
  /** O número da linha no arquivo, para o relatório dizer "linha 1.204: e-mail inválido". */
  n: integer("n").notNull(),
  dados: jsonb("dados").$type<Record<string, unknown>>().notNull(),
},
(t) => [
  index("importacao_linhas_imp_idx").on(t.importacaoId, t.id),
],
);

export type Importacao = typeof importacoesTable.$inferSelect;
export type ImportacaoLinha = typeof importacaoLinhasTable.$inferSelect;
