// ───────────────────────────────────────────────────────────
// melhorias-112 — Barbearia Pro: o fechamento do dia e as metas do mês (Barbearia › Fechamento).
//
// As contas ficam em barbearia-fechamento-regras.ts; aqui, o banco: as comandas fechadas (do dia e do mês até ele),
// os itens, os vales em dinheiro, a estrutura (o custo fixo, o imposto e o custo do minuto da cadeira), as metas e o
// dia fechado (a conferência do dinheiro da gaveta, com o resumo daquele momento).
// ───────────────────────────────────────────────────────────
import { and, eq, gte, lte, sql } from "drizzle-orm";
import {
  db, barbeariaComandasTable, barbeariaComandaItensTable, barbeariaValesTable, barbeariaServicosTable, barbeariaProdutosTable,
  barbeariaMetasTable, barbeariaDiasTable,
} from "@workspace/db";
import { ErroDaAgenda, barbeirosDe, perfilDe } from "./barbearia-agenda";
import { agoraEmBrasilia, diaDaSemana } from "./barbearia-agenda-regras";
import { cadeira, servicoGuardado } from "./barbearia-regras";
import { contasDoDia, diasDeTrabalho, falaDoDia, lerConferencia, lerMetas, progressoDaMeta, vendasDe } from "./barbearia-fechamento-regras";

const C = barbeariaComandasTable, I = barbeariaComandaItensTable, V = barbeariaValesTable, M = barbeariaMetasTable, D = barbeariaDiasTable;

/** As comandas fechadas de um período (pela data da comanda) e os itens delas. */
async function fechadas(dono: number, de: string, ate: string) {
  const noPeriodo = and(eq(C.ownerId, dono), eq(C.status, "fechada"), gte(C.data, de), lte(C.data, ate));
  const [comandas, itens] = await Promise.all([
    db.select({ id: C.id, data: C.data, totalCentavos: C.totalCentavos, caixinhaCentavos: C.caixinhaCentavos, caixinhaBarbeiroId: C.caixinhaBarbeiroId, pagamentos: C.pagamentos })
      .from(C).where(noPeriodo),
    db.select({
      comandaId: I.comandaId, tipo: I.tipo, refId: I.refId, quantidade: I.quantidade, totalCentavos: I.totalCentavos, clubeCentavos: I.clubeCentavos,
      comissaoCentavos: I.comissaoCentavos, barbeiroId: I.barbeiroId, barbeiroNome: I.barbeiroNome,
    }).from(I).innerJoin(C, eq(I.comandaId, C.id)).where(and(eq(I.ownerId, dono), noPeriodo)),
  ]);
  return { comandas, itens };
}

/** A tela do Fechamento: as contas do dia, as metas do mês até o dia, o dia fechado (se foi) e o resumo falado. */
export async function fechamentoDoDia(dono: number, data: string) {
  const hoje = agoraEmBrasilia().data;
  const [{ perfil }, equipe, servicosL, produtosL, metasL, doMes, [vales], [abertas], [dia]] = await Promise.all([
    perfilDe(dono), barbeirosDe(dono),
    db.select({ id: barbeariaServicosTable.id, nome: barbeariaServicosTable.nome, dados: barbeariaServicosTable.dados }).from(barbeariaServicosTable).where(eq(barbeariaServicosTable.ownerId, dono)),
    db.select({ id: barbeariaProdutosTable.id, custo: barbeariaProdutosTable.custoCentavos }).from(barbeariaProdutosTable).where(eq(barbeariaProdutosTable.ownerId, dono)),
    db.select({ barbeiroId: M.barbeiroId, valor: M.valorCentavos }).from(M).where(eq(M.ownerId, dono)),
    fechadas(dono, `${data.slice(0, 7)}-01`, data),
    db.select({ v: sql<number>`coalesce(sum(${V.valorCentavos}), 0)::int` }).from(V).where(and(eq(V.ownerId, dono), eq(V.tipo, "vale"), eq(V.data, data))),
    db.select({ n: sql<number>`count(*)::int` }).from(C).where(and(eq(C.ownerId, dono), eq(C.status, "aberta"), eq(C.data, data))),
    db.select().from(D).where(and(eq(D.ownerId, dono), eq(D.data, data))).limit(1),
  ]);
  const servicos = new Map(servicosL.map((s) => { const g = servicoGuardado(s.nome, s.dados); return [s.id, { minutos: g.execMin + g.limpezaMin, insumos: g.produtos + g.cortesia }] as const; }));
  const custoDosProdutos = new Map(produtosL.filter((p) => p.custo !== null).map((p) => [p.id, p.custo!] as const));
  const contas = contasDoDia({
    data, comandas: doMes.comandas.filter((c) => c.data === data), itens: doMes.itens, equipe, servicos, custoDosProdutos, perfil,
    custoMinuto: cadeira(perfil).custoMinuto, vales: vales?.v ?? 0,
  });

  // As metas do mês, com o que foi vendido do dia 1 até o dia escolhido.
  const vendidoNoMes = vendasDe(doMes.comandas, doMes.itens);
  const metaDe = new Map(metasL.map((m) => [m.barbeiroId, m.valor]));
  const alguemTrabalha = (d: string) => !equipe.length || equipe.some((b) => b.barbeiro.dias.includes(diaDaSemana(d)));
  const loja = metaDe.get(0) ?? null;
  const metas = {
    barbearia: { meta_centavos: loja, vendido_mes_centavos: vendidoNoMes.total, progresso: loja ? progressoDaMeta(loja, vendidoNoMes.total, diasDeTrabalho(data, alguemTrabalha)) : null },
    barbeiros: equipe.map((b) => {
      const m = metaDe.get(b.id) ?? null, feito = vendidoNoMes.porBarbeiro.get(b.id) ?? 0;
      return {
        id: b.id, nome: b.barbeiro.nome, meta_centavos: m, vendido_mes_centavos: feito,
        progresso: m ? progressoDaMeta(m, feito, diasDeTrabalho(data, (d) => b.barbeiro.dias.includes(diaDaSemana(d)))) : null,
      };
    }),
  };
  const n = abertas?.n ?? 0;
  const resumoDoFechamento = dia?.resumo && typeof dia.resumo === "object" ? (dia.resumo as { vendas_centavos?: unknown }) : null;
  return {
    data, hoje, abertas: n, contas, metas,
    fechado: dia ? {
      troco_centavos: dia.trocoCentavos, contado_centavos: dia.contadoCentavos, esperado_centavos: dia.esperadoCentavos, diferenca_centavos: dia.diferencaCentavos,
      nota: dia.nota, por: dia.fechadoPorNome, em: dia.fechadoEm,
      // Uma comanda fechada (ou cancelada) depois do fechamento muda as vendas: a tela pede para fechar de novo.
      mudou: Number(resumoDoFechamento?.vendas_centavos) !== contas.vendas_centavos,
    } : null,
    fala: falaDoDia({ data, hoje, contas, meta: metas.barbearia.progresso, abertas: n }),
  };
}

/** Fecha o dia: confere o dinheiro da gaveta (o troco de manhã, mais o dinheiro das comandas, menos os vales) e guarda. */
export async function fecharODia(dono: number, corpo: unknown, quem: string | null) {
  const lido = lerConferencia(corpo, agoraEmBrasilia().data);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const f = await fechamentoDoDia(dono, lido.valor.data);
  if (f.abertas) {
    throw new ErroDaAgenda(409, `${f.abertas === 1 ? "Uma comanda deste dia ainda está aberta" : `${f.abertas} comandas deste dia ainda estão abertas`}: feche ou cancele antes de fechar o dia.`);
  }
  const esperado = lido.valor.troco + f.contas.dinheiro_esperado_centavos;
  const valores = {
    trocoCentavos: lido.valor.troco, contadoCentavos: lido.valor.contado, esperadoCentavos: esperado, diferencaCentavos: lido.valor.contado - esperado,
    nota: lido.valor.nota || null, fechadoPorNome: quem, fechadoEm: new Date(),
    resumo: { comandas: f.contas.comandas, vendas_centavos: f.contas.vendas_centavos, entrou_centavos: f.contas.entrou_centavos, sobra_centavos: f.contas.sobra_centavos },
  };
  await db.insert(D).values({ ownerId: dono, data: lido.valor.data, ...valores }).onConflictDoUpdate({ target: [D.ownerId, D.data], set: valores });
  return fechamentoDoDia(dono, lido.valor.data);
}

/** As metas do mês (a da barbearia e a de cada barbeiro): valem todo mês, até mudar. */
export async function gravarMetas(dono: number, corpo: unknown, quem: string | null, data: string) {
  const lido = lerMetas(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const equipe = await barbeirosDe(dono);
  for (const id of lido.valor.barbeiros.keys()) if (!equipe.some((b) => b.id === id)) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
  const todas: [number, number | null][] = [...(lido.valor.barbearia !== undefined ? [[0, lido.valor.barbearia] as [number, number | null]] : []), ...lido.valor.barbeiros];
  await db.transaction(async (tx) => {
    for (const [id, valor] of todas) {
      if (valor === null) { await tx.delete(M).where(and(eq(M.ownerId, dono), eq(M.barbeiroId, id))); continue; }
      await tx.insert(M).values({ ownerId: dono, barbeiroId: id, valorCentavos: valor, atualizadoPor: quem })
        .onConflictDoUpdate({ target: [M.ownerId, M.barbeiroId], set: { valorCentavos: valor, atualizadoPor: quem, atualizadoEm: new Date() } });
    }
  });
  return fechamentoDoDia(dono, data);
}
