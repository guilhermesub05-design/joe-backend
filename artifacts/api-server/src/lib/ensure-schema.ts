import { pool, isDatabaseConfigured } from "@workspace/db";
import { logger } from "./logger";

// Embedded DDL generated from the Drizzle schema (drizzle-kit generate).
// Kept in sync manually: if lib/db schemas change, regenerate and update this.
// Run idempotently on boot so a fresh PostgreSQL (e.g. on Hostinger) is
// provisioned automatically — no separate migration step required on the host.
const SCHEMA_SQL = `CREATE TYPE "public"."estagio" AS ENUM('prospeccao', 'qualificado', 'negociacao', 'ganho');--> statement-breakpoint
CREATE TYPE "public"."seller_status" AS ENUM('online', 'busy', 'offline');--> statement-breakpoint
CREATE TYPE "public"."meeting_status" AS ENUM('agendada', 'concluida', 'cancelada');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "leads" (
        "id" serial PRIMARY KEY NOT NULL,
        "nome" text NOT NULL,
        "empresa" text NOT NULL,
        "email" text,
        "telefone" text,
        "valor" numeric(15, 2) DEFAULT '0' NOT NULL,
        "score" integer DEFAULT 70 NOT NULL,
        "estagio" "estagio" DEFAULT 'prospeccao' NOT NULL,
        "segmento" text,
        "faturamento" text,
        "decisor" text,
        "seller_id" integer,
        "data_criacao" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sellers" (
        "id" serial PRIMARY KEY NOT NULL,
        "name" text NOT NULL,
        "role" text NOT NULL,
        "email" text,
        "status" "seller_status" DEFAULT 'offline' NOT NULL,
        "revenue" numeric(15, 2) DEFAULT '0' NOT NULL,
        "target" numeric(15, 2) DEFAULT '15000' NOT NULL,
        "commission_rate" numeric(5, 2) DEFAULT '5' NOT NULL,
        "disc_profile" text,
        "avatar" text,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_messages" (
        "id" serial PRIMARY KEY NOT NULL,
        "user" text NOT NULL,
        "text" text NOT NULL,
        "time" text NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "settings" (
        "id" serial PRIMARY KEY NOT NULL,
        "color" text DEFAULT '#2563eb' NOT NULL,
        "photo" text,
        "pbi_url" text,
        "price_standard" integer DEFAULT 199 NOT NULL,
        "price_pro" integer DEFAULT 499 NOT NULL,
        "plan" text DEFAULT 'free' NOT NULL,
        "modules_roleta" boolean DEFAULT true NOT NULL,
        "modules_powerbi" boolean DEFAULT true NOT NULL,
        "modules_disparo" boolean DEFAULT true NOT NULL,
        "modules_automacao" boolean DEFAULT true NOT NULL,
        "wpp_token" text,
        "wpp_phone_id" text,
        "wpp_waba_id" text,
        "hubspot_token" text,
        "meta_ads_token" text,
        "google_ads_token" text,
        "meta_mensal" integer DEFAULT 50000 NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_logs" (
        "id" serial PRIMARY KEY NOT NULL,
        "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
        "operador" text NOT NULL,
        "evento" text NOT NULL,
        "detalhes" text NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
        "id" serial PRIMARY KEY NOT NULL,
        "name" text NOT NULL,
        "email" text NOT NULL,
        "password" text NOT NULL,
        "phone" text,
        "role" text DEFAULT 'vendedor' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "users_email_unique" UNIQUE("email")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lead_history" (
        "id" serial PRIMARY KEY NOT NULL,
        "lead_id" integer NOT NULL,
        "tipo" text NOT NULL,
        "titulo" text NOT NULL,
        "descricao" text,
        "operador" text DEFAULT 'Sistema' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "private_messages" (
        "id" serial PRIMARY KEY NOT NULL,
        "from_user" text NOT NULL,
        "to_user" text NOT NULL,
        "text" text NOT NULL,
        "lida" boolean DEFAULT false NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "proposals" (
        "id" serial PRIMARY KEY NOT NULL,
        "lead_id" integer,
        "titulo" text NOT NULL,
        "empresa" text NOT NULL,
        "contato" text,
        "tipo" text DEFAULT 'proposta' NOT NULL,
        "status" text DEFAULT 'rascunho' NOT NULL,
        "valor" numeric(15, 2) DEFAULT '0',
        "validade" text,
        "conteudo" text,
        "observacoes" text,
        "operador" text DEFAULT 'Admin' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meetings" (
        "id" serial PRIMARY KEY NOT NULL,
        "lead_id" integer,
        "seller_id" integer,
        "titulo" text NOT NULL,
        "descricao" text,
        "local" text,
        "scheduled_at" timestamp with time zone NOT NULL,
        "reminder_minutes" integer DEFAULT 30 NOT NULL,
        "status" "meeting_status" DEFAULT 'agendada' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notifications" (
        "id" serial PRIMARY KEY NOT NULL,
        "seller_id" integer,
        "tipo" text DEFAULT 'info' NOT NULL,
        "titulo" text NOT NULL,
        "mensagem" text,
        "meeting_id" integer,
        "lida" boolean DEFAULT false NOT NULL,
        "remind_at" timestamp with time zone,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sessions" (
        "token" text PRIMARY KEY NOT NULL,
        "user_id" integer NOT NULL,
        "name" text NOT NULL,
        "email" text NOT NULL,
        "role" text NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "products" (
        "id" serial PRIMARY KEY NOT NULL,
        "name" text NOT NULL,
        "category" text,
        "price" numeric(15, 2) DEFAULT '0' NOT NULL,
        "commission_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
        "active" boolean DEFAULT true NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales" (
        "id" serial PRIMARY KEY NOT NULL,
        "seller_id" integer NOT NULL,
        "seller_name" text NOT NULL,
        "product_id" integer,
        "product_name" text,
        "quantity" integer DEFAULT 1 NOT NULL,
        "value" numeric(15, 2) DEFAULT '0' NOT NULL,
        "commission_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
        "commission_value" numeric(15, 2) DEFAULT '0' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "push_tokens" (
        "id" serial PRIMARY KEY NOT NULL,
        "token" text NOT NULL,
        "platform" text DEFAULT 'unknown' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "push_tokens_token_unique" UNIQUE("token")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contacts" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa" text NOT NULL,
        "nome" text,
        "email" text,
        "telefone" text,
        "documento" text,
        "cargo" text,
        "segmento" text,
        "endereco" text,
        "observacoes" text,
        "seller_id" integer,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "contact_id" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "photo_url" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "company" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "channels_label" text DEFAULT 'Canais' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "plan" text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "meta_ads_token" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "google_ads_token" text;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD COLUMN IF NOT EXISTS "platform" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "attachments" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_tickets" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer,
        "assunto" text NOT NULL,
        "mensagem" text NOT NULL,
        "categoria" text DEFAULT 'geral' NOT NULL,
        "prioridade" text DEFAULT 'media' NOT NULL,
        "status" text DEFAULT 'aberto' NOT NULL,
        "autor" text NOT NULL,
        "autor_email" text,
        "resposta" text,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "lead_history" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "owner_id" integer;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "mrr" numeric(15, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "custo_marketing" numeric(15, 2) DEFAULT '5000' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "meta_leads" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "meta_reunioes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_provider" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_user" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_pass" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_from" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_host" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_port" integer;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "gemini_key" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "gemini_fallback_key" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "board_lists" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer,
        "title" text NOT NULL,
        "color" text DEFAULT '#00e5ff' NOT NULL,
        "position" integer DEFAULT 0 NOT NULL,
        "is_won" boolean DEFAULT false NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "list_id" integer;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "leads" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "sellers" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "contacts" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "products" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "sales" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "proposals" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "meetings" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "chat_messages" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "private_messages" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "notifications" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "lead_history" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "audit_logs" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
UPDATE "settings" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;`;

// Postgres error codes safe to ignore on re-runs:
// 42P07 duplicate_table, 42710 duplicate_object (enum type), 42P06 duplicate_schema.
const IGNORABLE_CODES = new Set(["42P07", "42710", "42P06"]);

export async function ensureSchema(): Promise<void> {
  if (!isDatabaseConfigured) return;

  const statements = SCHEMA_SQL.split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    try {
      await pool.query(stmt);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code && IGNORABLE_CODES.has(code)) continue;
      throw err;
    }
  }

  logger.info("Schema do banco verificado/criado.");
}
