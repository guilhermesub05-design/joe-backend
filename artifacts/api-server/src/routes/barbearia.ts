// ───────────────────────────────────────────────────────────
// melhorias-97 — Produtos › Serviços › Barbearia (etapa 1: o precificador)
//
//   GET    /servicos/barbearia/painel          a estrutura, o cardápio com a conta de cada serviço e o resumo
//   POST   /servicos/barbearia/previa          a conta de um rascunho (estrutura e/ou serviço), sem salvar — a tela ao vivo
//   PUT    /servicos/barbearia/perfil          salva a estrutura (custos fixos, cadeiras, ocupação, impostos, comissão)
//   POST   /servicos/barbearia/servicos        novo serviço
//   PUT    /servicos/barbearia/servicos/:id    muda um serviço
//   DELETE /servicos/barbearia/servicos/:id    tira do cardápio (fica guardado, para a agenda da etapa 2)
//   POST   /servicos/barbearia/kit             o kit da barbearia em 1 clique (só o que falta; a estrutura de exemplo se não houver)
//
// melhorias-98 — etapa 2: os barbeiros e a agenda (lib/barbearia-agenda.ts)
//   GET    /servicos/barbearia/barbeiros                 a equipe
//   POST   /servicos/barbearia/barbeiros                 novo barbeiro (turno, almoço, dias, comissão; ou o dono na cadeira)
//   PUT    /servicos/barbearia/barbeiros/:id             muda um barbeiro
//   DELETE /servicos/barbearia/barbeiros/:id             tira da equipe (409 se ainda tem cliente marcado)
//   GET    /servicos/barbearia/horarios?barbeiro&servico&data   a grade do dia (livres e ocupados)
//   GET    /servicos/barbearia/agenda?data&barbeiro      os horários do dia, o resumo, a equipe e os serviços
//   GET    /servicos/barbearia/agenda/periodo?de&ate&barbeiro  melhorias-103: os horários de até 45 dias (o calendário)
//   POST   /servicos/barbearia/agendamentos              marca (vira compromisso na Agenda do JOE)
//   POST   /servicos/barbearia/agendamentos/:id/concluir lança no caixa (a receita e o repasse) — uma vez só
//   POST   /servicos/barbearia/agendamentos/:id/cancelar libera a cadeira
//
// melhorias-105 — Barbearia Pro, pacote 2: Agenda sem faltas (lib/barbearia-sinal.ts)
//   POST   /servicos/barbearia/agendamentos/:id/faltou          o cliente não veio (só depois de o horário começar)
//   POST   /servicos/barbearia/agendamentos/:id/desfazer-falta  marcou a falta por engano
//   GET    /servicos/barbearia/agendamentos/:id/sinal           o Pix do sinal (o QR Code e o copia e cola)
//   POST   /servicos/barbearia/agendamentos/:id/sinal/conferir  confere no Asaas se o sinal caiu
//   GET    /servicos/barbearia/faltas?telefone                  as faltas do cliente e a regra (o aviso ao marcar)
//   GET    /servicos/barbearia/regras-da-agenda                 a regra do sinal (e se o Asaas está conectado)
//   PUT    /servicos/barbearia/regras-da-agenda                 muda a regra do sinal
//
// Custos e margens são da gestão: routes/index.ts monta exigeRecurso("produtos") e
// soGestao em /servicos. A conta mora em lib/barbearia-regras.ts; a tela nunca manda
// número calculado — o servidor lê o que foi digitado e calcula.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, asc, eq } from "drizzle-orm";
import { db, barbeariaPerfilTable, barbeariaServicosTable, barbeariaBarbeirosTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import {
  PERFIL_PADRAO, cadeira, calcular, dadosDoServico, kitQueFalta, lerPerfil, lerServico, painel, servicoGuardado,
  type PerfilBarbearia,
} from "../lib/barbearia-regras";
import {
  agoraEmBrasilia, dadosDoBarbeiro, dataValida, horaDe, lerBarbeiro, minutosDe, somarDias, chaveDoTelefone, lerRegraDoSinal, type Barbeiro,
} from "../lib/barbearia-agenda-regras";
import {
  ErroDaAgenda, agendaDoDia, barbeirosDe, cancelar, concluir, gradeDoDia, horariosPelaFrente, marcar, perfilDe, servicosDaAgenda,
  agendaDoPeriodo, MAX_DIAS_DO_PERIODO, vencerSinais, marcarFalta, desfazerFalta, faltasDe, faltasDosHorarios, type AgendamentoParaTela,
} from "../lib/barbearia-agenda";
import { marcarComSinal, conferirSinal, sinalDoHorario, sinaisDosHorarios, regraDoSinal, gravarRegraDoSinal } from "../lib/barbearia-sinal"; // melhorias-105
import { contaAtiva } from "../lib/asaas-empresa";
import { clubeDosTelefones } from "../lib/barbearia-clube"; // melhorias-106
import { comandasDosHorarios } from "../lib/barbearia-caixa"; // melhorias-102
import { painelDoLink } from "../lib/barbearia-link"; // melhorias-110
import { esperaDoDia } from "../lib/barbearia-espera"; // melhorias-111

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";

async function painelDe(dono: number) {
  const { perfil, salvo } = await perfilDe(dono);
  const linhas = await db.select().from(barbeariaServicosTable)
    .where(and(eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true)))
    .orderBy(asc(barbeariaServicosTable.id));
  return { salvo, ...painel(perfil, linhas.map((l) => ({ id: l.id, servico: servicoGuardado(l.nome, l.dados) }))) };
}

async function gravarPerfil(dono: number, perfil: PerfilBarbearia, quem: string | null): Promise<void> {
  await db.insert(barbeariaPerfilTable).values({ ownerId: dono, dados: perfil, atualizadoPor: quem })
    .onConflictDoUpdate({ target: barbeariaPerfilTable.ownerId, set: { dados: perfil, atualizadoEm: new Date(), atualizadoPor: quem } });
}

const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

router.get("/servicos/barbearia/painel", responder(async (req, res) => {
  res.json(await painelDe(ownerId(req)));
}));

router.post("/servicos/barbearia/previa", responder(async (req, res) => {
  const corpo = (req.body ?? {}) as { perfil?: unknown; servico?: unknown };
  let perfil: PerfilBarbearia;
  if (corpo.perfil !== undefined) {
    const lp = lerPerfil(corpo.perfil);
    if (!lp.ok) { res.status(400).json({ error: lp.erro, campo: "perfil" }); return; }
    perfil = lp.valor;
  } else perfil = (await perfilDe(ownerId(req))).perfil;
  const resposta: Record<string, unknown> = { cadeira: cadeira(perfil) };
  if (corpo.servico !== undefined) {
    const ls = lerServico(corpo.servico);
    if (!ls.ok) { res.status(400).json({ error: ls.erro, campo: "servico", cadeira: resposta.cadeira }); return; }
    resposta.calculo = calcular(perfil, ls.valor);
  }
  res.json(resposta);
}));

router.put("/servicos/barbearia/perfil", responder(async (req, res) => {
  const lp = lerPerfil(req.body);
  if (!lp.ok) { res.status(400).json({ error: lp.erro }); return; }
  const dono = ownerId(req);
  await gravarPerfil(dono, lp.valor, req.user?.name ?? null);
  res.json(await painelDe(dono));
}));

router.post("/servicos/barbearia/servicos", responder(async (req, res) => {
  const ls = lerServico(req.body);
  if (!ls.ok) { res.status(400).json({ error: ls.erro }); return; }
  const dono = ownerId(req);
  const [novo] = await db.insert(barbeariaServicosTable)
    .values({ ownerId: dono, nome: ls.valor.nome, dados: dadosDoServico(ls.valor) })
    .returning({ id: barbeariaServicosTable.id });
  res.status(201).json({ id: novo!.id, ...(await painelDe(dono)) });
}));

router.put("/servicos/barbearia/servicos/:id", responder(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(404).json({ error: "Serviço não encontrado." }); return; }
  const ls = lerServico(req.body);
  if (!ls.ok) { res.status(400).json({ error: ls.erro }); return; }
  const dono = ownerId(req);
  const feito = await db.update(barbeariaServicosTable)
    .set({ nome: ls.valor.nome, dados: dadosDoServico(ls.valor), atualizadoEm: new Date() })
    .where(and(eq(barbeariaServicosTable.id, id), eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true)))
    .returning({ id: barbeariaServicosTable.id });
  if (!feito.length) { res.status(404).json({ error: "Serviço não encontrado." }); return; }
  res.json(await painelDe(dono));
}));

router.delete("/servicos/barbearia/servicos/:id", responder(async (req, res) => {
  const id = Number(req.params.id);
  const dono = ownerId(req);
  if (Number.isSafeInteger(id) && id > 0) {
    await db.update(barbeariaServicosTable).set({ ativo: false, atualizadoEm: new Date() })
      .where(and(eq(barbeariaServicosTable.id, id), eq(barbeariaServicosTable.ownerId, dono)));
  }
  res.json(await painelDe(dono));
}));

router.post("/servicos/barbearia/kit", responder(async (req, res) => {
  const dono = ownerId(req);
  const { salvo } = await perfilDe(dono);
  if (!salvo) await gravarPerfil(dono, PERFIL_PADRAO, req.user?.name ?? null);
  const tem = await db.select({ nome: barbeariaServicosTable.nome }).from(barbeariaServicosTable)
    .where(and(eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true)));
  const faltam = kitQueFalta(tem.map((t) => t.nome));
  if (faltam.length) {
    await db.insert(barbeariaServicosTable).values(faltam.map((s) => ({ ownerId: dono, nome: s.nome, dados: dadosDoServico(s) })));
  }
  res.json({ adicionados: faltam.length, estruturaDeExemplo: !salvo, ...(await painelDe(dono)) });
}));

// ── melhorias-98: os barbeiros ────────────────────────────────────────
const barbeiroParaTela = (id: number, b: Barbeiro) => ({
  id, nome: b.nome, especialidade: b.especialidade, dono: b.dono, comissao: b.comissao, dias: b.dias,
  inicio: horaDe(b.inicio), fim: horaDe(b.fim),
  almoco_inicio: b.almocoInicio === null ? "" : horaDe(b.almocoInicio), almoco_fim: b.almocoFim === null ? "" : horaDe(b.almocoFim),
});
const equipe = async (dono: number) => ({ barbeiros: (await barbeirosDe(dono)).map((x) => barbeiroParaTela(x.id, x.barbeiro)) });
const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

router.get("/servicos/barbearia/barbeiros", responder(async (req, res) => {
  res.json(await equipe(ownerId(req)));
}));

router.post("/servicos/barbearia/barbeiros", responder(async (req, res) => {
  const lb = lerBarbeiro(req.body);
  if (!lb.ok) { res.status(400).json({ error: lb.erro }); return; }
  const dono = ownerId(req);
  const [novo] = await db.insert(barbeariaBarbeirosTable).values({ ownerId: dono, nome: lb.valor.nome, dados: dadosDoBarbeiro(lb.valor) })
    .returning({ id: barbeariaBarbeirosTable.id });
  res.status(201).json({ id: novo!.id, ...(await equipe(dono)) });
}));

router.put("/servicos/barbearia/barbeiros/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Barbeiro não encontrado." }); return; }
  const lb = lerBarbeiro(req.body);
  if (!lb.ok) { res.status(400).json({ error: lb.erro }); return; }
  const dono = ownerId(req);
  const feito = await db.update(barbeariaBarbeirosTable)
    .set({ nome: lb.valor.nome, dados: dadosDoBarbeiro(lb.valor), atualizadoEm: new Date() })
    .where(and(eq(barbeariaBarbeirosTable.id, id), eq(barbeariaBarbeirosTable.ownerId, dono), eq(barbeariaBarbeirosTable.ativo, true)))
    .returning({ id: barbeariaBarbeirosTable.id });
  if (!feito.length) { res.status(404).json({ error: "Barbeiro não encontrado." }); return; }
  res.json(await equipe(dono));
}));

router.delete("/servicos/barbearia/barbeiros/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  const dono = ownerId(req);
  if (id !== null) {
    const marcados = await horariosPelaFrente(dono, id);
    if (marcados > 0) {
      res.status(409).json({ error: `Ainda há ${marcados === 1 ? "1 cliente marcado" : `${marcados} clientes marcados`} com este barbeiro. Cancele ou conclua antes de tirá-lo da equipe.` });
      return;
    }
    await db.update(barbeariaBarbeirosTable).set({ ativo: false, atualizadoEm: new Date() })
      .where(and(eq(barbeariaBarbeirosTable.id, id), eq(barbeariaBarbeirosTable.ownerId, dono)));
  }
  res.json(await equipe(dono));
}));

// ── melhorias-98: a agenda ────────────────────────────────────────────
router.get("/servicos/barbearia/horarios", responder(async (req, res) => {
  const barbeiro = idDe(req.query.barbeiro), servico = idDe(req.query.servico), data = String(req.query.data ?? "");
  if (barbeiro === null || servico === null || !dataValida(data)) { res.status(400).json({ error: "Escolha o barbeiro, o serviço e o dia." }); return; }
  const g = await gradeDoDia(ownerId(req), barbeiro, servico, data);
  res.json({
    trabalha: g.trabalha, duracao: g.duracao, preco_centavos: g.preco,
    horarios: g.horarios.map((h) => ({ inicio: horaDe(h.inicio), fim: horaDe(h.fim), inicio_min: h.inicio, livre: h.livre, ...(h.encaixe ? { encaixe: true } : {}) })),
  });
}));

/**
 * O que a agenda mostra de cada horário: a comanda (melhorias-102: o check-in abre a comanda; fechar a comanda conclui
 * o horário), as faltas do cliente e o sinal pelo Pix (melhorias-105).
 */
async function comComandaESinal(dono: number, lista: AgendamentoParaTela[]) {
  const ids = lista.map((a) => a.id);
  const [comandas, sinais, faltas, clube] = await Promise.all([
    comandasDosHorarios(dono, ids), sinaisDosHorarios(dono, ids), faltasDosHorarios(dono, lista), clubeDosTelefones(dono, lista.map((a) => a.telefone)),
  ]);
  return lista.map((a) => {
    const c = comandas.get(a.id), s = sinais.get(a.id), k = chaveDoTelefone(a.telefone), cl = k ? clube.get(k) : undefined;
    return {
      ...a, ...(c ? { comanda_id: c.id, comanda_numero: c.numero, comanda_status: c.status } : {}),
      faltas: k ? faltas.get(k) ?? 0 : 0, ...(s ? { sinal: s } : {}),
      // melhorias-106: o cliente é do clube (em dia na data do horário, ou não).
      ...(cl ? { clube: { plano: cl.plano, em_dia: !!cl.pagoAte && cl.pagoAte >= a.data } } : {}),
    };
  });
}

router.get("/servicos/barbearia/agenda", responder(async (req, res) => {
  const dono = ownerId(req);
  const hoje = agoraEmBrasilia().data;
  const data = dataValida(req.query.data) ? req.query.data : hoje;
  const barbeiro = idDe(req.query.barbeiro);
  await vencerSinais(dono);
  const agendamentos = await comComandaESinal(dono, await agendaDoDia(dono, data, barbeiro));
  const vivos = agendamentos.filter((a) => a.status !== "cancelado" && a.status !== "faltou");
  res.json({
    data, hoje, agendamentos,
    // melhorias-105: a regra do sinal e se dá para pedir o Pix (o Asaas conectado).
    regra: await regraDoSinal(dono), asaas: Boolean(await contaAtiva(dono)),
    // melhorias-110: o link para o cliente marcar sozinho (o cartão do lado do calendário).
    link: await painelDoLink(dono),
    // melhorias-111: a lista de espera do dia (o cartão do lado do calendário).
    espera: await esperaDoDia(dono, data),
    resumo: {
      faltas: agendamentos.filter((a) => a.status === "faltou").length,
      horarios: vivos.length,
      previsto_centavos: vivos.reduce((t, a) => t + a.preco_centavos, 0),
      concluido_centavos: vivos.filter((a) => a.status === "concluido").reduce((t, a) => t + a.preco_centavos, 0),
    },
    ...(await equipe(dono)),
    servicos: (await servicosDaAgenda(dono)).map((s) => ({ id: s.id, nome: s.nome, preco_centavos: s.preco, minutos: s.minutos })),
  });
}));

// melhorias-103: o calendário (a semana, o mês e os pontinhos do calendário pequeno): os horários de um período.
router.get("/servicos/barbearia/agenda/periodo", responder(async (req, res) => {
  const de = String(req.query.de ?? ""), ate = String(req.query.ate ?? "");
  if (!dataValida(de) || !dataValida(ate) || ate < de || somarDias(de, MAX_DIAS_DO_PERIODO) < ate) {
    res.status(400).json({ error: `Escolha um período de até ${MAX_DIAS_DO_PERIODO} dias.` }); return;
  }
  const dono = ownerId(req);
  await vencerSinais(dono);
  const lista = await agendaDoPeriodo(dono, de, ate, idDe(req.query.barbeiro));
  res.json({ de, ate, hoje: agoraEmBrasilia().data, agendamentos: await comComandaESinal(dono, lista) });
}));

router.post("/servicos/barbearia/agendamentos", responder(async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const barbeiroId = idDe(b.barbeiro_id), servicoId = idDe(b.servico_id);
  const inicio = minutosDe(b.inicio);
  if (barbeiroId === null || servicoId === null) { res.status(400).json({ error: "Escolha o barbeiro e o serviço." }); return; }
  if (!dataValida(b.data) || inicio === null || Number.isNaN(inicio)) { res.status(400).json({ error: "Escolha o dia e o horário." }); return; }
  const digitos = typeof b.telefone === "string" ? b.telefone.replace(/\D/g, "") : "";
  if (digitos && (digitos.length < 10 || digitos.length > 13)) { res.status(400).json({ error: "WhatsApp do cliente: com o DDD (ex.: 31 99999-9999), ou deixe em branco." }); return; }
  // melhorias-105: quem já faltou paga o sinal pelo Pix (a regra da barbearia); a gestão pode dispensar desta vez.
  const feito = await marcarComSinal(ownerId(req), {
    barbeiroId, servicoId, data: b.data, inicio, cliente: typeof b.cliente === "string" ? b.cliente : "",
    telefone: digitos || null, origem: "tela", quem: req.user?.name ?? null,
  }, b.dispensar_sinal === true);
  res.status(201).json({ ...feito.horario, sinal: feito.sinal, faltas: feito.faltas, aviso: feito.aviso });
}));

router.post("/servicos/barbearia/agendamentos/:id/concluir", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await concluir(req, ownerId(req), id));
}));

router.post("/servicos/barbearia/agendamentos/:id/cancelar", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await cancelar(ownerId(req), id));
}));

// ── melhorias-105: Agenda sem faltas ──────────────────────────────────
router.post("/servicos/barbearia/agendamentos/:id/faltou", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await marcarFalta(ownerId(req), id));
}));

router.post("/servicos/barbearia/agendamentos/:id/desfazer-falta", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await desfazerFalta(ownerId(req), id));
}));

router.get("/servicos/barbearia/agendamentos/:id/sinal", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await sinalDoHorario(ownerId(req), id));
}));

router.post("/servicos/barbearia/agendamentos/:id/sinal/conferir", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  res.json(await conferirSinal(ownerId(req), id));
}));

router.get("/servicos/barbearia/faltas", responder(async (req, res) => {
  const dono = ownerId(req);
  const chave = chaveDoTelefone(req.query.telefone);
  // melhorias-106: e se é do clube (o plano e até quando está pago).
  const clube = chave ? (await clubeDosTelefones(dono, [String(req.query.telefone)])).get(chave) : undefined;
  res.json({
    faltas: chave ? await faltasDe(db, dono, chave) : 0, regra: await regraDoSinal(dono), asaas: Boolean(await contaAtiva(dono)),
    clube: clube ? { plano: clube.plano, pago_ate: clube.pagoAte } : null,
  });
}));

router.get("/servicos/barbearia/regras-da-agenda", responder(async (req, res) => {
  const dono = ownerId(req);
  res.json({ regra: await regraDoSinal(dono), asaas: Boolean(await contaAtiva(dono)) });
}));

router.put("/servicos/barbearia/regras-da-agenda", responder(async (req, res) => {
  const lido = lerRegraDoSinal(req.body);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const dono = ownerId(req);
  await gravarRegraDoSinal(dono, lido.valor, req.user?.name ?? null);
  res.json({ regra: lido.valor, asaas: Boolean(await contaAtiva(dono)) });
}));

export default router;
