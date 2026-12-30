// ─────────────────────────────────────────────────────────────────────────────
// O WhatsApp pela API oficial da Meta (Cloud API) — o banco e a Meta
// (as regras em whatsapp-oficial-regras.ts).
//
// Com a oficial ligada, TODO envio do JOE daquela empresa sai por aqui (o funil,
// a Caixa de Entrada, o JOE AI, os lembretes): lib/whatsapp.ts pergunta
// oficialAtiva(empresa) antes de usar a sessão do QR. Qualquer processo manda
// (é só HTTP para a Meta) — não precisa do processo dono do WhatsApp.
//
// O que chega vem pelo aviso (webhook) que a Meta manda ao endereço da empresa
// (/api/webhooks/whatsapp/<chave>), assinado com a chave secreta do app dela.
// Cada mensagem é guardada (whatsapp_mensagens, a Caixa de Entrada) e entregue
// ao funil pelo mesmo caminho das mensagens do QR.
// ─────────────────────────────────────────────────────────────────────────────
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, pool, whatsappOficialTable, whatsappMensagensTable, settingsTable, auditLogsTable, type WhatsappOficial } from "@workspace/db";
import { logger } from "./logger";
import {
  GRAPH_VERSAO_PADRAO, assinaturaConfere, corpoDeBotoes, corpoDeDigitando, corpoDeMidia, corpoDeModelo, corpoDeTexto, dentroDaJanela, desafioDaVerificacao,
  formasDoTelefone, lerAviso, lerCredenciais, lerModelos, mensagemDoErroDaMeta, novaChaveDoAviso, novoTokenDeVerificacao, serveDeAbertura,
  telefoneCanonico, telefoneParaEnvio, variaveisDaAbertura, type Modelo,
  lerNovoModelo, configDoEmbedded,
} from "./whatsapp-oficial-regras";

const PRAZO_MS = 20_000;

export class ErroDaMeta extends Error {
  status: number;
  codigo: number;
  constructor(status: number, codigo: number, mensagem: string) { super(mensagem); this.status = status; this.codigo = codigo; }
}

/** O endereço da Graph API (WHATSAPP_GRAPH_URL só para testes) e a versão (WHATSAPP_GRAPH_VERSAO, padrão v23.0). */
function baseDaMeta(): string {
  const url = (process.env.WHATSAPP_GRAPH_URL?.trim() || "https://graph.facebook.com").replace(/\/+$/, "");
  const versao = process.env.WHATSAPP_GRAPH_VERSAO?.trim() || GRAPH_VERSAO_PADRAO;
  return `${url}/${versao}`;
}

async function meta<T>(metodo: "GET" | "POST", caminho: string, token: string, corpo?: unknown, form?: FormData): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${baseDaMeta()}${caminho}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: form ?? (corpo === undefined ? undefined : JSON.stringify(corpo)),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch {
    throw new ErroDaMeta(502, 0, "Não consegui falar com a Meta agora. Tente de novo em instantes.");
  }
  let j: Record<string, any> | null = null;
  try { j = await r.json() as Record<string, any>; } catch { /* corpo vazio */ }
  if (!r.ok || j?.error) {
    const e = (j?.error ?? {}) as Record<string, any>;
    const codigo = Number(e.code ?? 0);
    throw new ErroDaMeta(r.status >= 400 ? r.status : 502, codigo, mensagemDoErroDaMeta(codigo, String(e.error_user_msg ?? e.message ?? "")));
  }
  return (j ?? {}) as T;
}

// ── As empresas com a oficial ligada (por processo, relido a cada minuto) ────
type Ativa = { empresa: number; phoneNumberId: string; token: string; modeloNome: string | null; modeloIdioma: string | null; modeloVariaveis: number };
const ativas = new Map<number, Ativa>();

export async function carregarOficiais(): Promise<void> {
  const linhas = await db.select().from(whatsappOficialTable).where(eq(whatsappOficialTable.ativo, true));
  ativas.clear();
  for (const l of linhas) {
    if (!l.phoneNumberId || !l.token) continue;
    ativas.set(l.empresaId, { empresa: l.empresaId, phoneNumberId: l.phoneNumberId, token: l.token, modeloNome: l.modeloNome, modeloIdioma: l.modeloIdioma, modeloVariaveis: l.modeloVariaveis });
  }
}
let relogio: NodeJS.Timeout | null = null;
export function iniciarOficiais(): void {
  if (relogio) return;
  carregarOficiais().catch((err) => logger.warn({ msg: (err as Error)?.message }, "[whatsapp oficial] não consegui ler as empresas com a API oficial"));
  relogio = setInterval(() => { carregarOficiais().catch(() => undefined); }, 60_000);
  relogio.unref?.();
}
/** A empresa manda pela API oficial? (síncrono: a pergunta que lib/whatsapp.ts faz a cada envio) */
export function oficialAtiva(empresa: number): boolean { return ativas.has(empresa); }

// ── O que lib/whatsapp.ts entrega para cá (sem importar de volta) ────────────
type Entregar = (empresa: number, telefone: string, texto: string, nome?: string) => void;
let entregarTexto: Entregar | null = null;
// O aviso no celular (lib/push.ts) de cada mensagem nova recebida, texto ou mídia.
type AvisarEntrada = (empresa: number, telefone: string, texto: string, tipo: string, nome: string | null) => void;
let avisarEntrada: AvisarEntrada | null = null;
export function aoReceberEntrada(f: AvisarEntrada): void { avisarEntrada = f; }
let paraOggOpus: ((b: Buffer) => Promise<Buffer>) | null = null;
export function ligarOficial(o: { entregar: Entregar; paraOggOpus: (b: Buffer) => Promise<Buffer> }): void {
  entregarTexto = o.entregar;
  paraOggOpus = o.paraOggOpus;
}

function exigirAtiva(empresa: number): Ativa {
  const a = ativas.get(empresa);
  if (!a) throw new ErroDaMeta(409, 0, "A API oficial do WhatsApp não está ligada nesta empresa.");
  return a;
}

// ── Enviar ──────────────────────────────────────────────────────────────────
async function ultimaEntrada(empresa: number, telefone: string): Promise<{ em: Date; wamid: string | null; nome: string | null } | null> {
  const [l] = await db.select({ em: whatsappMensagensTable.criadoEm, wamid: whatsappMensagensTable.wamid, nome: whatsappMensagensTable.nome })
    .from(whatsappMensagensTable)
    .where(and(eq(whatsappMensagensTable.ownerId, empresa), eq(whatsappMensagensTable.direcao, "entrada"), inArray(whatsappMensagensTable.telefone, formasDoTelefone(telefone))))
    .orderBy(desc(whatsappMensagensTable.criadoEm)).limit(1);
  return l ?? null;
}

/** O nome do lead com esse telefone (para a variável do modelo de abertura). */
async function nomeDoLead(empresa: number, telefone: string): Promise<string | null> {
  const formas = formasDoTelefone(telefone).map((f) => (f.startsWith("55") && f.length > 11 ? f.slice(2) : f));
  const { rows } = await pool.query(
    `SELECT nome FROM leads WHERE owner_id = $1 AND (CASE WHEN length(regexp_replace(coalesce(telefone, ''), '\\D', '', 'g')) > 11
       AND left(regexp_replace(coalesce(telefone, ''), '\\D', '', 'g'), 2) = '55' THEN substr(regexp_replace(coalesce(telefone, ''), '\\D', '', 'g'), 3)
       ELSE regexp_replace(coalesce(telefone, ''), '\\D', '', 'g') END) = ANY($2) ORDER BY id DESC LIMIT 1`,
    [empresa, formas],
  ).catch(() => ({ rows: [] as { nome: string }[] }));
  return (rows[0] as { nome?: string } | undefined)?.nome ?? null;
}

async function guardarSaida(empresa: number, para: string, tipo: string, texto: string, wamid: string | null, erro: string | null): Promise<void> {
  await db.insert(whatsappMensagensTable).values({
    ownerId: empresa, telefone: telefoneCanonico(para), direcao: "saida", tipo, texto: texto.slice(0, 4096), wamid, status: erro ? "falhou" : "enviada", erro, lida: true,
  }).onConflictDoNothing().catch((err) => logger.warn({ msg: (err as Error)?.message }, "[whatsapp oficial] não guardei a mensagem enviada"));
}

async function enviar(empresa: number, para: string, corpo: object, guardar: { tipo: string; texto: string }): Promise<string> {
  const a = exigirAtiva(empresa);
  try {
    const r = await meta<{ messages?: { id?: string }[] }>("POST", `/${a.phoneNumberId}/messages`, a.token, corpo);
    const wamid = r.messages?.[0]?.id ?? null;
    await guardarSaida(empresa, para, guardar.tipo, guardar.texto, wamid, null);
    return wamid ?? "";
  } catch (err) {
    await guardarSaida(empresa, para, guardar.tipo, guardar.texto, null, (err as Error)?.message ?? "falhou");
    throw err;
  }
}

/** Fora da janela de 24 h: o modelo de abertura no lugar do texto (a conversa segue quando a pessoa responder). */
async function enviarAbertura(empresa: number, para: string, nomeDoPerfil: string | null, original: string): Promise<string> {
  const a = exigirAtiva(empresa);
  if (!a.modeloNome || !a.modeloIdioma) {
    const motivo = "Fora da janela de 24 h a Meta só deixa mandar um modelo aprovado. Escolha o modelo de abertura em WhatsApp › API oficial.";
    // A tentativa fica na conversa, como não enviada: quem abre a Caixa de Entrada entende o que houve.
    await guardarSaida(empresa, para, "texto", original, null, motivo);
    throw new ErroDaMeta(409, 131047, motivo);
  }
  const nome = a.modeloVariaveis ? (await nomeDoLead(empresa, para)) ?? nomeDoPerfil : null;
  const variaveis = variaveisDaAbertura(a.modeloVariaveis, nome);
  return enviar(empresa, para, corpoDeModelo(para, a.modeloNome, a.modeloIdioma, variaveis), {
    tipo: "modelo", texto: `Modelo de abertura "${a.modeloNome}" (fora das 24 h, no lugar de: ${original.slice(0, 280)})`,
  });
}

/** Dá para mandar texto livre agora para esse número? Só dentro da janela de 24 h da última mensagem dele. */
export async function textoLivreAgora(empresa: number, destino: string): Promise<boolean> {
  const ult = await ultimaEntrada(empresa, telefoneParaEnvio(destino));
  return dentroDaJanela(ult?.em, new Date());
}

export async function enviarTexto(empresa: number, destino: string, texto: string): Promise<string> {
  const para = telefoneParaEnvio(destino);
  const ult = await ultimaEntrada(empresa, para);
  if (!dentroDaJanela(ult?.em, new Date())) return enviarAbertura(empresa, para, ult?.nome ?? null, texto);
  return enviar(empresa, para, corpoDeTexto(para, texto), { tipo: "texto", texto });
}

export async function enviarBotoes(empresa: number, destino: string, textoBase: string, opcoes: { id: string; label: string }[], textoCompleto: string): Promise<string> {
  const para = telefoneParaEnvio(destino);
  const ult = await ultimaEntrada(empresa, para);
  if (!dentroDaJanela(ult?.em, new Date())) return enviarAbertura(empresa, para, ult?.nome ?? null, textoCompleto);
  const corpo = corpoDeBotoes(para, textoBase, opcoes);
  if (!corpo) return enviar(empresa, para, corpoDeTexto(para, textoCompleto), { tipo: "texto", texto: textoCompleto });
  return enviar(empresa, para, corpo, { tipo: "botoes", texto: textoCompleto });
}

const AUDIO_ACEITO = /^audio\/(ogg|mpeg|mp4|aac|amr)/i;
async function subirMidia(a: Ativa, buffer: Buffer, mime: string, arquivo: string): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mime }), arquivo);
  const r = await meta<{ id?: string }>("POST", `/${a.phoneNumberId}/media`, a.token, undefined, form);
  if (!r.id) throw new ErroDaMeta(502, 0, "A Meta não devolveu o arquivo enviado.");
  return r.id;
}

export async function enviarAudio(empresa: number, destino: string, audio: Buffer, mimetype?: string): Promise<string> {
  const a = exigirAtiva(empresa);
  const para = telefoneParaEnvio(destino);
  const ult = await ultimaEntrada(empresa, para);
  if (!dentroDaJanela(ult?.em, new Date())) return enviarAbertura(empresa, para, ult?.nome ?? null, "🎤 Áudio");
  // O que o navegador grava (webm) a Meta não aceita: vai como OGG/Opus, a nota de voz do WhatsApp.
  let buffer = audio, mime = String(mimetype ?? "").split(";")[0]!.trim();
  if (!AUDIO_ACEITO.test(mime) || /webm/i.test(String(mimetype))) {
    if (!paraOggOpus) throw new ErroDaMeta(500, 0, "Não consigo converter o áudio agora.");
    buffer = await paraOggOpus(audio);
    mime = "audio/ogg";
  }
  const id = await subirMidia(a, buffer, mime === "audio/ogg" ? "audio/ogg" : mime, mime === "audio/ogg" ? "audio.ogg" : "audio");
  return enviar(empresa, para, corpoDeMidia(para, "audio", id), { tipo: "audio", texto: "🎤 Áudio" });
}

export async function enviarImagem(empresa: number, destino: string, caminho: string, legenda?: string): Promise<string> {
  const a = exigirAtiva(empresa);
  const para = telefoneParaEnvio(destino);
  const ult = await ultimaEntrada(empresa, para);
  if (!dentroDaJanela(ult?.em, new Date())) return enviarAbertura(empresa, para, ult?.nome ?? null, legenda ?? "📷 Imagem");
  const buffer = await readFile(caminho);
  const ext = path.extname(caminho).toLowerCase();
  const mime = ext === ".png" ? "image/png" : "image/jpeg";
  const id = await subirMidia(a, buffer, mime, `imagem${ext || ".jpg"}`);
  return enviar(empresa, para, corpoDeMidia(para, "image", id, legenda), { tipo: "imagem", texto: legenda ? `📷 ${legenda}` : "📷 Imagem" });
}

/** "Digitando…" na conversa (só dentro da janela, sobre a última mensagem da pessoa). Falhar não atrapalha nada. */
export async function digitando(empresa: number, destino: string): Promise<void> {
  const a = ativas.get(empresa);
  if (!a) return;
  const ult = await ultimaEntrada(empresa, telefoneParaEnvio(destino)).catch(() => null);
  if (!ult?.wamid || !dentroDaJanela(ult.em, new Date())) return;
  await meta("POST", `/${a.phoneNumberId}/messages`, a.token, corpoDeDigitando(ult.wamid)).catch(() => undefined);
}

// ── A Caixa de Entrada ──────────────────────────────────────────────────────
export type ConversaOficial = { jid: string; name: string; isGroup: boolean; lastMessage: string; lastTs: number; unread: number; avatar: string };
export async function conversas(empresa: number): Promise<ConversaOficial[]> {
  const { rows } = await pool.query(
    `SELECT telefone, max(criado_em) AS ultima, count(*) FILTER (WHERE direcao = 'entrada' AND NOT lida)::int AS nao_lidas,
       (array_agg(texto ORDER BY criado_em DESC))[1] AS texto,
       (array_agg(nome ORDER BY criado_em DESC) FILTER (WHERE nome IS NOT NULL))[1] AS nome
     FROM whatsapp_mensagens WHERE owner_id = $1 GROUP BY telefone ORDER BY ultima DESC LIMIT 300`,
    [empresa],
  );
  return (rows as { telefone: string; ultima: Date; nao_lidas: number; texto: string; nome: string | null }[]).map((r) => ({
    jid: `${r.telefone}@s.whatsapp.net`, name: r.nome || `+${r.telefone}`, isGroup: false, lastMessage: r.texto ?? "",
    lastTs: new Date(r.ultima).getTime(), unread: Number(r.nao_lidas) || 0, avatar: "",
  }));
}
export async function mensagensDaConversa(empresa: number, jid: string): Promise<{ id: string; fromMe: boolean; text: string; ts: number }[]> {
  const formas = formasDoTelefone(String(jid).replace(/@.*$/, ""));
  const linhas = await db.select().from(whatsappMensagensTable)
    .where(and(eq(whatsappMensagensTable.ownerId, empresa), inArray(whatsappMensagensTable.telefone, formas)))
    .orderBy(desc(whatsappMensagensTable.criadoEm)).limit(300);
  return linhas.reverse().map((m) => ({
    id: String(m.id), fromMe: m.direcao === "saida",
    text: m.status === "falhou" && m.erro ? `${m.texto}\n⚠ Não foi: ${m.erro}` : m.texto,
    ts: new Date(m.criadoEm).getTime(),
  }));
}
export async function marcarConversaLida(empresa: number, jid: string): Promise<void> {
  const formas = formasDoTelefone(String(jid).replace(/@.*$/, ""));
  await db.update(whatsappMensagensTable).set({ lida: true })
    .where(and(eq(whatsappMensagensTable.ownerId, empresa), inArray(whatsappMensagensTable.telefone, formas), eq(whatsappMensagensTable.direcao, "entrada"), eq(whatsappMensagensTable.lida, false)));
}

// ── O aviso da Meta (webhook) ───────────────────────────────────────────────
const ORDEM_DO_STATUS: Record<string, number> = { enviada: 1, entregue: 2, lida: 3, falhou: 9 };

export async function verificarEndereco(chave: string, q: Record<string, unknown>): Promise<string | null> {
  const [cfg] = await db.select({ verifyToken: whatsappOficialTable.verifyToken }).from(whatsappOficialTable).where(eq(whatsappOficialTable.chave, chave)).limit(1);
  if (!cfg) return null;
  return desafioDaVerificacao(q, cfg.verifyToken);
}

export async function receberAvisoOficial(chave: string, corpoCru: Buffer | undefined, assinatura: unknown, corpo: unknown): Promise<{ status: number; efeito: string }> {
  const [cfg] = await db.select().from(whatsappOficialTable).where(eq(whatsappOficialTable.chave, chave)).limit(1);
  if (!cfg) return { status: 404, efeito: "endereço desconhecido" };
  if (!assinaturaConfere(corpoCru, assinatura, cfg.appSecret)) return { status: 401, efeito: "assinatura inválida" };
  let novas = 0, situacoes = 0;
  for (const av of lerAviso(corpo)) {
    // Outro número do mesmo app: não é desta empresa.
    if (cfg.phoneNumberId && av.phoneNumberId && av.phoneNumberId !== cfg.phoneNumberId) continue;
    for (const e of av.entradas) {
      const ins = await db.insert(whatsappMensagensTable).values({
        ownerId: cfg.empresaId, telefone: e.telefone, nome: e.nome, direcao: "entrada", tipo: e.tipo, texto: e.texto, wamid: e.wamid, status: "recebida", lida: false, criadoEm: e.em,
      }).onConflictDoNothing().returning({ id: whatsappMensagensTable.id });
      if (!ins.length) continue; // o aviso repetido (a Meta entrega "pelo menos uma vez")
      novas++;
      if (cfg.ativo && avisarEntrada) {
        try { avisarEntrada(cfg.empresaId, e.telefone, e.texto ?? "", e.tipo, e.nome ?? null); } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[whatsapp oficial] o aviso no celular falhou"); }
      }
      if (cfg.ativo && entregarTexto && (e.tipo === "texto" || e.tipo === "botao") && e.texto) {
        try { entregarTexto(cfg.empresaId, e.telefone, e.texto, e.nome ?? undefined); } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[whatsapp oficial] o funil não aceitou a mensagem"); }
      }
    }
    for (const s of av.situacoes) {
      situacoes++;
      await pool.query(
        `UPDATE whatsapp_mensagens SET status = $3, erro = $4 WHERE owner_id = $1 AND wamid = $2
           AND (CASE status WHEN 'falhou' THEN 9 WHEN 'lida' THEN 3 WHEN 'entregue' THEN 2 WHEN 'enviada' THEN 1 ELSE 0 END) < $5`,
        [cfg.empresaId, s.wamid, s.status, s.erro, ORDEM_DO_STATUS[s.status] ?? 0],
      );
    }
  }
  await db.update(whatsappOficialTable).set({ ultimoAvisoEm: new Date() }).where(eq(whatsappOficialTable.id, cfg.id));
  return { status: 200, efeito: `${novas} nova(s), ${situacoes} situação(ões)` };
}

// ── Configurar (a tela: WhatsApp › API oficial) ─────────────────────────────
async function linhaDaEmpresa(empresa: number): Promise<WhatsappOficial | null> {
  const [l] = await db.select().from(whatsappOficialTable).where(eq(whatsappOficialTable.empresaId, empresa)).limit(1);
  return l ?? null;
}

/**
 * A linha da empresa, criada no primeiro acesso: a chave do endereço e o token
 * de verificação já existem antes das credenciais (dá para configurar o aviso
 * no app da Meta em qualquer ordem). Quem já tinha colado o token e o ID do
 * número na tela antiga (settings) os encontra aqui.
 */
async function garantirLinha(empresa: number): Promise<WhatsappOficial> {
  const atual = await linhaDaEmpresa(empresa);
  if (atual) return atual;
  const [st] = await db.select({ token: settingsTable.wppToken, phoneId: settingsTable.wppPhoneId }).from(settingsTable).where(eq(settingsTable.ownerId, empresa)).limit(1);
  await db.insert(whatsappOficialTable).values({
    empresaId: empresa, chave: novaChaveDoAviso(), verifyToken: novoTokenDeVerificacao(),
    phoneNumberId: st?.phoneId?.replace(/\D/g, "") || null, token: st?.token || null,
  }).onConflictDoNothing();
  return (await linhaDaEmpresa(empresa))!;
}

export type StatusOficial = {
  ativo: boolean; phone_number_id: string | null; waba_id: string | null; tem_token: boolean; tem_segredo: boolean;
  numero: string | null; nome: string | null; qualidade: string | null; ativado_em: string | null; ultimo_aviso_em: string | null;
  aviso: { url: string; verify_token: string | null; tem_verify_token: boolean };
  modelo: { nome: string; idioma: string; variaveis: number } | null;
  modelos: (Modelo & { serve: boolean })[];
};

/** "••••" e os 4 últimos: o bastante para conferir, nada para usar. */
export function mascaraDoToken(t: string | null | undefined): string | null {
  return t ? `••••${t.slice(-4)}` : null;
}
/** O token de verificação inteiro, para a gestão copiar no painel da Meta (fica na auditoria). */
export async function tokenDeVerificacao(empresa: number, operador: string): Promise<string | null> {
  const l = await garantirLinha(empresa);
  await auditar(empresa, operador, "WHATSAPP_OFICIAL_TOKEN_COPIADO", "O token de verificação do aviso da API oficial foi copiado.");
  return l.verifyToken ?? null;
}

function statusDe(l: WhatsappOficial, base: string, modelos: Modelo[]): StatusOficial {
  return {
    ativo: l.ativo, phone_number_id: l.phoneNumberId, waba_id: l.wabaId, tem_token: !!l.token, tem_segredo: !!l.appSecret,
    numero: l.numero, nome: l.nome, qualidade: l.qualidade,
    ativado_em: l.ativadoEm ? l.ativadoEm.toISOString() : null, ultimo_aviso_em: l.ultimoAvisoEm ? l.ultimoAvisoEm.toISOString() : null,
    // Issue #1: o token de verificação sai mascarado; o valor só pela rota de copiar (da gestão, auditada).
    aviso: { url: `${base.replace(/\/+$/, "")}/api/webhooks/whatsapp/${l.chave}`, verify_token: mascaraDoToken(l.verifyToken), tem_verify_token: !!l.verifyToken },
    modelo: l.modeloNome && l.modeloIdioma ? { nome: l.modeloNome, idioma: l.modeloIdioma, variaveis: l.modeloVariaveis } : null,
    modelos: modelos.map((m) => ({ ...m, serve: serveDeAbertura(m) })),
  };
}

async function modelosDaConta(token: string, wabaId: string): Promise<Modelo[]> {
  return lerModelos(await meta("GET", `/${wabaId}/message_templates?fields=name,status,language,category,components&limit=200`, token));
}

export async function statusDaEmpresa(empresa: number, base: string): Promise<StatusOficial> {
  const l = await garantirLinha(empresa);
  // Os modelos vêm da Meta na hora (aprovação e reprovação acontecem lá); sem credencial, lista vazia.
  const modelos = l.ativo && l.token && l.wabaId ? await modelosDaConta(l.token, l.wabaId).catch(() => []) : [];
  return statusDe(l, base, modelos);
}

async function auditar(empresa: number, operador: string, evento: string, detalhes: string): Promise<void> {
  await db.insert(auditLogsTable).values({ ownerId: empresa, operador, evento, detalhes }).catch(() => undefined);
}

/** Conferir as credenciais na Meta e ligar: o número (e o nome verificado), a conta (os modelos) e a inscrição do app na conta. */
export async function configurar(o: { empresa: number; operador: string; dados: Record<string, unknown>; base: string }): Promise<StatusOficial> {
  const atual = await garantirLinha(o.empresa);
  const lidas = lerCredenciais(o.dados, { token: !!atual.token, appSecret: !!atual.appSecret });
  if (!lidas.ok) throw new ErroDaMeta(400, 0, lidas.erro);
  const c = lidas.c;
  const token = c.token ?? atual.token!;
  const appSecret = c.appSecret ?? atual.appSecret!;
  const numero = await meta<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
    "GET", `/${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, token);
  const modelos = await modelosDaConta(token, c.wabaId);
  // Inscrever o app na conta do WhatsApp: sem isso a Meta não manda os avisos
  // (é idempotente; um app que já está inscrito responde sucesso de novo).
  await meta("POST", `/${c.wabaId}/subscribed_apps`, token, {}).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[whatsapp oficial] não consegui inscrever o app na conta (os avisos podem não chegar)"));
  // O modelo escolhido continua se ainda existir aprovado nesta conta.
  const modelo = atual.modeloNome ? modelos.find((m) => m.nome === atual.modeloNome && m.idioma === atual.modeloIdioma && serveDeAbertura(m)) : undefined;
  const [nova] = await db.update(whatsappOficialTable).set({
    phoneNumberId: c.phoneNumberId, wabaId: c.wabaId, token, appSecret, ativo: true,
    numero: numero.display_phone_number ?? null, nome: numero.verified_name ?? null, qualidade: numero.quality_rating ?? null,
    modeloNome: modelo?.nome ?? null, modeloIdioma: modelo?.idioma ?? null, modeloVariaveis: modelo?.variaveis ?? 0,
    ativadoEm: atual.ativo && atual.ativadoEm ? atual.ativadoEm : new Date(), atualizadoEm: new Date(),
  }).where(eq(whatsappOficialTable.id, atual.id)).returning();
  await auditar(o.empresa, o.operador, "WHATSAPP_OFICIAL_LIGADO", `API oficial do WhatsApp ligada: ${numero.display_phone_number ?? c.phoneNumberId}${numero.verified_name ? ` (${numero.verified_name})` : ""}.`);
  await carregarOficiais();
  return statusDe(nova!, o.base, modelos);
}

/** O modelo de abertura (o que vai fora da janela de 24 h): um aprovado, com no máximo uma variável. */
export async function escolherModelo(o: { empresa: number; operador: string; nome: string | null; idioma: string | null; base: string }): Promise<StatusOficial> {
  const l = await garantirLinha(o.empresa);
  if (!l.ativo || !l.token || !l.wabaId) throw new ErroDaMeta(409, 0, "Ligue a API oficial antes de escolher o modelo.");
  const modelos = await modelosDaConta(l.token, l.wabaId);
  let escolhido: Modelo | null = null;
  if (o.nome) {
    escolhido = modelos.find((m) => m.nome === o.nome && m.idioma === o.idioma) ?? null;
    if (!escolhido) throw new ErroDaMeta(400, 0, "Esse modelo não está nesta conta do WhatsApp.");
    if (!serveDeAbertura(escolhido)) throw new ErroDaMeta(400, 0, escolhido.status !== "APPROVED" ? "Esse modelo ainda não foi aprovado pela Meta." : "O modelo de abertura pode ter no máximo uma variável (o primeiro nome da pessoa).");
  }
  const [nova] = await db.update(whatsappOficialTable).set({
    modeloNome: escolhido?.nome ?? null, modeloIdioma: escolhido?.idioma ?? null, modeloVariaveis: escolhido?.variaveis ?? 0, atualizadoEm: new Date(),
  }).where(eq(whatsappOficialTable.id, l.id)).returning();
  await auditar(o.empresa, o.operador, "WHATSAPP_OFICIAL_MODELO", escolhido ? `Modelo de abertura: ${escolhido.nome} (${escolhido.idioma}).` : "Modelo de abertura retirado.");
  await carregarOficiais();
  return statusDe(nova!, o.base, modelos);
}

/** Desligar: os envios voltam para a conexão por QR, e o token e a chave secreta são apagados. */
export async function desligar(o: { empresa: number; operador: string; base: string }): Promise<StatusOficial> {
  const l = await garantirLinha(o.empresa);
  const [nova] = await db.update(whatsappOficialTable).set({ ativo: false, token: null, appSecret: null, atualizadoEm: new Date() })
    .where(eq(whatsappOficialTable.id, l.id)).returning();
  await auditar(o.empresa, o.operador, "WHATSAPP_OFICIAL_DESLIGADO", "API oficial do WhatsApp desligada; o token e a chave secreta foram apagados.");
  await carregarOficiais();
  return statusDe(nova!, o.base, []);
}

/** Uma mensagem de teste para um número: o modelo de abertura (ou o hello_world da Meta), que vale fora da janela. */
export async function enviarTeste(empresa: number, destino: string): Promise<string> {
  const a = exigirAtiva(empresa);
  const para = telefoneParaEnvio(destino);
  if (para.length < 10) throw new ErroDaMeta(400, 0, "Informe o número com DDD.");
  const ult = await ultimaEntrada(empresa, para);
  if (dentroDaJanela(ult?.em, new Date())) return enviar(empresa, para, corpoDeTexto(para, "Teste do JOE: a API oficial do WhatsApp está ligada. ✓"), { tipo: "texto", texto: "Teste do JOE: a API oficial do WhatsApp está ligada. ✓" });
  if (a.modeloNome && a.modeloIdioma) return enviarAbertura(empresa, para, null, "teste");
  return enviar(empresa, para, corpoDeModelo(para, "hello_world", "en_US", []), { tipo: "modelo", texto: 'Modelo "hello_world" (teste da Meta)' });
}

/** Issue #6: cria um modelo de texto na conta da Meta (ele fica "em análise" até a Meta aprovar). */
export async function criarModelo(o: { empresa: number; operador: string; dados: Record<string, unknown>; base: string }): Promise<StatusOficial> {
  const l = await garantirLinha(o.empresa);
  if (!l.ativo || !l.token || !l.wabaId) throw new ErroDaMeta(409, 0, "Ligue a API oficial antes de criar modelos.");
  const lido = lerNovoModelo(o.dados);
  if (!lido.ok) throw new ErroDaMeta(400, 0, lido.erro);
  await meta("POST", `/${l.wabaId}/message_templates`, l.token, lido.m);
  await auditar(o.empresa, o.operador, "WHATSAPP_OFICIAL_MODELO_CRIADO", `Modelo criado e enviado para aprovação da Meta: ${lido.m.name} (${lido.m.category}, ${lido.m.language}).`);
  return statusDaEmpresa(o.empresa, o.base);
}

/** Issue #6: o Embedded Signup (só com o app da Meta aprovado — atrás de chave). */
export function embeddedSignup() { return configDoEmbedded(process.env); }
/**
 * Fim do Embedded Signup: troca o código do login da Meta por um token da
 * empresa e liga a API oficial com ele (a chave secreta é a do app do JOE).
 */
export async function concluirEmbedded(o: { empresa: number; operador: string; code: string; wabaId: string; phoneNumberId: string; base: string }): Promise<StatusOficial> {
  const cfg = embeddedSignup();
  if (!cfg.ligado) throw new ErroDaMeta(409, 0, "A conexão com um clique ainda não está disponível. Use a conexão guiada abaixo.");
  const segredo = process.env.META_APP_SECRET!.trim();
  let r: Response;
  try {
    r = await fetch(`${baseDaMeta()}/oauth/access_token?client_id=${encodeURIComponent(cfg.appId!)}&client_secret=${encodeURIComponent(segredo)}&code=${encodeURIComponent(o.code)}`, { signal: AbortSignal.timeout(PRAZO_MS) });
  } catch { throw new ErroDaMeta(502, 0, "Não consegui falar com a Meta agora. Tente de novo em instantes."); }
  const j = await r.json().catch(() => ({})) as { access_token?: string; error?: { code?: number; message?: string } };
  if (!r.ok || !j.access_token) throw new ErroDaMeta(400, Number(j.error?.code ?? 0), mensagemDoErroDaMeta(Number(j.error?.code ?? 0), String(j.error?.message ?? "A Meta não devolveu o acesso.")));
  const st = await configurar({ empresa: o.empresa, operador: o.operador, base: o.base, dados: { phone_number_id: o.phoneNumberId, waba_id: o.wabaId, token: j.access_token, app_secret: segredo } });
  await auditar(o.empresa, o.operador, "WHATSAPP_OFICIAL_EMBEDDED", `API oficial ligada pela conexão com um clique (Embedded Signup): conta ${o.wabaId}.`);
  return st;
}

/** Para o painel de ativação e o Command Center: a empresa tem a oficial ligada? (sem expor nada) */
export async function empresasComOficial(): Promise<number[]> {
  const r = await db.select({ e: whatsappOficialTable.empresaId }).from(whatsappOficialTable).where(eq(whatsappOficialTable.ativo, true));
  return r.map((x) => x.e);
}
