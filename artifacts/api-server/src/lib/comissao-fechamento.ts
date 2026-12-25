// ─────────────────────────────────────────────────────────────────────────────
// Fechamento de comissões — as regras, puras (o banco e o envio ficam em
// routes/commissions.ts)
//
// O fechamento é o papel que o financeiro usa para pagar: quanto cada vendedor
// vendeu no período e quanto recebe de comissão — por vendedor no corpo do
// e-mail e, em anexo, cada venda numa planilha que abre no Excel.
//
// O PERÍODO É DO CALENDÁRIO DE BRASÍLIA. "Setembro" vai de 01/09 00:00 a 30/09
// 23:59:59 no horário de Brasília. Antes, as datas valiam no fuso do servidor
// (UTC na Hostinger): a venda registrada às 22h do dia 30 caía no fechamento de
// outubro — e o vendedor recebia a comissão um mês depois.
//
// O DINHEIRO É SOMADO EM CENTAVOS. Somar 0,1 + 0,2 em ponto flutuante dá
// 0,30000000000000004; num fechamento com centenas de vendas, o total do
// e-mail e o da planilha podiam discordar no último centavo.
// ─────────────────────────────────────────────────────────────────────────────

const DIA = 86_400_000;
const BRT = 3 * 3_600_000; // Brasília: UTC−3, sem horário de verão desde 2019
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Um fechamento cobre no máximo um ano: é um documento de pagamento, não um relatório histórico. */
export const PERIODO_MAXIMO_DIAS = 366;
/** Destinatários por envio. O e-mail sai em nome da empresa: não pode virar mala direta. */
export const MAX_DESTINATARIOS = 10;

export type Periodo = { inicio: string; fim: string }; // AAAA-MM-DD, os dois dias inclusive

function dataValida(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // recusa 31/02
}

export function periodoValido(inicio: unknown, fim: unknown): Periodo | null {
  const a = String(inicio ?? "").trim();
  const b = String(fim ?? "").trim();
  if (!dataValida(a) || !dataValida(b) || a > b) return null;
  if ((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DIA >= PERIODO_MAXIMO_DIAS) return null;
  return { inicio: a, fim: b };
}

/** Os instantes do período: do primeiro dia às 00:00 ao último às 23:59:59,999 — em Brasília. */
export function instantesDoPeriodo(p: Periodo): { de: Date; ate: Date } {
  return {
    de: new Date(Date.parse(`${p.inicio}T00:00:00.000Z`) + BRT),
    ate: new Date(Date.parse(`${p.fim}T00:00:00.000Z`) + BRT + DIA - 1),
  };
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** "Agora" com os campos UTC lidos como o relógio de Brasília. */
const relogioBr = (agora: Date) => new Date(agora.getTime() - BRT);

/** O último mês fechado (no calendário de Brasília): em 03/10, setembro inteiro. */
export function mesPassado(agora: Date): Periodo {
  const r = relogioBr(agora);
  const primeiroDesteMes = Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), 1);
  const ultimo = new Date(primeiroDesteMes - DIA);
  return { inicio: ymd(Date.UTC(ultimo.getUTCFullYear(), ultimo.getUTCMonth(), 1)), fim: ymd(ultimo.getTime()) };
}

/** Do dia 1º do mês corrente até hoje (Brasília). */
export function esteMes(agora: Date): Periodo {
  const r = relogioBr(agora);
  return { inicio: ymd(Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), 1)), fim: ymd(r.getTime()) };
}

/** O período é um mês de calendário inteiro (01 ao último dia do mesmo mês)? */
export function ehMesInteiro(p: Periodo): boolean {
  if (p.inicio.slice(8) !== "01" || p.inicio.slice(0, 7) !== p.fim.slice(0, 7)) return false;
  const [a, m] = p.inicio.split("-").map(Number) as [number, number];
  return p.fim === ymd(Date.UTC(a, m, 1) - DIA);
}

export function dataBr(s: string): string {
  const [a, m, d] = s.split("-");
  return `${d}/${m}/${a}`;
}

/** "setembro de 2026", "01/09/2026 a 15/09/2026" ou "15/09/2026". */
export function nomeDoPeriodo(p: Periodo): string {
  if (ehMesInteiro(p)) return `${MESES[Number(p.inicio.slice(5, 7)) - 1]} de ${p.inicio.slice(0, 4)}`;
  if (p.inicio === p.fim) return dataBr(p.inicio);
  return `${dataBr(p.inicio)} a ${dataBr(p.fim)}`;
}

/** comissoes-2026-09.csv (mês inteiro) ou comissoes-2026-09-01-a-2026-09-15.csv. */
export function nomeDoArquivo(p: Periodo): string {
  return ehMesInteiro(p) ? `comissoes-${p.inicio.slice(0, 7)}.csv` : `comissoes-${p.inicio}-a-${p.fim}.csv`;
}

// ── O fechamento ─────────────────────────────────────────────────────────────
export type VendaDoFechamento = {
  id: number;
  quando: Date;
  vendedorId: number;
  vendedor: string;
  produto: string | null;
  quantidade: number;
  valor: string | number;
  taxa: string | number;
  comissao: string | number;
};

export type LinhaDoVendedor = { sellerId: number; sellerName: string; qtd: number; totalVendas: number; totalComissao: number };
export type Fechamento = {
  periodo: { start: string; end: string; nome: string; mes_inteiro: boolean };
  vendedores: LinhaDoVendedor[];
  totais: { vendas: number; comissao: number; qtd: number };
};

export function centavos(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/**
 * Por vendedor e no total. As vendas chegam da mais recente para a mais antiga
 * (é a ordem da consulta): o nome do vendedor que vale é o da venda mais nova.
 * O formato (sellerId, sellerName, qtd, totalVendas, totalComissao) é o mesmo
 * da versão anterior da rota — uma tela antiga em cache continua funcionando.
 */
export function montarFechamento(p: Periodo, vendas: VendaDoFechamento[]): Fechamento {
  const por = new Map<number, { nome: string; qtd: number; vendas: number; comissao: number }>();
  let qtd = 0, totalVendas = 0, totalComissao = 0;
  for (const v of vendas) {
    const valor = centavos(v.valor), com = centavos(v.comissao);
    qtd++; totalVendas += valor; totalComissao += com;
    const linha = por.get(v.vendedorId) ?? { nome: v.vendedor, qtd: 0, vendas: 0, comissao: 0 };
    linha.qtd++; linha.vendas += valor; linha.comissao += com;
    por.set(v.vendedorId, linha);
  }
  const vendedores = [...por.entries()]
    .map(([id, l]) => ({ sellerId: id, sellerName: l.nome, qtd: l.qtd, totalVendas: l.vendas / 100, totalComissao: l.comissao / 100 }))
    .sort((a, b) => b.totalComissao - a.totalComissao || a.sellerName.localeCompare(b.sellerName, "pt-BR"));
  return {
    periodo: { start: p.inicio, end: p.fim, nome: nomeDoPeriodo(p), mes_inteiro: ehMesInteiro(p) },
    vendedores,
    totais: { vendas: totalVendas / 100, comissao: totalComissao / 100, qtd },
  };
}

// ── A planilha (CSV para o Excel em português) ─────────────────────────────
//
// Ponto e vírgula entre as colunas e vírgula decimal, que é o que o Excel
// configurado em português abre direto em colunas; o BOM no começo faz ele ler
// os acentos como UTF-8. Texto que começa com = + - @ ganha um apóstrofo na
// frente: sem isso, um "produto" chamado =HIPERLINK(...) vira fórmula na
// planilha do financeiro (injeção de CSV).
function celulaDeTexto(v: string): string {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const percentual = (v: unknown) => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return (Number.isFinite(n) ? n : 0).toFixed(2).replace(".", ",");
};
/** dd/mm/aaaa hh:mm no horário de Brasília. */
export function dataHoraBr(d: Date): string {
  const r = relogioBr(d).toISOString();
  return `${r.slice(8, 10)}/${r.slice(5, 7)}/${r.slice(0, 4)} ${r.slice(11, 16)}`;
}

export function csvDoFechamento(vendas: VendaDoFechamento[], f: Fechamento): string {
  const linhas: string[][] = [];
  linhas.push(["Fechamento de comissões", celulaDeTexto(f.periodo.nome)]);
  linhas.push([]);
  linhas.push(["Data", "Vendedor", "Produto", "Quantidade", "Valor da venda (R$)", "Comissão (%)", "Comissão (R$)"]);
  const emOrdem = [...vendas].sort((a, b) => a.quando.getTime() - b.quando.getTime() || a.id - b.id);
  for (const v of emOrdem) {
    linhas.push([
      dataHoraBr(v.quando), celulaDeTexto(v.vendedor), celulaDeTexto(v.produto?.trim() || "Sem produto"),
      String(v.quantidade || 1), reais(centavos(v.valor)), percentual(v.taxa), reais(centavos(v.comissao)),
    ]);
  }
  if (!emOrdem.length) linhas.push(["Nenhuma venda registrada no período."]);
  linhas.push([]);
  linhas.push(["Por vendedor", "Vendas", "Total vendido (R$)", "Comissão (R$)"]);
  for (const v of f.vendedores) {
    linhas.push([celulaDeTexto(v.sellerName), String(v.qtd), reais(centavos(v.totalVendas)), reais(centavos(v.totalComissao))]);
  }
  linhas.push(["TOTAL", String(f.totais.qtd), reais(centavos(f.totais.vendas)), reais(centavos(f.totais.comissao))]);
  return "﻿" + linhas.map((l) => l.join(";")).join("\r\n") + "\r\n";
}

// ── Os destinatários ─────────────────────────────────────────────────────────
const EMAIL = /^[^\s@,;<>()"']+@[^\s@,;<>()"']+\.[^\s@,;<>()"'.]{2,}$/;

/** Separa por vírgula, ponto e vírgula, espaço ou linha; tira repetidos (sem diferenciar maiúsculas). */
export function separarEmails(...entradas: unknown[]): { validos: string[]; invalidos: string[] } {
  const validos: string[] = [], invalidos: string[] = [], vistos = new Set<string>();
  for (const e of entradas) {
    const pedacos = Array.isArray(e) ? e.map(String) : typeof e === "string" ? e.split(/[,;\s]+/) : [];
    for (const bruto of pedacos) {
      const s = bruto.trim();
      if (!s || vistos.has(s.toLowerCase())) continue;
      vistos.add(s.toLowerCase());
      (EMAIL.test(s) ? validos : invalidos).push(s);
    }
  }
  return { validos, invalidos };
}

// ── O e-mail ─────────────────────────────────────────────────────────────────
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
function escapar(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function emailDoFechamento(
  f: Fechamento,
  // anexo: o nome da planilha que vai junto; null no WhatsApp, que leva só o texto.
  o: { empresa: string; enviadoPor: string; mensagem?: string | null; anexo: string | null; agora: Date },
): { subject: string; text: string; html: string } {
  const empresa = o.empresa.trim() || "sua empresa";
  const datas = f.periodo.start === f.periodo.end ? dataBr(f.periodo.start) : `${dataBr(f.periodo.start)} a ${dataBr(f.periodo.end)}`;
  const subject = `Fechamento de comissões — ${empresa} — ${f.periodo.nome}`;
  const mensagem = (o.mensagem ?? "").trim();
  const quem = o.enviadoPor.trim() || "a gestão";
  const rodape = `Enviado por ${quem} pelo JOE em ${dataHoraBr(o.agora)}.`;
  const resumo = f.totais.qtd
    ? `${plural(f.totais.qtd, "venda", "vendas")}, ${brl(f.totais.vendas)} vendidos, ${plural(f.vendedores.length, "vendedor", "vendedores")}`
    : "nenhuma venda registrada no período";

  const blocos: string[][] = [
    [`Fechamento de comissões — ${empresa}`, `Período: ${f.periodo.nome}${f.periodo.mes_inteiro ? ` (${datas})` : ""}`],
    mensagem ? [mensagem] : [],
    [`Comissão a pagar: ${brl(f.totais.comissao)} (${resumo}).`],
    f.vendedores.map((v) => `• ${v.sellerName} — ${plural(v.qtd, "venda", "vendas")}, ${brl(v.totalVendas)} vendidos — comissão ${brl(v.totalComissao)}`),
    o.anexo ? [`O detalhe de cada venda está na planilha em anexo (${o.anexo}), que abre no Excel.`] : [],
    [rodape],
  ];
  const text = blocos.filter((b) => b.length).map((b) => b.join("\n")).join("\n\n");

  const td = "padding:9px 12px;border-bottom:1px solid #e3e8ef";
  const linhas = f.vendedores.map((v) => `<tr>
<td style="${td}">${escapar(v.sellerName)}</td>
<td style="${td};text-align:center">${v.qtd}</td>
<td style="${td};text-align:right;white-space:nowrap">${escapar(brl(v.totalVendas))}</td>
<td style="${td};text-align:right;white-space:nowrap;font-weight:700;color:#15803d">${escapar(brl(v.totalComissao))}</td>
</tr>`).join("\n");
  const tabela = f.vendedores.length
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 14px">
<thead><tr style="background:#f1f5f9;color:#475569;font-size:12px;text-align:left">
<th style="padding:9px 12px">Vendedor</th><th style="padding:9px 12px;text-align:center">Vendas</th><th style="padding:9px 12px;text-align:right">Total vendido</th><th style="padding:9px 12px;text-align:right">Comissão</th>
</tr></thead>
<tbody>
${linhas}
</tbody>
<tfoot><tr style="font-weight:700;background:#f0fdf4">
<td style="padding:10px 12px">Total</td><td style="padding:10px 12px;text-align:center">${f.totais.qtd}</td>
<td style="padding:10px 12px;text-align:right;white-space:nowrap">${escapar(brl(f.totais.vendas))}</td>
<td style="padding:10px 12px;text-align:right;white-space:nowrap;color:#15803d">${escapar(brl(f.totais.comissao))}</td>
</tr></tfoot>
</table>`
    : `<p style="margin:0 0 14px;color:#475569">Nenhuma venda registrada no período.</p>`;

  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:600px;color:#172033;line-height:1.55">
<p style="margin:0 0 4px;font-size:12px;color:#64748b">Fechamento de comissões · ${escapar(f.periodo.nome)}${f.periodo.mes_inteiro ? ` (${escapar(datas)})` : ""}</p>
<p style="margin:0 0 16px;font-size:16px"><strong>${escapar(empresa)}</strong></p>
${mensagem ? `<p style="margin:0 0 16px;white-space:pre-line">${escapar(mensagem)}</p>` : ""}
<div style="border:1px solid #e3e8ef;border-radius:10px;padding:14px 16px;margin:0 0 16px">
<div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b">Comissão a pagar</div>
<div style="font-size:26px;font-weight:800;color:#15803d;margin:2px 0">${escapar(brl(f.totais.comissao))}</div>
<div style="font-size:13px;color:#475569">${escapar(resumo.charAt(0).toUpperCase() + resumo.slice(1))}</div>
</div>
${tabela}
${o.anexo ? `<p style="margin:0 0 18px;color:#334155">O detalhe de cada venda — data, vendedor, produto, valor e percentual — está na planilha em anexo (<strong>${escapar(o.anexo)}</strong>), que abre no Excel.</p>` : ""}
<p style="margin:0;font-size:12px;color:#64748b">${escapar(rodape)}</p>
</div>`;
  return { subject, text, html };
}
