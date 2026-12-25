// ─────────────────────────────────────────────────────────────────────────────
// melhorias-84: o domínio próprio da empresa na Cloudflare (Cloudflare for SaaS, "Custom Hostnames").
//
// Com CLOUDFLARE_API_TOKEN e CLOUDFLARE_ZONE_ID (a zona do domínio neutro) no servidor, o JOE liga sozinho o domínio
// da empresa na Cloudflare quando o TXT prova que ele é dela, e desliga quando a empresa tira ou troca o domínio. A
// Cloudflare emite o certificado (HTTPS) sozinha quando o CNAME já aponta para o alvo. Sem as duas variáveis, o
// Master Admin recebe o aviso para ligar à mão. O token nunca vai para o registro nem para a tela.
// ─────────────────────────────────────────────────────────────────────────────

const api = (): string => (process.env.CLOUDFLARE_API_URL ?? "https://api.cloudflare.com/client/v4").trim().replace(/\/+$/, "");
const token = (): string => (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
const zona = (): string => (process.env.CLOUDFLARE_ZONE_ID ?? "").trim();

export const cloudflareLigada = (): boolean => !!(token() && /^[A-Za-z0-9_-]{1,64}$/.test(zona()));

type Resposta = { success?: boolean; errors?: { message?: string }[]; result?: unknown };
type NomeNaCloudflare = { id: string; hostname: string; status?: string; ssl?: { status?: string } };

async function chamar(metodo: "GET" | "POST" | "DELETE", sufixo: string, corpo?: unknown): Promise<Resposta> {
  const r = await fetch(`${api()}/zones/${encodeURIComponent(zona())}/custom_hostnames${sufixo}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", Accept: "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
  const j = (await r.json().catch(() => ({}))) as Resposta;
  if (!r.ok || j.success === false) {
    const detalhe = (j.errors ?? []).map((e) => String(e?.message ?? "")).filter(Boolean).join("; ").slice(0, 200);
    throw new Error(`a Cloudflare respondeu ${r.status}${detalhe ? `: ${detalhe}` : ""}`);
  }
  return j;
}

async function acharNaCloudflare(d: string): Promise<NomeNaCloudflare | null> {
  const j = await chamar("GET", `?hostname=${encodeURIComponent(d)}`);
  const lista = Array.isArray(j.result) ? (j.result as NomeNaCloudflare[]) : [];
  return lista.find((x) => String(x?.hostname ?? "").toLowerCase() === d) ?? null;
}

/** Liga o domínio na Cloudflare (se ainda não está). Devolve a situação do certificado. */
export async function ligarNaCloudflare(d: string): Promise<{ criado: boolean; ssl: string | null }> {
  const ja = await acharNaCloudflare(d);
  if (ja) return { criado: false, ssl: ja.ssl?.status ?? null };
  const j = await chamar("POST", "", { hostname: d, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } });
  const novo = (j.result ?? {}) as Partial<NomeNaCloudflare>;
  return { criado: true, ssl: novo.ssl?.status ?? null };
}

/** Tira o domínio da Cloudflare (quando a empresa tira ou troca). false: não estava lá. */
export async function desligarNaCloudflare(d: string): Promise<boolean> {
  const ja = await acharNaCloudflare(d);
  if (!ja?.id) return false;
  await chamar("DELETE", `/${encodeURIComponent(ja.id)}`);
  return true;
}
