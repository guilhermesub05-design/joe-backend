// Rodada 1 do Jarvis: o contexto vivo (os números do Dashboard, no recorte de quem fala) e os comandos
// rápidos (/status, /plano, /review). Puro: o banco fica em contexto-vivo.ts.
import type { Metricas } from "../metricas-regras";
import type { MargemDoMes } from "../margem-dashboard-regras";
import type { Parado } from "../negocios-parados-regras";

export type DadosDoContexto =
  | { tipo: "sem_vinculo"; motivo: string }
  | {
    tipo: "ok";
    /** gestao = a empresa inteira; vendedor = só o recorte dele. */
    recorte: "gestao" | "vendedor";
    metricas: Metricas;
    funil: { etapa: string; n: number; valor: number }[];
    parados: Parado[];
    followups: { vencidos: number; itens: { id?: number; titulo: string; dias: number }[]; hoje?: { titulo: string; hora: string }[] };
    /** Só na gestão: as propostas com follow-up esperando aprovação. */
    propostasAguardando: number | null;
    /** Só na gestão: os negócios abertos sem dono (a linha "Sem dono" do Ranking). */
    semDono: { id?: number; nome: string; valor: number; etapa: string }[] | null;
    margem: MargemDoMes | null;
    baseVazia: boolean;
  };

const brl = (v: number) => "R$ " + (Math.round(v * 100) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const quem = (n: string | null, e: string | null) => [e, n].filter(Boolean)[0] ?? "Negócio sem nome";

export function textoDoContextoVivo(d: DadosDoContexto): string {
  if (d.tipo === "sem_vinculo") return `CONTEXTO VIVO\nSem números: ${d.motivo} Se pedirem número, diga isso em uma linha.`;
  const m = d.metricas;
  const L: string[] = [];
  L.push(`CONTEXTO VIVO (a mesma fonte do Dashboard; ${m.nome_do_mes}; ${d.recorte === "gestao" ? "a empresa inteira" : "só o recorte deste vendedor"})`);
  L.push("Use só estes números e os das ferramentas. Número que não está aqui não existe: diga isso em uma linha, sem estimar.");
  if (d.recorte === "vendedor") L.push("Este é um vendedor: os números são só dos negócios e vendas dele. Não há número da empresa inteira aqui; se pedir, diga que é da gestão.");
  if (d.baseVazia) L.push("A base está vazia: nenhum negócio aberto e nenhuma venda no mês. Diga isso, não invente cenário.");
  L.push(`· Receita do mês: ${brl(m.receita_mes)} (fechado no CRM ${brl(m.bases.fechado_crm.total)} · vendas avulsas ${brl(m.bases.vendas_avulsas.total)}).`);
  const meta = m.meta.valor;
  L.push(meta ? `· ${m.meta.rotulo}: ${brl(meta)} — ${Math.round((m.receita_mes / meta) * 100)}% atingido.` : `· ${m.meta.rotulo}.`);
  L.push(d.funil.length ? `· Funil aberto: ${d.funil.map((f) => `${f.etapa} ${f.n} (${brl(f.valor)})`).join("; ")}.` : "· Funil aberto: nenhum negócio em etapa aberta.");
  const tot = d.parados.reduce((s, p) => s + p.valor, 0);
  L.push(d.parados.length
    ? `· Em risco (parados há 7+ dias sem atividade): ${d.parados.length}, ${brl(tot)}. Os de maior prioridade: ${d.parados.slice(0, 5).map((p) => `${quem(p.nome, p.empresa)} — ${brl(p.valor)} — ${p.dias_parado} dias em ${p.lista || "sem etapa"}`).join("; ")}.`
    : "· Em risco: nenhum negócio parado há 7+ dias.");
  L.push(d.followups.vencidos
    ? `· Follow-ups vencidos (compromissos da Agenda que passaram sem registro): ${d.followups.vencidos}. ${d.followups.itens.slice(0, 3).map((f) => `${f.titulo} (há ${f.dias} dia${f.dias === 1 ? "" : "s"})`).join("; ")}.`
    : "· Follow-ups vencidos: nenhum.");
  if (d.propostasAguardando) L.push(`· Propostas com follow-up esperando aprovação: ${d.propostasAguardando}.`);
  if (d.recorte === "gestao") {
    const r = m.por_vendedor.filter((v) => v.id != null).sort((a, b) => b.receita_mes - a.receita_mes);
    const sd = m.por_vendedor.find((v) => v.id == null);
    if (r.length) L.push(`· Ranking do mês: ${r.slice(0, 6).map((v) => `${v.nome} ${brl(v.receita_mes)}${v.pct_da_cota != null ? ` (${v.pct_da_cota}% da cota)` : ""}`).join("; ")}.`);
    if (sd && (sd.receita_mes || sd.negocios_sem_dono)) L.push(`· Sem dono (linha do Ranking): ${brl(sd.receita_mes)} no mês${sd.negocios_sem_dono ? `, ${sd.negocios_sem_dono} negócio(s) aberto(s) sem dono` : ""}.`);
    if (d.semDono?.length) L.push(`· Negócios abertos sem dono: ${d.semDono.slice(0, 5).map((s) => `${s.nome} — ${brl(s.valor)} — ${s.etapa}`).join("; ")}.`);
    if (d.margem && d.margem.margem != null) L.push(`· Margem bruta do mês (só vendas com custo, ${d.margem.vendasComCusto}): ${(d.margem.margem / 100).toLocaleString("pt-BR")}% — lucro ${brl(d.margem.lucro / 100)} sobre ${brl(d.margem.receita / 100)}.`);
  }
  return L.join("\n");
}

// ── Os comandos rápidos ───────────────────────────────────────────────
export const COMANDOS = ["status", "plano", "review"] as const;
export type Comando = (typeof COMANDOS)[number];

const PEDIDO: Record<Comando, string> = {
  status: "COMANDO /status. Resumo curto do estado comercial com os números do CONTEXTO VIVO: receita do mês e meta, funil, em risco e follow-ups vencidos. Depois as pendências e os 3 próximos passos. No máximo 8 linhas, número primeiro.",
  plano: "COMANDO /plano. O plano do dia em etapas numeradas e verificáveis. Cada etapa: o negócio, a ação e o critério de aceite (como saber que foi feito). Primeiro os negócios em risco de maior prioridade, depois os follow-ups vencidos. No máximo 6 etapas.",
  review: "COMANDO /review. Revise os negócios parados e os sem dono do CONTEXTO VIVO. Para cada um: o risco (valor e dias parado), se houve regressão (use ler_lead para ver se voltou de etapa) e o próximo passo. Sem negócio parado nem sem dono, diga isso em uma linha.",
};

/** "/status", "/plano extra", "/Review" → o comando; outra coisa → null. */
export function comandoDa(mensagem: string): { comando: Comando; resto: string } | null {
  const m = /^\/(status|plano|review)\b\s*(.*)$/is.exec((mensagem ?? "").trim());
  return m ? { comando: m[1]!.toLowerCase() as Comando, resto: m[2]!.trim() } : null;
}

/** O texto que vai ao modelo no lugar do comando (somente leitura nesta rodada). */
export function pedidoDoComando(c: { comando: Comando; resto: string }): string {
  return `${PEDIDO[c.comando]}${c.resto ? ` Foco pedido: ${c.resto}.` : ""} Somente leitura: não altere, não mova e não envie nada.`;
}
