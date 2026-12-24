import { Router, type IRouter, type Request } from "express";
import { pool } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { hojeEmBrasilia } from "../lib/financeiro-regras";
import { lerDecimal } from "../lib/precificacao-regras";
import {
  FASES, CANAIS_CONTATO, SENTIMENTOS, nomeDaFase, saudeDaImplantacao, lerAtualizacao, lerContato, resumoDasImplantacoes,
} from "../lib/cs-regras";

// ─────────────────────────────────────────────────────────────────────────────
// Implantação (Customer Success)
//
// Só quem tem o módulo "cs" (e o plano que o inclui) — conferido em
// routes/index.ts. Cada negócio GANHO vira um card aqui sozinho: o quadro se
// sincroniza a cada leitura (INSERT … ON CONFLICT DO NOTHING pelo índice único
// owner_id + lead_id), então vale para qualquer caminho por onde o negócio
// virou ganho — arrastar no Kanban, editar, importar. Só entram os ganhos a
// partir de settings.cs_desde (o primeiro acesso, 60 dias para trás), para o
// histórico importado de anos atrás não virar implantação pendente.
// ─────────────────────────────────────────────────────────────────────────────
const router: IRouter = Router();
const cent = (v: string | null | undefined) => (v === null || v === undefined ? 0 : lerDecimal(v, 2) ?? 0);
const quem = (req: Request) => req.user?.userId ?? null;
const operador = (req: Request) => req.user?.name ?? "Implantação";

const SQL_SINCRONIZAR = `
WITH s AS (SELECT cs_desde FROM settings WHERE owner_id = $1 AND cs_desde IS NOT NULL LIMIT 1),
ganhas AS (SELECT id FROM board_lists WHERE owner_id = $1 AND is_won),
novos AS (
  INSERT INTO cs_implantacoes (owner_id, lead_id, cliente, contato, valor, vendedor_id, fase, fase_desde, ganho_em)
  SELECT l.owner_id, l.id, l.empresa, l.nome, l.valor, l.seller_id, 'kickoff', l.closed_at, l.closed_at
  FROM leads l, s
  WHERE l.owner_id = $1 AND l.closed_at IS NOT NULL
    AND l.closed_at >= (s.cs_desde::timestamp AT TIME ZONE 'America/Sao_Paulo')
    AND (CASE WHEN EXISTS (SELECT 1 FROM ganhas) THEN l.list_id IN (SELECT id FROM ganhas) ELSE l.estagio = 'ganho' END)
  ON CONFLICT (owner_id, lead_id) DO NOTHING
  RETURNING id, owner_id, ganho_em
)
INSERT INTO cs_registros (owner_id, implantacao_id, tipo, texto, created_at)
SELECT owner_id, id, 'criada', 'Negócio ganho: a implantação começou em Aguardando Kick-off.', ganho_em FROM novos`;

const SQL_LISTA = `
SELECT i.id, i.lead_id, i.cliente, i.contato, i.valor::text AS valor, i.vendedor_id, v.name AS vendedor_nome,
  i.responsavel_id, r.name AS responsavel_nome, i.fase, i.fase_desde, i.kickoff_em::text AS kickoff_em, i.sentimento,
  i.ultimo_contato_em, i.ganho_em, i.concluida_em, i.notas,
  to_char(i.concluida_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS concluida_dia,
  (l.id IS NULL) AS sem_negocio, (l.id IS NOT NULL AND l.closed_at IS NULL) AS reaberto
FROM cs_implantacoes i
LEFT JOIN leads l ON l.id = i.lead_id AND l.owner_id = i.owner_id
LEFT JOIN users v ON v.id = i.vendedor_id AND v.company_id = i.owner_id
LEFT JOIN users r ON r.id = i.responsavel_id AND r.company_id = i.owner_id
WHERE i.owner_id = $1`;

type Linha = {
  id: number; lead_id: number; cliente: string; contato: string | null; valor: string; vendedor_id: number | null; vendedor_nome: string | null;
  responsavel_id: number | null; responsavel_nome: string | null; fase: string; fase_desde: Date; kickoff_em: string | null; sentimento: string | null;
  ultimo_contato_em: Date | null; ganho_em: Date; concluida_em: Date | null; notas: string | null; concluida_dia: string | null; sem_negocio: boolean; reaberto: boolean;
};

function paraTela(l: Linha, agora: Date) {
  const saude = saudeDaImplantacao({ fase: l.fase, faseDesde: l.fase_desde, ganhoEm: l.ganho_em, ultimoContatoEm: l.ultimo_contato_em, sentimento: l.sentimento, kickoffEm: l.kickoff_em }, agora);
  return {
    id: l.id, lead_id: l.lead_id, cliente: l.cliente, contato: l.contato, valor_centavos: cent(l.valor),
    vendedor: l.vendedor_id ? { id: l.vendedor_id, nome: l.vendedor_nome ?? "Ex-integrante" } : null,
    responsavel: l.responsavel_id && l.responsavel_nome ? { id: l.responsavel_id, nome: l.responsavel_nome } : null,
    fase: l.fase, fase_desde: l.fase_desde, kickoff_em: l.kickoff_em, sentimento: l.sentimento, notas: l.notas,
    ultimo_contato_em: l.ultimo_contato_em, ganho_em: l.ganho_em, concluida_em: l.concluida_em, concluida_dia: l.concluida_dia,
    reaberto: l.reaberto, sem_negocio: l.sem_negocio, saude,
  };
}

async function uma(oid: number, id: number) {
  const { rows } = await pool.query(`${SQL_LISTA} AND i.id = $2`, [oid, id]);
  return rows[0] ? paraTela(rows[0] as Linha, new Date()) : null;
}

async function membros(oid: number) {
  const { rows } = await pool.query(`SELECT id, name AS nome, role AS papel FROM users WHERE company_id = $1 ORDER BY name`, [oid]);
  return rows as { id: number; nome: string; papel: string }[];
}

router.get("/cs/implantacoes", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  await pool.query(`UPDATE settings SET cs_desde = ((now() AT TIME ZONE 'America/Sao_Paulo')::date - 60) WHERE owner_id = $1 AND cs_desde IS NULL`, [oid]);
  await pool.query(SQL_SINCRONIZAR, [oid]);
  const [{ rows }, pessoas, { rows: desde }] = await Promise.all([
    pool.query(`${SQL_LISTA} AND (i.fase <> 'adocao' OR i.concluida_em >= now() - interval '90 days') ORDER BY i.fase_desde ASC, i.id ASC`, [oid]),
    membros(oid),
    pool.query(`SELECT cs_desde::text AS d FROM settings WHERE owner_id = $1 LIMIT 1`, [oid]),
  ]);
  const agora = new Date();
  const lista = (rows as Linha[]).map((l) => paraTela(l, agora));
  res.json({
    hoje, desde: desde[0]?.d ?? null,
    fases: FASES.map((f) => ({ id: f.id, nome: f.nome, prazo_dias: f.prazoDias, dica: f.dica })),
    sentimentos: SENTIMENTOS, canais: CANAIS_CONTATO,
    membros: pessoas,
    implantacoes: lista,
    resumo: resumoDasImplantacoes(lista.map((i) => ({ fase: i.fase, kickoffEm: i.kickoff_em, concluidaDia: i.concluida_dia, saude: i.saude })), hoje),
  });
});

router.get("/cs/implantacoes/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const i = Number.isInteger(id) ? await uma(oid, id) : null;
  if (!i) { res.status(404).json({ error: "Implantação não encontrada." }); return; }
  const [{ rows: neg }, { rows: regs }] = await Promise.all([
    pool.query(`SELECT email, telefone, obs, segmento FROM leads WHERE id = $1 AND owner_id = $2`, [i.lead_id, oid]),
    pool.query(`SELECT id, tipo, canal, texto, user_nome, created_at FROM cs_registros WHERE owner_id = $1 AND implantacao_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100`, [oid, id]),
  ]);
  const n = neg[0] as { email: string | null; telefone: string | null; obs: string | null; segmento: string | null } | undefined;
  res.json({ ...i, negocio: n ? { email: n.email, telefone: n.telefone, obs: n.obs, segmento: n.segmento } : null, registros: regs });
});

router.put("/cs/implantacoes/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const atual = Number.isInteger(id) ? await uma(oid, id) : null;
  if (!atual) { res.status(404).json({ error: "Implantação não encontrada." }); return; }
  const lido = lerAtualizacao((req.body ?? {}) as Record<string, unknown>, hojeEmBrasilia());
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const v = lido.valor;
  let novoResp: { id: number; nome: string } | null = null;
  if (v.responsavelId) {
    const p = (await membros(oid)).find((m) => m.id === v.responsavelId);
    if (!p) { res.status(400).json({ error: "O responsável precisa ser alguém da sua equipe." }); return; }
    novoResp = { id: p.id, nome: p.nome };
  }
  const sets: string[] = [], vals: unknown[] = [oid, id];
  const por = (col: string, val: unknown) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  const regs: { tipo: string; texto: string }[] = [];
  if (v.fase !== undefined && v.fase !== atual.fase) {
    por("fase", v.fase);
    sets.push("fase_desde = now()", v.fase === "adocao" ? "concluida_em = now()" : "concluida_em = NULL");
    regs.push({ tipo: "fase", texto: `Fase: ${nomeDaFase(atual.fase)} → ${nomeDaFase(v.fase)}.` });
  }
  if (v.responsavelId !== undefined && v.responsavelId !== (atual.responsavel?.id ?? null)) {
    por("responsavel_id", v.responsavelId);
    regs.push({ tipo: "responsavel", texto: novoResp ? `Responsável: ${novoResp.nome}.` : "Ficou sem responsável." });
  }
  if (v.kickoffEm !== undefined && v.kickoffEm !== atual.kickoff_em) por("kickoff_em", v.kickoffEm);
  if (v.sentimento !== undefined && v.sentimento !== atual.sentimento) {
    por("sentimento", v.sentimento);
    regs.push({ tipo: "sentimento", texto: v.sentimento ? `Sentimento do cliente: ${SENTIMENTOS[v.sentimento]}.` : "Sentimento do cliente apagado." });
  }
  if (v.notas !== undefined && v.notas !== atual.notas) por("notas", v.notas);
  if (!sets.length) { res.json(atual); return; }
  sets.push("updated_at = now()");
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`UPDATE cs_implantacoes SET ${sets.join(", ")} WHERE owner_id = $1 AND id = $2`, vals);
    for (const r of regs) {
      await c.query(`INSERT INTO cs_registros (owner_id, implantacao_id, tipo, texto, user_id, user_nome) VALUES ($1, $2, $3, $4, $5, $6)`, [oid, id, r.tipo, r.texto, quem(req), operador(req)]);
    }
    if (v.fase !== undefined && v.fase !== atual.fase) {
      await c.query(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, $2, 'CS_FASE', $3)`, [oid, operador(req), `Implantação de ${atual.cliente}: ${nomeDaFase(atual.fase)} → ${nomeDaFase(v.fase)}.`]);
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally { c.release(); }
  res.json(await uma(oid, id));
});

router.post("/cs/implantacoes/:id/contatos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const atual = Number.isInteger(id) ? await uma(oid, id) : null;
  if (!atual) { res.status(404).json({ error: "Implantação não encontrada." }); return; }
  const lido = lerContato((req.body ?? {}) as Record<string, unknown>);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO cs_registros (owner_id, implantacao_id, tipo, canal, texto, user_id, user_nome) VALUES ($1, $2, 'contato', $3, $4, $5, $6)`, [oid, id, lido.valor.canal, lido.valor.texto, quem(req), operador(req)]);
    await c.query(`UPDATE cs_implantacoes SET ultimo_contato_em = now(), updated_at = now() WHERE owner_id = $1 AND id = $2`, [oid, id]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally { c.release(); }
  res.status(201).json(await uma(oid, id));
});

// Tirar do quadro só quando o negócio deixou de ser ganho (ou foi apagado):
// se ele voltar a ser ganho, o card volta sozinho.
router.delete("/cs/implantacoes/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const atual = Number.isInteger(id) ? await uma(oid, id) : null;
  if (!atual) { res.status(404).json({ error: "Implantação não encontrada." }); return; }
  if (!atual.reaberto && !atual.sem_negocio) { res.status(409).json({ error: "O negócio continua ganho: a implantação fica no quadro." }); return; }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM cs_registros WHERE owner_id = $1 AND implantacao_id = $2`, [oid, id]);
    await c.query(`DELETE FROM cs_implantacoes WHERE owner_id = $1 AND id = $2`, [oid, id]);
    await c.query(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, $2, 'CS_REMOVIDA', $3)`, [oid, operador(req), `Implantação de ${atual.cliente} tirada do quadro (o negócio deixou de ser ganho).`]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally { c.release(); }
  res.json({ ok: true });
});

export default router;
