// ─────────────────────────────────────────────────────────────────────────────
// As regras da captura de leads dos ANÚNCIOS (sem banco e sem rede; a rota
// mora em routes/anuncios.ts). O que chega e de onde:
//
//   Meta (Facebook/Instagram) Lead Ads, pelo Zapier, Make ou n8n: os campos do
//     formulário soltos (full_name, email, phone_number...) ou o lead da Meta
//     como vem da API (field_data: [{ name, values }]).
//   Google Ads, direto (o webhook do formulário de leads): user_column_data
//     ([{ column_id: "FULL_NAME", string_value }]), google_key e is_test.
//   RD Station Marketing, direto (o webhook de conversão): { leads: [...] }.
//   Qualquer outra ferramenta: um JSON (ou formulário) com nome, e-mail e telefone.
//
// O que não é nome, e-mail, telefone, empresa, cargo ou campanha (as perguntas
// extras do formulário) vai para a observação do negócio. Ids, chaves e tokens
// nunca entram.
// ─────────────────────────────────────────────────────────────────────────────

export type OrigemDoAnuncio = "meta" | "google" | "rd" | "outro";
export type LeadDoAnuncio = {
  nome: string; email: string | null; telefone: string | null; empresa: string; cargo: string | null; mensagem: string | null;
  origem: string; fonte: OrigemDoAnuncio;
  utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; utmTerm: string | null;
  /** O id do lead lá (Meta, Google, RD): o mesmo aviso repetido não vira duas entradas. */
  externo: string | null;
};
export type LidoDoAnuncio = { ok: true; teste: boolean; fonte: OrigemDoAnuncio; leads: LeadDoAnuncio[] } | { ok: false; erro: string };

const limpo = (v: unknown, max = 300): string =>
  typeof v === "string" || typeof v === "number" ? String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
/** "Nome Completo", "E-mail", "phone_number" → nome_completo, e_mail, phone_number. */
export const chaveDoCampo = (k: string): string =>
  k.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const utm = (v: unknown): string | null => { const s = limpo(v, 120).toLowerCase(); return s || null; };
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;

const CAMPOS: Record<string, string[]> = {
  nome: ["full_name", "fullname", "name", "nome", "nome_completo", "seu_nome", "nome_e_sobrenome", "contact_name"],
  primeiro: ["first_name", "primeiro_nome"],
  ultimo: ["last_name", "sobrenome", "ultimo_nome"],
  email: ["email", "e_mail", "email_address", "work_email", "seu_email", "email_lead", "user_email", "endereco_de_email", "seu_e_mail"],
  telefone: ["phone_number", "phone", "telefone", "celular", "whatsapp", "mobile_phone", "personal_phone", "work_phone", "numero_de_telefone",
    "telefone_celular", "tel", "fone", "seu_whatsapp", "seu_telefone", "numero_de_whatsapp"],
  empresa: ["company_name", "company", "empresa", "nome_da_empresa", "business_name", "organization", "razao_social", "sua_empresa"],
  cargo: ["job_title", "cargo", "funcao", "seu_cargo"],
  campanha: ["campaign_name", "campaign", "utm_campaign", "campanha", "nome_da_campanha"],
  conjunto: ["adset_name", "ad_set_name", "adgroup_name", "ad_group_name", "conjunto_de_anuncios", "utm_term"],
  anuncio: ["ad_name", "anuncio", "creative_name", "nome_do_anuncio", "utm_content"],
  formulario: ["form_name", "formulario", "nome_do_formulario"],
  plataforma: ["platform", "plataforma"],
  fonte: ["utm_source"],
  meio: ["utm_medium"],
};
const CONHECIDOS = new Set(Object.values(CAMPOS).flat());
/** Ids, chaves, tokens, datas e o que a ferramenta põe por conta própria: não viram observação. */
const ESCONDIDO = /(^|_)(id|ids|uuid|key|token|secret|senha|password|hash|signature|assinatura|gclid|gcl_id|fbclid|created_time|created_at|api_version|is_test|is_organic|consent|disclaimer)($|_)/;
const IGNORAR = new Set(["identificador", "conversion_identifier", "event_identifier", "traffic_source", "traffic_medium", "traffic_campaign", "traffic_value",
  "legal_bases", "form_url", "page_url", "referrer", "user_agent"]);

type Campos = Map<string, { rotulo: string; valor: string }>;
function somar(c: Campos, rotulo: string, valor: unknown): void {
  const v = Array.isArray(valor) ? valor.map((x) => limpo(x)).filter(Boolean).join(", ") : limpo(valor, 1000);
  const k = chaveDoCampo(rotulo);
  if (!k || !v || c.has(k)) return;
  c.set(k, { rotulo: limpo(rotulo, 80), valor: v });
}
/** As coisas soltas de um objeto (um nível; "data", "lead" e "fields" de dentro também). */
function soltos(c: Campos, o: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" || typeof v === "number") somar(c, k, v);
    else if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) somar(c, k, v);
  }
  for (const dentro of ["data", "lead", "fields", "campos", "answers"]) {
    const d = o[dentro];
    if (d && typeof d === "object" && !Array.isArray(d)) soltos(c, d as Record<string, unknown>);
  }
}
const pegar = (c: Campos, campo: keyof typeof CAMPOS): string => { for (const k of CAMPOS[campo]!) { const x = c.get(k); if (x) return x.valor; } return ""; };

function montar(c: Campos, fonte: OrigemDoAnuncio, extra: { externo?: unknown; origem?: string; source?: unknown; medium?: unknown; campanha?: unknown; mensagem?: string[] } = {}): LeadDoAnuncio | string {
  let nome = pegar(c, "nome");
  if (!nome) nome = [pegar(c, "primeiro"), pegar(c, "ultimo")].filter(Boolean).join(" ");
  const emailCru = pegar(c, "email").toLowerCase();
  const email = RE_EMAIL.test(emailCru) ? emailCru.slice(0, 160) : null;
  const telCru = pegar(c, "telefone").replace(/[^\d+()\s-]/g, "").trim().slice(0, 30);
  const telefone = telCru.replace(/\D/g, "").length >= 8 ? telCru : null;
  if (!email && !telefone) return "O lead chegou sem e-mail e sem telefone: não há como falar com ele.";
  if (!nome) nome = email ? email.split("@")[0]! : "Lead do anúncio";
  const plataforma = pegar(c, "plataforma").toLowerCase();
  const insta = /^(ig|instagram)$/.test(plataforma), face = /^(fb|facebook)$/.test(plataforma);
  const origem = extra.origem ?? (fonte === "meta" ? `Meta Ads${insta ? " (Instagram)" : face ? " (Facebook)" : ""}` : fonte === "google" ? "Google Ads" : fonte === "rd" ? "RD Station" : "Anúncio");
  const campanha = pegar(c, "campanha") || limpo(extra.campanha, 120);
  // As perguntas extras do formulário: "Pergunta: resposta", uma por linha.
  const linhas = [...(extra.mensagem ?? [])];
  const formulario = pegar(c, "formulario");
  if (formulario) linhas.push(`Formulário: ${formulario}`);
  for (const [k, x] of c) {
    if (CONHECIDOS.has(k) || IGNORAR.has(k) || ESCONDIDO.test(k)) continue;
    const rotulo = x.rotulo.replace(/_/g, " ");
    linhas.push(`${rotulo.charAt(0).toUpperCase()}${rotulo.slice(1)}: ${x.valor}`);
    if (linhas.length >= 15) break;
  }
  return {
    nome: nome.slice(0, 120), email, telefone, empresa: (pegar(c, "empresa") || nome).slice(0, 160), cargo: pegar(c, "cargo").slice(0, 120) || null,
    mensagem: linhas.length ? linhas.join("\n").slice(0, 2000) : null, origem, fonte,
    utmSource: utm(pegar(c, "fonte")) ?? utm(extra.source) ?? (fonte === "meta" ? (insta ? "instagram" : "facebook") : fonte === "google" ? "google" : fonte === "rd" ? "rd station" : null),
    utmMedium: utm(pegar(c, "meio")) ?? utm(extra.medium) ?? (fonte === "meta" ? "paid_social" : fonte === "google" ? "cpc" : null),
    utmCampaign: utm(campanha), utmContent: utm(pegar(c, "anuncio")), utmTerm: utm(pegar(c, "conjunto")),
    externo: limpo(extra.externo, 120) || null,
  };
}

/** Os leads de um aviso, de qualquer uma das origens. */
export function leadsDoAnuncio(corpo: unknown, origemDoEndereco?: unknown): LidoDoAnuncio {
  const b = (corpo && typeof corpo === "object" && !Array.isArray(corpo) ? corpo : {}) as Record<string, unknown>;
  const pedida = String(origemDoEndereco ?? "").toLowerCase();
  const fonte: OrigemDoAnuncio =
    pedida === "meta" || pedida === "google" || pedida === "rd" ? pedida
      : Array.isArray(b.user_column_data) || typeof b.google_key === "string" ? "google"
        : Array.isArray(b.leads) ? "rd"
          : Array.isArray(b.field_data) || /^(fb|ig|facebook|instagram)$/i.test(limpo(b.platform)) ? "meta" : "outro";

  // Google Ads: as colunas do formulário (o teste do botão "Enviar dados de teste" não vira lead).
  if (Array.isArray(b.user_column_data)) {
    const c: Campos = new Map();
    for (const col of b.user_column_data as Record<string, unknown>[]) {
      const id = limpo(col?.column_id, 80);
      const conhecido = /^(FULL_NAME|FIRST_NAME|LAST_NAME|EMAIL|WORK_EMAIL|PHONE_NUMBER|WORK_PHONE|COMPANY_NAME|JOB_TITLE)$/.test(id);
      somar(c, conhecido ? id.toLowerCase() : limpo(col?.column_name, 120) || id, col?.string_value);
    }
    const teste = b.is_test === true || b.is_test === "true";
    const l = montar(c, "google", { externo: b.lead_id, campanha: b.campaign_name ?? b.campaign_id });
    if (typeof l === "string") return teste ? { ok: true, teste, fonte: "google", leads: [] } : { ok: false, erro: l };
    return { ok: true, teste, fonte: "google", leads: teste ? [] : [l] };
  }
  // RD Station: um ou mais leads, com a conversão (a origem do tráfego) de cada um.
  if (Array.isArray(b.leads)) {
    const leads: LeadDoAnuncio[] = [];
    for (const x of (b.leads as Record<string, unknown>[]).slice(0, 50)) {
      if (!x || typeof x !== "object") continue;
      const c: Campos = new Map();
      // Do cadastro do RD, só o que importa para vender; do resto, as respostas do formulário da conversão.
      for (const k of ["name", "email", "personal_phone", "mobile_phone", "company", "job_title"]) somar(c, k, x[k]);
      somar(c, "Cidade", x.city); somar(c, "Estado", x.state);
      const conv = ((x.last_conversion ?? x.first_conversion) ?? {}) as Record<string, unknown>;
      const conteudo = (conv.content ?? {}) as Record<string, unknown>;
      soltos(c, conteudo);
      const o = (conv.conversion_origin ?? {}) as Record<string, unknown>;
      const ident = limpo(conteudo.identificador ?? conv.event_identifier, 120);
      const l = montar(c, "rd", {
        externo: x.uuid ?? x.id, source: o.source, medium: o.medium, campanha: o.campaign,
        mensagem: ident ? [`Conversão no RD Station: ${ident}`] : [],
      });
      if (typeof l !== "string") leads.push(l);
    }
    return leads.length ? { ok: true, teste: false, fonte: "rd", leads } : { ok: false, erro: "O aviso do RD Station chegou sem lead com e-mail ou telefone." };
  }
  // Meta pelo Zapier/Make/n8n (ou qualquer outra ferramenta): os campos soltos e o field_data da Meta.
  const c: Campos = new Map();
  if (Array.isArray(b.field_data)) for (const f of b.field_data as Record<string, unknown>[]) somar(c, limpo(f?.name, 120), f?.values);
  soltos(c, b);
  const l = montar(c, fonte, { externo: b.leadgen_id ?? b.lead_id ?? (fonte === "meta" ? b.id : null) });
  if (typeof l === "string") return { ok: false, erro: l };
  return { ok: true, teste: false, fonte, leads: [l] };
}

/** O telefone para achar o mesmo contato: DDD + os últimos 8 números (com ou sem 55 e sem ligar para o 9 a mais). */
export function chaveDoTelefone(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  return d.length === 10 || d.length === 11 ? d.slice(0, 2) + d.slice(-8) : null;
}
