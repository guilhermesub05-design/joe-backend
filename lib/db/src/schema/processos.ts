import { pgTable, text, integer, boolean, timestamp, index, jsonb, primaryKey } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Um dono só para o WhatsApp entre os processos do JOE (lib/processos.ts)
//
// A hospedagem roda mais de um processo ao mesmo tempo. Os da mesma máquina e
// da mesma pasta de sessões formam um GRUPO, e cada grupo tem um dono: o único
// que abre o WhatsApp e roda as rotinas; os outros repassam a ele os pedidos
// da API pela porta interna da máquina (porta + token, que só o servidor lê).
//
//   · processo_dono — a vez de cada grupo: quem é o dono e até quando vale
//     (renovada a cada 10 s, vale 30 s), e um eventual pedido de vez (a
//     versão nova do deploy pedindo ao dono antigo);
//   · processos — o sinal de vida de cada processo, de 10 em 10 s: o que o
//     Command Center mostra (quem está no ar, quem é o dono, quantos pedidos
//     cada um recebeu, quem saiu e por quê). Some sozinho depois de 3 dias.
//
// Não guardam dado de empresa nenhum.
// ─────────────────────────────────────────────────────────────────────────────
export const processoDonoTable = pgTable("processo_dono", {
  grupo: text("grupo").primaryKey(),
  instancia: text("instancia").notNull(),
  pid: integer("pid").notNull(),
  host: text("host").notNull(),
  versao: text("versao").notNull(),
  /** Lidas só pela versão anterior: esta grava nelas null (ver portaRepasse). */
  porta: integer("porta"),
  token: text("token"),
  /** A porta interna e o token do dono — colunas que a versão anterior não lê. */
  portaRepasse: integer("porta_repasse"),
  tokenRepasse: text("token_repasse"),
  desde: timestamp("desde", { withTimezone: true }).notNull().defaultNow(),
  ate: timestamp("ate", { withTimezone: true }).notNull(),
  pedidoPor: text("pedido_por"),
  pedidoEm: timestamp("pedido_em", { withTimezone: true }),
});

export const processosTable = pgTable("processos", {
  instancia: text("instancia").primaryKey(),
  grupo: text("grupo").notNull(),
  pid: integer("pid").notNull(),
  host: text("host").notNull(),
  versao: text("versao").notNull(),
  iniciadoEm: timestamp("iniciado_em", { withTimezone: true }).notNull(),
  vistoEm: timestamp("visto_em", { withTimezone: true }).notNull().defaultNow(),
  dono: boolean("dono").notNull().default(false),
  donoDesde: timestamp("dono_desde", { withTimezone: true }),
  donoAte: timestamp("dono_ate", { withTimezone: true }),
  externas: integer("externas").notNull().default(0),
  repassadas: integer("repassadas").notNull().default(0),
  recebidas: integer("recebidas").notNull().default(0),
  ultimaExterna: timestamp("ultima_externa", { withTimezone: true }),
  memoriaMb: integer("memoria_mb"),
  portaInterna: boolean("porta_interna").notNull().default(false),
  encerradoEm: timestamp("encerrado_em", { withTimezone: true }),
  motivo: text("motivo"),
  /** O que o processo descobriu sobre a hospedagem: { repasse, disco }. */
  diagnostico: jsonb("diagnostico"),
},
(t) => [
  index("processos_grupo_idx").on(t.grupo, t.vistoEm),
],
);

// O estado do WhatsApp de cada empresa, publicado pelo dono (status, QR code,
// número), e o pedido de conectar/desconectar feito por um processo que não
// alcança o dono — o dono atende em segundos (lib/whatsapp-ponte.ts). Uma linha
// por GRUPO de processos e empresa: um JOE em outro lugar contra o mesmo banco
// não mexe nas linhas da hospedagem.
export const whatsappEstadoTable = pgTable("whatsapp_estado", {
  grupo: text("grupo").notNull(),
  empresaId: integer("empresa_id").notNull(),
  status: text("status").notNull().default("disconnected"),
  qr: text("qr"),
  numero: text("numero"),
  nome: text("nome"),
  erro: text("erro"),
  pareada: boolean("pareada").notNull().default(false),
  instancia: text("instancia"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  pedido: text("pedido"),
  pedidoEm: timestamp("pedido_em", { withTimezone: true }),
  pedidoAtendidoEm: timestamp("pedido_atendido_em", { withTimezone: true }),
},
(t) => [
  primaryKey({ columns: [t.grupo, t.empresaId] }),
],
);

export type ProcessoDono = typeof processoDonoTable.$inferSelect;
export type Processo = typeof processosTable.$inferSelect;
