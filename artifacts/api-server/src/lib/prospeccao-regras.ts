// ─────────────────────────────────────────────────────────────────────────────
// A prospecção na rua (melhorias-53) — as regras, sem banco nem rede
//
// O vendedor na frente de um estabelecimento: o CNPJ da Receita vira a ficha do
// lead (razão social, nome fantasia, endereço em partes), o ponto no mapa vira a
// latitude/longitude do lead, e o JOE pergunta em voz alta o nome do contato —
// a IA ouve a resposta e devolve só o nome (e o cargo, se foi dito).
// ─────────────────────────────────────────────────────────────────────────────
import { cnpjValido, formatarCnpj, soDigitos } from "./provisionamento-regras.ts";

export type Endereco = {
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
};

export const PERGUNTA_DO_CONTATO = "Qual o nome do contato neste local?";

const PEQUENAS = new Set(["de", "da", "do", "das", "dos", "e", "em", "na", "no", "nas", "nos", "a", "o", "à", "ao", "aos", "para", "com", "por"]);
const SIGLAS = new Set(["ltda", "me", "epp", "eireli", "s/a", "s.a.", "sa", "mei", "cia", "s/n", "sn", "ii", "iii", "iv", "vi", "vii", "viii", "ix", "xi", "xii"]);

/** "AVENIDA PRESIDENTE KENNEDY" → "Avenida Presidente Kennedy"; "PADARIA DO ZE LTDA" → "Padaria do Ze LTDA". */
export function tituloPt(v: unknown): string | null {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!s) return null;
  return s.toLocaleLowerCase("pt-BR").split(" ").map((p, i) => {
    if (SIGLAS.has(p)) return p.toLocaleUpperCase("pt-BR");
    if (i > 0 && PEQUENAS.has(p)) return p;
    return p.replace(/(^|[-'’(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toLocaleUpperCase("pt-BR"));
  }).join(" ");
}

const curto = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim() : "";
  return s ? s.slice(0, max) : null;
};

function formatarCep(v: unknown): string | null {
  const d = soDigitos(v);
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : null;
}

function formatarTelefone(v: unknown): string | null {
  const d = soDigitos(v);
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  return null;
}

/** O endereço que chega da tela (ou do Google), limpo: textos curtos, CEP 00000-000, UF de 2 letras. Tudo vazio → null. */
export function lerEndereco(v: unknown): Endereco | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const uf = curto(o.uf, 2);
  const e: Endereco = {
    cep: formatarCep(o.cep),
    logradouro: curto(o.logradouro, 160),
    numero: curto(o.numero, 20),
    complemento: curto(o.complemento, 80),
    bairro: curto(o.bairro, 80),
    cidade: curto(o.cidade, 80),
    uf: uf && /^[A-Za-z]{2}$/.test(uf) ? uf.toUpperCase() : null,
  };
  return Object.values(e).some((x) => x !== null) ? e : null;
}

/** "Avenida Paulista, 1374 - Andar 2 — Bela Vista, São Paulo/SP · CEP 01311-902" (só o que existe). */
export function textoDoEndereco(v: unknown): string | null {
  const e = lerEndereco(v);
  if (!e) return null;
  const rua = [e.logradouro, e.numero].filter(Boolean).join(", ") + (e.complemento ? ` - ${e.complemento}` : "");
  const lugar = [e.bairro, [e.cidade, e.uf].filter(Boolean).join("/")].filter(Boolean).join(", ");
  const partes = [rua, lugar].filter(Boolean).join(" — ");
  return [partes, e.cep ? `CEP ${e.cep}` : ""].filter(Boolean).join(" · ") || null;
}

export type FichaDoCnpj = {
  cnpj: string;
  cnpj_formatado: string;
  razao_social: string;
  nome_fantasia: string | null;
  situacao: string | null;
  ativa: boolean;
  abertura: string | null;
  atividade: string | null;
  /** melhorias-99: o CNAE principal (7 dígitos), para o ramo no cadastro. */
  cnae: string | null;
  telefone: string | null;
  email: string | null;
  endereco: Endereco | null;
  endereco_texto: string | null;
};

/** A resposta da BrasilAPI no formato da ficha do lead. Sem razão social, não é ficha (null). */
export function fichaDoCnpj(cnpj: string, j: unknown): FichaDoCnpj | null {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const s = (k: string): string | null => curto(o[k], 300);
  const razao = s("razao_social");
  if (!razao) return null;
  const tipo = s("descricao_tipo_de_logradouro"), lg = s("logradouro");
  const rua = tituloPt(lg && tipo && !lg.toLocaleUpperCase("pt-BR").startsWith(tipo.toLocaleUpperCase("pt-BR")) ? `${tipo} ${lg}` : lg);
  const numero = s("numero");
  const endereco = lerEndereco({
    cep: s("cep"),
    logradouro: rua,
    numero: numero ? (/^s\/?n$/i.test(numero) ? "S/N" : numero) : null,
    complemento: tituloPt(s("complemento")),
    bairro: tituloPt(s("bairro")),
    cidade: tituloPt(s("municipio")),
    uf: s("uf"),
  });
  const situacao = s("descricao_situacao_cadastral");
  const email = s("email");
  const d = soDigitos(cnpj);
  return {
    cnpj: d,
    cnpj_formatado: formatarCnpj(d),
    razao_social: razao,
    nome_fantasia: tituloPt(s("nome_fantasia")),
    situacao,
    ativa: situacao ? /^ativa$/i.test(situacao) : true,
    abertura: s("data_inicio_atividade"),
    atividade: s("cnae_fiscal_descricao"),
    cnae: ((c) => (c.length === 7 ? c : null))(String(o.cnae_fiscal ?? "").replace(/\D/g, "")),
    telefone: formatarTelefone(s("ddd_telefone_1")) ?? formatarTelefone(s("ddd_telefone_2")),
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null,
    endereco,
    endereco_texto: textoDoEndereco(endereco),
  };
}

// ── O que o lead guarda da rua ───────────────────────────────────────────────
export type CamposDaRua = {
  cnpj?: string | null;
  razaoSocial?: string | null;
  endereco?: Endereco | null;
  latitude?: number | null;
  longitude?: number | null;
  placeId?: string | null;
};

const vazio = (v: unknown) => v === undefined || v === null || v === "";

function numeroDe(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\s*-?\d+([.,]\d+)?\s*$/.test(v)) return Number(v.replace(",", "."));
  return Number.NaN;
}

/** O ponto no mapa: os dois ou nenhum; dentro do globo; (0, 0) é GPS sem sinal, não um lugar. */
export function lerCoordenadas(lat: unknown, lng: unknown): { ok: true; latitude: number | null; longitude: number | null } | { ok: false } {
  if (vazio(lat) && vazio(lng)) return { ok: true, latitude: null, longitude: null };
  const a = numeroDe(lat), b = numeroDe(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return { ok: false };
  const r = (x: number) => Math.round(x * 1e7) / 1e7;
  return { ok: true, latitude: r(a), longitude: r(b) };
}

/**
 * O que veio da rua no corpo de um POST/PUT de lead. Só as chaves PRESENTES
 * entram (no PUT, a ausente fica como está; a vazia apaga). Um CNPJ, um ponto
 * ou um id de lugar inválido recusa o pedido inteiro, com o motivo.
 */
export function dadosDaRua(b: unknown): { ok: true; campos: CamposDaRua } | { ok: false; erro: string } {
  const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  const campos: CamposDaRua = {};
  if ("cnpj" in o) {
    if (vazio(o.cnpj)) campos.cnpj = null;
    else {
      const d = soDigitos(o.cnpj);
      if (!cnpjValido(d)) return { ok: false, erro: "CNPJ inválido: confira os números (os dois últimos são dígitos verificadores)." };
      campos.cnpj = d;
    }
  }
  if ("razao_social" in o) campos.razaoSocial = curto(o.razao_social, 200);
  if ("endereco" in o) {
    if (!vazio(o.endereco) && (typeof o.endereco !== "object" || Array.isArray(o.endereco))) return { ok: false, erro: "Endereço inválido." };
    campos.endereco = lerEndereco(o.endereco);
  }
  if ("latitude" in o || "longitude" in o) {
    const c = lerCoordenadas(o.latitude, o.longitude);
    if (!c.ok) return { ok: false, erro: "O ponto no mapa (latitude e longitude) não é válido." };
    campos.latitude = c.latitude;
    campos.longitude = c.longitude;
  }
  if ("place_id" in o) {
    if (vazio(o.place_id)) campos.placeId = null;
    else if (typeof o.place_id === "string" && /^[A-Za-z0-9_-]{10,300}$/.test(o.place_id)) campos.placeId = o.place_id;
    else return { ok: false, erro: "O lugar do mapa não é válido." };
  }
  return { ok: true, campos };
}

// ── O ouvido do JOE: o nome do contato ──────────────────────────────────────
export const SISTEMA_DO_OUVIDO = `PROSPECÇÃO NA RUA — você é o ouvido do JOE, o assistente de vendas.
Um vendedor está na frente de um estabelecimento e o JOE perguntou em voz alta: "${PERGUNTA_DO_CONTATO}"
O áudio é a resposta do vendedor, em português do Brasil. Devolva só JSON com:
- "transcricao": o que foi dito, literal, sem comentários;
- "nome": só o nome da pessoa de contato (ex.: "Carlos", "Maria Souza"), sem o cargo, sem "é o"/"é a", sem pontuação; vazio se nenhuma pessoa foi nomeada;
- "cargo": o cargo ou papel da pessoa, se foi dito (ex.: "gerente", "dono", "compradora"); senão vazio.
Não invente: sem fala clara no áudio, devolva os três campos vazios.`;

export const ESQUEMA_DO_OUVIDO = {
  type: "object",
  properties: {
    transcricao: { type: "string" },
    nome: { type: "string" },
    cargo: { type: "string" },
  },
  required: ["transcricao", "nome", "cargo"],
} as const;

const PARTICULAS = new Set(["da", "de", "do", "das", "dos", "e"]);

/** O nome como se escreve: "dona maria da silva" → "Dona Maria da Silva". */
export function nomeProprio(v: unknown): string | null {
  let s = typeof v === "string" ? v : "";
  s = s.replace(/^\s*(?:(?:o|a)\s+)?(?:nome\s+(?:dele|dela|do\s+contato)?\s*(?:é|e)\s+|(?:ele|ela)?\s*se\s+chama\s+|chama[- ]se\s+|(?:é|e)\s+(?:o|a)\s+|(?:é|e)\s+)/i, "");
  s = s.replace(/[^\p{L}\p{M}' .-]/gu, " ").replace(/\s+/g, " ").replace(/^[\s.'-]+|[\s.'-]+$/g, "");
  if (!/\p{L}/u.test(s)) return null;
  return s.slice(0, 80).toLocaleLowerCase("pt-BR").split(" ").map((p, i) =>
    i > 0 && PARTICULAS.has(p) ? p : p.replace(/(^|[-'’])(\p{L})/gu, (_m, a: string, b: string) => a + b.toLocaleUpperCase("pt-BR")),
  ).join(" ");
}

/** A resposta da IA (JSON, às vezes entre ```), limpa: transcrição curta, o nome próprio, o cargo com inicial maiúscula. */
export function lerOuvido(texto: string): { transcricao: string; nome: string | null; cargo: string | null } {
  let j: Record<string, unknown> = {};
  const limpo = String(texto ?? "").replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "");
  try {
    const x = JSON.parse(limpo);
    if (x && typeof x === "object" && !Array.isArray(x)) j = x as Record<string, unknown>;
  } catch {
    const m = limpo.match(/\{[\s\S]*\}/);
    if (m) { try { j = JSON.parse(m[0]) as Record<string, unknown>; } catch { j = {}; } }
  }
  const transcricao = (typeof j.transcricao === "string" ? j.transcricao : "").replace(/\s+/g, " ").trim().slice(0, 500);
  const cargoBruto = typeof j.cargo === "string" ? j.cargo.replace(/[^\p{L}\p{M} /-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) : "";
  const cargo = cargoBruto ? cargoBruto.charAt(0).toLocaleUpperCase("pt-BR") + cargoBruto.slice(1).toLocaleLowerCase("pt-BR") : null;
  return { transcricao, nome: nomeProprio(j.nome), cargo };
}

const MIMES: Record<string, string> = {
  "audio/wav": "audio/wav", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav",
  "audio/webm": "audio/webm", "audio/ogg": "audio/ogg", "audio/mp4": "audio/mp4",
  "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg", "audio/aac": "audio/aac",
};

/** O tipo do áudio gravado, sem os parâmetros ("audio/webm;codecs=opus" → "audio/webm"); fora da lista → null. */
export function mimeDoAudio(v: unknown): string | null {
  const m = typeof v === "string" ? v.split(";")[0]!.trim().toLowerCase() : "";
  return MIMES[m] ?? null;
}
