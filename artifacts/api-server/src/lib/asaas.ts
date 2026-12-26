// ─────────────────────────────────────────────────────────────────────────────
// O Asaas (gateway de pagamento) — só as chamadas que a cobrança usa
//
// Configuração, toda por variável de ambiente (nunca no código nem no banco):
//   ASAAS_API_KEY        a chave da API (começa com $aact_prod_ ou $aact_hmlg_)
//   ASAAS_AMBIENTE       "producao" ou "sandbox" (se faltar, a chave decide)
//   ASAAS_URL            opcional: outro endereço (testes, proxy)
//   ASAAS_WEBHOOK_TOKEN  o token que o Asaas manda em cada aviso (webhook)
//
// Sem ASAAS_API_KEY, a cobrança automática fica desligada e "Assinar" continua
// abrindo um chamado, como antes. A chave nunca vai para o log nem para a tela.
// Documentação: https://docs.asaas.com (autenticação pelo cabeçalho access_token).
// Endereços oficiais (docs.asaas.com, "Authentication", outubro/2026):
//   produção  https://api.asaas.com/v3
//   sandbox   https://api-sandbox.asaas.com/v3   (o antigo sandbox.asaas.com/api/v3 saiu da documentação)
// ─────────────────────────────────────────────────────────────────────────────

const PRAZO_MS = 20_000;

function chave(): string {
  return process.env.ASAAS_API_KEY?.trim() ?? "";
}
export function asaasConfigurado(): boolean {
  return chave().length > 0;
}
export function ambienteAsaas(): "producao" | "sandbox" {
  const e = process.env.ASAAS_AMBIENTE?.trim().toLowerCase();
  if (e === "producao" || e === "produção" || e === "production") return "producao";
  if (e === "sandbox" || e === "homologacao" || e === "homologação") return "sandbox";
  return chave().startsWith("$aact_prod_") ? "producao" : "sandbox";
}
/** O endereço da API do Asaas para o ambiente configurado (ASAAS_URL, se definida, manda). */
export function baseDoAsaas(): string {
  const url = process.env.ASAAS_URL?.trim();
  if (url) return url.replace(/\/+$/, "");
  return ambienteAsaas() === "producao" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3";
}

export class ErroAsaas extends Error {
  status: number;
  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
  }
}

// A mensagem que vai para a tela: a do Asaas quando ele explica (CPF inválido,
// e-mail inválido...), senão uma genérica. Nunca o corpo cru.
function mensagemDoErro(status: number, corpo: unknown): string {
  const erros = (corpo as { errors?: { description?: string }[] } | null)?.errors;
  const d = Array.isArray(erros) ? erros.map((e) => e?.description).filter(Boolean).join(" ") : "";
  if (d) return `O Asaas recusou: ${d}`.slice(0, 300);
  if (status === 401) return "A chave do Asaas foi recusada. Confira ASAAS_API_KEY e o ambiente (produção ou sandbox).";
  return `O Asaas não respondeu como esperado (HTTP ${status}). Tente de novo em instantes.`;
}

async function chamar<T>(metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, corpo?: unknown): Promise<T> {
  if (!asaasConfigurado()) throw new ErroAsaas(503, "A cobrança automática não está configurada.");
  let r: Response;
  try {
    r = await fetch(`${baseDoAsaas()}${caminho}`, {
      method: metodo,
      headers: { "Content-Type": "application/json", Accept: "application/json", access_token: chave(), "User-Agent": "JOE-CRM" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch {
    throw new ErroAsaas(502, "Não consegui falar com o Asaas agora. Tente de novo em instantes.");
  }
  let j: unknown = null;
  try { j = await r.json(); } catch { /* corpo vazio */ }
  if (!r.ok) throw new ErroAsaas(r.status, mensagemDoErro(r.status, j));
  return j as T;
}

export async function criarCliente(o: { nome: string; documento: string; email: string; telefone?: string | null; referencia: string }): Promise<string> {
  const r = await chamar<{ id?: string }>("POST", "/customers", {
    name: o.nome, cpfCnpj: o.documento, email: o.email, mobilePhone: o.telefone || undefined, externalReference: o.referencia,
  });
  if (!r?.id) throw new ErroAsaas(502, "O Asaas não devolveu o cliente criado.");
  return r.id;
}

/** O ciclo do JOE no Asaas: mensal → MONTHLY, anual → YEARLY. */
export function cicloNoAsaas(ciclo: "mensal" | "anual" | undefined): "MONTHLY" | "YEARLY" {
  return ciclo === "anual" ? "YEARLY" : "MONTHLY";
}

export async function criarAssinatura(o: { cliente: string; valor: number; vencimento: string; descricao: string; referencia: string; ciclo?: "mensal" | "anual" }): Promise<{ id: string; status: string }> {
  // billingType UNDEFINED: quem paga escolhe boleto, PIX ou cartão na fatura.
  const r = await chamar<{ id?: string; status?: string }>("POST", "/subscriptions", {
    customer: o.cliente, billingType: "UNDEFINED", value: o.valor, nextDueDate: o.vencimento,
    cycle: cicloNoAsaas(o.ciclo), description: o.descricao, externalReference: o.referencia,
  });
  if (!r?.id) throw new ErroAsaas(502, "O Asaas não devolveu a assinatura criada.");
  return { id: r.id, status: String(r.status ?? "ACTIVE") };
}

/** Issue #17: uma cobrança única (a implantação do Personalizado), em que quem paga escolhe boleto, PIX ou cartão. */
export async function criarCobrancaUnica(o: { cliente: string; valor: number; vencimento: string; descricao: string; referencia: string }): Promise<{ id: string; status: string }> {
  const r = await chamar<{ id?: string; status?: string }>("POST", "/payments", {
    customer: o.cliente, billingType: "UNDEFINED", value: o.valor, dueDate: o.vencimento, description: o.descricao, externalReference: o.referencia,
  });
  if (!r?.id) throw new ErroAsaas(502, "O Asaas não devolveu a cobrança criada.");
  return { id: r.id, status: String(r.status ?? "PENDING") };
}

// ── A cobrança avulsa por Pix (a recarga de créditos de IA, melhorias-50) ─────
/** Uma cobrança única por Pix. A referência volta no aviso (webhook) do pagamento. */
export async function criarCobrancaPix(o: { cliente: string; valor: number; vencimento: string; descricao: string; referencia: string }): Promise<{ id: string; status: string }> {
  const r = await chamar<{ id?: string; status?: string }>("POST", "/payments", {
    customer: o.cliente, billingType: "PIX", value: o.valor, dueDate: o.vencimento, description: o.descricao, externalReference: o.referencia,
  });
  if (!r?.id) throw new ErroAsaas(502, "O Asaas não devolveu a cobrança criada.");
  return { id: r.id, status: String(r.status ?? "PENDING") };
}

/** O QR Code e o "copia e cola" do Pix de uma cobrança. */
export async function qrCodePix(pagamento: string): Promise<{ imagem: string; copiaECola: string; expiraEm: string | null }> {
  const r = await chamar<{ encodedImage?: string; payload?: string; expirationDate?: string }>("GET", `/payments/${encodeURIComponent(pagamento)}/pixQrCode`);
  if (!r?.payload) throw new ErroAsaas(502, "O Asaas não devolveu o Pix da cobrança.");
  return { imagem: String(r.encodedImage ?? ""), copiaECola: String(r.payload), expiraEm: r.expirationDate ? String(r.expirationDate) : null };
}

export type CobrancaAsaas = {
  id: string; status: string; dueDate: string; value: number; invoiceUrl: string | null;
  paymentDate: string | null; clientPaymentDate: string | null; deleted: boolean;
};
/** Uma cobrança como o Asaas manda (na lista ou dentro de um aviso), só com o que a cobrança do JOE usa. */
export function cobrancaDoAsaas(c: unknown): CobrancaAsaas | null {
  const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  const texto = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: o.id, status: String(o.status ?? ""), dueDate: String(o.dueDate ?? ""), value: Number(o.value ?? 0),
    invoiceUrl: texto(o.invoiceUrl), paymentDate: texto(o.paymentDate), clientPaymentDate: texto(o.clientPaymentDate), deleted: o.deleted === true,
  };
}

const POR_PAGINA = 100; // o máximo do Asaas
const PAGINAS_NO_MAXIMO = 20; // 2.000 cobranças: mais de 160 anos de mensalidade

/** Todas as cobranças da assinatura (GET /payments?subscription=, de página em página). */
export async function cobrancasDaAssinatura(id: string): Promise<CobrancaAsaas[]> {
  const todas: CobrancaAsaas[] = [];
  let offset = 0;
  for (let pagina = 0; pagina < PAGINAS_NO_MAXIMO; pagina++) {
    const r = await chamar<{ data?: unknown[]; hasMore?: boolean }>("GET", `/payments?subscription=${encodeURIComponent(id)}&offset=${offset}&limit=${POR_PAGINA}`);
    const dados = Array.isArray(r?.data) ? r.data : [];
    for (const c of dados) { const x = cobrancaDoAsaas(c); if (x) todas.push(x); }
    if (!r?.hasMore || dados.length === 0) return todas;
    offset += dados.length;
  }
  throw new ErroAsaas(502, "O Asaas devolveu cobranças demais para esta assinatura.");
}

/** A assinatura do lado do Asaas: existe nesta conta (e neste ambiente)? Ainda está ativa? */
export async function buscarAssinatura(id: string): Promise<{ id: string; status: string; deleted: boolean }> {
  const r = await chamar<{ id?: string; status?: string; deleted?: boolean }>("GET", `/subscriptions/${encodeURIComponent(id)}`);
  if (r?.id !== id) throw new ErroAsaas(502, "O Asaas não devolveu a assinatura pedida.");
  return { id: r.id, status: String(r.status ?? ""), deleted: r.deleted === true };
}

export async function atualizarAssinatura(id: string, o: { valor: number; descricao: string; ciclo?: "mensal" | "anual"; proximoVencimento?: string }): Promise<void> {
  // updatePendingPayments: a fatura que já está em aberto passa a ter o valor novo.
  // Mudando o ciclo, o nextDueDate diz quando vem a fatura seguinte (a que ainda
  // não foi gerada) — docs.asaas.com, "Atualizar assinatura existente".
  await chamar("PUT", `/subscriptions/${encodeURIComponent(id)}`, {
    value: o.valor, description: o.descricao, updatePendingPayments: true,
    ...(o.ciclo ? { cycle: cicloNoAsaas(o.ciclo) } : {}),
    ...(o.proximoVencimento ? { nextDueDate: o.proximoVencimento } : {}),
  });
}

export async function cancelarAssinatura(id: string): Promise<void> {
  await chamar("DELETE", `/subscriptions/${encodeURIComponent(id)}`);
}
