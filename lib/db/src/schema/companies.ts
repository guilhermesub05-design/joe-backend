import { pgTable, serial, text, integer, boolean, timestamp, index, jsonb } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A empresa assinante — o inquilino
//
// Esta tabela é a fronteira do JOE como SaaS. Cada empresa que contrata recebe
// uma linha aqui e um portal zerado; tudo o que ela produz (leads, funil,
// agenda, conversas) carrega o `owner_id` dela e nunca aparece para outra.
//
// POR QUE A EMPRESA, E NÃO O USUÁRIO
//
// Antes, `owner_id` era o id de um USUÁRIO: cada login era um portal isolado.
// Isso tinha um defeito que só aparecia quando o cliente montava time — o
// gestor criava o login do vendedor, o vendedor entrava... e encontrava um CRM
// vazio, porque o portal dele era outro. Com a empresa no lugar do usuário, o
// time inteiro trabalha no mesmo acervo, e a parede fica onde ela precisa
// estar: entre empresas diferentes.
//
// O ID NÃO É SEQUENCIAL POR ACIDENTE
//
// Na migração, cada empresa nasce com o MESMO id do usuário que a fundou. Isso
// não é elegância: é o que faz a migração não reescrever um único dado. Todos
// os `owner_id` já gravados no banco apontam para ids de usuário; se as
// empresas nascessem com ids novos, cada lead, card, proposta e mensagem do
// histórico precisaria ser reescrito — e uma migração que reescreve tudo é uma
// migração que pode perder tudo. Depois do backfill a sequência é empurrada
// para além do maior id de usuário, e as empresas novas seguem normais.
// ─────────────────────────────────────────────────────────────────────────────

export const companiesTable = pgTable("companies", {
  id: serial("id").primaryKey(),
  nome: text("nome").notNull(),

  /**
   * Situação da licença.
   *
   * "ativa"    — trabalhando normalmente.
   * "suspensa" — o acesso para. Usado para inadimplência e para encerramento.
   *
   * Suspender NÃO apaga nada: os dados continuam inteiros, e reativar devolve a
   * empresa exatamente como estava. Isso é deliberado — cobrança atrasada se
   * resolve na semana seguinte, e um cliente que perdeu o histórico por três
   * dias de atraso não volta.
   */
  status: text("status").notNull().default("ativa"),

  /** Observação do dono da plataforma sobre a conta (motivo de suspensão etc.). */
  obs: text("obs"),

  /** Quem fundou: o primeiro usuário, que vira o diretor da conta. */
  fundadorId: integer("fundador_id"),

  /** As dicas do teste grátis (1º, 3º, 7º e 12º dia) — o "não quero mais receber" desliga. */
  dicasDoTeste: boolean("dicas_do_teste").notNull().default(true),
  /** O segredo do link "não quero mais receber" (sem login). */
  dicasToken: text("dicas_token"),

  // ── O cadastro feito pelo Command Center (lib/provisionar.ts) ──
  /** A razão social (o `nome` é como a empresa aparece no JOE). */
  razaoSocial: text("razao_social"),
  /** Só os 14 algarismos. Único entre as empresas (índice parcial em ensure-schema). */
  cnpj: text("cnpj"),
  /** O endereço reservado: "acme" de acme.joeapp.com.br. Único. */
  subdominio: text("subdominio"),
  /**
   * A licença sob medida, por cima do plano (lib/provisionamento-regras.ts):
   * limites { vendedores, reunioes, propostas } — número ou null (ilimitado);
   * recursos { copilot: false, whatsapp: true, … } — bloquear ou liberar.
   * A chave ausente segue o plano.
   */
  limites: jsonb("limites").$type<Record<string, number | null>>().notNull().default({}),
  recursos: jsonb("recursos").$type<Record<string, boolean>>().notNull().default({}),
  // melhorias-69: o Enterprise — o Ultra com a licença sob medida, escolhido pelo Master Admin
  // (lib/enterprise-regras.ts). A marca só vale com settings.plan = "ultra".
  enterprise: boolean("enterprise").notNull().default(false),
  /**
   * melhorias-99: o ramo (setor) da empresa — o que aparece no menu (artifacts/api-server/src/lib/ramo-regras.ts).
   * Vem do CNAE no cadastro ou da escolha em Configurações; null = todos os módulos.
   */
  ramo: text("ramo"),
  // melhorias-54: o que o plano desta empresa abria antes da escada nova (as
  // funcionalidades, as cotas e os tokens), para quem já assinava manter
  // enquanto continuar no mesmo plano (lib/licenca-sob-medida.ts). Null: nada.
  herdado: jsonb("herdado"),
  // Issue #17: o preço de fundador travado pelo Master Admin ({ plano, mensal, motivo, aprovadoPor, em, ate }) —
  // não mexe na tabela pública — e a implantação negociada do Personalizado ({ valor, motivo, aprovadoPor, em }).
  precoTravado: jsonb("preco_travado"),
  implantacaoNegociada: jsonb("implantacao_negociada"),
  /** Os dados de demonstração que o provisionamento criou (os ids, para sair inteiros depois). */
  demo: jsonb("demo").$type<Record<string, unknown> | null>(),
  /**
   * A demonstração sem cadastro (lib/demonstracao.ts): a empresa de exemplo de
   * um visitante, apagada sozinha depois desta hora. Preenchida, a empresa não
   * é cliente — fica fora do Command Center, e a porta da demonstração barra o
   * que sai do JOE (e-mail, WhatsApp, cobrança).
   */
  demonstracaoAte: timestamp("demonstracao_ate", { withTimezone: true }),

  /**
   * O cadastro pelo site espera o Master Admin (melhorias-50, lib/liberacao.ts):
   * a empresa usa o Gratuito na hora e o teste do Pro só começa quando ele
   * libera no Command Center. pendente | aprovada | recusada. Nulo = não passou
   * por isso (as antigas, as provisionadas pelo Command Center, a demonstração).
   */
  liberacao: text("liberacao"),
  liberacaoPedidaEm: timestamp("liberacao_pedida_em", { withTimezone: true }),
  liberacaoDecididaEm: timestamp("liberacao_decidida_em", { withTimezone: true }),
  liberacaoDecididaPor: text("liberacao_decidida_por"),

  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  index("companies_status_idx").on(t.status),
],
);

export type Company = typeof companiesTable.$inferSelect;

export const STATUS_EMPRESA = ["ativa", "suspensa"] as const;
export type StatusEmpresa = (typeof STATUS_EMPRESA)[number];
