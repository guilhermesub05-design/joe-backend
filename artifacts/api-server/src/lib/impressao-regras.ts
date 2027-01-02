// Servidor de impressão para restaurantes (melhorias-154): as regras puras — para qual praça vai cada item, o texto
// do ticket nas colunas da bobina (58 mm = 32, 80 mm = 48) e os bytes ESC/POS.

export type Estacao = { id: number; nome: string; largura: number; categorias: string[] | null; padrao: boolean; ativo: boolean; vias: number; corte: boolean };
export type Item = { qtd: number; nome: string; obs?: string | null; categoria?: string | null; praca?: string | null };
export type Ticket = { empresa?: string | null; estacao: string; titulo: string; itens: Item[]; quando: Date; observacao?: string | null; referencia?: string | null };

const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export const colunasDa = (largura: number) => (Number(largura) === 58 ? 32 : 48);

/** Cada item vai para a praça dele: a praça do produto; senão a categoria listada na praça; senão a praça padrão. */
export function rotear(itens: Item[], estacoes: Estacao[]): Map<number, Item[]> {
  const ativas = estacoes.filter((e) => e.ativo);
  const padrao = ativas.find((e) => e.padrao) ?? ativas[0];
  const mapa = new Map<number, Item[]>();
  for (const it of itens) {
    const porPraca = it.praca ? ativas.find((e) => norm(e.nome) === norm(it.praca)) : undefined;
    const porCategoria = !porPraca && it.categoria ? ativas.find((e) => (e.categorias ?? []).some((c) => norm(c) === norm(it.categoria))) : undefined;
    const alvo = porPraca ?? porCategoria ?? padrao;
    if (!alvo) continue;
    if (!mapa.has(alvo.id)) mapa.set(alvo.id, []);
    mapa.get(alvo.id)!.push(it);
  }
  return mapa;
}

/** Texto sem acento (a maioria das térmicas imprime lixo no lugar do acento sem a página de código certa). */
export const ascii = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "");

function quebrar(texto: string, largura: number, recuo = ""): string[] {
  const palavras = texto.split(/\s+/).filter(Boolean), linhas: string[] = [];
  let atual = "";
  for (const p of palavras) {
    const pedaco = p.length > largura - recuo.length ? p.slice(0, largura - recuo.length) : p;
    if ((atual ? atual.length + 1 : 0) + pedaco.length > (linhas.length ? largura - recuo.length : largura)) { linhas.push(atual); atual = pedaco; }
    else atual = atual ? `${atual} ${pedaco}` : pedaco;
  }
  if (atual) linhas.push(atual);
  return linhas.map((l, i) => (i ? recuo + l : l));
}
const centro = (t: string, c: number) => { const s = t.slice(0, c); const pad = Math.max(0, Math.floor((c - s.length) / 2)); return " ".repeat(pad) + s; };
const dataBr = (d: Date) => d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** As linhas do ticket (a prévia na tela e a impressão pelo navegador usam estas mesmas linhas). */
export function linhasDoTicket(t: Ticket, largura: number): { tipo: "titulo" | "normal" | "item" | "obs" | "linha"; texto: string }[] {
  const c = colunasDa(largura), out: { tipo: "titulo" | "normal" | "item" | "obs" | "linha"; texto: string }[] = [];
  if (t.empresa) out.push({ tipo: "normal", texto: centro(ascii(t.empresa), c) });
  out.push({ tipo: "titulo", texto: ascii(t.estacao).toUpperCase().slice(0, Math.floor(c / 2)) });
  out.push({ tipo: "titulo", texto: ascii(t.titulo).slice(0, Math.floor(c / 2)) });
  out.push({ tipo: "normal", texto: ascii(dataBr(t.quando)) + (t.referencia ? `  #${ascii(t.referencia)}` : "") });
  out.push({ tipo: "linha", texto: "-".repeat(c) });
  for (const it of t.itens) {
    const q = Number.isInteger(it.qtd) ? String(it.qtd) : String(it.qtd).replace(".", ",");
    for (const l of quebrar(`${q}x ${ascii(it.nome)}`, c, "   ")) out.push({ tipo: "item", texto: l });
    if (it.obs) for (const l of quebrar(`> ${ascii(it.obs)}`, c, "   ")) out.push({ tipo: "obs", texto: "   " + l.trimStart() });
  }
  if (t.observacao) { out.push({ tipo: "linha", texto: "-".repeat(c) }); for (const l of quebrar(ascii(t.observacao), c)) out.push({ tipo: "normal", texto: l }); }
  out.push({ tipo: "linha", texto: "-".repeat(c) });
  return out;
}

/** Os bytes ESC/POS: inicia, título em tamanho duplo, itens em negrito, avança e corta; repete por via. */
export function escpos(t: Ticket, largura: number, vias = 1, corte = true): Buffer {
  const ESC = 0x1b, GS = 0x1d, partes: number[] = [];
  const txt = (s: string) => { for (const ch of s) partes.push(ch.charCodeAt(0) & 0x7f); partes.push(0x0a); };
  const linhas = linhasDoTicket(t, largura);
  for (let v = 0; v < Math.min(Math.max(vias, 1), 5); v++) {
    partes.push(ESC, 0x40); // inicializa
    for (const l of linhas) {
      if (l.tipo === "titulo") { partes.push(ESC, 0x61, 1, GS, 0x21, 0x11); txt(l.texto); partes.push(GS, 0x21, 0x00, ESC, 0x61, 0); }
      else if (l.tipo === "item") { partes.push(ESC, 0x45, 1); txt(l.texto); partes.push(ESC, 0x45, 0); }
      else txt(l.texto);
    }
    partes.push(ESC, 0x64, 4); // avança 4 linhas
    if (corte) partes.push(GS, 0x56, 0x42, 0x00); // corte parcial
  }
  return Buffer.from(partes);
}
