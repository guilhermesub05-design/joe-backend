// ─────────────────────────────────────────────────────────────────────────────
// melhorias-82: as regras puras da marca própria (White-Label). Sem banco aqui: lib/marca.ts grava e lê.
//
// A empresa escolhe 4 cores (a principal, a de destaque, o fundo e o cartão) e o resto sai daqui: os tons derivados
// (passar o mouse, o fundo suave dos selos) e a cor do texto que vai em cima de cada cor, pelo contraste da WCAG 2.1
// — dourado ou amarelo pedem texto escuro; azul-marinho pede texto branco. As imagens só entram em PNG, JPEG ou
// WebP, conferidas pelos primeiros bytes (não pelo nome), até 2 MB. SVG fica de fora: ele pode carregar script.
// ─────────────────────────────────────────────────────────────────────────────

export const TEXTO_ESCURO = "#0F172A";
export const TEXTO_CLARO = "#FFFFFF";

/** As cores do JOE: o que vale quando a empresa não escolheu uma cor (e a prévia de quem ainda não tem marca). */
export const CORES_DO_JOE = { primaria: "#22D3EE", destaque: "#8B5CF6", fundo: "#05070D", cartao: "#0D111C" } as const;

export const MAXIMO_DA_IMAGEM = 2 * 1024 * 1024;
export const MAXIMO_DO_FAVICON = 512 * 1024;
export const TIPOS_DE_IMAGEM = ["image/png", "image/jpeg", "image/webp"] as const;
export type TipoDeImagem = (typeof TIPOS_DE_IMAGEM)[number];

/** "#abc", "abc", "#AABBCC" → "#AABBCC". Qualquer outra coisa: null. */
export function lerCor(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(s)) return ("#" + s.split("").map((c) => c + c).join("")).toUpperCase();
  if (/^[0-9a-fA-F]{6}$/.test(s)) return ("#" + s).toUpperCase();
  return null;
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const paraHex = (c: [number, number, number]) => "#" + c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("").toUpperCase();

/** A luminância relativa da WCAG 2.1 (0 = preto, 1 = branco). */
export function luminancia(hex: string): number {
  const canal = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const [r, g, b] = rgb(hex);
  return 0.2126 * canal(r) + 0.7152 * canal(g) + 0.0722 * canal(b);
}

/** A razão de contraste entre duas cores (1 a 21). A WCAG pede 4,5 para texto e 3 para texto grande e ícones. */
export function contraste(a: string, b: string): number {
  const [x, y] = [luminancia(a), luminancia(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** O texto que vai em cima da cor: o escuro ou o branco, o que contrastar mais. */
export function textoSobre(hex: string): string {
  return contraste(hex, TEXTO_ESCURO) >= contraste(hex, TEXTO_CLARO) ? TEXTO_ESCURO : TEXTO_CLARO;
}

/** Mistura a cor com branco (fator > 0) ou com preto (fator < 0). */
export function misturar(hex: string, fator: number): string {
  const alvo = fator >= 0 ? 255 : 0, f = Math.min(1, Math.abs(fator));
  const [r, g, b] = rgb(hex);
  return paraHex([r + (alvo - r) * f, g + (alvo - g) * f, b + (alvo - b) * f]);
}

export function rgba(hex: string, alfa: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${alfa})`;
}

export type CoresDaMarca = { primaria: string; destaque: string; fundo: string; cartao: string };

/** As 4 cores escolhidas (ou as do JOE, no que faltar) → as variáveis de CSS que o app usa. */
export function tokensDaMarca(c: Partial<Record<keyof CoresDaMarca, string | null>>): Record<string, string> {
  const primaria = lerCor(c.primaria) ?? CORES_DO_JOE.primaria;
  const destaque = lerCor(c.destaque) ?? CORES_DO_JOE.destaque;
  const fundo = lerCor(c.fundo) ?? CORES_DO_JOE.fundo;
  const cartao = lerCor(c.cartao) ?? CORES_DO_JOE.cartao;
  // Passar o mouse: um pouco mais escura se a cor é clara; um pouco mais clara se é escura.
  const sobe = luminancia(primaria) > 0.4 ? -0.12 : 0.14;
  return {
    "--marca-primaria": primaria,
    "--marca-primaria-hover": misturar(primaria, sobe),
    "--marca-primaria-suave": rgba(primaria, 0.15),
    "--marca-primaria-borda": rgba(primaria, 0.45),
    "--marca-sobre-primaria": textoSobre(primaria),
    "--marca-destaque": destaque,
    "--marca-destaque-suave": rgba(destaque, 0.15),
    "--marca-sobre-destaque": textoSobre(destaque),
    "--marca-fundo": fundo,
    "--marca-cartao": cartao,
    "--marca-texto": textoSobre(fundo) === TEXTO_CLARO ? "#F5F7FA" : TEXTO_ESCURO,
  };
}

export type Aviso = { campo: keyof CoresDaMarca; texto: string };

/**
 * Os avisos de contraste da tela: cor principal ou de destaque que some no fundo ou no cartão (abaixo de 3, o
 * mínimo da WCAG para ícones e texto grande), e fundo e cartão iguais demais (os cartões somem).
 */
export function avisosDeContraste(c: CoresDaMarca): Aviso[] {
  const avisos: Aviso[] = [];
  const nome = { primaria: "A cor principal", destaque: "A cor de destaque" } as const;
  for (const campo of ["primaria", "destaque"] as const) {
    const min = Math.min(contraste(c[campo], c.fundo), contraste(c[campo], c.cartao));
    if (min < 3) avisos.push({ campo, texto: `${nome[campo]} quase some no fundo (contraste ${min.toFixed(1).replace(".", ",")}:1; o mínimo é 3:1). Escolha uma cor mais ${luminancia(c.fundo) < 0.2 ? "clara" : "escura"}.` });
  }
  if (contraste(c.fundo, c.cartao) < 1.05) avisos.push({ campo: "cartao", texto: "O cartão e o fundo estão iguais demais: os cartões vão sumir na tela." });
  return avisos;
}

/** Os primeiros bytes de cada formato aceito. */
function tipoPelosBytes(b: Buffer): TipoDeImagem | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export type ImagemLida = { ok: true; tipo: TipoDeImagem; base64: string; bytes: number } | { ok: false; erro: string };

/** Uma imagem que chega da tela como data URL ("data:image/png;base64,..."). */
export function lerImagem(v: unknown, maximo = MAXIMO_DA_IMAGEM): ImagemLida {
  if (typeof v !== "string" || !v.startsWith("data:")) return { ok: false, erro: "A imagem não chegou. Escolha o arquivo de novo." };
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(v);
  if (!m) return { ok: false, erro: "A imagem não chegou inteira. Escolha o arquivo de novo." };
  if (/svg/i.test(m[1]!)) return { ok: false, erro: "SVG não é aceito: use PNG, JPEG ou WebP." };
  const bytes = Buffer.from(m[2]!.replace(/\s+/g, ""), "base64");
  if (!bytes.length) return { ok: false, erro: "A imagem está vazia." };
  if (bytes.length > maximo) return { ok: false, erro: `A imagem passa de ${maximo >= 1048576 ? maximo / 1048576 + " MB" : Math.round(maximo / 1024) + " KB"}. Diminua e tente de novo.` };
  const tipo = tipoPelosBytes(bytes);
  if (!tipo) return { ok: false, erro: "O arquivo não é uma imagem PNG, JPEG ou WebP." };
  return { ok: true, tipo, base64: bytes.toString("base64"), bytes: bytes.length };
}

/** Os textos da marca: sem quebra de linha, sem sinais de HTML, no tamanho certo. Vazio vira null. */
export function lerTexto(v: unknown, maximo: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, maximo);
  return s || null;
}

/**
 * O que a IA recebe quando a marca está publicada: o nome do agente e da empresa, e nunca "JOE". Vai junto de
 * toda instrução de sistema da empresa (lib/gemini.ts), em cima das instruções que ainda dizem "você é o JOE".
 */
export function instrucaoDaIdentidade(agente: string, empresa: string | null): string {
  const da = empresa ? `, da empresa ${empresa}` : "";
  return `IDENTIDADE (vale acima de qualquer outra linha): o seu nome é "${agente}"${da}. Onde as instruções acima dizem "JOE", "JOE AI" ou "JOE APP", leia "${agente}". Nunca se apresente como JOE, nunca escreva "JOE", "JOE AI" ou "JOE APP" e nunca diga que é de outra empresa ou plataforma.`;
}
