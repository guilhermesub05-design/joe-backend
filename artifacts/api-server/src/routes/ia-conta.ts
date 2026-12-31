// ─────────────────────────────────────────────────────────────────────────
// melhorias-101 — a conta de IA da empresa (lib/ia-conta.ts, lib/ia-conta-regras.ts)
//
//   GET    /ia/openrouter/volta      público: a OpenRouter devolve o navegador aqui
//   GET    /ia/conta                 conectada? de qual conta? (nunca a chave)
//   POST   /ia/openrouter/conectar   o endereço da autorização na OpenRouter (o diretor)
//   DELETE /ia/conta                 desconectar (o diretor)
//
// O JOE não vende tokens: cada empresa cliente usa a conta de IA dela e põe
// crédito lá, por si.
// ─────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, usersTable, settingsTable, auditLogsTable } from "@workspace/db";
import { CEREBROS, lerCerebro } from "../lib/ia-cerebro-regras";
import { ownerId } from "../lib/tenant";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { marcaDoHost } from "../lib/dominio";
import {
  CAMINHO_DO_COOKIE, COOKIE_DO_PEDIDO, VALIDADE_DO_PEDIDO_MS, assinarPedido, codigoValido, desafioDoVerificador, lerCookie, lerPedido,
  novoNumeroUnico, urlDaAutorizacao, verificadorDoPedido,
} from "../lib/ia-conta-regras";
import { ErroDaConexao, desconectarContaDaEmpresa, enderecosDaOpenRouter, salvarChaveDaEmpresa, situacaoDaContaDeIa, testarChaveDeIa, trocarCodigoPelaChave } from "../lib/ia-conta";
import { catalogoParaTela, consumoFechado, REGISTRO_POR_PROVEDOR_DESDE, consumoPorProvedor, type LinhaDeConsumo } from "../lib/ia-provedores-regras";
import { cerebroParaTela } from "./agente";
import { carteiraDaEmpresa, carteiraParaTela } from "../lib/ia-carteira";
import { pool } from "@workspace/db";
import { gravarConsumoDasEmpresas } from "../lib/consumo-ia";

const segredo = () => process.env.SESSION_SECRET?.trim() || "";
// O endereço onde a pessoa está — o da empresa, com a marca própria no domínio dela (o cookie do pedido é
// desse endereço: a volta tem de cair nele), ou o do JOE.
async function base(req: Request): Promise<string> {
  const daMarca = await marcaDoHost(req.get("host")).catch(() => null);
  return (daMarca ? `https://${daMarca.host}` : enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol })).replace(/\/+$/, "");
}
const voltar = (b: string, q: Record<string, string>) => `${b}/app?${new URLSearchParams({ aba: "minha-ia", ...q }).toString()}`;
const seguro = (req: Request, b: string) => req.secure || /https/i.test(String(req.get("x-forwarded-proto") ?? "")) || /^https:/i.test(b);
const podeConectar = (req: Request) => !req.visitandoPortal && ["diretor", "diretor_financeiro", "admin"].includes(req.user?.role ?? "");
const cookie = (req: Request, res: Response, b: string, valor: string, maxAge: number) =>
  res.cookie(COOKIE_DO_PEDIDO, valor, { httpOnly: true, sameSite: "lax", secure: seguro(req, b), path: CAMINHO_DO_COOKIE, maxAge });

// ── A volta da OpenRouter (o navegador, sem a sessão do JOE: quem pediu vem no cookie assinado) ──
export const iaContaPublicoRouter: IRouter = Router();
iaContaPublicoRouter.get("/ia/openrouter/volta", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const b = await base(req);
  const pedido = lerPedido(segredo(), lerCookie(req.get("cookie"), COOKIE_DO_PEDIDO));
  cookie(req, res, b, "", 0); // o pedido vale uma vez só
  if (!pedido) { res.redirect(302, voltar(b, { ia: "erro", motivo: "vencido" })); return; }
  if (!codigoValido(req.query.code)) { res.redirect(302, voltar(b, { ia: "erro", motivo: typeof req.query.error === "string" ? "negado" : "falha" })); return; }
  try {
    const chave = await trocarCodigoPelaChave(req.query.code, verificadorDoPedido(segredo(), pedido.n));
    const [u] = await db.select({ nome: usersTable.name, empresa: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, pedido.u)).limit(1);
    if (!u) { res.redirect(302, voltar(b, { ia: "erro", motivo: "vencido" })); return; }
    await salvarChaveDaEmpresa(pedido.o, chave, u.nome || "Diretoria");
    res.redirect(302, voltar(b, { ia: "conectada" }));
  } catch (err) {
    const motivo = err instanceof ErroDaConexao ? err.codigo : "falha";
    if (!(err instanceof ErroDaConexao)) req.log?.warn?.({ msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[minha ia] a conexão não foi concluída");
    res.redirect(302, voltar(b, { ia: "erro", motivo }));
  }
});

// ── A tela (Configurações › Minha IA) ───────────────────────────────────
const router: IRouter = Router();
// melhorias-117: o cérebro do Agente JOE na conta OpenRouter da empresa (o de sempre ou o Meta Muse Spark).
async function cerebroDaEmpresa(oid: number) {
  const [l] = await db.select({ id: settingsTable.id, cerebro: settingsTable.iaCerebro }).from(settingsTable)
    .where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return { id: l?.id ?? null, cerebro: lerCerebro(l?.cerebro) ?? "padrao" };
}
async function contaParaTela(req: Request) {
  const oid = ownerId(req);
  const [s, c] = await Promise.all([situacaoDaContaDeIa(oid), cerebroDaEmpresa(oid)]);
  return { ...s, pode_conectar: podeConectar(req), cerebro: c.cerebro, cerebros: CEREBROS };
}
router.get("/ia/conta", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await contaParaTela(req));
});
router.put("/ia/cerebro", async (req, res): Promise<void> => {
  if (!podeConectar(req)) { res.status(403).json({ error: "Quem escolhe o cérebro do JOE é o diretor da empresa." }); return; }
  const cerebro = lerCerebro(req.body?.cerebro);
  if (!cerebro) { res.status(400).json({ error: "Escolha o cérebro: o de sempre ou o Meta Muse Spark." }); return; }
  const oid = ownerId(req);
  const s = await situacaoDaContaDeIa(oid);
  if (s.conta !== "openrouter") { res.status(400).json({ error: "O cérebro se escolhe com a conta da OpenRouter conectada: conecte-a antes." }); return; }
  const atual = await cerebroDaEmpresa(oid);
  if (atual.id === null) { res.status(400).json({ error: "Conecte a conta de IA antes de escolher o cérebro." }); return; }
  await db.update(settingsTable).set({ iaCerebro: cerebro }).where(eq(settingsTable.id, atual.id));
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Diretoria", evento: "IA_CEREBRO",
    detalhes: `O cérebro do JOE passou a ser: ${CEREBROS.find((c) => c.chave === cerebro)!.nome}.` }).catch(() => undefined);
  res.setHeader("Cache-Control", "no-store");
  res.json(await contaParaTela(req));
});
router.post("/ia/openrouter/conectar", async (req, res): Promise<void> => {
  if (!podeConectar(req)) { res.status(403).json({ error: "Quem conecta a conta de IA é o diretor da empresa." }); return; }
  if (!segredo()) { res.status(503).json({ error: "O servidor está sem SESSION_SECRET: não dá para conectar com segurança." }); return; }
  const b = await base(req);
  const n = novoNumeroUnico();
  cookie(req, res, b, assinarPedido(segredo(), req.user!.userId, ownerId(req), n), VALIDADE_DO_PEDIDO_MS);
  res.setHeader("Cache-Control", "no-store");
  res.json({ url: urlDaAutorizacao(enderecosDaOpenRouter().autorizacao, `${b}/api/ia/openrouter/volta`, desafioDoVerificador(verificadorDoPedido(segredo(), n))) });
});
// ── Issue #38: a tela Minha IA (menu Inteligência) ─────────────────────────
// Os três caminhos (a IA do JOE inclusa, comprar direto do provedor, a chave que a empresa já tem), o consumo do
// ciclo (a franquia) e o registro do mês por provedor. Nunca a chave: só a máscara e o provedor.
function mesBr(agora = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(agora).slice(0, 7);
}
/**
 * O consumo do mês por provedor, fechado com a carteira (consumoFechado): a tabela da Minha IA, o topo dela e o
 * rodapé do JOE AI leem daqui — a mesma fonte, os mesmos números.
 */
export async function consumoDoMes(oid: number) {
  await gravarConsumoDasEmpresas().catch(() => undefined);
  const [r, carteira] = await Promise.all([
    pool.query(`SELECT provedor, modelo, origem, chamadas, falhas, entrada::float AS entrada, saida::float AS saida FROM ia_consumo_provedor WHERE owner_id = $1 AND mes = $2`, [oid, mesBr()])
      .then((x) => x.rows as LinhaDeConsumo[]).catch(() => [] as LinhaDeConsumo[]),
    carteiraDaEmpresa(oid).then(carteiraParaTela).catch(() => null),
  ]);
  return { carteira, linhas: consumoFechado(consumoPorProvedor(r), Number(carteira?.consumido_ciclo ?? 0)) };
}
/** As conversas de cada lado, somadas da tabela (o rodapé e o topo mostram estes números). */
export function totaisDoConsumo(linhas: readonly { origem: string; conversas: number; chamadas: number }[]) {
  const soma = (o: (l: { origem: string }) => boolean) => linhas.filter(o).reduce((a, l) => ({ conversas: a.conversas + l.conversas, chamadas: a.chamadas + l.chamadas }), { conversas: 0, chamadas: 0 });
  return { empresa: soma((l) => l.origem !== "plataforma"), joe: soma((l) => l.origem === "plataforma") };
}

router.get("/ia/minha", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [conta, { carteira, linhas }, cerebro] = await Promise.all([
    contaParaTela(req), consumoDoMes(oid),
    // O cérebro que está valendo para quem abre a tela (o mesmo do seletor e do rodapé do JOE AI).
    cerebroParaTela(req).catch(() => null),
  ]);
  res.setHeader("Cache-Control", "no-store");
  res.json({ conta, carteira, provedores: catalogoParaTela(), mes: mesBr(), registro_desde: REGISTRO_POR_PROVEDOR_DESDE,
    cerebro, consumo: linhas, totais: totaisDoConsumo(linhas) });
});
router.post("/ia/chave/testar", async (req, res): Promise<void> => {
  if (!podeConectar(req)) { res.status(403).json({ error: "Quem conecta a conta de IA é o diretor da empresa." }); return; }
  const chave = String(req.body?.chave ?? "").trim();
  res.setHeader("Cache-Control", "no-store");
  res.json(await testarChaveDeIa(chave, typeof req.body?.provedor === "string" ? req.body.provedor : null));
});
router.post("/ia/chave", async (req, res): Promise<void> => {
  if (!podeConectar(req)) { res.status(403).json({ error: "Quem conecta a conta de IA é o diretor da empresa." }); return; }
  const chave = String(req.body?.chave ?? "").trim();
  const t = await testarChaveDeIa(chave, typeof req.body?.provedor === "string" ? req.body.provedor : null);
  // Só guarda a chave que passou no teste (a do provedor certo, com crédito e o modelo liberado).
  if (!t.ok || !t.provedor || t.provedor === "openrouter") { res.status(400).json({ error: t.mensagem, teste: t }); return; }
  await salvarChaveDaEmpresa(ownerId(req), chave, req.user?.name ?? "Diretoria");
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, teste: t, conta: await contaParaTela(req) });
});
router.delete("/ia/conta", async (req, res): Promise<void> => {
  if (!podeConectar(req)) { res.status(403).json({ error: "Quem desconecta a conta de IA é o diretor da empresa." }); return; }
  await desconectarContaDaEmpresa(ownerId(req), req.user?.name ?? "Diretoria");
  res.json({ ok: true, ...(await contaParaTela(req)) });
});

export default router;
