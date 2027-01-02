import { pgTable, serial, text, numeric, integer, timestamp, pgEnum, index, jsonb, doublePrecision } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const estagioEnum = pgEnum("estagio", ["prospeccao", "qualificado", "negociacao", "ganho"]);

// Motivo da perda — capturado quando o card é movido pra uma lista marcada
// como "Perdido" (board_lists.is_lost). Categorias fixas pro gráfico de
// Motivos de Perda; "outro" cobre o resto, com o texto livre em
// motivoPerdaDetalhe.
export const motivoPerdaEnum = pgEnum("motivo_perda", ["preco", "concorrente", "timing", "sem_fit", "outro"]);

export const leadsTable = pgTable("leads", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  nome: text("nome").notNull(),
  empresa: text("empresa").notNull(),
  email: text("email"),
  telefone: text("telefone"),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull().default("0"),
  score: integer("score").notNull().default(70),
  estagio: estagioEnum("estagio").notNull().default("prospeccao"),
  // Kanban estilo Trello: lista (coluna) e ordem do card dentro da lista.
  listId: integer("list_id"),
  position: integer("position").notNull().default(0),
  segmento: text("segmento"),
  faturamento: text("faturamento"),
  decisor: text("decisor"),
  // De onde o lead veio ("Indicação", "Instagram", "Site", "Evento"...) —
  // texto livre, opcional. Alimenta o gráfico de Origem dos Leads; leads
  // criados antes desse campo existir ficam nulos ("Não informado" no front).
  origem: text("origem"),
  // Anotações livres do vendedor sobre o negócio. A tela sempre teve os dois
  // campos ("Observações" no Novo Lead e no detalhe do negócio) e mandava o
  // valor; a coluna é que não existia — o texto era descartado em silêncio, e
  // o vendedor achava que tinha errado a mão. Nulo nos leads antigos.
  obs: text("obs"),
  sellerId: integer("seller_id"),
  contactId: integer("contact_id"),
  dataCriacao: timestamp("data_criacao", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  // Marca a 1ª vez que o negócio entrou numa coluna de fechamento ("ganho") do
  // Kanban — ao contrário de updated_at, não se move de novo em edições
  // posteriores. É a fonte de verdade de "em que dia esse negócio fechou".
  closedAt: timestamp("closed_at", { withTimezone: true }),
  // Preenchidos quando o negócio é movido pra uma lista "Perdido". Ficam
  // nulos em negócios ainda abertos ou ganhos.
  motivoPerda: motivoPerdaEnum("motivo_perda"),
  motivoPerdaDetalhe: text("motivo_perda_detalhe"),
  // Veio de outro sistema (a migração do HubSpot, uma planilha): de onde
  // ("hubspot") e o id do registro lá. O par é único por empresa (índice
  // parcial em ensure-schema) — é ele que impede a mesma migração, rodada duas
  // vezes, de duplicar o funil. importacao_id diz que o negócio nasceu numa
  // importação: a "velocidade de resposta" não conta quem já chegou antigo.
  externoOrigem: text("externo_origem"),
  externoId: text("externo_id"),
  importacaoId: integer("importacao_id"),
  // Issue #4 (B2): quando o negócio entrou por importação (planilha ou migração), e o Histórico. Arquivado
  // fica fora das métricas operacionais (receita, meta, ranking, funil, projeção, gargalo), sem ser apagado:
  // aparece no filtro Histórico e volta com "Desarquivar". O motivo diz quem arquivou ("importacao_180d",
  // "b2_boot", "manual").
  importadoEm: timestamp("importado_em", { withTimezone: true }),
  arquivadoEm: timestamp("arquivado_em", { withTimezone: true }),
  arquivadoMotivo: text("arquivado_motivo"),
  // A campanha que trouxe o lead (Marketing): as UTMs da página em que ele
  // preencheu o formulário (captura do site) ou digitadas. utm_campaign é a
  // chave que liga o lead à campanha cadastrada (mkt_campanhas.utm_campaign).
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  // A prospecção na rua (melhorias-53): o CNPJ e a razão social da Receita, o
  // endereço em partes ({cep, logradouro, numero, complemento, bairro, cidade,
  // uf}) e o ponto no mapa — a latitude/longitude do estabelecimento e o id do
  // lugar no Google (place_id), que impede cadastrar o mesmo lugar duas vezes.
  cnpj: text("cnpj"),
  razaoSocial: text("razao_social"),
  endereco: jsonb("endereco"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  placeId: text("place_id"),
  // O JOE edita o card (melhorias-151): prioridade (baixa/media/alta) e etiquetas livres, mostradas no card do Kanban.
  prioridade: text("prioridade"),
  etiquetas: text("etiquetas").array(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Toda leitura de lead começa por owner_id — Kanban, Dashboard, Analytics e
  // busca. A segunda coluna é a ordenação mais comum (mais recente primeiro);
  // o índice por vendedor serve ao filtro do Ranking e da Equipe.
  index("leads_owner_data_idx").on(t.ownerId, t.dataCriacao),
  index("leads_owner_seller_idx").on(t.ownerId, t.sellerId),
],
);

export const insertLeadSchema = createInsertSchema(leadsTable).omit({ id: true, dataCriacao: true, updatedAt: true });
export type InsertLead = z.infer<typeof insertLeadSchema>;
export type Lead = typeof leadsTable.$inferSelect;
