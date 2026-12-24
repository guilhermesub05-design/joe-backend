import { pgTable, serial, integer, text, timestamp, index } from "drizzle-orm/pg-core";

// ── A matriz de planos, agora editável pela tela ───────────────────────────
//
// Qual plano abre qual funcionalidade. Antes isto morava só no código, em
// src/lib/plano-regras.ts; agora o código é o PADRÃO INICIAL e esta tabela é
// quem manda — o admin muda "Propostas passa a ser Pro" pelo painel de
// Funcionalidades, sem deploy.
//
// Mesmo padrão do feature_flags: a semente roda no boot e insere só as chaves
// que ainda não existem. NUNCA sobrescreve uma linha que o admin já mexeu —
// senão todo deploy desfaria as decisões comerciais dele.
//
// A queda, quando o banco não responde, é o padrão do código. É um conjunto
// conhecido, testado e conservador; inventar "libera tudo" ou "fecha tudo"
// numa instabilidade seria, de um lado, dar o Pro de graça, e do outro,
// derrubar o app de quem paga.
export const planoRecursosTable = pgTable("plano_recursos", {
  /** A mesma chave de RECURSOS no código (whatsapp, propostas, b2bai…). */
  recurso: text("recurso").primaryKey(),
  /** "free" | "standard" | "pro" — validado na rota, não aqui. */
  minimo: text("minimo").notNull(),
  /**
   * Os planos que têm a funcionalidade, cada um com a sua chave (o dono da
   * plataforma liga e desliga plano por plano, 18/10/2026). Quando vem
   * preenchido, é ele quem manda e `minimo` fica só como o menor plano da
   * lista (para quem ainda lê só o mínimo). NULL = a regra antiga: o mínimo
   * e todos os planos acima dele.
   */
  planos: text("planos").array(),
  /** Quem mudou por último, para a auditoria ter rosto. */
  alteradoPor: integer("alterado_por"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type PlanoRecurso = typeof planoRecursosTable.$inferSelect;

// ── Testes por tempo, tipo LinkedIn Premium ────────────────────────────────
//
// "30 dias de Pro para a Acme". Uma linha por concessão, e as linhas ficam:
// teste do Standard e teste do Pro são ofertas SEPARADAS, e o histórico é o
// que diz, na hora de negociar, o que aquele cliente já experimentou.
//
// Não guardamos "plano de origem" de propósito. Quando o teste acaba, a
// empresa volta para o plano CONTRATADO naquele momento — restaurar a origem
// cegamente cancelaria a assinatura de quem comprou durante a cortesia. Por
// isso aqui não existe nada a "restaurar": o teste só empresta, e o que a
// empresa contratou mora em settings.plan o tempo todo.
export const planoTestesTable = pgTable("plano_testes", {
  id: serial("id").primaryKey(),
  /** A empresa (owner_id — o mesmo id de companies). */
  ownerId: integer("owner_id").notNull(),
  /** O plano emprestado: "standard" ou "pro". */
  plano: text("plano").notNull(),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  /** Calculado no servidor a partir dos dias pedidos. Nunca vem do cliente. */
  expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
  /** Preenchido quando alguém encerra antes do prazo. Null = seguiu até o fim. */
  encerradoEm: timestamp("encerrado_em", { withTimezone: true }),
  /** O admin que concedeu. */
  concedidoPor: integer("concedido_por"),
  /** manual (o Command Center concedeu) | cadastro (o teste grátis de quem se cadastrou pelo site). */
  origem: text("origem").notNull().default("manual"),
  /** Por que foi concedido — aparece no histórico da empresa. */
  obs: text("obs"),
}, (t) => ({
  // A leitura quente é "os testes desta empresa", em toda requisição que
  // pergunta o plano. Sem índice, isso vira varredura na tabela inteira.
  porEmpresa: index("plano_testes_owner_idx").on(t.ownerId),
}));

export type PlanoTeste = typeof planoTestesTable.$inferSelect;
