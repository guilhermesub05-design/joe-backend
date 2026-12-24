// ─────────────────────────────────────────────────────────────────────────────
// A trilha de auditoria financeira: as regras (puras, testáveis sem banco)
//
// Cada ação que mexe no dinheiro vira uma linha em financial_audit_logs. A
// linha leva o selo (SHA-256) da anterior da mesma empresa e o seu próprio,
// calculado sobre TODO o conteúdo: quem, papel, login, IP, quando, o quê, o
// valor, o antes e o depois. Trocar uma vírgula de uma linha antiga — mesmo
// com acesso direto ao banco e o gatilho desligado — muda o selo dela, e a
// corrente deixa de fechar a partir dali. Apagar uma linha abre um buraco na
// sequência. As duas coisas aparecem na Governança.
//
// O selo é conferível por qualquer um com o conteúdo: não há segredo nele.
// O que o torna inviolável é a corrente, não uma chave.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { lerData, type Lido } from "./financeiro-regras.ts";

/** O "selo anterior" da primeira linha de cada empresa. */
export const GENESE = "0".repeat(64);

export type Sentido = "entrada" | "saida" | null;

/** As ações, com o nome que a tela mostra e se o dinheiro entrou ou saiu. */
export const ACOES = {
  PAGAMENTO_CONTA:        { nome: "Conta paga", sentido: "saida" },
  RECEBIMENTO_CONTA:      { nome: "Recebimento confirmado", sentido: "entrada" },
  SPLIT_REGISTRADO:       { nome: "Recebimento dividido com parceiros (split)", sentido: "entrada" },
  SPLIT_APROVADO:         { nome: "Parte do parceiro paga (repasse)", sentido: "saida" },
  SPLIT_ESTORNADO:        { nome: "Recebimento desfeito (estorno)", sentido: null },
  LANCAMENTO_CRIADO:      { nome: "Lançamento criado", sentido: null },
  EDICAO_LANCAMENTO:      { nome: "Lançamento alterado", sentido: null },
  LANCAMENTO_EXCLUIDO:    { nome: "Lançamento excluído", sentido: null },
  BAIXA_DESFEITA:         { nome: "Pago desmarcado (baixa desfeita)", sentido: null },
  CADASTRO_FORNECEDOR:    { nome: "Parceiro cadastrado", sentido: null },
  EDICAO_FORNECEDOR:      { nome: "Parceiro alterado", sentido: null },
  FORNECEDOR_ARQUIVADO:   { nome: "Parceiro arquivado", sentido: null },
  FORNECEDOR_REATIVADO:   { nome: "Parceiro reativado", sentido: null },
  FORNECEDOR_EXCLUIDO:    { nome: "Parceiro excluído", sentido: null },
  SALDO_INICIAL_ALTERADO: { nome: "Saldo inicial do caixa alterado", sentido: null },
  RELATORIO_EXPORTADO:    { nome: "Relatório exportado", sentido: null },
} as const satisfies Record<string, { nome: string; sentido: Sentido }>;

export type AcaoDaTrilha = keyof typeof ACOES;
export const ehAcao = (v: unknown): v is AcaoDaTrilha => typeof v === "string" && Object.prototype.hasOwnProperty.call(ACOES, v);

// ── O conteúdo e o selo ──────────────────────────────────────────────────────
/** Tudo o que entra no selo de uma linha (os mesmos nomes das colunas). */
export type ConteudoDoRegistro = {
  ownerId: number;
  seq: number;
  /** ISO, com milissegundos: o mesmo instante gravado na coluna timestamp. */
  timestamp: string;
  userId: number | null;
  userNome: string;
  userEmail: string | null;
  userPapel: string | null;
  ipAddress: string | null;
  actionType: string;
  alvoTipo: string | null;
  alvoId: number | null;
  descricao: string;
  valorCentavos: number | null;
  alerta: boolean;
  oldValue: unknown;
  newValue: unknown;
};

/**
 * JSON com as chaves em ordem alfabética, em qualquer nível. O banco (jsonb)
 * devolve as chaves numa ordem dele; o selo não pode depender disso.
 */
export function canonico(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : "null";
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "bigint") return JSON.stringify(v.toString());
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined || typeof x === "function" ? "null" : canonico(x))).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const chaves = Object.keys(o).filter((k) => o[k] !== undefined && typeof o[k] !== "function").sort();
    return `{${chaves.map((k) => `${JSON.stringify(k)}:${canonico(o[k])}`).join(",")}}`;
  }
  return "null";
}

/**
 * O retrato que vai para old_value/new_value: passado por JSON (o mesmo que o
 * banco vai guardar) e sem o caractere nulo, que o Postgres recusa em texto.
 * O selo é calculado sobre ESTE valor — o que volta do banco é igual a ele.
 */
export function paraJson(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  const s = JSON.stringify(v, (_k, x) => (typeof x === "string" ? x.replace(/\u0000/g, "") : typeof x === "bigint" ? x.toString() : x));
  return s === undefined ? null : JSON.parse(s);
}

/** Texto de coluna: sem caractere nulo e sem espaço sobrando. */
export const textoLimpo = (v: unknown): string => String(v ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();

export function hashDoRegistro(hashAnterior: string, c: ConteudoDoRegistro): string {
  const corpo = canonico({
    ownerId: c.ownerId, seq: c.seq, timestamp: c.timestamp,
    userId: c.userId, userNome: c.userNome, userEmail: c.userEmail, userPapel: c.userPapel, ipAddress: c.ipAddress,
    actionType: c.actionType, alvoTipo: c.alvoTipo, alvoId: c.alvoId, descricao: c.descricao,
    valorCentavos: c.valorCentavos, alerta: c.alerta, oldValue: c.oldValue ?? null, newValue: c.newValue ?? null,
  });
  return createHash("sha256").update(`${hashAnterior}\n${corpo}`, "utf8").digest("hex");
}

// ── Conferir a corrente ──────────────────────────────────────────────────────
export type Elo = { seq: number; hash: string };
export type LinhaGravada = ConteudoDoRegistro & { hashAnterior: string; hash: string };
export type Conferencia =
  | { ok: true; conferidas: number; ultimo: Elo | null }
  | { ok: false; conferidas: number; seq: number; motivo: "conteudo" | "elo" | "sequencia" };

/**
 * Confere um lote, em ordem de seq, a partir do último elo já conferido (null
 * no começo da corrente). Para no primeiro problema e diz qual:
 *   sequencia — falta uma linha (seq pulou): alguém apagou;
 *   elo       — a linha não aponta para o selo da anterior: foi trocada;
 *   conteudo  — o selo não bate com o conteúdo: foi editada.
 */
export function conferirCadeia(linhas: readonly LinhaGravada[], anterior: Elo | null): Conferencia {
  let ultimo = anterior;
  let conferidas = 0;
  for (const l of linhas) {
    const esperadoSeq = (ultimo?.seq ?? 0) + 1;
    if (l.seq !== esperadoSeq) return { ok: false, conferidas, seq: esperadoSeq, motivo: "sequencia" };
    if (l.hashAnterior !== (ultimo?.hash ?? GENESE)) return { ok: false, conferidas, seq: l.seq, motivo: "elo" };
    if (hashDoRegistro(l.hashAnterior, l) !== l.hash) return { ok: false, conferidas, seq: l.seq, motivo: "conteudo" };
    ultimo = { seq: l.seq, hash: l.hash };
    conferidas++;
  }
  return { ok: true, conferidas, ultimo };
}

export const MOTIVO_DA_QUEBRA: Record<"conteudo" | "elo" | "sequencia", string> = {
  conteudo: "o conteúdo deste registro foi alterado depois de gravado",
  elo: "este registro não aponta para o anterior: a ordem foi mexida",
  sequencia: "falta um registro aqui: ele foi apagado",
};

// ── O código de verificação de um relatório ─────────────────────────────────
/** "9F3A-0C21-7B44-E1D0": os 16 primeiros caracteres do selo do registro da exportação. */
export function codigoDoSelo(hash: string): string {
  return (hash.slice(0, 16).toUpperCase().match(/.{4}/g) ?? []).join("-");
}

/** O que a pessoa digitou, só os 16 caracteres hexadecimais (com ou sem traços). */
export function lerCodigo(v: unknown): string | null {
  const s = String(v ?? "").toLowerCase().replace(/[\s-]/g, "");
  return /^[0-9a-f]{16}$/.test(s) ? s : null;
}

// ── O IP de quem apertou o botão ────────────────────────────────────────────
const REDES_PRIVADAS_V4: readonly [number, number][] = [
  [0x0a000000, 8], [0xac100000, 12], [0xc0a80000, 16], [0x7f000000, 8],
  [0xa9fe0000, 16], [0x64400000, 10], [0x00000000, 8],
];

/** Um endereço limpo ("::ffff:1.2.3.4" vira "1.2.3.4"; porta e colchetes saem), ou null. */
export function limparIp(v: unknown): string | null {
  let s = String(v ?? "").trim();
  if (!s) return null;
  if (s.startsWith("[")) { const f = s.indexOf("]"); if (f > 0) s = s.slice(1, f); }
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.replace(/:\d+$/, "");
  if (/^::ffff:\d{1,3}(\.\d{1,3}){3}$/i.test(s)) s = s.slice(7);
  const zona = s.indexOf("%");
  if (zona > 0) s = s.slice(0, zona);
  return isIP(s) ? s.toLowerCase() : null;
}

/** Rede interna, loopback, link-local ou CGNAT: endereço de proxy, não de pessoa. */
export function ipInterno(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = ip.split(".").reduce((acc, p) => acc * 256 + Number(p), 0);
    return REDES_PRIVADAS_V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
  }
  const s = ip.toLowerCase();
  return s === "::1" || s === "::" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s);
}

/**
 * Quem falou com o servidor. Sem proxy na frente (o soquete vem de endereço
 * público), é o soquete — o X-Forwarded-For seria só texto do cliente. Atrás
 * do proxy da hospedagem, é o endereço público mais à DIREITA da cadeia: o que
 * o proxy viu. O que vem à esquerda dele o próprio cliente pode ter escrito.
 */
export function ipDoPedido(o: { remoto?: string | null; encaminhado?: string | string[] }): string | null {
  const remoto = limparIp(o.remoto);
  if (remoto && !ipInterno(remoto)) return remoto;
  const bruto = Array.isArray(o.encaminhado) ? o.encaminhado.join(",") : o.encaminhado ?? "";
  const cadeia = bruto.split(",").map(limparIp).filter((x): x is string => x !== null);
  for (let i = cadeia.length - 1; i >= 0; i--) if (!ipInterno(cadeia[i]!)) return cadeia[i]!;
  return remoto ?? cadeia[cadeia.length - 1] ?? null;
}

// ── Os filtros da tela ──────────────────────────────────────────────────────
export type FiltrosDaTrilha = {
  de: string | null;
  ate: string | null;
  usuario: number | null;
  soAlertas: boolean;
  /** Paginação: só registros com seq menor que este. */
  antesDe: number | null;
  limite: number;
};
export const LIMITE_PADRAO = 60;
export const LIMITE_MAXIMO = 200;

function inteiroPositivo(v: unknown): number | null | false {
  if (v === undefined || v === null || v === "") return null;
  const s = String(v).trim();
  if (!/^\d{1,9}$/.test(s)) return false;
  const n = Number(s);
  return n > 0 ? n : false;
}

export function lerFiltrosDaTrilha(q: Record<string, unknown>): Lido<FiltrosDaTrilha> {
  const de = lerData(q.de, "Data inicial");
  if (!de.ok) return de;
  const ate = lerData(q.ate, "Data final");
  if (!ate.ok) return ate;
  if (de.valor && ate.valor && de.valor > ate.valor) return { ok: false, erro: "A data inicial é depois da final." };
  const usuario = inteiroPositivo(q.usuario);
  if (usuario === false) return { ok: false, erro: "Pessoa inválida." };
  const antesDe = inteiroPositivo(q.antes_de);
  if (antesDe === false) return { ok: false, erro: "Página inválida." };
  const lim = inteiroPositivo(q.limite);
  if (lim === false) return { ok: false, erro: "Limite inválido." };
  const so = String(q.so_alertas ?? "").toLowerCase();
  return {
    ok: true,
    valor: {
      de: de.valor, ate: ate.valor, usuario, antesDe,
      soAlertas: so === "1" || so === "true" || so === "sim",
      limite: Math.min(lim ?? LIMITE_PADRAO, LIMITE_MAXIMO),
    },
  };
}
