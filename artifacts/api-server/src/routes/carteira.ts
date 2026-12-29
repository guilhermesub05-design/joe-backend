import { Router, type IRouter, type Request } from "express";
import { pool } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { hojeEmBrasilia, reais } from "../lib/financeiro-regras";
import { lerDecimal } from "../lib/precificacao-regras";
import { saudeDaImplantacao, nomeDaFase, SENTIMENTOS } from "../lib/cs-regras";
import {
  proximaRenovacao, engajamento, lerSinais, mediana, mesesDeCasa, diasEntreDatas, dataBr, lerAtualizacaoConta, lerContato,
  resumoDaCarteira, textoDoRadar, lerRadarDaIa, RADAR_SISTEMA, ESQUEMA_DO_RADAR, type ContaParaIa, reguaDoRisco, alinharComImplantacao,
} from "../lib/carteira-regras";
import { generateJsonFromParts, geminiUserError, isGeminiConfigured } from "../lib/gemini";
import { comBatimento } from "../lib/batimentos";

// ─────────────────────────────────────────────────────────────────────────────
// Carteira (Farming)
//
// Só quem tem o módulo "carteira" (e o plano que o inclui) — conferido em
// routes/index.ts. Todo negócio ganho (inclusive o histórico importado) vira
// uma conta aqui, sozinho, a cada leitura (INSERT … ON CONFLICT DO NOTHING pelo
// índice único owner_id + lead_id). O MRR nasce do valor do negócio (que já é
// mensal) e é ajustável. Os sinais de churn e upsell são calculados aqui, com
// a frase de cada ponto; o Radar da IA só roda quando alguém pede.
// ─────────────────────────────────────────────────────────────────────────────
const router: IRouter = Router();
const cent = (v: string | null | undefined) => (v === null || v === undefined ? 0 : lerDecimal(v, 2) ?? 0);
const quem = (req: Request) => req.user?.userId ?? null;
const operador = (req: Request) => req.user?.name ?? "Carteira";
/** Entre uma rodada do radar e a próxima, por empresa. */
const INTERVALO_DO_RADAR_S = 60;
/** No máximo tantas contas vão para a IA (as de mais sinal primeiro). */
const CONTAS_NO_RADAR = 60;

const GANHO = (l: string) => `(CASE WHEN EXISTS (SELECT 1 FROM board_lists WHERE owner_id = $1 AND is_won) THEN ${l}.list_id IN (SELECT id FROM board_lists WHERE owner_id = $1 AND is_won) ELSE ${l}.estagio = 'ganho' END)`;

// Issue #35: a data do ganho é a ORIGINAL. O importado sem data de fechamento usava a da importação (o
// updated_at), e um cliente de 2022 aparecia "desde 2026", com renovação em 2027.
export const DATA_DO_GANHO = (l: string) => `COALESCE(${l}.closed_at, CASE WHEN ${l}.importado_em IS NOT NULL THEN ${l}.data_criacao END, ${l}.updated_at, ${l}.data_criacao)`;

const SQL_SINCRONIZAR = `
WITH novos AS (
  INSERT INTO cart_contas (owner_id, lead_id, cliente, contato, mrr, ganho_em)
  SELECT l.owner_id, l.id, l.empresa, l.nome, GREATEST(l.valor, 0), ${DATA_DO_GANHO("l")}
  FROM leads l
  WHERE l.owner_id = $1 AND l.arquivado_em IS NULL AND ${GANHO("l")}
  ON CONFLICT (owner_id, lead_id) DO NOTHING
  RETURNING id, owner_id, ganho_em
)
INSERT INTO cart_registros (owner_id, conta_id, tipo, texto, created_at)
SELECT owner_id, id, 'criada', 'Cliente ganho: entrou na carteira.', ganho_em FROM novos`;

const SQL_LISTA = `
SELECT c.id, c.lead_id, c.cliente, c.contato, c.mrr::text AS mrr, c.responsavel_id, r.name AS responsavel_nome,
  c.renovacao_em::text AS renovacao_em, c.sentimento, c.status, c.motivo_cancelamento, c.notas,
  to_char(c.cancelado_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS cancelado_dia,
  to_char(c.ganho_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS ganho_dia,
  GREATEST(c.ultimo_contato_em, ci.ultimo_contato_em) AS ultimo_contato_em,
  ci.id AS cs_id, ci.fase AS cs_fase, ci.fase_desde AS cs_fase_desde, ci.ganho_em AS cs_ganho_em, ci.ultimo_contato_em AS cs_ultimo,
  ci.sentimento AS cs_sentimento, ci.kickoff_em::text AS cs_kickoff, v.name AS vendedor_nome,
  (l.id IS NULL) AS sem_negocio, (l.id IS NOT NULL AND NOT ${GANHO("l")}) AS reaberto
FROM cart_contas c
LEFT JOIN leads l ON l.id = c.lead_id AND l.owner_id = c.owner_id
LEFT JOIN users r ON r.id = c.responsavel_id AND r.company_id = c.owner_id
LEFT JOIN users v ON v.id = l.seller_id AND v.company_id = c.owner_id
LEFT JOIN cs_implantacoes ci ON ci.owner_id = c.owner_id AND ci.lead_id = c.lead_id
WHERE c.owner_id = $1`;

type Linha = {
  id: number; lead_id: number; cliente: string; contato: string | null; mrr: string; responsavel_id: number | null; responsavel_nome: string | null;
  renovacao_em: string | null; sentimento: string | null; status: string; motivo_cancelamento: string | null; notas: string | null;
  cancelado_dia: string | null; ganho_dia: string; ultimo_contato_em: Date | null;
  cs_id: number | null; cs_fase: string | null; cs_fase_desde: Date | null; cs_ganho_em: Date | null; cs_ultimo: Date | null; cs_sentimento: string | null; cs_kickoff: string | null;
  vendedor_nome: string | null; sem_negocio: boolean; reaberto: boolean;
};

async function medianaDoMrr(oid: number): Promise<number> {
  const { rows } = await pool.query(`SELECT mrr::text AS mrr FROM cart_contas WHERE owner_id = $1 AND status = 'ativo'`, [oid]);
  return mediana((rows as { mrr: string }[]).map((r) => cent(r.mrr)));
}

function paraTela(l: Linha, hoje: string, agora: Date, med: number) {
  const mrrCentavos = cent(l.mrr);
  const renovacao = proximaRenovacao(l.ganho_dia, l.renovacao_em, hoje);
  const engaj = engajamento(l.ultimo_contato_em, agora);
  const cs = l.cs_id && l.cs_fase && l.cs_fase_desde && l.cs_ganho_em
    ? saudeDaImplantacao({ fase: l.cs_fase, faseDesde: l.cs_fase_desde, ganhoEm: l.cs_ganho_em, ultimoContatoEm: l.cs_ultimo, sentimento: l.cs_sentimento, kickoffEm: l.cs_kickoff }, agora)
    : null;
  const leitura = alinharComImplantacao(
    lerSinais({ status: l.status, sentimento: l.sentimento, mrrCentavos, ganhoDia: l.ganho_dia, renovacao, engaj, csFase: l.cs_fase, csNivel: cs?.nivel ?? null, csScore: cs?.score ?? null }, hoje, med),
    l.status === "ativo" && cs && l.cs_fase !== "adocao" ? cs.nivel : null);
  return {
    id: l.id, lead_id: l.lead_id, cliente: l.cliente, contato: l.contato, mrr_centavos: mrrCentavos,
    responsavel: l.responsavel_id && l.responsavel_nome ? { id: l.responsavel_id, nome: l.responsavel_nome } : null,
    vendedor_nome: l.vendedor_nome, ganho_dia: l.ganho_dia, meses_de_casa: mesesDeCasa(l.ganho_dia, hoje),
    renovacao: { ...renovacao, dias: diasEntreDatas(hoje, renovacao.data), combinada: l.renovacao_em },
    engajamento: engaj, sentimento: l.sentimento, status: l.status, cancelado_dia: l.cancelado_dia, motivo_cancelamento: l.motivo_cancelamento, notas: l.notas,
    implantacao: l.cs_id && l.cs_fase ? { id: l.cs_id, fase: l.cs_fase, nome: nomeDaFase(l.cs_fase), score: cs?.score ?? null, nivel: cs?.nivel ?? null } : null,
    reaberto: l.reaberto, sem_negocio: l.sem_negocio, risco: leitura.risco, upsell: leitura.upsell, regua: reguaDoRisco(leitura.risco.nivel),
  };
}
type Conta = ReturnType<typeof paraTela>;

async function contas(oid: number, id?: number): Promise<Conta[]> {
  const hoje = hojeEmBrasilia(), agora = new Date();
  const [{ rows }, med] = await Promise.all([
    pool.query(`${SQL_LISTA}${id ? " AND c.id = $2" : ""} ORDER BY c.mrr DESC, c.cliente ASC`, id ? [oid, id] : [oid]),
    medianaDoMrr(oid),
  ]);
  return (rows as Linha[]).map((l) => paraTela(l, hoje, agora, med));
}
const uma = async (oid: number, id: number) => (Number.isInteger(id) && id > 0 ? (await contas(oid, id))[0] ?? null : null);

async function membros(oid: number) {
  const { rows } = await pool.query(`SELECT id, name AS nome, role AS papel FROM users WHERE company_id = $1 ORDER BY name`, [oid]);
  return rows as { id: number; nome: string; papel: string }[];
}

async function ultimoRadar(oid: number) {
  const { rows } = await pool.query(`SELECT gerado_em, gerado_por_nome, contas, resultado FROM cart_radar WHERE owner_id = $1 ORDER BY gerado_em DESC, id DESC LIMIT 1`, [oid]);
  return (rows[0] as { gerado_em: Date; gerado_por_nome: string | null; contas: number; resultado: unknown } | undefined) ?? null;
}

async function emTransacao(fazer: (q: (sql: string, p: unknown[]) => Promise<unknown>) => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await fazer((sql, p) => c.query(sql, p));
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally { c.release(); }
}

router.get("/carteira/contas", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  await pool.query(SQL_SINCRONIZAR, [oid]);
  const [lista, pessoas, radar] = await Promise.all([contas(oid), membros(oid), ultimoRadar(oid)]);
  const hoje = hojeEmBrasilia();
  res.json({
    hoje, membros: pessoas, sentimentos: SENTIMENTOS, contas: lista, radar, ia_disponivel: isGeminiConfigured(),
    resumo: resumoDaCarteira(lista.map((c) => ({ status: c.status, mrrCentavos: c.mrr_centavos, canceladoDia: c.cancelado_dia, renovacao: c.renovacao, leitura: { risco: c.risco, upsell: c.upsell } })), hoje),
  });
});

router.get("/carteira/contas/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const c = await uma(oid, Number(req.params.id));
  if (!c) { res.status(404).json({ error: "Cliente não encontrado na carteira." }); return; }
  const [{ rows: neg }, { rows: regs }] = await Promise.all([
    pool.query(`SELECT email, telefone, obs, segmento FROM leads WHERE id = $1 AND owner_id = $2`, [c.lead_id, oid]),
    pool.query(`SELECT id, tipo, canal, texto, user_nome, created_at FROM cart_registros WHERE owner_id = $1 AND conta_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100`, [oid, c.id]),
  ]);
  const n = neg[0] as { email: string | null; telefone: string | null; obs: string | null; segmento: string | null } | undefined;
  res.json({ ...c, negocio: n ?? null, registros: regs });
});

router.put("/carteira/contas/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const atual = await uma(oid, Number(req.params.id));
  if (!atual) { res.status(404).json({ error: "Cliente não encontrado na carteira." }); return; }
  const lido = lerAtualizacaoConta((req.body ?? {}) as Record<string, unknown>, hojeEmBrasilia());
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const v = lido.valor;
  let nomeResp: string | null = null;
  if (v.responsavelId) {
    const p = (await membros(oid)).find((m) => m.id === v.responsavelId);
    if (!p) { res.status(400).json({ error: "O responsável precisa ser alguém da sua equipe." }); return; }
    nomeResp = p.nome;
  }
  const sets: string[] = [], vals: unknown[] = [oid, atual.id];
  const por = (col: string, val: unknown) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  const regs: { tipo: string; texto: string }[] = [];
  const auditar: { evento: string; detalhes: string }[] = [];
  if (v.mrrCentavos !== undefined && v.mrrCentavos !== atual.mrr_centavos) {
    por("mrr", (v.mrrCentavos / 100).toFixed(2));
    regs.push({ tipo: "mrr", texto: `MRR: ${reais(atual.mrr_centavos)} → ${reais(v.mrrCentavos)}.` });
  }
  if (v.responsavelId !== undefined && v.responsavelId !== (atual.responsavel?.id ?? null)) {
    por("responsavel_id", v.responsavelId);
    regs.push({ tipo: "responsavel", texto: nomeResp ? `Responsável pela conta: ${nomeResp}.` : "A conta ficou sem responsável." });
  }
  if (v.renovacaoEm !== undefined && v.renovacaoEm !== atual.renovacao.combinada) {
    por("renovacao_em", v.renovacaoEm);
    regs.push({ tipo: "renovacao", texto: v.renovacaoEm ? `Renovação combinada para ${dataBr(v.renovacaoEm)}.` : "Renovação automática: no aniversário do ganho." });
  }
  if (v.sentimento !== undefined && v.sentimento !== atual.sentimento) {
    por("sentimento", v.sentimento);
    regs.push({ tipo: "sentimento", texto: v.sentimento ? `Sentimento do cliente: ${SENTIMENTOS[v.sentimento]}.` : "Sentimento do cliente apagado." });
  }
  if (v.notas !== undefined && v.notas !== atual.notas) por("notas", v.notas);
  if (v.status !== undefined && v.status !== atual.status) {
    por("status", v.status);
    if (v.status === "cancelado") {
      sets.push("cancelado_em = now()");
      por("motivo_cancelamento", v.motivoCancelamento ?? null);
      regs.push({ tipo: "status", texto: `Cliente cancelou (churn)${v.motivoCancelamento ? `: ${v.motivoCancelamento}` : ""}.` });
      auditar.push({ evento: "CARTEIRA_CHURN", detalhes: `${atual.cliente} cancelou (MRR ${reais(atual.mrr_centavos)})${v.motivoCancelamento ? `: ${v.motivoCancelamento}` : ""}.` });
    } else {
      sets.push("cancelado_em = NULL", "motivo_cancelamento = NULL");
      regs.push({ tipo: "status", texto: "Cliente reativado." });
      auditar.push({ evento: "CARTEIRA_REATIVADA", detalhes: `${atual.cliente} voltou para a carteira ativa.` });
    }
  }
  if (!sets.length) { res.json(atual); return; }
  sets.push("updated_at = now()");
  await emTransacao(async (q) => {
    await q(`UPDATE cart_contas SET ${sets.join(", ")} WHERE owner_id = $1 AND id = $2`, vals);
    for (const r of regs) await q(`INSERT INTO cart_registros (owner_id, conta_id, tipo, texto, user_id, user_nome) VALUES ($1, $2, $3, $4, $5, $6)`, [oid, atual.id, r.tipo, r.texto, quem(req), operador(req)]);
    for (const a of auditar) await q(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, $2, $3, $4)`, [oid, operador(req), a.evento, a.detalhes]);
  });
  res.json(await uma(oid, atual.id));
});

router.post("/carteira/contas/:id/contatos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const atual = await uma(oid, Number(req.params.id));
  if (!atual) { res.status(404).json({ error: "Cliente não encontrado na carteira." }); return; }
  const lido = lerContato((req.body ?? {}) as Record<string, unknown>);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  await emTransacao(async (q) => {
    await q(`INSERT INTO cart_registros (owner_id, conta_id, tipo, canal, texto, user_id, user_nome) VALUES ($1, $2, 'contato', $3, $4, $5, $6)`, [oid, atual.id, lido.valor.canal, lido.valor.texto, quem(req), operador(req)]);
    await q(`UPDATE cart_contas SET ultimo_contato_em = now(), updated_at = now() WHERE owner_id = $1 AND id = $2`, [oid, atual.id]);
  });
  res.status(201).json(await uma(oid, atual.id));
});

// Tirar da carteira só quando o negócio deixou de ser ganho (ou foi apagado);
// cliente que cancelou não sai: fica como churn, para a conta do mês fechar.
router.delete("/carteira/contas/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const atual = await uma(oid, Number(req.params.id));
  if (!atual) { res.status(404).json({ error: "Cliente não encontrado na carteira." }); return; }
  if (!atual.reaberto && !atual.sem_negocio) { res.status(409).json({ error: "O negócio continua ganho: para registrar a saída do cliente, marque como cancelado." }); return; }
  await emTransacao(async (q) => {
    await q(`DELETE FROM cart_registros WHERE owner_id = $1 AND conta_id = $2`, [oid, atual.id]);
    await q(`DELETE FROM cart_contas WHERE owner_id = $1 AND id = $2`, [oid, atual.id]);
    await q(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, $2, 'CARTEIRA_REMOVIDA', $3)`, [oid, operador(req), `${atual.cliente} tirado da carteira (o negócio deixou de ser ganho).`]);
  });
  res.json({ ok: true });
});

// ── O Radar de Upsell & Churn (IA, sob demanda) ──
router.post("/carteira/radar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  if (!isGeminiConfigured()) { res.status(503).json({ error: "A IA não está configurada na plataforma agora. Os sinais da carteira continuam valendo." }); return; }
  const ultimo = await ultimoRadar(oid);
  if (ultimo && Date.now() - new Date(ultimo.gerado_em).getTime() < INTERVALO_DO_RADAR_S * 1000) {
    res.status(429).json({ error: "O radar acabou de rodar. Espere um minuto para rodar de novo." }); return;
  }
  await pool.query(SQL_SINCRONIZAR, [oid]);
  const ativas = (await contas(oid)).filter((c) => c.status === "ativo");
  if (!ativas.length) { res.status(400).json({ error: "Nenhum cliente ativo na carteira para analisar." }); return; }
  const escolhidas = [...ativas].sort((a, b) => b.risco.pontos - a.risco.pontos || b.upsell.pontos - a.upsell.pontos || b.mrr_centavos - a.mrr_centavos).slice(0, CONTAS_NO_RADAR);
  const paraIa: ContaParaIa[] = escolhidas.map((c) => ({
    conta_id: c.id, cliente: c.cliente, mrr_reais: c.mrr_centavos / 100, meses_de_casa: c.meses_de_casa, dias_sem_contato: c.engajamento.dias,
    renova_em_dias: c.renovacao.dias, sentimento: c.sentimento, implantacao: c.implantacao ? `${c.implantacao.nome} (health ${c.implantacao.score})` : null,
    notas: c.notas, sinais_churn: c.risco.sinais.map((s) => s.texto), sinais_upsell: c.upsell.sinais.map((s) => s.texto),
  }));
  let texto: string;
  try {
    texto = await comBatimento("copilot", () => generateJsonFromParts([{ text: textoDoRadar(paraIa, hojeEmBrasilia()) }], RADAR_SISTEMA, { temperature: 0.2, maxOutputTokens: 4096, responseJsonSchema: ESQUEMA_DO_RADAR }));
  } catch (err) {
    const e = geminiUserError(err, "Não foi possível rodar o radar agora. Tente de novo em instantes.");
    req.log?.warn?.({ err }, "[carteira] radar da IA falhou");
    res.status(e.status).json({ error: e.error }); return;
  }
  const lido = lerRadarDaIa(texto, new Set(escolhidas.map((c) => c.id)));
  if (!lido.ok) { res.status(502).json({ error: `${lido.erro} Tente rodar de novo.` }); return; }
  const { rows } = await pool.query(
    `INSERT INTO cart_radar (owner_id, gerado_por, gerado_por_nome, contas, resultado) VALUES ($1, $2, $3, $4, $5) RETURNING gerado_em, gerado_por_nome, contas, resultado`,
    [oid, quem(req), operador(req), escolhidas.length, JSON.stringify(lido.valor)],
  );
  await pool.query(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, $2, 'CARTEIRA_RADAR', $3)`, [oid, operador(req), `Radar de Upsell & Churn rodado pela IA (${escolhidas.length} clientes).`]);
  res.status(201).json(rows[0]);
});

export default router;
