import { sendWppText, retratoDoWhatsapp } from "./whatsapp";
import { logger } from "./logger";
import { empresasDosAdmins } from "./tenant";
import { lerAjuste } from "./ajustes-plataforma";
import { enviarPelaPlataforma } from "./email-plataforma";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { escolherRemetenteDoAlerta, limparErro, numeroDoAlerta } from "./command-center-regras";

// ── Alerta de falha no WhatsApp do responsável ─────────────────────────────
//
// O app já tem handlers de uncaughtException e unhandledRejection que impedem
// o processo de morrer. O que faltava é alguém FICAR SABENDO. Hoje a descoberta
// de que algo quebrou depende de um cliente reclamar ou de você abrir o
// terminal — foi assim que o crash do ImapFlow, que tirava login e CRM do ar,
// só apareceu quando você mandou um print.
//
// Isto não substitui um Sentry da vida. Faz uma coisa só: manda uma mensagem
// no seu WhatsApp quando algo explode. Custa zero, não precisa de conta nova e
// usa o Baileys que já está rodando aqui dentro.
//
// Para onde vai: o WhatsApp cadastrado no Command Center (Ajustes & Chaves ›
// Alerta de falhas) — ou ALERTA_WHATSAPP do servidor, que manda no número se
// existir. Sem nada cadastrado, tudo aqui vira no-op silencioso.
//
// Por onde sai: o WhatsApp de uma empresa de Master Admin (a Matriz). Antes
// saía pela "primeira empresa conectada" — e um erro do servidor, com trecho
// de pilha, podia sair do WhatsApp de um CLIENTE. Sem WhatsApp da Matriz
// conectado, vai pelo e-mail da plataforma para o e-mail de reserva.

export const AJUSTE_DO_ALERTA = "alerta";
export type ConfigDoAlerta = { numero: string | null; email: string | null; numeroDoServidor: boolean };

export async function configDoAlerta(): Promise<ConfigDoAlerta> {
  const doServidor = process.env["ALERTA_WHATSAPP"]?.trim() || "";
  let salvo: { numero?: unknown; email?: unknown } | undefined;
  try { salvo = await lerAjuste<{ numero?: unknown; email?: unknown }>(AJUSTE_DO_ALERTA); } catch { salvo = undefined; }
  let numero: string | null = typeof salvo?.numero === "string" && salvo.numero ? salvo.numero : null;
  if (doServidor) {
    const n = numeroDoAlerta(doServidor);
    numero = n.ok && n.numero ? n.numero : doServidor.replace(/\D/g, "") || null;
  }
  return { numero, email: typeof salvo?.email === "string" && salvo.email ? salvo.email : null, numeroDoServidor: !!doServidor };
}

/** Por qual WhatsApp o alerta sai agora: o da Matriz (ou outra empresa de Master Admin), se estiver conectado. */
export async function remetenteDoAlerta(): Promise<number | null> {
  return escolherRemetenteDoAlerta(retratoDoWhatsapp().conectadas, await empresasDosAdmins());
}

// Janela de silêncio por assinatura de erro. Sem isso, um erro que se repete
// num laço vira centenas de mensagens no seu celular — e aí você desliga o
// alerta, que é o pior desfecho possível.
const JANELA_MS = 15 * 60 * 1000;
const TETO_POR_HORA = 8;

const ultimoEnvio = new Map<string, number>();
let enviadosNaHora = 0;
let horaCorrente = 0;

function assinatura(titulo: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  // Números mudam entre ocorrências do MESMO erro (ids, portas, timestamps).
  // Trocá-los por # faz "ECONNRESET na porta 51234" e "...51987" contarem
  // como o mesmo alerta, que é o que queremos silenciar.
  return `${titulo}|${msg.replace(/\d+/g, "#").slice(0, 120)}`;
}

function podeEnviar(chave: string): boolean {
  const agora = Date.now();
  const hora = Math.floor(agora / 3600000);
  if (hora !== horaCorrente) { horaCorrente = hora; enviadosNaHora = 0; }
  if (enviadosNaHora >= TETO_POR_HORA) return false;
  const anterior = ultimoEnvio.get(chave);
  if (anterior && agora - anterior < JANELA_MS) return false;
  ultimoEnvio.set(chave, agora);
  enviadosNaHora += 1;
  // O Map não pode crescer pra sempre num processo que fica meses de pé.
  if (ultimoEnvio.size > 200) {
    for (const [k, t] of ultimoEnvio) if (agora - t > JANELA_MS) ultimoEnvio.delete(k);
  }
  return true;
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** A mensagem, sem segredo nenhum (limparErro em cada pedaço): o texto vai para fora do servidor. */
function montar(titulo: string, err: unknown, teste: boolean) {
  // No teste, só a frase (o "Error:" na frente assustaria à toa).
  const bruto = err instanceof Error ? (teste ? err.message : `${err.name}: ${err.message}`) : String(err ?? "erro sem descrição");
  const detalhe = limparErro(bruto, 400);
  const pilha = !teste && err instanceof Error && err.stack
    ? err.stack.split("\n").slice(1, 4).map((l) => limparErro(l.trim(), 200)).join("\n")
    : "";
  const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const cabeca = teste ? "✅ *JOE — alerta de teste*" : "🚨 *JOE — falha no servidor*";
  const rodape = teste ? "Nada quebrou: é só o teste do Command Center." : "O servidor continua no ar; esta parte específica falhou.";
  return {
    whatsapp: `${cabeca}\n\n*${titulo}*\n${detalhe}${pilha ? `\n\n${pilha}` : ""}\n\n${quando}\n_${rodape}_`,
    assunto: teste ? "JOE — alerta de teste" : `JOE — falha no servidor: ${titulo}`,
    texto: `${titulo}\n${detalhe}${pilha ? `\n\n${pilha}` : ""}\n\n${quando}\n${rodape}`,
    html: `<p style="font:15px sans-serif"><b>${escHtml(titulo)}</b></p><p style="font:14px sans-serif">${escHtml(detalhe)}</p>` +
      (pilha ? `<pre style="font-size:12px;background:#f4f4f5;padding:10px;border-radius:6px">${escHtml(pilha)}</pre>` : "") +
      `<p style="font:13px sans-serif;color:#666">${escHtml(quando)} — ${escHtml(rodape)}</p>`,
  };
}

export type EntregaDoAlerta = { canal: "whatsapp" | "email" | null; motivo?: string };

/** Entrega: WhatsApp da Matriz primeiro; sem ele (ou se falhar), o e-mail de reserva. Nunca lança. */
async function entregar(titulo: string, err: unknown, teste = false): Promise<EntregaDoAlerta> {
  const cfg = await configDoAlerta();
  if (!cfg.numero && !cfg.email) return { canal: null, motivo: "nenhum destino cadastrado (Ajustes & Chaves › Alerta de falhas)" };
  const m = montar(titulo, err, teste);
  let motivoWhatsapp: string | null = null;
  if (cfg.numero) {
    const remetente = await remetenteDoAlerta().catch(() => null);
    if (remetente === null) motivoWhatsapp = "a Matriz não tem WhatsApp conectado";
    else {
      try {
        await sendWppText(remetente, cfg.numero, m.whatsapp);
        return { canal: "whatsapp" };
      } catch (e) {
        motivoWhatsapp = `o WhatsApp não mandou (${limparErro(e, 80)})`;
      }
    }
  }
  if (cfg.email) {
    try {
      await enviarPelaPlataforma({ to: [cfg.email], subject: m.assunto, text: m.texto, html: m.html });
      return motivoWhatsapp ? { canal: "email", motivo: motivoWhatsapp } : { canal: "email" };
    } catch (e) {
      return { canal: null, motivo: [motivoWhatsapp, `o e-mail não saiu (${limparErro(e, 80)})`].filter(Boolean).join("; ") };
    }
  }
  return { canal: null, motivo: motivoWhatsapp ?? "sem canal" };
}

/**
 * Avisa que algo quebrou. Nunca lança, nunca espera: chamar isto de dentro de
 * um handler de erro não pode, em hipótese alguma, gerar um segundo erro — é
 * assim que uma falha pequena vira um laço infinito.
 */
export function alertarFalha(titulo: string, err: unknown): void {
  try {
    if (!podeEnviar(assinatura(titulo, err))) return;
    // Sem await: se o envio travar, o handler de erro não pode ficar pendurado.
    void entregar(titulo, err).then((r) => {
      if (!r.canal && r.motivo && !/nenhum destino/.test(r.motivo)) logger.warn({ motivo: r.motivo }, "[alerta] a falha não foi avisada");
    }).catch(() => { /* alerta é best-effort */ });
  } catch {
    // Falhar ao avisar sobre uma falha não pode piorar nada.
  }
}

/** O botão "Enviar um alerta de teste" do Command Center (um a cada 20 s). */
let ultimoTeste = 0;
export async function enviarAlertaDeTeste(quem: string): Promise<EntregaDoAlerta> {
  const agora = Date.now();
  if (agora - ultimoTeste < 20_000) return { canal: null, motivo: "espere alguns segundos entre um teste e outro" };
  ultimoTeste = agora;
  return entregar("Alerta de teste", new Error(`Pedido por ${quem} no Command Center. Se isto chegou, o alerta de falhas está funcionando.`), true);
}

/** Só para os testes. */
export function zerarTesteDoAlerta(): void { ultimoTeste = 0; }

/** Log no arranque para você saber se o alerta está ligado ou não. */
export function registrarEstadoDoAlerta(): void {
  void configDoAlerta().then((c) => {
    if (c.numero) logger.info(`[alerta] falhas graves serão avisadas no WhatsApp cadastrado${c.email ? " (com e-mail de reserva)" : ""}`);
    else if (c.email) logger.info("[alerta] falhas graves serão avisadas por e-mail");
    else logger.info("[alerta] alerta de falhas não cadastrado — falhas ficam só no log (Command Center › Ajustes & Chaves)");
  }).catch(() => { /* o log do arranque não pode derrubar nada */ });
}


// ── Um aviso para o Master Admin, pelos DOIS canais (melhorias-50) ──────────
// O cadastro novo para liberar: o WhatsApp dos alertas (se a Matriz tem o
// WhatsApp conectado) E o e-mail (o de reserva do alerta; sem ele, o e-mail de
// cada Master Admin). Diferente do alerta de falha, aqui não é um OU outro: ele
// pediu os dois. Nunca lança; devolve por onde saiu.
export type ResultadoDoCanal = "enviado" | "falhou" | "sem_destino";
export type ResultadoDoAviso = {
  whatsapp: boolean; email: boolean;
  /** Issue #12: o que houve em cada canal, e por quê (curto, sem dado sensível), para a fila mostrar. */
  detalhe: { whatsapp: ResultadoDoCanal; email: ResultadoDoCanal; motivoWhatsapp?: string; motivoEmail?: string };
};
export async function avisarMasterAdmin(o: { titulo: string; linhas: string[]; link?: string }): Promise<ResultadoDoAviso> {
  const saiu: ResultadoDoAviso = { whatsapp: false, email: false, detalhe: { whatsapp: "sem_destino", email: "sem_destino" } };
  try {
    const cfg = await configDoAlerta();
    const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
    if (cfg.numero) {
      const remetente = await remetenteDoAlerta().catch(() => null);
      if (remetente === null) {
        saiu.detalhe.whatsapp = "falhou"; saiu.detalhe.motivoWhatsapp = "a Matriz não tem WhatsApp conectado";
      } else {
        try {
          await sendWppText(remetente, cfg.numero, `🆕 *JOE — ${o.titulo}*\n\n${o.linhas.join("\n")}${o.link ? `\n\n${o.link}` : ""}\n\n${quando}`);
          saiu.whatsapp = true; saiu.detalhe.whatsapp = "enviado";
        } catch (e) {
          saiu.detalhe.whatsapp = "falhou"; saiu.detalhe.motivoWhatsapp = limparErro(e, 80);
          logger.warn({ msg: limparErro(e, 120) }, "[aviso ao Master Admin] o WhatsApp não saiu");
        }
      }
    } else saiu.detalhe.motivoWhatsapp = "nenhum número de alerta cadastrado";
    const emails = cfg.email ? [cfg.email]
      : (await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.role, "admin"))).map((u) => u.email).filter(Boolean);
    if (emails.length) {
      try {
        await enviarPelaPlataforma({
          to: emails, subject: `JOE — ${o.titulo}`,
          text: `${o.titulo}\n\n${o.linhas.join("\n")}${o.link ? `\n\n${o.link}` : ""}\n\n${quando}`,
          html: `<p style="font:15px sans-serif"><b>${escHtml(o.titulo)}</b></p>` + o.linhas.map((l) => `<p style="font:14px sans-serif;margin:4px 0">${escHtml(l)}</p>`).join("") +
            (o.link ? `<p style="font:14px sans-serif"><a href="${escHtml(o.link)}">${escHtml(o.link)}</a></p>` : "") + `<p style="font:13px sans-serif;color:#666">${escHtml(quando)}</p>`,
        });
        saiu.email = true; saiu.detalhe.email = "enviado";
      } catch (e) {
        saiu.detalhe.email = "falhou"; saiu.detalhe.motivoEmail = limparErro(e, 80);
        logger.warn({ msg: limparErro(e, 120) }, "[aviso ao Master Admin] o e-mail não saiu");
      }
    } else saiu.detalhe.motivoEmail = "nenhum e-mail de destino";
  } catch (e) {
    logger.warn({ msg: limparErro(e, 120) }, "[aviso ao Master Admin] não consegui avisar");
    saiu.detalhe = { whatsapp: "falhou", email: "falhou", motivoWhatsapp: limparErro(e, 80), motivoEmail: limparErro(e, 80) };
  }
  return saiu;
}
