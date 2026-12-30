// ─────────────────────────────────────────────────────────────────────────
// melhorias-101 — a conta de IA da empresa: conectar a OpenRouter em 1 clique,
// desconectar e a situação (as regras do pedido estão em ia-conta-regras.ts)
//
// A chave que a OpenRouter cria mora no mesmo lugar da chave colada à mão
// (settings.openai_key): a IA inteira da empresa lê dali (lib/ia-assinatura.ts).
// Nunca volta para a tela — a tela só sabe "conectada" e de qual conta.
// ─────────────────────────────────────────────────────────────────────────
import { desc, eq } from "drizzle-orm";
import { db, auditLogsTable, settingsTable } from "@workspace/db";
import { esquecerChaveDoDono } from "./ia-assinatura";
import { contaDaChave, NOME_DA_CONTA, type ContaDeIa } from "./ia-assinatura-regras";
import { PROVEDORES, mascararChave, modeloDoProvedor, pedidoDeTeste, resultadoDoTeste, type ProvedorDireto, SEGUNDOS_DO_TESTE } from "./ia-provedores-regras";
import { ehEmpresaCliente } from "./ia-carteira";

export class ErroDaConexao extends Error {
  constructor(readonly status: number, mensagem: string, readonly codigo = "falha") {
    super(mensagem);
    this.name = "ErroDaConexao";
  }
}

/** Onde mora a autorização (o navegador vai lá) e a troca do código pela chave (o servidor chama). */
export const enderecosDaOpenRouter = () => ({
  autorizacao: (process.env.OPENROUTER_AUTH_URL ?? "https://openrouter.ai/auth").trim(),
  api: (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").trim().replace(/\/+$/, ""),
});

/** O código da volta, mais o verificador do PKCE, viram a chave da conta do cliente. */
export async function trocarCodigoPelaChave(codigo: string, verificador: string): Promise<string> {
  let r: Response;
  try {
    r = await fetch(`${enderecosDaOpenRouter().api}/auth/keys`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: codigo, code_verifier: verificador, code_challenge_method: "S256" }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ErroDaConexao(502, "Não consegui falar com a OpenRouter agora. Tente de novo em instantes.");
  }
  if (r.status === 400 || r.status === 403) throw new ErroDaConexao(400, "A autorização da OpenRouter venceu ou não é deste navegador. Toque em \"Conectar com a OpenRouter\" de novo.", "vencido");
  if (!r.ok) throw new ErroDaConexao(502, "A OpenRouter não concluiu a conexão agora. Tente de novo em instantes.");
  const j = (await r.json().catch(() => ({}))) as { key?: unknown };
  const chave = typeof j.key === "string" ? j.key.trim() : "";
  if (!contaDaChave(chave)) throw new ErroDaConexao(502, "A OpenRouter não devolveu uma chave válida. Tente de novo.");
  return chave;
}

async function linhaDaEmpresa(ownerId: number) {
  const [l] = await db.select({ id: settingsTable.id, chave: settingsTable.openaiKey }).from(settingsTable)
    .where(eq(settingsTable.ownerId, ownerId)).orderBy(desc(settingsTable.id)).limit(1);
  return l ?? null;
}

/** Guarda a chave da conta de IA da empresa e vale no clique seguinte. */
export async function salvarChaveDaEmpresa(ownerId: number, chave: string, porQuem: string): Promise<void> {
  const conta = contaDaChave(chave);
  if (!conta) throw new ErroDaConexao(400, "Isso não é uma chave de API.");
  const l = await linhaDaEmpresa(ownerId);
  if (l) await db.update(settingsTable).set({ openaiKey: chave }).where(eq(settingsTable.id, l.id));
  else await db.insert(settingsTable).values({ ownerId, openaiKey: chave });
  esquecerChaveDoDono(ownerId);
  await db.insert(auditLogsTable).values({ ownerId, operador: porQuem, evento: "IA_CONTA_CONECTADA",
    detalhes: `Conta de IA da empresa conectada (${NOME_DA_CONTA[conta]}, ${mascararChave(chave)}): a IA do JOE passa a sair por ela.` });
}

export async function desconectarContaDaEmpresa(ownerId: number, porQuem: string): Promise<void> {
  const l = await linhaDaEmpresa(ownerId);
  if (!l?.chave) return;
  await db.update(settingsTable).set({ openaiKey: null }).where(eq(settingsTable.id, l.id));
  esquecerChaveDoDono(ownerId);
  await db.insert(auditLogsTable).values({ ownerId, operador: porQuem, evento: "IA_CONTA_DESCONECTADA",
    detalhes: `Conta de IA da empresa desconectada no JOE (${mascararChave(l.chave)}; a chave continua no provedor até ser apagada lá).` });
}

export type SituacaoDaConta = { cliente: boolean; conectada: boolean; conta: ContaDeIa | null; nome: string | null; chave_invalida: boolean; mascara: string | null; modelo: string | null };

/** O que a tela mostra em Minha IA: nunca a chave. */
export async function situacaoDaContaDeIa(ownerId: number): Promise<SituacaoDaConta> {
  const [l, cliente] = await Promise.all([linhaDaEmpresa(ownerId), ehEmpresaCliente(ownerId)]);
  const salva = (l?.chave ?? "").trim();
  const conta = contaDaChave(salva);
  // Issue #38: a máscara (o começo que diz o provedor e os 4 últimos) e o modelo em uso — nunca a chave.
  const modelo = conta && conta !== "openrouter" && conta !== "openai" ? modeloDoProvedor(PROVEDORES[conta]) : null;
  return { cliente, conectada: !!conta, conta, nome: conta ? NOME_DA_CONTA[conta] : null, chave_invalida: !!salva && !conta, mascara: conta ? mascararChave(salva) : null, modelo };
}

/**
 * Issue #38: o teste de conexão de uma chave da linha direta — uma conversa de 1 token no modelo recomendado.
 * A chave vai só ao provedor dela (pelo formato); nada dela volta na resposta nem no log.
 */
export async function testarChaveDeIa(chave: string, esperado?: string | null): Promise<{ ok: boolean; provedor: ProvedorDireto | "openrouter" | null; nome: string | null; modelo: string | null; mensagem: string; ms: number }> {
  const conta = contaDaChave(chave);
  if (!conta) return { ok: false, provedor: null, nome: null, modelo: null, mensagem: "Isso não parece uma chave de API (Anthropic sk-ant-, OpenAI sk-, Google AIza ou AQ., Meta LLM|).", ms: 0 };
  if (esperado && esperado !== conta) return { ok: false, provedor: conta, nome: NOME_DA_CONTA[conta], modelo: null, mensagem: `Esta chave é da ${NOME_DA_CONTA[conta]}, não da ${NOME_DA_CONTA[esperado as ContaDeIa] ?? esperado}.`, ms: 0 };
  if (conta === "openrouter") return { ok: true, provedor: conta, nome: NOME_DA_CONTA[conta], modelo: null, mensagem: "Chave da OpenRouter: conecte pelo botão de 1 clique.", ms: 0 };
  const p = PROVEDORES[conta];
  const { url, init } = pedidoDeTeste(p, chave);
  const t0 = Date.now();
  let status: number | null | "demorou" = null;
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(SEGUNDOS_DO_TESTE * 1000) });
    status = r.status;
    await r.text().catch(() => "");
  } catch (e) {
    status = (e as { name?: string })?.name === "TimeoutError" ? "demorou" : null;
    console.warn(`[ia] teste da ${p.nome} sem resposta: ${(e as { name?: string })?.name ?? "erro"} em ${Date.now() - t0} ms`);
  }
  const res = resultadoDoTeste(p.nome, status);
  return { ...res, provedor: conta, nome: p.nome, modelo: modeloDoProvedor(p), ms: Date.now() - t0 };
}
