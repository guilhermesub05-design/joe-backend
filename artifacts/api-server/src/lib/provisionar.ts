// ─────────────────────────────────────────────────────────────────────────────
// Provisionar uma empresa — a transação
//
// Tudo o que faz uma empresa nascer acontece numa transação só: a empresa (com
// a identidade, o endereço reservado e a licença sob medida), o login do dono
// (diretor, preso a ela, com o convite), o plano, os dados de demonstração e a
// linha na Auditoria. Qualquer passo que falhe desfaz todos: não sobra empresa
// sem dono, dono sem empresa, nem funil de demonstração solto no banco.
//
// O e-mail sai DEPOIS do commit, de propósito. E-mail é mundo de fora: não dá
// para "desenviar" se a transação voltasse atrás, e um servidor de e-mail lento
// não pode segurar a transação aberta. Se o e-mail falhar, a empresa continua
// criada e o link do convite volta para o Master Admin mandar pelo WhatsApp —
// o mesmo comportamento do convite comum (routes/users.ts).
//
// Sobre "inviteUserByEmail" e "user_metadata" do pedido original: o JOE não usa
// o Supabase Auth — os logins, as sessões e os papéis são do próprio JOE, e o
// banco do Supabase fica fechado para a API pública (ensure-schema). O papel
// "dono da empresa" é o diretor, e a empresa vai em users.company_id, conferida
// pelo servidor a cada pedido. O convite é o do JOE: token de 48 h, uso único.
// ─────────────────────────────────────────────────────────────────────────────
import { eq, sql } from "drizzle-orm";
import { db, companiesTable, usersTable, settingsTable } from "@workspace/db";
import { hashPassword, generateTempPassword } from "./password";
import { novoToken, conviteValidoAte, linkDoConvite, mensagemDoConvite, VALIDADE_CONVITE_HORAS } from "./convite";
import { auditarPlataforma } from "./auditoria-plataforma";
import { semearDemonstracao, type DemoDaEmpresa } from "./demo";
import { NOME_PLANO } from "./plano-regras";
import { descreverSobMedida, formatarCnpj, type PedidoDeProvisionamento } from "./provisionamento-regras";

/** Um problema do pedido que só o banco revela (e-mail, CNPJ ou endereço já usados). */
export class ErroDoProvisionamento extends Error {
  constructor(readonly status: number, readonly campo: string | null, mensagem: string) { super(mensagem); }
}

export type EmpresaProvisionada = {
  empresa: { id: number; nome: string; subdominio: string | null };
  dono: { id: number; nome: string; email: string };
  convite: { token: string; expiraEm: Date };
  demo: { totais: Record<string, number> } | null;
};

// Só para os testes de ponta a ponta: provoca uma falha no meio da transação,
// para provar que nada fica pela metade. Em produção a variável não existe.
function falhaDeTeste(etapa: string): void {
  if (process.env.JOE_TESTE_FALHA_NO_PROVISIONAMENTO === etapa) throw new Error(`falha de teste na etapa "${etapa}"`);
}

/** O PostgreSQL disse "já existe" (23505): em qual campo do formulário. */
function campoDuplicado(err: unknown): ErroDoProvisionamento | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === "object"; i++) {
    const o = e as { code?: unknown; constraint?: unknown; constraint_name?: unknown; cause?: unknown };
    if (o.code === "23505") {
      const r = String(o.constraint ?? o.constraint_name ?? "");
      if (/cnpj/.test(r)) return new ErroDoProvisionamento(409, "cnpj", "Já existe uma empresa com este CNPJ no JOE.");
      if (/subdominio/.test(r)) return new ErroDoProvisionamento(409, "subdominio", "Este endereço já é de outra empresa.");
      if (/email/.test(r)) return new ErroDoProvisionamento(409, "dono.email", "Este e-mail já é login de alguém no JOE.");
      return new ErroDoProvisionamento(409, null, "Algum dado já existe em outra empresa.");
    }
    e = o.cause;
  }
  return null;
}

export async function provisionarEmpresa(p: PedidoDeProvisionamento, quem: { nome: string }): Promise<EmpresaProvisionada> {
  // As perguntas que dá para responder antes de abrir a transação (a resposta
  // fica mais clara); o índice único continua sendo a garantia de verdade.
  // lower(): um login antigo gravado com maiúsculas ("Ze@Padaria.com") também conta como o mesmo e-mail.
  const [emailUsado] = await db.select({ id: usersTable.id }).from(usersTable).where(sql`lower(${usersTable.email}) = ${p.dono.email}`).limit(1);
  if (emailUsado) throw new ErroDoProvisionamento(409, "dono.email", "Este e-mail já é login de alguém no JOE.");
  if (p.cnpj) {
    const [x] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.cnpj, p.cnpj)).limit(1);
    if (x) throw new ErroDoProvisionamento(409, "cnpj", "Já existe uma empresa com este CNPJ no JOE.");
  }
  if (p.subdominio) {
    const [x] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.subdominio, p.subdominio)).limit(1);
    if (x) throw new ErroDoProvisionamento(409, "subdominio", "Este endereço já é de outra empresa.");
  }

  const { token, hash } = novoToken();
  const expiraEm = conviteValidoAte(new Date());
  // Ninguém conhece esta senha: ela só deixa de valer nada quando o dono aceitar o convite.
  const senhaDescartavel = await hashPassword(generateTempPassword(32));

  try {
    return await db.transaction(async (tx) => {
      const [empresa] = await tx.insert(companiesTable).values({
        nome: p.nome, razaoSocial: p.razaoSocial, cnpj: p.cnpj, subdominio: p.subdominio,
        limites: p.limites as Record<string, number | null>, recursos: p.recursos as Record<string, boolean>,
        obs: p.obs, enterprise: p.enterprise,
      }).returning({ id: companiesTable.id, nome: companiesTable.nome, subdominio: companiesTable.subdominio });

      const [dono] = await tx.insert(usersTable).values({
        name: p.dono.nome, email: p.dono.email, password: senhaDescartavel, company: p.nome,
        role: "diretor", companyId: empresa!.id,
        conviteTokenHash: hash, conviteExpiraEm: expiraEm,
      }).returning({ id: usersTable.id, name: usersTable.name, email: usersTable.email });
      falhaDeTeste("dono");

      await tx.update(companiesTable).set({ fundadorId: dono!.id }).where(eq(companiesTable.id, empresa!.id));
      // O plano mora na linha de configurações da empresa (como no cadastro e no "mudar plano à mão").
      await tx.insert(settingsTable).values({ ownerId: empresa!.id, plan: p.plano });

      let demo: { demo: DemoDaEmpresa; totais: Record<string, number> } | null = null;
      if (p.demo) {
        // A mesma trava das listas padrão do Kanban (routes/board.ts): ninguém
        // cria colunas nesta empresa enquanto a demonstração monta as dela.
        await tx.execute(sql`select pg_advisory_xact_lock(7341, ${empresa!.id})`);
        demo = await semearDemonstracao(tx, empresa!.id);
        await tx.update(companiesTable).set({ demo: demo.demo as unknown as Record<string, unknown> }).where(eq(companiesTable.id, empresa!.id));
      }
      falhaDeTeste("demo");

      const sob = descreverSobMedida(p.limites, p.recursos);
      await auditarPlataforma({
        evento: "EMPRESA_PROVISIONADA", operador: quem.nome, empresaId: empresa!.id,
        detalhes: [
          `${empresa!.nome} criada pelo Command Center`,
          p.cnpj ? `CNPJ ${formatarCnpj(p.cnpj)}` : null,
          p.enterprise ? "plano Enterprise (Ultra + sob medida)" : `plano ${NOME_PLANO[p.plano]}`,
          sob ? `sob medida: ${sob}` : null,
          `dono ${p.dono.email} (diretor, convite de ${VALIDADE_CONVITE_HORAS} h)`,
          p.demo ? "com dados de demonstração" : null,
        ].filter(Boolean).join(" · ") + ".",
      }, tx);
      falhaDeTeste("auditoria");

      return {
        empresa: { id: empresa!.id, nome: empresa!.nome, subdominio: empresa!.subdominio },
        dono: { id: dono!.id, nome: dono!.name, email: dono!.email },
        convite: { token, expiraEm },
        demo: demo ? { totais: demo.totais } : null,
      };
    });
  } catch (err) {
    throw campoDuplicado(err) ?? err;
  }
}

// ── O e-mail de boas-vindas do dono ─────────────────────────────────────────
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function emailDeBoasVindas(o: { nome: string; email: string; empresa: string; link: string }): { subject: string; text: string; html: string } {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  const subject = `A conta da ${o.empresa} no JOE está pronta`;
  const text = [
    `Olá, ${primeiro}!`,
    "",
    `A conta da ${o.empresa} no JOE está pronta, e você é o diretor dela: monta a equipe, define as metas e acompanha o funil inteiro.`,
    "",
    `Para entrar pela primeira vez e criar a sua senha, abra este link. Ele vale por ${VALIDADE_CONVITE_HORAS} horas e só funciona uma vez:`,
    o.link,
    "",
    `O seu login é ${o.email}. Ninguém além de você vai saber a senha.`,
  ].join("\n");
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;color:#172033;line-height:1.55">
<p style="margin:0 0 12px">Olá, ${esc(primeiro)}!</p>
<p style="margin:0 0 16px">A conta da <strong>${esc(o.empresa)}</strong> no JOE está pronta, e você é o <strong>diretor</strong> dela: monta a equipe, define as metas e acompanha o funil inteiro.</p>
<p style="margin:0 0 20px"><a href="${esc(o.link)}" style="display:inline-block;background:#22d3ee;color:#041418;font-weight:700;padding:11px 20px;border-radius:8px;text-decoration:none">Criar minha senha e entrar</a></p>
<p style="margin:0 0 12px;font-size:13px;color:#64748b">O link vale por ${VALIDADE_CONVITE_HORAS} horas e só funciona uma vez. Se o botão não abrir, copie este endereço no navegador:<br><span style="word-break:break-all">${esc(o.link)}</span></p>
<p style="margin:0;font-size:13px;color:#64748b">O seu login é ${esc(o.email)}. Ninguém além de você vai saber a senha.</p>
</div>`;
  return { subject, text, html };
}

export { linkDoConvite, mensagemDoConvite };
