// ─────────────────────────────────────────────────────────────────────────────
// O PROJETO ANTIGO do Supabase — o que a página publicava, e a memória do JOE
//
// POR QUE ISTO EXISTE
//
// O index.html antigo falava direto com um projeto Supabase que NÃO é o banco
// do JOE (o do DATABASE_URL): o fawlkclucetqadcaqsnu. A chave desse projeto
// estava escrita na página, então tudo o que ela alcança lá está aberto para
// qualquer pessoa — ler e, onde a página gravava, gravar. É lá que mora a
// memória do JOE (prompt mestre + treinos), e a versão nova lê a memória do
// banco do JOE, pelo servidor. Publicar sem trazê-la deixa o JOE com o prompt
// padrão.
//
// Este script:
//   1. mostra o que QUALQUER UM lê no projeto antigo com a chave da página;
//   2. mostra a memória do JOE que está lá (para você reconhecer o texto);
//   3. com --copiar-memoria, copia essa memória para o banco do JOE.
//
// Fala com o projeto antigo pela mesma porta que a página usava (a API REST,
// com a chave que já estava nela), então não precisa da senha daquele projeto.
// Não imprime a chave. No projeto antigo não grava nada. No banco do JOE só
// grava com --copiar-memoria, e só na tabela joe_memoria (numa transação: ou
// copia tudo, ou nada). Rodar de novo é seguro: o registro que já está no
// banco do JOE só é trocado pelo do projeto antigo se o de lá for mais novo.
//
// Como rodar (a partir de joe-backend/artifacts/api-server), LOGO ANTES do deploy:
//   node --env-file=.env ../../lib/db/projeto-antigo.mjs                     (ensaio)
//   node --env-file=.env ../../lib/db/projeto-antigo.mjs --copiar-memoria
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PROJETO_DO_INDEX_ANTIGO, TRANCA_SQL, configDoPool, projetoDaConexao } from "./supabase-exposto.mjs";

/**
 * A tabela da memória, com o MESMO texto do ensure-schema.ts (o servidor a cria
 * igual no boot; o teste tranca-sincronizada.test.ts confere que não divergem).
 */
export const DDL_JOE_MEMORIA = `CREATE TABLE IF NOT EXISTS "joe_memoria" (
        "id" text PRIMARY KEY NOT NULL,
        "conteudo" text NOT NULL,
        "categoria" text,
        "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);`;

/** Onde a chave do projeto antigo ainda está escrita (relativo a artifacts/api-server). */
export const ARQUIVOS_COM_A_CHAVE = [
  "public/index-1.html",
  "public/index-2.html",
  "public/index.html.bak",
  "../../../artifacts/api-server/public/index.html", // a cópia de deploy, em b2b-app
];

const ID_PROMPT_MESTRE = "prompt_mestre";
const CATEGORIA_TREINO = "treinamento";
/**
 * Registro sem data no projeto antigo: data fixa (no formato de toISOString,
 * para comparar como texto), para rodar de novo não "atualizar" à toa.
 */
const SEM_DATA = "2000-01-01T00:00:00.000Z";

/**
 * A chave pública do projeto antigo, de um dos arquivos velhos. Só aceita o
 * arquivo que fala com O projeto antigo — assim nunca pega chave de outro.
 * `ler(arquivo)` devolve o texto ou lança.
 */
export function acharChave(ler, arquivos = ARQUIVOS_COM_A_CHAVE) {
  for (const arquivo of arquivos) {
    let texto;
    try { texto = ler(arquivo); } catch { continue; }
    if (!texto.includes(`${PROJETO_DO_INDEX_ANTIGO}.supabase.co`)) continue;
    const m = texto.match(/sb_publishable_[A-Za-z0-9_-]{16,}/) ?? texto.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    if (m) return { chave: m[0], arquivo };
  }
  return null;
}

/** Chamada à API REST do projeto antigo, do mesmo jeito que a página fazia. */
function rest(base, chave) {
  return (caminho, opcoes = {}) => fetch(`${base}/rest/v1/${caminho}`, {
    method: opcoes.method ?? "GET",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, ...(opcoes.headers ?? {}) },
  });
}

const totalDoContentRange = (v) => {
  const n = Number(String(v ?? "").split("/")[1]);
  return Number.isFinite(n) ? n : null;
};

/**
 * O que qualquer um lê lá: a lista que a própria API publica (se publicar) e,
 * nome por nome, as tabelas do JOE + joe_memoria. Só conta linhas (HEAD, sem
 * baixar dado nenhum). Devolve
 * { apiRecusou, status, mensagem, visiveis: [{tabela, linhas}], naoExistem, semAcesso }.
 */
export async function oQueQualquerUmLe(chamar, nomes) {
  // A chave ainda abre a API? Com chave válida, uma tabela que não existe
  // responde 404; com chave trocada ou API desligada, vem outra coisa.
  const sonda = await chamar("joe_sonda_que_nao_existe?select=*");
  if (sonda.status !== 404) {
    let mensagem = "";
    try { mensagem = String((await sonda.json())?.message ?? ""); } catch { /* sem corpo */ }
    return { apiRecusou: true, status: sonda.status, mensagem, visiveis: [], naoExistem: 0, semAcesso: [] };
  }
  await sonda.arrayBuffer().catch(() => {});

  const candidatas = new Set([...nomes, "joe_memoria"]);
  try {
    const r = await chamar("", { headers: { Accept: "application/openapi+json" } });
    if (r.ok) {
      const spec = await r.json();
      for (const p of Object.keys(spec?.paths ?? {})) {
        const nome = p.replace(/^\//, "");
        if (nome && !nome.startsWith("rpc/")) candidatas.add(nome);
      }
    } else {
      await r.arrayBuffer().catch(() => {});
    }
  } catch { /* a lista é um extra; a sondagem abaixo basta */ }

  const visiveis = [], semAcesso = [];
  let naoExistem = 0;
  for (const tabela of [...candidatas].sort()) {
    const r = await chamar(`${encodeURIComponent(tabela)}?select=*`, { method: "HEAD", headers: { Prefer: "count=exact" } });
    if (r.ok) visiveis.push({ tabela, linhas: totalDoContentRange(r.headers.get("content-range")) });
    else if (r.status === 404) naoExistem++;
    else semAcesso.push(tabela);
  }
  return { apiRecusou: false, visiveis, naoExistem, semAcesso };
}

/** Todos os registros de joe_memoria no projeto antigo, de mil em mil. */
export async function lerMemoria(chamar) {
  const linhas = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await chamar(`joe_memoria?select=*&order=id.asc&offset=${offset}&limit=1000`);
    if (!r.ok) throw new Error(`a API do projeto antigo respondeu ${r.status} ao ler joe_memoria`);
    const pagina = await r.json();
    linhas.push(...pagina);
    if (pagina.length < 1000) return linhas;
  }
}

/** Só o que dá para gravar, um por id (o mais novo), com a data que existir. */
export function prepararLinhas(linhas) {
  const porId = new Map();
  let ignoradas = 0;
  for (const l of linhas) {
    const id = typeof l?.id === "string" ? l.id : l?.id != null ? String(l.id) : "";
    const conteudo = typeof l?.conteudo === "string" ? l.conteudo : "";
    if (!id || !conteudo.trim()) { ignoradas++; continue; }
    const data = l.atualizado_em ?? l.created_at ?? null;
    const quando = data && !Number.isNaN(Date.parse(data)) ? new Date(data).toISOString() : SEM_DATA;
    const atual = porId.get(id);
    if (!atual || atual.quando < quando) porId.set(id, { id, conteudo, categoria: l.categoria ?? null, quando });
  }
  return { linhas: [...porId.values()], ignoradas };
}

const dia = (iso) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** A memória em poucas linhas, para você reconhecer o texto (e notar se alguém mexeu). */
export function resumoDaMemoria(linhas) {
  const prompt = linhas.find((l) => l.id === ID_PROMPT_MESTRE);
  const treinos = linhas.filter((l) => l.categoria === CATEGORIA_TREINO);
  const outras = linhas.length - treinos.length - (prompt ? 1 : 0);
  const saida = [];
  if (prompt) {
    saida.push(`  Prompt mestre: ${prompt.conteudo.length.toLocaleString("pt-BR")} caracteres, alterado em ${dia(prompt.quando)}.`);
    saida.push(`    Começa assim: "${prompt.conteudo.replace(/\s+/g, " ").trim().slice(0, 110)}${prompt.conteudo.length > 110 ? "…" : ""}"`);
  } else {
    saida.push("  Prompt mestre: não há (o JOE usa o prompt padrão).");
  }
  if (treinos.length) {
    const datas = treinos.map((t) => t.quando).filter((q) => q !== SEM_DATA).sort();
    saida.push(datas.length
      ? `  Treinos: ${treinos.length}, de ${dia(datas[0]).slice(0, 10)} a ${dia(datas.at(-1)).slice(0, 10)} (o mais recente: ${dia(datas.at(-1))}).`
      : `  Treinos: ${treinos.length}, sem data.`);
  } else {
    saida.push("  Treinos: nenhum.");
  }
  if (outras > 0) saida.push(`  Outros registros: ${outras} (também são copiados).`);
  return saida;
}

/**
 * Copia para o banco do JOE, numa transação. `q` é a query DENTRO da transação.
 * Devolve { novos, atualizados, mantidos }.
 */
export async function copiarMemoria(q, linhas) {
  await q(DDL_JOE_MEMORIA);
  await q(TRANCA_SQL); // a tabela nova nasce fechada para a chave pública, como as outras
  let novos = 0, atualizados = 0;
  for (let i = 0; i < linhas.length; i += 200) {
    const lote = linhas.slice(i, i + 200);
    const params = [];
    const valores = lote.map((l, k) => {
      params.push(l.id, l.conteudo, l.categoria, l.quando);
      return `($${k * 4 + 1}, $${k * 4 + 2}, $${k * 4 + 3}, $${k * 4 + 4}::timestamptz)`;
    });
    const { rows } = await q(
      `INSERT INTO joe_memoria (id, conteudo, categoria, atualizado_em) VALUES ${valores.join(", ")}
       ON CONFLICT (id) DO UPDATE SET conteudo = EXCLUDED.conteudo, categoria = EXCLUDED.categoria, atualizado_em = EXCLUDED.atualizado_em
        WHERE joe_memoria.atualizado_em < EXCLUDED.atualizado_em
       RETURNING (xmax = 0) AS novo`,
      params,
    );
    for (const r of rows) (r.novo ? novos++ : atualizados++);
  }
  return { novos, atualizados, mantidos: linhas.length - novos - atualizados };
}

/**
 * Tudo junto. `chamar` fala com a API do projeto antigo; `query` e `transacao`
 * com o banco do JOE. Devolve o que achou e o que fez.
 */
export async function executar({ chamar, query, transacao, projetoDoBanco, origemDaChave, copiar = false, escrever = console.log }) {
  if (projetoDoBanco === PROJETO_DO_INDEX_ANTIGO) {
    escrever(`O DATABASE_URL aponta para o próprio projeto antigo (${PROJETO_DO_INDEX_ANTIGO}). Não há o que copiar.`);
    return { copiado: null };
  }
  const { rows: tabelasDoJoe } = await query(
    `SELECT c.relname AS nome FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') ORDER BY 1`);
  const nomes = tabelasDoJoe.map((t) => t.nome);

  escrever(`Projeto antigo (${PROJETO_DO_INDEX_ANTIGO}), com a chave que estava na página (achada em ${origemDaChave}):`);
  const exposicao = await oQueQualquerUmLe(chamar, nomes);
  if (exposicao.apiRecusou) {
    escrever(`  A API do projeto antigo não abriu com essa chave (${exposicao.status}${exposicao.mensagem ? `: ${exposicao.mensagem}` : ""}).`);
    escrever("  A chave foi trocada ou a Data API dele está desligada: por ela, ninguém lê mais nada lá — e daqui não dá para copiar.");
    return { exposicao, copiado: null };
  }
  const dadosDoJoe = exposicao.visiveis.filter((v) => v.tabela !== "joe_memoria");
  const memoria = exposicao.visiveis.find((v) => v.tabela === "joe_memoria");
  escrever(`  Qualquer pessoa lê: ${exposicao.visiveis.length ? exposicao.visiveis.map((v) => `${v.tabela} (${v.linhas ?? "?"} linha(s))`).join(", ") : "nada"}.`);
  if (exposicao.semAcesso.length) escrever(`  Existem lá, mas a chave não lê: ${exposicao.semAcesso.join(", ")}.`);
  if (dadosDoJoe.length) {
    escrever("  !! Há dados do JOE abertos no projeto antigo. Copie a memória (--copiar-memoria) e desligue a Data API");
    escrever("     dele AGORA, sem esperar o deploy: até publicar, o JOE só fica com o prompt padrão.");
  } else {
    escrever(`  Das ${nomes.length} tabelas do banco do JOE, nenhuma está aberta lá — o projeto antigo expõe só a memória do JOE.`);
  }
  if (!memoria) {
    escrever("  A memória do JOE não está legível lá. Nada a copiar.");
    return { exposicao, copiado: null };
  }

  const { linhas, ignoradas } = prepararLinhas(await lerMemoria(chamar));
  escrever(`\nMemória do JOE no projeto antigo: ${linhas.length} registro(s)${ignoradas ? ` (+${ignoradas} vazio(s) ou sem id, ignorado(s))` : ""}.`);
  for (const l of resumoDaMemoria(linhas)) escrever(l);
  escrever("  Qualquer pessoa com a chave também podia GRAVAR nessa tabela: confira se o texto acima é o seu.");

  const destino = projetoDoBanco ?? "o do DATABASE_URL";
  if (!copiar) {
    escrever(`\nENSAIO: nada foi copiado. Para copiar para o banco do JOE (${destino}), rode de novo com --copiar-memoria.`);
    return { exposicao, linhas, copiado: null };
  }
  const r = await transacao((q) => copiarMemoria(q, linhas));
  escrever(`\nCopiado para o banco do JOE (${destino}): ${linhas.length} registro(s) — ${r.novos} novo(s), ${r.atualizados} atualizado(s), ${r.mantidos} mantido(s) (o daqui era igual ou mais novo).`);
  escrever(`Depois do deploy, nada mais usa o projeto antigo. Feche a API dele: Supabase → projeto ${PROJETO_DO_INDEX_ANTIGO} →`);
  escrever("Integrations → Data API → desligue Enable Data API. A chave que ficou na página velha deixa de abrir qualquer coisa.");
  return { exposicao, linhas, copiado: r };
}

// ── Execução direta ─────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const OPCOES = ["--copiar-memoria"];
  const pedidas = process.argv.slice(2);
  const estranhas = pedidas.filter((o) => !OPCOES.includes(o));
  if (estranhas.length) {
    console.error(`Opção desconhecida: ${estranhas.join(" ")}. A que existe: ${OPCOES.join(" ")}. Nada foi feito.`);
    process.exit(1);
  }
  const url = process.env.DATABASE_URL?.trim() || process.env.SUPABASE_URL?.trim();
  if (!url || !/^postgres(ql)?:\/\//i.test(url)) {
    console.error("Não achei DATABASE_URL. Confira o caminho do --env-file.");
    process.exit(1);
  }
  const achada = process.env.SUPABASE_ANTIGO_KEY?.trim()
    ? { chave: process.env.SUPABASE_ANTIGO_KEY.trim(), arquivo: "SUPABASE_ANTIGO_KEY" }
    : acharChave((arquivo) => readFileSync(resolve(process.cwd(), arquivo), "utf8"));
  if (!achada) {
    console.error(`Não achei a chave do projeto antigo em ${ARQUIVOS_COM_A_CHAVE.join(", ")}.`);
    console.error("Rode a partir de joe-backend/artifacts/api-server, ou passe a chave em SUPABASE_ANTIGO_KEY.");
    process.exit(1);
  }
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    console.error("Não encontrei o pg. Rode 'pnpm install' na raiz do joe-backend e tente de novo.");
    process.exit(1);
  }
  const base = (process.env.SUPABASE_ANTIGO_URL?.trim() || `https://${PROJETO_DO_INDEX_ANTIGO}.supabase.co`).replace(/\/+$/, "");
  const pool = new pg.Pool(configDoPool(url));
  const transacao = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await fn((sql, params) => client.query(sql, params));
      await client.query("COMMIT");
      return r;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };
  try {
    await executar({
      chamar: rest(base, achada.chave),
      query: (sql, params) => pool.query(sql, params),
      transacao,
      projetoDoBanco: projetoDaConexao(url),
      origemDaChave: achada.arquivo,
      copiar: pedidas.includes("--copiar-memoria"),
    });
  } catch (err) {
    // Nem a mensagem do pg nem a do fetch carregam a senha ou a chave.
    console.error("Falhou:", err?.message ?? err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
