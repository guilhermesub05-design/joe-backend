// A atividade da equipe (melhorias-67): o que cada pessoa fez no período (o Histórico dos negócios, as visitas, os
// e-mails, as sequências começadas), quem está parado e os negócios abertos sem contato com o cliente há dias.
// A gestão vê a equipe toda; o vendedor, só a linha dele e os negócios dele (o mesmo alcance do Kanban).
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { COLUNAS, TIPOS_DE_CONTATO, inicioDaAtividade, lerMinimoDeDias, montarPainel, quemFez, semContato } from "../lib/atividade-regras";

const router: IRouter = Router();

router.get("/atividade", async (req, res): Promise<void> => {
  const oid = ownerId(req), a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  const q = (req.query ?? {}) as Record<string, unknown>;
  const { periodo, desde } = inicioDaAtividade(q.periodo);
  const minimo = lerMinimoDeDias(q.dias);
  const soEu = a.tipo === "meus", eu = quemFez(req.user?.name) ?? "";
  const [pessoas, contagens, sequencias, ultimas, negocios] = await Promise.all([
    soEu ? Promise.resolve({ rows: [{ nome: eu, papel: req.user?.role ?? null }] })
      // A equipe de vendas: quem vende ou cuida de quem vende (o Diretor Financeiro fica de fora) e já entrou no JOE
      // (o convite pendente não é "parado"). Quem aparece no Histórico ganha a linha de qualquer jeito.
      : pool.query(`SELECT name AS nome, role AS papel FROM users WHERE company_id = $1 AND role IN ('diretor', 'gestor', 'vendedor')
                     AND convite_token_hash IS NULL ORDER BY name LIMIT 300`, [oid]),
    pool.query(`SELECT operador AS quem, tipo, count(*)::int AS n FROM lead_history WHERE owner_id = $1 AND created_at >= $2 GROUP BY operador, tipo`, [oid, desde]),
    pool.query(`SELECT u.name AS quem, count(*)::int AS n FROM email_sequencia_leads i JOIN users u ON u.id = i.user_id
                 WHERE i.owner_id = $1 AND i.iniciado_em >= $2 GROUP BY u.name`, [oid, desde]),
    pool.query(`SELECT operador AS quem, max(created_at) AS ultima FROM lead_history WHERE owner_id = $1 AND created_at >= now() - interval '90 days' GROUP BY operador`, [oid]),
    pool.query(
      `SELECT l.id, l.nome, l.empresa, l.valor, s.name AS vendedor, b.title AS etapa, l.data_criacao AS criado,
              (SELECT max(h.created_at) FROM lead_history h WHERE h.lead_id = l.id AND h.tipo = ANY($3::text[])) AS ultimo
         FROM leads l LEFT JOIN sellers s ON s.id = l.seller_id LEFT JOIN board_lists b ON b.id = l.list_id
        WHERE l.owner_id = $1 AND l.closed_at IS NULL AND coalesce(b.is_won, false) = false AND coalesce(b.is_lost, false) = false
          -- Issue #35: o ganho sem coluna (estágio "ganho") e o que está no Histórico não são negócios abertos.
          AND coalesce(l.estagio::text, '') NOT IN ('ganho', 'perdido') AND l.arquivado_em IS NULL
          AND ($2::int IS NULL OR l.seller_id = $2)
        LIMIT 5000`, [oid, soEu ? a.sellerId : null, TIPOS_DE_CONTATO]),
  ]);
  const painel = montarPainel({ pessoas: pessoas.rows, contagens: contagens.rows, sequencias: sequencias.rows, ultimas: ultimas.rows });
  let { linhas, equipe } = painel;
  if (soEu) {
    linhas = linhas.filter((l) => l.nome.toLocaleLowerCase("pt-BR") === eu.toLocaleLowerCase("pt-BR"));
    equipe = { total: linhas.reduce((s, l) => s + l.total, 0), ...Object.fromEntries(COLUNAS.map((c) => [c, linhas.reduce((s, l) => s + l[c], 0)])) } as typeof equipe;
  }
  res.json({ periodo, desde, dias: minimo, so_eu: soEu, linhas, equipe, sem_contato: semContato(negocios.rows, minimo) });
});

export default router;
