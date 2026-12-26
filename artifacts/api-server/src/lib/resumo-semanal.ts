// ─────────────────────────────────────────────────────────────────────────────
// Resumo semanal por e-mail para a gestão — as regras, puras
//
// Toda segunda, às 8h de Brasília, quem dirige a empresa recebe a semana que
// passou num e-mail: o que fechou, o que entrou, como o mês está contra a meta,
// quem se destacou e o que está parado ou sem dono. O diretor recebe por
// padrão; o gestor liga se quiser; qualquer um desliga em Meu Perfil.
//
// O envio (banco, e-mail, a trava contra mandar duas vezes) mora em
// lib/resumo-envio.ts. Aqui só a conta e o texto, para serem testados sem nada.
// ─────────────────────────────────────────────────────────────────────────────
import { ritmoDoMes, ehGanho, noMesDe, DIAS_PARADO, type Ritmo } from "./painel.ts";
import { CATEGORIAS, ROTULO, ehCategoria, type Categoria } from "./objecoes.ts";

const HORA = 3600000;
const DIA = 24 * HORA;
// Brasília é UTC-3 o ano inteiro (não há horário de verão desde 2019).
const BRT = 3 * HORA;

/** A segunda-feira, 00:00 de Brasília, da semana em que `t` cai (como instante). */
export function segundaDaSemana(t: Date): Date {
  const br = new Date(t.getTime() - BRT); // o relógio de Brasília, lido em UTC
  const desdeSegunda = (br.getUTCDay() + 6) % 7; // segunda = 0 ... domingo = 6
  return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate()) - desdeSegunda * DIA + BRT);
}

export type Semana = { inicio: Date; fim: Date; chave: string };

/** A semana (segunda a domingo, Brasília) que terminou antes da semana de `agora`. */
export function semanaAnterior(agora: Date): Semana {
  const fim = segundaDaSemana(agora);
  const inicio = new Date(fim.getTime() - 7 * DIA);
  return { inicio, fim, chave: new Date(inicio.getTime() - BRT).toISOString().slice(0, 10) };
}

/**
 * É hora de mandar o resumo da semana passada? Da segunda às 8h até o fim da
 * terça (Brasília). Quem estava fora do ar na segunda recebe na terça; depois
 * disso a semana fica sem resumo — um "resumo da semana passada" chegando na
 * sexta, logo depois de uma atualização do servidor, mais confunde que ajuda.
 */
export function horaDoResumo(agora: Date): boolean {
  const segunda = segundaDaSemana(agora).getTime();
  return agora.getTime() >= segunda + 8 * HORA && agora.getTime() < segunda + 2 * DIA;
}

/** Quem recebe: o diretor por padrão; o gestor só se ligar. A escolha da pessoa vale sobre o padrão. */
export function recebeResumo(papel: string, escolha: boolean | null | undefined): boolean {
  if (papel !== "diretor" && papel !== "gestor") return false;
  return escolha ?? papel === "diretor";
}

export type NegocioDoResumo = {
  id: number; nome: string; empresa: string; valor: number; listId: number | null; estagio: string;
  sellerId: number | null; closedAt: Date | null; criadoEm: Date;
};
export type ColunaDoResumo = { id: number; isWon: boolean; isLost: boolean };

export type Resumo = {
  semana: Semana;
  ganhos: { n: number; valor: number };
  novos: { n: number; valor: number };
  /** O mês do domingo que fechou a semana, até aquele domingo. */
  mes: { receita: number; meta: number | null; ritmo: Ritmo; nome: string };
  destaque: { nome: string; valor: number; n: number } | null;
  parados: { n: number; valor: number; top: { empresa: string; dias: number; valor: number; vendedor: string | null }[] };
  semDono: number;
  totalNegocios: number;
  /** As visitas do suporte JOE (o Master Admin) à empresa na semana. */
  suporte: { visitas: number; alteracoes: number };
  /** As objeções que os clientes levantaram na semana (lib/objecoes.ts), por negócio. */
  objecoes: { negocios: number; top: { rotulo: string; negocios: number }[] };
};

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export function montarResumo(a: {
  semana: Semana;
  negocios: readonly NegocioDoResumo[];
  colunas: readonly ColunaDoResumo[];
  vendedores: ReadonlyMap<number, string>;
  /** Última atividade (lead_history) de cada negócio, em ms. */
  ultimaAtividade: ReadonlyMap<number, number>;
  /** A meta do mês, quando a empresa a definiu. */
  meta: number | null;
  /** A receita do mês até o domingo, da fonte única (lib/metricas.ts, issue #3): fechado no CRM + vendas avulsas. Sem ela, os ganhos do mês. */
  receitaDoMes?: number;
  /** As visitas do suporte JOE na semana (lib/acessos-plataforma.ts). */
  visitasDoSuporte?: readonly { alteracoes: number }[];
  /** As objeções registradas na semana (lib/objecoes.ts). */
  objecoesDaSemana?: readonly { leadId: number; categoria: string }[];
}): Resumo {
  const { inicio, fim } = a.semana;
  const naSemana = (d: Date | null) => !!d && d.getTime() >= inicio.getTime() && d.getTime() < fim.getTime();
  const ganhoIds = new Set(a.colunas.filter((c) => c.isWon).map((c) => c.id));
  const perdidoIds = new Set(a.colunas.filter((c) => c.isLost).map((c) => c.id));
  const soma = (xs: readonly NegocioDoResumo[]) => Math.round(xs.reduce((s, l) => s + l.valor, 0) * 100) / 100;

  const ganhos = a.negocios.filter((l) => ehGanho(l, ganhoIds));
  const ganhosDaSemana = ganhos.filter((l) => naSemana(l.closedAt));
  const novos = a.negocios.filter((l) => naSemana(l.criadoEm));

  // O mês do domingo, ao meio-dia de Brasília (15h UTC): o mesmo dia e o mesmo
  // mês nos dois relógios, que é o que o ritmo do Dashboard usa.
  const referencia = new Date(fim.getTime() - DIA + 12 * HORA);
  const doMes = ganhos.filter((l) => l.closedAt && l.closedAt.getTime() < fim.getTime() && noMesDe(l.closedAt, referencia));
  const receitaMes = a.receitaDoMes ?? soma(doMes);

  // O destaque: quem mais vendeu na semana (empate: mais negócios).
  const porVendedor = new Map<number, { valor: number; n: number }>();
  for (const l of ganhosDaSemana) {
    if (l.sellerId === null || !a.vendedores.has(l.sellerId)) continue;
    const v = porVendedor.get(l.sellerId) ?? { valor: 0, n: 0 };
    porVendedor.set(l.sellerId, { valor: v.valor + l.valor, n: v.n + 1 });
  }
  const melhor = [...porVendedor.entries()].sort((x, y) => y[1].valor - x[1].valor || y[1].n - x[1].n)[0];

  const abertos = a.negocios.filter((l) => l.listId !== null && !ganhoIds.has(l.listId) && !perdidoIds.has(l.listId));
  const parados = abertos
    .map((l) => ({ l, dias: Math.floor((fim.getTime() - (a.ultimaAtividade.get(l.id) ?? l.criadoEm.getTime())) / DIA) }))
    .filter((x) => x.dias >= DIAS_PARADO)
    .sort((x, y) => y.l.valor * y.dias - x.l.valor * x.dias || y.dias - x.dias);

  return {
    semana: a.semana,
    ganhos: { n: ganhosDaSemana.length, valor: soma(ganhosDaSemana) },
    novos: { n: novos.length, valor: soma(novos) },
    mes: {
      receita: receitaMes,
      meta: a.meta && a.meta > 0 ? a.meta : null,
      ritmo: ritmoDoMes(receitaMes, a.meta, ganhos.length > 0, referencia),
      nome: MESES[referencia.getUTCMonth()]!,
    },
    destaque: melhor ? { nome: a.vendedores.get(melhor[0])!, valor: Math.round(melhor[1].valor * 100) / 100, n: melhor[1].n } : null,
    parados: {
      n: parados.length,
      valor: soma(parados.map((x) => x.l)),
      top: parados.slice(0, 3).map((x) => ({
        empresa: x.l.empresa || x.l.nome, dias: x.dias, valor: x.l.valor,
        vendedor: x.l.sellerId !== null ? a.vendedores.get(x.l.sellerId) ?? null : null,
      })),
    },
    semDono: abertos.filter((l) => l.sellerId === null).length,
    totalNegocios: a.negocios.length,
    suporte: {
      visitas: a.visitasDoSuporte?.length ?? 0,
      alteracoes: (a.visitasDoSuporte ?? []).reduce((s, v) => s + v.alteracoes, 0),
    },
    objecoes: objecoesDaSemana(a.objecoesDaSemana ?? []),
  };
}

// Por categoria, em quantos NEGÓCIOS ela apareceu (o mesmo cliente dizendo
// "caro" três vezes é um negócio só). As três que mais apareceram.
function objecoesDaSemana(lista: readonly { leadId: number; categoria: string }[]): Resumo["objecoes"] {
  const porCategoria = new Map<Categoria, Set<number>>();
  for (const o of lista) {
    const c = ehCategoria(o.categoria) ? o.categoria : "outra";
    porCategoria.set(c, (porCategoria.get(c) ?? new Set()).add(o.leadId));
  }
  const top = [...porCategoria.entries()]
    .sort((x, y) => y[1].size - x[1].size || CATEGORIAS.indexOf(x[0]) - CATEGORIAS.indexOf(y[0]))
    .slice(0, 3)
    .map(([c, negocios]) => ({ rotulo: ROTULO[c], negocios: negocios.size }));
  return { negocios: new Set(lista.map((o) => o.leadId)).size, top };
}

// ── O e-mail ─────────────────────────────────────────────────────────────────
const brl = (v: number) => "R$ " + Math.round(v).toLocaleString("pt-BR");
const diaMes = (d: Date) => new Date(d.getTime() - BRT).toISOString().slice(5, 10).split("-").reverse().join("/");
const plural = (n: number, um: string, muitos: string) => `${n} ${n === 1 ? um : muitos}`;
function escapar(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A frase do mês, a mesma ideia do "Ritmo do mês" do Dashboard. */
export function fraseDoMes(r: Resumo): string {
  const { ritmo, receita, meta, nome } = r.mes;
  if (!meta) return `Em ${nome}, até domingo: ${brl(receita)} em vendas. A meta do mês ainda não foi definida — defina em Editar dados, no Dashboard, para o JOE dizer se o time está no ritmo.`;
  if (ritmo.status === "sem_vendas") return `A meta de ${nome} é ${brl(meta)}. Assim que o primeiro negócio for ganho, o JOE projeta o fechamento do mês.`;
  const pct = Math.round(ritmo.pct_atual ?? 0);
  if (ritmo.dias_restantes === 0) return `${nome[0]!.toUpperCase() + nome.slice(1)} fechou em ${brl(receita)}: ${pct}% da meta de ${brl(meta)}.`;
  const proj = `${brl(ritmo.projecao_fim_mes)} (${Math.round(ritmo.pct_projetado ?? 0)}% da meta)`;
  return ritmo.status === "on_track"
    ? `Em ${nome}, até domingo: ${brl(receita)} — ${pct}% da meta de ${brl(meta)}. No ritmo atual, o mês fecha em ${proj}.`
    : `Em ${nome}, até domingo: ${brl(receita)} — ${pct}% da meta de ${brl(meta)}. No ritmo atual, o mês fecha em ${proj}; para bater a meta, são ${brl(ritmo.ritmo_necessario_diario)} por dia até o fim do mês.`;
}

export function emailDoResumo(r: Resumo, o: { nome: string; empresa: string; link: string; valor?: { text: string; html: string } | null }): { subject: string; text: string; html: string } {
  const primeiro = o.nome.trim().split(/\s+/)[0] || "Olá";
  const empresa = o.empresa.trim() || "sua empresa";
  const periodo = `${diaMes(r.semana.inicio)} a ${diaMes(new Date(r.semana.fim.getTime() - DIA))}`;
  // O assunto diz o que mais importa da semana: vendas; senão, o que entrou;
  // senão, o que está parado; senão, que foi uma semana parada.
  const chamada = r.ganhos.n
    ? `${plural(r.ganhos.n, "venda", "vendas")} (${brl(r.ganhos.valor)})`
    : r.novos.n ? plural(r.novos.n, "negócio novo", "negócios novos")
    : r.parados.n ? plural(r.parados.n, "negócio parado", "negócios parados")
    : "semana sem movimento";
  const subject = `Resumo da semana — ${empresa}: ${chamada}`;
  const mes = fraseDoMes(r);
  const destaque = r.destaque
    ? `Destaque da semana: ${r.destaque.nome}, com ${plural(r.destaque.n, "venda", "vendas")} (${brl(r.destaque.valor)}).`
    : r.ganhos.n ? "" : "Nenhuma venda fechada na semana.";
  const parados = r.parados.n
    ? `${plural(r.parados.n, "negócio parado", "negócios parados")} há ${DIAS_PARADO} dias ou mais (${brl(r.parados.valor)} em jogo).`
    : `Nenhum negócio parado há ${DIAS_PARADO} dias ou mais.`;
  const semDono = r.semDono ? `${plural(r.semDono, "negócio aberto está", "negócios abertos estão")} sem vendedor responsável.` : "";
  const suporte = r.suporte.visitas
    ? `O suporte do JOE acessou a sua empresa ${r.suporte.visitas === 1 ? "1 vez" : `${r.suporte.visitas} vezes`} nesta semana${r.suporte.alteracoes ? `, com ${plural(r.suporte.alteracoes, "alteração", "alterações")}` : ", só para consultar"}. Os detalhes estão em Usuários & Acessos → Acessos do suporte.`
    : "";
  const objecoes = r.objecoes.negocios
    ? `Objeções que os clientes levantaram na semana: ${r.objecoes.top.map((o, i) => `${o.rotulo} em ${i === 0 ? plural(o.negocios, "negócio", "negócios") : o.negocios}`).join(", ")}. O que cada cliente disse, e o que já foi contornado, está na ficha do negócio.`
    : "";
  const rodape = "Você recebe este resumo toda segunda, às 8h. Para parar, desligue em Meu Perfil, no JOE.";

  const text = [
    `Olá, ${primeiro}! A semana de ${periodo} na ${empresa}:`,
    "",
    `• Vendas fechadas: ${plural(r.ganhos.n, "negócio", "negócios")}, ${brl(r.ganhos.valor)}`,
    `• Negócios novos: ${r.novos.n}, ${brl(r.novos.valor)}`,
    `• ${mes}`,
    destaque && `• ${destaque}`,
    `• ${parados}`,
    ...r.parados.top.map((p) => `   – ${p.empresa}: ${p.dias} dias, ${brl(p.valor)}${p.vendedor ? ` (${p.vendedor})` : ""}`),
    semDono && `• ${semDono}`,
    objecoes && `• ${objecoes}`,
    suporte && `• ${suporte}`,
    // O primeiro resumo do mês traz o valor do mês que acabou (lib/valor-regras.ts).
    o.valor ? `\n${o.valor.text}` : "",
    "",
    `Abrir o JOE: ${o.link}`,
    "",
    rodape,
  ].filter((l) => l !== "").join("\n");

  const numero = (rotulo: string, valor: string, sub: string) =>
    `<td style="padding:14px 12px;border:1px solid #e3e8ef;border-radius:10px;vertical-align:top;width:33%"><div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b">${rotulo}</div><div style="font-size:22px;font-weight:800;color:#0f172a;margin-top:4px">${valor}</div><div style="font-size:12px;color:#64748b;margin-top:2px">${sub}</div></td>`;
  const pctMeta = r.mes.meta ? `${Math.round(r.mes.ritmo.pct_atual ?? 0)}% da meta` : "meta não definida";
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;color:#172033;line-height:1.55">
<p style="margin:0 0 4px;font-size:12px;color:#64748b">Resumo da semana · ${escapar(periodo)}</p>
<p style="margin:0 0 16px;font-size:16px">Olá, ${escapar(primeiro)}! Assim foi a semana na <strong>${escapar(empresa)}</strong>:</p>
<table role="presentation" cellspacing="8" cellpadding="0" style="width:100%;border-collapse:separate;margin:0 -8px 8px"><tr>
${numero("Vendas fechadas", escapar(brl(r.ganhos.valor)), escapar(plural(r.ganhos.n, "negócio", "negócios")))}
${numero("Negócios novos", String(r.novos.n), escapar(brl(r.novos.valor)))}
${numero(`Mês de ${escapar(r.mes.nome)}`, escapar(brl(r.mes.receita)), escapar(pctMeta))}
</tr></table>
<p style="margin:0 0 12px">${escapar(mes)}</p>
${destaque ? `<p style="margin:0 0 12px">${escapar(destaque)}</p>` : ""}
<p style="margin:0 0 6px">${escapar(parados)}</p>
${r.parados.top.length ? `<ul style="margin:0 0 12px;padding-left:20px;color:#334155">${r.parados.top.map((p) => `<li>${escapar(p.empresa)} — ${p.dias} dias, ${escapar(brl(p.valor))}${p.vendedor ? ` (${escapar(p.vendedor)})` : ""}</li>`).join("")}</ul>` : ""}
${semDono ? `<p style="margin:0 0 12px">${escapar(semDono)}</p>` : ""}
${objecoes ? `<p style="margin:0 0 12px">${escapar(objecoes)}</p>` : ""}
${suporte ? `<p style="margin:0 0 12px;color:#475569">${escapar(suporte)}</p>` : ""}
${o.valor ? o.valor.html : ""}
<p style="margin:18px 0 20px"><a href="${escapar(o.link)}" style="display:inline-block;background:#22d3ee;color:#041418;font-weight:700;padding:11px 20px;border-radius:8px;text-decoration:none">Abrir o JOE</a></p>
<p style="margin:0;font-size:12px;color:#64748b">${escapar(rodape)}</p>
</div>`;
  return { subject, text, html };
}
