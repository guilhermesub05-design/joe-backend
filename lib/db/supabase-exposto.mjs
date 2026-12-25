// ─────────────────────────────────────────────────────────────────────────────
// A API pública do Supabase alcança alguma tabela do JOE?
//
// POR QUE ISTO EXISTE
//
// O Supabase publica toda tabela do schema public numa API REST
// (https://<projeto>.supabase.co/rest/v1/<tabela>). A chave que abre essa API
// para visitantes é a "publishable"/anon — pública por definição — e ela estava
// escrita no index.html. Tabela criada por SQL, como todas as do JOE, nasce com
// RLS DESLIGADO e com acesso concedido aos papéis anon e authenticated. Se foi
// o caso aqui, qualquer pessoa que abrisse a página podia ler users (hash de
// senha), sessions (os tokens de login, que valem como a senha), settings (as
// chaves de API dos clientes) e o CRM inteiro de todas as empresas.
//
// O servidor novo tranca isso no boot (ensure-schema.ts). Este script mostra
// como o banco está AGORA — rode antes do deploy, para saber se esteve aberto,
// e depois, para conferir que fechou.
//
// O QUE ELE FAZ E NÃO FAZ
//
// Sem opção nenhuma, só LÊ o catálogo do Postgres (quem tem acesso a quê). Não
// lê nenhuma linha de dado de cliente, não imprime a connection string, a senha
// nem chave nenhuma. De auth.users (contas do Supabase Auth, que o JOE não usa)
// mostra só quantas existem e os e-mails, porque conta ali é sinal de alguém
// que se cadastrou para ganhar o papel "authenticated".
//
// Muda o banco só quando você pede:
//   --trancar            fecha a API pública AGORA, sem esperar o deploy. É o
//                        mesmo bloco que o servidor novo roda no boot
//                        (ensure-schema.ts — um teste garante que é igual).
//                        Não apaga nem altera dado: liga o RLS e tira as
//                        permissões de anon/authenticated. O servidor conecta
//                        como dono das tabelas e continua lendo tudo.
//   --encerrar-sessoes   apaga todas as sessões de login. Todo mundo, você
//                        também, precisa entrar de novo; nada mais se perde.
//
// Como rodar (a partir de joe-backend/artifacts/api-server):
//   node --env-file=.env ../../lib/db/supabase-exposto.mjs
//   node --env-file=.env ../../lib/db/supabase-exposto.mjs --trancar --encerrar-sessoes
// ─────────────────────────────────────────────────────────────────────────────
import { pathToFileURL } from "node:url";

/** O projeto com que o index.html antigo falava direto (a URL era pública). */
export const PROJETO_DO_INDEX_ANTIGO = "fawlkclucetqadcaqsnu";

/**
 * O "ref" do projeto Supabase a partir da connection string, sem a senha.
 * Conexão direta: db.<ref>.supabase.co. Pooler: usuário postgres.<ref>.
 */
export function projetoDaConexao(url) {
  try {
    const u = new URL(url);
    const host = u.hostname || "";
    const m1 = host.match(/^db\.([a-z0-9]+)\.supabase\.co$/i);
    if (m1) return m1[1];
    const m2 = decodeURIComponent(u.username || "").match(/^[a-z_]+\.([a-z0-9]+)$/i);
    if (m2 && /supabase\.(com|co)$/i.test(host)) return m2[1];
    return null;
  } catch {
    return null;
  }
}

const SENSIVEIS = {
  users: "e-mails e hash de senha de todo mundo",
  sessions: "os TOKENS de login — com um deles se entra na conta sem senha",
  settings: "chaves de API dos clientes (WhatsApp, HubSpot, Meta, Google, IA) e senha de e-mail",
  companies: "a carteira de clientes",
  leads: "o funil de todas as empresas",
  contacts: "a base de contatos de todas as empresas",
  joe_memoria: "a personalidade do JOE — com escrita, dava para reescrevê-la",
};

/**
 * A tranca da API pública — o MESMO texto do bloco que o servidor roda no boot
 * (SEGURANCA_SQL em artifacts/api-server/src/lib/ensure-schema.ts; o teste
 * tranca-sincronizada.test.ts falha se os dois se separarem). Liga o RLS e
 * tira as permissões de anon/authenticated em tudo que é do papel conectado,
 * e faz o mesmo com os privilégios padrão, para a próxima tabela não nascer
 * aberta. Não apaga nem altera dado nenhum.
 */
export const TRANCA_SQL = `DO $tranca$
DECLARE
  obj record;
  papeis text;
BEGIN
  SELECT string_agg(quote_ident(rolname), ', ') INTO papeis
  FROM pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOR obj IN
    SELECT c.relname, c.relkind, c.relrowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND pg_has_role(c.relowner, 'USAGE')
  LOOP
    BEGIN
      IF obj.relkind IN ('r', 'p') AND NOT obj.relrowsecurity THEN
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', obj.relname);
      END IF;
      IF papeis IS NOT NULL THEN
        IF obj.relkind = 'S' THEN
          EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %s', obj.relname, papeis);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s', obj.relname, papeis);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[tranca] % ficou como estava: %', obj.relname, SQLERRM;
    END;
  END LOOP;

  IF papeis IS NOT NULL THEN
    BEGIN
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %s', papeis);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', papeis);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %s', papeis);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[tranca] privilegios padrao ficaram como estavam: %', SQLERRM;
    END;
  END IF;
END
$tranca$;`;

/** Quantas tabelas/views a chave pública alcança agora (a conta do log do boot). */
const CONFERE_SQL = `
SELECT
  count(*) FILTER (WHERE c.relkind IN ('r', 'p') AND NOT c.relrowsecurity)::int AS sem_rls,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname IN ('anon', 'authenticated')
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  ))::int AS abertas
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`;

export async function contarAbertas(query) {
  const { rows: [r] } = await query(CONFERE_SQL);
  return { abertas: r?.abertas ?? 0, semRls: r?.sem_rls ?? 0 };
}

export async function trancar(query) {
  await query(TRANCA_SQL);
}

/** Apaga todas as sessões de login e diz quantas eram. */
export async function encerrarSessoes(query) {
  const { rows: [r] } = await query(`WITH d AS (DELETE FROM sessions RETURNING 1) SELECT count(*)::int AS n FROM d`);
  return r?.n ?? 0;
}

/** O veredito sobre o projeto, numa linha — vai também no FIM da saída, que é o que fica na tela. */
export function linhaDoProjeto(projeto) {
  if (!projeto) return "PROJETO: não reconheci um projeto Supabase na connection string (pode ser outro Postgres).";
  return projeto === PROJETO_DO_INDEX_ANTIGO
    ? `PROJETO: ${projeto} — o MESMO que o index.html antigo usava: a chave que abria estas tabelas estava na página pública do joeapp.com.br.`
    : `PROJETO: ${projeto} — DIFERENTE do que o index.html antigo usava (${PROJETO_DO_INDEX_ANTIGO}): a memória do JOE (tela Treinar) está naquele outro projeto.`;
}

/**
 * A mesma configuração de conexão do servidor (lib/db/src/index.ts): sem
 * sslmode na URL e com host remoto, conecta com TLS sem verificar a CA, que é o
 * que os poolers do Supabase exigem. Se o app conecta, o script conecta.
 */
export function configDoPool(url) {
  try {
    const u = new URL(url);
    const local = ["localhost", "127.0.0.1", "::1"].includes(u.hostname);
    if (local || u.searchParams.has("sslmode")) return { connectionString: url, connectionTimeoutMillis: 10_000 };
    return { connectionString: url, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10_000 };
  } catch {
    return { connectionString: url };
  }
}

const privs = (s, i, u, d) => [s && "ler", i && "inserir", u && "alterar", d && "apagar"].filter(Boolean).join("/") || "—";

/**
 * `feito` descreve o que esta execução mudou no banco (--trancar /
 * --encerrar-sessoes), para o fim da saída dizer: { trancou, antes, depois, sessoes }.
 */
export async function relatorio({ query, escrever = console.log, projeto = null, feito = {} }) {
  const achados = { abertas: [], viewsAbertas: [], funcoesAbertas: [], semRls: [], contasAuth: null, bucketsPublicos: [] };

  if (projeto) {
    const mesmo = projeto === PROJETO_DO_INDEX_ANTIGO;
    escrever(`Projeto Supabase deste banco: ${projeto}${mesmo ? " — o MESMO que o index.html antigo usava." : ` — DIFERENTE do que o index.html antigo usava (${PROJETO_DO_INDEX_ANTIGO}).`}`);
    if (!mesmo) {
      escrever("  Atenção: a memória do JOE (joe_memoria) que a tela Treinar gravava está no OUTRO projeto.");
      escrever("  Rode este script também com a connection string daquele projeto.");
    }
  } else {
    escrever("Não reconheci um projeto Supabase na connection string (pode ser outro Postgres).");
  }

  const { rows: [eu] } = await query(
    `SELECT current_user AS papel, r.rolsuper AS super, r.rolbypassrls AS bypass
       FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const { rows: papeis } = await query(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`);
  const temPublicos = papeis.length > 0;
  escrever(`O servidor conecta como "${eu?.papel}"${eu?.super ? " (superusuário)" : ""}${eu?.bypass ? " (passa por cima do RLS)" : ""}.`);
  if (!temPublicos) {
    escrever("Não existem os papéis anon/authenticated: este banco não tem a API pública do Supabase. Nada a fazer aqui.");
    fechamento(escrever, projeto, feito, 0);
    return achados;
  }

  const { rows: tabelas } = await query(`
    SELECT c.relname AS nome, c.relkind AS tipo, pg_get_userbyid(c.relowner) AS dono,
           c.relrowsecurity AS rls,
           pg_has_role(c.relowner, 'USAGE') AS e_do_servidor,
           has_table_privilege('anon', c.oid, 'SELECT') AS a_s, has_table_privilege('anon', c.oid, 'INSERT') AS a_i,
           has_table_privilege('anon', c.oid, 'UPDATE') AS a_u, has_table_privilege('anon', c.oid, 'DELETE') AS a_d,
           ${papeis.some((p) => p.rolname === "authenticated")
             ? `has_table_privilege('authenticated', c.oid, 'SELECT') AS u_s, has_table_privilege('authenticated', c.oid, 'INSERT') AS u_i,
                has_table_privilege('authenticated', c.oid, 'UPDATE') AS u_u, has_table_privilege('authenticated', c.oid, 'DELETE') AS u_d,`
             : "false AS u_s, false AS u_i, false AS u_u, false AS u_d,"}
           (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS politicas,
           (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
               AND p.roles && ARRAY['public', 'anon', 'authenticated']::name[]) AS politicas_publicas
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     ORDER BY c.relname`);

  escrever(`\n${tabelas.length} tabela(s)/view(s) no schema public:\n`);
  for (const t of tabelas) {
    const anon = privs(t.a_s, t.a_i, t.a_u, t.a_d);
    const auth = privs(t.u_s, t.u_i, t.u_u, t.u_d);
    const temPriv = anon !== "—" || auth !== "—";
    const ehTabela = t.tipo === "r" || t.tipo === "p";
    let situacao;
    if (!temPriv) situacao = "FECHADA";
    else if (!ehTabela) situacao = "ABERTA (view: não obedece RLS)";
    else if (!t.rls) situacao = "ABERTA (RLS desligado)";
    else if (t.politicas_publicas > 0) situacao = "ABERTA POR POLÍTICA";
    else situacao = "fechada pelo RLS (sem política), mas com permissão concedida";

    if (ehTabela && !t.rls) achados.semRls.push(t.nome);
    if (situacao.startsWith("ABERTA")) (ehTabela ? achados.abertas : achados.viewsAbertas).push(t.nome);

    const marca = situacao.startsWith("ABERTA") ? "!!" : "  ";
    escrever(`${marca} ${t.nome.padEnd(28)} ${situacao}`);
    if (temPriv) escrever(`     anon: ${anon} · authenticated: ${auth} · RLS ${t.rls ? "ligado" : "desligado"} · políticas: ${t.politicas}`);
    if (!t.e_do_servidor) escrever(`     dono: ${t.dono} — o servidor NÃO consegue trancar esta (não é dele).`);
    if (situacao.startsWith("ABERTA") && SENSIVEIS[t.nome]) escrever(`     o que estava exposto: ${SENSIVEIS[t.nome]}`);
  }

  const { rows: funcoes } = await query(`
    SELECT p.proname AS nome, p.prosecdef AS definer
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE')
     ORDER BY p.proname`);
  if (funcoes.length) {
    escrever(`\nFunções do schema public que a chave pública consegue chamar (/rest/v1/rpc/...): ${funcoes.length}`);
    for (const f of funcoes) {
      escrever(`   ${f.nome}${f.definer ? "  — SECURITY DEFINER: roda com o poder de quem a criou, confira o que ela faz" : ""}`);
      achados.funcoesAbertas.push(f.nome);
    }
  }

  // Contas do Supabase Auth. O JOE não usa o Supabase Auth — tem login próprio.
  // Conta aqui é alguém que se cadastrou pela API do Supabase (com a chave
  // pública) e ganhou o papel "authenticated".
  try {
    const { rows: [a] } = await query(`SELECT count(*)::int AS n, min(created_at) AS primeira, max(created_at) AS ultima FROM auth.users`);
    achados.contasAuth = a?.n ?? 0;
    if (a?.n) {
      const { rows: quem } = await query(`SELECT email, created_at FROM auth.users ORDER BY created_at DESC LIMIT 10`);
      escrever(`\nATENÇÃO: ${a.n} conta(s) no Supabase Auth, que o JOE não usa. Pode ser alguém que se cadastrou`);
      escrever(`pela API pública para ganhar o papel "authenticated". Mais recentes:`);
      for (const q of quem) escrever(`   ${q.email ?? "(sem e-mail)"}  — ${new Date(q.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`);
      escrever(`Se não foi você: Authentication → Users no painel do Supabase, e desligue o cadastro em Authentication → Sign In / Providers.`);
    } else {
      escrever(`\nSupabase Auth: nenhuma conta (bom — ninguém se cadastrou pela API pública).`);
    }
  } catch {
    escrever(`\n(Não consegui ler auth.users com este papel — confira em Authentication → Users no painel.)`);
  }

  try {
    const { rows: b } = await query(`SELECT name FROM storage.buckets WHERE public = true ORDER BY name`);
    achados.bucketsPublicos = b.map((x) => x.name);
    if (b.length) escrever(`\nBuckets PÚBLICOS no Storage (qualquer um baixa os arquivos sabendo o nome): ${b.map((x) => x.name).join(", ")}`);
  } catch { /* sem Storage */ }

  try {
    const { rows: [m] } = await query(`SELECT count(*)::int AS n FROM joe_memoria`);
    escrever(`\nMemória do JOE (joe_memoria) neste banco: ${m?.n ?? 0} registro(s).`);
  } catch {
    escrever(`\nMemória do JOE (joe_memoria): a tabela não existe neste banco (o servidor novo cria vazia no boot).`);
  }

  escrever("");
  const abertas = achados.abertas.length + achados.viewsAbertas.length;
  if (abertas) {
    escrever(`RESUMO: ${abertas} tabela(s)/view(s) ABERTA(S) para a chave pública do Supabase.`);
    if (feito.trancou) {
      escrever("  A tranca rodou e estas continuaram abertas: veja acima as marcadas com !! e o dono de cada uma.");
    } else {
      escrever("  1. Feche agora: rode de novo com --trancar --encerrar-sessoes (o servidor novo também tranca no boot).");
      escrever("  2. Como esteve aberto, trate como vazado: troque as chaves de API guardadas em settings e a senha do banco.");
      escrever("  3. Os logs de acesso ficam no painel do Supabase: Logs → API (filtre por /rest/v1/).");
    }
  } else {
    escrever("RESUMO: nenhuma tabela aberta para a chave pública do Supabase.");
  }
  fechamento(escrever, projeto, feito, abertas);
  return achados;
}

/** As últimas linhas da saída — as que continuam na tela depois que a lista rola. */
function fechamento(escrever, projeto, feito, abertasAgora) {
  if (feito.trancou) escrever(`Tranca aplicada agora — antes: ${feito.antes} aberta(s) · depois: ${feito.depois} aberta(s).`);
  if (feito.sessoes != null) {
    escrever(`Sessões encerradas agora: ${feito.sessoes}. Todo mundo, você também, precisa entrar de novo.`);
    if (!feito.trancou && abertasAgora > 0) escrever("  Atenção: com a API ainda aberta, as sessões novas também podem ser lidas. Rode com --trancar.");
  }
  if (feito.trancou && feito.antes > 0) {
    escrever("Como esteve aberto, trate como vazado: troque as chaves de API guardadas em settings e a senha do banco,");
    escrever("e confira já Logs → API no painel do Supabase (o plano Free guarda só 1 dia de log; o Pro, 7).");
  }
  escrever(linhaDoProjeto(projeto));
}

// ── Execução direta ─────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Opção digitada errado não pode virar "só leitura" em silêncio: quem pediu
  // para trancar precisa saber que nada foi trancado.
  const OPCOES = ["--trancar", "--encerrar-sessoes"];
  const pedidas = process.argv.slice(2);
  const estranhas = pedidas.filter((o) => !OPCOES.includes(o));
  if (estranhas.length) {
    console.error(`Opção desconhecida: ${estranhas.join(" ")}. As que existem: ${OPCOES.join(" ")}. Nada foi feito.`);
    process.exit(1);
  }
  const url = process.env.DATABASE_URL?.trim() || process.env.SUPABASE_URL?.trim();
  if (!url || !/^postgres(ql)?:\/\//i.test(url)) {
    console.error("Não achei DATABASE_URL. Confira o caminho do --env-file.");
    process.exit(1);
  }
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    console.error("Não encontrei o pg. Rode 'pnpm install' na raiz do joe-backend e tente de novo.");
    process.exit(1);
  }
  const pool = new pg.Pool(configDoPool(url));
  // Os avisos do bloco da tranca ("[tranca] X ficou como estava: ...") chegam
  // como NOTICE do Postgres; sem isto eles se perderiam.
  pool.on("connect", (client) => client.on("notice", (n) => { if (/\[tranca\]/.test(n?.message ?? "")) console.log(`AVISO ${n.message}`); }));
  const query = (sql, params) => pool.query(sql, params);
  try {
    const feito = {};
    if (pedidas.includes("--trancar")) {
      feito.antes = (await contarAbertas(query)).abertas;
      await trancar(query);
      feito.depois = (await contarAbertas(query)).abertas;
      feito.trancou = true;
    }
    if (pedidas.includes("--encerrar-sessoes")) feito.sessoes = await encerrarSessoes(query);
    await relatorio({ query, projeto: projetoDaConexao(url), feito });
  } catch (err) {
    // A mensagem do pg não carrega a senha; a connection string nunca é impressa.
    console.error("Falhou:", err?.message ?? err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
