# IALEAD CRM — Inteligência Comercial

API Node.js/Express para o IALEAD CRM — gestão e inteligência comercial B2B com pipeline Kanban, equipe, analytics e integrações.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all contracts)
- `lib/db/src/schema/` — Drizzle ORM schemas (leads, sellers, chat, settings, audit, users)
- `artifacts/api-server/src/routes/` — Express route handlers per domain
- `artifacts/api-server/src/lib/seed.ts` — DB seed (admin user + demo sellers + settings)

## API Endpoints

Base URL: `/api`

### Auth
- `POST /login` — autenticar (admin@b2bapp.com / admin123) — retorna token de sessão
- `GET /me` — revalida o token atual e retorna o usuário da sessão (usado no refresh)
- `POST /logout` — revoga a sessão atual no servidor

### Leads (Kanban CRM)
- `GET /leads` — listar todos (query: ?estagio=prospeccao)
- `POST /leads` — criar lead
- `GET /leads/:id` — buscar lead
- `PUT /leads/:id` — atualizar lead (estagio, valor, etc.)
- `DELETE /leads/:id` — deletar lead
- `DELETE /leads` — resetar funil completo

### Users & Access (RBAC — admin only)
- `GET /users` — listar usuários
- `POST /users` — criar usuário (name, email, password, phone, role)
- `PUT /users/:id` — atualizar usuário
- `DELETE /users/:id` — remover usuário (bloqueia auto-exclusão e último admin)
- `GET /users/:id/credentials?appUrl=` — gera uma senha temporária (senhas ficam com hash e não podem ser lidas de volta), salva o hash e retorna a mensagem de acesso pronta (login + senha temporária) para envio via WhatsApp/e-mail

### Contacts (Contatos & Base de Clientes)
- `GET /contacts` — listar toda a base de clientes
- `POST /contacts` — cadastrar cliente (empresa obrigatória; nome, email, telefone, documento, cargo, segmento, endereco, observacoes)
- `GET /contacts/:id` — buscar cliente + negócios (leads) vinculados
- `PUT /contacts/:id` — atualizar cliente
- `DELETE /contacts/:id` — remover cliente (desvincula leads antes: `leads.contact_id = null`)
- Leads têm `contact_id` opcional para vincular a um cliente da base (POST/PUT/GET aceitam/retornam `contact_id`)

### Sellers (Equipe)
- `GET /sellers` — listar equipe
- `POST /sellers` — adicionar vendedor (aceita `commission_rate` e `disc_profile`)
- `GET /sellers/:id` — buscar vendedor
- `PUT /sellers/:id` — atualizar vendedor
- `DELETE /sellers/:id` — remover vendedor
- `POST /sellers/:id/venda` — computar venda manual

### Products (Produtos & Comissões — admin/gestor)
- `GET /products` — listar produtos
- `POST /products` — cadastrar produto (name, category, price, commission_rate)
- `GET /products/:id` — buscar produto
- `PUT /products/:id` — atualizar produto
- `DELETE /products/:id` — remover produto

### Sales (Vendas — admin/gestor)
- `GET /sales?sellerId=` — histórico de vendas (opcional por vendedor)
- `POST /sales` — registrar venda; comissão calculada pela % do produto (ou % base do vendedor se sem produto). Incrementa `seller.revenue` de forma atômica em transação.

### Chat (Team War Room)
- `GET /chat` — listar mensagens
- `POST /chat` — enviar mensagem

### Settings
- `GET /settings` — buscar configurações do sistema (inclui `plan`: free|standard|pro e `meta_ads_token`/`google_ads_token`)
- `POST /settings` — salvar configurações (merge parcial; `plan` é a fonte de verdade do plano ativo)

### B2B AI (módulo exclusivo do Plano Pro — JOE está em todos os planos)
Todas as rotas `/b2b/*` exigem `settings.plan === "pro"` (guarda `requirePro` → 403 caso contrário). Combinam inteligência do CRM (leads reais) com Gemini.
- `POST /b2b/segmentacao` — clusteriza leads reais em segmentos (retorna `lead_ids`, `total`, `com_telefone`)
- `POST /b2b/copy-disparo` — gera variações de copy para disparo
- `POST /b2b/trafego-pago` — plano estruturado de tráfego pago (Meta/Google) em JSON
- `POST /b2b/disparo` — disparo real em massa via WhatsApp (`sendWppText`, substitui `{nome}`/`{empresa}`, throttle 1200ms, audit log)
- `POST /b2b/distribuicao-disc` — distribui leads reais entre vendedores conforme o perfil DISC de cada um (Gemini + carga atual); preview com `atribuicoes[]`, `justificativa`, `resumo`, `sem_atribuir`. Aceita `apenas_sem_dono` e `lead_ids` opcionais. DISC do vendedor é normalizado via `discLetter()` (aceita "D" ou "Dominante (D)")
- `POST /b2b/distribuicao-disc/aplicar` — aplica a distribuição (grava `leads.seller_id`), dedup de leads, audit log `B2B_AI_DISTRIBUICAO_DISC`

### Analytics (BI)
- `GET /analytics` — métricas gerais (CAC, LTV, ROI, meta)
- `GET /analytics/funnel` — performance por estágio do funil

### Integrations
- `POST /integrations/pull` — importar leads do HubSpot (real ou simulação)

### Audit (LGPD)
- `GET /audit` — logs de auditoria imutáveis

## Architecture decisions

- Auth sem JWT. Senhas são armazenadas com hash bcrypt (`bcryptjs`) e verificadas no login. Bancos antigos com senha em texto são migrados para hash automaticamente (no seed de startup e no primeiro login bem-sucedido).
- Sessões persistidas na tabela `sessions` (Postgres) com validade de 30 dias — sobrevivem a restart do servidor e refresh do navegador. Token guardado em `localStorage` no cliente e revalidado via `GET /me` ao carregar a página; expiradas/ inválidas caem na tela de login.
- Settings persistidas em tabela singular (upsert); leitura retorna defaults se vazio.
- Auditoria automática em todas operações críticas (create/update/delete de leads, logins, resets).
- HubSpot pull usa dados mockados quando token ausente/inválido; com token real chama a API oficial.
- Seed roda no startup mas é idempotente — não duplica dados existentes.

## Product

IALEAD é um CRM de inteligência comercial B2B que inclui:
- Pipeline Kanban com 4 estágios (Prospecção → Qualificado → Negociação → WIN)
- Score neural de qualificação de leads
- Gestão de equipe com comissionamento e perfil DISC
- Analytics: CAC, LTV, ROI, Win Rate, cálculo reverso de esforço
- Team War Room (chat em tempo real)
- Integração HubSpot (real e simulação)
- Logs de auditoria LGPD

## User preferences

- Código segue o padrão do projeto IALEAD (frontend HTML existente)
- API compatível com os endpoints chamados pelo frontend original

## Gotchas

- Sempre rodar `pnpm --filter @workspace/api-spec run codegen` após mudar openapi.yaml
- Após codegen, rodar `pnpm --filter @workspace/db run push` se mudar schemas
- Nunca nomear schemas OpenAPI como `<OperationIdPascal>Body` — causa TS2308
- Campos `numeric` do Drizzle retornam string; sempre fazer `parseFloat()` antes de responder

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
