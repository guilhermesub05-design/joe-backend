// ─────────────────────────────────────────────────────────────────────────────
// Migração de outro CRM (HubSpot ou planilha) — as regras, puras
//
// Quem troca de CRM traz anos de história: milhares de contatos e de negócios,
// com as datas em que cada um nasceu, fechou ou se perdeu. Este arquivo decide,
// sem tocar no banco, o que cada linha vira no JOE:
//
//   · os campos do JOE e os nomes de coluna que cada um reconhece (o "Para" do
//     mapeamento) — em português e em inglês, com os rótulos que o HubSpot usa
//     nas exportações;
//   · como ler o que vem: valor, data (com ou sem hora, dia/mês ou mês/dia),
//     motivo da perda, etapa do funil;
//   · a chave que reconhece um registro que já está no JOE (o id no sistema de
//     origem, o e-mail, o CNPJ, o telefone) e o que muda nele numa segunda
//     importação ("atualizar", "só completar" ou "deixar como está");
//   · A MÁQUINA DO TEMPO: a data de criação e a de fechamento do sistema de
//     origem viram as datas do JOE. Sem isso, uma base de cinco anos entraria
//     inteira "hoje" — o gráfico de 2022 vazio e um pico irreal no dia da
//     migração.
//
// Quem grava é lib/migracao-fila.ts, em lotes, nos bastidores.
// ─────────────────────────────────────────────────────────────────────────────
import { normalizarTexto, celula, soDigitos, emailValido, lerValor, lerEstagio, type Estagio } from "./planilha.ts";

export const MAX_LINHAS_ARQUIVO = 50_000;
export const MAX_REGISTROS_HUBSPOT = 100_000;
export const LINHAS_POR_ENVIO = 2_000;
export const LINHAS_POR_LOTE = 500;
export const MAX_OCORRENCIAS = 100;

export type TipoDeDado = "contatos" | "negocios";
export type Politica = "atualizar" | "completar" | "pular";
export const POLITICAS: readonly Politica[] = ["atualizar", "completar", "pular"];

// ── Os campos do JOE (o "Para") ─────────────────────────────────────────────
// `gestao`: só quem enxerga a empresa inteira escolhe o dono do registro e a
// data de uma venda passada (o vendedor importa para si, e não data venda).
export type CampoDoJoe = {
  chave: string;
  rotulo: string;
  grupo: "identificacao" | "contato" | "negocio" | "historico" | "outros";
  obrigatorio?: boolean;
  gestao?: boolean;
  dica?: string;
  sinonimos: string[];
};

const S_EMPRESA = ["empresa", "nome da empresa", "razao social", "nome fantasia", "companhia", "organizacao", "cliente", "conta", "company", "company name", "account", "account name", "empresa associada", "associated company", "empresa principal", "primary company"];
const S_EMAIL = ["email", "e mail", "endereco de email", "endereco de e mail", "correio eletronico", "mail", "email address", "contact email", "e mail do contato", "email do contato"];
const S_TELEFONE = ["telefone", "numero de telefone", "phone", "phone number", "telefone fixo", "fone", "tel", "whatsapp", "whats", "celular", "numero de celular", "mobile", "mobile phone number", "telefone celular"];
const S_TELEFONE2 = ["celular", "numero de celular", "mobile", "mobile phone number", "telefone celular", "telefone 2", "telefone alternativo", "outro telefone", "whatsapp", "whats"];
const S_CRIADO = ["data de criacao", "criado em", "create date", "created date", "createdate", "created at", "data de cadastro", "cadastrado em", "data de entrada", "data criacao", "entrou em", "date created"];
const S_VENDEDOR = ["vendedor", "vendedora", "proprietario", "proprietario do contato", "proprietario do negocio", "contact owner", "deal owner", "owner", "hubspot owner", "responsavel comercial", "dono", "executivo", "executivo de contas", "representante", "consultor", "seller", "sales rep", "account owner"];
const S_EXTERNO = ["record id", "id do registro", "id", "hubspot id", "contact id", "deal id", "id do contato", "id do negocio", "codigo", "cod", "id externo", "id hubspot"];
const S_SEGMENTO = ["segmento", "setor", "ramo", "industria", "mercado", "nicho", "industry", "setor de atuacao", "vertical"];
const S_OBS = ["observacoes", "observacao", "obs", "notas", "nota", "comentarios", "descricao", "notes", "description", "anotacoes"];

export const CAMPOS_CONTATO: readonly CampoDoJoe[] = [
  { chave: "empresa", rotulo: "Empresa", grupo: "identificacao", obrigatorio: true, dica: "Sem empresa, entra o nome da pessoa (ou o e-mail).", sinonimos: S_EMPRESA },
  { chave: "nome", rotulo: "Nome do contato", grupo: "identificacao", sinonimos: ["nome", "nome do contato", "contato", "pessoa", "responsavel", "name", "first name", "primeiro nome", "nome completo", "full name", "contact", "contact name"] },
  { chave: "sobrenome", rotulo: "Sobrenome (junta com o nome)", grupo: "identificacao", sinonimos: ["sobrenome", "last name", "ultimo nome", "surname", "family name"] },
  { chave: "email", rotulo: "E-mail", grupo: "contato", sinonimos: S_EMAIL },
  { chave: "telefone", rotulo: "Telefone / WhatsApp", grupo: "contato", sinonimos: S_TELEFONE },
  { chave: "telefone2", rotulo: "Telefone alternativo (se o principal vier vazio)", grupo: "contato", sinonimos: S_TELEFONE2 },
  { chave: "documento", rotulo: "CNPJ / CPF", grupo: "identificacao", sinonimos: ["cnpj", "cpf", "cnpj cpf", "cpf cnpj", "documento", "tax id", "vat", "inscricao", "cnpj da empresa"] },
  { chave: "cargo", rotulo: "Cargo", grupo: "contato", sinonimos: ["cargo", "funcao", "posicao", "title", "job title", "cargo profissional", "role"] },
  { chave: "segmento", rotulo: "Segmento", grupo: "outros", sinonimos: S_SEGMENTO },
  { chave: "endereco", rotulo: "Endereço", grupo: "outros", sinonimos: ["endereco", "logradouro", "address", "street address", "endereco completo", "rua"] },
  { chave: "cidade", rotulo: "Cidade", grupo: "outros", sinonimos: ["cidade", "municipio", "city"] },
  { chave: "uf", rotulo: "Estado (UF)", grupo: "outros", sinonimos: ["estado", "uf", "state", "state region", "estado regiao", "regiao"] },
  { chave: "observacoes", rotulo: "Observações", grupo: "outros", sinonimos: S_OBS },
  { chave: "criado_em", rotulo: "Data de criação (a original)", grupo: "historico", dica: "Mantém a data em que o contato nasceu no outro sistema.", sinonimos: S_CRIADO },
  { chave: "vendedor", rotulo: "Proprietário / vendedor", grupo: "outros", gestao: true, dica: "Nome ou e-mail de alguém da Equipe.", sinonimos: S_VENDEDOR },
  { chave: "externo_id", rotulo: "ID no sistema de origem", grupo: "identificacao", dica: "O \"Record ID\" do HubSpot: reimportar atualiza em vez de duplicar.", sinonimos: S_EXTERNO },
];

export const CAMPOS_NEGOCIO: readonly CampoDoJoe[] = [
  { chave: "negocio", rotulo: "Nome do negócio", grupo: "identificacao", dica: "Sem empresa ou contato, ele ocupa o lugar deles; senão vai para as observações.", sinonimos: ["nome do negocio", "deal name", "negocio", "oportunidade", "nome da oportunidade", "opportunity name", "titulo", "deal", "title"] },
  { chave: "empresa", rotulo: "Empresa", grupo: "identificacao", obrigatorio: true, dica: "Sem empresa, entra o nome do negócio (ou o do contato).", sinonimos: S_EMPRESA },
  { chave: "nome", rotulo: "Contato (pessoa)", grupo: "identificacao", sinonimos: ["contato", "nome do contato", "contato associado", "associated contact", "pessoa", "responsavel", "contact", "contact name", "nome", "name", "lead"] },
  { chave: "email", rotulo: "E-mail", grupo: "contato", sinonimos: S_EMAIL },
  { chave: "telefone", rotulo: "Telefone / WhatsApp", grupo: "contato", sinonimos: S_TELEFONE },
  { chave: "valor", rotulo: "Valor (R$)", grupo: "negocio", sinonimos: ["valor", "amount", "valor do negocio", "deal value", "ticket", "receita", "montante", "preco", "valor estimado", "amount in company currency", "valor na moeda da empresa", "total", "valor total"] },
  { chave: "estagio", rotulo: "Etapa do funil", grupo: "negocio", dica: "Cada etapa vira uma coluna do Kanban (você escolhe qual, logo abaixo).", sinonimos: ["etapa", "etapa do negocio", "estagio", "fase", "status", "deal stage", "stage", "pipeline stage", "etapa do funil", "situacao"] },
  { chave: "criado_em", rotulo: "Data de criação (a original)", grupo: "historico", dica: "O gráfico de entradas mostra cada negócio no mês em que ele nasceu.", sinonimos: S_CRIADO },
  { chave: "fechamento", rotulo: "Data de fechamento (ganho ou perda)", grupo: "historico", gestao: true, dica: "A receita conta no mês da venda de verdade, não no dia da importação.", sinonimos: ["data de fechamento", "close date", "closed date", "closing date", "data do fechamento", "data fechamento", "data da venda", "data de venda", "data do ganho", "fechado em", "closedate", "data de conclusao"] },
  { chave: "motivo_perda", rotulo: "Motivo da perda", grupo: "negocio", sinonimos: ["motivo da perda", "motivo perda", "closed lost reason", "lost reason", "razao da perda", "motivo de perda", "por que perdeu"] },
  { chave: "segmento", rotulo: "Segmento", grupo: "outros", sinonimos: S_SEGMENTO },
  { chave: "origem", rotulo: "Origem", grupo: "outros", sinonimos: ["origem", "fonte", "fonte original", "original source", "source", "canal", "origem do lead", "deal source", "midia", "campanha", "lead source"] },
  { chave: "obs", rotulo: "Observações", grupo: "outros", sinonimos: S_OBS },
  { chave: "vendedor", rotulo: "Proprietário / vendedor", grupo: "outros", gestao: true, dica: "Nome ou e-mail de alguém da Equipe.", sinonimos: S_VENDEDOR },
  { chave: "externo_id", rotulo: "ID no sistema de origem", grupo: "identificacao", dica: "O \"Record ID\" do HubSpot: reimportar atualiza em vez de duplicar.", sinonimos: S_EXTERNO },
];

export function camposDo(tipo: TipoDeDado, gestao: boolean): CampoDoJoe[] {
  return (tipo === "negocios" ? CAMPOS_NEGOCIO : CAMPOS_CONTATO).filter((c) => gestao || !c.gestao);
}

/**
 * De → Para automático: para cada coluna do arquivo (ou propriedade do HubSpot),
 * o campo do JOE que ela parece ser, ou null. Cada campo serve a uma coluna só.
 * Primeiro os nomes exatos, depois os que começam pela palavra, por último os
 * que a contêm — "Nome" não rouba "Nome da empresa", "Conta" não pega "Contato".
 * A tela tem a MESMA função em JavaScript (autoMatchColumns).
 */
export function combinarColunas(cabecalhos: readonly unknown[], campos: readonly CampoDoJoe[]): (string | null)[] {
  const norm = cabecalhos.map(normalizarTexto);
  const escolha: (string | null)[] = norm.map(() => null);
  const usados = new Set<string>();
  const casa = (h: string, s: string, passo: number) =>
    passo === 0 ? h === s : passo === 1 ? h.startsWith(s + " ") : (" " + h + " ").includes(" " + s + " ");
  for (const passo of [0, 1, 2]) {
    for (const c of campos) {
      if (usados.has(c.chave)) continue;
      // O sinônimo mais forte primeiro (a ordem da lista é a de preferência).
      for (const s of c.sinonimos) {
        const i = norm.findIndex((h, j) => escolha[j] === null && !!h && casa(h, s, passo));
        if (i >= 0) { escolha[i] = c.chave; usados.add(c.chave); break; }
      }
    }
  }
  return escolha;
}

// ── Datas ───────────────────────────────────────────────────────────────────
export type FormatoDeData = "dmy" | "mdy";

/**
 * Dia/mês ou mês/dia? Olha a coluna inteira: um "25/03/2024" só pode ser
 * dia/mês; um "03/25/2024", mês/dia (exportação em inglês). Sem nenhum valor
 * que decida, dia/mês (o Brasil).
 */
export function formatoDasDatas(valores: readonly unknown[]): FormatoDeData {
  let dmy = 0, mdy = 0;
  for (const v of valores) {
    const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(String(v ?? ""));
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b <= 12) dmy++;
    else if (b > 12 && a <= 12) mdy++;
  }
  return mdy > dmy ? "mdy" : "dmy";
}

const ANO_MINIMO = 1990;

/**
 * A data de um registro de outro sistema, para o histórico:
 *   · ISO com hora e fuso ("2023-05-04T13:22:11.123Z", o HubSpot): o instante exato;
 *   · milissegundos desde 1970 (a API antiga do HubSpot): o instante exato;
 *   · só a data ("2023-05-04", "04/05/2023", "4/5/23 13:22", o número de série
 *     do Excel): o meio-dia de Brasília daquele dia — cai no mesmo dia, e no
 *     mesmo mês dos relatórios, em qualquer fuso do Brasil.
 * Antes de 1990, ou no futuro (com um dia de folga pelo fuso), não vale.
 */
export function lerDataHistorica(v: unknown, formato: FormatoDeData = "dmy", agora: Date = new Date()): Date | null {
  if (v === undefined || v === null || v === "") return null;
  let d: Date | null = null;
  if (v instanceof Date) d = Number.isNaN(v.getTime()) ? null : v;
  else if (typeof v === "number") {
    if (v > 1e11) d = new Date(v); // milissegundos
    else if (v >= 61 && v <= 2958465) {
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
      d = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate(), 15));
    }
  } else {
    const s = String(v).trim();
    if (/^\d{12,14}$/.test(s)) d = new Date(Number(s));
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) d = new Date(s);
    else {
      const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
      const br = iso ? null : /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[\sT,].*)?$/.exec(s);
      let a = 0, m = 0, dia = 0;
      if (iso) { a = +iso[1]!; m = +iso[2]!; dia = +iso[3]!; }
      else if (br) {
        const x = +br[1]!, y = +br[2]!;
        [dia, m] = formato === "mdy" ? [y, x] : [x, y];
        a = +br[3]!; if (br[3]!.length === 2) a += a < 70 ? 2000 : 1900;
      } else if (/^\d+(\.\d+)?$/.test(s)) return lerDataHistorica(Number(s), formato, agora);
      else return null;
      if (m < 1 || m > 12 || dia < 1) return null;
      const dt = new Date(Date.UTC(a, m - 1, dia, 15));
      d = dt.getUTCMonth() === m - 1 && dt.getUTCDate() === dia ? dt : null;
    }
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  if (d.getUTCFullYear() < ANO_MINIMO) return null;
  if (d.getTime() > agora.getTime() + 86400000) return null;
  return d;
}

// ── Motivo da perda ─────────────────────────────────────────────────────────
export type MotivoDePerda = "preco" | "concorrente" | "timing" | "sem_fit" | "outro";

/** O texto livre do outro CRM ("Achou caro", "Fechou com o concorrente") nas categorias do gráfico. */
export function lerMotivoPerda(v: unknown): { motivo: MotivoDePerda; detalhe: string | null } | null {
  const texto = celula(v, 500);
  if (!texto) return null;
  const t = normalizarTexto(texto);
  let motivo: MotivoDePerda = "outro";
  if (/(preco|caro|orcamento|budget|price|valor|custo|desconto|dinheiro|verba)/.test(t)) motivo = "preco";
  else if (/(concorr|competi|outro fornecedor|outra empresa|fechou com)/.test(t)) motivo = "concorrente";
  else if (/(timing|momento|prazo|depois|adiad|later|agora nao|proximo ano|sem tempo|congelad)/.test(t)) motivo = "timing";
  else if (/(fit|perfil|nao (e|eh) (o )?publico|nao se encaixa|nao precisa|sem necessidade|not a fit|desqualific)/.test(t)) motivo = "sem_fit";
  return { motivo, detalhe: texto };
}

// ── Etapas → colunas do Kanban ──────────────────────────────────────────────
export type TipoDeEtapa = "aberta" | "ganho" | "perdido";

/** A chave de uma etapa (o valor que vem na coluna, ou o id da etapa no HubSpot). */
export const chaveDaEtapa = (v: unknown): string => normalizarTexto(v).slice(0, 120);

/**
 * O que a etapa é, pelo nome ou pelo id interno do HubSpot (closedwon,
 * closedlost), e pela probabilidade da etapa no HubSpot quando ela vem
 * (1.0 = ganho; 0.0 numa etapa fechada = perdido).
 */
// Mais estrito que o lerEstagio da planilha: "Pré-venda" e "Venda consultiva"
// são etapas abertas, não ganho.
const ETAPA_GANHA = /(^| )(ganho|ganha|ganhos|won|vendido|vendida|venda fechada|venda realizada|venda ganha|negocio fechado|negocio ganho|fechado ganho|fechado e ganho|cliente ativo|contrato assinado|assinado|fechou)( |$)|^(fechado|fechada)$/;
const ETAPA_PERDIDA = /(perdid|lost|cancelad|descartad|desqualific|nao qualific|desistiu|arquivad)/;

export function tipoDaEtapa(rotulo: unknown, meta?: { probabilidade?: unknown; fechada?: unknown }): TipoDeEtapa {
  const t = normalizarTexto(rotulo);
  if (/closedlost|closed lost/.test(t)) return "perdido";
  if (/closedwon|closed won/.test(t)) return "ganho";
  const perdida = ETAPA_PERDIDA.test(t);
  // A probabilidade do HubSpot manda quando vem: 1.0 é ganho; 0.0 numa etapa
  // fechada (ou com nome de perda) é perdido; o resto está aberto.
  const p = meta?.probabilidade !== undefined && meta?.probabilidade !== null && meta?.probabilidade !== "" ? Number(meta.probabilidade) : NaN;
  if (Number.isFinite(p)) {
    if (p >= 1) return "ganho";
    if (p <= 0 && (String(meta?.fechada ?? "").toLowerCase() === "true" || perdida)) return "perdido";
    return "aberta";
  }
  if (perdida) return "perdido";
  if (ETAPA_GANHA.test(t)) return "ganho";
  return "aberta";
}

export type ColunaDoKanban = { id: number; title: string; isWon: boolean; isLost: boolean };

/**
 * A coluna sugerida para uma etapa: a de ganhos, a de perdidos, uma com o
 * mesmo nome, ou a do estágio parecido (Prospecção, Qualificado, Negociação).
 * Sem coluna de perdidos, null — a tela oferece criar uma. Sem nada parecido,
 * a coluna de entrada (Prospecção, ou a primeira aberta) — a não ser com
 * `soParecida`: aí null, e a gestão cria a coluna igual à de lá (o funil do
 * cliente não se mistura numa coluna só).
 */
export function colunaSugerida(rotulo: unknown, tipo: TipoDeEtapa, colunas: readonly ColunaDoKanban[], tituloDoEstagio: Readonly<Record<string, string>>, opcoes: { soParecida?: boolean } = {}): number | null {
  if (!colunas.length) return null;
  if (tipo === "perdido") return colunas.find((c) => c.isLost)?.id ?? null;
  if (tipo === "ganho") return colunas.find((c) => c.isWon)?.id ?? null;
  const abertas = colunas.filter((c) => !c.isWon && !c.isLost);
  const t = normalizarTexto(rotulo);
  const mesmoNome = abertas.find((c) => normalizarTexto(c.title) === t);
  if (mesmoNome) return mesmoNome.id;
  const est: Estagio | "perdido" | null = lerEstagio(rotulo);
  const pelo = (e: string) => { const x = normalizarTexto(tituloDoEstagio[e]); return x ? abertas.find((c) => normalizarTexto(c.title) === x) : undefined; };
  const parecida = (est && est !== "perdido" && est !== "ganho" ? pelo(est) : undefined)?.id;
  if (parecida !== undefined || opcoes.soParecida) return parecida ?? null;
  return pelo("prospeccao")?.id ?? abertas[0]?.id ?? null;
}

/** A etapa já resolvida para o processador: a coluna e o que ela é. */
export type EtapaResolvida = { listId: number; tipo: TipoDeEtapa; titulo: string; rotulo?: string };

// ── Uma linha → um contato ──────────────────────────────────────────────────
/** Uma linha do relatório. `objeto`: na migração de contatos E negócios do HubSpot, de qual dos dois. */
export type Ocorrencia = { linha: number; motivo: string; objeto?: TipoDeDado };

export type ContextoDaLinha = {
  gestao: boolean;
  formatos: Record<string, FormatoDeData>;
  agora: Date;
};

export type ContatoNormalizado = {
  empresa: string; nome: string | null; email: string | null; telefone: string | null; documento: string | null;
  cargo: string | null; segmento: string | null; endereco: string | null; observacoes: string | null;
  criadoEm: Date | null; vendedor: string | null; externoId: string | null;
};

const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

function avisoDeData(campo: string, v: unknown, d: Date | null, avisos: string[]): Date | null {
  if (vazio(v)) return null;
  if (!d) avisos.push(`${campo} "${celula(v, 40)}" não é uma data válida (antes de ${ANO_MINIMO}, no futuro ou ilegível): ficou sem.`);
  return d;
}

export function normalizarContato(l: Record<string, unknown>, ctx: ContextoDaLinha):
  { ok: true; contato: ContatoNormalizado; avisos: string[] } | { ok: false; erro: string } {
  const avisos: string[] = [];
  const nomeBase = celula(l.nome, 200);
  const sobrenome = celula(l.sobrenome, 200);
  const nome = [nomeBase, sobrenome].filter(Boolean).join(" ").slice(0, 300) || null;
  const email = emailValido(l.email);
  if (!vazio(l.email) && !email) avisos.push("E-mail inválido: ficou em branco.");
  const empresa = celula(l.empresa) ?? nome ?? email;
  if (!empresa) return { ok: false, erro: "Sem empresa, nome nem e-mail." };
  const telefone = celula(l.telefone, 40) ?? celula(l.telefone2, 40);
  const lugar = [celula(l.cidade, 120), celula(l.uf, 40)].filter(Boolean).join("/");
  const endereco = [celula(l.endereco, 300), lugar || null].filter(Boolean).join(" · ").slice(0, 400) || null;
  const criadoEm = avisoDeData("Data de criação", l.criado_em, lerDataHistorica(l.criado_em, ctx.formatos.criado_em, ctx.agora), avisos);
  return {
    ok: true,
    avisos,
    contato: {
      empresa, nome, email, telefone,
      documento: celula(l.documento, 40),
      cargo: celula(l.cargo, 120),
      segmento: celula(l.segmento, 120),
      endereco,
      observacoes: celula(l.observacoes, 2000),
      criadoEm,
      vendedor: ctx.gestao ? celula(l.vendedor, 200) : null,
      externoId: celula(l.externo_id, 120),
    },
  };
}

// ── Uma linha → um negócio ──────────────────────────────────────────────────
export type NegocioNormalizado = {
  empresa: string; nome: string; email: string | null; telefone: string | null; valor: number;
  etapa: EtapaResolvida | null; criadoEm: Date | null; fechadoEm: Date | null;
  motivoPerda: MotivoDePerda | null; motivoPerdaDetalhe: string | null;
  segmento: string | null; origem: string | null; obs: string | null; vendedor: string | null;
  externoId: string | null; contatoExternoId: string | null;
};

export type ContextoDoNegocio = ContextoDaLinha & {
  /** chaveDaEtapa(valor) → a coluna escolhida no mapeamento. */
  etapas: Record<string, EtapaResolvida>;
  /** Sem etapa (ou uma que não estava no mapeamento): a coluna de entrada. */
  etapaPadrao: EtapaResolvida | null;
  origemPadrao: string;
};

/**
 * "Ana Souza (ana@acme.com.br); Rui Lima (rui@beta.com)" — a coluna "Associated
 * Contact" da exportação de negócios do HubSpot: o primeiro contato, com o
 * e-mail separado do nome. Outro formato qualquer → null (fica como veio).
 */
export function contatoAssociado(v: unknown): { nome: string | null; email: string | null } | null {
  const t = celula(v, 1000);
  if (!t) return null;
  const primeiro = t.split(";")[0]!.trim();
  const m = /^(.*?)\s*\(([^()\s]+@[^()\s]+)\)$/.exec(primeiro);
  if (!m) return null;
  return { nome: celula(m[1], 200), email: emailValido(m[2]) };
}

export function normalizarNegocio(l: Record<string, unknown>, ctx: ContextoDoNegocio):
  { ok: true; negocio: NegocioNormalizado; avisos: string[] } | { ok: false; erro: string } {
  const avisos: string[] = [];
  const negocio = celula(l.negocio, 200);
  const assoc = contatoAssociado(l.nome);
  const nomeDaLinha = assoc ? assoc.nome : celula(l.nome);
  // Sem empresa ou contato, o nome do negócio (ou o outro) ocupa o lugar: é
  // melhor um card "ACME — Renovação" do que perder a linha.
  const empresa = celula(l.empresa) ?? negocio ?? nomeDaLinha;
  const nome = nomeDaLinha ?? negocio ?? empresa;
  if (!empresa || !nome) return { ok: false, erro: "Sem empresa, contato nem nome do negócio." };
  const emailVeio = !vazio(l.email) ? l.email : assoc?.email ?? null;
  const email = emailValido(emailVeio);
  if (!vazio(emailVeio) && !email) avisos.push("E-mail inválido: ficou em branco.");
  let valor = 0;
  if (!vazio(l.valor)) {
    const v = lerValor(l.valor);
    if (v === null) avisos.push(`Valor "${celula(l.valor, 40)}" não é um número: ficou R$ 0.`);
    else valor = v;
  }
  let etapa: EtapaResolvida | null = ctx.etapaPadrao;
  if (!vazio(l.estagio)) {
    const e = ctx.etapas[chaveDaEtapa(l.estagio)];
    if (e) etapa = e;
    else avisos.push(`Etapa "${celula(l.estagio, 60)}" não estava no mapeamento: entrou na coluna de entrada.`);
  }
  if (!etapa) return { ok: false, erro: "Sem coluna no Kanban para esta etapa." };
  const criadoEm = avisoDeData("Data de criação", l.criado_em, lerDataHistorica(l.criado_em, ctx.formatos.criado_em, ctx.agora), avisos);
  // A data de fechamento: só para o que fechou (ganho ou perda), só pela gestão.
  let fechadoEm: Date | null = null;
  if (etapa.tipo !== "aberta" && ctx.gestao && !vazio(l.fechamento)) {
    fechadoEm = avisoDeData("Data de fechamento", l.fechamento, lerDataHistorica(l.fechamento, ctx.formatos.fechamento, ctx.agora), avisos);
  }
  // Fechou antes de nascer? A criação é que está errada — o fechamento, que
  // decide o mês da receita, fica.
  let criado = criadoEm;
  if (criado && fechadoEm && fechadoEm.getTime() < criado.getTime()) {
    avisos.push("A data de fechamento é anterior à de criação: a criação ficou igual ao fechamento.");
    criado = fechadoEm;
  }
  const perda = etapa.tipo === "perdido" ? lerMotivoPerda(l.motivo_perda) : null;
  // O nome do negócio que não virou empresa nem contato vai para as observações.
  const obsTexto = celula(l.obs, 2000);
  const nomeNasObs = negocio && negocio !== empresa && negocio !== nome ? `Negócio: ${negocio}` : null;
  const obs = [nomeNasObs, obsTexto].filter(Boolean).join("\n").slice(0, 2400) || null;
  if (etapa.tipo === "ganho" && !fechadoEm) {
    avisos.push(ctx.gestao
      ? "Ganho sem data de fechamento: aparece na coluna de ganhos, mas não conta na receita de nenhum mês."
      : "Ganho importado pelo vendedor entra sem data de venda (quem data venda passada é a gestão).");
  }
  return {
    ok: true,
    avisos,
    negocio: {
      empresa, nome, email, telefone: celula(l.telefone, 40), valor, etapa,
      criadoEm: criado, fechadoEm,
      motivoPerda: perda?.motivo ?? null, motivoPerdaDetalhe: perda?.detalhe ?? null,
      segmento: celula(l.segmento, 120),
      origem: celula(l.origem, 120) ?? ctx.origemPadrao,
      obs,
      vendedor: ctx.gestao ? celula(l.vendedor, 200) : null,
      externoId: celula(l.externo_id, 120),
      contatoExternoId: celula(l.contato_externo_id, 120),
    },
  };
}

// ── Reconhecer o que já está no JOE ─────────────────────────────────────────
// A ordem é a da confiança: o id no sistema de origem, o e-mail, o CNPJ/CPF, o
// telefone; empresa + nome só quando não há nenhum dos outros.
export function chavesDoContato(c: { email?: unknown; documento?: unknown; telefone?: unknown; empresa?: unknown; nome?: unknown; externoId?: unknown; externoOrigem?: unknown }): string[] {
  const k: string[] = [];
  const x = celula(c.externoId, 120);
  if (x) k.push(`x:${String(c.externoOrigem ?? "")}:${x}`);
  const e = emailValido(c.email);
  if (e) k.push("e:" + e);
  const d = soDigitos(c.documento);
  if (d.length === 11 || d.length === 14) k.push("d:" + d);
  const t = soDigitos(c.telefone);
  if (t.length >= 10) k.push("t:" + t.slice(-11));
  if (!e && d.length !== 11 && d.length !== 14 && t.length < 10) {
    const en = normalizarTexto(c.empresa), nn = normalizarTexto(c.nome);
    if (en) k.push("n:" + en + "|" + nn);
  }
  return k;
}

/**
 * Quem, entre os que já existem, é esta pessoa? As chaves não valem todas
 * igual: o e-mail é da PESSOA, o CNPJ é da EMPRESA — três contatos da mesma
 * empresa têm o mesmo CNPJ e são três pessoas. Então:
 *   · o id no sistema de origem, se ele já foi visto, decide;
 *   · com e-mail, só o e-mail decide (outro e-mail = outra pessoa, mesmo com o
 *     mesmo CNPJ ou o telefone da recepção);
 *   · sem e-mail: o CPF, depois o CNPJ, o telefone, e por último empresa + nome.
 */
export function acharContato<T>(indice: ReadonlyMap<string, T>, chaves: readonly string[]): T | undefined {
  const x = chaves.find((k) => k.startsWith("x:"));
  if (x && indice.has(x)) return indice.get(x);
  const e = chaves.find((k) => k.startsWith("e:"));
  if (e) return indice.get(e);
  const docs = chaves.filter((k) => k.startsWith("d:")).sort((a, b) => a.length - b.length); // CPF (11) antes do CNPJ (14)
  for (const k of [...docs, ...chaves.filter((k) => k.startsWith("t:") || k.startsWith("n:"))]) {
    const id = indice.get(k);
    if (id !== undefined) return id;
  }
  return undefined;
}

/**
 * E qual negócio? Com o id no sistema de origem, SÓ ele decide: dois negócios
 * do HubSpot com a mesma empresa, o mesmo contato e o mesmo valor (a
 * renovação de todo mês) são dois negócios. Sem id, a chave composta.
 */
export function acharNegocio<T>(indice: ReadonlyMap<string, T>, chaves: readonly string[]): T | undefined {
  const x = chaves.find((k) => k.startsWith("x:"));
  if (x) return indice.get(x);
  for (const k of chaves) { const id = indice.get(k); if (id !== undefined) return id; }
  return undefined;
}

/** O negócio: pelo id no sistema de origem; sem ele, empresa + contato + e-mail + telefone + valor. */
export function chavesDoNegocio(n: { externoId?: unknown; externoOrigem?: unknown; empresa?: unknown; nome?: unknown; email?: unknown; telefone?: unknown; valor?: unknown }): string[] {
  const k: string[] = [];
  const x = celula(n.externoId, 120);
  if (x) k.push(`x:${String(n.externoOrigem ?? "")}:${x}`);
  const v = typeof n.valor === "number" ? n.valor : lerValor(n.valor) ?? 0;
  k.push("c:" + [normalizarTexto(n.empresa), normalizarTexto(n.nome), emailValido(n.email) ?? "", soDigitos(n.telefone).slice(-11), Math.round(v * 100)].join("|"));
  return k;
}

// ── O que muda num registro que já existe ───────────────────────────────────
// "atualizar": o que veio preenchido e é diferente substitui (a migração manda);
// "completar": só preenche o que está em branco no JOE; "pular": não mexe.
// Nunca apaga: um campo vazio no arquivo não esvazia o que o JOE já sabe.
export function mesclar<T extends Record<string, unknown>>(
  existente: T, novo: Partial<T>, politica: Politica, campos: readonly (keyof T)[],
  igual: (a: unknown, b: unknown) => boolean = (a, b) => normalizarIgual(a, b),
): Partial<T> {
  const mudancas: Partial<T> = {};
  if (politica === "pular") return mudancas;
  for (const c of campos) {
    const v = novo[c];
    if (v === undefined || v === null || v === "") continue;
    const atual = existente[c];
    const atualVazio = atual === undefined || atual === null || atual === "";
    if (politica === "completar" && !atualVazio) continue;
    if (!atualVazio && igual(atual, v)) continue;
    mudancas[c] = v as T[keyof T];
  }
  return mudancas;
}

function normalizarIgual(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    const ta = a instanceof Date ? a.getTime() : new Date(String(a)).getTime();
    const tb = b instanceof Date ? b.getTime() : new Date(String(b)).getTime();
    return ta === tb;
  }
  if (typeof a === "number" || typeof b === "number") return Math.round(Number(a) * 100) === Math.round(Number(b) * 100);
  return String(a).trim() === String(b).trim();
}

// ── HubSpot: o registro da API → a mesma linha que viria de uma planilha ─────
// O mapeamento da tela liga propriedades do HubSpot (ou dos registros
// associados — "@empresa.name", "@contato.email") aos campos do JOE. O resto
// do caminho é o mesmo do arquivo: uma linha só, as mesmas regras.
export type RegistroDoHubspot = { id: string; properties?: Record<string, unknown> | null; createdAt?: string };
export type Associados = { empresa?: Record<string, unknown> | null; contato?: (Record<string, unknown> & { id?: string }) | null };
export type DonoDoHubspot = { id: string; email?: string | null; firstName?: string | null; lastName?: string | null };

export function linhaDoHubspot(
  r: RegistroDoHubspot, mapa: Readonly<Record<string, string>>, assoc: Associados, donos: ReadonlyMap<string, DonoDoHubspot>,
): Record<string, unknown> {
  const p = r.properties ?? {};
  const linha: Record<string, unknown> = { externo_id: r.id };
  for (const [prop, campo] of Object.entries(mapa)) {
    if (!campo || campo === "externo_id") continue;
    let v: unknown;
    if (prop.startsWith("@empresa.")) {
      v = assoc.empresa?.[prop.slice(9)];
      // Contato sem empresa associada: o nome da empresa escrito no próprio contato.
      if (prop === "@empresa.name" && (v === undefined || v === null || v === "")) v = p.company;
    }
    else if (prop.startsWith("@contato.")) {
      const k = prop.slice(9);
      v = k === "nome"
        ? [assoc.contato?.firstname, assoc.contato?.lastname].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ")
        : assoc.contato?.[k];
    } else v = p[prop];
    if (prop === "hubspot_owner_id" && v !== undefined && v !== null && v !== "") {
      const d = donos.get(String(v));
      v = d ? (d.email || [d.firstName, d.lastName].filter(Boolean).join(" ")) : null;
    }
    if (v === undefined || v === null || v === "") continue;
    // Duas propriedades no mesmo campo (só acontece com nome + sobrenome): junta.
    linha[campo] = linha[campo] !== undefined && linha[campo] !== "" ? `${String(linha[campo])} ${String(v)}` : v;
  }
  if (assoc.contato?.id) linha.contato_externo_id = assoc.contato.id;
  return linha;
}

/** As etapas de todos os funis do HubSpot, na ordem, com o que cada uma é. */
export type PipelineDoHubspot = { id: string; label: string; displayOrder?: number; stages?: { id: string; label: string; displayOrder?: number; archived?: boolean; metadata?: Record<string, unknown> }[] };

export function etapasDosPipelines(pipelines: readonly PipelineDoHubspot[]): { chave: string; id: string; rotulo: string; funil: string; tipo: TipoDeEtapa; ordem: number }[] {
  const varios = pipelines.length > 1;
  const saida: { chave: string; id: string; rotulo: string; funil: string; tipo: TipoDeEtapa; ordem: number }[] = [];
  const ordenados = [...pipelines].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
  let ordem = 0;
  for (const p of ordenados) {
    for (const s of [...(p.stages ?? [])].filter((s) => !s.archived).sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))) {
      saida.push({
        chave: chaveDaEtapa(s.id), id: s.id,
        rotulo: s.label, funil: varios ? p.label : "",
        tipo: tipoDaEtapa(`${s.id} ${s.label}`, { probabilidade: s.metadata?.probability, fechada: s.metadata?.isClosed }),
        ordem: ordem++,
      });
    }
  }
  return saida;
}

/** Uma etapa nova, criada pela migração: título curto e em caixa alta, como as colunas padrão. */
export function tituloDeColuna(rotulo: unknown): string {
  return (celula(rotulo, 60) ?? "ETAPA").toLocaleUpperCase("pt-BR");
}
