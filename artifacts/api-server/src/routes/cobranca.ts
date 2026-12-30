// ─────────────────────────────────────────────────────────────────────────────
// Cobrança automática (lib/cobranca-regras.ts)
//
//   GET  /plano/assinatura        a assinatura da empresa (gestão), e se dá para assinar
//   POST /plano/assinar           o diretor assina (ou troca de plano): fatura no Asaas
//   POST /plano/cancelar          o diretor cancela
//   POST /webhooks/asaas          os avisos do Asaas (público, com token)
//   GET  /admin/cobranca          as assinaturas de todas as empresas (Command Center)
//   POST /admin/cobranca/varrer   roda a varredura agora (suspender/rebaixar)
//
// /plano/* responde mesmo com a empresa suspensa (lib/licenca.ts): é por aqui
// que quem está suspenso por falta de pagamento paga e volta.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { timingSafeEqual } from "node:crypto";
import { asc, eq, ne } from "drizzle-orm";
import { db, assinaturasTable, companiesTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { asaasConfigurado, ambienteAsaas, ErroAsaas } from "../lib/asaas";
import {
  AVULSOS_NO_MAXIMO, CARENCIA_DIAS_PADRAO, MESES_PAGOS_NO_ANUAL, NOME_DO_PLANO, PRECO_MENSAL, PRECO_VENDEDOR_AVULSO,
  documentoValido, ehCiclo, ehPlanoPago, estaNaVitrine, lerAvulsos, precoNoCiclo, vendeAvulsos, type PlanoPago,
  VENDEDORES_DO_PERSONALIZADO, lerModulos, PISO_DO_PERSONALIZADO, IMPLANTACAO,
} from "../lib/cobranca-regras";
import {
  ErroCobranca, assinar, assinaturaDaEmpresa, assinaturaJSON, cancelar, carenciaDias, receberAviso, varrerCobranca,
} from "../lib/cobranca-banco";
import { configDosPlanos, vitrineCompleta } from "../lib/planos-config";
import { enterpriseParaQuem } from "../lib/planos-config-regras";
import { cotasEfetivasPorPlano, matrizDePlanos, usoDoDono } from "../lib/plano";
import { esquecerSobMedida, sobMedidaDaEmpresa } from "../lib/licenca-sob-medida";
import { aplicarLimites } from "../lib/provisionamento-regras";
import { esquecerLicenca } from "../lib/licenca";
import { configGoogle, googleConfigurado } from "../lib/loja-google";
import { appleConfigurada, tokenDaCompra } from "../lib/loja-apple";
import { PRODUTOS_GOOGLE } from "../lib/loja-regras";
import { trocaDePacote, avisoDoRebaixamento } from "../lib/gating-regras";

// ── O aviso do Asaas: público, autenticado pelo token do cabeçalho ──────────
export const webhookAsaasRouter: IRouter = Router();

function tokenConfere(recebido: unknown): boolean {
  const esperado = process.env.ASAAS_WEBHOOK_TOKEN?.trim() ?? "";
  if (!esperado || typeof recebido !== "string") return false;
  const a = Buffer.from(recebido), b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

webhookAsaasRouter.post("/webhooks/asaas", async (req, res): Promise<void> => {
  if (!tokenConfere(req.headers["asaas-access-token"])) {
    if (!process.env.ASAAS_WEBHOOK_TOKEN?.trim()) req.log?.warn?.("[cobrança] aviso do Asaas recusado: ASAAS_WEBHOOK_TOKEN não está definido");
    res.status(401).json({ error: "Token do aviso inválido." });
    return;
  }
  const r = await receberAviso(req.body);
  res.status(r.status).json({ ok: r.status === 200, efeito: r.efeito });
});

// ── A tela de Planos ────────────────────────────────────────────────────────
const router: IRouter = Router();

// Cada plano no mensal e no anual (12 meses pelo preço de 10), e se vende
// vendedor avulso — o que a tela de Planos e o formulário da assinatura mostram.
// melhorias-101: os preços são os do Command Center — lidos a cada pedido (e postos em vigor antes de
// qualquer conta da assinatura), nunca guardados de quando o servidor subiu.
const precosDeAgora = () => Object.fromEntries(Object.entries(PRECO_MENSAL).map(([k, v]) => [k, {
  valor: v, anual: precoNoCiclo(v, "anual"), nome: NOME_DO_PLANO[k as PlanoPago], avulsos: vendeAvulsos(k),
}]));
const avulsoDeAgora = () => ({ valor: PRECO_VENDEDOR_AVULSO, anual: precoNoCiclo(PRECO_VENDEDOR_AVULSO, "anual"), maximo: AVULSOS_NO_MAXIMO });
router.use(["/plano/assinatura", "/plano/assinar"], async (_req, _res, next) => { await configDosPlanos().catch(() => undefined); next(); });
// O Custom (melhorias-51): a base, os lugares e o cardápio de módulos — o simulador da tela de Planos.
/**
 * A Equipe da empresa: os vendedores cadastrados e os lugares que cada plano
 * pago daria a ela (o limite do plano, ou o sob medida do Command Center; sem
 * os avulsos) — para o mínimo de avulsos e o formulário.
 */
async function equipeDaEmpresa(oid: number): Promise<{ emUso: number; lugares: Record<PlanoPago, number | null> }> {
  const [matriz, sob, uso] = await Promise.all([matrizDePlanos(), sobMedidaDaEmpresa(oid), usoDoDono(oid)]);
  const porPlano = cotasEfetivasPorPlano(matriz);
  // O Custom é o Gratuito com até 5 vendedores (os avulsos somam por cima).
  const lugares = Object.fromEntries((Object.keys(PRECO_MENSAL) as PlanoPago[])
    .map((p) => [p, aplicarLimites(p === "personalizado" ? { ...porPlano.free, vendedores: VENDEDORES_DO_PERSONALIZADO } : porPlano[p], sob.limites).vendedores])) as Record<PlanoPago, number | null>;
  return { emUso: uso.vendedores, lugares };
}

// melhorias-54: o Custom (a tabela de marcação, com os preços do Command Center) e o Enterprise.
/** A empresa já assina o Enterprise (marca na empresa)? Falha do banco: não. */
async function empresaNoEnterprise(dono: number): Promise<boolean> {
  try {
    const [e] = await db.select({ e: companiesTable.enterprise }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1);
    return !!e?.e;
  } catch { return false; }
}
async function personalizadoEEnterprise(quem: { admin?: boolean; assina?: boolean } = {}) {
  const v = await vitrineCompleta(await matrizDePlanos());
  // Validação da 129: o preço do Enterprise só para o Master Admin e para quem já assina o Enterprise.
  return { personalizado: v.personalizado, enterprise: enterpriseParaQuem(v.enterprise, quem) };
}

router.get("/plano/assinatura", async (req, res): Promise<void> => {
  const papel = req.user?.role;
  const disponivel = asaasConfigurado();
  // Quem contrata é o diretor (o dono da conta). Os outros só veem o aviso.
  const podeAssinar = disponivel && papel === "diretor" && !req.visitandoPortal;
  // O app baixado do Google Play compra pelo Google (a regra da loja): os produtos e se está ligado.
  const [google, cfgLoja, apple] = await Promise.all([googleConfigurado(), configGoogle(), appleConfigurada()]);
  const podeApple = apple && papel === "diretor" && !req.visitandoPortal;
  const comum = {
    precos: precosDeAgora(), avulso: avulsoDeAgora(), meses_pagos_no_anual: MESES_PAGOS_NO_ANUAL, ...(await personalizadoEEnterprise({ admin: papel === "admin", assina: await empresaNoEnterprise(ownerId(req)) })),
    // Issue #17: o piso do Custom e a implantação (valor de tabela; abatida no anual).
    piso: PISO_DO_PERSONALIZADO, implantacao: IMPLANTACAO,
    loja_google: { disponivel: google, pode_comprar: google && papel === "diretor" && !req.visitandoPortal, produtos: PRODUTOS_GOOGLE, pacote: cfgLoja.pacote },
    // O app do iPhone compra pela Apple: o UUID da empresa vai na compra (liga a compra a ela).
    loja_apple: { disponivel: apple, pode_comprar: podeApple, produtos: PRODUTOS_GOOGLE, ...(podeApple ? { app_account_token: await tokenDaCompra(ownerId(req)) } : {}) },
  };
  if (!ehGestao(papel)) { res.json({ disponivel, pode_assinar: false, assinatura: null, ...comum }); return; }
  const oid = ownerId(req);
  const [a, equipe] = await Promise.all([assinaturaDaEmpresa(oid), equipeDaEmpresa(oid)]);
  // Já existe um cliente no Asaas (de uma assinatura anterior): assinar de novo
  // não precisa pedir CPF/CNPJ outra vez — a tela oferece "usar os mesmos dados".
  res.json({
    disponivel, pode_assinar: podeAssinar, carencia_dias: carenciaDias(), assinatura: assinaturaJSON(a), dados_de_cobranca: !!a?.clienteGateway,
    ...comum, equipe: { em_uso: equipe.emUso, lugares: equipe.lugares },
  });
});

function soDiretor(req: Request): string | null {
  if (!asaasConfigurado()) return "A cobrança automática ainda não está ligada. Peça a assinatura pelo Suporte.";
  if (req.user?.role !== "diretor" || req.visitandoPortal) return "Só o diretor da empresa contrata ou cancela a assinatura.";
  return null;
}

// Issue #9: antes de confirmar a troca, o que se ganha e o que some na hora (o aviso do rebaixamento) e se a
// subida espera o pagamento. Só lê: nada muda aqui.
router.post("/plano/previa-troca", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!estaNaVitrine(b.plano)) { res.status(400).json({ error: "Escolha o plano: Essential, Pro, Scale ou Custom." }); return; }
  const matriz = await matrizDePlanos();
  const modulos = lerModulos(b.modulos) ?? {};
  const avulsos = lerAvulsos(b.vendedores_avulsos) ?? 0;
  const atual = await assinaturaDaEmpresa(ownerId(req));
  const viva = atual && atual.status !== "cancelada" && atual.assinaturaGateway ? atual : null;
  if (!viva) { res.json({ troca: null, aviso: null, espera_pagamento: false }); return; }
  const troca = trocaDePacote(
    { plano: viva.plano, modulos: lerModulos(viva.modulos, false) ?? {}, avulsos: viva.vendedoresExtras },
    { plano: String(b.plano), modulos, avulsos }, matriz);
  res.json({ troca, aviso: avisoDoRebaixamento(troca), espera_pagamento: troca.sobe && (viva.status === "ativa" || viva.status === "atrasada") });
});

router.post("/plano/assinar", async (req, res): Promise<void> => {
  const recusa = soDiretor(req);
  if (recusa) { res.status(asaasConfigurado() ? 403 : 503).json({ error: recusa }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  // Issue #17: só se assina o que está à venda (Essential, Pro, Scale e Custom).
  if (!estaNaVitrine(b.plano)) { res.status(400).json({ error: "Escolha o plano: Essential, Pro, Scale ou Custom." }); return; }
  // As funcionalidades do Custom: só as da tabela (o catálogo em vigor, com os preços do Command
  // Center — a leitura da matriz põe a configuração em vigor), dentro do máximo (lib/cobranca-regras.ts).
  await matrizDePlanos().catch(() => undefined);
  const modulos = lerModulos(b.modulos);
  if (modulos === null) { res.status(400).json({ error: "Funcionalidades inválidas: marque só as da tabela do Custom (o Pacote de IA vai até 10)." }); return; }
  if (b.plano === "personalizado" && Object.keys(modulos).length === 0) { res.status(400).json({ error: "Marque pelo menos uma funcionalidade na tabela do Custom." }); return; }
  const ciclo = b.ciclo === undefined || b.ciclo === null || b.ciclo === "" ? "mensal" : b.ciclo;
  if (!ehCiclo(ciclo)) { res.status(400).json({ error: "Escolha a cobrança: mensal ou anual." }); return; }
  const avulsos = lerAvulsos(b.vendedores_avulsos);
  if (avulsos === null) { res.status(400).json({ error: `Vendedores avulsos: um número de 0 a ${AVULSOS_NO_MAXIMO}.` }); return; }
  const nome = String(b.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 160);
  const telefone = String(b.telefone ?? "").replace(/\D/g, "").slice(0, 13) || null;
  const doc = documentoValido(b.cpf_cnpj);
  const oid = ownerId(req);
  const atual = await assinaturaDaEmpresa(oid);
  const jaAssina = atual && atual.status !== "cancelada" && atual.assinaturaGateway;
  // Trocar de plano não pede os dados de novo, nem assinar outra vez com os
  // dados da assinatura anterior (o cliente continua no Asaas). A primeira
  // assinatura pede — e quem quer mudar quem paga manda novos_dados.
  const novosDados = b.novos_dados === true && !jaAssina;
  const pedeDados = !jaAssina && (!atual?.clienteGateway || novosDados);
  if (pedeDados) {
    if (nome.length < 3) { res.status(400).json({ error: "Informe o nome ou a razão social de quem paga." }); return; }
    if (!doc) { res.status(400).json({ error: "CPF ou CNPJ inválido. Confira os números." }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: "Informe um e-mail válido para receber a cobrança." }); return; }
  }
  const [[empresa], equipe] = await Promise.all([
    db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1),
    equipeDaEmpresa(oid),
  ]);
  try {
    const r = await assinar({
      empresaId: oid, userId: req.user!.userId, operador: req.user?.name ?? "Diretor", empresaNome: empresa?.nome ?? "",
      plano: b.plano, ciclo, avulsos, equipe: { emUso: equipe.emUso, lugares: equipe.lugares[b.plano] },
      nome, documento: doc?.digitos ?? "", email, telefone, novoCliente: novosDados, modulos,
    });
    // O plano e os lugares da Equipe podem ter mudado agora: neste processo, na
    // hora; nos outros, em até 30 s (e a trava da Equipe confere na fonte antes de recusar).
    esquecerLicenca(oid);
    esquecerSobMedida(oid);
    res.status(r.novo ? 201 : 200).json({ assinatura: assinaturaJSON(r.assinatura), novo: r.novo, a_partir_de: r.aPartirDe });
  } catch (err) {
    // 409: a mudança não cabe na assinatura de agora (o anual no meio do ano, a fatura em atraso).
    if (err instanceof ErroAsaas || err instanceof ErroCobranca) { res.status(err.status === 409 ? 409 : err.status >= 500 ? 502 : 400).json({ error: err.message }); return; }
    throw err;
  }
});

router.post("/plano/cancelar", async (req, res): Promise<void> => {
  const recusa = soDiretor(req);
  if (recusa) { res.status(asaasConfigurado() ? 403 : 503).json({ error: recusa }); return; }
  try {
    const a = await cancelar({ empresaId: ownerId(req), operador: req.user?.name ?? "Diretor" });
    res.json({ assinatura: assinaturaJSON(a) });
  } catch (err) {
    if (err instanceof ErroAsaas || err instanceof ErroCobranca) { res.status(err.status === 409 ? 409 : err.status >= 500 ? 502 : 400).json({ error: err.message }); return; }
    throw err;
  }
});

// ── O Command Center ────────────────────────────────────────────────────────
router.get("/admin/cobranca", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const linhas = await db.select({ a: assinaturasTable, empresa: companiesTable.nome, statusEmpresa: companiesTable.status })
    .from(assinaturasTable)
    .innerJoin(companiesTable, eq(companiesTable.id, assinaturasTable.empresaId))
    .where(ne(assinaturasTable.empresaId, ownerId(req)))
    .orderBy(asc(companiesTable.nome));
  res.json({
    disponivel: asaasConfigurado(), ambiente: asaasConfigurado() ? ambienteAsaas() : null,
    carencia_dias: carenciaDias() ?? CARENCIA_DIAS_PADRAO,
    assinaturas: linhas.map((l) => ({ empresa_id: l.a.empresaId, empresa: l.empresa, status_empresa: l.statusEmpresa, ...assinaturaJSON(l.a) })),
  });
});

router.post("/admin/cobranca/varrer", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.json(await varrerCobranca());
});

export default router;
