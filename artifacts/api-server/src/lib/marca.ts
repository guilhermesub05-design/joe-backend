// ─────────────────────────────────────────────────────────────────────────────
// melhorias-82: a marca própria (White-Label) no banco — ler, salvar, quem tem direito e a identidade da IA.
//
// O direito: a empresa Enterprise (companies.enterprise, com o plano base do Enterprise), a que tem o recurso
// "marca_propria" (o módulo do Personalizado pago, ou marcado à mão na licença pelo Master Admin) e a Matriz (a
// empresa do dono da plataforma, que tem tudo). Sem o direito, a marca fica guardada e o app volta ao tema do JOE
// — é assim que a inadimplência funciona: o Personalizado em atraso além da carência fecha o módulo, e a marca volta
// sozinha quando a mensalidade é paga.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, ne } from "drizzle-orm";
import { db, marcaEmpresaTable, companiesTable, proposalsTable } from "@workspace/db";
import { empresaTemRecurso, planoDoDono } from "./plano";
import { BASE_DO_ENTERPRISE } from "./enterprise-regras";
import { getPlatformOwnerId } from "./tenant";
import { lerCor, lerImagem, lerTexto, tokensDaMarca, avisosDeContraste, CORES_DO_JOE, MAXIMO_DO_FAVICON, MAXIMO_DA_IMAGEM, type CoresDaMarca } from "./marca-regras";
import { guardarIdentidade, trocarIdentidades } from "./marca-identidade";
import { logger } from "./logger";
import { normalizarSubdominio, problemaDoSubdominio } from "./provisionamento-regras";
import type { MarcaPublica } from "./marca-pagina";

export const IMAGENS = ["logo_clara", "logo_escura", "favicon"] as const;
export type TipoDaImagem = (typeof IMAGENS)[number];
const COLUNA = { logo_clara: ["logoClara", "logoClaraTipo"], logo_escura: ["logoEscura", "logoEscuraTipo"], favicon: ["favicon", "faviconTipo"] } as const;

export const SEM_DIREITO = "A marca própria faz parte do plano Enterprise ou do módulo “Marca própria (White-Label)” do Personalizado.";

export async function marcaLiberada(empresa: number): Promise<boolean> {
  if (!Number.isInteger(empresa) || empresa <= 0) return false;
  if ((await getPlatformOwnerId()) === empresa) return true;
  const [c] = await db.select({ enterprise: companiesTable.enterprise }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  if (c?.enterprise === true && (await planoDoDono(empresa)) === BASE_DO_ENTERPRISE) return true;
  return empresaTemRecurso(empresa, "marca_propria");
}

type Linha = typeof marcaEmpresaTable.$inferSelect;

async function linhaDa(empresa: number): Promise<Linha | null> {
  const [l] = await db.select().from(marcaEmpresaTable).where(eq(marcaEmpresaTable.empresaId, empresa)).limit(1);
  return l ?? null;
}

function coresDa(l: Linha | null): CoresDaMarca {
  return {
    primaria: lerCor(l?.corPrimaria) ?? CORES_DO_JOE.primaria, destaque: lerCor(l?.corDestaque) ?? CORES_DO_JOE.destaque,
    fundo: lerCor(l?.corFundo) ?? CORES_DO_JOE.fundo, cartao: lerCor(l?.corCartao) ?? CORES_DO_JOE.cartao,
  };
}

/** O que a tela recebe: a marca sem as imagens (as imagens vão por /api/marca/imagem/:tipo?v=versão). */
export async function marcaParaATela(empresa: number): Promise<Record<string, unknown>> {
  const [l, liberada, [c]] = await Promise.all([
    linhaDa(empresa), marcaLiberada(empresa),
    db.select({ nome: companiesTable.nome, endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1),
  ]);
  const cores = coresDa(l);
  const v = l?.versao ?? 0;
  const img = (t: TipoDaImagem) => (l && l[COLUNA[t][0]] ? `/api/marca/imagem/${t}?v=${v}` : null);
  return {
    liberada,
    ativa: liberada && !!l?.publicada,
    marca: l ? {
      publicada: l.publicada, nome: l.nomeExibicao, cores, agente: l.agenteNome, creditos: l.creditosNome,
      ocultar_joe: l.ocultarJoe, rodape_pdf: l.rodapePdf, og_descricao: l.ogDescricao, versao: v,
      logo_formato: l.logoFormato === "quadrada" ? "quadrada" : "redonda",
      imagens: { logo_clara: img("logo_clara"), logo_escura: img("logo_escura"), favicon: img("favicon") },
    } : null,
    nome_da_empresa: c?.nome ?? null,
    // melhorias-83: o endereço de entrada (joeapp.com.br/e/<endereço>) — o mesmo "endereço reservado" do Command Center.
    endereco: c?.endereco ?? null,
    tokens: tokensDaMarca(cores),
    avisos: avisosDeContraste(cores),
  };
}

export async function imagemDaMarca(empresa: number, tipo: TipoDaImagem): Promise<{ tipo: string; bytes: Buffer } | null> {
  const l = await linhaDa(empresa);
  const [col, colTipo] = COLUNA[tipo];
  const b64 = l?.[col], mime = l?.[colTipo];
  return b64 && mime ? { tipo: mime, bytes: Buffer.from(b64, "base64") } : null;
}

export class ErroDaMarca extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

/** Salva o que veio da tela. Imagem: data URL troca, null tira, ausente mantém. */
export async function salvarMarca(empresa: number, operador: string, corpo: Record<string, unknown>): Promise<void> {
  const atual = await linhaDa(empresa);
  const v: Partial<Linha> = {};
  if (typeof corpo.publicada === "boolean") v.publicada = corpo.publicada;
  if ("nome" in corpo) v.nomeExibicao = lerTexto(corpo.nome, 40);
  if ("agente" in corpo) v.agenteNome = lerTexto(corpo.agente, 30);
  if ("creditos" in corpo) v.creditosNome = lerTexto(corpo.creditos, 30);
  if ("rodape_pdf" in corpo) v.rodapePdf = lerTexto(corpo.rodape_pdf, 160);
  if ("og_descricao" in corpo) v.ogDescricao = lerTexto(corpo.og_descricao, 160);
  if ("logo_formato" in corpo) v.logoFormato = corpo.logo_formato === "quadrada" ? "quadrada" : "redonda";
  if ("endereco" in corpo) {
    const e = corpo.endereco === null ? "" : normalizarSubdominio(corpo.endereco);
    if (e) {
      const prob = problemaDoSubdominio(e);
      if (prob) throw new ErroDaMarca(400, `Endereço de entrada: ${prob}`);
      const [outra] = await db.select({ id: companiesTable.id }).from(companiesTable).where(and(eq(companiesTable.subdominio, e), ne(companiesTable.id, empresa))).limit(1);
      if (outra) throw new ErroDaMarca(409, `O endereço "${e}" já é de outra empresa. Escolha outro.`);
    }
    await db.update(companiesTable).set({ subdominio: e || null }).where(eq(companiesTable.id, empresa));
  }
  if (typeof corpo.ocultar_joe === "boolean") v.ocultarJoe = corpo.ocultar_joe;
  const cores = (corpo.cores && typeof corpo.cores === "object" ? corpo.cores : {}) as Record<string, unknown>;
  const cor = (k: string, campo: "corPrimaria" | "corDestaque" | "corFundo" | "corCartao") => {
    if (!(k in cores)) return;
    if (cores[k] === null) { v[campo] = null; return; }
    const c = lerCor(cores[k]);
    if (!c) throw new ErroDaMarca(400, `Cor inválida: "${String(cores[k]).slice(0, 12)}". Use o formato #RRGGBB.`);
    v[campo] = c;
  };
  cor("primaria", "corPrimaria"); cor("destaque", "corDestaque"); cor("fundo", "corFundo"); cor("cartao", "corCartao");
  const imagens = (corpo.imagens && typeof corpo.imagens === "object" ? corpo.imagens : {}) as Record<string, unknown>;
  for (const t of IMAGENS) {
    if (!(t in imagens)) continue;
    const [col, colTipo] = COLUNA[t];
    if (imagens[t] === null) { (v as Record<string, unknown>)[col] = null; (v as Record<string, unknown>)[colTipo] = null; continue; }
    const r = lerImagem(imagens[t], t === "favicon" ? MAXIMO_DO_FAVICON : MAXIMO_DA_IMAGEM);
    if (!r.ok) throw new ErroDaMarca(400, `${t === "favicon" ? "Ícone da aba" : t === "logo_clara" ? "Logo para o fundo escuro" : "Logo para o fundo claro"}: ${r.erro}`);
    (v as Record<string, unknown>)[col] = r.base64; (v as Record<string, unknown>)[colTipo] = r.tipo;
  }
  const versao = (atual?.versao ?? 0) + 1;
  const agora = new Date();
  if (atual) {
    await db.update(marcaEmpresaTable).set({ ...v, versao, atualizadoEm: agora, atualizadoPor: operador }).where(eq(marcaEmpresaTable.id, atual.id));
  } else {
    await db.insert(marcaEmpresaTable).values({ empresaId: empresa, ...v, versao, atualizadoEm: agora, atualizadoPor: operador });
  }
  await atualizarIdentidade(empresa);
  await esquecerMarcasPublicas();
}

async function identidadeDa(empresa: number, l: Linha | null): Promise<{ agente: string; empresa: string | null } | null> {
  if (!l?.publicada || !l.agenteNome) return null;
  if (!(await marcaLiberada(empresa))) return null;
  return { agente: l.agenteNome, empresa: l.nomeExibicao ?? null };
}

export async function atualizarIdentidade(empresa: number): Promise<void> {
  try { guardarIdentidade(empresa, await identidadeDa(empresa, await linhaDa(empresa))); }
  catch (err) { logger.warn({ msg: (err as Error)?.message }, "[marca] não consegui atualizar a identidade da IA"); }
}

/** Boot e a cada 10 minutos: o direito muda sem a marca mudar (o plano, a licença, a mensalidade). */
export async function carregarIdentidades(): Promise<void> {
  try {
    const linhas = await db.select().from(marcaEmpresaTable).where(eq(marcaEmpresaTable.publicada, true));
    const todas = new Map<number, { agente: string; empresa: string | null }>();
    for (const l of linhas) { const v = await identidadeDa(l.empresaId, l); if (v) todas.set(l.empresaId, v); }
    trocarIdentidades(todas);
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[marca] não consegui carregar as identidades da IA");
  }
}

// ── melhorias-83: a marca antes do login (o endereço de entrada e o card do link) ──
// Por endereço, com 10 minutos de memória (esquecida a cada vez que alguma empresa salva a marca). Só sai a marca
// publicada de quem tem o direito: sem isso, a página de entrar é a do JOE.
const publicas = new Map<string, { ate: number; m: MarcaPublica | null; empresa: number | null }>();
// melhorias-84: quem mais guarda a marca (os endereços conhecidos do domínio próprio) é avisado junto.
const aoEsquecer: Array<() => Promise<void> | void> = [];
export function quandoEsquecerMarcas(f: () => Promise<void> | void): void { aoEsquecer.push(f); }
export async function esquecerMarcasPublicas(): Promise<void> {
  publicas.clear();
  for (const f of aoEsquecer) {
    try { await f(); } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[marca] não consegui atualizar os endereços"); }
  }
}

export async function marcaPublicaDaEmpresa(empresa: number): Promise<MarcaPublica | null> {
  const l = await linhaDa(empresa);
  if (!l?.publicada || !(await marcaLiberada(empresa))) return null;
  const [c] = await db.select({ nome: companiesTable.nome, endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  const cores = coresDa(l);
  return {
    endereco: c?.endereco ?? "", nome: l.nomeExibicao || c?.nome || "", agente: l.agenteNome, cores, tokens: tokensDaMarca(cores),
    ogDescricao: l.ogDescricao, versao: l.versao, imagens: { logo_clara: !!l.logoClara, logo_escura: !!l.logoEscura, favicon: !!l.favicon },
    logoRedonda: l.logoFormato !== "quadrada",
  };
}

export async function publicaPorEndereco(endereco: string): Promise<{ m: MarcaPublica | null; empresa: number | null }> {
  const e = String(endereco ?? "").toLowerCase();
  if (!/^[a-z0-9-]{3,40}$/.test(e)) return { m: null, empresa: null };
  const c = publicas.get(e);
  if (c && c.ate > Date.now()) return c;
  const [linha] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.subdominio, e)).limit(1);
  const m = linha ? await marcaPublicaDaEmpresa(linha.id) : null;
  const v = { ate: Date.now() + 10 * 60_000, m, empresa: m ? linha!.id : null };
  publicas.set(e, v);
  if (publicas.size > 500) publicas.delete(publicas.keys().next().value!);
  return v;
}

export async function marcaPublicaPorEndereco(endereco: string): Promise<MarcaPublica | null> {
  return (await publicaPorEndereco(endereco)).m;
}

/** A imagem pelo endereço, aberta (sem login): só a da marca publicada de quem tem o direito. */
export async function imagemPublica(endereco: string, tipo: TipoDaImagem): Promise<{ tipo: string; bytes: Buffer } | null> {
  const { m, empresa } = await publicaPorEndereco(endereco);
  if (!m || !empresa || !m.imagens[tipo]) return null;
  return imagemDaMarca(empresa, tipo);
}

/** A proposta pelo link: a marca da empresa que mandou (o card do WhatsApp). */
export async function marcaPublicaDaProposta(token: string): Promise<MarcaPublica | null> {
  const t = String(token ?? "");
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(t)) return null;
  const [p] = await db.select({ ownerId: proposalsTable.ownerId }).from(proposalsTable).where(eq(proposalsTable.linkToken, t)).limit(1);
  return p?.ownerId ? marcaPublicaDaEmpresa(p.ownerId) : null;
}
