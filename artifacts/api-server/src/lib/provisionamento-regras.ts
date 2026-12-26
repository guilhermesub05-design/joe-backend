// ─────────────────────────────────────────────────────────────────────────────
// Provisionar uma empresa nova pelo Command Center — as regras, sem banco
//
// O Master Admin "dá à luz" um cliente num formulário só: a identidade (nome,
// razão social, CNPJ, endereço reservado), o dono da conta (que recebe o
// convite e cria a própria senha), a licença (o plano e, se for o caso, os
// limites e as funcionalidades sob medida) e, para uma demonstração de venda,
// o portal já populado. Este arquivo valida e normaliza o pedido; quem grava,
// numa transação só, é lib/provisionar.ts.
//
// A licença sob medida (os "overrides") mora na própria empresa, por cima do
// plano: o que não foi marcado segue o plano, sempre. Marcar é exceção, e a
// exceção é explícita — "liberar" ou "bloquear" uma funcionalidade, "15" ou
// "ilimitado" num limite. Nunca um terceiro estado silencioso.
// ─────────────────────────────────────────────────────────────────────────────
import { RECURSOS, type Cotas, type Plano, type Recurso } from "./plano-regras.ts";
import { gravarEscolha } from "./enterprise-regras.ts";

/** Só os algarismos (CNPJ, telefone). */
export function soDigitos(v: unknown): string {
  return String(v ?? "").replace(/\D+/g, "");
}

/** O CNPJ de verdade: 14 algarismos, os dois dígitos verificadores certos, e não "11111111111111". */
export function cnpjValido(v: unknown): boolean {
  const d = soDigitos(v);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const digito = (base: string): number => {
    const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const soma = [...base].reduce((s, c, i) => s + Number(c) * pesos[i]!, 0);
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = digito(d.slice(0, 12));
  const d2 = digito(d.slice(0, 12) + d1);
  return d.endsWith(`${d1}${d2}`);
}

/** 00.000.000/0000-00 */
export function formatarCnpj(v: unknown): string {
  const d = soDigitos(v);
  if (d.length !== 14) return d;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

// ── O endereço reservado (acme.joeapp.com.br) ───────────────────────────────
// Os nomes que são do próprio JOE (ou que confundiriam um cliente) não se dão.
export const SUBDOMINIOS_RESERVADOS: ReadonlySet<string> = new Set([
  "www", "app", "api", "admin", "master", "master-admin", "painel", "joe", "joeapp", "suporte", "ajuda",
  "mail", "email", "smtp", "imap", "pop", "ftp", "status", "blog", "docs", "dev", "teste", "staging",
  "cdn", "assets", "static", "login", "entrar", "conta", "contas", "cobranca", "pagamento", "billing",
  "clientes", // melhorias-84: o alvo do CNAME dos domínios próprios (clientes.<domínio neutro>)
  // melhorias-89: joeapp.com.br/<endereço> é o endereço curto da empresa; os caminhos do próprio site ficam de fora.
  "demo", "demonstracao", "apresentacao", "agente", "landing", "proposta", "excluir-conta",
  "agendar", // melhorias-110: joeapp.com.br/agendar/<endereço>, a página para o cliente marcar
]);

/** Do que foi digitado ("Acme Distribuidora Ltda.") para o endereço ("acme-distribuidora-ltda"). */
export function normalizarSubdominio(v: unknown): string {
  return String(v ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

/** null quando o endereço serve; senão, o motivo em português. */
export function problemaDoSubdominio(s: string): string | null {
  if (s.length < 3) return "O endereço precisa de pelo menos 3 letras ou números.";
  if (s.length > 40) return "O endereço tem no máximo 40 caracteres.";
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)) return "Use só letras minúsculas, números e hífen (sem começar ou terminar com hífen).";
  if (s.includes("--")) return "Não use dois hífens seguidos.";
  if (SUBDOMINIOS_RESERVADOS.has(s)) return `"${s}" é um endereço do próprio JOE. Escolha outro.`;
  return null;
}

// ── A licença sob medida ────────────────────────────────────────────────────
// null = ilimitado; a chave ausente = segue o plano.
export type Limites = Partial<Record<keyof Cotas, number | null>>;
export const LIMITES_CHAVES: readonly (keyof Cotas)[] = ["vendedores", "reunioes", "propostas", "usuarios"];
export const NOME_DO_LIMITE: Readonly<Record<keyof Cotas, string>> = {
  vendedores: "Vendedores na Equipe",
  reunioes: "Reuniões analisadas pelo Copilot por mês",
  propostas: "Propostas por mês",
  usuarios: "Usuários (logins) da empresa",
};
export const LIMITE_MAXIMO = 100_000;

/** Só as chaves conhecidas; null (ilimitado) ou um inteiro de 0 a 100.000. O resto é ignorado. */
export function lerLimites(v: unknown): Limites {
  const saida: Limites = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return saida;
  for (const k of LIMITES_CHAVES) {
    if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
    const x = (v as Record<string, unknown>)[k];
    if (x === null) { saida[k] = null; continue; }
    const n = typeof x === "string" && x.trim() !== "" ? Number(x) : x;
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= LIMITE_MAXIMO) saida[k] = n;
  }
  return saida;
}

export type RecursosSobMedida = Partial<Record<Recurso, boolean>>;

/** Só funcionalidades que existem, e só true (liberar) ou false (bloquear). */
export function lerRecursosSobMedida(v: unknown): RecursosSobMedida {
  const saida: RecursosSobMedida = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return saida;
  for (const k of Object.keys(RECURSOS) as Recurso[]) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === "boolean") saida[k] = x;
  }
  return saida;
}

/** As cotas do plano com os limites sob medida por cima. */
export function aplicarLimites(cotas: Cotas, limites: Limites): Cotas {
  const saida = { ...cotas };
  for (const k of LIMITES_CHAVES) {
    if (Object.prototype.hasOwnProperty.call(limites, k)) saida[k] = limites[k] ?? null;
  }
  return saida;
}

/** O plano decide; a marcação da empresa, quando existe, decide por cima dele. */
export function recursoComSobMedida(doPlano: boolean, sobMedida: boolean | undefined): boolean {
  return typeof sobMedida === "boolean" ? sobMedida : doPlano;
}

/** Tem alguma coisa sob medida? (para o selo na carteira). */
export function temSobMedida(limites: Limites, recursos: RecursosSobMedida): boolean {
  return Object.keys(limites).length > 0 || Object.keys(recursos).length > 0;
}

/** Em uma linha, para a auditoria: "Vendedores: 40 · Copilot: bloqueado". */
export function descreverSobMedida(limites: Limites, recursos: RecursosSobMedida): string {
  const partes: string[] = [];
  for (const k of LIMITES_CHAVES) {
    if (Object.prototype.hasOwnProperty.call(limites, k)) partes.push(`${NOME_DO_LIMITE[k]}: ${limites[k] === null ? "ilimitado" : limites[k]}`);
  }
  for (const [k, v] of Object.entries(recursos) as [Recurso, boolean][]) partes.push(`${RECURSOS[k].nome}: ${v ? "liberado" : "bloqueado"}`);
  return partes.join(" · ");
}

// ── O pedido inteiro ────────────────────────────────────────────────────────
export type PedidoDeProvisionamento = {
  nome: string;
  razaoSocial: string | null;
  cnpj: string | null;
  subdominio: string | null;
  dono: { nome: string; email: string };
  enviarConvite: boolean;
  plano: Plano;
  /** O Enterprise (melhorias-69): o Ultra com a marca. */
  enterprise: boolean;
  limites: Limites;
  recursos: RecursosSobMedida;
  demo: boolean;
  obs: string | null;
};

export type ResultadoDaValidacao =
  | { ok: true; pedido: PedidoDeProvisionamento }
  | { ok: false; erros: Record<string, string> };

const texto = (v: unknown, max: number): string => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Os limites e as funcionalidades sob medida, com erro por campo para o que veio errado. */
export function validarLicenca(c: Record<string, unknown>): { limites: Limites; recursos: RecursosSobMedida; erros: Record<string, string> } {
  const erros: Record<string, string> = {};
  // Um limite digitado errado não pode virar "segue o plano" calado.
  const limitesBrutos = (c.limites && typeof c.limites === "object" ? c.limites : {}) as Record<string, unknown>;
  const limites = lerLimites(limitesBrutos);
  for (const k of LIMITES_CHAVES) {
    if (Object.prototype.hasOwnProperty.call(limitesBrutos, k) && !Object.prototype.hasOwnProperty.call(limites, k)) {
      erros[`limites.${k}`] = `${NOME_DO_LIMITE[k]}: use um número inteiro de 0 a ${LIMITE_MAXIMO.toLocaleString("pt-BR")}, ou "ilimitado".`;
    }
  }
  return { limites, recursos: lerRecursosSobMedida(c.recursos), erros };
}

/**
 * Valida o formulário inteiro de uma vez: cada problema volta com o nome do
 * campo, para a tela marcar todos juntos em vez de um por tentativa.
 */
export function validarProvisionamento(corpo: unknown): ResultadoDaValidacao {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const dono = (c.dono && typeof c.dono === "object" ? c.dono : {}) as Record<string, unknown>;
  const erros: Record<string, string> = {};

  const nome = texto(c.nome, 120);
  if (nome.length < 2) erros.nome = "Dê um nome à empresa (como ela vai aparecer no JOE).";

  const razaoSocial = texto(c.razao_social, 160) || null;

  const cnpjDigitado = soDigitos(c.cnpj);
  let cnpj: string | null = null;
  if (cnpjDigitado) {
    if (!cnpjValido(cnpjDigitado)) erros.cnpj = "CNPJ inválido: confira os números (os dois últimos são dígitos verificadores).";
    else cnpj = cnpjDigitado;
  }

  let subdominio: string | null = null;
  if (String(c.subdominio ?? "").trim()) {
    const s = normalizarSubdominio(c.subdominio);
    const p = problemaDoSubdominio(s);
    if (p) erros.subdominio = p;
    else subdominio = s;
  }

  const donoNome = texto(dono.nome, 120);
  if (donoNome.length < 2) erros["dono.nome"] = "Informe o nome de quem vai administrar a conta.";
  const donoEmail = String(dono.email ?? "").trim().toLowerCase().slice(0, 160);
  if (!EMAIL.test(donoEmail)) erros["dono.email"] = "Informe um e-mail válido: é por ele que o dono recebe o convite.";

  // Os planos e o Enterprise (melhorias-69): o Enterprise nasce no Ultra, com a marca, e a licença abaixo.
  const escolha = gravarEscolha(c.plano);
  if (!escolha) erros.plano = "Escolha o plano base.";
  const plano: Plano = escolha?.plano ?? "free";

  const licenca = validarLicenca(c);
  Object.assign(erros, licenca.erros);
  const { limites, recursos } = licenca;

  const obs = texto(c.obs, 500) || null;

  if (Object.keys(erros).length) return { ok: false, erros };
  return {
    ok: true,
    pedido: {
      nome, razaoSocial, cnpj, subdominio,
      dono: { nome: donoNome, email: donoEmail },
      enviarConvite: c.enviar_convite !== false,
      plano, enterprise: escolha?.enterprise ?? false, limites, recursos,
      demo: c.demo === true,
      obs,
    },
  };
}

// ── A consulta do CNPJ (BrasilAPI) ──────────────────────────────────────────
export type DadosDoCnpj = {
  cnpj: string;
  razao_social: string;
  nome_fantasia: string | null;
  situacao: string | null;
  ativa: boolean;
  municipio: string | null;
  uf: string | null;
  abertura: string | null;
};

/** O que a BrasilAPI devolve, no formato da tela. Campos ausentes viram null. */
export function lerRespostaDoCnpj(cnpj: string, j: unknown): DadosDoCnpj | null {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const s = (k: string): string | null => { const x = o[k]; return typeof x === "string" && x.trim() ? x.trim() : null; };
  const razao = s("razao_social");
  if (!razao) return null;
  const situacao = s("descricao_situacao_cadastral");
  return {
    cnpj: soDigitos(cnpj),
    razao_social: razao,
    nome_fantasia: s("nome_fantasia"),
    situacao,
    ativa: situacao ? /^ativa$/i.test(situacao) : true,
    municipio: s("municipio"),
    uf: s("uf"),
    abertura: s("data_inicio_atividade"),
  };
}
