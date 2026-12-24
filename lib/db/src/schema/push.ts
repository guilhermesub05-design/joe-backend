import { pgTable, serial, integer, text, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Os aparelhos que recebem as notificações no celular (lib/push.ts)
//
// Um por navegador ou celular de cada pessoa: "web" é a assinatura do Web Push
// (o navegador do computador, o Chrome do Android e o app do Google Play, que
// roda no Chrome); "apns" é o token do iPhone (o app da App Store, pela Apple).
// O endereço (endpoint do Web Push ou o token da Apple) é único: o mesmo
// navegador entrando com outra pessoa passa a ser dela. Sai com a pessoa
// (exclusão, empresa apagada) e quando o serviço diz que ele não existe mais.
// ─────────────────────────────────────────────────────────────────────────────
export const pushAparelhosTable = pgTable("push_aparelhos", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  empresaId: integer("empresa_id"),
  /** web | apns */
  tipo: text("tipo").notNull(),
  /** O endpoint do Web Push ou o token do iPhone (hex). */
  endereco: text("endereco").notNull(),
  /** Web Push: as chaves da assinatura (p256dh e auth, base64url). */
  p256dh: text("p256dh"),
  auth: text("auth"),
  /** iPhone: production | sandbox (descoberto no primeiro envio). */
  ambiente: text("ambiente"),
  /** "Chrome no Windows", "iPhone"… — para a pessoa reconhecer o aparelho. */
  rotulo: text("rotulo"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  ultimoEnvioEm: timestamp("ultimo_envio_em", { withTimezone: true }),
  falhas: integer("falhas").notNull().default(0),
},
(t) => [
  uniqueIndex("push_aparelhos_endereco_uq").on(t.endereco),
  index("push_aparelhos_user_idx").on(t.userId),
],
);

export type PushAparelho = typeof pushAparelhosTable.$inferSelect;
