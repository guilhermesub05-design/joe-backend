import { Router, type IRouter, type Request } from "express";
import { pool, db, auditLogsTable } from "@workspace/db";
import { exigePlataforma, getPlatformOwnerId, ownerId, veTodasAsEmpresas } from "../lib/tenant";
import {
  CATEGORIA_TREINO, ID_PROMPT_MESTRE,
  idDoTreino, lerPromptMestre, lerTreinos, limiteDeLeitura, textoDoTreino,
} from "../lib/joe-memoria-regras";

// ─────────────────────────────────────────────────────────────────────────────
// A memória do JOE, servida pelo NOSSO servidor
//
// Antes o navegador lia e gravava `joe_memoria` direto no Supabase, com a chave
// pública escrita no index.html (ver lib/joe-memoria-regras.ts). Agora:
//
//   GET  /joe/memoria                 — quem está logado (o chat do JOE usa)
//   PUT  /joe/memoria/prompt-mestre   — só o dono da plataforma, no portal dele
//   POST /joe/memoria/treinos         — idem
//
// A memória é UMA para todas as empresas: é a personalidade do JOE em todo
// cliente. Por isso gravar não é do gestor — um gestor mudando o prompt mudaria
// o agente de todos os outros clientes, inclusive com instruções que eles
// nunca veriam.
//
// SQL escrito à mão porque a tabela nasceu no painel do Supabase, fora do
// schema do Drizzle; o ensure-schema cria uma igual quando ela não existe.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();

// O id do treino leva o milissegundo. Dois envios no mesmo milissegundo teriam
// o mesmo id e o segundo cairia na chave primária — este relógio só anda para
// frente.
let ultimoCarimbo = 0;
function carimbo(): number {
  ultimoCarimbo = Math.max(Date.now(), ultimoCarimbo + 1);
  return ultimoCarimbo;
}

/** A tabela ainda não existe (banco novo antes do primeiro boot com ela). */
function semTabela(err: unknown): boolean {
  return (err as { code?: string })?.code === "42P01";
}

async function auditar(req: Request, evento: string, detalhes: string): Promise<void> {
  // Vai para a empresa da plataforma: mudar a personalidade do JOE é assunto
  // seu, não de um cliente (mesma regra do painel de planos).
  try {
    await db.insert(auditLogsTable).values({
      ownerId: (await getPlatformOwnerId()) ?? ownerId(req),
      operador: req.user?.name ?? "Admin", evento, detalhes,
    });
  } catch (err) {
    req.log?.error?.({ err, evento }, "[joe-memoria] auditoria não gravou");
  }
}

router.get("/joe/memoria", async (req, res): Promise<void> => {
  const limite = limiteDeLeitura(req.query.limite);
  const podeEditar = veTodasAsEmpresas(req);
  try {
    const p = await pool.query("SELECT conteudo FROM joe_memoria WHERE id = $1 LIMIT 1", [ID_PROMPT_MESTRE]);
    const t = await pool.query(
      "SELECT id, conteudo, atualizado_em FROM joe_memoria WHERE categoria = $1 ORDER BY atualizado_em DESC NULLS LAST LIMIT $2",
      [CATEGORIA_TREINO, limite],
    );
    res.json({
      prompt_mestre: p.rows[0]?.conteudo ?? null,
      treinos: t.rows.map((r: { id: string; conteudo: string; atualizado_em: unknown }) => ({
        id: r.id, conteudo: r.conteudo, atualizado_em: r.atualizado_em,
      })),
      pode_editar: podeEditar,
    });
  } catch (err) {
    if (semTabela(err)) {
      res.json({ prompt_mestre: null, treinos: [], pode_editar: podeEditar });
      return;
    }
    req.log?.error?.({ err }, "[joe-memoria] leitura falhou");
    res.status(500).json({ error: "Não consegui ler a memória do JOE." });
  }
});

router.put("/joe/memoria/prompt-mestre", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const r = lerPromptMestre(req.body);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  try {
    await pool.query(
      `INSERT INTO joe_memoria (id, conteudo, categoria, atualizado_em) VALUES ($1, $2, 'sistema', now())
       ON CONFLICT (id) DO UPDATE SET conteudo = EXCLUDED.conteudo, categoria = EXCLUDED.categoria, atualizado_em = now()`,
      [ID_PROMPT_MESTRE, r.valor],
    );
  } catch (err) {
    req.log?.error?.({ err }, "[joe-memoria] prompt mestre não gravou");
    res.status(500).json({ error: "Não consegui gravar o prompt." });
    return;
  }
  await auditar(req, "JOE_PROMPT_MESTRE", `Prompt mestre do JOE alterado (${r.valor.length} caracteres)`);
  res.json({ ok: true });
});

router.post("/joe/memoria/treinos", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const r = lerTreinos(req.body);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }

  // Um INSERT só: ou o lote inteiro entra, ou nada entra.
  const agora = carimbo();
  const valores: string[] = [];
  const params: string[] = [CATEGORIA_TREINO];
  r.valor.forEach((item, k) => {
    params.push(idDoTreino(agora, k), textoDoTreino(item));
    valores.push(`($${params.length - 1}, $${params.length}, $1, now())`);
  });
  try {
    await pool.query(`INSERT INTO joe_memoria (id, conteudo, categoria, atualizado_em) VALUES ${valores.join(", ")}`, params);
  } catch (err) {
    req.log?.error?.({ err }, "[joe-memoria] treinos não gravaram");
    res.status(500).json({ error: "Não consegui gravar os treinos." });
    return;
  }
  await auditar(req, "JOE_TREINO", `${r.valor.length} treino(s) gravado(s) na memória do JOE`);
  res.status(201).json({ ok: true, gravados: r.valor.length });
});

export default router;
