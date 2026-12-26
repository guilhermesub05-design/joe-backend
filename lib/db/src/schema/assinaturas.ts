import { pgTable, serial, integer, text, numeric, boolean, jsonb, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A assinatura paga de cada empresa, cobrada pelo Asaas (lib/cobranca-regras.ts)
//
// Uma linha por empresa: o plano contratado, o estado da cobrança e os ids do
// lado do Asaas. Não guardamos CPF/CNPJ nem dados de cartão — ficam no Asaas;
// aqui só o id do cliente lá (cus_...) e o da assinatura (sub_...).
// ─────────────────────────────────────────────────────────────────────────────
export const assinaturasTable = pgTable("assinaturas", {
  id: serial("id").primaryKey(),
  empresaId: integer("empresa_id").notNull(),
  gateway: text("gateway").notNull().default("asaas"),
  clienteGateway: text("cliente_gateway"),
  assinaturaGateway: text("assinatura_gateway"),
  /** standard | pro */
  plano: text("plano").notNull(),
  /** O que a assinatura cobra POR CICLO (o anual cobra o ano: o MRR divide por 12). */
  valor: numeric("valor", { precision: 12, scale: 2 }).notNull(),
  /** mensal | anual (12 meses pelo preço de 10) — lib/cobranca-regras.ts. */
  ciclo: text("ciclo").notNull().default("mensal"),
  /** Vendedores avulsos: lugares na Equipe além dos do plano (só no Standard), no valor e no limite. */
  vendedoresExtras: integer("vendedores_extras").notNull().default(0),
  /** Os módulos do Personalizado ({ precificacao: 1, agente: 1, ia: 2 }) — lib/cobranca-regras.ts (melhorias-51). */
  modulos: jsonb("modulos"),
  // Issue #17: a implantação do Personalizado desta assinatura ({ tabela, valor, desconto, abatida, cobrar, motivo, aprovadoPor, cobranca }).
  implantacao: jsonb("implantacao"),
  // Issue #9: a subida (plano, módulos ou usuários a mais) pedida numa assinatura em dia: vale quando a fatura com o valor novo for paga.
  pendente: jsonb("pendente"),
  /** pendente (aguardando o 1º pagamento) | ativa | atrasada | cancelada */
  status: text("status").notNull().default("pendente"),
  /** AAAA-MM-DD, como o Asaas manda. */
  proximoVencimento: text("proximo_vencimento"),
  /** A fatura em aberto (boleto, PIX ou cartão, à escolha de quem paga). */
  linkPagamento: text("link_pagamento"),
  vencidaDesde: timestamp("vencida_desde", { withTimezone: true }),
  ultimoPagamentoEm: timestamp("ultimo_pagamento_em", { withTimezone: true }),
  /** Cancelada: o plano pago vale até aqui (o fim do período já pago). */
  planoAte: timestamp("plano_ate", { withTimezone: true }),
  /**
   * A cobrança já agiu sobre este atraso: suspendeu a empresa (e só essa
   * suspensão o pagamento desfaz) — ou o Master Admin reativou à mão uma
   * empresa em atraso, e a varredura não volta a suspender por ele. Volta a
   * false quando o atraso acaba (pagou ou cancelou).
   */
  suspendeuEmpresa: boolean("suspendeu_empresa").notNull().default(false),
  /** Compra de teste da loja (a sandbox da Apple, o teste de licença do Google): vale o plano, mas fica fora do MRR. */
  teste: boolean("teste").notNull().default(false),
  contratadoPor: integer("contratado_por"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("assinaturas_empresa_uk").on(t.empresaId),
  index("assinaturas_gateway_idx").on(t.assinaturaGateway),
],
);

// Os avisos do Asaas (webhooks), um por evento. O id do evento é único: o Asaas
// entrega "pelo menos uma vez", e o mesmo aviso pode chegar de novo.
export const cobrancaEventosTable = pgTable("cobranca_eventos", {
  id: serial("id").primaryKey(),
  eventoId: text("evento_id").notNull(),
  tipo: text("tipo").notNull(),
  empresaId: integer("empresa_id"),
  assinaturaGateway: text("assinatura_gateway"),
  pagamentoGateway: text("pagamento_gateway"),
  /** O que o evento fez (pago, vencido, cancelada, ignorar: motivo...). */
  efeito: text("efeito"),
  processado: boolean("processado").notNull().default(false),
  erro: text("erro"),
  payload: jsonb("payload"),
  recebidoEm: timestamp("recebido_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("cobranca_eventos_evento_uk").on(t.eventoId),
  index("cobranca_eventos_empresa_idx").on(t.empresaId, t.recebidoEm),
],
);

export type Assinatura = typeof assinaturasTable.$inferSelect;
