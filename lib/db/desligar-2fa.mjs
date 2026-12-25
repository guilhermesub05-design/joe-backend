// ─────────────────────────────────────────────────────────────────────────────
// Desligar a verificação em duas etapas de UMA conta — para quem perdeu o
// celular E os códigos de recuperação.
//
// ISTO ESCREVE NO BANCO. Apaga a linha da conta em `dois_fatores` (o segredo do
// app e os códigos de recuperação). No próximo login, a senha volta a bastar —
// para qualquer conta, inclusive a do Master Admin (desde a melhorias-93). Quem
// quiser ativa de novo em Meu Perfil. Nenhuma outra conta é tocada.
//
// Dois passos, como o resetar-senha.mjs: sem --confirmo o script só MOSTRA quem
// seria alterado e sai sem escrever nada. Só com --confirmo é que ele apaga.
//
// Como rodar (a partir de joe-backend/artifacts/api-server):
//
//   1) ensaio — não escreve nada:
//      node --env-file=.env ../../lib/db/desligar-2fa.mjs --email=voce@dominio.com
//
//   2) valendo:
//      node --env-file=.env ../../lib/db/desligar-2fa.mjs --email=voce@dominio.com --confirmo
//
// Este script não imprime segredo, código nem a connection string.
// ─────────────────────────────────────────────────────────────────────────────
import pg from "pg";
import { configDoPool } from "./supabase-exposto.mjs";

function argumento(nome) {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado ? achado.slice(nome.length + 3) : undefined;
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

const pool = new pg.Pool(configDoPool(url));
try {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, d.ativo_em, (d.segredo IS NOT NULL) AS ativa
       FROM users u LEFT JOIN dois_fatores d ON d.user_id = u.id
      WHERE lower(u.email) = $1`,
    [email],
  );
  if (rows.length !== 1) {
    console.error(rows.length ? "Mais de um usuário com esse e-mail. Não vou adivinhar qual." : `Nenhum usuário com o e-mail ${email} neste banco.`);
    process.exit(1);
  }
  const u = rows[0];
  console.log(`\nUsuário #${u.id} — ${u.name} <${u.email}> · papel: ${u.role}`);
  if (!u.ativa) {
    console.log("A verificação em duas etapas não está ativa nesta conta. Nada a fazer.\n");
    process.exit(0);
  }
  console.log(`Verificação em duas etapas ativa desde ${new Date(u.ativo_em).toLocaleString("pt-BR")}.\n`);
  if (!confirmou) {
    console.log("ENSAIO — nada foi escrito.");
    console.log("Se for essa mesma conta, repita o comando acrescentando --confirmo no fim.\n");
    process.exit(0);
  }
  const { rowCount } = await pool.query(`DELETE FROM dois_fatores WHERE user_id = $1`, [u.id]);
  if (rowCount !== 1) {
    console.error(`Esperava apagar 1 linha e apaguei ${rowCount}. Não confie neste resultado; me chame.`);
    process.exit(1);
  }
  await pool.query(
    `INSERT INTO audit_logs (owner_id, operador, evento, detalhes) SELECT company_id, 'Script desligar-2fa', '2FA_DESLIGADA', $2 FROM users WHERE id = $1`,
    [u.id, `Verificação em duas etapas de ${u.email} desligada pelo script de emergência.`],
  );
  console.log("Feito: a verificação em duas etapas desta conta foi desligada.");
  console.log("No próximo login, a senha basta. Quem quiser ativa de novo em Meu Perfil.\n");
} finally {
  await pool.end();
}
