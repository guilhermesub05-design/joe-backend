// Diagnóstico de erros de conexão/consulta ao banco, compartilhado entre o
// boot (index.ts), a rota de login e o endpoint de saúde do banco. Desembrulha
// cadeias de `cause` (Drizzle/pg aninham o erro real) e sugere uma DICA em
// português para o cenário mais provável.

export interface DbErrorInfo {
  messages: string[];
  code?: string;
  hint?: string;
}

export function describeDbError(err: unknown): DbErrorInfo {
  const messages: string[] = [];
  let code: string | undefined;
  let current: unknown = err;
  let depth = 0;
  while (current instanceof Error && depth < 5) {
    messages.push(current.message);
    const maybeCode = (current as Error & { code?: unknown }).code;
    if (!code && typeof maybeCode === "string") code = maybeCode;
    current = current.cause;
    depth++;
  }
  const all = messages.join(" | ").toLowerCase();
  let hint: string | undefined;
  if (code === "28P01" || all.includes("password authentication failed")) {
    hint =
      "Senha incorreta na DATABASE_URL. Verifique a senha do banco (ou redefina em Supabase > Connect > Reset password) e atualize a variável.";
  } else if (all.includes("tenant or user not found")) {
    hint =
      "Usuário ou host errado na DATABASE_URL. O usuário deve ser postgres.<ref-do-projeto> e o host o pooler correto (ex.: aws-1-sa-east-1.pooler.supabase.com).";
  } else if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    hint = "Host do banco não encontrado. Confira o endereço na DATABASE_URL.";
  } else if (
    code === "ETIMEDOUT" ||
    code === "ECONNREFUSED" ||
    all.includes("timeout") ||
    all.includes("connection terminated")
  ) {
    hint =
      "Não foi possível alcançar o banco (host/porta bloqueados ou errados). No Supabase, use a URI do 'Session pooler' (porta 5432, host ...pooler.supabase.com), não a conexão direta.";
  } else if (all.includes("certificate") || all.includes("ssl")) {
    hint =
      "Problema de SSL na conexão com o banco. Adicione ?sslmode=no-verify ao final da DATABASE_URL (ou remova o sslmode atual).";
  } else if (code === "28000" || /role ".*" does not exist/.test(all)) {
    // "role X does not exist" também contém "does not exist": sem este ramo
    // antes, um usuário errado na DATABASE_URL virava "tabelas ausentes".
    hint =
      "O usuário da DATABASE_URL não existe neste banco. No Supabase, o usuário é postgres.<ref-do-projeto> (Connect > Session pooler).";
  } else if (code === "3D000" || /database ".*" does not exist/.test(all)) {
    hint =
      "O banco com o nome do fim da DATABASE_URL não existe. No Supabase, o nome é postgres.";
  } else if (code === "42P01" || /relation ".*" does not exist/.test(all)) {
    hint =
      "Tabelas ausentes no banco. Reimplante o app para que o setup inicial rode novamente.";
  }
  return { messages, code, hint };
}

// Mensagem única, pronta para exibir ao usuário final (login, health).
// Evita expor a query SQL crua do Drizzle ("Failed query: select ...");
// prefere a causa-raiz (último elo da cadeia) que costuma ser o erro do driver.
export function dbErrorMessage(err: unknown): string {
  const info = describeDbError(err);
  const clean = info.messages.filter(
    (m) => !m.toLowerCase().startsWith("failed query"),
  );
  const base =
    clean[clean.length - 1] ||
    clean[0] ||
    "Falha desconhecida ao conectar no banco de dados.";
  return info.hint ? `${base} — DICA: ${info.hint}` : base;
}
