// ─────────────────────────────────────────────────────────────────────────────
// O cadastro pelo site espera a liberação do Master Admin (melhorias-50)
//
// Quem se cadastra informa o nome da empresa e o CNPJ (os dois obrigatórios) e
// já usa o Gratuito. O teste de 14 dias do Pro — que antes começava sozinho no
// cadastro — passa a esperar o Master Admin: cada cadastro novo chega a ele no
// Command Center (Empresas & Receita), no WhatsApp dos alertas e por e-mail, e
// só vale quando ele aprova. Aprovar = o teste do Pro (origem "cadastro", com as
// dicas do 1º, 3º, 7º e 12º dia contando dali). Recusar = a empresa continua no
// Gratuito, sem teste. A assinatura paga (Asaas, lojas) não passa por aqui.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, sql } from "drizzle-orm";
import { db, companiesTable, usersTable, auditLogsTable } from "@workspace/db";
import { concederTeste } from "./plano";
import { TESTE_DO_CADASTRO } from "./vitrine-regras";
import { avisarMasterAdmin } from "./alerta";
import { enviarPelaPlataforma } from "./email-plataforma";
import { notificar } from "./push";
import { linkDoApp } from "./resumo-envio";
import { formatarDocumento } from "./financeiro-regras";
import { logger } from "./logger";
import { esquecerCarteira } from "./ia-carteira";
import { ramoDoCodigo } from "./ramo-regras";

export class ErroLiberacao extends Error {
  constructor(readonly status: number, mensagem: string) { super(mensagem); }
}

const dataBR = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** O CNPJ já é de outra empresa do JOE? (a demonstração e as apagadas não contam) */
export async function cnpjEmUso(cnpj: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT 1 FROM companies WHERE demonstracao_ate IS NULL AND regexp_replace(upper(coalesce(cnpj, '')), '[^0-9A-Z]', '', 'g') = ${cnpj} LIMIT 1`);
  return rows.length > 0;
}

/** O aviso do cadastro novo para o Master Admin: WhatsApp dos alertas e e-mail. Nunca lança. */
export async function avisarCadastroNovo(o: { empresa: string; cnpj: string; nome: string; email: string; telefone: string | null }): Promise<void> {
  const r = await avisarMasterAdmin({
    titulo: "cadastro novo para liberar",
    linhas: [
      `Empresa: ${o.empresa}`,
      `CNPJ: ${formatarDocumento(o.cnpj)}`,
      `Quem: ${o.nome} · ${o.email}${o.telefone ? ` · ${o.telefone}` : ""}`,
      `Já usa o Gratuito. O teste de ${TESTE_DO_CADASTRO.dias} dias do Pro espera a sua liberação no Command Center (Empresas & Receita).`,
    ],
    link: `${new URL(linkDoApp()).origin}/master-admin`,
  });
  if (!r.whatsapp && !r.email) logger.warn("[liberação] o aviso do cadastro novo não saiu por nenhum canal (confira Ajustes & Chaves › Alerta de falhas)");
}

export type CadastroParaLiberar = {
  empresa_id: number; empresa: string; cnpj: string | null; situacao: string; pedido_em: Date | null; decidido_em: Date | null; decidido_por: string | null;
  nome: string | null; email: string | null; telefone: string | null;
  /** melhorias-99: o ramo escolhido no cadastro (o nome; null = todos os módulos). */
  ramo: string | null;
};

export async function listarCadastros(): Promise<{ cadastros: CadastroParaLiberar[]; pendentes: number }> {
  const { rows } = await db.execute(sql`
    SELECT c.id AS empresa_id, c.nome AS empresa, c.cnpj, c.ramo, c.liberacao AS situacao, c.liberacao_pedida_em AS pedido_em,
           c.liberacao_decidida_em AS decidido_em, c.liberacao_decidida_por AS decidido_por, u.name AS nome, u.email, u.phone AS telefone
      FROM companies c LEFT JOIN users u ON u.id = c.fundador_id
     WHERE c.liberacao IS NOT NULL AND c.demonstracao_ate IS NULL
     ORDER BY (c.liberacao = 'pendente') DESC, c.liberacao_pedida_em DESC NULLS LAST
     LIMIT 100`);
  const cadastros = (rows as CadastroParaLiberar[]).map((r) => ({ ...r, cnpj: r.cnpj ? formatarDocumento(r.cnpj) : null, ramo: ramoDoCodigo(r.ramo)?.nome ?? null }));
  return { cadastros, pendentes: cadastros.filter((c) => c.situacao === "pendente").length };
}

export async function contarPendentes(): Promise<number> {
  const { rows } = await db.execute(sql`SELECT count(*)::int AS n FROM companies WHERE liberacao = 'pendente' AND demonstracao_ate IS NULL`);
  return Number((rows[0] as { n?: number } | undefined)?.n ?? 0);
}

async function decidir(empresaId: number, de: "aprovada" | "recusada", quem: string) {
  const [c] = await db.update(companiesTable)
    .set({ liberacao: de, liberacaoDecididaEm: new Date(), liberacaoDecididaPor: quem.slice(0, 120) })
    .where(and(eq(companiesTable.id, empresaId), eq(companiesTable.liberacao, "pendente")))
    .returning({ id: companiesTable.id, nome: companiesTable.nome, fundador: companiesTable.fundadorId });
  if (!c) {
    const [x] = await db.select({ liberacao: companiesTable.liberacao }).from(companiesTable).where(eq(companiesTable.id, empresaId)).limit(1);
    throw new ErroLiberacao(x ? 409 : 404, x ? "Este cadastro já foi decidido." : "Empresa não encontrada.");
  }
  return c;
}

/** Aprovar: o teste do Pro começa agora (origem "cadastro"), e o diretor fica sabendo (sino e e-mail). */
export async function aprovarCadastro(empresaId: number, quem: { id: number; nome: string }): Promise<{ expira_em: string }> {
  const c = await decidir(empresaId, "aprovada", quem.nome);
  const t = await concederTeste({
    dono: empresaId, plano: TESTE_DO_CADASTRO.plano, dias: TESTE_DO_CADASTRO.dias, porQuem: quem.id,
    obs: "Teste do Pro liberado pelo Master Admin (cadastro pelo site)", origem: "cadastro",
  });
  if (!t) {
    // Sem o teste, a decisão volta: o cadastro continua esperando (e aparece de novo na lista).
    await db.update(companiesTable).set({ liberacao: "pendente", liberacaoDecididaEm: null, liberacaoDecididaPor: null }).where(eq(companiesTable.id, empresaId));
    throw new ErroLiberacao(500, "Não consegui começar o teste do Pro. Tente de novo.");
  }
  esquecerCarteira(empresaId);
  await db.insert(auditLogsTable).values({
    ownerId: empresaId, operador: quem.nome, evento: "CADASTRO_LIBERADO", plataforma: true, empresaId,
    detalhes: `Cadastro de ${c.nome} liberado: teste do Pro por ${TESTE_DO_CADASTRO.dias} dias, até ${dataBR(t.expiraEm)}.`,
  }).catch(() => undefined);
  const mensagem = `O teste do Pro por ${TESTE_DO_CADASTRO.dias} dias foi liberado e vai até ${dataBR(t.expiraEm)}: a IA do JOE, o Copilot, a Precificação e todo o resto do Pro já estão abertos.`;
  void notificar({ empresaId, paraDiretoria: true, tipo: "plano", titulo: "Seu teste do Pro foi liberado", mensagem }).catch(() => undefined);
  if (c.fundador) {
    const [u] = await db.select({ nome: usersTable.name, email: usersTable.email }).from(usersTable).where(eq(usersTable.id, c.fundador)).limit(1);
    if (u?.email) {
      const link = `${new URL(linkDoApp()).origin}/login`;
      void enviarPelaPlataforma({
        to: [u.email], subject: "Seu teste do Pro no JOE foi liberado",
        text: `Olá, ${u.nome}!\n\n${mensagem}\n\nEntre em ${link}\n\nEquipe JOE`,
        html: `<p style="font:15px sans-serif">Olá, ${esc(u.nome)}!</p><p style="font:15px sans-serif">${esc(mensagem)}</p>` +
          `<p style="font:15px sans-serif"><a href="${esc(link)}">Entrar no JOE</a></p><p style="font:13px sans-serif;color:#666">Equipe JOE</p>`,
      }).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[liberação] o e-mail do teste liberado não saiu"));
    }
  }
  return { expira_em: t.expiraEm.toISOString() };
}

/** Recusar: a empresa continua no Gratuito, sem o teste. */
export async function recusarCadastro(empresaId: number, quem: { nome: string }): Promise<void> {
  const c = await decidir(empresaId, "recusada", quem.nome);
  await db.insert(auditLogsTable).values({
    ownerId: empresaId, operador: quem.nome, evento: "CADASTRO_RECUSADO", plataforma: true, empresaId,
    detalhes: `Cadastro de ${c.nome} recusado: continua no Gratuito, sem o teste do Pro.`,
  }).catch(() => undefined);
}
