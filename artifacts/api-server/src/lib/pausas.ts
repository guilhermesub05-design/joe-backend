// ─────────────────────────────────────────────────────────────────────────────
// Os interruptores globais (kill switches) do Command Center
//
// Um módulo pausado para para TODAS as empresas de uma vez — o caso clássico é
// o provedor de IA cair: em vez de cada cliente esperar uma análise que não
// vem (e abrir um chamado), o Copilot some do menu de todos e a rota responde
// na hora que está em manutenção.
//
// Duas travas, de propósito:
//   · na entrada da API (barrarModulosPausados): os caminhos do módulo
//     respondem 503 { pausado } — vale para a tela, para o console e para
//     qualquer integração;
//   · por dentro (exigirModuloLigado / estaPausado): o que sai sem passar por
//     rota — o envio do Funil pelo WhatsApp, o resumo semanal por e-mail, a IA
//     do Funil — confere antes de agir.
//
// O motivo que o Master Admin escreve fica só na auditoria: o cliente vê uma
// mensagem neutra, nunca a nota interna ("Gemini fora do ar de novo").
// ─────────────────────────────────────────────────────────────────────────────
import type { NextFunction, Request, Response } from "express";
import { CHAVES_DE_PAUSA, MODULOS_PAUSAVEIS, ehChaveDePausa, moduloPausadoDoCaminho, type ChaveDePausa } from "./command-center-regras";
import { apagarAjuste, ajustesComPrefixo, gravarAjuste } from "./ajustes-plataforma";

const PREFIXO = "pausa:";

export type Pausa = { chave: ChaveDePausa; motivo: string; desde: string; por: string };

export async function pausasAtivas(): Promise<Map<ChaveDePausa, Pausa>> {
  const linhas = await ajustesComPrefixo(PREFIXO);
  const mapa = new Map<ChaveDePausa, Pausa>();
  for (const [k, a] of linhas) {
    const chave = k.slice(PREFIXO.length);
    if (!ehChaveDePausa(chave)) continue; // módulo que o código não conhece mais
    const v = (a.valor ?? {}) as { motivo?: unknown };
    mapa.set(chave, { chave, motivo: String(v.motivo ?? ""), desde: a.alteradoEm.toISOString(), por: a.alteradoPor });
  }
  return mapa;
}

export async function estaPausado(chave: ChaveDePausa): Promise<boolean> {
  try {
    return (await pausasAtivas()).has(chave);
  } catch {
    return false;
  }
}

/** A frase que o CLIENTE vê. Neutra: o motivo interno não sai daqui. */
export function mensagemDaPausa(chave: ChaveDePausa): string {
  return `${MODULOS_PAUSAVEIS[chave].nome} está pausado pela equipe do JOE para manutenção e volta em breve. Nada do que você já fez se perdeu.`;
}

export class ModuloPausado extends Error {
  readonly chave: ChaveDePausa;
  constructor(chave: ChaveDePausa) {
    super(mensagemDaPausa(chave));
    this.name = "ModuloPausado";
    this.chave = chave;
  }
}

/** Para o que sai sem passar por rota (envio do Funil, e-mail do resumo...). */
export async function exigirModuloLigado(chave: ChaveDePausa): Promise<void> {
  if (await estaPausado(chave)) throw new ModuloPausado(chave);
}

/** Middleware em /api: os caminhos de um módulo pausado respondem 503 na hora. */
export async function barrarModulosPausados(req: Request, res: Response, next: NextFunction): Promise<void> {
  let pausados: Map<ChaveDePausa, Pausa>;
  try {
    pausados = await pausasAtivas();
  } catch {
    next();
    return;
  }
  if (!pausados.size) { next(); return; }
  const chave = moduloPausadoDoCaminho(req.path, new Set(pausados.keys()));
  if (!chave) { next(); return; }
  res.setHeader("Retry-After", "300");
  res.status(503).json({ error: mensagemDaPausa(chave), pausado: chave });
}

/** O que a tela de qualquer empresa precisa: o que está pausado e que abas somem. */
export async function pausasParaTela(): Promise<{ chave: ChaveDePausa; nome: string; abas: readonly string[] }[]> {
  try {
    const p = await pausasAtivas();
    return CHAVES_DE_PAUSA.filter((k) => p.has(k)).map((k) => ({ chave: k, nome: MODULOS_PAUSAVEIS[k].nome, abas: MODULOS_PAUSAVEIS[k].abas }));
  } catch {
    return [];
  }
}

export async function pausar(chave: ChaveDePausa, motivo: string, porQuem: string): Promise<void> {
  await gravarAjuste(PREFIXO + chave, { motivo: motivo.slice(0, 300) }, porQuem);
}

export async function retomar(chave: ChaveDePausa): Promise<boolean> {
  return apagarAjuste(PREFIXO + chave);
}
