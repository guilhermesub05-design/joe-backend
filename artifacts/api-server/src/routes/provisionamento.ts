// ─────────────────────────────────────────────────────────────────────────────
// Command Center › Empresas: provisionar uma empresa e a licença sob medida
//
//   GET  /admin/cnpj/:cnpj                 os dados da Receita (BrasilAPI), para autopreencher
//   GET  /admin/subdominio/:nome           o endereço acme.joeapp.com.br está livre?
//   POST /admin/empresas                   cria a empresa inteira numa transação (lib/provisionar.ts)
//   PUT  /admin/empresas/:id/licenca       muda os limites e as funcionalidades sob medida
//   POST /admin/empresas/:id/demo/apagar   tira os dados de demonstração (só eles)
//
// Tudo só para o Master Admin, no portal dele (exigePlataforma). Criar, mudar a
// licença e apagar a demonstração pedem a identidade confirmada há menos de 5
// minutos (senha + código do app), como "mudar o plano à mão" — e cada um deixa
// a sua linha na Auditoria da plataforma.
// ─────────────────────────────────────────────────────────────────────────────
import { consultarCnpjNaReceita } from "../lib/cnpj-receita";
import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
import { exigePlataforma, getPlatformOwnerId, ownerId, esquecerVinculo } from "../lib/tenant";
import { exigirElevacao } from "../lib/elevacao";
import { auditarPlataforma } from "../lib/auditoria-plataforma";
import { esquecerLicenca } from "../lib/licenca";
import { esquecerSobMedida } from "../lib/licenca-sob-medida";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { enviarPelaPlataforma } from "../lib/email-plataforma";
import { apagarDemonstracao } from "../lib/demo";
import { ErroDoProvisionamento, emailDeBoasVindas, linkDoConvite, mensagemDoConvite, provisionarEmpresa } from "../lib/provisionar";
import {
  cnpjValido, descreverSobMedida, lerRespostaDoCnpj, normalizarSubdominio, problemaDoSubdominio, soDigitos,
  validarLicenca, validarProvisionamento, type DadosDoCnpj,
} from "../lib/provisionamento-regras";

const router: IRouter = Router();
const quem = (req: Request): string => req.user?.name ?? "Master Admin";
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const DOMINIO = "joeapp.com.br";

/** A empresa-alvo de uma ação: existe e não é a casa da plataforma. */
async function alvo(req: Request, res: Response): Promise<{ id: number; nome: string } | null> {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "Empresa inválida." }); return null; }
  const [e] = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return null; }
  const casa = new Set<number>([ownerId(req)]);
  const p = await getPlatformOwnerId();
  if (p) casa.add(p);
  if (casa.has(id)) { res.status(400).json({ error: "Esta é a empresa da plataforma, não a de um cliente." }); return null; }
  return e;
}

// ── O CNPJ na Receita ───────────────────────────────────────────────────────
// A BrasilAPI é pública e gratuita; a consulta sai do servidor (o navegador não
// fala com terceiros) e fica guardada um dia — ninguém muda de razão social de
// manhã para a tarde. Fora do ar, a tela segue: os campos são preenchidos à mão.
router.get("/admin/cnpj/:cnpj", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const cnpj = soDigitos(req.params.cnpj);
  if (!cnpjValido(cnpj)) { res.status(400).json({ error: "CNPJ inválido: confira os números (os dois últimos são dígitos verificadores)." }); return; }
  // A consulta e a memória de um dia moram em lib/cnpj-receita.ts (a mesma da ficha do lead).
  const r = await consultarCnpjNaReceita(cnpj);
  if (r.status === "nao_existe") { res.status(404).json({ error: "Este CNPJ não está na base da Receita Federal." }); return; }
  const dados = r.status === "ok" ? lerRespostaDoCnpj(cnpj, r.bruto) : null;
  if (!dados) {
    req.log?.warn?.({ err: r.status === "fora" ? r.motivo : "resposta sem razão social" }, "[provisionar] a consulta do CNPJ não respondeu");
    res.status(502).json({ error: "A consulta da Receita não respondeu agora. Preencha à mão — o CNPJ continua conferido pelos dígitos." });
    return;
  }
  res.json(dados);
});

// ── O endereço reservado ────────────────────────────────────────────────────
router.get("/admin/subdominio/:nome", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const s = normalizarSubdominio(req.params.nome);
  const problema = problemaDoSubdominio(s);
  if (problema) { res.json({ subdominio: s, livre: false, motivo: problema }); return; }
  const [x] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.subdominio, s)).limit(1);
  res.json({ subdominio: s, endereco: `${s}.${DOMINIO}`, livre: !x, motivo: x ? "Este endereço já é de outra empresa." : null });
});

// ── Provisionar ─────────────────────────────────────────────────────────────
router.post("/admin/empresas", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const v = validarProvisionamento(req.body);
  if (!v.ok) { res.status(400).json({ error: "Confira os campos marcados.", erros: v.erros }); return; }

  let r;
  try {
    r = await provisionarEmpresa(v.pedido, { nome: quem(req) });
  } catch (err) {
    if (err instanceof ErroDoProvisionamento) {
      res.status(err.status).json({ error: err.message, ...(err.campo ? { erros: { [err.campo]: err.message } } : {}) });
      return;
    }
    req.log?.error?.({ err }, "[provisionar] a transação falhou — nada foi gravado");
    res.status(500).json({ error: "Não consegui criar a empresa. Nada foi gravado: pode tentar de novo." });
    return;
  }
  // Nasceu agora: nenhum cache pode responder por ela com o que não existia.
  esquecerLicenca(r.empresa.id); esquecerSobMedida(r.empresa.id); esquecerVinculo();

  const base = enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
  const link = linkDoConvite(base, r.convite.token);
  let enviado = false;
  let motivo: string | null = null;
  if (v.pedido.enviarConvite) {
    try {
      await enviarPelaPlataforma({ to: [r.dono.email], ...emailDeBoasVindas({ nome: r.dono.nome, email: r.dono.email, empresa: r.empresa.nome, link }) });
      enviado = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      motivo = /não configurado/i.test(msg)
        ? "O envio de e-mail do JOE não está configurado. Mande o link pelo WhatsApp."
        : "O e-mail não saiu agora. Mande o link pelo WhatsApp.";
      req.log?.warn?.({ err: msg }, "[provisionar] e-mail de boas-vindas não enviado — o link volta para o Master Admin");
    }
  } else {
    motivo = "Você escolheu não mandar o e-mail agora: o link está aqui para mandar quando quiser.";
  }
  res.status(201).json({
    empresa: { ...r.empresa, endereco: r.empresa.subdominio ? `${r.empresa.subdominio}.${DOMINIO}` : null },
    dono: r.dono,
    convite: {
      link, enviado, motivo, expira_em: r.convite.expiraEm,
      mensagem: mensagemDoConvite({ nome: r.dono.nome, empresa: r.empresa.nome, link }),
    },
    demo: r.demo,
  });
});

// ── A licença sob medida, depois ────────────────────────────────────────────
router.put("/admin/empresas/:id/licenca", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const e = await alvo(req, res);
  if (!e) return;
  const l = validarLicenca((req.body ?? {}) as Record<string, unknown>);
  if (Object.keys(l.erros).length) { res.status(400).json({ error: "Confira os campos marcados.", erros: l.erros }); return; }
  const motivo = texto(req.body?.motivo, 300);
  await db.update(companiesTable).set({ limites: l.limites as Record<string, number | null>, recursos: l.recursos as Record<string, boolean> }).where(eq(companiesTable.id, e.id));
  esquecerSobMedida(e.id);
  const descricao = descreverSobMedida(l.limites, l.recursos);
  await auditarPlataforma({
    evento: "LICENCA_SOB_MEDIDA", operador: quem(req), empresaId: e.id,
    detalhes: `Licença de ${e.nome}: ${descricao || "nada sob medida (segue o plano)"}.${motivo ? ` Motivo: ${motivo}` : ""}`,
  });
  res.json({ ok: true, limites: l.limites, recursos: l.recursos });
});

// ── Tirar a demonstração ────────────────────────────────────────────────────
router.post("/admin/empresas/:id/demo/apagar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const e = await alvo(req, res);
  if (!e) return;
  const r = await apagarDemonstracao(e.id);
  if (!r.removido) { res.status(404).json({ error: "Esta empresa não tem dados de demonstração." }); return; }
  const t = r.totais;
  await auditarPlataforma({
    evento: "DEMO_REMOVIDA", operador: quem(req), empresaId: e.id,
    detalhes: `Dados de demonstração tirados de ${e.nome}: ${t.negocios ?? 0} negócios, ${t.contatos ?? 0} contatos, ${t.produtos ?? 0} produtos, ${t.vendedores ?? 0} vendedores de exemplo, ${t.reunioes ?? 0} reuniões.`,
  });
  res.json({ ok: true, totais: t });
});

export default router;
