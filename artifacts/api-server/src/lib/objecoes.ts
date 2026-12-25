// ─────────────────────────────────────────────────────────────────────────────
// A memória de objeções de cada negócio — as regras, puras (4º motor do JOE)
//
// O cliente diz "achou caro", "vou ver com o sócio", "só no ano que vem". Até
// aqui isso ficava espalhado: dentro da análise de uma reunião do Copilot, numa
// nota solta da timeline, na cabeça do vendedor. Quem assumia o negócio não
// sabia em que o cliente tinha travado, e o JOE sugeria "isolar a objeção real
// (preço, timing ou autoridade)" para todo negócio morno — sem saber qual era.
//
// Agora cada negócio guarda as objeções que o cliente levantou (do Copilot, de
// uma nota ou registradas à mão), por categoria, e se cada uma já foi
// contornada. Como os outros motores do JOE, isto é CALCULADO NO CÓDIGO: a IA
// do Copilot só extrai a frase da reunião; quem decide a categoria, se ela está
// em aberto, qual é a próxima ação e qual é o padrão do funil são as regras
// abaixo — determinísticas e testadas, nunca opinião do modelo.
//
// Sem banco e sem import nenhum: roda nos testes em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

export const CATEGORIAS = ["preco", "concorrente", "timing", "decisor", "confianca", "necessidade", "condicoes", "outra"] as const;
export type Categoria = (typeof CATEGORIAS)[number];

export const ROTULO: Record<Categoria, string> = {
  preco: "Preço",
  concorrente: "Concorrente",
  timing: "Timing",
  decisor: "Decisor",
  confianca: "Confiança",
  necessidade: "Necessidade",
  condicoes: "Condições",
  outra: "Outra",
};

export const STATUS = ["aberta", "contornada"] as const;
export type StatusDaObjecao = (typeof STATUS)[number];
export const AVALIACOES = ["resolvida", "fraca", "nao_respondida"] as const;
export type Avaliacao = (typeof AVALIACOES)[number];
export const ORIGENS = ["copilot", "manual", "nota"] as const;
export type Origem = (typeof ORIGENS)[number];

export const TEXTO_MIN = 3;
export const TEXTO_MAX = 500;
/** Uma análise de reunião não vira mais que isto de objeções (a IA às vezes lista demais). */
export const MAX_POR_REUNIAO = 10;

export function ehCategoria(v: unknown): v is Categoria {
  return typeof v === "string" && (CATEGORIAS as readonly string[]).includes(v);
}
export function ehStatus(v: unknown): v is StatusDaObjecao {
  return typeof v === "string" && (STATUS as readonly string[]).includes(v);
}
function ehAvaliacao(v: unknown): v is Avaliacao {
  return typeof v === "string" && (AVALIACOES as readonly string[]).includes(v);
}

/** Texto limpo para gravar: espaços colapsados e tamanho máximo. "null" vindo do modelo vira vazio. */
export function limparTexto(v: unknown, max = TEXTO_MAX): string {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const t = String(v).replace(/\s+/g, " ").trim();
  if (/^(null|undefined|n\/a|-+)$/i.test(t)) return "";
  return t.slice(0, max);
}

// ── Como contornar, por categoria ─────────────────────────────────────────
// A próxima ação de um negócio travado numa objeção. Curta, no imperativo, e
// específica da objeção — é o que substitui o "isole a objeção real" genérico.
export const COMO_CONTORNAR: Record<Categoria, string> = {
  preco: "reancorar no valor antes de falar em desconto — mostrar em reais quanto o problema custa por mês; se precisar ceder, trocar por prazo, volume ou contrato mais longo",
  concorrente: "descobrir o critério de comparação do cliente e mostrar onde vocês ganham nele, sem falar mal do concorrente",
  timing: "amarrar a decisão a uma data do próprio cliente e mostrar quanto custa cada mês de espera; sair da conversa com o próximo passo e o dia marcados",
  decisor: "pedir a reunião com quem decide e armar o defensor interno com um resumo de uma página (problema, solução e retorno)",
  confianca: "reduzir o risco percebido: caso de cliente parecido, garantia ou um piloto curto com critério de sucesso combinado",
  necessidade: "voltar à dor: perguntar o que acontece se nada mudar (pergunta de implicação) antes de insistir na proposta",
  condicoes: "negociar a condição, não o preço: ajustar prazo, parcelamento, fidelidade ou implantação",
  outra: "entender a objeção nas palavras do cliente antes de responder: perguntar o que exatamente o impede de seguir",
};

// ── Normalização ──────────────────────────────────────────────────────────
// Minúsculas e sem acento, caractere por caractere: o texto normalizado tem o
// MESMO comprimento do original (em NFC), então a posição de uma pista vale
// nos dois — é assim que o trecho sugerido volta com acento.
export function normalizar(texto: string): string {
  const t = texto.normalize("NFC");
  let out = "";
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    const base = c.normalize("NFD")[0] ?? c;
    const minuscula = base.toLowerCase();
    out += minuscula.length === 1 ? minuscula : base;
  }
  return out;
}

// ── As pistas de cada categoria ───────────────────────────────────────────
// forte: sozinha já indica a objeção (é o que basta para SUGERIR numa nota).
// fraca: só ajuda a desempatar a classificação de algo que já se sabe que é
// objeção (uma linha do Copilot, um cadastro à mão) — "preço" numa nota pode
// ser "mandei a tabela de preço", não uma objeção.
// negavel: "não achou caro" não é objeção de preço. Algumas pistas não são
// negáveis: "ainda não falou com o sócio" continua sendo o decisor travando.
type Pista = { re: RegExp; forte: boolean; negavel: boolean };
const forte = (re: RegExp, negavel = true): Pista => ({ re, forte: true, negavel });
const fraca = (re: RegExp): Pista => ({ re, forte: false, negavel: true });

const QUEM_DECIDE =
  "(socio|socios|socia|socias|diretor|diretora|diretores|diretoria|chefe|chefia|gerente|gerencia|dono|dona|donos|" +
  "presidente|presidencia|ceo|cfo|cto|coo|financeiro|juridico|conselho|board|matriz|holding|comite|superior|superiores|" +
  "lideranca|esposa|marido|familia|compras|suprimentos|procurement|sede)";
const VERBO_DE_LEVAR =
  "(falar|fala|falou|falaria|falando|conversar|conversa|conversou|conversando|ver|ve|veja|vendo|viu|validar|valida|validou|" +
  "alinhar|alinha|alinhou|consultar|consulta|consultou|aprovar|apresentar|apresenta|apresentou|passar|passa|passou|levar|leva|levou|" +
  "levando|checar|confirmar|discutir|discute|discutiu|bater)";

const PISTAS: Record<Exclude<Categoria, "outra">, Pista[]> = {
  preco: [
    forte(/\b(caro|caros|carissim[oa]s?|salgad[oa]s?)\b/),
    // "cara" só com verbo de ligação ou intensidade antes: "o cara do financeiro" não é preço.
    forte(/\b(muito|bem|meio|mais|ta|esta|estava|ficou|fica|ficaria|achou|achei|acharam|acha|acham|achamos|achando|e|eh|era|seria|sao|foi|tao|bastante)\s+caras?\b/),
    forte(/\b(sem|nao tem|nao temos|nao ha|falta de|pouc[oa]|apertad[oa]|estourou o|fora do|acima do|alem do|nao cabe no|cortaram o|cortou o|corte de|congelaram o)\s+(o\s+|a\s+)?(orcamento|verba|budget)\b/),
    forte(/\b(orcamento|verba|budget)\s+(apertad[oa]|curt[oa]|limitad[oa]|baix[oa]|estourad[oa]|congelad[oa]|cortad[oa]|reduzid[oa]|zerad[oa])\b/),
    forte(/\b(desconto|descontos|descontao)\b/),
    forte(/\bmais barat[oa]s?\b/),
    forte(/\b(preco|precos|valor|valores|investimento|mensalidade|custo|custos|ticket)\s+((e|eh|esta|ta|ficou|ficaram|sao|estao|foi|era|parece|parecem|seria)\s+)?(muito\s+|bem\s+|um pouco\s+|meio\s+)?(alt[oa]s?|salgad[oa]s?|pesad[oa]s?|elevad[oa]s?|acima)\b/),
    forte(/\b(nao tem|nao temos|sem)\s+(dinheiro|grana)\b/),
    forte(/\bnao (cabe|coube|caberia) no bolso\b/),
    fraca(/\b(preco|precos|valor|valores|custo|custos|orcamento|investimento|verba|budget|mensalidade|pagar|dinheiro)\b/),
  ],
  concorrente: [
    forte(/\bconcorr(ente|entes|encia)\b/),
    forte(/\boutr[oa]s?\s+(fornecedor|fornecedores|empresa|empresas|solucao|solucoes|ferramenta|ferramentas|sistema|sistemas|proposta|propostas|opcao|opcoes|parceiro|parceiros|plataforma|plataformas|marca|marcas|consultoria|consultorias|agencia|agencias)\b/),
    forte(/\b(ja|hoje|atualmente)\s+(usa|usam|usamos|utiliza|utilizam|utilizamos|tem|temos|possui|possuem|trabalha|trabalham|trabalhamos|contrata|contratam|contratamos)\s+(com\s+)?(o\s+|a\s+|um\s+|uma\s+)?(fornecedor|sistema|ferramenta|solucao|parceiro|plataforma|crm|software|programa|consultoria|agencia|servico)\b/),
    forte(/\b(fornecedor|sistema|solucao|ferramenta|parceiro|plataforma|crm|software)\s+(atual|que ja (usa|usam|usamos|tem|temos))\b/),
    forte(/\b(cotando|orcando)\b/),
    forte(/\b(fechou|fecharam|fechar|assinou|assinaram)\s+com\s+(outr|o concorr|a concorr)/),
    forte(/\bproposta\s+(de|da|do)\s+outr/),
    fraca(/\b(cotacao|cotacoes|comparando|comparar|comparou|compararam|comparacao)\b/),
    fraca(/\b(ja|hoje|atualmente) (usa|usam|usamos|utiliza|utilizam|utilizamos|trabalha com|trabalham com)\b/),
  ],
  timing: [
    forte(/\b(agora nao|nao agora|no momento nao|nao no momento|por enquanto nao|por ora nao)\b/),
    forte(/\bnao (e|eh|seria|esta sendo) (o |um |uma )?(bom |melhor )?(momento|hora|prioridade)\b/),
    forte(/\b(momento|hora|epoca|periodo) (ruim|complicad[oa]|dificil|delicad[oa]|errad[oa]|inoportun[oa])\b/),
    forte(/\bproxim[oa]s?\s+(ano|anos|mes|meses|semestre|semestres|trimestre|ciclo|exercicio)\b/),
    forte(/\b(so|somente|apenas|a partir de|depois de)\s+(em\s+)?(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/),
    forte(/\b(ano|mes|semestre|trimestre) que vem\b/),
    forte(/\bdepois\s+d[oa]s?\s+(carnaval|ferias|festas|natal|ano novo|virada|eleicao|eleicoes|black friday|safra|fechamento|balanco|auditoria|copa|reforma|mudanca)\b/),
    forte(/\bmais\s+(pra|para)\s+(frente|o final|o fim)\b/),
    forte(/\b(sem|nao tem|nao temos|nao ha)\s+pressa\b/),
    forte(/\b(retomar|retomamos|voltar a falar|voltamos a falar|falar de novo|conversar de novo|reavaliar)\s+(em|no|na|daqui|depois|mais)\b/),
    forte(/\bdaqui a\s+(\d+|um|uma|dois|duas|tres|alguns|algumas|uns|umas)\s+(dias|semanas|meses|mes|ano|anos)\b/),
    forte(/\b(congelad[oa]s?|suspens[oa]s?)\s+(ate|por enquanto|no momento)\b/),
    forte(/\b(adiar|adiou|adiaram|adiado|adiada|postergar|postergou|postergaram|segurar a compra|segurou a compra)\b/),
    forte(/\b(outras prioridades|prioridade (agora|no momento|hoje) (e|eh) outra)\b/),
    fraca(/\b(depois|aguardar|esperar|esperando|aguardando|prazo|final do ano|fim do ano|urgencia)\b/),
  ],
  decisor: [
    forte(new RegExp(`\\b${VERBO_DE_LEVAR}\\s+(isso\\s+|isto\\s+|a proposta\\s+|o assunto\\s+)?(com|para|pra|pro|ao|a)\\s+(o\\s+|a\\s+|os\\s+|as\\s+|meu\\s+|minha\\s+|nosso\\s+|nossa\\s+|seu\\s+|sua\\s+)?${QUEM_DECIDE}\\b`), false),
    forte(/\bquem (decide|assina|aprova|bate o martelo)\b/, false),
    forte(/\bnao (decide|decido|decidimos|decidem|assina|assino|assinamos|aprova|aprovo) sozinh/, false),
    forte(/\b(precisa|preciso|precisamos|precisam|depende|dependemos|dependo|aguarda|aguardando|esperando)\s+(de\s+|da\s+|do\s+)?(aprovacao|autorizacao|aval|sinal verde)\b/),
    forte(/\bnao (e|eh|sou|somos) (ele|ela|eu|nos) (quem )?(decide|assina|aprova)\b/, false),
    forte(/\b(decisao|aprovacao|assinatura) (e|eh|esta|fica|depende) (com|do|da|de)\b/, false),
    fraca(/\b(decisor|decisores|aprovacao|autorizacao|diretoria|socio|socios)\b/),
  ],
  confianca: [
    forte(/\bnao (conhece|conheco|conhecemos|conhecem|conhecia) (a empresa|a marca|voces|vcs|o produto|a solucao|o sistema|a ferramenta|a plataforma|o trabalho)\b/),
    forte(/\bnao (confia|confiam|confio|confiamos)\b/, false),
    forte(/\b(medo|receio|receios|inseguranca|inseguro|insegura|desconfianca|desconfiado|desconfiada|desconfia|ceticismo|cetico|cetica)\b/),
    forte(/\b(experiencia|historico) (ruim|negativ[oa]|pessim[oa]|frustrante)\b/),
    forte(/\bja (foi|fomos|foram|fui) (enganad|lesad|queimad)\w*/),
    forte(/\be se nao (der certo|funcionar|der resultado|entregar)\b/),
    forte(/\bfunciona mesmo\b/),
    forte(/\b(quer|querem|pediu|pediram|precisa de|precisam de)\s+(referencias?|cases?|depoimentos?|provas?|garantias?)\b/),
    fraca(/\b(garantia|risco|riscos|confianca|confiar|referencia|referencias)\b/),
  ],
  necessidade: [
    forte(/\bnao (precisa|precisamos|precisam|preciso) (disso|disto|desse|dessa|deste|desta|de (um |uma )?(sistema|ferramenta|solucao|crm|software|produto|servico|consultoria))\b/, false),
    forte(/\b(nao|nem) (ve|vejo|vemos|veem|viu|enxerga|enxergo|enxergamos|enxergam|tem|temos|ha) (necessidade|utilidade|sentido)\b/, false),
    forte(/\bsem necessidade\b/, false),
    forte(/\bnao (faz|fazia|faria) sentido\b/, false),
    forte(/\bnao (e|eh|serve|atende) (pra|para) (nos|a gente|empresa|eles|ele|ela)\b/, false),
    forte(/\bnao (serve|atende|se aplica|se encaixa)\b/, false),
    forte(/\b(ja|hoje) (resolve|resolvem|resolvemos|resolveu|funciona|funcionam|atende|atendem|da conta|dao conta|damos conta) (bem )?(assim|com|na|no|internamente|manualmente|sozinh\w*|do jeito)\b/),
    forte(/\bplanilha (resolve|atende|da conta|funciona|basta|serve)\b/),
    forte(/\bnao (temos|tem|tenho) (esse|este|essa|esta|o|a) (problema|dor|necessidade)\b/, false),
    forte(/\bfunciona bem (assim|hoje|do jeito|como esta)\b/),
    forte(/\b(sem fit|nao tem fit|fora do perfil)\b/, false),
    fraca(/\b(necessidade|utilidade|dor)\b/),
  ],
  condicoes: [
    forte(/\bfidelidade\b/),
    forte(/\bmulta\b/),
    forte(/\b(contrato|periodo|vigencia)\s+(muito\s+)?(longo|minimo|de \d+ (meses|anos))\b/),
    forte(/\bprazo de (pagamento|entrega|implantacao|implementacao|instalacao)\b/),
    forte(/\b(parcelar|parcelado|parcelada|parcelamento|parcelas)\b/),
    forte(/\b(forma|formas|condicao|condicoes) de pagamento\b/),
    forte(/\bcarencia\b/),
    forte(/\bclausula\b/),
    forte(/\b(implantacao|implementacao|instalacao|setup|onboarding|migracao) (muito )?(demorad[oa]|long[oa]|complicad[oa]|dificil|trabalhos[oa]|pesad[oa])\b/),
    forte(/\btaxa de (adesao|setup|implantacao|instalacao|ativacao)\b/),
    fraca(/\b(boleto|cartao|pix|contrato|prazo|pagamento)\b/),
  ],
};

// A ordem do desempate quando duas categorias empatam: a que costuma ser a
// raiz vem antes ("o concorrente é mais barato" é preço; "não vê necessidade de
// trocar o sistema atual" é necessidade, não concorrente).
const DESEMPATE: Exclude<Categoria, "outra">[] = ["preco", "necessidade", "confianca", "decisor", "timing", "condicoes", "concorrente"];
const PESO_FORTE = 3;
const PESO_FRACO = 1;

// "não achou caro", "nem pediu desconto", "sem fidelidade": as duas palavras
// antes da pista, até a última pontuação, negam a pista.
function negada(norm: string, inicio: number): boolean {
  const antes = norm.slice(Math.max(0, inicio - 40), inicio);
  const corte = Math.max(...[".", ",", ";", ":", "!", "?", "\n", "(", ")"].map((p) => antes.lastIndexOf(p)));
  const palavras = antes.slice(corte + 1).trim().split(/\s+/).filter(Boolean).slice(-2);
  return palavras.some((p) => p === "nao" || p === "nem" || p === "nunca" || p === "sem");
}

type Achado = { categoria: Exclude<Categoria, "outra">; inicio: number; fim: number; forte: boolean };

function achados(norm: string): Achado[] {
  const out: Achado[] = [];
  for (const categoria of DESEMPATE) {
    for (const p of PISTAS[categoria]) {
      const re = new RegExp(p.re.source, "g");
      for (const m of norm.matchAll(re)) {
        const inicio = m.index ?? 0;
        if (p.negavel && negada(norm, inicio)) continue;
        out.push({ categoria, inicio, fim: inicio + m[0].length, forte: p.forte });
      }
    }
  }
  return out;
}

/**
 * A categoria de algo que JÁ se sabe que é objeção (uma linha do Copilot, um
 * cadastro à mão). Pistas fortes valem 3, fracas 1; empate segue DESEMPATE.
 * Sem pista nenhuma: "outra".
 */
export function classificarObjecao(texto: string): Categoria {
  const pontos = new Map<Categoria, number>();
  for (const a of achados(normalizar(texto))) pontos.set(a.categoria, (pontos.get(a.categoria) ?? 0) + (a.forte ? PESO_FORTE : PESO_FRACO));
  let melhor: Categoria = "outra";
  let max = 0;
  for (const c of DESEMPATE) {
    const p = pontos.get(c) ?? 0;
    if (p > max) { max = p; melhor = c; }
  }
  return melhor;
}

export type Sugestao = { categoria: Categoria; rotulo: string; trecho: string };

/**
 * As objeções que uma anotação PARECE conter — só pistas fortes e não negadas.
 * Serve para SUGERIR ("isso parece objeção de preço — guardar?"), nunca para
 * gravar sozinho: uma nota é texto livre, e a pessoa confirma com um clique.
 */
export function detectarObjecoes(texto: string): Sugestao[] {
  const original = texto.normalize("NFC");
  const vistas = new Map<Categoria, Sugestao>();
  const lista = achados(normalizar(original)).filter((a) => a.forte).sort((a, b) => a.inicio - b.inicio);
  for (const a of lista) {
    if (vistas.has(a.categoria)) continue;
    vistas.set(a.categoria, { categoria: a.categoria, rotulo: ROTULO[a.categoria], trecho: original.slice(a.inicio, a.fim).trim() });
  }
  return [...vistas.values()];
}

// ── Do Copilot para a memória ─────────────────────────────────────────────
export type ObjecaoNova = {
  texto: string;
  categoria: Categoria;
  status: StatusDaObjecao;
  avaliacao: Avaliacao | null;
  resposta: string | null;
  /** Como foi contornada — numa reunião, a própria resposta avaliada como resolvida. */
  contorno: string | null;
};

/**
 * As objeções de uma análise do Copilot (lib/copilot-prompt.ts: objecao,
 * resposta_do_vendedor, avaliacao), prontas para a memória. "resolvida" entra
 * como contornada; "fraca" e "nao_respondida" ficam em aberto. Frase vazia,
 * item torto e repetição dentro da mesma reunião são descartados.
 */
export function objecoesDoCopilot(lista: unknown): ObjecaoNova[] {
  if (!Array.isArray(lista)) return [];
  const out: ObjecaoNova[] = [];
  const vistas = new Set<string>();
  for (const bruto of lista) {
    const o = typeof bruto === "string" ? { objecao: bruto } : bruto;
    if (!o || typeof o !== "object" || Array.isArray(o)) continue;
    const r = o as Record<string, unknown>;
    const texto = limparTexto(r.objecao);
    if (texto.length < TEXTO_MIN) continue;
    const chave = normalizar(texto);
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    const avaliacao = ehAvaliacao(r.avaliacao) ? r.avaliacao : null;
    const resposta = limparTexto(r.resposta_do_vendedor) || null;
    out.push({
      texto,
      categoria: classificarObjecao(texto),
      status: avaliacao === "resolvida" ? "contornada" : "aberta",
      avaliacao,
      resposta,
      contorno: avaliacao === "resolvida" ? resposta : null,
    });
    if (out.length >= MAX_POR_REUNIAO) break;
  }
  return out;
}

// ── A memória de um negócio ───────────────────────────────────────────────
export type ItemDaMemoria = {
  id: number;
  categoria: string;
  texto: string;
  status: string;
  avaliacao: string | null;
  resposta: string | null;
  contorno: string | null;
  origem: string;
  operador: string | null;
  criadoEm: Date | string;
  resolvidaEm: Date | string | null;
  resolvidaPor: string | null;
};

export type GrupoDaMemoria = {
  categoria: Categoria;
  rotulo: string;
  /** Em aberto enquanto houver ao menos uma ocorrência em aberto. */
  status: StatusDaObjecao;
  /** Quantas vezes o cliente levantou essa objeção (todas as ocorrências). */
  vezes: number;
  /** Ocorrências em aberto. */
  abertas: number;
  /** A ocorrência mais recente — a frase que a tela e o JOE mostram. */
  ultima: ItemDaMemoria;
  /** A resolução mais recente, quando houver. */
  resolucao: ItemDaMemoria | null;
  itens: ItemDaMemoria[];
};

const tempo = (d: Date | string | null | undefined): number => {
  if (!d) return 0;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? t : 0;
};

/**
 * As objeções do negócio agrupadas por categoria. Uma categoria está em aberto
 * enquanto tiver uma ocorrência em aberto — contornar fecha todas as abertas
 * dela, e uma ocorrência nova reabre. Ordem: em aberto primeiro; entre elas, a
 * que mais se repetiu e, no empate, a mais recente.
 */
export function memoriaDoNegocio(itens: ItemDaMemoria[]): GrupoDaMemoria[] {
  const por = new Map<Categoria, ItemDaMemoria[]>();
  for (const i of itens) {
    const c = ehCategoria(i.categoria) ? i.categoria : "outra";
    const lista = por.get(c) ?? [];
    lista.push(i);
    por.set(c, lista);
  }
  const grupos: GrupoDaMemoria[] = [];
  for (const [categoria, lista] of por) {
    lista.sort((a, b) => tempo(b.criadoEm) - tempo(a.criadoEm) || b.id - a.id);
    const abertas = lista.filter((i) => i.status !== "contornada").length;
    const resolvidas = lista.filter((i) => i.status === "contornada")
      .sort((a, b) => tempo(b.resolvidaEm ?? b.criadoEm) - tempo(a.resolvidaEm ?? a.criadoEm) || b.id - a.id);
    grupos.push({
      categoria,
      rotulo: ROTULO[categoria],
      status: abertas > 0 ? "aberta" : "contornada",
      vezes: lista.length,
      abertas,
      ultima: lista[0]!,
      resolucao: resolvidas[0] ?? null,
      itens: lista,
    });
  }
  return grupos.sort((a, b) =>
    (a.status === "aberta" ? 0 : 1) - (b.status === "aberta" ? 0 : 1) ||
    b.vezes - a.vezes ||
    tempo(b.ultima.criadoEm) - tempo(a.ultima.criadoEm));
}

/** A objeção que mais pesa no negócio agora: a primeira em aberto da memória. */
export function principalEmAberto(grupos: GrupoDaMemoria[]): GrupoDaMemoria | null {
  return grupos.find((g) => g.status === "aberta") ?? null;
}

/** A próxima ação para a objeção — determinística, a mesma para todo mundo. */
export function acaoParaObjecao(g: Pick<GrupoDaMemoria, "categoria" | "vezes" | "abertas">): string {
  const vezes = g.abertas > 1 ? ` (levantada ${g.abertas}×)` : g.vezes > 1 ? ` (já apareceu ${g.vezes}×)` : "";
  return `Objeção de ${ROTULO[g.categoria].toLowerCase()} em aberto${vezes}: ${COMO_CONTORNAR[g.categoria]}`;
}

export type MotivoDePerda = "preco" | "concorrente" | "timing" | "sem_fit" | "outro";
const MOTIVO_DA_CATEGORIA: Record<Categoria, MotivoDePerda> = {
  preco: "preco", concorrente: "concorrente", timing: "timing", necessidade: "sem_fit",
  decisor: "outro", confianca: "outro", condicoes: "outro", outra: "outro",
};
/** O motivo de perda (leads.motivo_perda) que as objeções em aberto sugerem. */
export function motivoDePerdaSugerido(grupos: GrupoDaMemoria[]): MotivoDePerda | null {
  const p = principalEmAberto(grupos);
  return p ? MOTIVO_DA_CATEGORIA[p.categoria] : null;
}
/** O caminho inverso, para o padrão do funil: o motivo de perda vira categoria. */
export function categoriaDoMotivo(motivo: string | null | undefined): Categoria | null {
  switch (motivo) {
    case "preco": return "preco";
    case "concorrente": return "concorrente";
    case "timing": return "timing";
    case "sem_fit": return "necessidade";
    default: return null;
  }
}

// ── O padrão do funil ─────────────────────────────────────────────────────
export type NegocioDoPadrao = {
  situacao: "aberto" | "ganho" | "perdido";
  /** Categorias levantadas alguma vez no negócio. */
  categorias: Categoria[];
  /** Categorias ainda em aberto. */
  abertas: Categoria[];
  motivoPerda?: string | null;
};
export type Contagem = Partial<Record<Categoria, number>>;
export type PadraoDoFunil = {
  travando: Contagem;
  perdidos: Contagem;
  ganhos: Contagem;
  totalPerdidos: number;
  totalGanhos: number;
  texto: string;
};
/** Abaixo disto, "padrão" é sorte — a mesma régua do padrão de ganhos e perdas do JOE. */
export const AMOSTRA_MINIMA = 3;

function somar(c: Contagem, cats: Iterable<Categoria>) {
  for (const k of new Set(cats)) c[k] = (c[k] ?? 0) + 1;
}
function listar(c: Contagem, max = 3): string {
  return Object.entries(c)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0) || CATEGORIAS.indexOf(a[0] as Categoria) - CATEGORIAS.indexOf(b[0] as Categoria))
    .slice(0, max)
    .map(([k, n]) => `${ROTULO[k as Categoria]} em ${n}`)
    .join(", ");
}

/**
 * Quais objeções travam os negócios abertos agora, quais aparecem nos perdidos
 * (o motivo de perda conta como objeção) e quais foram vencidas nos ganhos.
 * Afirma padrão só com amostra mínima; abaixo disso, diz que é pouco.
 */
export function padraoDoFunil(negocios: NegocioDoPadrao[]): PadraoDoFunil {
  const travando: Contagem = {}, perdidos: Contagem = {}, ganhos: Contagem = {};
  let totalPerdidos = 0, totalGanhos = 0;
  for (const n of negocios) {
    if (n.situacao === "aberto") somar(travando, n.abertas);
    else if (n.situacao === "perdido") {
      totalPerdidos++;
      const doMotivo = categoriaDoMotivo(n.motivoPerda);
      somar(perdidos, doMotivo ? [...n.categorias, doMotivo] : n.categorias);
    } else {
      totalGanhos++;
      somar(ganhos, n.categorias);
    }
  }
  const linhas: string[] = [];
  linhas.push(Object.keys(travando).length
    ? `Travando negócios em aberto agora: ${listar(travando, 4)}.`
    : "Nenhum negócio em aberto com objeção pendente registrada.");
  if (totalPerdidos >= AMOSTRA_MINIMA) {
    if (Object.keys(perdidos).length) {
      const [topo, n] = Object.entries(perdidos).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))[0]!;
      const destaque = (n ?? 0) * 2 >= totalPerdidos ? ` — ${ROTULO[topo as Categoria]} é o que mais derruba negócio aqui` : "";
      linhas.push(`Nos ${totalPerdidos} negócios perdidos: ${listar(perdidos)}${destaque}.`);
    } else {
      linhas.push(`Nos ${totalPerdidos} negócios perdidos, nenhuma objeção nem motivo de perda registrado.`);
    }
  } else if (totalPerdidos > 0) {
    linhas.push(`Perdidos: só ${totalPerdidos} até agora — amostra pequena para apontar padrão.`);
  }
  if (totalGanhos >= AMOSTRA_MINIMA) {
    linhas.push(Object.keys(ganhos).length
      ? `Nos ${totalGanhos} negócios ganhos, objeções vencidas: ${listar(ganhos)}.`
      : `Nos ${totalGanhos} negócios ganhos, nenhuma objeção registrada.`);
  }
  // Taxa de vitória por objeção: só para as que apareceram em pelo menos
  // AMOSTRA_MINIMA negócios já decididos (ganhos + perdidos).
  const taxas = CATEGORIAS
    .map((c) => ({ c, g: ganhos[c] ?? 0, p: perdidos[c] ?? 0 }))
    .filter((x) => x.g + x.p >= AMOSTRA_MINIMA)
    .sort((a, b) => b.g + b.p - (a.g + a.p))
    .slice(0, 2)
    .map((x) => `quando aparece ${ROTULO[x.c].toLowerCase()}, a empresa ganhou ${x.g} de ${x.g + x.p} (${Math.round((x.g / (x.g + x.p)) * 100)}%)`);
  if (taxas.length) linhas.push(`${taxas.join("; ")}.`.replace(/^./, (l) => l.toUpperCase()));
  return { travando, perdidos, ganhos, totalPerdidos, totalGanhos, texto: linhas.join("\n") };
}
