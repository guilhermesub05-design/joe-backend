import { ImapFlow, type MessageStructureObject } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { db, settingsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import { conferirServidorDeEmail } from "./email";
import {
  NOME_DA_PASTA, POR_PAGINA, caminhoDaPasta, comoEntregar, criterioDeBusca, criterioDoContato, faixaDaPagina, nomeDeArquivo, uidsDaPagina,
  type AnexoParaEnviar, type CriterioDeBusca, type Pasta,
} from "./email-regras";

// Leitura de caixa de entrada via IMAP, reaproveitando a MESMA conta/senha já
// configurada em Configurações > Integração de E-mail (a que hoje só serve
// para ENVIO via SMTP). Presets para os provedores mais comuns — todos aceitam
// IMAP com "senha de app" quando a conta tem verificação em duas etapas.
export const IMAP_PROVIDERS: Record<string, { host: string; port: number }> = {
  gmail: { host: "imap.gmail.com", port: 993 },
  outlook: { host: "outlook.office365.com", port: 993 },
  yahoo: { host: "imap.mail.yahoo.com", port: 993 },
};

async function getOwnerSettingsRow(oid: number): Promise<typeof settingsTable.$inferSelect | null> {
  const rows = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  return rows[0] ?? null;
}

// A conta IMAP da empresa: o preset do provedor (Gmail, Outlook, Yahoo) ou, no
// "Outro SMTP" (o e-mail do domínio da empresa), o servidor IMAP que ela informou.
type ContaImap = { host: string; port: number; user: string; pass: string; propria: boolean };
async function contaImap(oid: number): Promise<ContaImap | null> {
  const s = await getOwnerSettingsRow(oid);
  if (!s?.emailUser || !s?.emailPass) return null;
  const provider = (s.emailProvider || "").trim().toLowerCase();
  const preset = IMAP_PROVIDERS[provider];
  if (preset) return { ...preset, user: s.emailUser, pass: s.emailPass, propria: false };
  if (provider === "smtp" && s.emailImapHost) return { host: s.emailImapHost.trim(), port: s.emailImapPort ?? 993, user: s.emailUser, pass: s.emailPass, propria: true };
  return null;
}

// Indica se a caixa de entrada pode ser lida (credenciais salvas e um servidor IMAP conhecido).
export async function isInboxConfiguredForOwner(oid: number): Promise<boolean> {
  return !!(await contaImap(oid));
}

// Extrai o máximo de detalhe possível de um erro do imapflow — a lib costuma
// jogar tudo dentro de campos extras (response/responseText/responseStatus)
// em vez do .message, que às vezes vem genérico como "Command failed".
function extractImapDetail(err: unknown): string {
  const anyErr = err as { message?: string; response?: string; responseText?: string; responseStatus?: string; authenticationFailed?: boolean } | null;
  const parts = [anyErr?.message, anyErr?.response, anyErr?.responseText, anyErr?.responseStatus].filter(Boolean);
  return parts.join(" | ") || String(err);
}

// Traduz erros comuns de IMAP para mensagens claras em PT-BR (mesmo espírito do friendlySmtpError em lib/email.ts).
function friendlyImapError(err: unknown): Error {
  const detail = extractImapDetail(err);
  const low = detail.toLowerCase();
  const anyErr = err as { authenticationFailed?: boolean; code?: string } | null;

  if (low.includes("basic authentication is disabled") || low.includes("authenticate.disabled")) {
    return new Error(
      "A Microsoft desativou o login por senha (IMAP básico) para essa conta Outlook/Hotmail — mudança global da Microsoft. " +
        "Não há 'senha de app' que resolva isso para Outlook pessoal no momento; a leitura de caixa de entrada por aqui funciona com Gmail ou Yahoo (com senha de app). " +
        "Se for Microsoft 365 empresarial, o administrador pode reativar o IMAP autenticado no painel da Microsoft.",
    );
  }
  if (
    anyErr?.authenticationFailed ||
    low.includes("invalid credentials") ||
    low.includes("authenticationfailed") ||
    low.includes("login failed") ||
    low.includes("auth") ||
    low.includes("[authenticationfailed]")
  ) {
    return new Error(
      "Login IMAP recusado. Confira o e-mail e a senha — se a conta tiver verificação em duas etapas (2FA), gere uma 'senha de app' específica, a senha normal da conta não funciona.",
    );
  }
  if (low.includes("imap access") || low.includes("imap is not enabled") || (low.includes("imap") && low.includes("disabled"))) {
    return new Error("O acesso IMAP parece estar desativado nessa conta. Ative o IMAP nas configurações de segurança do provedor de e-mail e tente de novo.");
  }
  if (low.includes("timeout") || low.includes("econnrefused") || low.includes("enotfound") || anyErr?.code === "ETIMEDOUT") {
    return new Error("Não foi possível conectar ao servidor de e-mail. Tente novamente em instantes.");
  }
  // Fallback: não some com o detalhe — "Command failed" sozinho não ajuda ninguém.
  return new Error(`Falha ao acessar a caixa de entrada (${detail}).`);
}

async function openClient(oid: number): Promise<{ client: ImapFlow; account: string; gmail: boolean }> {
  const c = await contaImap(oid);
  if (!c) {
    throw new Error(
      "Caixa de entrada não configurada. Salve um e-mail Gmail, Yahoo ou o do domínio da empresa (com o servidor IMAP) em Configurações > Integração de E-mail.",
    );
  }
  if (c.propria) await conferirServidorDeEmail(c.host, c.port, "imap");
  const client = new ImapFlow({
    host: c.host,
    port: c.port,
    secure: c.port === 993,
    auth: { user: c.user, pass: c.pass },
    logger: false,
  });
  // CRÍTICO: ImapFlow é um EventEmitter. Sem um listener de 'error', qualquer
  // problema de socket (ex.: ECONNRESET por instabilidade de rede/servidor,
  // podendo acontecer bem depois da resposta HTTP já ter sido enviada) vira um
  // "Unhandled 'error' event" que o Node relança como exceção e DERRUBA O
  // PROCESSO INTEIRO — não só a Caixa de Entrada, o app inteiro para de responder.
  client.on("error", (err) => {
    console.error("[inbox] Erro de conexão IMAP (capturado, servidor segue no ar):", err instanceof Error ? err.message : err);
  });
  try {
    await client.connect();
  } catch (err) {
    // O erro traduzido (friendlyImapError) substitui a mensagem original — loga o
    // erro CRU aqui antes de perdê-lo, é o que realmente mostra o motivo técnico.
    console.error("[inbox] Erro bruto de conexão/login IMAP:", err);
    // Quando connect()/login falha, o cliente pode deixar um socket pendurado
    // tentando reconectar/repetir sozinho em segundo plano. Força o fechamento.
    try {
      client.close();
    } catch {
      /* já estava fechado — ignora */
    }
    throw friendlyImapError(err);
  }
  // O Gmail tem a busca dele (X-GM-RAW) e guarda sozinho o que sai pelo SMTP.
  return { client, account: c.user, gmail: client.capabilities.has("X-GM-EXT-1") };
}

/** Abre a conta, roda `fn` e fecha (sempre), traduzindo os erros do IMAP. */
async function naConta<T>(oid: number, fn: (x: { client: ImapFlow; account: string; gmail: boolean; lista: ListaDePastas }) => Promise<T>): Promise<T> {
  const x = await openClient(oid);
  try {
    const lista = (await x.client.list()).map((m) => ({ path: m.path, specialUse: m.specialUse ?? null }));
    return await fn({ ...x, lista });
  } catch (err) {
    throw err instanceof ErroDoJoe ? err : friendlyImapError(err);
  } finally {
    await x.client.logout().catch(() => {});
  }
}

/** Erro já escrito para a pessoa (não passa pela tradução de erro do IMAP). */
class ErroDoJoe extends Error {}

type ListaDePastas = { path: string; specialUse: string | null }[];

/** O caminho da pasta; "Com estrela" sem a pasta do Gmail é a Caixa de entrada filtrada. */
function caminhoReal(pasta: Pasta, lista: ListaDePastas): { caminho: string; filtro?: { flagged: true } } {
  const caminho = caminhoDaPasta(pasta, lista);
  if (caminho) return { caminho };
  if (pasta === "starred") return { caminho: "INBOX", filtro: { flagged: true } };
  throw new ErroDoJoe(`Esse provedor de e-mail não tem a pasta ${NOME_DA_PASTA[pasta]}.`);
}

async function naPasta<T>(client: ImapFlow, caminho: string, fn: () => Promise<T>): Promise<T> {
  const lock = await client.getMailboxLock(caminho);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

// ── As pastas ────────────────────────────────────────────────────────────────

export async function pastasDaConta(oid: number): Promise<{ account: string; gmail: boolean; pastas: { chave: Pasta; nome: string; existe: boolean; nao_lidas: number | null }[] }> {
  return naConta(oid, async ({ client, account, gmail, lista }) => {
    const status = async (caminho: string) => ((await client.status(caminho, { unseen: true }).catch(() => null))?.unseen ?? null);
    const pastas = await Promise.all((["inbox", "starred", "sent", "drafts", "archive", "spam", "trash"] as Pasta[]).map(async (chave) => {
      const caminho = chave === "starred" ? "INBOX" : caminhoDaPasta(chave, lista);
      return { chave, nome: NOME_DA_PASTA[chave], existe: !!caminho, nao_lidas: chave === "inbox" || chave === "spam" ? (caminho ? await status(caminho) : null) : null };
    }));
    return { account, gmail, pastas };
  });
}

// ── A lista (a pasta, a busca e a paginação) ────────────────────────────────

export interface InboxMessageSummary {
  uid: number;
  pasta: Pasta;
  from: string;
  to: string;
  /** Os endereços (para saber se fui eu que mandei, na ficha do cliente). */
  de_email: string;
  para_email: string;
  subject: string;
  date: string | null;
  seen: boolean;
  flagged: boolean;
  anexo: boolean;
}

const nomeDe = (a?: { name?: string; address?: string }) => (a ? a.name || a.address || "Desconhecido" : "Desconhecido");

/** Tem anexo de verdade (não a foto da assinatura no meio do texto). */
function temAnexo(no?: MessageStructureObject): boolean {
  if (!no) return false;
  if (no.childNodes?.length) return no.childNodes.some(temAnexo);
  const nome = no.dispositionParameters?.filename || no.parameters?.name;
  return no.disposition === "attachment" || (!!nome && no.disposition !== "inline" && !String(no.type).startsWith("image/"));
}

async function resumos(client: ImapFlow, faixa: string | number[], pasta: Pasta, porUid: boolean): Promise<InboxMessageSummary[]> {
  const lista: InboxMessageSummary[] = [];
  const alvo = Array.isArray(faixa) ? faixa.join(",") : faixa;
  if (!alvo) return lista;
  for await (const msg of client.fetch(alvo, { envelope: true, flags: true, uid: true, bodyStructure: true }, { uid: porUid })) {
    lista.push({
      uid: msg.uid, pasta,
      from: nomeDe(msg.envelope?.from?.[0]), to: nomeDe(msg.envelope?.to?.[0]),
      de_email: (msg.envelope?.from?.[0]?.address ?? "").toLowerCase(), para_email: (msg.envelope?.to?.[0]?.address ?? "").toLowerCase(),
      subject: msg.envelope?.subject ?? "(sem assunto)",
      date: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : null,
      seen: msg.flags?.has("\\Seen") ?? false,
      flagged: msg.flags?.has("\\Flagged") ?? false,
      anexo: temAnexo(msg.bodyStructure),
    });
  }
  return lista;
}

const porData = (a: InboxMessageSummary, b: InboxMessageSummary) => (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0) || b.uid - a.uid;

/**
 * As mensagens de uma pasta, das mais novas para as mais antigas, uma página por vez.
 * Com busca (q): no servidor. A busca a partir da Caixa de entrada procura em toda a
 * caixa — no Gmail, em "Todos os e-mails"; nos outros, na Entrada, no Arquivo e nos Enviados.
 */
export async function listInboxMessages(
  oid: number,
  opc: { pasta?: Pasta; q?: string; pagina?: number } = {},
): Promise<{ account: string; gmail: boolean; pasta: Pasta; messages: InboxMessageSummary[]; mais: boolean; busca: boolean }> {
  const pasta = opc.pasta ?? "inbox", pagina = opc.pagina ?? 0, q = opc.q ?? "";
  return naConta(oid, async ({ client, account, gmail, lista }) => {
    const busca = criterioDeBusca(q, gmail);
    if (!busca) {
      const { caminho, filtro } = caminhoReal(pasta, lista);
      return naPasta(client, caminho, async () => {
        if (filtro) {
          const uids = ((await client.search(filtro, { uid: true })) || []) as number[];
          const pg = uidsDaPagina(uids, pagina);
          return { account, gmail, pasta, messages: (await resumos(client, pg.uids, pasta, true)).sort(porData), mais: pg.mais, busca: false };
        }
        const box = client.mailbox;
        const total = box && typeof box !== "boolean" ? box.exists : 0;
        const faixa = faixaDaPagina(total, pagina);
        if (!faixa) return { account, gmail, pasta, messages: [], mais: false, busca: false };
        const messages = (await resumos(client, `${faixa.inicio}:${faixa.fim}`, pasta, false)).sort(porData);
        return { account, gmail, pasta, messages, mais: faixa.mais, busca: false };
      });
    }
    const alvos = pasta === "inbox" ? emTodaACaixa(gmail, lista) : [{ pasta, ...caminhoReal(pasta, lista) }];
    const r = await buscarNasPastas(client, alvos, busca, pagina);
    return { account, gmail, pasta: alvos.length === 1 ? alvos[0]!.pasta : pasta, messages: r.messages, mais: r.mais, busca: true };
  });
}

type Alvo = { pasta: Pasta; caminho: string; filtro?: { flagged: true } };

/** "Toda a caixa": no Gmail, Todos os e-mails; nos outros, a Entrada, o Arquivo e os Enviados. */
function emTodaACaixa(gmail: boolean, lista: ListaDePastas): Alvo[] {
  const todos = gmail ? caminhoDaPasta("archive", lista) : null;
  if (todos) return [{ pasta: "archive", caminho: todos }];
  const vistos = new Set<string>();
  return (["inbox", "archive", "sent"] as Pasta[]).flatMap((p) => {
    const c = caminhoDaPasta(p, lista);
    if (!c || vistos.has(c)) return [];
    vistos.add(c);
    return [{ pasta: p, caminho: c }];
  });
}

/** A busca em uma ou várias pastas, juntando pela data e cortando a página. */
async function buscarNasPastas(client: ImapFlow, alvos: Alvo[], busca: CriterioDeBusca, pagina: number, limite = POR_PAGINA): Promise<{ messages: InboxMessageSummary[]; mais: boolean }> {
  const ate = (pagina + 1) * limite;
  let mais = false;
  const achadas: InboxMessageSummary[] = [];
  for (const a of alvos) {
    await naPasta(client, a.caminho, async () => {
      const uids = ((await client.search({ ...busca, ...(a.filtro ?? {}) }, { uid: true })) || []) as number[];
      if (alvos.length === 1) {
        const pg = uidsDaPagina(uids, pagina, limite);
        mais = pg.mais;
        achadas.push(...(await resumos(client, pg.uids, a.pasta, true)));
        return;
      }
      const novos = [...uids].sort((x, y) => y - x);
      if (novos.length > ate) mais = true;
      achadas.push(...(await resumos(client, novos.slice(0, ate), a.pasta, true)));
    });
  }
  achadas.sort(porData);
  if (alvos.length > 1 && achadas.length > ate) mais = true;
  return { messages: alvos.length === 1 ? achadas : achadas.slice(pagina * limite, ate), mais };
}

/** Tudo o que foi trocado com o contato (de, para ou em cópia), em toda a caixa, 10 por vez. */
export async function mensagensDoContato(oid: number, enderecos: string[], pagina = 0): Promise<{ account: string; messages: InboxMessageSummary[]; mais: boolean }> {
  return naConta(oid, async ({ client, account, gmail, lista }) => {
    const busca = criterioDoContato(enderecos, gmail);
    if (!busca) return { account, messages: [], mais: false };
    const r = await buscarNasPastas(client, emTodaACaixa(gmail, lista), busca, pagina, 10);
    return { account: account.toLowerCase(), ...r };
  });
}

// ── Uma mensagem ─────────────────────────────────────────────────────────────

export interface InboxMessageDetail {
  uid: number;
  pasta: Pasta;
  subject: string;
  from: string;
  de: string[];
  to: string[];
  cc: string[];
  bcc: string[];
  reply_to: string[];
  date: string | null;
  text: string | null;
  html: string | null;
  flagged: boolean;
  rascunho: boolean;
  message_id: string | null;
  in_reply_to: string | null;
  references: string[];
  anexos: { n: number; nome: string; tipo: string; tamanho: number; abre: boolean }[];
  conta: string;
}

/** "Nome" <endereço> de cada um (o nome entre aspas, para a vírgula de um nome não partir o endereço). */
function enderecos(x?: AddressObject | AddressObject[]): string[] {
  const lista = Array.isArray(x) ? x : x ? [x] : [];
  return lista.flatMap((o) => o.value).filter((v) => v.address).map((v) => (v.name ? `"${v.name.replace(/["\\]/g, "")}" <${v.address}>` : v.address!));
}

async function baixar(client: ImapFlow, uid: number) {
  const { content } = await client.download(String(uid), undefined, { uid: true });
  return simpleParser(content);
}

// Baixa e faz o parse de UMA mensagem (corpo completo) e marca como lida (o rascunho, não).
export async function getInboxMessage(oid: number, uid: number, pasta: Pasta = "inbox"): Promise<InboxMessageDetail> {
  return naConta(oid, async ({ client, account, lista }) => {
    const { caminho } = caminhoReal(pasta, lista);
    return naPasta(client, caminho, async () => {
      const parsed = await baixar(client, uid);
      const meta = await client.fetchOne(String(uid), { flags: true }, { uid: true }).catch(() => null);
      const flags = meta && typeof meta !== "boolean" ? meta.flags : undefined;
      const rascunho = pasta === "drafts" || !!flags?.has("\\Draft");
      if (!rascunho) await client.messageFlagsAdd({ uid: String(uid) }, ["\\Seen"], { uid: true }).catch(() => {});
      const refs = Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [];
      return {
        uid, pasta,
        subject: parsed.subject ?? "(sem assunto)",
        from: parsed.from?.text ?? "Desconhecido",
        de: enderecos(parsed.from), to: enderecos(parsed.to), cc: enderecos(parsed.cc), bcc: enderecos(parsed.bcc), reply_to: enderecos(parsed.replyTo),
        date: parsed.date ? parsed.date.toISOString() : null,
        text: parsed.text ?? null,
        html: typeof parsed.html === "string" ? parsed.html : null,
        flagged: !!flags?.has("\\Flagged"),
        rascunho,
        message_id: parsed.messageId ?? null,
        in_reply_to: typeof parsed.inReplyTo === "string" ? parsed.inReplyTo : null,
        references: refs,
        // As fotos do meio do texto (cid:) já vêm dentro do HTML; aqui, só os anexos de verdade.
        anexos: parsed.attachments.map((a, n) => ({ a, n })).filter(({ a }) => !a.related).map(({ a, n }) => ({
          n, nome: nomeDeArquivo(a.filename), tipo: a.contentType || "application/octet-stream", tamanho: a.size ?? a.content.length,
          abre: comoEntregar(a.contentType).disposicao === "inline",
        })),
        conta: account,
      };
    });
  });
}

/** Um anexo de uma mensagem (pela posição), para abrir ou baixar. */
export async function anexoDaMensagem(oid: number, uid: number, pasta: Pasta, n: number): Promise<{ nome: string; tipo: string; conteudo: Buffer }> {
  return naConta(oid, async ({ client, lista }) => naPasta(client, caminhoReal(pasta, lista).caminho, async () => {
    const a = (await baixar(client, uid)).attachments[n];
    if (!a || a.related) throw new ErroDoJoe("Esse anexo não está mais na mensagem.");
    return { nome: nomeDeArquivo(a.filename), tipo: a.contentType || "application/octet-stream", conteudo: a.content };
  }));
}

/** Os anexos de outra mensagem que vão junto (o Encaminhar e o rascunho reaberto). */
export async function anexosParaReenviar(oid: number, uid: number, pasta: Pasta, indices: number[]): Promise<AnexoParaEnviar[]> {
  return naConta(oid, async ({ client, lista }) => naPasta(client, caminhoReal(pasta, lista).caminho, async () => {
    const todos = (await baixar(client, uid)).attachments;
    return indices.map((n) => todos[n]).filter((a): a is NonNullable<typeof a> => !!a && !a.related)
      .map((a) => ({ filename: nomeDeArquivo(a.filename), content: a.content, contentType: a.contentType || "application/octet-stream" }));
  }));
}

// ── Guardar e apagar ─────────────────────────────────────────────────────────

/** Guarda uma mensagem montada numa pasta (a cópia em Enviados, o rascunho) e devolve o UID novo, quando o servidor diz. */
/** O e-mail enviado, achado pelo Message-ID em Enviados (ou em Todos os e-mails): o "Escrever follow-up" do lembrete. */
export async function acharEnviado(oid: number, messageId: string): Promise<{ uid: number; pasta: Pasta } | null> {
  return naConta(oid, async ({ client, lista }) => {
    for (const pasta of ["sent", "archive"] as Pasta[]) {
      const caminho = caminhoDaPasta(pasta, lista);
      if (!caminho) continue;
      const uid = await naPasta(client, caminho, async () => {
        const r = await client.search({ header: { "message-id": messageId } }, { uid: true });
        return Array.isArray(r) && r.length ? r[r.length - 1] : null;
      });
      if (uid) return { uid, pasta };
    }
    return null;
  });
}

export async function guardarNaPasta(oid: number, pasta: "sent" | "drafts", raw: Buffer, flags: string[]): Promise<number | null> {
  return naConta(oid, async ({ client, lista }) => {
    const caminho = caminhoDaPasta(pasta, lista);
    if (!caminho) throw new ErroDoJoe(`Esse provedor de e-mail não tem a pasta ${NOME_DA_PASTA[pasta]}.`);
    const r = await client.append(caminho, raw, flags);
    return r && typeof r === "object" && typeof r.uid === "number" ? r.uid : null;
  });
}

/** Apaga de vez (o rascunho substituído ou enviado). */
export async function apagarDeVez(oid: number, pasta: Pasta, uid: number): Promise<void> {
  await naConta(oid, async ({ client, lista }) => naPasta(client, caminhoReal(pasta, lista).caminho, async () => {
    await client.messageDelete({ uid: String(uid) }, { uid: true });
  }));
}

// ── Lida, estrela, arquivar, excluir ─────────────────────────────────────────

export async function marcarMensagem(oid: number, uid: number, pasta: Pasta, o: { seen?: boolean; flagged?: boolean }): Promise<void> {
  await naConta(oid, async ({ client, lista }) => naPasta(client, caminhoReal(pasta, lista).caminho, async () => {
    const q = { uid: String(uid) }, u = { uid: true } as const;
    if (o.seen === true) await client.messageFlagsAdd(q, ["\\Seen"], u);
    if (o.seen === false) await client.messageFlagsRemove(q, ["\\Seen"], u);
    if (o.flagged === true) await client.messageFlagsAdd(q, ["\\Flagged"], u);
    if (o.flagged === false) await client.messageFlagsRemove(q, ["\\Flagged"], u);
  }));
}

// Arquiva (tira da Caixa de Entrada, mantendo a mensagem em "Todos os e-mails"/Arquivo).
export async function archiveMessage(oid: number, uid: number, pasta: Pasta = "inbox"): Promise<void> {
  await naConta(oid, async ({ client, lista }) => {
    // Gmail não tem uma pasta "\\Archive" de verdade — arquivar lá é manter em "\\All"
    // (Todos os e-mails) e só tirar da Inbox. Outlook/Yahoo geralmente têm "\\Archive".
    const dest = caminhoDaPasta("archive", lista);
    if (!dest) throw new ErroDoJoe("Esse provedor de e-mail não expõe uma pasta de arquivo compatível — tente excluir em vez de arquivar.");
    const { caminho } = caminhoReal(pasta, lista);
    if (caminho === dest) throw new ErroDoJoe("Esse e-mail já está arquivado.");
    await naPasta(client, caminho, () => client.messageMove({ uid: String(uid) }, dest, { uid: true }));
  });
}

// Exclui: vai para a Lixeira (de lá, e dos Rascunhos, sai de vez). No Gmail, só
// marcar como apagado arquivaria em vez de jogar fora — por isso o "mover".
export async function deleteMessage(oid: number, uid: number, pasta: Pasta = "inbox"): Promise<void> {
  await naConta(oid, async ({ client, lista }) => {
    const { caminho } = caminhoReal(pasta, lista);
    const lixeira = caminhoDaPasta("trash", lista);
    await naPasta(client, caminho, async () => {
      if (lixeira && caminho !== lixeira && pasta !== "drafts") await client.messageMove({ uid: String(uid) }, lixeira, { uid: true });
      else await client.messageDelete({ uid: String(uid) }, { uid: true });
    });
  });
}
