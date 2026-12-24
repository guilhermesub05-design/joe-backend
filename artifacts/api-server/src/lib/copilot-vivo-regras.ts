// ── Copilot ao vivo: as regras, sem banco ──────────────────────────────────
//
// Fora de routes/ pelo mesmo motivo de plano-regras.ts: são as decisões que
// silenciosamente estragam a feature se quebrarem. Um BANT que regride faz o
// card acender e apagar alerta a cada minuto; uma temperatura que pula de frio
// a quente numa frase ensina o vendedor a ignorar o termômetro; um alerta sem
// citação é uma alucinação chegando na tela dele no meio da call. Aqui elas
// ficam puras e testáveis sem subir nada.
//
// O que o modelo devolve é tratado como texto de fora: o esquema JSON e o
// prompt pedem a forma certa, mas é AQUI que se decide o que chega à tela.

export const TIPOS_ALERTA = ["gap", "upsell", "bant", "spin"] as const;
export type TipoAlerta = (typeof TIPOS_ALERTA)[number];

export const TEMPERATURAS = ["frio", "morno", "quente"] as const;
export type Temperatura = (typeof TEMPERATURAS)[number];

export const URGENCIAS = ["alta", "media", "baixa"] as const;
export type Urgencia = (typeof URGENCIAS)[number];

export const ITENS_BANT = ["budget", "authority", "need", "timeline"] as const;
export const ETAPAS_SPIN = ["implicacao", "necessidade"] as const;

/** Os 5 gaps de qualidade, com o nome que o vendedor vê no pop-up. */
export const NOME_DO_GAP: Readonly<Record<number, string>> = {
  1: "Percepção", 2: "Especificação", 3: "Execução", 4: "Comunicação", 5: "Satisfação",
};
const NOME_BANT: Readonly<Record<string, string>> = {
  budget: "Orçamento", authority: "Decisor", need: "Necessidade", timeline: "Prazo",
};
const NOME_SPIN: Readonly<Record<string, string>> = {
  implicacao: "Implicação", necessidade: "Necessidade de solução",
};

// ── Limites que saem da regra dos 8 segundos ──────────────────────────────
// Quem lê está no meio de uma conversa: lê, em 8 segundos, perto de 25
// palavras. A mensagem é o que ele FALA em seguida; o diagnóstico é o porquê,
// em letra menor. Passou disso, não é pop-up, é relatório.
export const LIMITE_MENSAGEM = 140;
export const LIMITE_DIAGNOSTICO = 180;
export const LIMITE_CITACAO = 200;
export const MAX_ALERTAS_POR_BLOCO = 2;
/** BANT faltando só vira alerta depois do aquecimento: perguntar verba no minuto 1 espanta. */
export const MINUTO_MINIMO_BANT = 4;

export type Alerta = {
  tipo_alerta: TipoAlerta;
  /** 1 a 5 quando tipo_alerta = "gap"; null nos outros. */
  gap: number | null;
  /** Item do BANT quando tipo_alerta = "bant". */
  bant_item: (typeof ITENS_BANT)[number] | null;
  /** Etapa do SPIN quando tipo_alerta = "spin". */
  spin_etapa: (typeof ETAPAS_SPIN)[number] | null;
  /** O assunto, para não repetir: gap-3, bant-budget, upsell-modulo-bi… */
  chave: string;
  urgencia: Urgencia;
  diagnostico_ia: string;
  mensagem_popup: string;
  citacao: string;
  /** O nome que aparece no pop-up: "Gap 3 · Execução", "Expansão", "BANT · Orçamento". */
  rotulo: string;
};

const texto = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const inclui = <T extends string>(lista: readonly T[], v: unknown): v is T => typeof v === "string" && (lista as readonly string[]).includes(v);

/** Corta no limite sem partir palavra no meio, com reticências. */
export function cortar(valor: string, limite: number): string {
  const t = valor.replace(/\s+/g, " ").trim();
  if (t.length <= limite) return t;
  const corte = t.slice(0, limite - 1);
  const espaco = corte.lastIndexOf(" ");
  const base = espaco >= Math.floor(limite * 0.6) ? corte.slice(0, espaco) : corte;
  return `${base.replace(/[\s.,;:!?\-–—]+$/, "")}…`;
}

/** "Upsell: Módulo BI!" → "upsell-modulo-bi". Sem acento, minúsculo, até 40 caracteres. */
export function slug(valor: string): string {
  return valor
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40).replace(/-+$/, "");
}

// ── BANT ───────────────────────────────────────────────────────────────────
// O BANT nunca regride: um item confirmado num bloco não volta a "ausente"
// porque o bloco seguinte não falou de dinheiro. Sem essa trava o card ficaria
// acendendo e apagando alerta a cada minuto.
const ORDEM_BANT: Record<string, number> = { ausente: 0, parcial: 1, confirmado: 2 };
export function mesclarBant(atual: Record<string, string>, novo: any): Record<string, string> {
  const saida = { ...atual };
  for (const k of ITENS_BANT) {
    const v = String(novo?.[k] ?? "");
    if (!(v in ORDEM_BANT)) continue;
    if ((ORDEM_BANT[v] ?? 0) > (ORDEM_BANT[saida[k] ?? "ausente"] ?? 0)) saida[k] = v;
  }
  return saida;
}

// ── Temperatura ────────────────────────────────────────────────────────────
// A temperatura é da conversa inteira, não do minuto. O primeiro palpite entra
// como veio; depois, anda no máximo UM degrau por bloco: de frio a quente leva
// pelo menos dois minutos de evidência. É o que impede o termômetro de piscar
// por causa de uma frase — o vendedor para de olhar para o que pisca.
export function mesclarTemperatura(atual: Temperatura | null, nova: unknown): Temperatura | null {
  if (!inclui(TEMPERATURAS, nova)) return atual;
  if (atual === null) return nova;
  const de = TEMPERATURAS.indexOf(atual);
  const para = TEMPERATURAS.indexOf(nova);
  if (Math.abs(para - de) <= 1) return nova;
  return TEMPERATURAS[de + Math.sign(para - de)] ?? atual;
}

// ── Alertas ────────────────────────────────────────────────────────────────
export function rotuloDoAlerta(a: Pick<Alerta, "tipo_alerta" | "gap" | "bant_item" | "spin_etapa">): string {
  if (a.tipo_alerta === "gap") return `Gap ${a.gap} · ${NOME_DO_GAP[a.gap ?? 0] ?? ""}`.trim();
  if (a.tipo_alerta === "upsell") return "Expansão";
  if (a.tipo_alerta === "bant") return a.bant_item ? `BANT · ${NOME_BANT[a.bant_item]}` : "BANT";
  return a.spin_etapa ? `SPIN · ${NOME_SPIN[a.spin_etapa]}` : "SPIN";
}

/**
 * Um alerta do modelo → um alerta que pode ir para a tela, ou null. Tipo
 * inventado não vira outro tipo: é descartado. Sem mensagem ou sem citação,
 * também: a citação literal é o que separa análise de alucinação, e o prompt
 * pedir não basta num dia ruim do modelo.
 */
export function normalizaAlerta(bruto: unknown): Alerta | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const b = bruto as Record<string, unknown>;
  const tipo = b.tipo_alerta;
  if (!inclui(TIPOS_ALERTA, tipo)) return null;

  const mensagem = cortar(texto(b.mensagem_popup), LIMITE_MENSAGEM);
  const citacao = cortar(texto(b.citacao), LIMITE_CITACAO);
  if (!mensagem || !citacao) return null;

  let gap: number | null = null;
  if (tipo === "gap") {
    const g = Number(b.gap);
    // Gap sem número não diz ao vendedor o que atacar: não é alerta.
    if (!Number.isInteger(g) || g < 1 || g > 5) return null;
    gap = g;
  }
  const bantItem = tipo === "bant" && inclui(ITENS_BANT, b.bant_item) ? b.bant_item : null;
  const spinEtapa = tipo === "spin" && inclui(ETAPAS_SPIN, b.spin_etapa) ? b.spin_etapa : null;

  // A chave decide o que é "o mesmo assunto". Gap e BANT têm chave fixa (um
  // aviso por gap e por item na reunião); expansão e SPIN usam o assunto que o
  // modelo deu, e na falta dele o começo da própria mensagem.
  let chave: string;
  if (tipo === "gap") chave = `gap-${gap}`;
  else if (bantItem) chave = `bant-${bantItem}`;
  else {
    const dada = slug(texto(b.chave)).replace(new RegExp(`^${tipo}-`), "");
    chave = `${tipo}-${dada || slug(mensagem.split(" ").slice(0, 5).join(" "))}`;
  }

  const alerta: Alerta = {
    tipo_alerta: tipo,
    gap,
    bant_item: bantItem,
    spin_etapa: spinEtapa,
    chave,
    urgencia: inclui(URGENCIAS, b.urgencia) ? b.urgencia : "media",
    diagnostico_ia: cortar(texto(b.diagnostico_ia), LIMITE_DIAGNOSTICO),
    mensagem_popup: mensagem,
    citacao,
    rotulo: "",
  };
  alerta.rotulo = rotuloDoAlerta(alerta);
  return alerta;
}

const PESO_URGENCIA: Record<Urgencia, number> = { alta: 0, media: 1, baixa: 2 };

/**
 * Do que o modelo mandou, o que vai para a tela neste bloco: só o que é válido,
 * só assunto novo (nem repetido de antes, nem duplicado no mesmo bloco), BANT
 * só depois do aquecimento, e no máximo dois — os mais urgentes, na ordem em
 * que vieram. O que ficou de fora pelo limite não é marcado como avisado: pode
 * voltar no bloco seguinte.
 */
export function selecionarAlertas(
  brutos: unknown,
  jaEmitidas: readonly string[],
  opcoes: { minuto?: number } = {},
): Alerta[] {
  const lista: unknown[] = Array.isArray(brutos) ? brutos : [];
  const vistas = new Set(jaEmitidas);
  const validos: Alerta[] = [];
  for (const b of lista) {
    const a = normalizaAlerta(b);
    if (!a || vistas.has(a.chave)) continue;
    if (a.tipo_alerta === "bant" && (opcoes.minuto ?? MINUTO_MINIMO_BANT) < MINUTO_MINIMO_BANT) continue;
    vistas.add(a.chave);
    validos.push(a);
  }
  return validos
    .map((a, i) => ({ a, i }))
    .sort((x, y) => PESO_URGENCIA[x.a.urgencia] - PESO_URGENCIA[y.a.urgencia] || x.i - y.i)
    .slice(0, MAX_ALERTAS_POR_BLOCO)
    .map((x) => x.a);
}

/** A linha que entra em "JÁ AVISADO" no prompt do próximo bloco. */
export function linhaJaAvisado(a: Alerta): string {
  return cortar(`${a.chave} — ${a.rotulo}: ${a.mensagem_popup}`, 110);
}

// ── Contexto que acompanha cada bloco ──────────────────────────────────────
type Produto = { name?: unknown; category?: unknown; price?: unknown };

/**
 * O catálogo da empresa, uma linha por produto ativo. É o que o modelo pode
 * oferecer — e o ÚNICO: sem catálogo, a instrução é não oferecer nada.
 */
export function formatarCatalogo(produtos: readonly Produto[], limite = 40): string {
  const validos = produtos
    .map((p) => ({ nome: texto(p?.name), categoria: texto(p?.category), preco: Number(p?.price) }))
    .filter((p) => p.nome)
    .sort((a, b) => a.categoria.localeCompare(b.categoria, "pt-BR") || (a.preco || 0) - (b.preco || 0) || a.nome.localeCompare(b.nome, "pt-BR"));
  if (!validos.length) {
    return "(a empresa não cadastrou produtos: não ofereça produto nenhum; nos gaps, a mensagem é uma pergunta de diagnóstico)";
  }
  const reais = (n: number) => n.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const linhas = validos.slice(0, limite).map((p) =>
    `- ${cortar(p.nome, 80)}${p.categoria ? ` [${cortar(p.categoria, 40)}]` : ""}${Number.isFinite(p.preco) && p.preco > 0 ? ` — R$ ${reais(p.preco)}` : ""}`);
  if (validos.length > limite) linhas.push(`(+${validos.length - limite} outros produtos fora desta lista)`);
  return linhas.join("\n");
}

const NOME_ESTAGIO: Readonly<Record<string, string>> = {
  prospeccao: "prospecção", qualificado: "qualificado", negociacao: "negociação", ganho: "ganho",
};

/** O negócio desta reunião, numa linha: quem é o cliente e em que pé está. */
export function resumoDoNegocio(lead: { nome?: unknown; empresa?: unknown; segmento?: unknown; estagio?: unknown; valor?: unknown } | null): string {
  if (!lead) return "(reunião sem negócio vinculado)";
  const partes = [texto(lead.empresa) || texto(lead.nome) || "cliente sem nome"];
  if (texto(lead.nome) && texto(lead.empresa)) partes.push(`contato: ${texto(lead.nome)}`);
  if (texto(lead.segmento)) partes.push(`segmento: ${texto(lead.segmento)}`);
  const estagio = texto(lead.estagio);
  if (estagio) partes.push(`estágio: ${NOME_ESTAGIO[estagio] ?? estagio}`);
  const valor = Number(lead.valor);
  if (Number.isFinite(valor) && valor > 0) partes.push(`valor em jogo: R$ ${valor.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}`);
  return partes.join(" · ");
}

/**
 * O modelo recusou o esquema JSON (formato que ele não aceita)? Aí vale seguir
 * só com as regras do prompt, que o servidor valida de qualquer jeito, em vez
 * de perder todos os blocos da reunião. Falta de cota ou sobrecarga não é isso.
 */
export function pareceEsquemaRecusado(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/429|quota|resource[_\s-]?exhausted|503|overloaded|unavailable/i.test(msg)) return false;
  return /\b400\b|invalid[_\s-]?argument|json[_\s-]?schema|response[_\s-]?schema/i.test(msg);
}
