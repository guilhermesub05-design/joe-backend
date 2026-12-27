import { pgTable, serial, text, integer, numeric, boolean, timestamp, jsonb, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const settingsTable = pgTable("settings", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  color: text("color").notNull().default("#2563eb"),
  photo: text("photo"),
  pbiUrl: text("pbi_url"),
  priceStandard: integer("price_standard").notNull().default(199),
  pricePro: integer("price_pro").notNull().default(499),
  plan: text("plan").notNull().default("free"),
  modulesRoleta: boolean("modules_roleta").notNull().default(true),
  modulesPowerbi: boolean("modules_powerbi").notNull().default(true),
  modulesDisparo: boolean("modules_disparo").notNull().default(true),
  modulesAutomacao: boolean("modules_automacao").notNull().default(true),
  wppToken: text("wpp_token"),
  wppPhoneId: text("wpp_phone_id"),
  wppWabaId: text("wpp_waba_id"),
  hubspotToken: text("hubspot_token"),
  metaAdsToken: text("meta_ads_token"),
  googleAdsToken: text("google_ads_token"),
  geminiKey: text("gemini_key"),
  geminiFallbackKey: text("gemini_fallback_key"),
  /** melhorias-117: o cérebro do Agente JOE na conta OpenRouter da empresa ("padrao" ou "muse"). */
  iaCerebro: text("ia_cerebro"),
  // Issue #7: o teto de conversas de IA por mês que a gestão da empresa definiu (null: sem teto além da franquia).
  iaTetoConversas: integer("ia_teto_conversas"),
  // "Traga a sua assinatura": chave de API da OpenAI da PRÓPRIA empresa.
  // Presente = as chamadas de texto daquela conta saem na assinatura dela.
  // Ao contrário das chaves Gemini acima — que são aplicadas globalmente no
  // processo e acabam valendo para todos os portais —, esta é sempre lida por
  // dono e passada como parâmetro. Ver lib/ia-assinatura-regras.ts.
  openaiKey: text("openai_key"),
  // Chave de API da Anthropic da própria empresa — é ela que move o Agente
  // JOE. Mesma regra da openaiKey: lida por dono, nunca instalada em variável
  // de módulo, e nunca devolvida em texto pelo GET /settings.
  anthropicKey: text("anthropic_key"),
  emailProvider: text("email_provider"),
  emailUser: text("email_user"),
  emailPass: text("email_pass"),
  emailFrom: text("email_from"),
  emailHost: text("email_host"),
  emailPort: integer("email_port"),
  // melhorias-55: o servidor IMAP do e-mail do domínio da empresa (o "Outro SMTP"), para a aba E-mail ler a caixa.
  emailImapHost: text("email_imap_host"),
  emailImapPort: integer("email_imap_port"),
  channelsLabel: text("channels_label").notNull().default("Canais"),
  metaMensal: integer("meta_mensal").notNull().default(50000),
  mrr: numeric("mrr", { precision: 15, scale: 2 }).notNull().default("0"),
  custoMarketing: numeric("custo_marketing", { precision: 15, scale: 2 }).notNull().default("5000"),
  metaLeads: integer("meta_leads").notNull().default(0),
  metaReunioes: integer("meta_reunioes").notNull().default(0),
  // Taxa de churn mensal (%) — entrada manual, como o MRR. Sem integração de
  // cobrança/assinatura no sistema, não há como calcular automaticamente.
  churnRate: numeric("churn_rate", { precision: 5, scale: 2 }),
  // A meta e o investimento em marketing nascem com um número (50 mil, 5 mil)
  // só para a coluna não ficar vazia. Estes dois dizem se a EMPRESA informou:
  // sem eles, o Dashboard mostrava "Abaixo do ritmo" contra uma meta que
  // ninguém definiu e um CAC calculado sobre um investimento inventado.
  metaDefinida: boolean("meta_definida").notNull().default(false),
  custoDefinido: boolean("custo_definido").notNull().default(false),
  // Para onde vai o fechamento de comissões (routes/commissions.ts): o último
  // e-mail do financeiro usado — o próximo fechamento já abre com ele.
  comissaoEmailFinanceiro: text("comissao_email_financeiro"),
  // Os percentuais padrão da precificação (impostos, taxas, frete de saída, DF,
  // margem), em pontos-base: o produto que deixa o campo vazio usa estes.
  precificacaoPadrao: jsonb("precificacao_padrao"),
  // O ponto de partida do caixa (Financeiro): o saldo da conta num dia. O
  // "Saldo em caixa" é este valor mais o que foi recebido menos o que foi pago
  // daquele dia em diante. Vazio: o caixa conta só o que foi lançado no JOE.
  finSaldoInicial: numeric("fin_saldo_inicial", { precision: 15, scale: 2 }),
  finSaldoInicialEm: date("fin_saldo_inicial_em", { mode: "string" }),
  // O CFO Virtual (melhorias-68): as metas dos pilares, os impostos separados, a reserva e a escolha por categoria
  // (lib/cfo-regras.ts lê; vazio = a sugestão inicial).
  finCfo: jsonb("fin_cfo"),
  // A chave pública da captura de leads do site (Marketing): vai no script do
  // formulário da empresa; só serve para CRIAR lead nesta empresa. Trocável.
  capturaChave: text("captura_chave"),
  // Implantação (CS): os negócios ganhos a partir deste dia viram card no quadro.
  // Gravado no primeiro acesso ao quadro (60 dias para trás), para o histórico
  // importado de anos atrás não entrar como implantação pendente.
  csDesde: date("cs_desde", { mode: "string" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true, updatedAt: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
