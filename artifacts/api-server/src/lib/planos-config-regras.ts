// ─────────────────────────────────────────────────────────────────────────────
// Os planos que o Master Admin edita à mão no Command Center (melhorias-54) —
// as regras, sem banco
//
// A matriz (que funcionalidade cada plano abre) já era dele. Agora também: os
// limites de cada plano (vendedores, reuniões do Copilot, propostas, tokens de
// IA), o que cada card diz (a frase, a linha de cada funcionalidade e as
// linhas livres) e o preço avulso de cada funcionalidade no Custom.
// Mudou lá, vale na hora para todo mundo — sem publicar e sem o Claude.
//
// Estes são os padrões. O que está gravado (plataforma_ajustes, "planos_config")
// vem por cima; parte estragada ou que falta fica no padrão.
// ─────────────────────────────────────────────────────────────────────────────
import { COTAS, NOME_PLANO, PLANOS, RECURSOS, definirCotasVigentes, type Cotas, type Plano, type Recurso } from "./plano-regras.ts";
import { TOKENS_POR_PLANO, definirTokensVigentes } from "./ia-carteira-regras.ts";
import {
  ENTERPRISE_A_PARTIR_DE_PADRAO, MESES_PAGOS_NO_ANUAL_PADRAO, MODULOS_PADRAO, NOME_DO_PLANO, PLANOS_PAGOS, PRECO_MENSAL_PADRAO, PRECO_VENDEDOR_AVULSO_PADRAO,
  PISO_DO_PERSONALIZADO_PADRAO, IMPLANTACAO_PADRAO,
  definirModulosVigentes, definirPrecosVigentes, type DefinicaoDoModulo, type PrecosDosPlanos,
} from "./cobranca-regras.ts";

export type TextoDoCard = { para: string; extras: string[] };
export type ConfigDosPlanos = {
  cotas: Record<Plano, Cotas>;
  tokens: Record<Plano, number>;
  /** A linha de cada funcionalidade nos cards (e a explicação dela na tabela do Custom). */
  textos: Record<Recurso, string>;
  /** A frase de cada card e as linhas livres (começando por "*", a linha vem em destaque). */
  planos: Record<Plano, TextoDoCard>;
  popular: Plano | null;
  enterprise: TextoDoCard;
  /** O preço avulso de cada item do Custom, por mês (null: não vende avulso). */
  precos: Record<string, number | null>;
  /**
   * melhorias-101: o preço de cada plano por mês (o do Custom é a base), o vendedor avulso e os meses
   * pagos no anual. Mudou, quem assina pelo preço de tabela passa ao novo na próxima cobrança.
   */
  precosDosPlanos: PrecosDosPlanos;
  /** Issue #17: a tabela de preços desta configuração (TABELA_DOS_PRECOS). */
  tabela?: string;
  /** Issue #9: os tokens já são a franquia em conversas (IA_EM_CONVERSAS). */
  ia?: string;
};

export const TEXTOS_PADRAO: Record<Recurso, string> = {
  marca_propria: "Marca própria (White-Label): a sua logo, as suas cores e o nome do seu agente de IA",
  kanban: "Kanban CRM — 4 estágios",
  agenda: "Agenda de reuniões e compromissos",
  contatos: "Contatos e clientes",
  team: "Equipe: metas e ranking do time",
  caixa: "Caixa de e-mail conectada",
  suporte: "Suporte em português",
  ranking: "Ranking & Prêmios gamificados",
  dashboard: "Dashboard de vendas em tempo real",
  prospeccao: "Prospecção na rua (mapa, CNPJ e voz)",
  propostas: "Propostas comerciais ilimitadas",
  contratos: "Contratos com assinatura",
  produtos: "Catálogo de produtos com a Precificação Dinâmica",
  whatsapp: "WhatsApp manual (conexão por QR de reserva, com aviso de risco)",
  funil: "Agente de IA no WhatsApp (API oficial) e as automações do funil",
  chat: "Chat da equipe (War Room)",
  integracoes: "Integração HubSpot",
  analytics_bi: "Analytics BI: CAC, LTV, ROI e Win Rate",
  copilot: "JOE Copilot",
  copilot_vivo: "Copilot ao vivo: alertas durante a reunião",
  b2bai: "Módulo JOE AI — campanhas e disparo inteligente",
  financeiro: "Hub Financeiro: fluxo de caixa, split com parceiros e contas a pagar",
  governanca: "Histórico do caixa (governança): tudo o que mexeu no caixa, sem poder apagar, e relatórios para o contador",
  marketing: "Marketing & Tráfego: campanhas, CPL, CAC e os leads de cada anúncio",
  cs: "Implantação: o onboarding dos clientes novos, com health score",
  carteira: "Carteira: MRR, renovações e o Radar de Upsell & Churn da IA",
  // Reformulação PME (#17).
  comissoes: "Comissões: o fechamento do mês por vendedor",
  margem: "Margem e preço sugerido na Precificação de produtos",
  portais: "Portal do cliente: agendamento e aceite online da proposta",
};

/** As frases e as linhas livres desceram um degrau junto com as funcionalidades (melhorias-54). */
// Issue #17 (tabela 2027): os cards de venda são Essential (chave "pro"), Pro ("business") e Scale ("ultra").
export const PLANOS_PADRAO: Record<Plano, TextoDoCard> = {
  // Reformulação PME (#17, 26/12/2026).
  // Grade enxuta (#37, 29/12/2026).
  free: { para: "Para começar de graça: o funil, os contatos e a agenda.", extras: [] },
  standard: { para: "O básico para organizar as vendas: até 2 usuários e o WhatsApp manual.", extras: [] },
  pro: { para: "O plano principal: o time vendendo com processo e o agente de IA junto, até 3 usuários.", extras: ["Score de qualificação de leads", "Perfil DISC da equipe"] },
  business: {
    para: "Para a empresa em crescimento que quer o caixa, a margem e as campanhas à vista: até 8 usuários.",
    extras: ["*14 dias grátis para testar", "Power BI Dashboard", "Auditoria LGPD completa"],
  },
  ultra: {
    para: "Para a operação estruturada, com a sua marca: até 15 usuários.",
    extras: ["*O Copilot nas reuniões e nas ligações gravadas"],
  },
};
export const ENTERPRISE_PADRAO: TextoDoCard = {
  para: "Para operações grandes, com a conversa antes do contrato.",
  extras: ["Tudo do Scale", "Marca própria (White-Label): a sua logo, as suas cores e o nome do seu agente de IA", "Vendedores e funcionalidades sob medida", "Implantação acompanhada pela equipe do JOE"],
};

// melhorias-101: o Pacote de IA não se vende mais (o JOE não vende tokens).
const PRECOS_PADRAO: Record<string, number | null> = Object.fromEntries(Object.entries(MODULOS_PADRAO).filter(([k]) => k !== "ia").map(([k, d]) => [k, d.preco]));
export const PRECOS_DOS_PLANOS_PADRAO: PrecosDosPlanos = {
  mensal: { ...PRECO_MENSAL_PADRAO }, avulso: PRECO_VENDEDOR_AVULSO_PADRAO, mesesAnual: MESES_PAGOS_NO_ANUAL_PADRAO, enterprise: ENTERPRISE_A_PARTIR_DE_PADRAO,
  piso: PISO_DO_PERSONALIZADO_PADRAO, implantacao: IMPLANTACAO_PADRAO,
};
/**
 * Issue #17: a tabela de preços da configuração. Uma configuração gravada antes
 * da tabela 2027 (sem esta marca) não traz os preços, as cotas, o destaque e as
 * frases dos cards de antes: valem os novos. O resto (os textos das
 * funcionalidades e os preços dos módulos) continua o que foi gravado.
 */
// Reformulação PME (#17, 26/12/2026): "2027b" — a configuração gravada antes (preços, cotas, tokens, cards) não vale mais.
// Grade enxuta (#37, "2027c"): a configuração gravada antes dela deixa de valer para os preços, cotas, destaque,
// frases dos cards e franquias — passam à grade aprovada (os preços avulsos do Custom e as linhas de funcionalidade ficam).
export const TABELA_DOS_PRECOS = "2027c";
/** A configuração GRAVADA antes da tabela 2027: sem os preços, as cotas, o destaque e as frases dos cards de antes. */
export const IA_EM_CONVERSAS = "conversas";
export function semATabelaAntiga(v: unknown): unknown {
  if (!ehObj(v)) return v;
  // Issue #9: os tokens gravados antes da franquia em conversas (ia: "conversas") também ficam de fora.
  const sai = v.tabela === TABELA_DOS_PRECOS ? (v.ia === IA_EM_CONVERSAS ? [] : ["tokens"]) : ["precosDosPlanos", "cotas", "popular", "planos", "tokens"];
  return sai.length ? Object.fromEntries(Object.entries(v).filter(([k]) => !sai.includes(k))) : v;
}

export const CONFIG_PADRAO: ConfigDosPlanos = {
  cotas: COTAS, tokens: { ...TOKENS_POR_PLANO }, textos: TEXTOS_PADRAO, planos: PLANOS_PADRAO, popular: "pro", tabela: TABELA_DOS_PRECOS, ia: IA_EM_CONVERSAS,
  enterprise: ENTERPRISE_PADRAO, precos: PRECOS_PADRAO, precosDosPlanos: PRECOS_DOS_PLANOS_PADRAO,
};

const MAX_LINHA = 140;
const MAX_EXTRAS = 12;
const MAX_COTA = 100_000;
const MAX_TOKENS = 1_000_000_000;
const MAX_PRECO = 10_000;

const ehObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const linha = (v: unknown, max = MAX_LINHA): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s.length <= max ? s : null;
};

type Leitura<T> = { valor: T; erro?: string };

function lerCota(v: unknown, rotulo: string): Leitura<number | null> | null {
  if (v === null || v === "" || v === "ilimitado") return { valor: null };
  const n = typeof v === "string" ? Number(v.trim()) : v;
  if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_COTA) return { valor: n };
  return { valor: null, erro: `${rotulo}: um número inteiro de 0 a ${MAX_COTA.toLocaleString("pt-BR")}, ou vazio para ilimitado.` };
}

/**
 * A configuração que chega (a gravada ou a do Command Center), em cima do padrão.
 * `erros` lista o que veio estragado (a parte estragada fica no padrão) — a
 * gravação recusa se houver algum; a leitura do que já está gravado só ignora.
 */
export function lerConfigDosPlanos(v: unknown): { config: ConfigDosPlanos; erros: string[] } {
  const erros: string[] = [];
  const o = ehObj(v) ? v : {};
  const cfg: ConfigDosPlanos = {
    cotas: Object.fromEntries(PLANOS.map((p) => [p, { ...COTAS[p] }])) as Record<Plano, Cotas>,
    tokens: { ...TOKENS_POR_PLANO },
    textos: { ...TEXTOS_PADRAO },
    planos: Object.fromEntries(PLANOS.map((p) => [p, { para: PLANOS_PADRAO[p].para, extras: [...PLANOS_PADRAO[p].extras] }])) as Record<Plano, TextoDoCard>,
    popular: CONFIG_PADRAO.popular,
    enterprise: { para: ENTERPRISE_PADRAO.para, extras: [...ENTERPRISE_PADRAO.extras] },
    precos: { ...PRECOS_PADRAO },
    precosDosPlanos: { mensal: { ...PRECO_MENSAL_PADRAO }, avulso: PRECO_VENDEDOR_AVULSO_PADRAO, mesesAnual: MESES_PAGOS_NO_ANUAL_PADRAO, enterprise: ENTERPRISE_A_PARTIR_DE_PADRAO, piso: PISO_DO_PERSONALIZADO_PADRAO, implantacao: IMPLANTACAO_PADRAO },
    tabela: TABELA_DOS_PRECOS,
    ia: IA_EM_CONVERSAS,
  };
  if (ehObj(o.cotas)) {
    for (const p of PLANOS) {
      const c = (o.cotas as Record<string, unknown>)[p];
      if (!ehObj(c)) continue;
      for (const item of ["vendedores", "reunioes", "propostas", "usuarios"] as const) {
        if (!(item in c)) continue;
        const r = lerCota(c[item], `${NOME_PLANO[p]} · ${item === "reunioes" ? "reuniões do Copilot" : item === "usuarios" ? "usuários" : item}`);
        if (r?.erro) erros.push(r.erro); else if (r) cfg.cotas[p][item] = r.valor;
      }
    }
  }
  if (ehObj(o.tokens)) {
    for (const p of PLANOS) {
      if (!(p in o.tokens)) continue;
      const x = (o.tokens as Record<string, unknown>)[p];
      const n = typeof x === "string" ? Number(x.trim()) : x;
      if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_TOKENS) cfg.tokens[p] = n;
      else erros.push(`${NOME_PLANO[p]} · tokens de IA: um número inteiro de 0 a 1 bilhão.`);
    }
  }
  if (ehObj(o.textos)) {
    for (const r of Object.keys(RECURSOS) as Recurso[]) {
      if (!(r in o.textos)) continue;
      const s = linha((o.textos as Record<string, unknown>)[r]);
      if (s) cfg.textos[r] = s; else erros.push(`O texto de ${RECURSOS[r].nome}: de 1 a ${MAX_LINHA} caracteres.`);
    }
  }
  const lerCard = (x: unknown, rotulo: string, alvo: TextoDoCard) => {
    if (!ehObj(x)) return;
    if ("para" in x) {
      const s = typeof x.para === "string" ? x.para.replace(/\s+/g, " ").trim() : null;
      if (s !== null && s.length <= 160) alvo.para = s; else erros.push(`${rotulo} · a frase: até 160 caracteres.`);
    }
    if ("extras" in x) {
      const lista = Array.isArray(x.extras) ? x.extras : typeof x.extras === "string" ? x.extras.split("\n") : null;
      const limpas = (lista ?? []).map((l) => (typeof l === "string" ? l.replace(/\s+/g, " ").trim() : "")).filter(Boolean);
      if (!lista || limpas.length > MAX_EXTRAS || limpas.some((l) => l.length > MAX_LINHA)) erros.push(`${rotulo} · as linhas livres: até ${MAX_EXTRAS}, de até ${MAX_LINHA} caracteres.`);
      else alvo.extras = limpas;
    }
  };
  if (ehObj(o.planos)) for (const p of PLANOS) lerCard((o.planos as Record<string, unknown>)[p], NOME_PLANO[p], cfg.planos[p]);
  lerCard(o.enterprise, "Enterprise", cfg.enterprise);
  if ("popular" in o) {
    if (o.popular === null || o.popular === "") cfg.popular = null;
    else if (typeof o.popular === "string" && (PLANOS as string[]).includes(o.popular)) cfg.popular = o.popular as Plano;
    else erros.push("O selo Mais popular: um dos planos, ou nenhum.");
  }
  if (ehObj(o.precos)) {
    for (const [k, x] of Object.entries(o.precos)) {
      if (!Object.prototype.hasOwnProperty.call(MODULOS_PADRAO, k) || k === "ia") continue;
      if (x === null || x === "" || x === 0 || x === "0") { cfg.precos[k] = null; continue; }
      const n = typeof x === "string" ? Number(x.trim().replace(/\./g, "").replace(",", ".")) : x;
      if (typeof n === "number" && Number.isFinite(n) && n > 0 && n <= MAX_PRECO) cfg.precos[k] = Math.round(n * 100) / 100;
      else erros.push(`O preço avulso de ${MODULOS_PADRAO[k]!.nome}: de R$ 0,01 a R$ ${MAX_PRECO.toLocaleString("pt-BR")}, ou vazio para não vender.`);
    }
  }
  // melhorias-101: os preços dos planos, o vendedor avulso e o anual.
  if (ehObj(o.precosDosPlanos)) {
    const pp = o.precosDosPlanos as Record<string, unknown>;
    if (ehObj(pp.mensal)) {
      for (const p of PLANOS_PAGOS) {
        if (!(p in pp.mensal)) continue;
        const n = lerReais((pp.mensal as Record<string, unknown>)[p]);
        const rotulo = p === "personalizado" ? "A base do Custom" : `O preço do ${NOME_DO_PLANO[p]}`;
        if (n !== null) cfg.precosDosPlanos.mensal[p] = n; else erros.push(`${rotulo}: de R$ 1 a R$ ${MAX_PRECO.toLocaleString("pt-BR")} por mês.`);
      }
    }
    if ("avulso" in pp) {
      const n = lerReais(pp.avulso);
      if (n !== null) cfg.precosDosPlanos.avulso = n; else erros.push(`O vendedor a mais: de R$ 1 a R$ ${MAX_PRECO.toLocaleString("pt-BR")} por mês.`);
    }
    if ("mesesAnual" in pp) {
      const x = pp.mesesAnual;
      const n = typeof x === "string" ? Number(x.trim()) : x;
      if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 12) cfg.precosDosPlanos.mesesAnual = n;
      else erros.push("O anual: de 1 a 12 meses pagos (12 = sem desconto).");
    }
    if ("piso" in pp) {
      const n = lerReais(pp.piso);
      if (n !== null) cfg.precosDosPlanos.piso = n; else erros.push(`O piso do Custom: de R$ 1 a R$ ${MAX_PRECO.toLocaleString("pt-BR")} por mês.`);
    }
    if ("implantacao" in pp) {
      const n = lerReais(pp.implantacao, 100_000);
      if (n !== null) cfg.precosDosPlanos.implantacao = n; else erros.push("A implantação do Custom: de R$ 1 a R$ 100.000.");
    }
    if ("enterprise" in pp) {
      const n = lerReais(pp.enterprise, 100_000);
      if (n !== null) cfg.precosDosPlanos.enterprise = n; else erros.push("O Enterprise \"a partir de\": de R$ 1 a R$ 100.000 por mês.");
    }
    // O Enterprise é sob medida acima do Scale: o "a partir de" fica acima do preço do Scale.
    const scale = cfg.precosDosPlanos.mensal.ultra, ent = cfg.precosDosPlanos.enterprise;
    if (typeof ent === "number" && typeof scale === "number" && ent <= scale) {
      erros.push(`O Enterprise é sob medida acima do Scale: o "a partir de" precisa passar de R$ ${scale.toLocaleString("pt-BR")} por mês.`);
      cfg.precosDosPlanos.enterprise = ENTERPRISE_A_PARTIR_DE_PADRAO > scale ? ENTERPRISE_A_PARTIR_DE_PADRAO : Math.round(scale * 1.25);
    }
  }
  return { config: cfg, erros };
}

/** Reais digitados ("197", "197,90", 197.9): de R$ 1 ao máximo, em centavos; fora disso, null. */
function lerReais(x: unknown, max = MAX_PRECO): number | null {
  const n = typeof x === "string" ? Number(x.trim().replace(/\./g, "").replace(",", ".")) : x;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= max ? Math.round(n * 100) / 100 : null;
}

/** O catálogo do Custom que vale com esta configuração: só os itens com preço. */
export function catalogoDaConfig(cfg: ConfigDosPlanos): Record<string, DefinicaoDoModulo> {
  const saida: Record<string, DefinicaoDoModulo> = {};
  for (const [k, def] of Object.entries(MODULOS_PADRAO)) {
    if (k === "ia") continue; // melhorias-101: o JOE não vende tokens
    const preco = cfg.precos[k];
    if (preco === null || preco === undefined || !(preco > 0)) continue;
    saida[k] = { ...def, preco, detalhe: k in cfg.textos ? cfg.textos[k as Recurso] : def.detalhe };
  }
  return saida;
}

/** Põe a configuração em vigor: as cotas, os tokens e o catálogo que as travas e a cobrança usam. */
export function aplicarConfig(cfg: ConfigDosPlanos | null): void {
  definirCotasVigentes(cfg ? cfg.cotas : null);
  definirTokensVigentes(cfg ? cfg.tokens : null);
  definirModulosVigentes(cfg ? catalogoDaConfig(cfg) : null);
  definirPrecosVigentes(cfg ? cfg.precosDosPlanos : null);
}

/**
 * Validação da 129: o Enterprise é sob consulta, como o Custom. O preço ("a partir de") só aparece para o Master
 * Admin e para a empresa que já assina o Enterprise; no site e para os outros, só a frase e as linhas.
 */
export type EnterpriseCompleto = { a_partir_de: number; sob_medida: boolean; acima_de: number; para: string; linhas: string[] };
export function enterpriseParaQuem(e: EnterpriseCompleto | null | undefined, quem: { admin?: boolean; assina?: boolean } = {}) {
  if (!e) return null;
  const base = { sob_consulta: true as const, sob_medida: true, para: e.para, linhas: [...e.linhas] };
  return quem.admin || quem.assina ? { ...base, a_partir_de: e.a_partir_de } : base;
}
