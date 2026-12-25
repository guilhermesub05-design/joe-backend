# B2B APP — CRM de Inteligência Comercial B2B

Plataforma comercial B2B com pipeline Kanban, gestão de equipe, analytics (BI),
Team War Room (chat), integração HubSpot e **WhatsApp (QR Code real + Business API oficial)**.

Backend em **Node.js / Express 5 + PostgreSQL (Drizzle ORM)**, frontend single-page
servido pelo próprio servidor (`public/index.html`).

---

## ⚠️ Requisitos importantes

Este app **NÃO roda em hospedagem PHP compartilhada** (Hostgator, Hostinger cPanel, etc.).
Ele precisa de um ambiente **Node.js** com processo persistente:

- **Node.js 20+** (recomendado Node 24)
- **PostgreSQL 14+**
- **pnpm** (`npm install -g pnpm`)
- Um servidor onde você controla o processo: **VPS** (DigitalOcean, Hetzner, AWS EC2,
  Contabo), Railway, Render, Fly.io, ou o próprio Replit.

> O WhatsApp via QR Code (WhatsApp Web / Baileys) mantém uma conexão persistente em
> memória — por isso exige um processo Node sempre ativo, impossível em hospedagem PHP.

---

## 🚀 Instalação e execução

```bash
# 1. Instale as dependências (na raiz do projeto)
pnpm install

# 2. Configure a variável de ambiente do banco
export DATABASE_URL="postgres://usuario:senha@localhost:5432/b2bapp"

# 3. Crie as tabelas no banco
pnpm --filter @workspace/db run push

# 4. Rode o servidor
pnpm --filter @workspace/api-server run dev
```

O servidor sobe na porta **8080** (ou na porta definida em `PORT`).
Acesse `http://localhost:8080`.

**Primeiro acesso:** não há login de fábrica. Defina `SEED_ADMIN_PASSWORD` antes da primeira subida (o administrador nasce com ela) ou, sem ela, defina a senha com `lib/db/resetar-senha.mjs`.

### Produção

```bash
pnpm --filter @workspace/api-server run build   # gera dist/ (bundle)
NODE_ENV=production PORT=8080 node artifacts/api-server/dist/index.js
```

Use um gerenciador de processos (`pm2`, `systemd`) para manter o app ativo:

```bash
pm2 start artifacts/api-server/dist/index.js --name b2bapp
```

---

## 📱 WhatsApp — dois canais

O app suporta **dois modos** de envio, na aba **WhatsApp**:

### 1. QR Code (WhatsApp Web — número pessoal/comercial comum)
- Clique em **"Gerar QR Code"**.
- Abra o WhatsApp no celular → **Aparelhos conectados** → **Conectar aparelho**.
- Escaneie o QR exibido na tela.
- Pronto: as mensagens saem do **seu próprio número**, sem custo por mensagem.
- A sessão fica salva em `.wpp-session/` e reconecta automaticamente.

> Usa a biblioteca **Baileys** (WhatsApp Web multi-device). Nenhum token da Meta é
> necessário. Ideal para PMEs que já usam WhatsApp normal.

### 2. Business Cloud API (oficial Meta)
- Preencha **Phone Number ID** e **Token** (obtidos no Meta for Developers).
- Envios usam a API oficial da Meta (templates, alto volume).

**Prioridade de envio:** se a sessão QR estiver conectada, ela é usada primeiro;
caso contrário, cai para a Business API (se configurada).

---

## 🗂️ Estrutura

```
lib/
  api-spec/     # OpenAPI (contrato — fonte da verdade)
  db/           # Schemas Drizzle + push de migração
artifacts/
  api-server/   # Servidor Express + frontend (public/index.html)
    src/
      routes/   # Handlers por domínio (leads, sellers, chat, integrations, ...)
      lib/
        whatsapp.ts  # Gerenciador da sessão WhatsApp Web (Baileys + QR)
        seed.ts      # Seed idempotente (admin + demo)
```

## 🔑 Variáveis de ambiente

| Variável       | Obrigatória | Descrição                                  |
|----------------|-------------|--------------------------------------------|
| `DATABASE_URL` | Sim         | String de conexão PostgreSQL               |
| `PORT`         | Não         | Porta do servidor (padrão 8080)            |
| `NODE_ENV`     | Não         | `production` em produção                    |

Credenciais de HubSpot e WhatsApp Business são salvas pela própria interface
(aba Configurações / WhatsApp) e persistidas no banco.

---

## 📄 Principais endpoints (`/api`)

- `POST /login` — autenticação
- `GET/POST/PUT/DELETE /leads` — pipeline Kanban
- `GET/POST/PUT/DELETE /sellers` — equipe
- `GET/POST /chat` — Team War Room
- `GET /analytics` · `GET /analytics/funnel` — BI
- `POST /integrations/pull` — importar leads do HubSpot
- **`POST /whatsapp/connect`** — inicia sessão QR e retorna estado
- **`GET /whatsapp/status`** — estado da conexão (`disconnected|connecting|qr|connected`) + QR (data URL)
- **`POST /whatsapp/disconnect`** — encerra a sessão QR
- **`POST /whatsapp/send`** — envia mensagem (QR primeiro, depois Business API)
- `GET /audit` — logs de auditoria (LGPD)
