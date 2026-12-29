import { Router, type IRouter, type Request, type Response } from "express";
import { eq, and, desc, isNull, isNotNull, sql } from "drizzle-orm";
import { db, leadsTable, boardListsTable, auditLogsTable, leadHistoryTable, sellersTable, contactsTable, objecoesTable, companiesTable } from "@workspace/db";
import { ownerId, veTodasAsEmpresas } from "../lib/tenant";
import { fraseDeConfirmacao, confirmacaoBate, podeApagarEmMassa } from "../lib/confirmacao-regras";
import { alcance, condDoAlcance, vendedorDoQueSeCria } from "../lib/alcance";
import { notificar } from "../lib/push";
import { bloqueioDoTetoDeNegocios, entraAtivo } from "../lib/plano";
import { dadosDaRua, textoDoEndereco } from "../lib/prospeccao-regras";
import { desfazerAoSairDoGanho, type DesfeitoNoGanho } from "../lib/negocio-financeiro";

const router: IRouter = Router();

// Serializa um lead para o frontend com os aliases esperados (snake_case).
function toJSON(l: typeof leadsTable.$inferSelect) {
  return {
    ...l,
    valor: parseFloat(l.valor),
    data_criacao: l.dataCriacao,
    updated_at: l.updatedAt,
    seller_id: l.sellerId,
    contact_id: l.contactId,
    list_id: l.listId,
    position: l.position,
    closed_at: l.closedAt,
    importado_em: l.importadoEm,
    arquivado_em: l.arquivadoEm,
    arquivado_motivo: l.arquivadoMotivo,
    motivo_perda: l.motivoPerda,
    motivo_perda_detalhe: l.motivoPerdaDetalhe,
    origem: l.origem,
    obs: l.obs,
    // A prospecção na rua (melhorias-53): o CNPJ, a razão social, o endereço e o ponto no mapa.
    razao_social: l.razaoSocial,
    place_id: l.placeId,
    endereco_texto: textoDoEndereco(l.endereco),
  };
}

// Confirma que a lista pertence ao portal e retorna o estágio legado coerente
// com o conceito de "ganho" da lista (para as métricas antigas continuarem OK).
// Retorna { ok:false } quando o list_id é de outro portal / inexistente.
async function resolveList(oid: number, listId: number): Promise<{ ok: boolean; estagio?: "ganho" | "prospeccao"; isLost?: boolean; title?: string }> {
  const [list] = await db
    .select()
    .from(boardListsTable)
    .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid)));
  if (!list) return { ok: false };
  return { ok: true, estagio: list.isWon ? "ganho" : "prospeccao", isLost: list.isLost, title: list.title };
}

// ── Valores que o banco só aceita de uma lista ──────────────────────
// Um estágio fora da lista chegava ao Postgres e voltava como erro 500 ("Erro
// interno"); agora volta 400, dizendo o que está errado.
const ESTAGIOS: readonly string[] = ["prospeccao", "qualificado", "negociacao", "ganho"];
const MOTIVOS_DE_PERDA: readonly string[] = ["preco", "concorrente", "timing", "sem_fit", "outro"];
const estagioInvalido = (v: unknown) => v !== undefined && v !== null && !ESTAGIOS.includes(String(v));
const motivoInvalido = (v: unknown) => v !== undefined && v !== null && v !== "" && !MOTIVOS_DE_PERDA.includes(String(v));

// O vendedor e o cliente apontados num negócio têm de ser DESTA empresa. Sem
// isso dava para gravar o id de um vendedor ou contato de outro cliente: nada
// vazava na hora, mas o negócio nascia apontando para fora da empresa.
async function daEmpresa(qual: "vendedor" | "cliente", id: unknown, oid: number): Promise<boolean> {
  if (id === undefined || id === null || id === "") return true;
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return false;
  if (qual === "vendedor") {
    const [s] = await db.select({ id: sellersTable.id }).from(sellersTable).where(and(eq(sellersTable.id, n), eq(sellersTable.ownerId, oid))).limit(1);
    return !!s;
  }
  const [c] = await db.select({ id: contactsTable.id }).from(contactsTable).where(and(eq(contactsTable.id, n), eq(contactsTable.ownerId, oid))).limit(1);
  return !!c;
}

/** O que a tela precisa saber do Ganho depois de mover/salvar: entrou (abre a janela) ou saiu (o que saiu do Financeiro). */
const comGanho = (entrou: boolean, f: DesfeitoNoGanho | null) => ({ entrou, cancelados: f?.cancelados ?? [], recebidos: f?.recebidos ?? [] });

router.get("/leads", async (req, res): Promise<void> => {
  const { estagio } = req.query;
  const oid = ownerId(req);

  const conds = [eq(leadsTable.ownerId, oid)];
  // O vendedor vê os negócios dele (lib/alcance.ts); a gestão, todos.
  const meu = condDoAlcance(alcance(req), leadsTable.sellerId);
  if (meu) conds.push(meu);
  if (estagio && typeof estagio === "string") {
    conds.push(eq(leadsTable.estagio, estagio as "prospeccao" | "qualificado" | "negociacao" | "ganho"));
  }
  // Issue #4 (B2): o Histórico fica fora do funil do dia a dia. ?historico=1 traz só ele; ?historico=todos, tudo.
  const h = req.query.historico;
  if (h === "1" || h === "so") conds.push(isNotNull(leadsTable.arquivadoEm));
  else if (h !== "todos") conds.push(isNull(leadsTable.arquivadoEm));

  const leads = await db
    .select()
    .from(leadsTable)
    .where(and(...conds))
    .orderBy(desc(leadsTable.dataCriacao));

  res.json(leads.map(toJSON));
});

router.post("/leads", async (req, res): Promise<void> => {
  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id, list_id, origem, obs } = req.body;
  const oid = ownerId(req);

  if (!nome || !empresa) {
    res.status(400).json({ error: "nome e empresa são obrigatórios" });
    return;
  }

  // Quando um list_id é informado, valida a posse e deriva o estágio legado da lista.
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  if (estagioInvalido(estagio)) { res.status(400).json({ error: "Estágio inválido." }); return; }
  // O que veio da rua (CNPJ, endereço, o ponto no mapa): inválido recusa com o motivo.
  const rua = dadosDaRua(req.body);
  if (!rua.ok) { res.status(400).json({ error: rua.erro }); return; }
  // O mesmo lugar do mapa não vira dois negócios: quem chega depois é avisado
  // (e, se o negócio é dele ou ele é da gestão, recebe o id para abrir).
  if (rua.campos.placeId) {
    const [ja] = await db.select({ id: leadsTable.id, empresa: leadsTable.empresa, sellerId: leadsTable.sellerId })
      .from(leadsTable).where(and(eq(leadsTable.ownerId, oid), eq(leadsTable.placeId, rua.campos.placeId))).limit(1);
    if (ja) {
      const visivel = a.tipo === "todos" || (a.tipo === "meus" && ja.sellerId === a.sellerId);
      res.status(409).json({
        error: visivel ? `Este lugar já está no funil: ${ja.empresa}.` : "Este lugar já está no funil da empresa, com outro vendedor.",
        lead_id: visivel ? ja.id : null,
      });
      return;
    }
  }
  // O vendedor não escolhe o dono do negócio que cria: é ele mesmo.
  const sellerFinal = vendedorDoQueSeCria(a, seller_id);
  if (!(await daEmpresa("vendedor", sellerFinal, oid)) || !(await daEmpresa("cliente", contact_id, oid))) {
    res.status(400).json({ error: "Vendedor ou cliente não encontrado nesta empresa." });
    return;
  }

  let estagioFinal: "prospeccao" | "qualificado" | "negociacao" | "ganho" = estagio ?? "prospeccao";
  let listaTitulo: string | undefined;
  let entraPerdido = false;
  if (list_id != null) {
    const r = await resolveList(oid, Number(list_id));
    if (!r.ok) {
      res.status(404).json({ error: "Lista não encontrada" });
      return;
    }
    estagioFinal = r.estagio!;
    listaTitulo = r.title;
    entraPerdido = r.isLost === true;
  }
  // Issue #35: o Gratuito tem teto de negócios ativos; o que entra ganho ou perdido não conta (revisão do #36).
  if (entraAtivo({ estagio: estagioFinal, perdido: entraPerdido })) {
    const teto = await bloqueioDoTetoDeNegocios(req);
    if (teto) { res.status(403).json(teto); return; }
  }

  const [lead] = await db.insert(leadsTable).values({
    ownerId: oid,
    nome,
    empresa,
    email: email || null,
    telefone: telefone || null,
    valor: String(valor ?? 0),
    score: score ?? 70,
    estagio: estagioFinal,
    listId: list_id ?? null,
    segmento: segmento || null,
    faturamento: faturamento || null,
    decisor: decisor || null,
    sellerId: sellerFinal,
    contactId: contact_id || null,
    origem: origem || null,
    obs: obs || null,
    ...rua.campos,
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEAD_CRIADO",
    detalhes: `Lead criado: ${empresa} (${nome}) - Estágio: ${lead.estagio}`,
  });

  // Já nasce numa lista do Kanban — registra a entrada em lead_history (mesma
  // marcação usada em /leads/move) pra que o tempo na primeira etapa também
  // conte no relatório de Gargalo por Etapa.
  if (listaTitulo) {
    await db.insert(leadHistoryTable).values({
      ownerId: oid,
      leadId: lead.id,
      tipo: "estagio",
      titulo: listaTitulo,
      descricao: null,
      operador: "Sistema",
    });
  }

  // A gestão criou o negócio já para um vendedor: ele fica sabendo (o sino e o celular).
  if (a.tipo === "todos" && sellerFinal) avisarLeadAtribuido(oid, lead, req.user?.userId ?? null);

  res.status(201).json(toJSON(lead));
});

// O aviso para o vendedor que recebeu um negócio (quem passou não recebe o próprio aviso).
function avisarLeadAtribuido(oid: number, lead: { id: number; sellerId: number | null; empresa: string; nome: string }, porQuem: number | null): void {
  if (!lead.sellerId) return;
  void notificar({
    empresaId: oid, sellerId: lead.sellerId, tipo: "lead_atribuido", titulo: "Negócio novo para você",
    mensagem: `${lead.empresa}${lead.nome && lead.nome !== lead.empresa ? ` — ${lead.nome}` : ""}`, dados: { aba: "kanban", lead: lead.id }, exceto: porQuem,
  }).catch(() => undefined);
}

// POST /leads/move — move um card entre listas e reordena (Kanban Trello).
router.post("/leads/move", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // O vendedor só move (e reordena) os cards dele.
  const meu = condDoAlcance(alcance(req), leadsTable.sellerId);
  const id = parseInt(String(req.body?.id), 10);
  const listId = parseInt(String(req.body?.list_id), 10);
  if (isNaN(id) || isNaN(listId)) {
    res.status(400).json({ error: "id e list_id são obrigatórios" });
    return;
  }

  // Confirma que a lista de destino pertence ao portal.
  const [list] = await db
    .select()
    .from(boardListsTable)
    .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid)));
  if (!list) {
    res.status(404).json({ error: "Lista não encontrada" });
    return;
  }

  const [leadAntes] = await db
    .select({ estagio: leadsTable.estagio, listId: leadsTable.listId })
    .from(leadsTable)
    .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), meu));
  const mudouDeLista = leadAntes?.listId !== listId;

  // Mantém o estágio legado coerente com o conceito de "ganho" da lista, para as
  // métricas antigas continuarem funcionando. closed_at só é gravado na hora em
  // que o negócio ENTRA numa coluna de fechamento — se ele já estava fechado e só
  // trocou de posição/coluna de fechamento, a data original é preservada; se sai
  // de uma coluna de fechamento, o negócio deixou de estar fechado.
  const entrouGanho = list.isWon && leadAntes?.estagio !== "ganho";
  const saiuGanho = !list.isWon && leadAntes?.estagio === "ganho";
  const updateData: Record<string, unknown> = { listId, estagio: list.isWon ? "ganho" : "prospeccao" };
  if (entrouGanho) updateData.closedAt = new Date();
  else if (saiuGanho) updateData.closedAt = null;
  // Saindo de uma lista "Perdido" — o motivo registrado não vale mais pra esse
  // negócio reaberto. Ao ENTRAR numa lista "Perdido" o motivo é capturado à
  // parte pelo frontend (modal), não aqui.
  if (!list.isLost) {
    updateData.motivoPerda = null;
    updateData.motivoPerdaDetalhe = null;
  }

  // melhorias-72: saindo do Ganho, a receita ainda a receber do negócio sai do Financeiro na mesma transação
  // (a já recebida fica, e volta em _ganho.recebidos para a tela perguntar).
  const { lead, financeiro } = await db.transaction(async (tx) => {
    const [lead] = await tx.update(leadsTable).set(updateData).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), meu)).returning();
    return { lead, financeiro: lead && saiuGanho ? await desfazerAoSairDoGanho(tx, oid, [id], req) : null };
  });
  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  // Reordena os cards da lista de destino conforme a ordem enviada.
  const orderedIds = Array.isArray(req.body?.ordered_ids)
    ? req.body.ordered_ids.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !isNaN(n))
    : [];
  for (let i = 0; i < orderedIds.length; i++) {
    await db
      .update(leadsTable)
      .set({ position: i, listId })
      .where(and(eq(leadsTable.id, orderedIds[i]), eq(leadsTable.ownerId, oid), meu));
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Sistema",
    evento: "LEAD_MOVIDO",
    detalhes: `Lead ${lead.empresa} (ID ${id}) movido para a lista: ${list.title}`,
  });

  // Registra a transição em lead_history (tipo "estagio") pra dar
  // base ao relatório de Gargalo por Etapa (/analytics/gargalo) — o tempo
  // entre duas mudanças de estágio consecutivas de um mesmo lead é quanto
  // ele ficou parado na etapa anterior. Só grava quando o card TROCOU de
  // lista de verdade — um simples reordenar dentro da mesma coluna não é
  // uma transição de etapa e não deve resetar essa contagem. Só entra na
  // conta a partir de agora: leads que já estavam parados numa etapa antes
  // dessa mudança existir não têm como ser reconstituídos retroativamente.
  if (mudouDeLista) {
    await db.insert(leadHistoryTable).values({
      ownerId: oid,
      leadId: id,
      tipo: "estagio",
      titulo: list.title,
      descricao: null,
      operador: req.user?.name ?? "Sistema",
    });
  }

  res.json({ ...toJSON(lead), _ganho: comGanho(entrouGanho, financeiro) });
});

// Issue #11 (B9): apagar o funil inteiro é raro, do dono e com a frase à vista.
//   GET    /leads/apagar/previa   → { n, frase } (a frase traz o número de agora)
//   DELETE /leads/all | /leads    { confirmacao } — só o diretor; sem a frase certa, 400
// Para a gestão, o caminho reversível é "Arquivar todos" (POST /historico/arquivar-todos).
router.get("/leads/apagar/previa", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(leadsTable).where(eq(leadsTable.ownerId, oid));
  const n = r?.n ?? 0;
  res.json({ n, frase: fraseDeConfirmacao("apagar", n, "negócio", "negócios"), pode: podeApagarEmMassa(req.user?.role) });
});
async function apagarOFunil(req: Request, res: Response): Promise<void> {
  if (!podeApagarEmMassa(req.user?.role)) {
    res.status(403).json({ error: "Só o diretor apaga o funil inteiro. Para tirar tudo do caminho sem perder nada, use \"Arquivar todos\" (volta pelo Histórico)." });
    return;
  }
  const oid = ownerId(req);
  const feito = await db.transaction(async (tx) => {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(leadsTable).where(eq(leadsTable.ownerId, oid));
    const n = r?.n ?? 0;
    const frase = fraseDeConfirmacao("apagar", n, "negócio", "negócios");
    if (!confirmacaoBate(req.body?.confirmacao, frase)) return { erro: true as const, n, frase };
    await tx.delete(leadsTable).where(eq(leadsTable.ownerId, oid));
    await tx.delete(objecoesTable).where(eq(objecoesTable.ownerId, oid));
    await tx.insert(auditLogsTable).values({
      ownerId: oid, operador: req.user?.name ?? "Diretor", evento: "FUNIL_APAGADO",
      detalhes: `${n.toLocaleString("pt-BR")} negócio(s) apagado(s) de vez, com a confirmação "${frase}".`,
    });
    return { erro: false as const, n };
  });
  if (feito.erro) {
    res.status(400).json({ error: `Para apagar de vez, digite exatamente: ${feito.frase}`, frase: feito.frase, n: feito.n });
    return;
  }
  res.json({ success: true, apagados: feito.n });
}
router.delete("/leads/all", apagarOFunil);

// POST /leads/sync — importação em massa de leads mock
router.post("/leads/sync", async (req, res): Promise<void> => {
  const { mockLeads } = req.body;
  const oid = ownerId(req);
  // Issue #11 (B9): dado de mock nunca entra na conta real — só numa empresa de demonstração e pelo Master Admin.
  const [emp] = await db.select({ nome: companiesTable.nome, demoAte: companiesTable.demonstracaoAte }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  const ehDemo = !!emp && (emp.nome.includes("(DEMO)") || !!emp.demoAte);
  if (!ehDemo || !veTodasAsEmpresas(req)) {
    res.status(403).json({ error: "Leads de exemplo só entram numa empresa de demonstração, pelo Master Admin. A conta real recebe dados pela importação." });
    return;
  }

  if (!Array.isArray(mockLeads) || mockLeads.length === 0) {
    res.status(400).json({ error: "mockLeads deve ser um array não vazio" });
    return;
  }

  let imported = 0;
  for (const ml of mockLeads) {
    if (!ml.nome && !ml.empresa) continue;
    await db.insert(leadsTable).values({
      ownerId: oid,
      nome: ml.nome || ml.name || "Decisor",
      empresa: ml.empresa || ml.company || "Empresa",
      email: ml.email || null,
      telefone: ml.telefone || ml.phone || null,
      valor: String(ml.valor ?? ml.value ?? 0),
      score: ml.score ?? 70,
      estagio: ml.estagio ?? "prospeccao",
      segmento: ml.segmento || null,
      faturamento: ml.faturamento || null,
      decisor: ml.decisor || null,
      sellerId: ml.seller_id || null,
    });
    imported++;
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEADS_SINCRONIZADOS",
    detalhes: `${imported} leads importados via sync`,
  });

  res.json({ success: true, imported, message: `${imported} leads sincronizados com sucesso` });
});

router.get("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId)));

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  res.json(toJSON(lead));
});

router.put("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id, list_id, position, motivo_perda, motivo_perda_detalhe, origem, obs } = req.body;
  const oid = ownerId(req);
  const a = alcance(req);
  const meu = condDoAlcance(a, leadsTable.sellerId);
  if (estagioInvalido(estagio)) { res.status(400).json({ error: "Estágio inválido." }); return; }
  if (motivoInvalido(motivo_perda)) { res.status(400).json({ error: "Motivo de perda inválido." }); return; }
  const rua = dadosDaRua(req.body);
  if (!rua.ok) { res.status(400).json({ error: rua.erro }); return; }
  if ((a.tipo === "todos" && !(await daEmpresa("vendedor", seller_id, oid))) || !(await daEmpresa("cliente", contact_id, oid))) {
    res.status(400).json({ error: "Vendedor ou cliente não encontrado nesta empresa." });
    return;
  }

  // O vendedor de antes: passar o negócio para outro avisa o novo dono.
  const sellerAntes = seller_id !== undefined && a.tipo === "todos"
    ? (await db.select({ sellerId: leadsTable.sellerId }).from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid))))[0]?.sellerId ?? null
    : undefined;
  const leadAntes = (list_id !== undefined || estagio !== undefined)
    ? (await db.select({ estagio: leadsTable.estagio }).from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), meu)))[0]
    : undefined;

  const updateData: Record<string, unknown> = {};
  if (nome !== undefined) updateData.nome = nome;
  if (empresa !== undefined) updateData.empresa = empresa;
  if (email !== undefined) updateData.email = email;
  if (telefone !== undefined) updateData.telefone = telefone;
  if (valor !== undefined) updateData.valor = String(valor);
  if (score !== undefined) updateData.score = score;
  if (estagio !== undefined) updateData.estagio = estagio;
  // Mudança de lista: valida a posse e mantém o estágio legado coerente com a lista.
  if (list_id !== undefined) {
    if (list_id != null) {
      const r = await resolveList(oid, Number(list_id));
      if (!r.ok) {
        res.status(404).json({ error: "Lista não encontrada" });
        return;
      }
      updateData.estagio = r.estagio!;
      // Saindo de uma lista "Perdido" pra outra que não é — limpa o motivo,
      // ele não faz mais sentido pra esse negócio reaberto.
      if (!r.isLost && motivo_perda === undefined) {
        updateData.motivoPerda = null;
        updateData.motivoPerdaDetalhe = null;
      }
    }
    updateData.listId = list_id;
  }
  if (position !== undefined) updateData.position = position;
  if (segmento !== undefined) updateData.segmento = segmento;
  if (faturamento !== undefined) updateData.faturamento = faturamento;
  if (decisor !== undefined) updateData.decisor = decisor;
  // Quem distribui os negócios é a gestão: o vendedor não passa o dele adiante
  // nem puxa o de um colega mudando o seller_id.
  if (seller_id !== undefined && a.tipo === "todos") updateData.sellerId = seller_id || null;
  if (contact_id !== undefined) updateData.contactId = contact_id;
  if (motivo_perda !== undefined) updateData.motivoPerda = motivo_perda || null;
  if (motivo_perda_detalhe !== undefined) updateData.motivoPerdaDetalhe = motivo_perda_detalhe || null;
  if (origem !== undefined) updateData.origem = origem || null;
  // `|| null` e não `?? null`: observação apagada pelo vendedor chega como
  // string vazia e tem que virar nulo, senão o campo fica "preenchido com
  // nada" e o front mostra caixa vazia sem saber se há texto.
  if (obs !== undefined) updateData.obs = obs || null;
  Object.assign(updateData, rua.campos);

  // closed_at: grava a data real na 1ª vez que o negócio vira "ganho" por
  // qualquer via (troca de lista ou edição direta do campo estagio); limpa
  // quando ele deixa de ser "ganho".
  if (updateData.estagio !== undefined && leadAntes) {
    if (updateData.estagio === "ganho" && leadAntes.estagio !== "ganho") updateData.closedAt = new Date();
    else if (updateData.estagio !== "ganho" && leadAntes.estagio === "ganho") updateData.closedAt = null;
  }

  // Nada para gravar (ex.: o vendedor só mandou seller_id): o Drizzle recusaria
  // um UPDATE vazio com erro 500. Responde com o negócio como está.
  const entrouGanho = !!leadAntes && updateData.estagio === "ganho" && leadAntes.estagio !== "ganho";
  const saiuGanho = !!leadAntes && updateData.estagio !== undefined && updateData.estagio !== "ganho" && leadAntes.estagio === "ganho";
  const { lead, financeiro } = Object.keys(updateData).length === 0
    ? { lead: (await db.select().from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), meu)))[0], financeiro: null }
    : await db.transaction(async (tx) => {
      const [lead] = await tx.update(leadsTable).set(updateData).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), meu)).returning();
      return { lead, financeiro: lead && saiuGanho ? await desfazerAoSairDoGanho(tx, oid, [id], req) : null };
    });

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  if (sellerAntes !== undefined && lead.sellerId && lead.sellerId !== sellerAntes) avisarLeadAtribuido(oid, lead, req.user?.userId ?? null);

  if (estagio) {
    await db.insert(auditLogsTable).values({
      ownerId: oid,
      operador: "Sistema",
      evento: "LEAD_ATUALIZADO",
      detalhes: `Lead ID ${id} movido para estágio: ${estagio}`,
    });
  }

  res.json({ ...toJSON(lead), _ganho: comGanho(entrouGanho, financeiro) });
});

router.delete("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const oid = ownerId(req);
  const [lead] = await db.delete(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), condDoAlcance(alcance(req), leadsTable.sellerId))).returning();

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }
  // A memória de objeções é do negócio: vai junto com ele.
  await db.delete(objecoesTable).where(and(eq(objecoesTable.leadId, id), eq(objecoesTable.ownerId, oid)));

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEAD_DELETADO",
    detalhes: `Lead ${lead.empresa} (ID: ${id}) removido do CRM`,
  });

  res.sendStatus(204);
});

// DELETE /leads — reset completo
router.delete("/leads", apagarOFunil);

export default router;
