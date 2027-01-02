import { pool, isDatabaseConfigured } from "@workspace/db";
import { logger } from "./logger";

// Embedded DDL generated from the Drizzle schema (drizzle-kit generate).
// Kept in sync manually: if lib/db schemas change, regenerate and update this.
// Run idempotently on boot so a fresh PostgreSQL (e.g. on Hostinger) is
// provisioned automatically — no separate migration step required on the host.
//
// É o boot que monta o banco de produção, não o "pnpm push". Algumas tabelas,
// colunas e índices chegaram a existir só no Drizzle, indo para o banco pelo
// push rodado à mão (estão no fim do SCHEMA_SQL). Depois que o banco foi
// trancado (RLS ligado em toda tabela), o push passou a fazer mais do que criar
// o que falta: ele DESLIGA o RLS de todas as tabelas, porque o schema do
// Drizzle não declara RLS. Por isso: mudou o Drizzle, muda aqui também, sempre
// com IF NOT EXISTS. O teste schema-sincronizado.test.ts falha se faltar.
// ── Um dono só para o WhatsApp (lib/processos.ts) ───────────────────────────
// A vez de cada grupo de processos (os da mesma máquina e da mesma pasta de
// sessões) e o sinal de vida de cada processo, para o Command Center. Fica à
// parte porque a eleição também cria estas duas tabelas sozinha
// (garantirTabelasDosProcessos), sem esperar o resto do boot: o WhatsApp não
// pode depender de uma migração que falhou em outra tabela.
export const PROCESSOS_SQL = `CREATE TABLE IF NOT EXISTS "processo_dono" (
        "grupo" text PRIMARY KEY NOT NULL,
        "instancia" text NOT NULL,
        "pid" integer NOT NULL,
        "host" text NOT NULL,
        "versao" text NOT NULL,
        "porta" integer,
        "token" text,
        "desde" timestamp with time zone DEFAULT now() NOT NULL,
        "ate" timestamp with time zone NOT NULL,
        "pedido_por" text,
        "pedido_em" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "processos" (
        "instancia" text PRIMARY KEY NOT NULL,
        "grupo" text NOT NULL,
        "pid" integer NOT NULL,
        "host" text NOT NULL,
        "versao" text NOT NULL,
        "iniciado_em" timestamp with time zone NOT NULL,
        "visto_em" timestamp with time zone DEFAULT now() NOT NULL,
        "dono" boolean DEFAULT false NOT NULL,
        "dono_desde" timestamp with time zone,
        "dono_ate" timestamp with time zone,
        "externas" integer DEFAULT 0 NOT NULL,
        "repassadas" integer DEFAULT 0 NOT NULL,
        "recebidas" integer DEFAULT 0 NOT NULL,
        "ultima_externa" timestamp with time zone,
        "memoria_mb" integer,
        "porta_interna" boolean DEFAULT false NOT NULL,
        "encerrado_em" timestamp with time zone,
        "motivo" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "processos_grupo_idx" ON "processos" ("grupo", "visto_em");--> statement-breakpoint
-- O que cada processo descobriu sobre a hospedagem: se alcança o dono pela
-- porta interna e se enxerga o mesmo disco que ele (lib/processos.ts).
ALTER TABLE "processos" ADD COLUMN IF NOT EXISTS "diagnostico" jsonb;--> statement-breakpoint
-- A porta interna e o token do dono, em colunas que a versão anterior (que
-- repassava sem testar a porta) não lê: um processo dela ainda no ar durante a
-- publicação não repassa nada a um dono desta versão — ficaria preso.
ALTER TABLE "processo_dono" ADD COLUMN IF NOT EXISTS "porta_repasse" integer;--> statement-breakpoint
ALTER TABLE "processo_dono" ADD COLUMN IF NOT EXISTS "token_repasse" text;--> statement-breakpoint
-- O estado do WhatsApp de cada empresa, publicado pelo dono, e o pedido de
-- conectar/desconectar feito por um processo que não alcança o dono: o QR code
-- funciona não importa qual processo atenda a tela (lib/whatsapp-ponte.ts).
-- Uma linha por grupo de processos e empresa: um JOE rodando em outro lugar
-- contra o mesmo banco tem o seu próprio dono e não mexe nas linhas do outro.
CREATE TABLE IF NOT EXISTS "whatsapp_estado" (
        "grupo" text NOT NULL,
        "empresa_id" integer NOT NULL,
        "status" text DEFAULT 'disconnected' NOT NULL,
        "qr" text,
        "numero" text,
        "nome" text,
        "erro" text,
        "pareada" boolean DEFAULT false NOT NULL,
        "instancia" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "pedido" text,
        "pedido_em" timestamp with time zone,
        "pedido_atendido_em" timestamp with time zone,
        PRIMARY KEY ("grupo", "empresa_id")
);`;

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
UPDATE "settings" SET "owner_id" = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) WHERE "owner_id" IS NULL;--> statement-breakpoint
CREATE TYPE "public"."funil_stage" AS ENUM('tofu_novo', 'tofu_nutricao', 'mofu_aquecimento', 'mofu_handoff', 'bofu_humano', 'fechado_agendado', 'perdido');--> statement-breakpoint
CREATE TYPE "public"."funil_channel" AS ENUM('texto', 'voz');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_leads" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer,
        "lead_id" integer NOT NULL,
        "channel" "funil_channel" DEFAULT 'texto' NOT NULL,
        "stage" "funil_stage" DEFAULT 'tofu_novo' NOT NULL,
        "warmth_score" integer DEFAULT 0 NOT NULL,
        "context_summary" text,
        "assigned_seller_id" integer,
        "handoff_at" timestamp with time zone,
        "meeting_scheduled_at" timestamp with time zone,
        "last_message_at" timestamp with time zone,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "copiloto_ativo" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "dossie" jsonb;--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "paused_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "pause_motivo" text;--> statement-breakpoint
CREATE TYPE "public"."funil_remetente" AS ENUM('lead', 'bot', 'vendedor', 'sistema');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_mensagens" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer,
        "funil_lead_id" integer NOT NULL,
        "remetente" "funil_remetente" NOT NULL,
        "canal" "funil_channel" DEFAULT 'texto' NOT NULL,
        "texto" text NOT NULL,
        "audio_url" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "origem" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_flows" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "definicao" jsonb NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "versao" integer DEFAULT 1 NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_flow_versoes" (
        "id" serial PRIMARY KEY NOT NULL,
        "flow_id" integer NOT NULL,
        "versao" integer NOT NULL,
        "definicao" jsonb NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_lead_state" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "funil_lead_id" integer NOT NULL UNIQUE,
        "flow_id" integer NOT NULL,
        "current_node_id" text NOT NULL,
        "status" text DEFAULT 'ativo' NOT NULL,
        "contexto" jsonb DEFAULT '{}'::jsonb NOT NULL,
        "waiting_until" timestamp with time zone,
        "ultimo_erro" text,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funil_lead_state_timeout_idx" ON "funil_lead_state" ("status", "waiting_until");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_decisoes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "telefone_final" text,
        "nome" text,
        "lead_id" integer,
        "motivo" text NOT NULL,
        "detalhe" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funil_decisoes_owner_idx" ON "funil_decisoes" ("owner_id", "criado_em");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feature_flags" (
        "key" text PRIMARY KEY NOT NULL,
        "nome" text NOT NULL,
        "descricao" text,
        "ativo_padrao" boolean DEFAULT false NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feature_flag_overrides" (
        "id" serial PRIMARY KEY NOT NULL,
        "flag_key" text NOT NULL,
        "owner_id" integer NOT NULL,
        "habilitado" boolean NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "feature_flag_overrides_flag_owner_idx" ON "feature_flag_overrides" ("flag_key", "owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feature_flag_empresas" (
        "id" serial PRIMARY KEY NOT NULL,
        "flag_key" text NOT NULL,
        "empresa_id" integer NOT NULL,
        "habilitado" boolean NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "feature_flag_empresas_uk" ON "feature_flag_empresas" ("flag_key", "empresa_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "marca_empresa" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa_id" integer NOT NULL,
        "publicada" boolean DEFAULT false NOT NULL,
        "nome_exibicao" text,
        "cor_primaria" text,
        "cor_destaque" text,
        "cor_fundo" text,
        "cor_cartao" text,
        "agente_nome" text,
        "creditos_nome" text,
        "ocultar_joe" boolean DEFAULT false NOT NULL,
        "rodape_pdf" text,
        "logo_clara" text,
        "logo_clara_tipo" text,
        "logo_escura" text,
        "logo_escura_tipo" text,
        "favicon" text,
        "favicon_tipo" text,
        "versao" integer DEFAULT 1 NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_por" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "marca_empresa_uk" ON "marca_empresa" ("empresa_id");--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "og_descricao" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "logo_formato" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_token" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_situacao" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_motivo" text;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_desde" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_conferido_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_ativo_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marca_empresa" ADD COLUMN IF NOT EXISTS "dominio_avisado" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "marca_empresa_dominio_uk" ON "marca_empresa" ("dominio");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "funil_aprovacoes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "funil_lead_id" integer NOT NULL,
        "flow_id" integer NOT NULL,
        "telefone" text,
        "lead_nome" text,
        "status" text DEFAULT 'pendente' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "decided_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funil_aprovacoes_pendentes_idx" ON "funil_aprovacoes" ("owner_id", "status");--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "obs" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "openai_key" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "anthropic_key" text;--> statement-breakpoint
-- Meta e investimento INFORMADOS pela empresa (ver schema/settings.ts). Quem
-- já tinha mexido nos números (diferentes de 50 mil / 5 mil) informou; quem
-- não mexeu fica "a definir". Os dois UPDATE só promovem: repetir no boot não
-- desfaz nada, e só o POST /settings grava esses números.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "meta_definida" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "custo_definido" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "settings" SET "meta_definida" = true WHERE NOT "meta_definida" AND "meta_mensal" <> 50000;--> statement-breakpoint
UPDATE "settings" SET "custo_definido" = true WHERE NOT "custo_definido" AND "custo_marketing" <> 5000;--> statement-breakpoint
-- Resumo semanal por e-mail: a escolha de cada pessoa e o que já saiu.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "resumo_semanal" boolean;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "resumos_semanais" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "user_id" integer NOT NULL,
        "semana" text NOT NULL,
        "status" text DEFAULT 'enviando' NOT NULL,
        "erro" text,
        "tentativas" integer DEFAULT 1 NOT NULL,
        "tentativa_em" timestamp with time zone DEFAULT now() NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "enviado_em" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "resumos_semanais_pessoa_semana_idx" ON "resumos_semanais" ("user_id", "semana");--> statement-breakpoint
-- Verificação em duas etapas (TOTP): numa tabela à parte de users, de propósito.
CREATE TABLE IF NOT EXISTS "dois_fatores" (
        "user_id" integer PRIMARY KEY NOT NULL,
        "segredo" text,
        "pendente" text,
        "ativo_em" timestamp with time zone,
        "recuperacao" text DEFAULT '[]' NOT NULL,
        "ultimo_passo" integer,
        "desafio_hash" text,
        "desafio_expira" timestamp with time zone,
        "desafio_tentativas" integer DEFAULT 0 NOT NULL,
        "falhas" integer DEFAULT 0 NOT NULL,
        "bloqueado_ate" timestamp with time zone,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dois_fatores_desafio_idx" ON "dois_fatores" ("desafio_hash");--> statement-breakpoint
-- melhorias-94, "Perdi o celular": o link do e-mail que desliga a verificação (só o hash; 30 min, uma vez só).
ALTER TABLE "dois_fatores" ADD COLUMN IF NOT EXISTS "link_hash" text;--> statement-breakpoint
ALTER TABLE "dois_fatores" ADD COLUMN IF NOT EXISTS "link_expira" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dois_fatores_link_idx" ON "dois_fatores" ("link_hash");--> statement-breakpoint
-- As visitas do Master Admin às empresas dos clientes (o cliente vê).
CREATE TABLE IF NOT EXISTS "acessos_plataforma" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa_id" integer NOT NULL,
        "user_id" integer NOT NULL,
        "nome" text NOT NULL,
        "inicio" timestamp with time zone DEFAULT now() NOT NULL,
        "fim" timestamp with time zone DEFAULT now() NOT NULL,
        "leituras" integer DEFAULT 0 NOT NULL,
        "alteracoes" integer DEFAULT 0 NOT NULL,
        "areas" text DEFAULT '[]' NOT NULL,
        "areas_alteradas" text DEFAULT '[]' NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acessos_plataforma_empresa_idx" ON "acessos_plataforma" ("empresa_id", "fim");--> statement-breakpoint
-- A memoria de objecoes de cada negocio (lib/objecoes.ts).
CREATE TABLE IF NOT EXISTS "objecoes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "lead_id" integer NOT NULL,
        "categoria" text NOT NULL,
        "texto" text NOT NULL,
        "status" text DEFAULT 'aberta' NOT NULL,
        "avaliacao" text,
        "resposta" text,
        "contorno" text,
        "origem" text DEFAULT 'manual' NOT NULL,
        "reuniao_id" integer,
        "historico_id" integer,
        "user_id" integer,
        "operador" text DEFAULT 'JOE' NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "resolvida_em" timestamp with time zone,
        "resolvida_por" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "objecoes_lead_idx" ON "objecoes" ("lead_id", "criado_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "objecoes_owner_idx" ON "objecoes" ("owner_id", "status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "objecoes_reuniao_idx" ON "objecoes" ("reuniao_id");--> statement-breakpoint
-- A assinatura paga de cada empresa (Asaas) e os avisos que chegam dele.
CREATE TABLE IF NOT EXISTS "assinaturas" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa_id" integer NOT NULL,
        "gateway" text DEFAULT 'asaas' NOT NULL,
        "cliente_gateway" text,
        "assinatura_gateway" text,
        "plano" text NOT NULL,
        "valor" numeric(12, 2) NOT NULL,
        "status" text DEFAULT 'pendente' NOT NULL,
        "proximo_vencimento" text,
        "link_pagamento" text,
        "vencida_desde" timestamp with time zone,
        "ultimo_pagamento_em" timestamp with time zone,
        "plano_ate" timestamp with time zone,
        "suspendeu_empresa" boolean DEFAULT false NOT NULL,
        "contratado_por" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assinaturas_empresa_uk" ON "assinaturas" ("empresa_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assinaturas_gateway_idx" ON "assinaturas" ("assinatura_gateway");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cobranca_eventos" (
        "id" serial PRIMARY KEY NOT NULL,
        "evento_id" text NOT NULL,
        "tipo" text NOT NULL,
        "empresa_id" integer,
        "assinatura_gateway" text,
        "pagamento_gateway" text,
        "efeito" text,
        "processado" boolean DEFAULT false NOT NULL,
        "erro" text,
        "payload" jsonb,
        "recebido_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cobranca_eventos_evento_uk" ON "cobranca_eventos" ("evento_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cobranca_eventos_empresa_idx" ON "cobranca_eventos" ("empresa_id", "recebido_em");--> statement-breakpoint
-- Marcas da plataforma (lib/ambiente.ts): o domínio público que este banco atende.
CREATE TABLE IF NOT EXISTS "plataforma_marcas" (
        "chave" text PRIMARY KEY NOT NULL,
        "valor" text NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- Fechamento de comissões (routes/commissions.ts): o e-mail do financeiro
-- guardado e os fechamentos já enviados.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "comissao_email_financeiro" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "comissao_envios" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "inicio" text NOT NULL,
        "fim" text NOT NULL,
        "para" text DEFAULT '' NOT NULL,
        "total_comissao" numeric(15, 2) DEFAULT '0' NOT NULL,
        "qtd_vendas" integer DEFAULT 0 NOT NULL,
        "enviado_por" text DEFAULT '' NOT NULL,
        "enviado_por_id" integer,
        "enviado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "comissao_envios_periodo_idx" ON "comissao_envios" ("owner_id", "inicio", "fim");--> statement-breakpoint
-- Notificação só da diretoria: o pedido de upgrade do gestor (routes/plano.ts).
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "para_diretoria" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Command Center: a reautenticação do Master Admin (lib/elevacao.ts), os
-- ajustes da plataforma (interruptores, cotas), o consumo de IA por dia e a
-- lápide das empresas apagadas a pedido (LGPD).
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "elevado_ate" timestamp with time zone;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plataforma_ajustes" (
        "chave" text PRIMARY KEY NOT NULL,
        "valor" jsonb NOT NULL,
        "alterado_por" text DEFAULT '' NOT NULL,
        "alterado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_consumo" (
        "dia" text NOT NULL,
        "provedor" text NOT NULL,
        "modelo" text DEFAULT '' NOT NULL,
        "origem" text DEFAULT 'plataforma' NOT NULL,
        "chamadas" integer DEFAULT 0 NOT NULL,
        "falhas" integer DEFAULT 0 NOT NULL,
        "tokens_entrada" bigint DEFAULT 0 NOT NULL,
        "tokens_saida" bigint DEFAULT 0 NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("dia", "provedor", "modelo", "origem")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "empresas_apagadas" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa_id" integer NOT NULL,
        "nome" text NOT NULL,
        "motivo" text,
        "linhas" jsonb NOT NULL,
        "apagada_por" text NOT NULL,
        "apagada_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- A auditoria da plataforma: a marca e a empresa de que o evento trata.
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "plataforma" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "empresa_id" integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_plataforma_idx" ON "audit_logs" ("plataforma", "id");--> statement-breakpoint

-- ════════════════════════════════════════════════════════════════════════════
-- A EMPRESA VIRA O INQUILINO
--
-- Tudo aqui e idempotente e NAO reescreve nenhum dado existente. A ordem
-- importa: cria a tabela, faz nascer uma empresa para cada usuario com o MESMO
-- id dele, so entao empurra a sequencia. Cada passo sozinho e seguro de repetir.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "companies" (
        "id" serial PRIMARY KEY NOT NULL,
        "nome" text NOT NULL,
        "status" text DEFAULT 'ativa' NOT NULL,
        "obs" text,
        "fundador_id" integer,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "companies_status_idx" ON "companies" ("status");--> statement-breakpoint
-- O cadastro feito pelo Command Center (provisionar uma empresa): a identidade
-- fiscal, o endereco reservado e a licenca sob medida por cima do plano.
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "razao_social" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "cnpj" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "subdominio" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "limites" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "recursos" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- melhorias-54: a herança de quem já assinava antes da escada nova (lib/planos-m54.ts).
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "herdado" jsonb;--> statement-breakpoint
-- melhorias-55: o servidor IMAP do e-mail do domínio da empresa (a aba E-mail lê a caixa).
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_imap_host" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "email_imap_port" integer;--> statement-breakpoint
-- melhorias-62: os modelos de e-mail da equipe e o "Enviar mais tarde" (lib/emails-agendados.ts).
CREATE TABLE IF NOT EXISTS "email_modelos" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"nome" text NOT NULL,
	"assunto" text DEFAULT '' NOT NULL,
	"corpo" text DEFAULT '' NOT NULL,
	"criado_por" integer,
	"criado_por_nome" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_modelos_nome_uq" ON "email_modelos" ("owner_id", lower("nome"));--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_agendados" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"user_id" integer,
	"seller_id" integer,
	"operador" text,
	"enviar_em" timestamp with time zone NOT NULL,
	"dados" jsonb NOT NULL,
	"para" text DEFAULT '' NOT NULL,
	"assunto" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'agendado' NOT NULL,
	"erro" text,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"pego_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"enviado_em" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_agendados_fila_idx" ON "email_agendados" ("status", "enviar_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_agendados_owner_idx" ON "email_agendados" ("owner_id", "enviar_em");--> statement-breakpoint
-- melhorias-66: a sequência de e-mails (lib/email-sequencias.ts).
CREATE TABLE IF NOT EXISTS "email_sequencias" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"nome" text NOT NULL,
	"passos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_por" integer,
	"criado_por_nome" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_sequencias_owner_idx" ON "email_sequencias" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_sequencia_leads" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"sequencia_id" integer NOT NULL,
	"nome" text DEFAULT '' NOT NULL,
	"passos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lead_id" integer NOT NULL,
	"user_id" integer,
	"seller_id" integer,
	"operador" text DEFAULT '' NOT NULL,
	"para" text NOT NULL,
	"passo" integer DEFAULT 0 NOT NULL,
	"proximo_em" timestamp with time zone,
	"status" text DEFAULT 'ativa' NOT NULL,
	"motivo" text,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"pego_em" timestamp with time zone,
	"primeiro_assunto" text,
	"ultimo_message_id" text,
	"ultimo_envio_em" timestamp with time zone,
	"iniciado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_sequencia_leads_fila_idx" ON "email_sequencia_leads" ("status", "proximo_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_sequencia_leads_lead_idx" ON "email_sequencia_leads" ("owner_id", "lead_id");--> statement-breakpoint
-- melhorias-65: as visitas na rua (routes/prospeccao.ts).
CREATE TABLE IF NOT EXISTS "visitas" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"lead_id" integer NOT NULL,
	"seller_id" integer,
	"user_id" integer,
	"quem" text DEFAULT '' NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"precisao" integer,
	"distancia" integer,
	"resultado" text DEFAULT '' NOT NULL,
	"nota" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "visitas_owner_idx" ON "visitas" ("owner_id", "criado_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "visitas_lead_idx" ON "visitas" ("lead_id");--> statement-breakpoint
-- melhorias-64: o lembrete de resposta (lib/email-lembretes.ts).
CREATE TABLE IF NOT EXISTS "email_lembretes" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"lead_id" integer NOT NULL,
	"user_id" integer,
	"para" text NOT NULL,
	"assunto" text DEFAULT '' NOT NULL,
	"message_id" text,
	"dias" integer NOT NULL,
	"enviado_em" timestamp with time zone NOT NULL,
	"vence_em" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'aguardando' NOT NULL,
	"pego_em" timestamp with time zone,
	"avisado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_lembretes_fila_idx" ON "email_lembretes" ("status", "vence_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_lembretes_owner_idx" ON "email_lembretes" ("owner_id", "status");--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "demo" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "companies_cnpj_uq" ON "companies" ("cnpj") WHERE "cnpj" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "companies_subdominio_uq" ON "companies" ("subdominio") WHERE "subdominio" IS NOT NULL;--> statement-breakpoint
-- A migracao de outro CRM (lib/migracao-fila.ts): a fila de importacoes e as
-- linhas do arquivo a espera do processador. Uma empresa processa UMA de cada
-- vez (o indice unico parcial): dois cliques em "Importar" viram duas na fila.
CREATE TABLE IF NOT EXISTS "importacoes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "criado_por" integer,
        "criado_por_nome" text NOT NULL,
        "gestao" boolean DEFAULT false NOT NULL,
        "vendedor_id" integer,
        "tipo" text NOT NULL,
        "fonte" text NOT NULL,
        "arquivo_nome" text,
        "status" text DEFAULT 'recebendo' NOT NULL,
        "total" integer DEFAULT 0 NOT NULL,
        "recebidas" integer DEFAULT 0 NOT NULL,
        "processadas" integer DEFAULT 0 NOT NULL,
        "criados" integer DEFAULT 0 NOT NULL,
        "atualizados" integer DEFAULT 0 NOT NULL,
        "ignorados" integer DEFAULT 0 NOT NULL,
        "erros" integer DEFAULT 0 NOT NULL,
        "mapa" jsonb DEFAULT '{}'::jsonb NOT NULL,
        "opcoes" jsonb DEFAULT '{}'::jsonb NOT NULL,
        "cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
        "detalhes" jsonb DEFAULT '{}'::jsonb NOT NULL,
        "erro" text,
        "cancelar" boolean DEFAULT false NOT NULL,
        "worker" text,
        "batimento" timestamp with time zone,
        "iniciada_em" timestamp with time zone,
        "concluida_em" timestamp with time zone,
        "avisado" boolean DEFAULT false NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "importacoes_owner_idx" ON "importacoes" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "importacoes_status_idx" ON "importacoes" ("status", "id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "importacoes_uma_por_empresa" ON "importacoes" ("owner_id") WHERE "status" = 'processando';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "importacao_linhas" (
        "id" bigserial PRIMARY KEY NOT NULL,
        "importacao_id" integer NOT NULL,
        "n" integer NOT NULL,
        "dados" jsonb NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "importacao_linhas_imp_idx" ON "importacao_linhas" ("importacao_id", "id");--> statement-breakpoint
-- De onde veio o negocio / o contato importado, e o id dele la: o par e unico
-- por empresa, e e ele que impede a mesma migracao de duplicar a base.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "externo_origem" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "externo_id" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "importacao_id" integer;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "importado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "arquivado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "arquivado_motivo" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_arquivado_idx" ON "leads" ("owner_id") WHERE "arquivado_em" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "leads_externo_uq" ON "leads" ("owner_id", "externo_origem", "externo_id") WHERE "externo_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "externo_origem" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "externo_id" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "importacao_id" integer;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contacts_externo_uq" ON "contacts" ("owner_id", "externo_origem", "externo_id") WHERE "externo_id" IS NOT NULL;--> statement-breakpoint
-- A precificacao de cada produto (custo, despesas, margem) e os padroes da empresa.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "custo_aquisicao" numeric(15, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "frete_entrada" numeric(15, 2);--> statement-breakpoint
-- A precificação por peso (melhorias-52, lib/peso-regras.ts).
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "unidade" text DEFAULT 'un' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "ficha" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "porcoes" jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "produto_orcamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "product_id" integer,
        "produto_nome" text NOT NULL,
        "cliente" text NOT NULL,
        "gramas" integer NOT NULL,
        "embalagem" numeric(15, 2) DEFAULT '0' NOT NULL,
        "custo" numeric(15, 2) NOT NULL,
        "preco" numeric(15, 2) NOT NULL,
        "detalhe" jsonb,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "produto_orcamentos_owner_idx" ON "produto_orcamentos" ("owner_id", "criado_em");--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "dv_impostos" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "dv_taxas" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "dv_frete_saida" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "df_percentual" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "margem_alvo" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "precificado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "precificacao_padrao" jsonb;--> statement-breakpoint
-- Os impostos sobre a venda um a um (products.impostos, pontos-base); dv_impostos guarda a soma.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "impostos" jsonb;--> statement-breakpoint
-- As taxas da adquirente por forma de pagamento (credito, debito, pix) e a forma que entra no preco; dv_taxas guarda a da forma.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "taxas" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "forma_pagamento" text;--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- HUB FINANCEIRO (lib/db/src/schema/financeiro.ts)
--
-- O diretorio de recebedores (fornecedores e parceiros do split) e os
-- lancamentos (contas a pagar e a receber, e o caixa). Da empresa (owner_id) e
-- so da gestao; nascem com RLS ligado pela tranca do boot, como toda tabela
-- nossa. As travas (CHECK) repetem no banco as regras que o servidor ja
-- confere: tipo e situacao conhecidos, valores positivos, e "liquidado" sempre
-- com o dia do pagamento.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "fin_recebedores" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "razao_social" text,
        "documento" text NOT NULL,
        "documento_tipo" text NOT NULL,
        "pix_tipo" text,
        "pix_chave" text,
        "banco" text,
        "agencia" text,
        "conta" text,
        "conta_tipo" text,
        "repasse_padrao" numeric(5, 2),
        "pix_alterado_em" timestamp with time zone,
        "pix_alterado_por_nome" text,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_por" integer,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "fin_recebedores_documento_ck" CHECK ("documento_tipo" IN ('cpf', 'cnpj'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fin_recebedores_documento_uq" ON "fin_recebedores" ("owner_id", "documento");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fin_lancamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "tipo" text NOT NULL,
        "origem" text DEFAULT 'manual' NOT NULL,
        "descricao" text NOT NULL,
        "categoria" text,
        "valor" numeric(15, 2) NOT NULL,
        "taxa" numeric(15, 2) DEFAULT '0' NOT NULL,
        "taxa_quem" text,
        "fatia" numeric(15, 2),
        "vencimento" date NOT NULL,
        "status" text DEFAULT 'pendente' NOT NULL,
        "liquidado_em" date,
        "liquidado_por" integer,
        "liquidado_por_nome" text,
        "recebedor_id" integer,
        "recebimento_id" integer,
        "split" jsonb,
        "chave" text,
        "criado_por" integer,
        "criado_por_nome" text NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "fin_lancamentos_tipo_ck" CHECK ("tipo" IN ('receita', 'despesa')),
        CONSTRAINT "fin_lancamentos_origem_ck" CHECK ("origem" IN ('manual', 'split')),
        CONSTRAINT "fin_lancamentos_status_ck" CHECK ("status" IN ('pendente', 'liquidado')),
        CONSTRAINT "fin_lancamentos_valores_ck" CHECK ("valor" > 0 AND "taxa" >= 0 AND ("fatia" IS NULL OR "fatia" > 0)),
        CONSTRAINT "fin_lancamentos_taxa_quem_ck" CHECK ("taxa_quem" IS NULL OR "taxa_quem" IN ('parceiro', 'empresa')),
        CONSTRAINT "fin_lancamentos_liquidado_ck" CHECK (("status" = 'liquidado') = ("liquidado_em" IS NOT NULL))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fin_lancamentos_owner_status_idx" ON "fin_lancamentos" ("owner_id", "status", "vencimento");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fin_lancamentos_owner_liquidado_idx" ON "fin_lancamentos" ("owner_id", "liquidado_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fin_lancamentos_owner_recebimento_idx" ON "fin_lancamentos" ("owner_id", "recebimento_id");--> statement-breakpoint
-- A chave de envio: o mesmo cadastro reenviado (a resposta se perdeu, a pessoa
-- clicou de novo) não grava duas vezes. Única por empresa quando presente.
ALTER TABLE "fin_lancamentos" ADD COLUMN IF NOT EXISTS "chave" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fin_lancamentos_chave_uq" ON "fin_lancamentos" ("owner_id", "chave") WHERE "chave" IS NOT NULL;--> statement-breakpoint
-- O ponto de partida do caixa: o saldo da conta num dia.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "fin_saldo_inicial" numeric(15, 2);--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "fin_saldo_inicial_em" date;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "fin_cfo" jsonb;--> statement-breakpoint
ALTER TABLE "fin_lancamentos" ADD COLUMN IF NOT EXISTS "lead_id" integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fin_lancamentos_owner_lead_idx" ON "fin_lancamentos" ("owner_id", "lead_id");--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- A TRILHA DE AUDITORIA FINANCEIRA (financial_audit_logs)
--
-- So de insercao e encadeada (lib/db/src/schema/financeiro.ts). O gatilho
-- recusa UPDATE, DELETE e TRUNCATE para QUALQUER papel, inclusive o do proprio
-- servidor. A unica porta e apagar a empresa inteira a pedido (LGPD), dentro
-- da transacao de lib/apagar-empresa.ts, que marca joe.apagar_trilha_de com o
-- id dela -- e so as linhas DELA saem.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "financial_audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	"user_id" integer,
	"user_nome" text NOT NULL,
	"user_email" text,
	"user_papel" text,
	"ip_address" text,
	"action_type" text NOT NULL,
	"alvo_tipo" text,
	"alvo_id" integer,
	"descricao" text NOT NULL,
	"valor_centavos" bigint,
	"alerta" boolean DEFAULT false NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"hash_anterior" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "financial_audit_logs_seq_ck" CHECK ("seq" > 0),
	CONSTRAINT "financial_audit_logs_hash_ck" CHECK ("hash" ~ '^[0-9a-f]{64}$' AND "hash_anterior" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "financial_audit_logs_seq_uq" ON "financial_audit_logs" ("owner_id", "seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "financial_audit_logs_owner_ts_idx" ON "financial_audit_logs" ("owner_id", "timestamp");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "financial_audit_logs_so_insercao"() RETURNS trigger LANGUAGE plpgsql AS $trilha$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."owner_id"::text = current_setting('joe.apagar_trilha_de', true) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'financial_audit_logs e so de insercao: % recusado', TG_OP USING ERRCODE = '42501';
END
$trilha$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "financial_audit_logs_sem_alterar" BEFORE UPDATE OR DELETE ON "financial_audit_logs" FOR EACH ROW EXECUTE FUNCTION "financial_audit_logs_so_insercao"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "financial_audit_logs_sem_truncate" BEFORE TRUNCATE ON "financial_audit_logs" FOR EACH STATEMENT EXECUTE FUNCTION "financial_audit_logs_so_insercao"();--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "financial_audit_logs" FROM PUBLIC;--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- MARKETING & TRAFEGO (lib/db/src/schema/marketing.ts): as campanhas, o gasto
-- por dia, as UTMs de cada lead e a chave da captura do site.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "mkt_campanhas" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"nome" text NOT NULL,
	"canal" text NOT NULL,
	"utm_campaign" text NOT NULL,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_por" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mkt_campanhas_canal_ck" CHECK ("canal" IN ('google_ads','meta_ads','linkedin_ads','tiktok_ads','outro')),
	CONSTRAINT "mkt_campanhas_utm_ck" CHECK ("utm_campaign" <> '' AND "utm_campaign" = lower("utm_campaign"))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mkt_campanhas_utm_uq" ON "mkt_campanhas" ("owner_id", "utm_campaign");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mkt_gastos" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"campanha_id" integer NOT NULL,
	"data" date NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"origem" text NOT NULL,
	"chave" text,
	"criado_por" integer,
	"criado_por_nome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mkt_gastos_valor_ck" CHECK ("valor" >= 0),
	CONSTRAINT "mkt_gastos_origem_ck" CHECK ("origem" IN ('manual','csv'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mkt_gastos_owner_data_idx" ON "mkt_gastos" ("owner_id", "data");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mkt_gastos_owner_campanha_idx" ON "mkt_gastos" ("owner_id", "campanha_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mkt_gastos_chave_uq" ON "mkt_gastos" ("owner_id", "chave") WHERE "chave" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "utm_source" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "utm_medium" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "utm_campaign" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "utm_content" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "utm_term" text;--> statement-breakpoint
-- A prospecção na rua (melhorias-53, lib/prospeccao-regras.ts): CNPJ, razão social, endereço em partes e o ponto no mapa.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "cnpj" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "razao_social" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "endereco" jsonb;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "latitude" double precision;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "longitude" double precision;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "place_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_owner_place_idx" ON "leads" ("owner_id", "place_id") WHERE "place_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "captura_chave" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "settings_captura_chave_uq" ON "settings" ("captura_chave") WHERE "captura_chave" IS NOT NULL;--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- IMPLANTACAO / CUSTOMER SUCCESS (lib/db/src/schema/cs.ts): um card por
-- negocio ganho, as fases do onboarding e o historico de cada implantacao.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "cs_implantacoes" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"lead_id" integer NOT NULL,
	"cliente" text NOT NULL,
	"contato" text,
	"valor" numeric(15, 2) DEFAULT '0' NOT NULL,
	"vendedor_id" integer,
	"responsavel_id" integer,
	"fase" text DEFAULT 'kickoff' NOT NULL,
	"fase_desde" timestamp with time zone DEFAULT now() NOT NULL,
	"kickoff_em" date,
	"sentimento" text,
	"ultimo_contato_em" timestamp with time zone,
	"notas" text,
	"ganho_em" timestamp with time zone NOT NULL,
	"concluida_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cs_implantacoes_fase_ck" CHECK ("fase" IN ('kickoff','treinamento','configuracao','adocao')),
	CONSTRAINT "cs_implantacoes_sentimento_ck" CHECK ("sentimento" IS NULL OR "sentimento" IN ('positivo','neutro','negativo'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cs_implantacoes_lead_uq" ON "cs_implantacoes" ("owner_id", "lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cs_implantacoes_owner_fase_idx" ON "cs_implantacoes" ("owner_id", "fase");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cs_registros" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"implantacao_id" integer NOT NULL,
	"tipo" text NOT NULL,
	"canal" text,
	"texto" text NOT NULL,
	"user_id" integer,
	"user_nome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cs_registros_tipo_ck" CHECK ("tipo" IN ('criada','fase','contato','responsavel','sentimento'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cs_registros_impl_idx" ON "cs_registros" ("owner_id", "implantacao_id", "created_at");--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "cs_desde" date;--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- CARTEIRA / FARMING (lib/db/src/schema/carteira.ts): um cliente por negocio
-- ganho, o historico de cada conta e as rodadas do Radar de Upsell & Churn.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "cart_contas" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"lead_id" integer NOT NULL,
	"cliente" text NOT NULL,
	"contato" text,
	"mrr" numeric(15, 2) DEFAULT '0' NOT NULL,
	"responsavel_id" integer,
	"renovacao_em" date,
	"sentimento" text,
	"status" text DEFAULT 'ativo' NOT NULL,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	"ultimo_contato_em" timestamp with time zone,
	"notas" text,
	"ganho_em" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cart_contas_mrr_ck" CHECK ("mrr" >= 0),
	CONSTRAINT "cart_contas_status_ck" CHECK ("status" IN ('ativo','cancelado')),
	CONSTRAINT "cart_contas_sentimento_ck" CHECK ("sentimento" IS NULL OR "sentimento" IN ('positivo','neutro','negativo'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cart_contas_lead_uq" ON "cart_contas" ("owner_id", "lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cart_contas_owner_status_idx" ON "cart_contas" ("owner_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cart_registros" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"conta_id" integer NOT NULL,
	"tipo" text NOT NULL,
	"canal" text,
	"texto" text NOT NULL,
	"user_id" integer,
	"user_nome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cart_registros_tipo_ck" CHECK ("tipo" IN ('criada','contato','mrr','responsavel','renovacao','sentimento','status'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cart_registros_conta_idx" ON "cart_registros" ("owner_id", "conta_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cart_radar" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"gerado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"gerado_por" integer,
	"gerado_por_nome" text,
	"contas" integer DEFAULT 0 NOT NULL,
	"resultado" jsonb NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cart_radar_owner_idx" ON "cart_radar" ("owner_id", "gerado_em");--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "company_id" integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_company_idx" ON "users" ("company_id");--> statement-breakpoint

-- O CORACAO DA MIGRACAO.
--
-- Cada usuario que ja existe vira uma empresa com o MESMO id. Isso preserva o
-- passado inteiro: hoje owner_id guarda id de usuario, entao todo lead, card,
-- proposta e mensagem ja gravados continuam apontando para a empresa certa, sem
-- uma unica linha ser reescrita. Se as empresas nascessem com ids novos, seria
-- preciso reescrever owner_id em treze tabelas -- e uma migracao que reescreve
-- tudo e uma migracao que pode perder tudo.
--
-- ON CONFLICT DO NOTHING deixa rodar de novo sem duplicar: este arquivo executa
-- em TODO arranque do servidor.
--
-- E JUSTAMENTE POR RODAR EM TODO ARRANQUE, so vale para quem AINDA NAO TEM
-- empresa. Sem o filtro, cada vendedor criado depois da migracao ganhava, no
-- boot seguinte, uma empresa "fantasma" com o id dele e o nome da empresa de
-- verdade ("Acme Distribuidora" duas, tres vezes na lista de assinantes).
INSERT INTO "companies" ("id", "nome", "fundador_id")
SELECT u."id", COALESCE(NULLIF(TRIM(u."company"), ''), u."name"), u."id"
FROM "users" u
WHERE u."company_id" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = u."id")
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

-- Liga o usuario sem empresa a empresa DELE -- a que tem o id dele e foi
-- fundada por ele. Antes era "company_id = id" sem conferir nada: um login sem
-- empresa cujo id coincidisse com o de uma empresa de OUTRO cliente entrava
-- nela, com acesso a tudo. Sem a empresa certa, fica sem empresa, e sem
-- empresa o attachOwner nao mostra nada (falha fechado).
UPDATE "users" u SET "company_id" = u."id"
WHERE u."company_id" IS NULL
  AND EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = u."id" AND c."fundador_id" = u."id");--> statement-breakpoint

-- A sequencia precisa ficar acima do maior id ja usado, senao a PROXIMA empresa
-- criada tentaria nascer com id 1 e bateria de frente com a do usuario 1.
SELECT setval(pg_get_serial_sequence('companies', 'id'),
              GREATEST((SELECT COALESCE(MAX("id"), 1) FROM "companies"), 1));--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "user_permissions" (
        "id" serial PRIMARY KEY NOT NULL,
        "user_id" integer NOT NULL,
        "company_id" integer NOT NULL,
        "modulo" text NOT NULL,
        "permitido" boolean NOT NULL,
        "updated_by" integer,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_permissions_user_idx" ON "user_permissions" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_permissions_par_uk" ON "user_permissions" ("user_id", "modulo");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plano_recursos" (
        "recurso" text PRIMARY KEY NOT NULL,
        "minimo" text NOT NULL,
        "alterado_por" integer,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "plano_recursos" ADD COLUMN IF NOT EXISTS "planos" text[];--> statement-breakpoint
-- melhorias-51: o Business entra no alto da escada. As linhas com chave por plano
-- (planos) foram gravadas antes de ele existir: ele herda as chaves do Pro, uma
-- vez só (a marca em plataforma_ajustes). Depois disso, o painel decide.
UPDATE "plano_recursos" SET "planos" = array_append("planos", 'business')
 WHERE "planos" IS NOT NULL AND 'pro' = ANY("planos") AND NOT ('business' = ANY("planos"))
   AND NOT EXISTS (SELECT 1 FROM "plataforma_ajustes" WHERE "chave" = 'matriz_com_business');--> statement-breakpoint
INSERT INTO "plataforma_ajustes" ("chave", "valor", "alterado_por") VALUES ('matriz_com_business', '"melhorias-51"'::jsonb, 'melhorias-51')
 ON CONFLICT ("chave") DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plano_testes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "plano" text NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "expira_em" timestamp with time zone NOT NULL,
        "encerrado_em" timestamp with time zone,
        "concedido_por" integer,
        "obs" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plano_testes_owner_idx" ON "plano_testes" ("owner_id");--> statement-breakpoint
-- O teste grátis do cadastro pelo site e os lembretes dele (venda de licenças, item 2).
ALTER TABLE "plano_testes" ADD COLUMN IF NOT EXISTS "origem" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "dicas_do_teste" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "enterprise" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- melhorias-99: o ramo da empresa (o menu do setor); null = todos os módulos.
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "ramo" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "dicas_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "companies_dicas_token_uq" ON "companies" ("dicas_token") WHERE "dicas_token" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teste_lembretes" (
	"id" serial PRIMARY KEY NOT NULL,
	"teste_id" integer NOT NULL,
	"owner_id" integer NOT NULL,
	"dia" integer NOT NULL,
	"canal" text NOT NULL,
	"status" text DEFAULT 'enviando' NOT NULL,
	"tentativas" integer DEFAULT 1 NOT NULL,
	"tentativa_em" timestamp with time zone DEFAULT now() NOT NULL,
	"enviado_em" timestamp with time zone,
	"erro" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teste_lembretes_canal_ck" CHECK ("canal" IN ('email','whatsapp')),
	CONSTRAINT "teste_lembretes_status_ck" CHECK ("status" IN ('enviando','enviado','erro','pulado','sem_canal'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "teste_lembretes_uq" ON "teste_lembretes" ("teste_id", "dia", "canal");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teste_lembretes_owner_idx" ON "teste_lembretes" ("owner_id");--> statement-breakpoint
-- A demonstração sem cadastro (venda de licenças, item 3): a empresa de exemplo
-- de cada visitante (apagada sozinha no vencimento) e o registro de cada uma.
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "demonstracao_ate" timestamp with time zone;--> statement-breakpoint
-- O cadastro pelo site espera a liberacao do Master Admin (melhorias-50, lib/liberacao.ts).
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "liberacao" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "liberacao_pedida_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "liberacao_decidida_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "liberacao_decidida_por" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "companies_demonstracao_idx" ON "companies" ("demonstracao_ate") WHERE "demonstracao_ate" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "demonstracoes" (
	"id" serial PRIMARY KEY NOT NULL,
	"empresa_visitante" integer NOT NULL,
	"chave" text NOT NULL,
	"criada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"apagada_em" timestamp with time zone,
	"ia_usadas" integer DEFAULT 0 NOT NULL,
	"acoes" integer DEFAULT 0 NOT NULL,
	"cadastrou_em" timestamp with time zone,
	"empresa_cadastrada" integer
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "demonstracoes_chave_uq" ON "demonstracoes" ("chave");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "demonstracoes_empresa_idx" ON "demonstracoes" ("empresa_visitante");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "demonstracoes_criada_idx" ON "demonstracoes" ("criada_em");--> statement-breakpoint
-- A apresentação ao vivo (melhorias-45): por algumas horas, o público inteiro abre a demonstração no mesmo Wi-Fi.
CREATE TABLE IF NOT EXISTS "demonstracao_apresentacoes" (
	"id" serial PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"criada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"encerrada_em" timestamp with time zone,
	"maximo" integer NOT NULL,
	"usados" integer DEFAULT 0 NOT NULL,
	"criada_por" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "demo_apresentacoes_token_uq" ON "demonstracao_apresentacoes" ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "demo_apresentacoes_expira_idx" ON "demonstracao_apresentacoes" ("expira_em");--> statement-breakpoint
-- O aceite dos Termos de Uso e da Política de Privacidade (venda de licenças, item 4).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "termos_versao" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "termos_aceitos_em" timestamp with time zone;--> statement-breakpoint
-- O plano anual e os vendedores avulsos (venda de licenças, item 6).
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "ciclo" text DEFAULT 'mensal' NOT NULL;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "vendedores_extras" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Os módulos do Custom (melhorias-51, lib/cobranca-regras.ts).
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "modulos" jsonb;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "teste" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- O WhatsApp pela API oficial da Meta, com as credenciais do cliente (venda de licenças, item 7).
CREATE TABLE IF NOT EXISTS "whatsapp_oficial" (
        "id" serial PRIMARY KEY NOT NULL,
        "empresa_id" integer NOT NULL,
        "phone_number_id" text,
        "waba_id" text,
        "token" text,
        "app_secret" text,
        "verify_token" text NOT NULL,
        "chave" text NOT NULL,
        "ativo" boolean DEFAULT false NOT NULL,
        "numero" text,
        "nome" text,
        "qualidade" text,
        "modelo_nome" text,
        "modelo_idioma" text,
        "modelo_variaveis" integer DEFAULT 0 NOT NULL,
        "ativado_em" timestamp with time zone,
        "ultimo_aviso_em" timestamp with time zone,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_oficial_empresa_uk" ON "whatsapp_oficial" ("empresa_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_oficial_chave_uk" ON "whatsapp_oficial" ("chave");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "whatsapp_mensagens" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "telefone" text NOT NULL,
        "nome" text,
        "direcao" text NOT NULL,
        "tipo" text DEFAULT 'texto' NOT NULL,
        "texto" text DEFAULT '' NOT NULL,
        "wamid" text,
        "status" text,
        "erro" text,
        "lida" boolean DEFAULT false NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "whatsapp_mensagens_conversa_idx" ON "whatsapp_mensagens" ("owner_id", "telefone", "criado_em");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_mensagens_wamid_uk" ON "whatsapp_mensagens" ("wamid");--> statement-breakpoint
-- Os pedidos de exclusão de conta (o Google Play exige; a LGPD também): o
-- Master Admin aprova no Command Center (lib/exclusao.ts).
CREATE TABLE IF NOT EXISTS "pedidos_exclusao" (
        "id" serial PRIMARY KEY NOT NULL,
        "user_id" integer,
        "empresa_id" integer,
        "email" text NOT NULL,
        "nome" text,
        "papel" text,
        "empresa_nome" text,
        "alcance" text DEFAULT 'pessoa' NOT NULL,
        "origem" text NOT NULL,
        "motivo" text,
        "status" text DEFAULT 'aberto' NOT NULL,
        "token_hash" text,
        "token_expira_em" timestamp with time zone,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "confirmado_em" timestamp with time zone,
        "resolvido_em" timestamp with time zone,
        "resolvido_por" text,
        "nota" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pedidos_exclusao_status_idx" ON "pedidos_exclusao" ("status", "criado_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pedidos_exclusao_user_idx" ON "pedidos_exclusao" ("user_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "push_aparelhos" (
        "id" serial PRIMARY KEY NOT NULL,
        "user_id" integer NOT NULL,
        "empresa_id" integer,
        "tipo" text NOT NULL,
        "endereco" text NOT NULL,
        "p256dh" text,
        "auth" text,
        "ambiente" text,
        "rotulo" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "ultimo_envio_em" timestamp with time zone,
        "falhas" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_aparelhos_endereco_uq" ON "push_aparelhos" ("endereco");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_aparelhos_user_idx" ON "push_aparelhos" ("user_id");--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "notificacoes" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "dados" jsonb;--> statement-breakpoint
-- As notificações que já existiam ficam como já enviadas (o DEFAULT só vale no
-- dia em que a coluna nasce): a primeira publicação não manda o histórico do
-- sino para os celulares. Depois, a coluna nasce nula em cada aviso novo.
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "push_em" timestamp with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "push_em" DROP DEFAULT;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_push_idx" ON "notifications" ("id") WHERE "push_em" IS NULL;--> statement-breakpoint
-- O lembrete agendado que ainda não chegou à hora não foi para o celular: fica na fila
-- (a coluna nasce marcada nas linhas que já existiam, inclusive nos lembretes futuros).
UPDATE "notifications" SET "push_em" = NULL WHERE "push_em" IS NOT NULL AND "remind_at" > now();--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "link_token" text;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "aberturas" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "aberta_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "ultima_abertura_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "aviso_abertura_em" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "proposals_link_token_uq" ON "proposals" ("link_token");--> statement-breakpoint
-- O aceite da proposta pelo cliente (melhorias-31): quem, quando, de onde e o quê.
CREATE TABLE IF NOT EXISTS "proposta_aceites" (
        "id" serial PRIMARY KEY NOT NULL,
        "proposal_id" integer NOT NULL REFERENCES "proposals"("id") ON DELETE CASCADE,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "email" text NOT NULL,
        "cpf" text NOT NULL,
        "ip" text,
        "navegador" text,
        "codigo" text NOT NULL,
        "documento" jsonb NOT NULL,
        "aceito_em" timestamp with time zone DEFAULT now() NOT NULL,
        "email_cliente_em" timestamp with time zone,
        "email_vendedor_em" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "proposta_aceites_proposta_uq" ON "proposta_aceites" ("proposal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proposta_aceites_owner_idx" ON "proposta_aceites" ("owner_id", "aceito_em");--> statement-breakpoint
-- O follow-up automático de propostas (lib/followup.ts): as mensagens preparadas e a cadência de cada empresa.
CREATE TABLE IF NOT EXISTS "proposta_followups" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "proposal_id" integer NOT NULL REFERENCES "proposals"("id") ON DELETE CASCADE,
        "etapa" integer NOT NULL,
        "canal" text NOT NULL,
        "para" text NOT NULL,
        "assunto" text,
        "mensagem" text NOT NULL,
        "status" text DEFAULT 'aguardando' NOT NULL,
        "motivo" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "decidido_em" timestamp with time zone,
        "decidido_por" text,
        "enviado_em" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "proposta_followups_etapa_uq" ON "proposta_followups" ("proposal_id", "etapa");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proposta_followups_owner_idx" ON "proposta_followups" ("owner_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "followup_config" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "dias" text DEFAULT '2,5' NOT NULL,
        "canal" text DEFAULT 'auto' NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- A cobrança da proposta aceita pelo Asaas DA EMPRESA (lib/asaas-empresa.ts): a conta, as cobranças e os pagamentos.
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "cobranca_ciclo" text;--> statement-breakpoint
-- O Financeiro aceita os lançamentos que nascem da cobrança pelo Asaas (origem "asaas").
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fin_lancamentos_origem_ck' AND pg_get_constraintdef(oid) LIKE '%asaas%') THEN
    ALTER TABLE "fin_lancamentos" DROP CONSTRAINT IF EXISTS "fin_lancamentos_origem_ck";
    ALTER TABLE "fin_lancamentos" ADD CONSTRAINT "fin_lancamentos_origem_ck" CHECK ("origem" IN ('manual', 'split', 'asaas'));
  END IF;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "asaas_contas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "api_key" text,
        "ambiente" text DEFAULT 'producao' NOT NULL,
        "conta_nome" text,
        "chave" text NOT NULL,
        "webhook_token" text NOT NULL,
        "webhook_id" text,
        "webhook_erro" text,
        "ativo" boolean DEFAULT false NOT NULL,
        "auto" boolean DEFAULT true NOT NULL,
        "vencimento_dias" integer DEFAULT 3 NOT NULL,
        "enviar_whatsapp" boolean DEFAULT true NOT NULL,
        "ultimo_aviso_em" timestamp with time zone,
        "conectado_em" timestamp with time zone,
        "conectado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "asaas_contas_owner_uk" ON "asaas_contas" ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "asaas_contas_chave_uk" ON "asaas_contas" ("chave");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "proposta_cobrancas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "proposal_id" integer NOT NULL REFERENCES "proposals"("id") ON DELETE CASCADE,
        "ciclo" text DEFAULT 'unica' NOT NULL,
        "status" text DEFAULT 'gerando' NOT NULL,
        "pagador_nome" text,
        "pagador_documento" text,
        "pagador_email" text,
        "pagador_telefone" text,
        "asaas_cliente" text,
        "asaas_pagamento" text,
        "asaas_assinatura" text,
        "valor" numeric(15, 2) NOT NULL,
        "vencimento" date,
        "link" text,
        "erro" text,
        "enviado_whatsapp_em" timestamp with time zone,
        "enviado_email_em" timestamp with time zone,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "proposta_cobrancas_proposta_uq" ON "proposta_cobrancas" ("proposal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proposta_cobrancas_owner_idx" ON "proposta_cobrancas" ("owner_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "asaas_pagamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "cobranca_id" integer NOT NULL REFERENCES "proposta_cobrancas"("id") ON DELETE CASCADE,
        "asaas_id" text NOT NULL,
        "status" text NOT NULL,
        "valor" numeric(15, 2) NOT NULL,
        "valor_liquido" numeric(15, 2),
        "vencimento" date,
        "pago_em" date,
        "forma" text,
        "link" text,
        "lancamento_id" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "asaas_pagamentos_asaas_uq" ON "asaas_pagamentos" ("owner_id", "asaas_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "asaas_pagamentos_cobranca_idx" ON "asaas_pagamentos" ("cobranca_id");--> statement-breakpoint
-- A captura de leads dos anúncios (routes/anuncios.ts): o endereço (a chave) de cada empresa.
CREATE TABLE IF NOT EXISTS "captura_anuncios" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "chave" text NOT NULL,
        "total" integer DEFAULT 0 NOT NULL,
        "ultimo_em" timestamp with time zone,
        "ultimo_origem" text,
        "ultimo_teste_em" timestamp with time zone,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "captura_anuncios_chave_uk" ON "captura_anuncios" ("chave");--> statement-breakpoint
-- Produtos › Serviços (lib/servicos-regras.ts): os custos da empresa, o catálogo e cada orçamento com a foto da conta.
CREATE TABLE IF NOT EXISTS "servicos_config" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "config" jsonb NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_por" text
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "servicos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "dados" jsonb NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servicos_owner_idx" ON "servicos" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "servico_orcamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "servico_id" integer REFERENCES "servicos"("id") ON DELETE SET NULL,
        "servico_nome" text NOT NULL,
        "cliente" text,
        "pedido" jsonb NOT NULL,
        "snapshot" jsonb NOT NULL,
        "resultado" jsonb NOT NULL,
        "preco_centavos" bigint NOT NULL,
        "area_centesimos" bigint NOT NULL,
        "versao" text DEFAULT 'm2-v1' NOT NULL,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servico_orcamentos_owner_idx" ON "servico_orcamentos" ("owner_id", "criado_em");--> statement-breakpoint
-- melhorias-97 — Produtos › Serviços › Barbearia (lib/barbearia-regras.ts): a estrutura da barbearia e o cardápio.
CREATE TABLE IF NOT EXISTS "barbearia_perfil" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "dados" jsonb NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_por" text
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_servicos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "dados" jsonb NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_servicos_owner_idx" ON "barbearia_servicos" ("owner_id");--> statement-breakpoint
-- melhorias-98 — Barbearia, etapa 2: os barbeiros e os horários marcados.
CREATE TABLE IF NOT EXISTS "barbearia_barbeiros" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "dados" jsonb NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_barbeiros_owner_idx" ON "barbearia_barbeiros" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_agendamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "barbeiro_id" integer NOT NULL,
        "servico_id" integer NOT NULL,
        "barbeiro_nome" text NOT NULL,
        "servico_nome" text NOT NULL,
        "cliente_nome" text NOT NULL,
        "cliente_telefone" text,
        "data" date NOT NULL,
        "inicio_min" integer NOT NULL,
        "fim_min" integer NOT NULL,
        "preco_centavos" integer NOT NULL,
        "repasse_centavos" integer DEFAULT 0 NOT NULL,
        "status" text DEFAULT 'agendado' NOT NULL,
        "origem" text DEFAULT 'tela' NOT NULL,
        "meeting_id" integer,
        "lead_id" integer,
        "receita_id" integer,
        "repasse_id" integer,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_agendamentos_dia_idx" ON "barbearia_agendamentos" ("owner_id", "data", "barbeiro_id");--> statement-breakpoint
-- melhorias-102 — Barbearia Pro, a comanda e o caixa (lib/barbearia-caixa.ts): produtos, comandas, itens, Pix, vales e fechamentos.
CREATE TABLE IF NOT EXISTS "barbearia_produtos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "tipo" text DEFAULT 'revenda' NOT NULL,
        "preco_centavos" integer NOT NULL,
        "custo_centavos" integer,
        "estoque" integer,
        "estoque_minimo" integer DEFAULT 0 NOT NULL,
        "comissao" integer DEFAULT 0 NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_produtos_owner_idx" ON "barbearia_produtos" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_comandas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "numero" integer NOT NULL,
        "data" date NOT NULL,
        "agendamento_id" integer,
        "cliente_nome" text NOT NULL,
        "cliente_telefone" text,
        "barbeiro_id" integer,
        "barbeiro_nome" text,
        "status" text DEFAULT 'aberta' NOT NULL,
        "total_centavos" integer DEFAULT 0 NOT NULL,
        "caixinha_centavos" integer DEFAULT 0 NOT NULL,
        "caixinha_barbeiro_id" integer,
        "pagamentos" jsonb,
        "lancamentos" jsonb,
        "aberta_por_nome" text,
        "fechada_por_nome" text,
        "aberta_em" timestamp with time zone DEFAULT now() NOT NULL,
        "fechada_em" timestamp with time zone,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_comandas_dia_idx" ON "barbearia_comandas" ("owner_id", "data");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_comanda_itens" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "comanda_id" integer NOT NULL,
        "tipo" text NOT NULL,
        "ref_id" integer,
        "nome" text NOT NULL,
        "quantidade" integer DEFAULT 1 NOT NULL,
        "preco_centavos" integer NOT NULL,
        "total_centavos" integer NOT NULL,
        "barbeiro_id" integer,
        "barbeiro_nome" text,
        "comissao_centavos" integer DEFAULT 0 NOT NULL,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_comanda_itens_comanda_idx" ON "barbearia_comanda_itens" ("comanda_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_pix" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "comanda_id" integer NOT NULL,
        "valor_centavos" integer NOT NULL,
        "qr_id" text NOT NULL,
        "payload" text NOT NULL,
        "status" text DEFAULT 'aguardando' NOT NULL,
        "asaas_pagamento_id" text,
        "pago_em" timestamp with time zone,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_pix_comanda_idx" ON "barbearia_pix" ("comanda_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_pix_qr_idx" ON "barbearia_pix" ("owner_id", "qr_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_vales" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "barbeiro_id" integer NOT NULL,
        "barbeiro_nome" text NOT NULL,
        "tipo" text NOT NULL,
        "descricao" text NOT NULL,
        "valor_centavos" integer NOT NULL,
        "abatido_centavos" integer DEFAULT 0 NOT NULL,
        "produto_id" integer,
        "quantidade" integer,
        "lancamento_id" integer,
        "fechamento_id" integer,
        "data" date NOT NULL,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_vales_barbeiro_idx" ON "barbearia_vales" ("owner_id", "barbeiro_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_fechamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "barbeiro_id" integer NOT NULL,
        "barbeiro_nome" text NOT NULL,
        "comissoes_centavos" integer NOT NULL,
        "descontos_centavos" integer NOT NULL,
        "pago_centavos" integer NOT NULL,
        "detalhes" jsonb NOT NULL,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_fechamentos_barbeiro_idx" ON "barbearia_fechamentos" ("owner_id", "barbeiro_id");--> statement-breakpoint
-- melhorias-105 — Agenda sem faltas: a chave do telefone (as faltas), o sinal pelo Pix e a regra de cada barbearia.
ALTER TABLE "barbearia_agendamentos" ADD COLUMN IF NOT EXISTS "telefone_chave" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_agendamentos_telefone_idx" ON "barbearia_agendamentos" ("owner_id", "telefone_chave");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_sinais" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "agendamento_id" integer NOT NULL,
        "valor_centavos" integer NOT NULL,
        "status" text DEFAULT 'pendente' NOT NULL,
        "prazo" timestamp with time zone NOT NULL,
        "qr_id" text,
        "payload" text,
        "asaas_pagamento_id" text,
        "receita_id" integer,
        "pago_em" timestamp with time zone,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_sinais_agendamento_idx" ON "barbearia_sinais" ("agendamento_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_sinais_status_idx" ON "barbearia_sinais" ("owner_id", "status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_sinais_qr_idx" ON "barbearia_sinais" ("owner_id", "qr_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_agenda_regras" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "dados" jsonb NOT NULL,
        "atualizado_por" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- melhorias-106 — o Clube de assinatura: os planos, os assinantes, as mensalidades, as visitas e o bolo do mês.
ALTER TABLE "barbearia_comandas" ADD COLUMN IF NOT EXISTS "assinante_id" integer;--> statement-breakpoint
ALTER TABLE "barbearia_comanda_itens" ADD COLUMN IF NOT EXISTS "clube_centavos" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_clube_planos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "preco_centavos" integer NOT NULL,
        "categorias" jsonb NOT NULL,
        "dias" jsonb NOT NULL,
        "limite_mes" integer,
        "regra" text DEFAULT 'bolo' NOT NULL,
        "bolo_pontos" integer DEFAULT 0 NOT NULL,
        "ficha_centavos" integer DEFAULT 0 NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_planos_owner_idx" ON "barbearia_clube_planos" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_clube_assinantes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "plano_id" integer NOT NULL,
        "cliente_nome" text NOT NULL,
        "telefone" text,
        "telefone_chave" text,
        "documento" text,
        "preco_centavos" integer NOT NULL,
        "status" text DEFAULT 'ativo' NOT NULL,
        "pago_ate" date,
        "inicio" date NOT NULL,
        "asaas_cliente" text,
        "asaas_assinatura" text,
        "link" text,
        "cancelado_em" timestamp with time zone,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_assinantes_telefone_idx" ON "barbearia_clube_assinantes" ("owner_id", "telefone_chave");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_assinantes_asaas_idx" ON "barbearia_clube_assinantes" ("owner_id", "asaas_assinatura");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_clube_mensalidades" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "assinante_id" integer NOT NULL,
        "plano_id" integer NOT NULL,
        "valor_centavos" integer NOT NULL,
        "taxa_centavos" integer DEFAULT 0 NOT NULL,
        "forma" text NOT NULL,
        "asaas_pagamento_id" text,
        "vencimento" date,
        "pago_em" date NOT NULL,
        "cobre_ate" date NOT NULL,
        "receita_id" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_mensalidades_plano_idx" ON "barbearia_clube_mensalidades" ("owner_id", "plano_id", "pago_em");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_mensalidades_assinante_idx" ON "barbearia_clube_mensalidades" ("assinante_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_clube_mensalidades_asaas_idx" ON "barbearia_clube_mensalidades" ("owner_id", "asaas_pagamento_id") WHERE "asaas_pagamento_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_clube_visitas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "assinante_id" integer NOT NULL,
        "plano_id" integer NOT NULL,
        "comanda_id" integer NOT NULL,
        "item_id" integer,
        "barbeiro_id" integer,
        "barbeiro_nome" text,
        "servico_nome" text NOT NULL,
        "valor_centavos" integer NOT NULL,
        "quantidade" integer DEFAULT 1 NOT NULL,
        "regra" text NOT NULL,
        "ficha_centavos" integer DEFAULT 0 NOT NULL,
        "data" date NOT NULL,
        "mes" text NOT NULL,
        "fechamento_id" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_visitas_assinante_idx" ON "barbearia_clube_visitas" ("owner_id", "assinante_id", "mes");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_clube_visitas_plano_idx" ON "barbearia_clube_visitas" ("owner_id", "plano_id", "mes");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_clube_fechamentos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "plano_id" integer NOT NULL,
        "mes" text NOT NULL,
        "receita_liquida_centavos" integer NOT NULL,
        "bolo_centavos" integer NOT NULL,
        "visitas" integer NOT NULL,
        "ficha_centavos" integer NOT NULL,
        "detalhes" jsonb NOT NULL,
        "fechado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_clube_fechamentos_mes_idx" ON "barbearia_clube_fechamentos" ("owner_id", "plano_id", "mes");--> statement-breakpoint
-- melhorias-107 — Retenção e vendas: quantos dias o produto dura (a recompra), a memória do corte e o "chamei".
ALTER TABLE "barbearia_produtos" ADD COLUMN IF NOT EXISTS "duracao_dias" integer;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_memorias" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "telefone_chave" text NOT NULL,
        "cliente_nome" text,
        "comanda_id" integer,
        "fixa" boolean DEFAULT false NOT NULL,
        "data" date NOT NULL,
        "barbeiro_nome" text,
        "servicos" text,
        "nota" text NOT NULL,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_memorias_cliente_idx" ON "barbearia_memorias" ("owner_id", "telefone_chave");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_memorias_comanda_idx" ON "barbearia_memorias" ("owner_id", "comanda_id") WHERE "comanda_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_memorias_fixa_idx" ON "barbearia_memorias" ("owner_id", "telefone_chave") WHERE "fixa";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_retorno_contatos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "telefone_chave" text NOT NULL,
        "cliente_nome" text,
        "tipo" text NOT NULL,
        "produto_id" integer,
        "produto_nome" text,
        "data" date NOT NULL,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_retorno_contatos_idx" ON "barbearia_retorno_contatos" ("owner_id", "data");--> statement-breakpoint
-- melhorias-108 — Central 360º: o que a empresa anota do cliente (o nome, o e-mail e o aniversário).
CREATE TABLE IF NOT EXISTS "consumo_clientes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "telefone_chave" text NOT NULL,
        "telefone" text,
        "nome" text,
        "email" text,
        "nascimento_dia" integer,
        "nascimento_mes" integer,
        "nascimento_ano" integer,
        "atualizado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "consumo_clientes_chave_idx" ON "consumo_clientes" ("owner_id", "telefone_chave");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "consumo_clientes_aniversario_idx" ON "consumo_clientes" ("owner_id", "nascimento_mes");--> statement-breakpoint
-- melhorias-109 — Central 360º: os cupons e os usos; na comanda, o cupom aplicado e o desconto.
ALTER TABLE "barbearia_comandas" ADD COLUMN IF NOT EXISTS "cupom_id" integer;--> statement-breakpoint
ALTER TABLE "barbearia_comandas" ADD COLUMN IF NOT EXISTS "cupom_nome" text;--> statement-breakpoint
ALTER TABLE "barbearia_comandas" ADD COLUMN IF NOT EXISTS "desconto_centavos" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_cupons" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "tipo" text NOT NULL,
        "valor" integer DEFAULT 0 NOT NULL,
        "alvo" text DEFAULT 'tudo' NOT NULL,
        "alvo_ref" text,
        "alvo_nome" text,
        "quando" text DEFAULT 'sempre' NOT NULL,
        "de" date,
        "ate" date,
        "uma_vez" boolean DEFAULT true NOT NULL,
        "minimo_centavos" integer DEFAULT 0 NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_cupons_owner_idx" ON "barbearia_cupons" ("owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_cupons_usos" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "cupom_id" integer NOT NULL,
        "comanda_id" integer NOT NULL,
        "telefone_chave" text,
        "cliente_nome" text,
        "valor_centavos" integer NOT NULL,
        "data" date NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_cupons_usos_cliente_idx" ON "barbearia_cupons_usos" ("owner_id", "cupom_id", "telefone_chave");--> statement-breakpoint
-- melhorias-110 — o cliente marca sozinho pelo link: a configuração e o código do horário de cada cliente.
ALTER TABLE "barbearia_agendamentos" ADD COLUMN IF NOT EXISTS "link_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_agendamentos_link_token_uq" ON "barbearia_agendamentos" ("link_token");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_link" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "ligado" boolean DEFAULT false NOT NULL,
        "dados" jsonb NOT NULL,
        "atualizado_por" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- melhorias-111 — a fila de espera relâmpago: quem espera e as vagas oferecidas.
CREATE TABLE IF NOT EXISTS "barbearia_espera" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "servico_id" integer NOT NULL,
        "servico_nome" text NOT NULL,
        "barbeiro_id" integer,
        "barbeiro_nome" text,
        "data" date NOT NULL,
        "periodo" text DEFAULT 'qualquer' NOT NULL,
        "cliente_nome" text NOT NULL,
        "cliente_telefone" text NOT NULL,
        "telefone_chave" text NOT NULL,
        "origem" text DEFAULT 'tela' NOT NULL,
        "status" text DEFAULT 'esperando' NOT NULL,
        "token" text NOT NULL,
        "agendamento_id" integer,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_espera_dia_idx" ON "barbearia_espera" ("owner_id", "data");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_espera_token_uq" ON "barbearia_espera" ("token");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_espera_ofertas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "espera_id" integer NOT NULL,
        "data" date NOT NULL,
        "barbeiro_id" integer NOT NULL,
        "barbeiro_nome" text NOT NULL,
        "inicio_min" integer NOT NULL,
        "token" text NOT NULL,
        "status" text DEFAULT 'aberta' NOT NULL,
        "envio" text DEFAULT 'whatsapp' NOT NULL,
        "mensagem" text,
        "agendamento_id" integer,
        "expira_em" timestamp with time zone NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "barbearia_espera_ofertas_espera_idx" ON "barbearia_espera_ofertas" ("owner_id", "espera_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_espera_ofertas_token_uq" ON "barbearia_espera_ofertas" ("token");--> statement-breakpoint
-- melhorias-112: o fechamento do dia e as metas do mês (lib/barbearia-fechamento.ts).
CREATE TABLE IF NOT EXISTS "barbearia_metas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "barbeiro_id" integer NOT NULL,
        "valor_centavos" integer NOT NULL,
        "atualizado_por" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_metas_uq" ON "barbearia_metas" ("owner_id", "barbeiro_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "barbearia_dias" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "data" date NOT NULL,
        "troco_centavos" integer DEFAULT 0 NOT NULL,
        "contado_centavos" integer NOT NULL,
        "esperado_centavos" integer NOT NULL,
        "diferenca_centavos" integer NOT NULL,
        "nota" text,
        "resumo" jsonb NOT NULL,
        "fechado_por_nome" text,
        "fechado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "barbearia_dias_uq" ON "barbearia_dias" ("owner_id", "data");--> statement-breakpoint
-- O Google Agenda + Meet (lib/google-agenda.ts): a conta de cada pessoa e o evento de cada reunião.
CREATE TABLE IF NOT EXISTS "google_agenda_contas" (
        "user_id" integer PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "email" text,
        "refresh_token" text,
        "access_token" text,
        "expira_em" timestamp with time zone,
        "ativo" boolean DEFAULT true NOT NULL,
        "erro" text,
        "conectado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_agenda_contas_owner_idx" ON "google_agenda_contas" ("owner_id");--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "duracao_minutos" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "google_evento_id" text;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "google_meet" text;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "google_conta" integer;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "google_convidou" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "google_erro" text;--> statement-breakpoint
-- O limite da IA do JOE por plano (lib/ia-limite.ts): as perguntas ao Agente com a IA da plataforma, por mês.
CREATE TABLE IF NOT EXISTS "ia_uso_empresa" (
        "mes" text NOT NULL,
        "owner_id" integer NOT NULL,
        "perguntas" integer DEFAULT 0 NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("mes", "owner_id")
);--> statement-breakpoint
-- A voz do JOE de graça (lib/voz-cota.ts): os caracteres de cada mês do Google, por voz.
CREATE TABLE IF NOT EXISTS "voz_consumo" (
        "mes" text NOT NULL,
        "familia" text NOT NULL,
        "caracteres" bigint DEFAULT 0 NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("mes", "familia")
);--> statement-breakpoint
-- Os creditos de IA de cada empresa (melhorias-50, lib/ia-carteira.ts): a cota do
-- plano usada no ciclo, o saldo avulso (Pix), as recargas e o consumo por dia.
CREATE TABLE IF NOT EXISTS "ia_carteiras" (
        "owner_id" integer PRIMARY KEY NOT NULL,
        "ciclo" text NOT NULL,
        "usado_plano" bigint DEFAULT 0 NOT NULL,
        "consumido_ciclo" bigint DEFAULT 0 NOT NULL,
        "saldo_avulso" bigint DEFAULT 0 NOT NULL,
        "cliente_gateway" text,
        "alerta90_em" timestamp with time zone,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "ia_carteiras_saldos_ck" CHECK ("usado_plano" >= 0 AND "consumido_ciclo" >= 0 AND "saldo_avulso" >= 0)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_recargas" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "tokens" bigint NOT NULL,
        "valor_centavos" integer NOT NULL,
        "status" text DEFAULT 'pendente' NOT NULL,
        "pagamento_gateway" text,
        "pix_payload" text,
        "pix_expira_em" text,
        "criado_por" integer,
        "criado_por_nome" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "pago_em" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ia_recargas_pagamento_uq" ON "ia_recargas" ("pagamento_gateway");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ia_recargas_owner_idx" ON "ia_recargas" ("owner_id", "criado_em");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_consumo_empresa" (
        "owner_id" integer NOT NULL,
        "dia" text NOT NULL,
        "chamadas" integer DEFAULT 0 NOT NULL,
        "tokens" bigint DEFAULT 0 NOT NULL,
        PRIMARY KEY ("owner_id", "dia")
);--> statement-breakpoint
-- Daqui para baixo: o que antes so existia no schema do Drizzle e chegava ao
-- banco pelo "pnpm push" rodado a mao. Ver o comentario no topo do arquivo.
CREATE TYPE "public"."motivo_perda" AS ENUM('preco', 'concorrente', 'timing', 'sem_fit', 'outro');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "metric_snapshots" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer NOT NULL,
        "year_month" text NOT NULL,
        "mrr" numeric(15, 2) DEFAULT '0' NOT NULL,
        "cac" numeric(15, 2) DEFAULT '0' NOT NULL,
        "ltv" numeric(15, 2) DEFAULT '0' NOT NULL,
        "roi" numeric(8, 2) DEFAULT '0' NOT NULL,
        "churn_rate" numeric(5, 2),
        "receita" numeric(15, 2) DEFAULT '0' NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reunioes" (
        "id" serial PRIMARY KEY NOT NULL,
        "owner_id" integer,
        "lead_id" integer NOT NULL,
        "titulo" text NOT NULL,
        "transcricao" text,
        "analise" jsonb,
        "score" integer,
        "classificacao" text,
        "fonte" text DEFAULT 'audio' NOT NULL,
        "duracao_seg" integer,
        "operador" text DEFAULT 'JOE Copilot' NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "origem" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "motivo_perda" "motivo_perda";--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "motivo_perda_detalhe" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "churn_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "ia_cerebro" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "ia_teto_conversas" integer;--> statement-breakpoint
ALTER TABLE "ia_carteiras" ADD COLUMN IF NOT EXISTS "alerta100_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ia_consumo_empresa" ADD COLUMN IF NOT EXISTS "entrada" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ia_consumo_empresa" ADD COLUMN IF NOT EXISTS "saida" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ia_consumo_empresa" ADD COLUMN IF NOT EXISTS "custo_usd" numeric(14, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_consumo_provedor" (
        "owner_id" integer NOT NULL,
        "mes" text NOT NULL,
        "provedor" text NOT NULL,
        "modelo" text NOT NULL DEFAULT '',
        "origem" text NOT NULL DEFAULT 'plataforma',
        "chamadas" integer DEFAULT 0 NOT NULL,
        "falhas" integer DEFAULT 0 NOT NULL,
        "entrada" bigint DEFAULT 0 NOT NULL,
        "saida" bigint DEFAULT 0 NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "mes", "provedor", "modelo", "origem")
);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "prioridade" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "etiquetas" text[];--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "codigo_barras" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "sku" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "controla_estoque" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "estoque" numeric(15, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "estoque_minimo" numeric(15, 3);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "permite_negativo" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "unidade_estoque" text DEFAULT 'UN' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "praca" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "products_owner_codigo_uidx" ON "products" ("owner_id", "codigo_barras") WHERE "codigo_barras" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imp_estacoes" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "nome" text NOT NULL,
        "largura" integer DEFAULT 80 NOT NULL,
        "conexao" text DEFAULT 'LAN_TCP_9100' NOT NULL,
        "ip" text,
        "porta" integer DEFAULT 9100 NOT NULL,
        "vias" integer DEFAULT 1 NOT NULL,
        "corte" boolean DEFAULT true NOT NULL,
        "categorias" text[],
        "padrao" boolean DEFAULT false NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imp_agentes" (
        "owner_id" integer PRIMARY KEY,
        "token_hash" text NOT NULL,
        "pareado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "ultimo_sinal" timestamp with time zone,
        "latencia_ms" integer,
        "versao" text,
        "online" boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "imp_agentes_token_uidx" ON "imp_agentes" ("token_hash");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imp_jobs" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "estacao_id" integer NOT NULL,
        "status" text DEFAULT 'QUEUED' NOT NULL,
        "titulo" text,
        "ticket" jsonb NOT NULL,
        "referencia" text,
        "tentativas" integer DEFAULT 0 NOT NULL,
        "erro" text,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "enviado_em" timestamp with time zone,
        "impresso_em" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imp_jobs_fila_idx" ON "imp_jobs" ("owner_id", "status", "id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "estoque_movimentos" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "product_id" integer NOT NULL,
        "tipo" text NOT NULL,
        "quantidade" numeric(15, 3) NOT NULL,
        "saldo_antes" numeric(15, 3) NOT NULL,
        "saldo_depois" numeric(15, 3) NOT NULL,
        "custo_unit" numeric(15, 2),
        "motivo" text,
        "referencia" text,
        "operador" text,
        "user_id" integer,
        "estorno_de" integer,
        "estornado_por" integer,
        "lancamento_id" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estoque_mov_produto_idx" ON "estoque_movimentos" ("owner_id", "product_id", "criado_em");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_busca_cache" (
        "chave" text PRIMARY KEY,
        "resultado" jsonb NOT NULL,
        "em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_edicoes_card" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "lead_id" integer NOT NULL,
        "antes" jsonb NOT NULL,
        "depois" jsonb NOT NULL,
        "operador" text,
        "usuario_id" integer,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "desfeito_em" timestamp with time zone,
        "desfeito_por" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ia_edicoes_card_lead_idx" ON "ia_edicoes_card" ("owner_id", "lead_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_acoes_executadas" (
        "owner_id" integer NOT NULL,
        "chave" text NOT NULL,
        "dia" text NOT NULL,
        "resultado" text,
        "em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "chave", "dia")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_briefing_leitura" (
        "owner_id" integer NOT NULL,
        "user_id" integer NOT NULL,
        "dia" text NOT NULL,
        "foto" jsonb NOT NULL,
        "lido_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "user_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_alerta_risco" (
        "owner_id" integer NOT NULL,
        "lead_id" integer NOT NULL,
        "ativo" boolean DEFAULT true NOT NULL,
        "entrou_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "lead_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_conexoes" (
        "owner_id" integer PRIMARY KEY,
        "meta_user_id" text,
        "nome" text,
        "token_cifrado" text NOT NULL,
        "expira_em" timestamp with time zone,
        "escopos" text,
        "conectado_por" text,
        "conectado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_oauth_estado" (
        "estado" text PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "user_id" integer NOT NULL,
        "verificador" text NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_permissoes" (
        "owner_id" integer NOT NULL,
        "area" text NOT NULL,
        "nivel" text NOT NULL,
        PRIMARY KEY ("owner_id", "area")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_acoes" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "area" text NOT NULL,
        "tipo" text NOT NULL,
        "resumo" text NOT NULL,
        "dados" jsonb,
        "status" text DEFAULT 'pendente' NOT NULL,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        "decidido_por" text,
        "decidido_em" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_auditoria" (
        "id" serial PRIMARY KEY,
        "owner_id" integer,
        "evento" text NOT NULL,
        "detalhe" jsonb,
        "quem" text,
        "em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_exclusoes" (
        "codigo" text PRIMARY KEY,
        "meta_user_id" text,
        "status" text NOT NULL,
        "em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_paginas" (
        "owner_id" integer PRIMARY KEY,
        "page_id" text NOT NULL,
        "nome" text,
        "ig_id" text,
        "ig_nome" text,
        "token_cifrado" text NOT NULL,
        "metricas" jsonb,
        "metricas_em" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meta_paginas_page_idx" ON "meta_paginas" ("page_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meta_paginas_ig_idx" ON "meta_paginas" ("ig_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_avisos" (
        "id" serial PRIMARY KEY,
        "corpo" jsonb NOT NULL,
        "recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
        "processado_em" timestamp with time zone,
        "tentativas" integer DEFAULT 0 NOT NULL,
        "erro" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meta_avisos_pendentes_idx" ON "meta_avisos" ("id") WHERE "processado_em" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_eventos_vistos" (
        "chave" text PRIMARY KEY,
        "em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_contatos" (
        "owner_id" integer NOT NULL,
        "canal" text NOT NULL,
        "remetente_id" text NOT NULL,
        "lead_id" integer NOT NULL,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "canal", "remetente_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meta_conexoes_user_idx" ON "meta_conexoes" ("meta_user_id");--> statement-breakpoint
ALTER TABLE "meta_oauth_estado" ADD COLUMN IF NOT EXISTS "vinculo" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_memoria" (
        "id" serial PRIMARY KEY,
        "owner_id" integer NOT NULL,
        "user_id" integer,
        "texto" text NOT NULL,
        "criado_por" text,
        "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ia_memoria_owner_idx" ON "ia_memoria" ("owner_id");--> statement-breakpoint
ALTER TABLE "ia_memoria" ADD COLUMN IF NOT EXISTS "criado_por_uid" integer;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ia_cerebro_escolha" (
        "owner_id" integer NOT NULL,
        "user_id" integer NOT NULL,
        "cerebro" text NOT NULL,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY ("owner_id", "user_id")
);--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "preco_travado" jsonb;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "implantacao_negociada" jsonb;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "implantacao" jsonb;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN IF NOT EXISTS "pendente" jsonb;--> statement-breakpoint
-- Issue #5: o vínculo pelo e-mail é preenchido UMA vez, quando a coluna nasce. Depois disso só a
-- Equipe e os convites mexem nele (um "desligar" não pode voltar no próximo boot).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'sellers' AND column_name = 'user_id') THEN
    ALTER TABLE "sellers" ADD COLUMN IF NOT EXISTS "user_id" integer;
    UPDATE "sellers" s SET "user_id" = u."id" FROM "users" u WHERE s."user_id" IS NULL AND u."company_id" = s."owner_id" AND coalesce(trim(s."email"), '') <> '' AND lower(trim(u."email")) = lower(trim(s."email")) AND (SELECT count(*) FROM "sellers" s2 WHERE s2."owner_id" = s."owner_id" AND lower(trim(s2."email")) = lower(trim(s."email"))) = 1 AND (SELECT count(*) FROM "users" u2 WHERE u2."company_id" = s."owner_id" AND lower(trim(u2."email")) = lower(trim(s."email"))) = 1 AND NOT EXISTS (SELECT 1 FROM "sellers" s3 WHERE s3."owner_id" = s."owner_id" AND s3."user_id" = u."id");
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sellers_owner_user_uidx" ON "sellers" ("owner_id", "user_id") WHERE "user_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "board_lists" ADD COLUMN IF NOT EXISTS "is_lost" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "funil_leads" ADD COLUMN IF NOT EXISTS "automacao_pausada" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reunioes_lead_idx" ON "reunioes" ("lead_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_history_lead_idx" ON "lead_history" ("lead_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_history_owner_idx" ON "lead_history" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_owner_data_idx" ON "leads" ("owner_id", "data_criacao");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_owner_seller_idx" ON "leads" ("owner_id", "seller_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sellers_owner_idx" ON "sellers" ("owner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proposals_owner_idx" ON "proposals" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_owner_idx" ON "meetings" ("owner_id", "scheduled_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_user_idx" ON "sessions" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_expires_idx" ON "sessions" ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_owner_idx" ON "notifications" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_seller_idx" ON "notifications" ("seller_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_owner_data_idx" ON "sales" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_seller_idx" ON "sales" ("seller_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contacts_owner_idx" ON "contacts" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "board_lists_owner_idx" ON "board_lists" ("owner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funil_leads_owner_idx" ON "funil_leads" ("owner_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funil_leads_lead_idx" ON "funil_leads" ("lead_id");--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "trocar_senha" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reset_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reset_expira_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "convite_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "convite_expira_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "canal" text DEFAULT 'app' NOT NULL;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "plano_sla" text;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "responder_ate" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "resolver_ate" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "respondido_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "resolvido_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "pausado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "restante_h" text;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "responsavel_id" integer;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "responsavel_nome" text;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "alertas" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_mensagens" (
        "id" serial PRIMARY KEY NOT NULL,
        "ticket_id" integer NOT NULL,
        "autor" text NOT NULL,
        "autor_email" text,
        "do_suporte" boolean DEFAULT false NOT NULL,
        "texto" text NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_mensagens_ticket_idx" ON "support_mensagens" ("ticket_id");--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- PERFIS DE ACESSO (Usuarios & Acessos -> Perfis de acesso)
--
-- O que o diretor liga e desliga para "todos os vendedores" e "todos os
-- gestores" da empresa dele. Uma linha e uma escolha; sem linha vale o padrao
-- do JOE (lib/permissoes.ts). Nasce com RLS ligado pela tranca do boot, como
-- toda tabela nossa.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "perfis_de_acesso" (
        "id" serial PRIMARY KEY NOT NULL,
        "company_id" integer NOT NULL,
        "papel" text NOT NULL,
        "modulo" text NOT NULL,
        "permitido" boolean NOT NULL,
        "updated_by" integer,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "perfis_de_acesso_uk" ON "perfis_de_acesso" ("company_id", "papel", "modulo");--> statement-breakpoint
-- Migracoes de DADOS que rodam uma vez so. Ver lib/db/src/schema/migracoes.ts.
CREATE TABLE IF NOT EXISTS "migracoes" (
        "nome" text PRIMARY KEY NOT NULL,
        "feita_em" timestamp with time zone DEFAULT now() NOT NULL,
        "detalhes" text
);--> statement-breakpoint
${PROCESSOS_SQL}`;

// ── O DIRETOR: migração de dados que roda UMA vez ─────────────────────────
//
// Até aqui, "gestor" era quem contratou a licença e mandava na empresa inteira.
// Agora esse papel se chama DIRETOR, e "gestor" passa a ser o degrau logo
// abaixo dele — porque nem em toda empresa o gestor é o dono.
//
// Quem vira diretor:
//   · o gestor que FUNDOU a empresa (companies.fundador_id) — é o dono da conta;
//   · numa empresa sem fundador gestor (fundador apagado, por exemplo), os
//     gestores dela, para nenhuma empresa ficar sem quem a administre. A
//     empresa da plataforma, que tem o Master Admin, fica como está.
// Os outros gestores continuam gestores, agora abaixo do diretor.
//
// POR QUE UMA INSTRUÇÃO SÓ
//
// Gravar o nome da migração e mudar os papéis acontece na MESMA instrução. A
// Hostinger sobe duas ou três instâncias ao mesmo tempo: a primeira grava o
// nome e muda os papéis; as outras esbarram no nome já gravado (ON CONFLICT DO
// NOTHING) e não mudam nada. Rodada de novo em qualquer boot futuro, idem — e é
// isso que impede o gestor criado amanhã de virar diretor no boot seguinte.
export const MIGRACAO_DIRETOR = "papel-diretor-2026-09";
export const MIGRACAO_DIRETOR_SQL = `
WITH marca AS (
  INSERT INTO "migracoes" ("nome", "detalhes")
  VALUES ('${MIGRACAO_DIRETOR}', 'gestores fundadores viraram diretor')
  ON CONFLICT ("nome") DO NOTHING
  RETURNING "nome"
),
fundadores AS (
  UPDATE "users" u SET "role" = 'diretor'
  FROM "companies" c
  WHERE EXISTS (SELECT 1 FROM marca)
    AND u."role" = 'gestor'
    AND c."id" = u."company_id"
    AND c."fundador_id" = u."id"
  RETURNING u."id", u."company_id"
),
sem_fundador AS (
  UPDATE "users" u SET "role" = 'diretor'
  WHERE EXISTS (SELECT 1 FROM marca)
    AND u."role" = 'gestor'
    AND u."company_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM fundadores f WHERE f."company_id" = u."company_id")
    AND NOT EXISTS (
      SELECT 1 FROM "users" o
      WHERE o."company_id" = u."company_id" AND o."role" IN ('admin', 'diretor')
    )
  RETURNING u."id"
)
SELECT (SELECT count(*) FROM marca)::int AS rodou,
       (SELECT count(*) FROM fundadores)::int AS fundadores,
       (SELECT count(*) FROM sem_fundador)::int AS sem_fundador`;

// ── A auditoria da plataforma: marcar o que já existia (uma vez só) ────────
//
// A coluna "plataforma" nasce falsa em todas as linhas. Os eventos que já
// eram da plataforma antes dela existir — a cobrança, a matriz e os testes de
// plano, os logins do Master Admin, as empresas novas — são marcados aqui,
// UMA vez, para o Command Center › Auditoria não abrir vazio. Depois disso,
// quem grava já grava marcado (lib/auditoria-plataforma.ts).
export const MIGRACAO_AUDITORIA_PLATAFORMA = "auditoria-plataforma-2026-10";
export const MIGRACAO_AUDITORIA_PLATAFORMA_SQL = `
WITH marca AS (
  INSERT INTO "migracoes" ("nome", "detalhes")
  VALUES ('${MIGRACAO_AUDITORIA_PLATAFORMA}', 'eventos da plataforma marcados para o Command Center')
  ON CONFLICT ("nome") DO NOTHING
  RETURNING "nome"
),
marcados AS (
  UPDATE "audit_logs" SET "plataforma" = true
  WHERE EXISTS (SELECT 1 FROM marca)
    AND "plataforma" = false
    AND (
      "evento" ~ '^(ASSINATURA|LICENCA)_'
      OR "evento" IN ('PLANOS_MATRIZ', 'PLANO_TESTE_CONCEDIDO', 'PLANO_TESTE_ENCERRADO', 'USER_SIGNUP')
      OR ("evento" = 'LOGIN' AND "detalhes" LIKE '%(admin)')
    )
  RETURNING 1
)
SELECT (SELECT count(*) FROM marca)::int AS rodou, (SELECT count(*) FROM marcados)::int AS marcados`;

/** Roda a marcação acima (nunca lança: sem ela, a auditoria só começa vazia). */
export async function marcarAuditoriaDaPlataforma(): Promise<{ rodou: boolean; marcados: number } | null> {
  try {
    const { rows } = await pool.query(MIGRACAO_AUDITORIA_PLATAFORMA_SQL);
    const r = (rows[0] ?? {}) as Record<string, unknown>;
    const rodou = Number(r.rodou ?? 0) > 0, marcados = Number(r.marcados ?? 0);
    if (rodou) {
      await pool.query(`UPDATE "migracoes" SET "detalhes" = $1 WHERE "nome" = $2`, [`${marcados} evento(s) da plataforma marcados`, MIGRACAO_AUDITORIA_PLATAFORMA]);
      logger.info(`[auditoria] ${marcados} evento(s) antigos marcados como da plataforma.`);
    }
    return { rodou, marcados };
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[auditoria] a marcação dos eventos antigos da plataforma não rodou — tento no próximo boot");
    return null;
  }
}

// ── Segurança do banco: roda DEPOIS do schema, e nunca derruba o boot ──────
//
// Separado do SCHEMA_SQL de propósito. Lá, um erro interrompe o boot inteiro —
// e com ele o seed, as flags e a carga das chaves de IA. Um passo de segurança
// que falha (um papel diferente no banco, uma tabela antiga com outra forma)
// tem de virar um AVISO no log, não um JOE sem IA.
const SEGURANCA_SQL = `-- A memoria do JOE (prompt mestre + treinos). A tabela nasceu no painel do
-- Supabase e era lida pelo NAVEGADOR com a chave publica; agora quem le e grava
-- e o servidor (routes/joe-memoria.ts). Se ela ja existe, nada muda.
CREATE TABLE IF NOT EXISTS "joe_memoria" (
        "id" text PRIMARY KEY NOT NULL,
        "conteudo" text NOT NULL,
        "categoria" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- ════════════════════════════════════════════════════════════════════════════
-- O BANCO FECHADO PARA A API PUBLICA DO SUPABASE
--
-- O Supabase publica toda tabela do schema public numa API REST
-- (https://<projeto>.supabase.co/rest/v1/<tabela>). A porta dessa API e a
-- chave "publishable"/anon -- que e publica por definicao, e que estava escrita
-- no index.html. Tabela criada por SQL (como TODAS as do JOE) nasce com RLS
-- desligado e com acesso concedido aos papeis anon e authenticated. Resultado:
-- quem copiasse a chave da pagina lia users, sessions (os tokens de login!),
-- settings (as chaves de API dos clientes), leads... de TODAS as empresas.
--
-- O JOE nao usa essa API: o navegador fala com o nosso servidor, e o servidor
-- fala com o banco como DONO das tabelas, que passa por cima do RLS. Entao o
-- certo aqui e fechar tudo, sem politica nenhuma:
--
--   1. RLS ligado em toda tabela nossa. Sem politica, RLS ligado = nenhuma
--      linha para quem nao e o dono.
--   2. anon e authenticated sem privilegio em tabela, view e sequencia nossas.
--      Mesmo que alguem crie uma politica permissiva no painel, sem o GRANT a
--      API continua recusando.
--   3. Os privilegios padrao tambem, para a PROXIMA tabela nao nascer aberta.
--
-- So mexe no que e do papel com que o servidor conecta (pg_has_role USAGE):
-- e isso que garante que o servidor continua lendo tudo. Roda em todo boot, e
-- desfaz qualquer reabertura feita pelo painel. Num Postgres que nao e Supabase
-- (sem os papeis anon/authenticated) so o RLS e ligado, e nada muda para o app.
-- ════════════════════════════════════════════════════════════════════════════
DO $tranca$
DECLARE
  obj record;
  papeis text;
BEGIN
  SELECT string_agg(quote_ident(rolname), ', ') INTO papeis
  FROM pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOR obj IN
    SELECT c.relname, c.relkind, c.relrowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND pg_has_role(c.relowner, 'USAGE')
  LOOP
    BEGIN
      IF obj.relkind IN ('r', 'p') AND NOT obj.relrowsecurity THEN
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', obj.relname);
      END IF;
      IF papeis IS NOT NULL THEN
        IF obj.relkind = 'S' THEN
          EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %s', obj.relname, papeis);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s', obj.relname, papeis);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[tranca] % ficou como estava: %', obj.relname, SQLERRM;
    END;
  END LOOP;

  IF papeis IS NOT NULL THEN
    BEGIN
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %s', papeis);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', papeis);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %s', papeis);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[tranca] privilegios padrao ficaram como estavam: %', SQLERRM;
    END;
  END IF;
END
$tranca$;`;

// O que o boot confere depois de trancar, para o log dizer em uma linha se a
// API pública do Supabase ainda alcança alguma tabela. É a mesma pergunta que
// o lib/db/supabase-exposto.mjs responde em detalhe.
const CONFERE_TRANCA = `
SELECT
  count(*) FILTER (WHERE c.relkind IN ('r', 'p') AND NOT c.relrowsecurity)::int AS sem_rls,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname IN ('anon', 'authenticated')
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  ))::int AS abertas,
  (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated'))::int AS papeis_publicos
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`;

// Postgres error codes safe to ignore on re-runs:
// 42P07 duplicate_table, 42710 duplicate_object (enum type), 42P06 duplicate_schema.
const IGNORABLE_CODES = new Set(["42P07", "42710", "42P06"]);

// Duas instâncias criando a MESMA tabela ao mesmo tempo — o que acontece no
// primeiro boot depois de um deploy com tabela nova, com a Hostinger subindo
// duas ou três de uma vez — podem esbarrar no catálogo do Postgres com 23505
// (unique_violation em pg_type/pg_class), mesmo com IF NOT EXISTS. A outra
// instância criou; para esta, é o mesmo que "já existia". Só vale para CREATE:
// um 23505 num INSERT ou UPDATE continua sendo erro de verdade.
function ehCriacaoConcorrente(stmt: string, code: string | undefined): boolean {
  if (code !== "23505") return false;
  return /^(--[^\n]*\n\s*)*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX|TYPE)\b/i.test(stmt);
}

// melhorias-99: a outra corrida do mesmo primeiro boot. Duas instâncias criando o índice de uma tabela nova ao mesmo
// tempo mudam a MESMA linha da tabela no catálogo (pg_class) e uma delas recebe "tuple concurrently updated" (XX000).
// Foi o que deixou um dos processos da 98 sem terminar de ligar. A outra instância terminou o comando: aqui basta
// esperar um pouco e rodar de novo, e o IF NOT EXISTS vira "já existe".
/** Os erros de dois processos preparando o banco juntos (o arranque tenta de novo): chave repetida, catálogo, deadlock. */
export const ehCorridaDeArranque = (code: string | null | undefined): boolean =>
  code === "23505" || code === "XX000" || code === "40P01" || code === "40001";

export function ehCorridaNoCatalogo(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return !!e && e.code === "XX000" && /tuple concurrently (updated|deleted)/i.test(e.message ?? "");
}

// As duas tabelas da eleição, trancadas como as outras (RLS ligado e nada
// para a chave pública do Supabase). Idempotente: roda a cada processo que
// sobe, ao mesmo tempo que o ensureSchema — por isso aceita "já existe" e a
// corrida de dois processos criando a mesma tabela.
const TRANCA_DOS_PROCESSOS = `DO $processos$
DECLARE papeis text;
BEGIN
  ALTER TABLE "processo_dono" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "processos" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "whatsapp_estado" ENABLE ROW LEVEL SECURITY;
  SELECT string_agg(quote_ident(rolname), ', ') INTO papeis FROM pg_roles WHERE rolname IN ('anon', 'authenticated');
  IF papeis IS NOT NULL THEN
    EXECUTE format('REVOKE ALL ON TABLE public.processo_dono, public.processos, public.whatsapp_estado FROM %s', papeis);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[processos] a tranca das tabelas fica para o boot: %', SQLERRM;
END
$processos$;`;
export async function garantirTabelasDosProcessos(): Promise<void> {
  for (const stmt of PROCESSOS_SQL.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
    try {
      await pool.query(stmt);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code && IGNORABLE_CODES.has(code)) continue;
      if (ehCriacaoConcorrente(stmt, code)) continue;
      throw err;
    }
  }
  await pool.query(TRANCA_DOS_PROCESSOS);
}

export async function ensureSchema(): Promise<void> {
  if (!isDatabaseConfigured) return;

  const statements = SCHEMA_SQL.split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    for (let tentativa = 1; ; tentativa++) {
      try {
        await pool.query(stmt);
        break;
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code && IGNORABLE_CODES.has(code)) break;
        if (ehCriacaoConcorrente(stmt, code)) break;
        if (ehCorridaNoCatalogo(err) && tentativa < 5) {
          await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 450)));
          continue;
        }
        throw err;
      }
    }
  }

  logger.info("Schema do banco verificado/criado.");
  await migrarPapelDiretor();
  await marcarAuditoriaDaPlataforma();
  await trancarApiPublica();
}

/**
 * Roda a migração do Diretor (ver MIGRACAO_DIRETOR_SQL) e diz no log o que
 * fez. Nunca lança: se falhar, o boot segue — o seed, as flags e as chaves de
 * IA vêm depois do schema, e um JOE sem IA por causa de uma migração de papel
 * seria trocar um problema por outro maior. Quem não migrou continua como
 * gestor, com o acesso de gestor; o próximo boot tenta de novo.
 */
export async function migrarPapelDiretor(): Promise<{ rodou: boolean; fundadores: number; semFundador: number } | null> {
  try {
    const { rows } = await pool.query(MIGRACAO_DIRETOR_SQL);
    const r = (rows[0] ?? {}) as Record<string, unknown>;
    const rodou = Number(r.rodou ?? 0) > 0;
    const fundadores = Number(r.fundadores ?? 0);
    const semFundador = Number(r.sem_fundador ?? 0);
    if (rodou) {
      const resumo = `${fundadores} fundador(es) e ${semFundador} gestor(es) de empresa sem fundador viraram Diretor`;
      await pool.query(`UPDATE "migracoes" SET "detalhes" = $1 WHERE "nome" = $2`, [resumo, MIGRACAO_DIRETOR]);
      logger.info(`[papéis] Migração do Diretor feita agora: ${resumo}.`);
    }
    return { rodou, fundadores, semFundador };
  } catch (err) {
    logger.warn(
      { code: (err as { code?: string })?.code },
      `[papéis] A migração do Diretor não rodou (${(err as Error)?.message ?? "erro"}) — tento de novo no próximo boot.`,
    );
    return null;
  }
}

/**
 * Fecha a API pública do Supabase (ver SEGURANCA_SQL) e diz no log como ficou.
 * Nunca lança: segurança que falha vira aviso, não servidor fora do ar.
 */
export async function trancarApiPublica(): Promise<{ semRls: number; abertas: number; papeisPublicos: number } | null> {
  const passos = SEGURANCA_SQL.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
  for (const stmt of passos) {
    try {
      await pool.query(stmt);
    } catch (err) {
      logger.warn({ code: (err as { code?: string })?.code, msg: (err as Error)?.message }, "[banco] um passo da tranca não rodou");
    }
  }
  try {
    const { rows } = await pool.query(CONFERE_TRANCA);
    const r = (rows[0] ?? {}) as Record<string, unknown>;
    const semRls = Number(r.sem_rls ?? 0), abertas = Number(r.abertas ?? 0), papeisPublicos = Number(r.papeis_publicos ?? 0);
    if (abertas > 0 || semRls > 0) {
      logger.warn(
        { semRls, abertas },
        "[banco] ATENÇÃO: ainda há tabelas no schema public sem RLS ou abertas para a chave pública do Supabase. " +
        "Rode lib/db/supabase-exposto.mjs para ver quais.",
      );
    } else if (papeisPublicos > 0) {
      logger.info("[banco] API pública do Supabase trancada: RLS ligado e nenhuma tabela aberta para anon/authenticated.");
    }
    return { semRls, abertas, papeisPublicos };
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[banco] não consegui conferir a tranca");
    return null;
  }
}
