// ─────────────────────────────────────────────────────────────────────────────
// melhorias-84: o domínio próprio da empresa (White-Label, etapa 3) no banco e na rede.
//
// Salvar o domínio (com um código novo para o TXT), conferir o DNS e a prova HTTPS, ligar na Cloudflare
// (lib/cloudflare-saas.ts), reconferir sozinho a cada 30 minutos o que ainda não está no ar, e achar a marca pelo
// endereço do pedido: o subdomínio <endereço>.<domínio neutro> ou o domínio próprio. Os endereços conhecidos ficam na
// memória (recarregados a cada 10 minutos e a cada mudança de marca): um Host qualquer no pedido não vira consulta ao
// banco. Sem MARCA_DOMINIO_BASE (o domínio neutro na Cloudflare) no servidor, nada disso liga.
// ─────────────────────────────────────────────────────────────────────────────
import { Resolver } from "node:dns/promises";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, ne, or } from "drizzle-orm";
import { db, marcaEmpresaTable, companiesTable } from "@workspace/db";
import { logger } from "./logger";
import { avisarMasterAdmin } from "./alerta";
import { ErroDaMarca, marcaPublicaDaEmpresa, quandoEsquecerMarcas, esquecerMarcasPublicas } from "./marca";
import type { MarcaPublica } from "./marca-pagina";
import { cloudflareLigada, desligarNaCloudflare, ligarNaCloudflare } from "./cloudflare-saas";
import {
  DOMINIO_DO_JOE, avaliarDns, classificarHost, ipInterno, lerConfig, nomeDoTxt, normalizarDominio, problemaDoDominio, proximaSituacao,
  registrosDoDominio, textoDaSituacao, type ConfigDoDominio, type LeituraDoDns, type Situacao,
} from "./dominio-regras";

// ── A configuração: o domínio neutro (MARCA_DOMINIO_BASE) e o alvo do CNAME ──────────
let cfgGuardada: ConfigDoDominio | null = null;
export const configDoDominio = (): ConfigDoDominio => (cfgGuardada ??= lerConfig(process.env));
/** O domínio próprio e o subdomínio só existem com o domínio neutro configurado. */
export const dominioDisponivel = (): boolean => !!configDoDominio().neutro;
const reservados = (): string[] => [DOMINIO_DO_JOE, configDoDominio().neutro].filter((x): x is string => !!x);

// ── O DNS ────────────────────────────────────────────────────────────────────
function resolvedor(): Resolver {
  const r = new Resolver({ timeout: 4000, tries: 2 });
  // Só nos testes: um DNS falso na própria máquina. Em produção vale o DNS do servidor.
  const s = (process.env.DNS_SERVIDORES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (s.length) r.setServers(s);
  return r;
}
async function talvez<T>(p: Promise<T>): Promise<T | null> { try { return await p; } catch { return null; } }

let ipsDoAlvo: { alvo: string; ate: number; ips: string[] } = { alvo: "", ate: 0, ips: [] };
async function ipsAtuaisDoAlvo(alvo: string, r = resolvedor()): Promise<string[]> {
  if (ipsDoAlvo.alvo === alvo && ipsDoAlvo.ate > Date.now()) return ipsDoAlvo.ips;
  const ips = (await talvez(r.resolve4(alvo))) ?? [];
  ipsDoAlvo = { alvo, ate: Date.now() + (ips.length ? 60 : 5) * 60_000, ips };
  return ips;
}

async function lerDns(d: string, alvo: string): Promise<LeituraDoDns> {
  const r = resolvedor();
  const [txt, cname, a, aDoAlvo] = await Promise.all([talvez(r.resolveTxt(nomeDoTxt(d))), talvez(r.resolveCname(d)), talvez(r.resolve4(d)), ipsAtuaisDoAlvo(alvo, r)]);
  return { txt, cname, a, aDoAlvo };
}

// ── A prova HTTPS: o domínio chega mesmo a um servidor do JOE com este banco ─────
/** Só nos testes: o endereço do servidor local no lugar de https://<domínio>. Nunca em produção. */
const baseDaProva = (host: string): string => (process.env.DOMINIO_PROVA_BASE ?? "").trim().replace(/\/+$/, "") || `https://${host}`;
export function provaDoDominio(d: string, token: string): string {
  return createHash("sha256").update(`joe|${d}|${token}`).digest("hex").slice(0, 32);
}
async function provaHttps(d: string, token: string): Promise<boolean> {
  try {
    const r = await fetch(`${baseDaProva(d)}/api/publico/dominio/prova?d=${encodeURIComponent(d)}`, {
      signal: AbortSignal.timeout(8000), redirect: "error", headers: { accept: "application/json" },
    });
    if (!r.ok) return false;
    const j = (await r.json().catch(() => null)) as { dominio?: string; prova?: string } | null;
    return !!j && j.dominio === d && j.prova === provaDoDominio(d, token);
  } catch { return false; }
}
/** O que a prova responde (rota pública): o código não sai, só a marca dele. */
export async function provaPublica(cru: unknown): Promise<{ dominio: string; prova: string } | null> {
  const d = normalizarDominio(cru);
  if (!d || problemaDoDominio(d, reservados())) return null;
  const [l] = await db.select({ t: marcaEmpresaTable.dominioToken }).from(marcaEmpresaTable).where(eq(marcaEmpresaTable.dominio, d)).limit(1);
  return l?.t ? { dominio: d, prova: provaDoDominio(d, l.t) } : null;
}

// ── A empresa: salvar, conferir e o estado para a tela ─────────────────────────
type Linha = typeof marcaEmpresaTable.$inferSelect;
async function linhaDa(empresa: number): Promise<Linha | null> {
  const [l] = await db.select().from(marcaEmpresaTable).where(eq(marcaEmpresaTable.empresaId, empresa)).limit(1);
  return l ?? null;
}

export type EstadoDoDominio = {
  dominio: string; situacao: Situacao; texto: string; registros: ReturnType<typeof registrosDoDominio>;
  conferido_em: string | null; desde: string | null; url: string | null;
};

async function estadoDe(l: Linha): Promise<EstadoDoDominio | null> {
  const alvo = configDoDominio().alvo;
  if (!l.dominio || !l.dominioToken || !alvo) return null;
  const s = (l.dominioSituacao as Situacao | null) ?? "pendente";
  return {
    dominio: l.dominio, situacao: s, texto: textoDaSituacao(s, l.dominioMotivo), registros: registrosDoDominio(l.dominio, l.dominioToken, alvo),
    conferido_em: l.dominioConferidoEm ? l.dominioConferidoEm.toISOString() : null,
    desde: l.dominioDesde ? l.dominioDesde.toISOString() : null, url: s === "ativo" ? `https://${l.dominio}` : null,
  };
}

/** Tira o domínio antigo da Cloudflare (quando a empresa tira ou troca). Sem travar quem salvou. */
function desligarAntigo(d: string | null | undefined): void {
  if (!d || !cloudflareLigada()) return;
  void desligarNaCloudflare(d).catch((err) => logger.warn({ dominio: d, msg: (err as Error)?.message }, "[domínio] não consegui tirar da Cloudflare"));
}

export async function estadoDoDominio(empresa: number): Promise<EstadoDoDominio | null> {
  const l = await linhaDa(empresa);
  return l ? estadoDe(l) : null;
}

const ehRepetido = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  return e?.code === "23505" || e?.cause?.code === "23505" || /marca_empresa_dominio_uk/.test(String(e?.message ?? ""));
};

/** Salva o domínio. Vazio tira. O mesmo domínio de antes não muda nada (o código do TXT continua). */
export async function salvarDominio(empresa: number, operador: string, cru: unknown): Promise<void> {
  const atual = await linhaDa(empresa);
  const d = normalizarDominio(cru);
  const agora = new Date();
  if (!d) {
    if (atual?.dominio) {
      desligarAntigo(atual.dominio);
      await db.update(marcaEmpresaTable).set({
        dominio: null, dominioToken: null, dominioSituacao: null, dominioMotivo: null, dominioDesde: null, dominioConferidoEm: null,
        dominioAtivoEm: null, dominioAvisado: false, atualizadoEm: agora, atualizadoPor: operador,
      }).where(eq(marcaEmpresaTable.id, atual.id));
      await esquecerMarcasPublicas();
    }
    return;
  }
  if (!dominioDisponivel()) throw new ErroDaMarca(400, "O domínio próprio ainda não está ligado no JOE. Fale com o suporte.");
  const prob = problemaDoDominio(d, reservados());
  if (prob) throw new ErroDaMarca(400, prob);
  if (atual?.dominio === d) return;
  const [c] = await db.select({ endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  if (!c?.endereco) throw new ErroDaMarca(400, "Escolha antes o endereço de entrada da equipe (logo acima) e publique a marca.");
  const [outra] = await db.select({ id: marcaEmpresaTable.id }).from(marcaEmpresaTable)
    .where(and(eq(marcaEmpresaTable.dominio, d), ne(marcaEmpresaTable.empresaId, empresa))).limit(1);
  const repetido = new ErroDaMarca(409, `O domínio ${d} já está cadastrado em outra empresa.`);
  if (outra) throw repetido;
  const novo = {
    dominio: d, dominioToken: randomBytes(12).toString("hex"), dominioSituacao: "pendente", dominioMotivo: "Esperando os registros no DNS.",
    dominioDesde: agora, dominioConferidoEm: null, dominioAtivoEm: null, dominioAvisado: false,
  };
  try {
    if (atual) await db.update(marcaEmpresaTable).set({ ...novo, atualizadoEm: agora, atualizadoPor: operador }).where(eq(marcaEmpresaTable.id, atual.id));
    else await db.insert(marcaEmpresaTable).values({ empresaId: empresa, ...novo, atualizadoPor: operador });
  } catch (err) {
    if (ehRepetido(err)) throw repetido;
    throw err;
  }
  desligarAntigo(atual?.dominio);
  await esquecerMarcasPublicas();
}

/** Confere o DNS e a prova HTTPS, liga na Cloudflare, grava a situação e devolve o estado. Avisa o Master Admin uma
 * vez quando falta alguém ligar o domínio à mão (sem a Cloudflare configurada, ou com ela recusando). */
export async function verificarDominio(empresa: number): Promise<EstadoDoDominio | null> {
  const l = await linhaDa(empresa);
  const alvo = configDoDominio().alvo;
  if (!l?.dominio || !l.dominioToken || !alvo) return null;
  const d = l.dominio, token = l.dominioToken;
  const leitura = await lerDns(d, alvo);
  const av = avaliarDns(leitura, token, alvo);
  // O TXT prova que o domínio é da empresa: só então ele entra na Cloudflare (que emite o HTTPS quando o CNAME chega).
  let falhaNaCloudflare: string | null = null;
  if (av.dono && cloudflareLigada() && l.dominioSituacao !== "ativo") {
    await ligarNaCloudflare(d).catch((err) => {
      falhaNaCloudflare = (err as Error)?.message ?? "erro";
      logger.warn({ dominio: d, msg: falhaNaCloudflare }, "[domínio] não consegui ligar na Cloudflare");
    });
  }
  const provaOk = av.dono && !(leitura.a ?? []).some(ipInterno) ? await provaHttps(d, token) : false;
  const s = proximaSituacao(av, provaOk);
  const agora = new Date();
  const v = {
    dominioSituacao: s, dominioMotivo: s === "pendente" ? av.motivo : null, dominioConferidoEm: agora,
    dominioAtivoEm: s === "ativo" ? (l.dominioAtivoEm ?? agora) : l.dominioAtivoEm, dominioAvisado: l.dominioAvisado,
  };
  const aMao = !cloudflareLigada() || falhaNaCloudflare !== null;
  if (s === "dns_ok" && aMao && !l.dominioAvisado) {
    const [c] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
    void avisarMasterAdmin({
      titulo: "Domínio próprio para ligar na Cloudflare",
      linhas: [
        `Empresa: ${c?.nome ?? `#${empresa}`}`, `Domínio: ${d}`,
        falhaNaCloudflare ? `O JOE tentou ligar sozinho e ${falhaNaCloudflare}.` : "A ligação automática não está configurada no servidor (CLOUDFLARE_API_TOKEN e CLOUDFLARE_ZONE_ID).",
        "O DNS está certo. Na Cloudflare, no domínio neutro: SSL/TLS › Custom Hostnames › Add Custom Hostname, com este domínio. O JOE confere de novo sozinho a cada 30 minutos.",
      ],
    });
    v.dominioAvisado = true;
  }
  await db.update(marcaEmpresaTable).set(v).where(eq(marcaEmpresaTable.id, l.id));
  if (s !== l.dominioSituacao) await esquecerMarcasPublicas();
  return estadoDe({ ...l, ...v });
}

/** A cada 30 minutos: o que espera o DNS (até 14 dias depois de salvo) e o que espera a hospedagem. */
export async function reconferirDominios(): Promise<void> {
  try {
    const limite = new Date(Date.now() - 14 * 86_400_000);
    const linhas = await db.select({ empresa: marcaEmpresaTable.empresaId }).from(marcaEmpresaTable).where(and(
      isNotNull(marcaEmpresaTable.dominio),
      or(eq(marcaEmpresaTable.dominioSituacao, "dns_ok"), and(eq(marcaEmpresaTable.dominioSituacao, "pendente"), gt(marcaEmpresaTable.dominioDesde, limite))),
    )).limit(30);
    for (const l of linhas) await verificarDominio(l.empresa).catch(() => null);
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[domínio] não consegui reconferir os domínios");
  }
}

// ── O endereço do pedido → a marca ─────────────────────────────────────────────
let dominiosConhecidos = new Map<string, number>(); // domínio próprio (DNS certo ou no ar) → empresa
let enderecosConhecidos = new Map<string, number>(); // endereço (o subdomínio) → empresa
const porEmpresa = new Map<number, { ate: number; m: MarcaPublica | null }>();

export async function carregarHostsConhecidos(): Promise<void> {
  try {
    const [ds, es] = await Promise.all([
      db.select({ d: marcaEmpresaTable.dominio, e: marcaEmpresaTable.empresaId }).from(marcaEmpresaTable).where(and(
        eq(marcaEmpresaTable.publicada, true), isNotNull(marcaEmpresaTable.dominio), inArray(marcaEmpresaTable.dominioSituacao, ["dns_ok", "ativo"]),
      )),
      db.select({ s: companiesTable.subdominio, e: companiesTable.id }).from(companiesTable)
        .innerJoin(marcaEmpresaTable, eq(marcaEmpresaTable.empresaId, companiesTable.id))
        .where(and(eq(marcaEmpresaTable.publicada, true), isNotNull(companiesTable.subdominio))),
    ]);
    dominiosConhecidos = new Map(ds.filter((x) => x.d).map((x) => [x.d!, x.e]));
    enderecosConhecidos = new Map(es.filter((x) => x.s).map((x) => [x.s!, x.e]));
    porEmpresa.clear();
  } catch (err) {
    logger.warn({ msg: (err as Error)?.message }, "[domínio] não consegui carregar os endereços das empresas");
  }
}
quandoEsquecerMarcas(carregarHostsConhecidos);

async function marcaGuardada(empresa: number): Promise<MarcaPublica | null> {
  const c = porEmpresa.get(empresa);
  if (c && c.ate > Date.now()) return c.m;
  const m = await marcaPublicaDaEmpresa(empresa);
  porEmpresa.set(empresa, { ate: Date.now() + 10 * 60_000, m });
  if (porEmpresa.size > 500) porEmpresa.delete(porEmpresa.keys().next().value!);
  return m;
}

export type MarcaDoHost = { marca: MarcaPublica; empresa: number; tipo: "subdominio" | "dominio"; host: string };

/** A marca do endereço do pedido (Host). null: o JOE de sempre. */
export async function marcaDoHost(cru: unknown): Promise<MarcaDoHost | null> {
  const cfg = configDoDominio();
  if (!cfg.neutro) return null;
  const c = classificarHost(cru, cfg);
  let empresa: number | undefined;
  let host: string;
  if (c.tipo === "subdominio") { empresa = enderecosConhecidos.get(c.endereco); host = `${c.endereco}.${cfg.neutro}`; }
  else if (c.tipo === "dominio") { empresa = dominiosConhecidos.get(c.dominio); host = c.dominio; }
  else return null;
  if (!empresa) return null;
  const m = await marcaGuardada(empresa);
  if (!m || !m.endereco) return null;
  return { marca: m, empresa, tipo: c.tipo, host };
}

/** Sem banco: o endereço é de uma empresa (para um servidor na frente dar o certificado, e para não anotar como o domínio do JOE). */
export function ehHostDeCliente(cru: unknown): boolean {
  const cfg = configDoDominio();
  if (!cfg.neutro) return false;
  const c = classificarHost(cru, cfg);
  if (c.tipo === "subdominio") return enderecosConhecidos.has(c.endereco);
  if (c.tipo === "dominio") return dominiosConhecidos.has(c.dominio);
  return false;
}

/** O domínio neutro sem empresa (a raiz, o alvo do CNAME, um endereço que ninguém escolheu): nada do JOE aparece. */
export function ehHostNeutro(cru: unknown): boolean {
  const cfg = configDoDominio();
  if (!cfg.neutro) return false;
  const c = classificarHost(cru, cfg);
  return c.tipo === "neutro" || (c.tipo === "subdominio" && !enderecosConhecidos.has(c.endereco));
}

/** O subdomínio da empresa, quando o domínio neutro já responde (o repassador ligado). */
export function subdominioDa(endereco: unknown): string | null {
  const n = configDoDominio().neutro;
  return n && subdominiosNoAr && typeof endereco === "string" && endereco ? `${endereco}.${n}` : null;
}

// ── O subdomínio (<endereço>.<domínio neutro>) funciona? ───────────────────────
// Só quando a Cloudflare e o repassador estão ligados: um endereço de teste qualquer chega a ESTE servidor.
const ECO = randomBytes(8).toString("hex");
export const ecoDoServidor = (): string => ECO;
let subdominiosNoAr = false;
export const subdominiosFuncionam = (): boolean => subdominiosNoAr;
export async function conferirSubdominios(): Promise<void> {
  const n = configDoDominio().neutro;
  if (!n) { subdominiosNoAr = false; return; }
  const teste = `joe-teste-${randomBytes(3).toString("hex")}.${n}`;
  try {
    const r = await fetch(`${baseDaProva(teste)}/api/publico/dominio/eco`, { signal: AbortSignal.timeout(8000), redirect: "error" });
    const j = r.ok ? ((await r.json().catch(() => null)) as { eco?: string } | null) : null;
    subdominiosNoAr = j?.eco === ECO;
  } catch { subdominiosNoAr = false; }
}

/** O arranque: os endereços conhecidos e as conferências que rodam sozinhas. */
export function ligarDominios(): void {
  if (!dominioDisponivel()) return; // sem o domínio neutro (MARCA_DOMINIO_BASE), nada liga
  void carregarHostsConhecidos();
  setInterval(() => { void carregarHostsConhecidos(); }, 10 * 60_000).unref();
  setInterval(() => { void reconferirDominios(); }, 30 * 60_000).unref();
  setTimeout(() => { void conferirSubdominios(); }, process.env.DOMINIO_PROVA_BASE ? 3000 : 60_000).unref();
  setInterval(() => { void conferirSubdominios(); }, 30 * 60_000).unref(); // um pedido pequeno a cada 30 minutos
}
