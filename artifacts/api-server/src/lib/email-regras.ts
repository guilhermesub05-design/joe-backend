// ─────────────────────────────────────────────────────────────────────────────
// O E-mail completo (melhorias-55) — as regras, sem rede nem banco
//
// As pastas da barra lateral e o atributo "special-use" (RFC 6154) que acha cada
// uma em qualquer provedor; a busca no servidor (a do Gmail, X-GM-RAW, quando o
// provedor tem; a do IMAP padrão nos outros); a paginação; os anexos (o que pode
// abrir no navegador e o que só baixa; os que chegam para enviar, com o teto de
// tamanho); o "Responder a todos"; e o servidor próprio de e-mail (IMAP/SMTP do
// domínio da empresa) sem deixar o JOE virar porta para a rede interna.
// ─────────────────────────────────────────────────────────────────────────────

export const PASTAS = ["inbox", "starred", "sent", "drafts", "archive", "spam", "trash"] as const;
export type Pasta = (typeof PASTAS)[number];

export const NOME_DA_PASTA: Readonly<Record<Pasta, string>> = {
  inbox: "Caixa de entrada", starred: "Com estrela", sent: "Enviados", drafts: "Rascunhos",
  archive: "Todos os e-mails", spam: "Spam", trash: "Lixeira",
};

/** O atributo special-use de cada pasta, na ordem de preferência (o Gmail não tem \Archive: é o \All). */
export const ESPECIAL_DA_PASTA: Readonly<Record<Exclude<Pasta, "inbox">, readonly string[]>> = {
  starred: ["\\Flagged"], sent: ["\\Sent"], drafts: ["\\Drafts"], archive: ["\\Archive", "\\All"], spam: ["\\Junk"], trash: ["\\Trash"],
};

export function pastaDoParametro(v: unknown): Pasta {
  const p = String(v ?? "").trim().toLowerCase();
  return (PASTAS as readonly string[]).includes(p) ? (p as Pasta) : "inbox";
}

/** O caminho da pasta na lista do servidor (special-use), ou null quando o provedor não tem. */
export function caminhoDaPasta(pasta: Pasta, lista: readonly { path: string; specialUse?: string | null }[]): string | null {
  if (pasta === "inbox") return "INBOX";
  for (const esp of ESPECIAL_DA_PASTA[pasta]) {
    const m = lista.find((x) => x.specialUse === esp);
    if (m) return m.path;
  }
  return null;
}

// ── A busca ──────────────────────────────────────────────────────────────────

export const BUSCA_MAX = 200;

/** O texto da busca, limpo (sem caracteres de controle, no máximo 200). Vazio = sem busca. */
export function textoDaBusca(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, BUSCA_MAX);
}

export type CriterioDeBusca = { gmraw: string } | { or: Record<string, string>[] };

/**
 * O critério da busca no servidor: no Gmail (X-GM-EXT-1), a busca do próprio Gmail
 * (o mesmo que a caixa de pesquisa de lá: "from:", "has:attachment"…); nos outros,
 * assunto, remetente, destinatário ou o corpo contendo o texto.
 */
export function criterioDeBusca(q: string, gmail: boolean): CriterioDeBusca | null {
  if (!q) return null;
  if (gmail) return { gmraw: q };
  return { or: [{ subject: q }, { from: q }, { to: q }, { body: q }] };
}

// ── A paginação ──────────────────────────────────────────────────────────────

export const POR_PAGINA = 30;

export function paginaDoParametro(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : 0;
}

/** As mensagens da página pela posição na pasta (1 = a mais antiga): a página 0 é a das mais novas. */
export function faixaDaPagina(total: number, pagina: number, limite = POR_PAGINA): { inicio: number; fim: number; mais: boolean } | null {
  const fim = total - pagina * limite;
  if (fim < 1) return null;
  const inicio = Math.max(1, fim - limite + 1);
  return { inicio, fim, mais: inicio > 1 };
}

/** O pedaço da página numa lista de UIDs (a busca): os maiores UIDs (os mais novos) primeiro. */
export function uidsDaPagina(uids: readonly number[], pagina: number, limite = POR_PAGINA): { uids: number[]; mais: boolean } {
  const ord = [...uids].sort((a, b) => b - a);
  const ini = pagina * limite;
  return { uids: ord.slice(ini, ini + limite), mais: ord.length > ini + limite };
}

// ── Os anexos ────────────────────────────────────────────────────────────────

/** O que o navegador pode abrir direto (foto e PDF); o resto só baixa — HTML e SVG nunca abrem (rodariam script). */
const ABRE_NO_NAVEGADOR = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);

export function comoEntregar(tipo: string | null | undefined): { tipo: string; disposicao: "inline" | "attachment" } {
  const t = String(tipo ?? "").toLowerCase().split(";")[0]!.trim();
  return ABRE_NO_NAVEGADOR.has(t) ? { tipo: t, disposicao: "inline" } : { tipo: "application/octet-stream", disposicao: "attachment" };
}

/** O nome do arquivo sem caminho nem caractere de controle (no máximo 150; vazio vira "anexo"). */
export function nomeDeArquivo(v: unknown): string {
  const n = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").split(/[\\/]/).pop()!.replace(/^\.+/, "").trim().slice(0, 150);
  return n || "anexo";
}

/** O cabeçalho Content-Disposition com o nome em UTF-8 (RFC 6266/5987) e um nome ASCII de reserva. */
export function cabecalhoDoAnexo(nome: string, disposicao: "inline" | "attachment"): string {
  const limpo = nomeDeArquivo(nome);
  const ascii = limpo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(limpo).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${disposicao}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** O teto dos anexos de um e-mail: 18 MB (o Gmail aceita 25 MB na mensagem inteira, e o anexo cresce ~37% codificado). */
export const ANEXOS_MAX_BYTES = 18 * 1024 * 1024;
export const ANEXOS_MAX_ARQUIVOS = 20;

export type AnexoParaEnviar = { filename: string; content: Buffer; contentType: string };

/** Os anexos que chegam do navegador ([{ nome, tipo, base64 }]) conferidos: base64 válido, até 20 arquivos e 18 MB no total. */
export function lerAnexosParaEnviar(v: unknown, jaUsados = 0): { anexos: AnexoParaEnviar[]; bytes: number } | { erro: string } {
  if (v === undefined || v === null) return { anexos: [], bytes: 0 };
  if (!Array.isArray(v)) return { erro: "Anexos inválidos." };
  if (v.length > ANEXOS_MAX_ARQUIVOS) return { erro: `No máximo ${ANEXOS_MAX_ARQUIVOS} anexos por e-mail.` };
  const anexos: AnexoParaEnviar[] = [];
  let bytes = jaUsados;
  for (const a of v) {
    const b64 = typeof a?.base64 === "string" ? a.base64.replace(/^data:[^,]*,/, "").replace(/\s/g, "") : "";
    if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return { erro: `O anexo "${nomeDeArquivo(a?.nome)}" chegou estragado. Anexe de novo.` };
    const content = Buffer.from(b64, "base64");
    bytes += content.length;
    if (bytes > ANEXOS_MAX_BYTES) return { erro: "Os anexos passam de 18 MB. Mande os arquivos maiores por um link (Google Drive, por exemplo)." };
    const tipo = typeof a?.tipo === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(a.tipo) ? a.tipo.toLowerCase() : "application/octet-stream";
    anexos.push({ filename: nomeDeArquivo(a?.nome), content, contentType: tipo });
  }
  return { anexos, bytes };
}

/** Os índices dos anexos de outra mensagem que vão junto (o Encaminhar e o rascunho reaberto). */
export function lerManterAnexos(v: unknown): { uid: number; pasta: Pasta; indices: number[] } | null {
  const o = v as { uid?: unknown; folder?: unknown; indices?: unknown } | null;
  const uid = Number(o?.uid);
  if (!o || !Number.isInteger(uid) || uid <= 0 || !Array.isArray(o.indices)) return null;
  const indices = [...new Set(o.indices.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 100))].slice(0, ANEXOS_MAX_ARQUIVOS);
  return indices.length ? { uid, pasta: pastaDoParametro(o.folder), indices } : null;
}

// ── Responder ────────────────────────────────────────────────────────────────

const EMAIL = /[^\s<>"',;]+@[^\s<>"',;]+\.[^\s<>"',;]+/;

/** O endereço de "Nome <a@b.com>" (minúsculo), ou null. */
export function enderecoDe(s: string): string | null {
  const m = EMAIL.exec(s);
  return m ? m[0].toLowerCase() : null;
}

/**
 * "Responder a todos": quem escreveu (ou o Reply-To) no Para; os outros destinatários em Cc — sem a
 * própria conta e sem repetir. Na mensagem que eu mesmo mandei, o Para volta a ser quem a recebeu.
 */
export function responderATodos(
  original: { from: string[]; replyTo?: string[]; to: string[]; cc: string[] }, minhaConta: string,
): { to: string[]; cc: string[] } {
  const eu = (enderecoDe(minhaConta) ?? minhaConta).toLowerCase();
  const vistos = new Set([eu]);
  const pega = (lista: string[]) => lista.filter((x) => { const e = enderecoDe(x); if (!e || vistos.has(e)) return false; vistos.add(e); return true; });
  const to = pega(original.replyTo?.length ? original.replyTo : original.from);
  if (!to.length) return { to: pega(original.to), cc: pega(original.cc) };
  const cc = pega([...original.to, ...original.cc]);
  return { to, cc };
}

/** "Re: assunto" / "Fwd: assunto" sem empilhar o prefixo. */
export function assuntoCom(prefixo: "Re" | "Fwd", assunto: string): string {
  const a = (assunto || "").trim();
  const re = prefixo === "Re" ? /^(re|res)\s*:/i : /^(fwd?|enc)\s*:/i;
  return re.test(a) ? a : `${prefixo}: ${a || "(sem assunto)"}`;
}

/** O Message-ID de um e-mail (para a resposta entrar na mesma conversa), conferido. */
export function idDeMensagem(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return /^<[^<>\s]{1,250}@[^<>\s]{1,250}>$/.test(s) ? s : null;
}

/** As referências da conversa: até as 20 últimas Message-IDs válidas. */
export function referencias(v: unknown): string[] {
  const lista = Array.isArray(v) ? v.map(String) : String(v ?? "").split(/\s+/);
  return lista.map(idDeMensagem).filter((x): x is string => !!x).slice(-20);
}

// ── O e-mail na ficha do cliente (melhorias-56) ──────────────────────────────

const EMAIL_ESTRITO = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Os endereços do contato (o do negócio e o do cliente vinculado): válidos, minúsculos, sem repetir, no máximo 5. */
export function enderecosDoParametro(v: unknown): string[] {
  const lista = Array.isArray(v) ? v.map(String) : String(v ?? "").split(/[,;\s]+/);
  return [...new Set(lista.map((x) => x.trim().toLowerCase()).filter((x) => x.length <= 254 && EMAIL_ESTRITO.test(x)))].slice(0, 5);
}

/** A busca de tudo o que foi trocado com esses endereços (de, para ou em cópia). */
export function criterioDoContato(enderecos: readonly string[], gmail: boolean): CriterioDeBusca | null {
  if (!enderecos.length) return null;
  if (gmail) return { gmraw: "{" + enderecos.flatMap((e) => [`from:${e}`, `to:${e}`, `cc:${e}`]).join(" ") + "}" };
  return { or: enderecos.flatMap((e): Record<string, string>[] => [{ from: e }, { to: e }, { cc: e }]) };
}

/** Os e-mails gratuitos (o domínio não diz a empresa). */
const PROVEDORES_GRATUITOS = new Set(["gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "msn.com", "yahoo.com", "yahoo.com.br",
  "icloud.com", "me.com", "uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br", "globo.com", "globomail.com", "protonmail.com", "proton.me", "aol.com"]);

/** O nome da empresa pelo domínio do e-mail ("contato@padaria-pao-dourado.com.br" → "Padaria Pao Dourado"); vazio nos gratuitos. */
export function empresaDoEndereco(endereco: string): string {
  const dominio = (endereco.split("@")[1] ?? "").toLowerCase();
  if (!dominio || PROVEDORES_GRATUITOS.has(dominio)) return "";
  const nome = dominio.replace(/\.(com|net|org|gov|edu|ind|adv|eng|med|art|srv)?(\.br)?$/, "").split(".").pop() ?? "";
  return nome.split(/[-_]+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

// ── O servidor próprio de e-mail (o domínio da empresa) ─────────────────────

/** As portas de e-mail que um servidor próprio pode usar (fora delas, o JOE não conecta). */
export const PORTAS_DE_EMAIL = { imap: [143, 993], smtp: [25, 465, 587, 2525] } as const;

export function portaPermitida(tipo: "imap" | "smtp", porta: number): boolean {
  return (PORTAS_DE_EMAIL[tipo] as readonly number[]).includes(porta);
}

/** Endereço da rede interna (loopback, privado, link-local, CGNAT, multicast, reservado): o JOE não conecta nele. */
export function ipInterno(ip: string): boolean {
  const v = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
}

/** Host de servidor de e-mail digitado pela empresa: só nome ou IP, sem esquema, caminho ou porta. */
export function hostValido(v: unknown): string | null {
  const h = String(v ?? "").trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h) || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) ? h : null;
}
