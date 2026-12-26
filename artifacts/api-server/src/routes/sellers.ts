import { Router, type IRouter } from "express";
import { eq, and, sql } from "drizzle-orm";
import { db, sellersTable, salesTable, auditLogsTable, usersTable } from "@workspace/db";
import { ownerId, esquecerVinculo } from "../lib/tenant";
import { NOME_PLANO, matrizDePlanos, planoDaRequisicao, usoDoDono } from "../lib/plano";
import { cotasComSobMedida, esquecerSobMedida, sobMedidaDoPedido } from "../lib/licenca-sob-medida";
import { carregarMetricas } from "../lib/metricas";
import { loginAoEditarEmail } from "../lib/vinculo-equipe";
import { ofertaDeCota, caminhoDaCota } from "../lib/gating-regras";

const router: IRouter = Router();

// O status é um enum no banco: um valor fora dele virava erro do Postgres e
// 500 ("Erro interno") em vez de dizer o que estava errado.
const STATUS_DO_VENDEDOR = ["online", "busy", "offline"] as const;
function statusInvalido(v: unknown): boolean {
  return v !== undefined && !(STATUS_DO_VENDEDOR as readonly unknown[]).includes(v);
}
// Meta, receita e comissão são numeric no banco: "abc" também dava 500.
function numeroInvalido(...vs: unknown[]): boolean {
  return vs.some((v) => v !== undefined && v !== null && v !== "" && !Number.isFinite(Number(v)));
}
const ERRO_STATUS = "status inválido: use online, busy ou offline.";

// O e-mail do cadastro é o que o liga ao LOGIN da pessoa (lib/vinculo-equipe.ts):
// é por ele que o vendedor enxerga os negócios dele (o vínculo feito pelo id fica
// ao trocar ou apagar o e-mail; desligar é com "desligar_login": true). Dois
// cadastros com o mesmo e-mail deixariam a ligação ambígua.
type EmailDoCadastro = { ok: true; valor: string | null | undefined } | { ok: false; erro: string };
async function emailDoCadastro(bruto: unknown, oid: number, semId?: number): Promise<EmailDoCadastro> {
  if (bruto === undefined) return { ok: true, valor: undefined };
  const e = String(bruto ?? "").trim().toLowerCase();
  if (!e) return { ok: true, valor: null };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { ok: false, erro: "E-mail inválido." };
  const iguais = await db.select({ id: sellersTable.id }).from(sellersTable)
    .where(and(eq(sellersTable.ownerId, oid), sql`lower(trim(${sellersTable.email})) = ${e}`));
  if (iguais.some((s) => s.id !== semId)) return { ok: false, erro: "Já existe um cadastro na Equipe com este e-mail." };
  return { ok: true, valor: e };
}
const ERRO_NUMERO = "Meta, receita e comissão precisam ser números.";

/**
 * O login que o e-mail do cadastro liga (issue #5): o único login da empresa
 * com esse e-mail, se ainda não for de outro cadastro. Sem e-mail, ou sem
 * login certo, o cadastro fica sem login ligado (null).
 */
async function loginDoEmail(oid: number, email: string | null, semSellerId?: number): Promise<number | null> {
  if (!email) return null;
  const logins = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.companyId, oid), sql`lower(trim(${usersTable.email})) = ${email}`));
  if (logins.length !== 1) return null;
  const [outro] = await db.select({ id: sellersTable.id }).from(sellersTable)
    .where(and(eq(sellersTable.ownerId, oid), eq(sellersTable.userId, logins[0]!.id)));
  return outro && outro.id !== semSellerId ? null : logins[0]!.id;
}

function formatSeller(s: typeof sellersTable.$inferSelect, dealsCount = 0) {
  return {
    ...s,
    revenue: parseFloat(s.revenue),
    target: parseFloat(s.target),
    commissionRate: parseFloat(s.commissionRate),
    commission_rate: parseFloat(s.commissionRate),
    discProfile: s.discProfile,
    disc_profile: s.discProfile,
    dealsCount,
    deals_count: dealsCount,
    createdAt: s.createdAt,
    created_at: s.createdAt,
  };
}

router.get("/sellers", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // Ranking & Prêmios precisa de quantos negócios cada um fechou de verdade
  // (tabela `sales`, não só a receita acumulada em `sellersTable.revenue`).
  // As duas leituras saem juntas: um vaivém ao banco, não dois.
  const [sellers, dealCounts, metricas] = await Promise.all([
    db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)).orderBy(sellersTable.createdAt),
    db
      .select({ sellerId: salesTable.sellerId, count: sql<number>`count(*)::int` })
      .from(salesTable)
      .where(eq(salesTable.ownerId, oid))
      .groupBy(salesTable.sellerId),
    carregarMetricas(oid),
  ]);
  const countsById = new Map(dealCounts.map((d) => [d.sellerId, d.count]));
  // A receita do MÊS de cada um vem da fonte única (issue #3): Equipe, Ranking,
  // perfil e Analytics leem receita_mes. `revenue` (o contador antigo, que
  // nunca zera) continua na resposta só por compatibilidade.
  const doMes = new Map(metricas.por_vendedor.map((v) => [v.id, v]));
  res.json(sellers.map((s) => {
    const m = doMes.get(s.id);
    return { ...formatSeller(s, countsById.get(s.id) ?? 0), receita_mes: m?.receita_mes ?? 0, receita_fechado_crm: m?.fechado_crm ?? 0, receita_vendas_avulsas: m?.vendas_avulsas ?? 0 };
  }));
});

router.post("/sellers", async (req, res): Promise<void> => {
  const { name, role, email, status, target, commissionRate, commission_rate, discProfile, disc_profile, avatar } = req.body;
  const oid = ownerId(req);

  if (!name || !role) {
    res.status(400).json({ error: "name e role são obrigatórios" });
    return;
  }
  if (statusInvalido(status)) { res.status(400).json({ error: ERRO_STATUS }); return; }
  if (numeroInvalido(target, commissionRate, commission_rate)) { res.status(400).json({ error: ERRO_NUMERO }); return; }
  const emailNovo = await emailDoCadastro(email, oid);
  if (!emailNovo.ok) { res.status(emailNovo.erro.startsWith("Já") ? 409 : 400).json({ error: emailNovo.erro }); return; }

  // ── Assentos ─────────────────────────────────────────────────────────
  // A trava vale só na CRIAÇÃO, nunca retroativamente. Se um cliente já tem
  // 20 vendedores e o plano dele cobre 15, os 20 continuam trabalhando — o
  // que ele não consegue é o 21º. Aplicar limite de assento pra trás
  // derrubaria gente do sistema no dia em que a regra entrou, que é a forma
  // mais rápida de perder um cliente que estava pagando em dia.
  const plano = await planoDaRequisicao(req);
  // Vendedores não depende da matriz hoje, mas passa pela mesma função que as
  // outras cotas: um lugar só decide "quanto", e o dia em que assento virar
  // funcionalidade de plano, esta linha já está certa.
  const [matriz, sob0] = await Promise.all([matrizDePlanos(), sobMedidaDoPedido(req)]);
  let sob = sob0;
  let limite = cotasComSobMedida(plano, matriz, sob).vendedores;
  if (limite !== null) {
    const { vendedores } = await usoDoDono(oid);
    // Cheio pela leitura guardada (30 s): confere na fonte antes de recusar —
    // quem acabou de comprar um vendedor avulso pode ter sido atendido pelo
    // outro processo, que ainda não sabia.
    if (vendedores >= limite) {
      esquecerSobMedida(oid);
      sob = await sobMedidaDoPedido(req);
      limite = cotasComSobMedida(plano, matriz, sob).vendedores;
    }
    if (limite !== null && vendedores >= limite) {
      const quem = "vendedores" in sob.limites ? "A licença da sua empresa" : `O plano ${NOME_PLANO[plano]}`;
      const avulsos = sob.avulsos ?? 0;
      const upgrade = ofertaDeCota({ plano, cota: "vendedores", matriz, personalizado: !!sob.personalizado });
      res.status(402).json({
        error: `${quem} cobre ${limite} vendedores${avulsos ? ` (${avulsos} ${avulsos === 1 ? "avulso" : "avulsos"} incluídos)` : ""} e você já tem ${vendedores}.` + caminhoDaCota(upgrade),
        recurso: "vendedores", plano_atual: plano,
        cota: { usado: vendedores, limite }, avulsos, upgrade,
      });
      return;
    }
  }

  const [seller] = await db.insert(sellersTable).values({
    ownerId: oid,
    name,
    role,
    email: emailNovo.valor ?? null,
    userId: await loginDoEmail(oid, emailNovo.valor ?? null),
    status: status ?? "offline",
    target: String(target ?? 15000),
    commissionRate: String(commissionRate ?? commission_rate ?? 5),
    discProfile: discProfile ?? disc_profile ?? null,
    avatar: avatar || null,
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "VENDEDOR_ADICIONADO",
    detalhes: `Vendedor integrado: ${name} (${role})`,
  });
  // Um cadastro com e-mail pode ter acabado de ligar um login: vale na hora.
  esquecerVinculo();

  res.status(201).json(formatSeller(seller));
});

router.get("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [seller] = await db.select().from(sellersTable).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid)));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

router.put("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { name, role, email, status, revenue, target, commissionRate, commission_rate, discProfile, disc_profile, avatar } = req.body;
  // Desligar o login do cadastro só com o pedido explícito (o e-mail sozinho não desfaz o vínculo).
  const desligar = req.body?.desligar_login === true;
  if (statusInvalido(status)) { res.status(400).json({ error: ERRO_STATUS }); return; }
  if (numeroInvalido(revenue, target, commissionRate, commission_rate)) { res.status(400).json({ error: ERRO_NUMERO }); return; }
  const emailNovo = await emailDoCadastro(email, oid, id);
  if (!emailNovo.ok) { res.status(emailNovo.erro.startsWith("Já") ? 409 : 400).json({ error: emailNovo.erro }); return; }

  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = name;
  if (role !== undefined) updateData.role = role;
  if (emailNovo.valor !== undefined || desligar) {
    const [antes] = await db.select({ userId: sellersTable.userId }).from(sellersTable)
      .where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid)));
    if (emailNovo.valor !== undefined) updateData.email = emailNovo.valor;
    updateData.userId = loginAoEditarEmail({
      atual: antes?.userId ?? null,
      doEmailNovo: emailNovo.valor !== undefined ? await loginDoEmail(oid, emailNovo.valor, id) : null,
      desligar,
    });
  }
  if (status !== undefined) updateData.status = status;
  if (revenue !== undefined) updateData.revenue = String(revenue);
  if (target !== undefined) updateData.target = String(target);
  if (commissionRate !== undefined) updateData.commissionRate = String(commissionRate);
  if (commission_rate !== undefined) updateData.commissionRate = String(commission_rate);
  if (discProfile !== undefined) updateData.discProfile = discProfile;
  if (disc_profile !== undefined) updateData.discProfile = disc_profile;
  if (avatar !== undefined) updateData.avatar = avatar;
  if (Object.keys(updateData).length === 0) {
    res.status(400).json({ error: "Nada para atualizar." });
    return;
  }

  const [seller] = await db.update(sellersTable).set(updateData).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid))).returning();
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }
  if (emailNovo.valor !== undefined || desligar) esquecerVinculo();

  res.json(formatSeller(seller));
});

// PUT /sellers/:id/status — atualizar só o status (online/busy/offline)
router.put("/sellers/:id/status", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { status } = req.body;
  if (!status) { res.status(400).json({ error: "status é obrigatório" }); return; }
  if (statusInvalido(status)) { res.status(400).json({ error: ERRO_STATUS }); return; }

  const [seller] = await db.update(sellersTable)
    .set({ status })
    .where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid)))
    .returning();

  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

router.delete("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [seller] = await db.delete(sellersTable).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid))).returning();
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "VENDEDOR_REMOVIDO",
    detalhes: `Vendedor removido: ${seller.name} (ID: ${id})`,
  });
  esquecerVinculo();

  res.sendStatus(204);
});

// Registra a venda em `salesTable` (com comissão pela % do vendedor) na MESMA
// transação que incrementa `sellersTable.revenue` — antes, este endpoint só
// mexia na receita, deixando "Comissão acumulada" e "Histórico de Vendas"
// (que leem de `salesTable`) sempre zerados mesmo com meta batendo.
async function registrarVendaEIncrementarReceita(oid: number, sellerId: number, valor: number) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(sellersTable).where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)));
    if (!current) return null;

    const rate = parseFloat(current.commissionRate);
    const commissionValue = (valor * rate) / 100;

    await tx.insert(salesTable).values({
      ownerId: oid,
      sellerId,
      sellerName: current.name,
      productId: null,
      productName: null,
      quantity: 1,
      value: String(valor),
      commissionRate: String(rate),
      commissionValue: String(commissionValue),
    });

    const [seller] = await tx
      .update(sellersTable)
      .set({ revenue: sql`${sellersTable.revenue} + ${valor}` })
      .where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)))
      .returning();

    await tx.insert(auditLogsTable).values({
      ownerId: oid,
      operador: "Sistema",
      evento: "VENDA_COMPUTADA",
      detalhes: `Venda de R$ ${valor.toFixed(2)} para ${seller.name}. Comissão: R$ ${commissionValue.toFixed(2)} (${rate}%). Total: R$ ${parseFloat(seller.revenue).toFixed(2)}`,
    });

    return seller;
  });
}

router.post("/sellers/:id/venda", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { valor } = req.body;
  if (!valor || !(Number(valor) > 0) || !Number.isFinite(Number(valor))) {
    res.status(400).json({ error: "valor é obrigatório e deve ser um número maior que zero" });
    return;
  }

  const seller = await registrarVendaEIncrementarReceita(oid, id, parseFloat(valor));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

// POST /vender — registrar venda via {sellerId, value} (chamado pelo frontend)
router.post("/vender", async (req, res): Promise<void> => {
  const { sellerId, value } = req.body;
  const oid = ownerId(req);

  if (!sellerId || !value || !(Number(value) > 0) || !Number.isFinite(Number(value))) {
    res.status(400).json({ error: "sellerId e value são obrigatórios (value maior que zero)" });
    return;
  }

  const id = parseInt(String(sellerId), 10);
  if (!Number.isSafeInteger(id)) { res.status(400).json({ error: "sellerId inválido" }); return; }
  const seller = await registrarVendaEIncrementarReceita(oid, id, parseFloat(value));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json({ success: true, seller: formatSeller(seller) });
});

// POST /atualizar-equipe — simular sync de presença corporativa
router.post("/atualizar-equipe", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellers = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid));
  const statuses: Array<"online" | "busy" | "offline"> = ["online", "online", "busy", "offline"];

  for (const s of sellers) {
    const randomStatus = statuses[Math.floor(Math.random() * statuses.length)];
    await db.update(sellersTable).set({ status: randomStatus }).where(and(eq(sellersTable.id, s.id), eq(sellersTable.ownerId, oid)));
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "PRESENCA_SINCRONIZADA",
    detalhes: `Presença da equipe atualizada via rede corporativa`,
  });

  res.json({ success: true, message: "Presença da equipe sincronizada" });
});

export default router;
