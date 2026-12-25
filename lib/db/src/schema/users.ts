import { pgTable, serial, text, integer, timestamp, boolean, index, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const usersTable = pgTable("users", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  company: text("company"),
  phone: text("phone"),
  photoUrl: text("photo_url"),
  role: text("role").notNull().default("vendedor"),
  // A empresa assinante a que este login pertence — o inquilino. É o que separa
  // um cliente do outro: toda consulta do app filtra por ele. Nulo só existe no
  // instante entre o INSERT de um usuário e o arranque seguinte do servidor,
  // que completa o vínculo (ver ensure-schema).
  companyId: integer("company_id"),
  // Ligado quando alguém redefine a senha desta pessoa pedindo que ela crie a
  // própria no próximo acesso. A tela abre "Crie a sua senha" logo depois do
  // login, e a troca em "Minha conta" (PUT /me/password) desliga.
  trocarSenha: boolean("trocar_senha").notNull().default(false),
  // "Esqueci minha senha": o SHA-256 do token do link (nunca o token) e até
  // quando ele vale. Nulos fora de um pedido em andamento; usar o link, trocar
  // a senha ou ter a senha redefinida apaga os dois.
  resetTokenHash: text("reset_token_hash"),
  resetExpiraEm: timestamp("reset_expira_em", { withTimezone: true }),
  // O CONVITE de quem foi cadastrado sem senha (lib/convite.ts): o SHA-256 do
  // token do link (nunca o token) e até quando ele vale. Os dois nulos = conta
  // ativa. Data no passado = convite vencido, esperando ser reenviado.
  conviteTokenHash: text("convite_token_hash"),
  conviteExpiraEm: timestamp("convite_expira_em", { withTimezone: true }),
  // Resumo semanal por e-mail (lib/resumo-semanal.ts): null = o padrão do
  // papel (o diretor recebe, o gestor não); true/false = a escolha da pessoa,
  // feita em Meu Perfil.
  resumoSemanal: boolean("resumo_semanal"),
  // As notificações no celular que a pessoa quer (lib/push.ts): { leads, whatsapp,
  // agenda, propostas, avisos } — o que faltar vale ligado.
  notificacoes: jsonb("notificacoes").$type<Record<string, boolean>>(),
  // O aceite dos Termos de Uso e da Política de Privacidade
  // (lib/documentos-legais.ts): a versão aceita (a data do texto) e quando.
  termosVersao: text("termos_versao"),
  termosAceitosEm: timestamp("termos_aceitos_em", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // Lido a cada requisição (resolver a empresa do login) e em toda tela de
  // equipe ("quem é da minha empresa?").
  index("users_company_idx").on(t.companyId),
],
);

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, createdAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
