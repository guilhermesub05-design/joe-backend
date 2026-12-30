// ─────────────────────────────────────────────────────────────────────────────
// Trocar a senha de UMA conta direto no banco — para quem não consegue entrar
// (o primeiro acesso de um banco novo sem SEED_ADMIN_PASSWORD, ou o Master
// Admin que precisa girar a senha de produção sem a tela).
//
// ISTO ESCREVE NO BANCO. Troca o hash da senha da conta e encerra as sessões
// abertas dela (todo mundo logado nessa conta precisa entrar de novo). Nenhuma
// outra conta é tocada. Fica registrado em audit_logs.
//
// Dois passos, como o desligar-2fa.mjs: sem --confirmo o script só MOSTRA quem
// seria alterado e sai sem escrever nada. Só com --confirmo é que ele troca.
//
// A senha NÃO vai na linha de comando (ficaria no histórico do terminal): o
// script pergunta, sem mostrar o que se digita, e pede para repetir.
//
// Como rodar (a partir de joe-backend/artifacts/api-server):
//
//   1) ensaio — não escreve nada:
//      node --env-file=.env ../../lib/db/resetar-senha.mjs --email=voce@dominio.com
//
//   2) valendo:
//      node --env-file=.env ../../lib/db/resetar-senha.mjs --email=voce@dominio.com --confirmo
//
// Este script não imprime a senha, o hash nem a connection string.
// ─────────────────────────────────────────────────────────────────────────────
import pg from "pg";
import { createRequire } from "node:module";
import { configDoPool } from "./supabase-exposto.mjs";

// O bcrypt é o mesmo do servidor (artifacts/api-server/src/lib/password.ts: bcryptjs, 10 rodadas).
const SALT_ROUNDS = 10;
const MINIMO = 10;

function argumento(nome) {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado ? achado.slice(nome.length + 3) : undefined;
}

/** Lê uma linha do terminal sem ecoar o que se digita. */
function perguntarEscondido(texto) {
  return new Promise((resolve, reject) => {
    const entrada = process.stdin;
    if (!entrada.isTTY) { reject(new Error("Rode num terminal de verdade: a senha é digitada, não colada por pipe.")); return; }
    process.stdout.write(texto);
    entrada.setRawMode(true); entrada.resume(); entrada.setEncoding("utf8");
    let valor = "";
    const aoDigitar = (c) => {
      for (const ch of c) {
        if (ch === "\r" || ch === "\n") { entrada.setRawMode(false); entrada.pause(); entrada.off("data", aoDigitar); process.stdout.write("\n"); resolve(valor); return; }
        if (ch === "\u0003") { entrada.setRawMode(false); process.stdout.write("\n"); process.exit(1); }
        if (ch === "\u007f" || ch === "\b") { valor = valor.slice(0, -1); continue; }
        valor += ch;
      }
    };
    entrada.on("data", aoDigitar);
  });
}

const email = argumento("email")?.trim().toLowerCase();
const confirmou = process.argv.includes("--confirmo");
if (!email) {
  console.error("Faltou --email=. Veja o cabeçalho deste arquivo.");
  process.exit(1);
}
const url = process.env.DATABASE_URL?.trim() || process.env.SUPABASE_URL?.trim();
if (!url || !/^postgres(ql)?:\/\//i.test(url)) {
  console.error("Não achei DATABASE_URL. Confira o caminho do --env-file.");
  process.exit(1);
}

// O bcryptjs vem do api-server (rode a partir de artifacts/api-server, como diz o cabeçalho).
let bcrypt;
try { bcrypt = createRequire(`${process.cwd()}/package.json`)("bcryptjs"); }
catch { console.error("Não achei o bcryptjs. Rode a partir de joe-backend/artifacts/api-server."); process.exit(1); }

const pool = new pg.Pool(configDoPool(url));
try {
  const { rows } = await pool.query(`SELECT id, name, email, role, company_id FROM users WHERE lower(email) = $1`, [email]);
  if (rows.length !== 1) {
    console.error(rows.length ? "Mais de um usuário com esse e-mail. Não vou adivinhar qual." : `Nenhum usuário com o e-mail ${email} neste banco.`);
    process.exit(1);
  }
  const u = rows[0];
  const { rows: [s] } = await pool.query(`SELECT count(*)::int AS n FROM sessions WHERE user_id = $1`, [u.id]);
  console.log(`\nUsuário #${u.id} — ${u.name} <${u.email}> · papel: ${u.role} · sessões abertas: ${s.n}`);
  if (!confirmou) {
    console.log("ENSAIO — nada foi escrito.");
    console.log("Se for essa mesma conta, repita o comando acrescentando --confirmo no fim.\n");
    process.exit(0);
  }
  const senha = await perguntarEscondido(`Nova senha (no mínimo ${MINIMO} caracteres): `);
  if (senha.length < MINIMO) { console.error(`A senha precisa de pelo menos ${MINIMO} caracteres. Nada foi escrito.`); process.exit(1); }
  const repetida = await perguntarEscondido("Repita a nova senha: ");
  if (repetida !== senha) { console.error("As duas senhas não batem. Nada foi escrito."); process.exit(1); }
  const hash = await bcrypt.hash(senha, SALT_ROUNDS);
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    const r = await cliente.query(`UPDATE users SET password = $2 WHERE id = $1`, [u.id, hash]);
    if (r.rowCount !== 1) throw new Error(`Esperava trocar 1 linha e troquei ${r.rowCount}.`);
    const fim = await cliente.query(`DELETE FROM sessions WHERE user_id = $1`, [u.id]);
    await cliente.query(
      `INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, 'Script resetar-senha', 'SENHA_TROCADA', $2)`,
      [u.company_id ?? u.id, `Senha de ${u.email} trocada pelo script; ${fim.rowCount} sessão(ões) encerrada(s).`],
    );
    await cliente.query("COMMIT");
    console.log(`Feito: senha trocada e ${fim.rowCount} sessão(ões) encerrada(s). Entre de novo com a senha nova.\n`);
  } catch (err) {
    await cliente.query("ROLLBACK").catch(() => undefined);
    console.error(`Não troquei nada: ${err.message}`);
    process.exit(1);
  } finally {
    cliente.release();
  }
} finally {
  await pool.end();
}
