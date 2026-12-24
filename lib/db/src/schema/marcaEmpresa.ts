import { pgTable, serial, integer, text, boolean, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// melhorias-82: a marca própria (White-Label) de cada empresa — o que o app mostra no lugar do JOE para quem é
// dela. Fica guardada mesmo quando a empresa perde o direito (plano, licença ou mensalidade): o app volta ao tema do
// JOE e, quando o direito volta, a marca volta igual. As imagens ficam aqui, em base64, com o tipo (PNG, JPEG, WebP).
export const marcaEmpresaTable = pgTable("marca_empresa", {
  id: serial("id").primaryKey(),
  empresaId: integer("empresa_id").notNull(),
  publicada: boolean("publicada").notNull().default(false),
  nomeExibicao: text("nome_exibicao"),
  corPrimaria: text("cor_primaria"),
  corDestaque: text("cor_destaque"),
  corFundo: text("cor_fundo"),
  corCartao: text("cor_cartao"),
  agenteNome: text("agente_nome"),
  creditosNome: text("creditos_nome"),
  ocultarJoe: boolean("ocultar_joe").notNull().default(false),
  rodapePdf: text("rodape_pdf"),
  // melhorias-83: o texto do card do link (o endereço de entrada no WhatsApp).
  ogDescricao: text("og_descricao"),
  // melhorias-92: o formato da logo no alto do menu, escolhido na tela: "redonda" (o padrão) ou "quadrada".
  logoFormato: text("logo_formato"),
  logoClara: text("logo_clara"),
  logoClaraTipo: text("logo_clara_tipo"),
  logoEscura: text("logo_escura"),
  logoEscuraTipo: text("logo_escura_tipo"),
  favicon: text("favicon"),
  faviconTipo: text("favicon_tipo"),
  versao: integer("versao").notNull().default(1),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoPor: text("atualizado_por"),
  // melhorias-84: o domínio próprio (crm.suaempresa.com.br) — o código do TXT, a situação (pendente, dns_ok, ativo),
  // o motivo em palavras simples, desde quando, a última conferência e se o Master Admin já foi avisado.
  dominio: text("dominio"),
  dominioToken: text("dominio_token"),
  dominioSituacao: text("dominio_situacao"),
  dominioMotivo: text("dominio_motivo"),
  dominioDesde: timestamp("dominio_desde", { withTimezone: true }),
  dominioConferidoEm: timestamp("dominio_conferido_em", { withTimezone: true }),
  dominioAtivoEm: timestamp("dominio_ativo_em", { withTimezone: true }),
  dominioAvisado: boolean("dominio_avisado").notNull().default(false),
}, (t) => [uniqueIndex("marca_empresa_uk").on(t.empresaId), uniqueIndex("marca_empresa_dominio_uk").on(t.dominio)]);
