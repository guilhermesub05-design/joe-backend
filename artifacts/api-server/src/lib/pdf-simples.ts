// ─────────────────────────────────────────────────────────────────────────────
// Um PDF de texto, sem dependência nenhuma (o comprovante do aceite da proposta).
//
// As três fontes que todo leitor de PDF tem (Helvetica, Helvetica-Bold e Courier),
// na codificação WinAnsi — o português inteiro cabe nela; o que não cabe (setas,
// emoji…) vira um equivalente ou some. A quebra de linha usa as larguras oficiais
// da Helvetica (os arquivos AFM da Adobe). Página A4, conteúdo comprimido.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export type Cor = readonly [number, number, number];
export type Fonte = "normal" | "negrito" | "mono";
export const A4 = { largura: 595.28, altura: 841.89 } as const;

// Larguras de 32 (espaço) a 126 (~), em milésimos do tamanho da letra.
const ASCII_NORMAL = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
];
const ASCII_NEGRITO = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
];
// Os de 0x80 a 0x9F do WinAnsi: [byte, largura normal, largura negrito].
const ESPECIAIS: Record<string, readonly [number, number, number]> = {
  "€": [0x80, 556, 556], "‚": [0x82, 222, 278], "ƒ": [0x83, 556, 556], "„": [0x84, 333, 500], "…": [0x85, 1000, 1000],
  "†": [0x86, 556, 556], "‡": [0x87, 556, 556], "ˆ": [0x88, 333, 333], "‰": [0x89, 1000, 1000], "Š": [0x8a, 667, 667],
  "‹": [0x8b, 333, 333], "Œ": [0x8c, 1000, 1000], "Ž": [0x8e, 611, 611], "‘": [0x91, 222, 278], "’": [0x92, 222, 278],
  "“": [0x93, 333, 500], "”": [0x94, 333, 500], "•": [0x95, 350, 350], "–": [0x96, 556, 556], "—": [0x97, 1000, 1000],
  "˜": [0x98, 333, 333], "™": [0x99, 1000, 1000], "š": [0x9a, 500, 556], "›": [0x9b, 333, 333], "œ": [0x9c, 944, 944],
  "ž": [0x9e, 500, 500], "Ÿ": [0x9f, 667, 667],
};
// Os símbolos do Latin-1 (as letras acentuadas usam a largura da letra sem acento): [normal, negrito].
const SIMBOLOS: Record<string, readonly [number, number]> = {
  " ": [278, 278], "¡": [333, 333], "¢": [556, 556], "£": [556, 556], "¤": [556, 556], "¥": [556, 556], "¦": [260, 280],
  "§": [556, 556], "¨": [333, 333], "©": [737, 737], "ª": [370, 370], "«": [556, 556], "¬": [584, 584], "­": [333, 333],
  "®": [737, 737], "¯": [333, 333], "°": [400, 400], "±": [584, 584], "²": [333, 333], "³": [333, 333], "´": [333, 333],
  "µ": [556, 611], "¶": [537, 556], "·": [278, 278], "¸": [333, 333], "¹": [333, 333], "º": [365, 365], "»": [556, 556],
  "¼": [834, 834], "½": [834, 834], "¾": [834, 834], "¿": [611, 611], "×": [584, 584], "÷": [584, 584], "Æ": [1000, 1000],
  "æ": [889, 889], "Ø": [778, 778], "ø": [611, 611], "ß": [611, 611], "Ð": [722, 722], "ð": [556, 611], "Þ": [667, 667], "þ": [556, 611],
};
const TROCAS: Record<string, string> = {
  "→": "->", "←": "<-", "⇒": "=>", "↔": "<->", "✓": "v", "✔": "v", "✗": "x", "✘": "x", "≥": ">=", "≤": "<=", "≠": "!=",
  "−": "-", "‐": "-", "‑": "-", "‒": "-", "″": "\"", "′": "'", " ": " ", " ": " ", " ": " ", " ": " ", " ": " ",
  "​": "", "‌": "", "‍": "", "﻿": "", "\t": "    ", "\r": "",
};
const BYTE_DE = new Map<string, number>(Object.entries(ESPECIAIS).map(([c, [b]]) => [c, b]));

function tabela(negrito: boolean): number[] {
  const t = new Array<number>(256).fill(556);
  for (let c = 32; c <= 126; c++) t[c] = (negrito ? ASCII_NEGRITO : ASCII_NORMAL)[c - 32]!;
  for (const [, [b, n, g]] of Object.entries(ESPECIAIS)) t[b] = negrito ? g : n;
  for (let b = 0xa0; b <= 0xff; b++) {
    const ch = String.fromCharCode(b);
    const s = SIMBOLOS[ch];
    if (s) { t[b] = negrito ? s[1] : s[0]; continue; }
    const base = ch.normalize("NFD")[0]!;
    const bc = base.charCodeAt(0);
    if (base !== ch && bc >= 32 && bc <= 126) t[b] = t[bc]!;
  }
  return t;
}
const LARGURAS: Record<Fonte, number[]> = { normal: tabela(false), negrito: tabela(true), mono: new Array<number>(256).fill(600) };

/** O texto em bytes WinAnsi (uma string em que cada caractere é um byte de 0 a 255). */
export function paraWinAnsi(s: string): string {
  let r = "";
  for (const ch of String(s ?? "")) {
    const c = ch.codePointAt(0)!;
    if (ch === "\n") { r += "\n"; continue; }
    if ((c >= 32 && c <= 126) || (c >= 0xa0 && c <= 0xff)) { r += ch; continue; }
    const b = BYTE_DE.get(ch);
    if (b !== undefined) { r += String.fromCharCode(b); continue; }
    const t = TROCAS[ch];
    if (t !== undefined) { r += t; continue; }
    // Letra com acento fora do Latin-1 (ă, ő…): a letra sem acento.
    const base = ch.normalize("NFD")[0]!;
    const bc = base.charCodeAt(0);
    if (base !== ch && bc >= 32 && bc <= 126) { r += base; continue; }
    // Emoji, símbolos e o resto: some (emoji) ou vira "?".
    if (c >= 0x2600 || c < 32) continue;
    r += "?";
  }
  return r;
}
export function larguraDoTexto(bytes: string, fonte: Fonte, tamanho: number): number {
  const t = LARGURAS[fonte];
  let soma = 0;
  for (let i = 0; i < bytes.length; i++) soma += t[bytes.charCodeAt(i)] ?? 556;
  return (soma * tamanho) / 1000;
}
/** Quebra um parágrafo (já em WinAnsi) em linhas que cabem na largura; palavra comprida demais é cortada. */
export function quebrarLinhas(bytes: string, fonte: Fonte, tamanho: number, largura: number): string[] {
  const linhas: string[] = [];
  for (const paragrafo of bytes.split("\n")) {
    if (!paragrafo.trim()) { linhas.push(""); continue; }
    let atual = "";
    const palavras = paragrafo.split(/( +)/).filter((p) => p.length);
    for (const p of palavras) {
      const tentativa = atual + p;
      if (larguraDoTexto(tentativa.trimEnd(), fonte, tamanho) <= largura) { atual = tentativa; continue; }
      if (atual.trim()) linhas.push(atual.trimEnd());
      atual = /^ +$/.test(p) ? "" : p;
      // A palavra sozinha não cabe: corta por letra.
      while (larguraDoTexto(atual, fonte, tamanho) > largura && atual.length > 1) {
        let n = atual.length - 1;
        while (n > 1 && larguraDoTexto(atual.slice(0, n), fonte, tamanho) > largura) n--;
        linhas.push(atual.slice(0, n));
        atual = atual.slice(n);
      }
    }
    linhas.push(atual.trimEnd());
  }
  return linhas;
}
const escaparPdf = (bytes: string) => bytes.replace(/[\\()]/g, (c) => `\\${c}`);
const num = (n: number) => (Math.round(n * 100) / 100).toString();
const cor = (c: Cor) => c.map((x) => num(x)).join(" ");
const NOME_DA_FONTE: Record<Fonte, string> = { normal: "F1", negrito: "F2", mono: "F3" };

export type OpcoesDoPdf = { titulo: string; rodape?: (pagina: number, total: number) => { esquerda: string; direita: string } };
export type OpcoesDoTexto = { fonte?: Fonte; tamanho?: number; cor?: Cor; entrelinha?: number; recuo?: number; largura?: number };

export class PdfSimples {
  readonly margem = { esquerda: 56, direita: 56, topo: 56, base: 70 };
  private paginas: string[][] = [];
  /** Distância do topo da folha até onde a próxima coisa começa. */
  y = 0;
  private readonly o: OpcoesDoPdf;
  constructor(o: OpcoesDoPdf) {
    this.o = o;
    this.novaPagina();
  }
  get largura(): number { return A4.largura - this.margem.esquerda - this.margem.direita; }
  get totalDePaginas(): number { return this.paginas.length; }
  novaPagina(): void { this.paginas.push([]); this.y = this.margem.topo; }
  private get ops(): string[] { return this.paginas[this.paginas.length - 1]!; }
  cabe(altura: number): boolean { return this.y + altura <= A4.altura - this.margem.base; }
  garantir(altura: number): void { if (!this.cabe(altura)) this.novaPagina(); }
  espaco(pt: number): void { this.y += pt; }

  /** Uma linha de texto (já em WinAnsi) com o topo em yTopo. */
  escreverEm(x: number, yTopo: number, bytes: string, fonte: Fonte, tamanho: number, c: Cor): void {
    if (!bytes) return;
    const base = A4.altura - (yTopo + tamanho * 0.8);
    this.ops.push(`BT /${NOME_DA_FONTE[fonte]} ${num(tamanho)} Tf ${cor(c)} rg ${num(x)} ${num(base)} Td (${escaparPdf(bytes)}) Tj ET`);
  }
  retangulo(x: number, yTopo: number, w: number, h: number, o: { fundo?: Cor; borda?: Cor; espessura?: number }): void {
    const y = A4.altura - yTopo - h;
    if (o.fundo) this.ops.push(`${cor(o.fundo)} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`);
    if (o.borda) this.ops.push(`${cor(o.borda)} RG ${num(o.espessura ?? 0.75)} w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
  }
  regua(c: Cor, espessura = 0.75): void {
    const y = A4.altura - this.y;
    this.ops.push(`${cor(c)} RG ${num(espessura)} w ${num(this.margem.esquerda)} ${num(y)} m ${num(A4.largura - this.margem.direita)} ${num(y)} l S`);
  }
  /** As linhas que um texto ocupa (sem escrever). */
  linhas(texto: string, o: OpcoesDoTexto = {}): string[] {
    const fonte = o.fonte ?? "normal", tamanho = o.tamanho ?? 10.5;
    return quebrarLinhas(paraWinAnsi(texto), fonte, tamanho, (o.largura ?? this.largura) - (o.recuo ?? 0));
  }
  /** Um parágrafo, quebrando a linha e a página quando precisa. */
  texto(texto: string, o: OpcoesDoTexto = {}): void {
    const fonte = o.fonte ?? "normal", tamanho = o.tamanho ?? 10.5, entrelinha = o.entrelinha ?? tamanho * 1.45;
    for (const linha of this.linhas(texto, o)) {
      this.garantir(entrelinha);
      this.escreverEm(this.margem.esquerda + (o.recuo ?? 0), this.y, linha, fonte, tamanho, o.cor ?? [0.06, 0.09, 0.16]);
      this.y += entrelinha;
    }
  }

  gerar(): Buffer {
    const total = this.paginas.length;
    if (this.o.rodape) {
      this.paginas.forEach((ops, i) => {
        const r = this.o.rodape!(i + 1, total);
        const yTopo = A4.altura - 42;
        const esq = paraWinAnsi(r.esquerda), dir = paraWinAnsi(r.direita);
        const cinza: Cor = [0.47, 0.53, 0.6];
        const base = A4.altura - (yTopo + 8 * 0.8);
        if (esq) ops.push(`BT /F1 8 Tf ${cor(cinza)} rg ${num(this.margem.esquerda)} ${num(base)} Td (${escaparPdf(esq)}) Tj ET`);
        if (dir) ops.push(`BT /F1 8 Tf ${cor(cinza)} rg ${num(A4.largura - this.margem.direita - larguraDoTexto(dir, "normal", 8))} ${num(base)} Td (${escaparPdf(dir)}) Tj ET`);
      });
    }
    const partes: Buffer[] = [];
    const posicoes: number[] = [];
    let pos = 0;
    const add = (b: Buffer | string) => { const buf = typeof b === "string" ? Buffer.from(b, "latin1") : b; partes.push(buf); pos += buf.length; };
    const objeto = (n: number, corpo: Buffer | string) => { posicoes[n] = pos; add(`${n} 0 obj\n`); add(corpo); add("\nendobj\n"); };
    add("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
    const kids = this.paginas.map((_, i) => `${7 + i * 2} 0 R`).join(" ");
    objeto(1, "<< /Type /Catalog /Pages 2 0 R >>");
    objeto(2, `<< /Type /Pages /Kids [${kids}] /Count ${total} >>`);
    objeto(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objeto(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    objeto(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
    const utf16 = (s: string) => `<FEFF${Buffer.from(s, "utf16le").swap16().toString("hex").toUpperCase()}>`;
    const agora = new Date();
    const d = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(agora).reduce<Record<string, string>>((m, x) => ({ ...m, [x.type]: x.value }), {});
    objeto(6, `<< /Title ${utf16(this.o.titulo)} /Producer (JOE) /Creator (JOE - joeapp.com.br) /CreationDate (D:${d.year}${d.month}${d.day}${d.hour}${d.minute}${d.second}-03'00') >>`);
    this.paginas.forEach((ops, i) => {
      const pagina = 7 + i * 2, conteudo = pagina + 1;
      objeto(pagina, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.largura} ${A4.altura}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${conteudo} 0 R >>`);
      const dados = deflateSync(Buffer.from(ops.join("\n"), "latin1"));
      objeto(conteudo, Buffer.concat([Buffer.from(`<< /Length ${dados.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), dados, Buffer.from("\nendstream", "latin1")]));
    });
    const quantos = 7 + total * 2;
    const xref = pos;
    add(`xref\n0 ${quantos}\n0000000000 65535 f \n`);
    for (let n = 1; n < quantos; n++) add(`${String(posicoes[n]).padStart(10, "0")} 00000 n \n`);
    const id = createHash("md5").update(Buffer.concat(partes)).digest("hex");
    add(`trailer\n<< /Size ${quantos} /Root 1 0 R /Info 6 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat(partes);
  }
}
