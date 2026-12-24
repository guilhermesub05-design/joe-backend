// ─────────────────────────────────────────────────────────────────────────────
// Os acessos do Master Admin às empresas dos clientes — as regras, puras
//
// O dono da plataforma entra na empresa de um cliente para dar suporte (o
// cabeçalho x-portal-id, lib/portais.ts). Isso já ia para o log do servidor,
// que o cliente nunca vê. Agora cada visita fica registrada para o diretor do
// cliente: quando começou, quando terminou, o que foi visto e quantas
// alterações foram feitas (o detalhe de cada alteração já está na Auditoria).
//
// Uma visita é uma sequência de requisições com até 30 minutos entre elas. As
// consultas de rotina da tela (notificações a cada 30 s, o plano, os portais)
// não contam: não são o suporte olhando nada, e manteriam a visita "aberta"
// enquanto a aba estivesse esquecida no navegador.
// ─────────────────────────────────────────────────────────────────────────────
export const INTERVALO_DA_VISITA_MIN = 30;
export const MAX_AREAS = 15;

// Primeiro segmento do caminho → a área, como o cliente a reconhece no menu.
const AREAS: Record<string, string> = {
  leads: "Kanban", board: "Kanban", "lead-history": "Kanban", "lead_history": "Kanban", objecoes: "Kanban",
  contacts: "Contatos",
  sellers: "Equipe", vender: "Equipe",
  users: "Usuários & Acessos", perfis: "Usuários & Acessos",
  settings: "Configurações",
  analytics: "Dashboard e Analytics", "meu-painel": "Dashboard e Analytics", "primeiros-passos": "Dashboard e Analytics",
  funil: "Funil de Vendas",
  whatsapp: "WhatsApp",
  proposals: "Propostas", uploads: "Propostas",
  products: "Produtos",
  financeiro: "Financeiro",
  meetings: "Agenda", reunioes: "Agenda",
  chat: "Chat da equipe", dm: "Chat da equipe",
  agente: "JOE AI", b2b: "JOE AI", ai: "JOE AI", gemini: "JOE AI", joe: "JOE AI", copilot: "Copilot",
  audit: "Auditoria",
  importar: "Importação de planilha",
  sales: "Vendas e comissões", commissions: "Vendas e comissões",
  support: "Suporte",
  inbox: "E-mail",
  integrations: "Integrações", hubspot: "Integrações",
};

// Leituras de rotina da tela, que acontecem em qualquer aba (as configurações
// carregadas na entrada, as notificações a cada 30 s): não são o suporte
// olhando nada. Alteração nesses mesmos caminhos conta.
const ROTINA_GET = [/^\/settings$/, /^\/notifications/, /^\/dm\/unread/, /^\/whatsapp\/status/, /^\/funil\/handoffs\/contagem/];

export function ehAlteracao(metodo: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(metodo.toUpperCase());
}

/** A área do app que o pedido (método e caminho, sem o /api) representa, ou null quando é rotina ou plataforma. */
export function areaDoPedido(metodo: string, caminho: string): string | null {
  const c = caminho.split("?")[0] ?? "";
  if (!ehAlteracao(metodo) && ROTINA_GET.some((r) => r.test(c))) return null;
  const primeiro = c.replace(/^\/+/, "").split("/")[0] ?? "";
  return AREAS[primeiro] ?? null;
}

/** Acrescenta a área à lista (JSON), sem repetir e com limite. */
export function juntarArea(json: string, area: string): string {
  let lista: string[] = [];
  try { const v = JSON.parse(json); if (Array.isArray(v)) lista = v.filter((x) => typeof x === "string"); } catch { /* lista nova */ }
  if (!lista.includes(area) && lista.length < MAX_AREAS) lista.push(area);
  return JSON.stringify(lista);
}

export function lerAreas(json: string): string[] {
  try { const v = JSON.parse(json); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}
