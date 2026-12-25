import { pgTable, serial, integer, text, jsonb, boolean, timestamp, index, uniqueIndex, date } from "drizzle-orm/pg-core";

// melhorias-97 — Produtos › Serviços › Barbearia (o precificador). As regras e o
// formato de `dados` estão em artifacts/api-server/src/lib/barbearia-regras.ts.

/** A estrutura da barbearia (custos fixos, cadeiras, ocupação, impostos, comissão): uma linha por empresa. */
export const barbeariaPerfilTable = pgTable("barbearia_perfil", {
  ownerId: integer("owner_id").primaryKey(),
  dados: jsonb("dados").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoPor: text("atualizado_por"),
});

/** O cardápio da barbearia: cada serviço ou combo com o tempo de cadeira, os produtos e o preço cobrado. */
export const barbeariaServicosTable = pgTable("barbearia_servicos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  dados: jsonb("dados").notNull(),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_servicos_owner_idx").on(t.ownerId)],
);

export type BarbeariaServicoGuardado = typeof barbeariaServicosTable.$inferSelect;

// melhorias-98 — a etapa 2: os barbeiros e os horários marcados (lib/barbearia-agenda-regras.ts).
/** Cada barbeiro: turno, almoço, dias de trabalho e comissão (em `dados`). */
export const barbeariaBarbeirosTable = pgTable("barbearia_barbeiros", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  dados: jsonb("dados").notNull(),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_barbeiros_owner_idx").on(t.ownerId)],
);

/**
 * Um horário marcado na cadeira de um barbeiro. Data e minutos são do relógio de
 * Brasília; o preço e o repasse ficam como foram combinados na hora de marcar.
 * Concluído, vira a receita (e o repasse a pagar) no Financeiro.
 */
export const barbeariaAgendamentosTable = pgTable("barbearia_agendamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  barbeiroId: integer("barbeiro_id").notNull(),
  servicoId: integer("servico_id").notNull(),
  barbeiroNome: text("barbeiro_nome").notNull(),
  servicoNome: text("servico_nome").notNull(),
  clienteNome: text("cliente_nome").notNull(),
  clienteTelefone: text("cliente_telefone"),
  /** melhorias-105: o DDD e os 8 últimos números (as faltas do cliente contam por ela). */
  telefoneChave: text("telefone_chave"),
  data: date("data", { mode: "string" }).notNull(),
  inicioMin: integer("inicio_min").notNull(),
  fimMin: integer("fim_min").notNull(),
  precoCentavos: integer("preco_centavos").notNull(),
  repasseCentavos: integer("repasse_centavos").notNull().default(0),
  /** "agendado", "concluido", "cancelado" ou (melhorias-105) "faltou". */
  status: text("status").notNull().default("agendado"),
  /** "tela", "whatsapp", (melhorias-110) "link" — o cliente marcou sozinho pela página — ou (melhorias-111) "espera": a vaga da lista de espera. */
  origem: text("origem").notNull().default("tela"),
  meetingId: integer("meeting_id"),
  leadId: integer("lead_id"),
  receitaId: integer("receita_id"),
  repasseId: integer("repasse_id"),
  criadoPorNome: text("criado_por_nome"),
  /** melhorias-110: o código do endereço do cliente (/agendar/<endereço>?h=<código>) — ver, pagar o sinal e desmarcar. */
  linkToken: text("link_token"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("barbearia_agendamentos_dia_idx").on(t.ownerId, t.data, t.barbeiroId), index("barbearia_agendamentos_telefone_idx").on(t.ownerId, t.telefoneChave),
  uniqueIndex("barbearia_agendamentos_link_token_uq").on(t.linkToken),
],
);

// melhorias-102 — Barbearia Pro, pacote 1: a comanda e o caixa (lib/barbearia-caixa-regras.ts).
/** Os produtos do balcão: revenda (pomada, óleo, minoxidil) e bar (cerveja, café), com o estoque. */
export const barbeariaProdutosTable = pgTable("barbearia_produtos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  /** "revenda" ou "bar". */
  tipo: text("tipo").notNull().default("revenda"),
  precoCentavos: integer("preco_centavos").notNull(),
  custoCentavos: integer("custo_centavos"),
  /** Nulo: sem controle de estoque. */
  estoque: integer("estoque"),
  estoqueMinimo: integer("estoque_minimo").notNull().default(0),
  /** Pontos (1000 = 10%): a comissão de quem vendeu. */
  comissao: integer("comissao").notNull().default(0),
  /** melhorias-107: quantos dias o produto dura (para lembrar o cliente da recompra); nulo, não lembra. */
  duracaoDias: integer("duracao_dias"),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_produtos_owner_idx").on(t.ownerId)],
);

/**
 * A comanda de um atendimento: aberta no check-in do horário marcado ou para quem
 * chegou sem hora. Fechada, vira a receita (por forma de pagamento), a taxa e o
 * repasse de cada barbeiro no Financeiro.
 */
export const barbeariaComandasTable = pgTable("barbearia_comandas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  numero: integer("numero").notNull(),
  data: date("data", { mode: "string" }).notNull(),
  agendamentoId: integer("agendamento_id"),
  clienteNome: text("cliente_nome").notNull(),
  clienteTelefone: text("cliente_telefone"),
  barbeiroId: integer("barbeiro_id"),
  barbeiroNome: text("barbeiro_nome"),
  /** melhorias-106: o assinante do clube (pelo WhatsApp do cliente), se for. */
  assinanteId: integer("assinante_id"),
  /** melhorias-109: o cupom aplicado (o desconto conta de novo a cada mudança; fechada, fica o que valeu). */
  cupomId: integer("cupom_id"),
  cupomNome: text("cupom_nome"),
  descontoCentavos: integer("desconto_centavos").notNull().default(0),
  /** "aberta", "fechada" ou "cancelada". */
  status: text("status").notNull().default("aberta"),
  totalCentavos: integer("total_centavos").notNull().default(0),
  caixinhaCentavos: integer("caixinha_centavos").notNull().default(0),
  caixinhaBarbeiroId: integer("caixinha_barbeiro_id"),
  /** No fechamento: as formas de pagamento (com a taxa) e os lançamentos que nasceram no Financeiro. */
  pagamentos: jsonb("pagamentos"),
  lancamentos: jsonb("lancamentos"),
  abertaPorNome: text("aberta_por_nome"),
  fechadaPorNome: text("fechada_por_nome"),
  abertaEm: timestamp("aberta_em", { withTimezone: true }).notNull().defaultNow(),
  fechadaEm: timestamp("fechada_em", { withTimezone: true }),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_comandas_dia_idx").on(t.ownerId, t.data)],
);

/** Cada item da comanda: o serviço, o produto ou o bar, com quem fez (ou vendeu) e a comissão. */
export const barbeariaComandaItensTable = pgTable("barbearia_comanda_itens", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  comandaId: integer("comanda_id").notNull(),
  /** "servico", "produto" (revenda) ou "bar". */
  tipo: text("tipo").notNull(),
  refId: integer("ref_id"),
  nome: text("nome").notNull(),
  quantidade: integer("quantidade").notNull().default(1),
  precoCentavos: integer("preco_centavos").notNull(),
  totalCentavos: integer("total_centavos").notNull(),
  barbeiroId: integer("barbeiro_id"),
  barbeiroNome: text("barbeiro_nome"),
  comissaoCentavos: integer("comissao_centavos").notNull().default(0),
  /** melhorias-106: o que o clube cobre deste item (o serviço do plano): não entra de novo no caixa. */
  clubeCentavos: integer("clube_centavos").notNull().default(0),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_comanda_itens_comanda_idx").on(t.comandaId)],
);

/** O Pix da comanda pelo Asaas da barbearia: o QR Code com o valor, e a baixa quando o Asaas avisa (ou na conferência). */
export const barbeariaPixTable = pgTable("barbearia_pix", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  comandaId: integer("comanda_id").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  qrId: text("qr_id").notNull(),
  payload: text("payload").notNull(),
  /** "aguardando" ou "pago". */
  status: text("status").notNull().default("aguardando"),
  asaasPagamentoId: text("asaas_pagamento_id"),
  pagoEm: timestamp("pago_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_pix_comanda_idx").on(t.comandaId), index("barbearia_pix_qr_idx").on(t.ownerId, t.qrId)],
);

/** Os vales (dinheiro adiantado) e o consumo (produto ou bar que o barbeiro pegou), abatidos no fechamento. */
export const barbeariaValesTable = pgTable("barbearia_vales", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  barbeiroId: integer("barbeiro_id").notNull(),
  barbeiroNome: text("barbeiro_nome").notNull(),
  /** "vale" ou "consumo". */
  tipo: text("tipo").notNull(),
  descricao: text("descricao").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  abatidoCentavos: integer("abatido_centavos").notNull().default(0),
  produtoId: integer("produto_id"),
  quantidade: integer("quantidade"),
  /** O vale em dinheiro sai do caixa na hora: a despesa no Financeiro. */
  lancamentoId: integer("lancamento_id"),
  fechamentoId: integer("fechamento_id"),
  data: date("data", { mode: "string" }).notNull(),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_vales_barbeiro_idx").on(t.ownerId, t.barbeiroId)],
);

/** Cada fechamento de comissões: o que o barbeiro tinha a receber, o que foi abatido e o que foi pago. */
export const barbeariaFechamentosTable = pgTable("barbearia_fechamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  barbeiroId: integer("barbeiro_id").notNull(),
  barbeiroNome: text("barbeiro_nome").notNull(),
  comissoesCentavos: integer("comissoes_centavos").notNull(),
  descontosCentavos: integer("descontos_centavos").notNull(),
  pagoCentavos: integer("pago_centavos").notNull(),
  detalhes: jsonb("detalhes").notNull(),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_fechamentos_barbeiro_idx").on(t.ownerId, t.barbeiroId)],
);

// melhorias-105 — Barbearia Pro, pacote 2 (Agenda sem faltas): o sinal pelo Pix de quem costuma faltar (lib/barbearia-sinal.ts).
export const barbeariaSinaisTable = pgTable("barbearia_sinais", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  agendamentoId: integer("agendamento_id").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  /** "pendente", "pago", "vencido" (o prazo passou e o horário voltou para a agenda) ou "cancelado" (o horário saiu antes). */
  status: text("status").notNull().default("pendente"),
  prazo: timestamp("prazo", { withTimezone: true }).notNull(),
  qrId: text("qr_id"),
  payload: text("payload"),
  asaasPagamentoId: text("asaas_pagamento_id"),
  receitaId: integer("receita_id"),
  pagoEm: timestamp("pago_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("barbearia_sinais_agendamento_idx").on(t.agendamentoId),
  index("barbearia_sinais_status_idx").on(t.ownerId, t.status),
  index("barbearia_sinais_qr_idx").on(t.ownerId, t.qrId),
],
);

/** A regra da agenda de cada barbearia: o sinal de quem falta (lib/barbearia-agenda-regras.ts › RegraDoSinal). */
export const barbeariaAgendaRegrasTable = pgTable("barbearia_agenda_regras", {
  ownerId: integer("owner_id").primaryKey(),
  dados: jsonb("dados").notNull(),
  atualizadoPor: text("atualizado_por"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

// melhorias-106 — Barbearia Pro, pacote 3: o Clube de assinatura (lib/barbearia-clube.ts).
export const barbeariaClubePlanosTable = pgTable("barbearia_clube_planos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  precoCentavos: integer("preco_centavos").notNull(),
  categorias: jsonb("categorias").notNull(),
  dias: jsonb("dias").notNull(),
  limiteMes: integer("limite_mes"),
  /** Como o barbeiro recebe a visita do clube: "bolo" (a % do mês, dividida pelas visitas) ou "ficha" (um valor por visita). */
  regra: text("regra").notNull().default("bolo"),
  boloPontos: integer("bolo_pontos").notNull().default(0),
  fichaCentavos: integer("ficha_centavos").notNull().default(0),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_clube_planos_owner_idx").on(t.ownerId)],
);

export const barbeariaClubeAssinantesTable = pgTable("barbearia_clube_assinantes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  planoId: integer("plano_id").notNull(),
  clienteNome: text("cliente_nome").notNull(),
  telefone: text("telefone"),
  telefoneChave: text("telefone_chave"),
  /** O CPF (ou CNPJ) só com o Asaas: ele pede para cobrar. */
  documento: text("documento"),
  precoCentavos: integer("preco_centavos").notNull(),
  /** "ativo" ou "cancelado"; em dia ou atrasado sai do "pago até". */
  status: text("status").notNull().default("ativo"),
  pagoAte: date("pago_ate", { mode: "string" }),
  inicio: date("inicio", { mode: "string" }).notNull(),
  asaasCliente: text("asaas_cliente"),
  asaasAssinatura: text("asaas_assinatura"),
  /** O link da cobrança em aberto (para mandar ao cliente). */
  link: text("link"),
  canceladoEm: timestamp("cancelado_em", { withTimezone: true }),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("barbearia_clube_assinantes_telefone_idx").on(t.ownerId, t.telefoneChave),
  index("barbearia_clube_assinantes_asaas_idx").on(t.ownerId, t.asaasAssinatura),
],
);

export const barbeariaClubeMensalidadesTable = pgTable("barbearia_clube_mensalidades", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  assinanteId: integer("assinante_id").notNull(),
  planoId: integer("plano_id").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  taxaCentavos: integer("taxa_centavos").notNull().default(0),
  forma: text("forma").notNull(),
  asaasPagamentoId: text("asaas_pagamento_id"),
  vencimento: date("vencimento", { mode: "string" }),
  pagoEm: date("pago_em", { mode: "string" }).notNull(),
  cobreAte: date("cobre_ate", { mode: "string" }).notNull(),
  receitaId: integer("receita_id"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("barbearia_clube_mensalidades_plano_idx").on(t.ownerId, t.planoId, t.pagoEm),
  index("barbearia_clube_mensalidades_assinante_idx").on(t.assinanteId),
],
);

export const barbeariaClubeVisitasTable = pgTable("barbearia_clube_visitas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  assinanteId: integer("assinante_id").notNull(),
  planoId: integer("plano_id").notNull(),
  comandaId: integer("comanda_id").notNull(),
  itemId: integer("item_id"),
  barbeiroId: integer("barbeiro_id"),
  barbeiroNome: text("barbeiro_nome"),
  servicoNome: text("servico_nome").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  quantidade: integer("quantidade").notNull().default(1),
  regra: text("regra").notNull(),
  fichaCentavos: integer("ficha_centavos").notNull().default(0),
  data: date("data", { mode: "string" }).notNull(),
  mes: text("mes").notNull(),
  fechamentoId: integer("fechamento_id"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("barbearia_clube_visitas_assinante_idx").on(t.ownerId, t.assinanteId, t.mes),
  index("barbearia_clube_visitas_plano_idx").on(t.ownerId, t.planoId, t.mes),
],
);

export const barbeariaClubeFechamentosTable = pgTable("barbearia_clube_fechamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  planoId: integer("plano_id").notNull(),
  mes: text("mes").notNull(),
  receitaLiquidaCentavos: integer("receita_liquida_centavos").notNull(),
  boloCentavos: integer("bolo_centavos").notNull(),
  visitas: integer("visitas").notNull(),
  fichaCentavos: integer("ficha_centavos").notNull(),
  detalhes: jsonb("detalhes").notNull(),
  fechadoPorNome: text("fechado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [uniqueIndex("barbearia_clube_fechamentos_mes_idx").on(t.ownerId, t.planoId, t.mes)],
);

// melhorias-107 — Barbearia Pro, pacote 4: Retenção e vendas (lib/barbearia-retorno.ts).
/** A memória do corte: a nota de cada comanda ("como foi feito hoje") e a preferência fixa do cliente (fixa = true). */
export const barbeariaMemoriasTable = pgTable("barbearia_memorias", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** O cliente: o DDD e os 8 últimos números do WhatsApp. */
  telefoneChave: text("telefone_chave").notNull(),
  clienteNome: text("cliente_nome"),
  comandaId: integer("comanda_id"),
  fixa: boolean("fixa").notNull().default(false),
  data: date("data", { mode: "string" }).notNull(),
  barbeiroNome: text("barbeiro_nome"),
  servicos: text("servicos"),
  nota: text("nota").notNull(),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_memorias_cliente_idx").on(t.ownerId, t.telefoneChave)],
);

/** "Chamei": o cliente chamado de volta (ou lembrado da recompra) sai da lista por uns dias. */
export const barbeariaRetornoContatosTable = pgTable("barbearia_retorno_contatos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  telefoneChave: text("telefone_chave").notNull(),
  clienteNome: text("cliente_nome"),
  /** "voltar" ou "recompra". */
  tipo: text("tipo").notNull(),
  produtoId: integer("produto_id"),
  produtoNome: text("produto_nome"),
  data: date("data", { mode: "string" }).notNull(),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_retorno_contatos_idx").on(t.ownerId, t.data)],
);

// melhorias-108 — Central 360º: o que a empresa anota do cliente de consumo (lib/clientes-360.ts). O cliente é o WhatsApp
// dele (o DDD e os 8 últimos números); o consumo sai das comandas, dos horários e do clube.
export const consumoClientesTable = pgTable("consumo_clientes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  telefoneChave: text("telefone_chave").notNull(),
  telefone: text("telefone"),
  /** O nome que a empresa escolheu (senão, o da última visita). */
  nome: text("nome"),
  email: text("email"),
  nascimentoDia: integer("nascimento_dia"),
  nascimentoMes: integer("nascimento_mes"),
  nascimentoAno: integer("nascimento_ano"),
  atualizadoPorNome: text("atualizado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("consumo_clientes_chave_idx").on(t.ownerId, t.telefoneChave),
  index("consumo_clientes_aniversario_idx").on(t.ownerId, t.nascimentoMes),
],
);

// melhorias-109 — Central 360º: os cupons (lib/cupons.ts) e cada vez que um foi usado numa comanda.
export const barbeariaCuponsTable = pgTable("barbearia_cupons", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  /** "percentual" (pontos), "valor" (centavos) ou "leve2" (leve 2, pague 1). */
  tipo: text("tipo").notNull(),
  valor: integer("valor").notNull().default(0),
  /** "tudo", "servicos", "categoria", "produtos", "bar" ou "item" (com alvo_ref "servico:<id>", "produto:<id>" ou "bar:<id>"). */
  alvo: text("alvo").notNull().default("tudo"),
  alvoRef: text("alvo_ref"),
  alvoNome: text("alvo_nome"),
  /** "sempre", "periodo" (de/ate) ou "aniversario" (no mês do aniversário anotado na ficha). */
  quando: text("quando").notNull().default("sempre"),
  de: date("de", { mode: "string" }),
  ate: date("ate", { mode: "string" }),
  umaVez: boolean("uma_vez").notNull().default(true),
  minimoCentavos: integer("minimo_centavos").notNull().default(0),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_cupons_owner_idx").on(t.ownerId)],
);

export const barbeariaCuponsUsosTable = pgTable("barbearia_cupons_usos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  cupomId: integer("cupom_id").notNull(),
  comandaId: integer("comanda_id").notNull(),
  telefoneChave: text("telefone_chave"),
  clienteNome: text("cliente_nome"),
  valorCentavos: integer("valor_centavos").notNull(),
  data: date("data", { mode: "string" }).notNull(),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_cupons_usos_cliente_idx").on(t.ownerId, t.cupomId, t.telefoneChave)],
);

// melhorias-110 — o cliente marca sozinho pelo link (lib/barbearia-link.ts): ligado e a configuração
// (a antecedência, até quantos dias, o WhatsApp e o endereço da barbearia que a página mostra).
export const barbeariaLinkTable = pgTable("barbearia_link", {
  ownerId: integer("owner_id").primaryKey(),
  ligado: boolean("ligado").notNull().default(false),
  dados: jsonb("dados").notNull(),
  atualizadoPor: text("atualizado_por"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

// melhorias-111 — a fila de espera relâmpago (lib/barbearia-espera.ts): quem espera uma vaga num dia e as vagas
// oferecidas (o link de cada um; o primeiro que confirmar fica com o horário).
export const barbeariaEsperaTable = pgTable("barbearia_espera", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  servicoId: integer("servico_id").notNull(),
  servicoNome: text("servico_nome").notNull(),
  /** Nulo: tanto faz o barbeiro. */
  barbeiroId: integer("barbeiro_id"),
  barbeiroNome: text("barbeiro_nome"),
  data: date("data", { mode: "string" }).notNull(),
  /** "qualquer", "manha", "tarde" ou "noite". */
  periodo: text("periodo").notNull().default("qualquer"),
  clienteNome: text("cliente_nome").notNull(),
  clienteTelefone: text("cliente_telefone").notNull(),
  telefoneChave: text("telefone_chave").notNull(),
  /** "tela" (a barbearia pôs) ou "link" (entrou pela página). */
  origem: text("origem").notNull().default("tela"),
  /** "esperando", "atendido" (ficou com uma vaga) ou "saiu". */
  status: text("status").notNull().default("esperando"),
  token: text("token").notNull(),
  agendamentoId: integer("agendamento_id"),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_espera_dia_idx").on(t.ownerId, t.data), uniqueIndex("barbearia_espera_token_uq").on(t.token)],
);
export const barbeariaEsperaOfertasTable = pgTable("barbearia_espera_ofertas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  esperaId: integer("espera_id").notNull(),
  data: date("data", { mode: "string" }).notNull(),
  barbeiroId: integer("barbeiro_id").notNull(),
  barbeiroNome: text("barbeiro_nome").notNull(),
  inicioMin: integer("inicio_min").notNull(),
  token: text("token").notNull(),
  /** "aberta", "aceita", "preenchida" (outro ficou com ela) ou "vencida". */
  status: text("status").notNull().default("aberta"),
  /** "whatsapp" (foi) ou "falhou" (sem o WhatsApp conectado: a barbearia manda pelo botão da lista). */
  envio: text("envio").notNull().default("whatsapp"),
  mensagem: text("mensagem"),
  agendamentoId: integer("agendamento_id"),
  expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("barbearia_espera_ofertas_espera_idx").on(t.ownerId, t.esperaId), uniqueIndex("barbearia_espera_ofertas_token_uq").on(t.token)],
);

// melhorias-112 — o fechamento do dia e as metas do mês (lib/barbearia-fechamento.ts).
/** A meta de vendas do mês: a da barbearia (barbeiro_id 0) e a de cada barbeiro. Vale todo mês, até mudar. */
export const barbeariaMetasTable = pgTable("barbearia_metas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  barbeiroId: integer("barbeiro_id").notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  atualizadoPor: text("atualizado_por"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [uniqueIndex("barbearia_metas_uq").on(t.ownerId, t.barbeiroId)],
);
/** O dia fechado: a conferência do dinheiro da gaveta e o resumo daquele momento. Fechar de novo atualiza. */
export const barbeariaDiasTable = pgTable("barbearia_dias", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  data: date("data", { mode: "string" }).notNull(),
  trocoCentavos: integer("troco_centavos").notNull().default(0),
  contadoCentavos: integer("contado_centavos").notNull(),
  esperadoCentavos: integer("esperado_centavos").notNull(),
  diferencaCentavos: integer("diferenca_centavos").notNull(),
  nota: text("nota"),
  resumo: jsonb("resumo").notNull(),
  fechadoPorNome: text("fechado_por_nome"),
  fechadoEm: timestamp("fechado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [uniqueIndex("barbearia_dias_uq").on(t.ownerId, t.data)],
);
