// ─────────────────────────────────────────────────────────────────────────────
// Importar planilha: as regras, puras
//
// Quem contrata o JOE quase sempre chega com uma planilha — a base de clientes
// do Excel, os negócios de outro CRM. Até outubro/2026 o único caminho era o
// HubSpot. A tela lê o arquivo (Excel ou CSV) no navegador e manda as linhas já
// com os nomes dos campos; o servidor NÃO confia nisso: cada valor passa por
// aqui de novo — limpo, limitado, convertido — antes de virar cadastro.
//
// Duplicados não entram duas vezes: o mesmo cliente (mesmo e-mail, ou mesmo
// telefone, ou mesma empresa+nome) ou o mesmo negócio (mesma empresa, contato,
// e-mail e telefone) é ignorado, com o motivo, em vez de duplicar a base de
// quem importou o mesmo arquivo duas vezes.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_LINHAS_POR_PEDIDO = 500;

export type Estagio = "prospeccao" | "qualificado" | "negociacao" | "ganho";

/** "  Razão   SOCIAL " → "razao social". */
export function normalizarTexto(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9@.+]+/g, " ")
    .trim();
}

/** Texto de célula: string aparada e com tamanho máximo (null quando vazia). */
export function celula(v: unknown, max = 300): string | null {
  if (v === undefined || v === null) return null;
  const t = String(v).replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

export function soDigitos(v: unknown): string {
  return String(v ?? "").replace(/\D/g, "");
}

export function emailValido(v: unknown): string | null {
  const e = String(v ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e.slice(0, 200) : null;
}

/**
 * Valor em reais, como vem de planilha brasileira ou não:
 * "R$ 12.500,90" → 12500.9 · "12,500.90" → 12500.9 · "12500" → 12500 · "1.500" → 1500.
 * Devolve null quando não dá para ler um número.
 */
export function lerValor(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  let s = String(v ?? "").trim();
  if (!s) return null;
  s = s.replace(/r\$|\s/gi, "").replace(/[^\d.,-]/g, "");
  if (!s || s === "-" || s.startsWith("-")) return null;
  const virgula = s.lastIndexOf(","), ponto = s.lastIndexOf(".");
  if (virgula > -1 && ponto > -1) {
    // O separador decimal é o que vem por último.
    s = virgula > ponto ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (virgula > -1) {
    // Só vírgula: decimal se tiver 1 ou 2 casas depois dela; senão é milhar.
    const casas = s.length - virgula - 1;
    s = casas > 0 && casas <= 2 && s.indexOf(",") === virgula ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (ponto > -1) {
    // Só ponto: "1.500" e "1.500.000" são milhar; "12.5" e "12.50" são decimal.
    const casas = s.length - ponto - 1;
    if (casas === 3 || s.indexOf(".") !== ponto) s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n < 1e13 ? Math.round(n * 100) / 100 : null;
}

/**
 * Data de planilha, sem fuso: "15/03/2026", "15/03/26", "15-03-2026", "2026-03-15"
 * (é assim que a tela manda as células de data do Excel), com ou sem hora; ou o
 * número de série do Excel. Devolve o meio-dia de Brasília (15h UTC) daquele
 * dia: cai no mesmo dia — e no mesmo mês dos relatórios — em qualquer fuso do
 * Brasil. Dia/mês sempre na ordem brasileira. Não é data → null.
 */
export function lerData(v: unknown): Date | null {
  let a: number, m: number, d: number;
  if (typeof v === "number") {
    if (!Number.isFinite(v) || v < 61 || v > 2958465) return null;
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    a = dt.getUTCFullYear(); m = dt.getUTCMonth() + 1; d = dt.getUTCDate();
  } else {
    const s = String(v ?? "").trim();
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
    const br = iso ? null : /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\s.*)?$/.exec(s);
    if (iso) { a = +iso[1]; m = +iso[2]; d = +iso[3]; }
    else if (br) { d = +br[1]; m = +br[2]; a = +br[3]; if (br[3].length === 2) a += a < 70 ? 2000 : 1900; }
    else return null;
  }
  if (a < 1900 || a > 2999 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(a, m - 1, d, 15));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
}

/** Depois de hoje, no calendário de Brasília? */
export function depoisDeHoje(dt: Date, agora: Date = new Date()): boolean {
  const br = new Date(agora.getTime() - 3 * 3600000);
  return dt.getTime() > Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate(), 15);
}

/**
 * O estágio do funil a partir do que o outro CRM escreveu. Desconhecido → null.
 * "perdido" vem antes de tudo: "Venda perdida" e "Fechado - perdido" não são ganho.
 */
export function lerEstagio(v: unknown): Estagio | "perdido" | null {
  const t = normalizarTexto(v);
  if (!t) return null;
  if (/(perdid|lost|cancelad|descartad|desqualific|nao qualific|desistiu|arquivad)/.test(t)) return "perdido";
  if (/(^| )(ganh|won|fechad|vendid|venda|cliente ativo|closed won)/.test(t)) return "ganho";
  if (/(negocia|proposta|orcamento|contrato|fechamento)/.test(t)) return "negociacao";
  if (/(qualific|reuniao|demo|diagnostico|interessad)/.test(t)) return "qualificado";
  if (/(prospec|novo|lead|contato inicial|primeiro contato|entrada|frio)/.test(t)) return "prospeccao";
  return null;
}

// ── Os campos e os nomes de coluna que cada um reconhece ─────────────────────
// `gestao`: o campo só existe para quem enxerga a empresa inteira. O vendedor
// não escolhe o dono do que importa (é ele) nem a data de uma venda passada.
export type Campo = { chave: string; rotulo: string; obrigatorio?: boolean; gestao?: boolean; sinonimos: string[] };

const VENDEDOR: Campo = { chave: "vendedor", rotulo: "Vendedor (nome ou e-mail)", gestao: true, sinonimos:["vendedor", "vendedora", "responsavel comercial", "executivo", "dono", "owner", "representante", "consultor", "seller"] };

export const CAMPOS_CONTATO: readonly Campo[] = [
  { chave: "empresa", rotulo: "Empresa", obrigatorio: true, sinonimos: ["empresa", "razao social", "nome fantasia", "companhia", "organizacao", "cliente", "conta", "company", "account"] },
  { chave: "nome", rotulo: "Contato (pessoa)", sinonimos: ["contato", "nome", "nome do contato", "pessoa", "responsavel", "name", "contact"] },
  { chave: "email", rotulo: "E-mail", sinonimos: ["email", "e mail", "correio eletronico", "mail"] },
  { chave: "telefone", rotulo: "Telefone / WhatsApp", sinonimos: ["telefone", "celular", "whatsapp", "fone", "tel", "phone", "mobile", "whats"] },
  { chave: "documento", rotulo: "CNPJ / CPF", sinonimos: ["cnpj", "cpf", "cnpj cpf", "documento", "cpf cnpj"] },
  { chave: "cargo", rotulo: "Cargo", sinonimos: ["cargo", "funcao", "posicao", "title", "job title"] },
  { chave: "segmento", rotulo: "Segmento", sinonimos: ["segmento", "setor", "ramo", "industria", "mercado", "nicho", "industry"] },
  { chave: "endereco", rotulo: "Endereço / cidade", sinonimos: ["endereco", "cidade", "logradouro", "localizacao", "municipio", "address", "city"] },
  { chave: "observacoes", rotulo: "Observações", sinonimos: ["observacoes", "observacao", "obs", "notas", "nota", "comentarios", "descricao", "notes"] },
  VENDEDOR,
];

export const CAMPOS_NEGOCIO: readonly Campo[] = [
  { chave: "empresa", rotulo: "Empresa", obrigatorio: true, sinonimos: ["empresa", "cliente", "conta", "razao social", "nome fantasia", "organizacao", "company", "account"] },
  { chave: "nome", rotulo: "Contato (pessoa)", sinonimos: ["contato", "nome", "nome do contato", "pessoa", "responsavel", "lead", "name", "contact"] },
  { chave: "email", rotulo: "E-mail", sinonimos: ["email", "e mail", "correio eletronico", "mail"] },
  { chave: "telefone", rotulo: "Telefone / WhatsApp", sinonimos: ["telefone", "celular", "whatsapp", "fone", "tel", "phone", "mobile", "whats"] },
  { chave: "valor", rotulo: "Valor (R$)", sinonimos: ["valor", "valor do negocio", "ticket", "receita", "montante", "preco", "amount", "deal value", "valor estimado"] },
  { chave: "estagio", rotulo: "Estágio", sinonimos: ["estagio", "etapa", "fase", "status", "deal stage", "stage", "pipeline"] },
  { chave: "fechamento", rotulo: "Data de fechamento (dos ganhos)", gestao: true, sinonimos: ["data de fechamento", "data do fechamento", "data fechamento", "data da venda", "data de venda", "data do ganho", "close date", "closed date", "closing date", "fechamento", "fechado em"] },
  // Issue #4 (B2): a data original e o id do registro no sistema de antes (o id deduplica a reimportação).
  { chave: "criacao", rotulo: "Data de criação (original)", sinonimos: ["data de criacao", "data da criacao", "criado em", "data de entrada", "data do cadastro", "data de cadastro", "create date", "created", "created at", "creation date"] },
  { chave: "id_externo", rotulo: "ID no sistema de origem", sinonimos: ["id", "id do negocio", "codigo", "codigo do negocio", "deal id", "record id", "id externo"] },
  { chave: "segmento", rotulo: "Segmento", sinonimos: ["segmento", "setor", "ramo", "industria", "mercado", "nicho", "industry"] },
  { chave: "origem", rotulo: "Origem", sinonimos: ["origem", "fonte", "canal", "source", "midia", "campanha"] },
  { chave: "obs", rotulo: "Observações", sinonimos: ["observacoes", "observacao", "obs", "notas", "nota", "comentarios", "descricao", "notes"] },
  VENDEDOR,
];

/** Para cada campo, a coluna da planilha que parece ser dele (índice), ou -1. Cada coluna serve a um campo só. */
export function mapearAutomatico(cabecalhos: readonly unknown[], campos: readonly Campo[]): Record<string, number> {
  const norm = cabecalhos.map(normalizarTexto);
  const usadas = new Set<number>();
  const mapa: Record<string, number> = {};
  // Primeiro os nomes exatos; depois os que começam pela palavra; por último os
  // que a contêm. "Nome" não rouba "Nome fantasia" do campo Empresa, e
  // "Conta" não pega "Contato".
  const casa = (h: string, s: string, passo: number) =>
    passo === 0 ? h === s : passo === 1 ? h.startsWith(s + " ") : (" " + h + " ").includes(" " + s + " ");
  for (const passo of [0, 1, 2]) {
    for (const c of campos) {
      if (mapa[c.chave] !== undefined && mapa[c.chave] >= 0) continue;
      const i = norm.findIndex((h, j) => !usadas.has(j) && !!h && c.sinonimos.some((s) => casa(h, s, passo)));
      if (i >= 0) { mapa[c.chave] = i; usadas.add(i); }
    }
  }
  for (const c of campos) if (mapa[c.chave] === undefined) mapa[c.chave] = -1;
  return mapa;
}

// ── Chaves de duplicado ──────────────────────────────────────────────────────
export function chavesDoContato(c: { empresa?: unknown; nome?: unknown; email?: unknown; telefone?: unknown }): string[] {
  const k: string[] = [];
  const e = emailValido(c.email);
  if (e) k.push("e:" + e);
  const t = soDigitos(c.telefone);
  if (t.length >= 8) k.push("t:" + t.slice(-11));
  const en = normalizarTexto(c.empresa), nn = normalizarTexto(c.nome);
  if (en) k.push("n:" + en + "|" + nn);
  return k;
}

// O valor entra na chave: o mesmo cliente com dois negócios (R$ 5 mil e R$ 80
// mil) são duas linhas da planilha que valem; a mesma linha importada de novo
// não entra.
export function chaveDoNegocio(l: { empresa?: unknown; nome?: unknown; email?: unknown; telefone?: unknown; valor?: unknown }): string {
  const v = lerValor(l.valor) ?? 0;
  return [normalizarTexto(l.empresa), normalizarTexto(l.nome), emailValido(l.email) ?? "", soDigitos(l.telefone).slice(-11), Math.round(v * 100)].join("|");
}

// ── Em que coluna do Kanban o negócio cai ────────────────────────────────────
// As listas padrão têm uma coluna para cada estágio (board.ts: PROSPECT,
// FOLLOW-UP, REUNIÃO REALIZADA...), e é por ela que o Kanban encaixa negócios
// antigos quando as listas nascem. A importação faz igual: a coluna do estágio,
// se a empresa ainda a tiver; senão a de Prospecção; senão a primeira aberta.
// Ganho vai para a coluna de ganhos; perdido, para a marcada como Perdido — e,
// sem ela, para lugar nenhum (null): um negócio perdido não volta aberto.
export type ColunaDoKanban = { id: number; title: string; isWon: boolean; isLost: boolean };

export function colunaDoEstagio(estagio: Estagio | "perdido", colunas: readonly ColunaDoKanban[], tituloDoEstagio: Readonly<Record<string, string>>): number | null {
  if (estagio === "perdido") return colunas.find((c) => c.isLost)?.id ?? null;
  if (!colunas.length) return null;
  const abertas = colunas.filter((c) => !c.isWon && !c.isLost);
  if (estagio === "ganho") return (colunas.find((c) => c.isWon) ?? abertas[0] ?? colunas[0]).id;
  const pelo = (e: string) => {
    const t = normalizarTexto(tituloDoEstagio[e]);
    return t ? abertas.find((c) => normalizarTexto(c.title) === t) : undefined;
  };
  return (pelo(estagio) ?? pelo("prospeccao") ?? abertas[0] ?? colunas[0]).id;
}

/** O vendedor da planilha (nome ou e-mail) entre os cadastros da Equipe. */
export function acharVendedor(v: unknown, equipe: readonly { id: number; name: string; email: string | null }[]): number | null {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const e = t.toLowerCase();
  const porEmail = equipe.find((s) => (s.email ?? "").trim().toLowerCase() === e);
  if (porEmail) return porEmail.id;
  const n = normalizarTexto(t);
  const porNome = equipe.filter((s) => normalizarTexto(s.name) === n);
  if (porNome.length === 1) return porNome[0].id;
  // Só o primeiro nome ("Carlos"), quando é único na Equipe.
  const porPrimeiro = equipe.filter((s) => normalizarTexto(s.name).split(" ")[0] === n);
  return porPrimeiro.length === 1 ? porPrimeiro[0].id : null;
}
