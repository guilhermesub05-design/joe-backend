import type { Request, Response, NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import { db, userPermissionsTable, perfisDeAcessoTable } from "@workspace/db";
import { podeAbrir, modulosDe, MODULOS, ehPapelConfiguravel, type PapelConfiguravel } from "./permissoes";

// ─────────────────────────────────────────────────────────────────────────────
// Os perfis e as exceções, valendo de verdade
//
// A tela Perfis de acesso deixa o diretor ligar e desligar módulos para todos
// os vendedores, para todos os gestores, e para uma pessoa só. Este arquivo é
// o que faz isso significar alguma coisa.
//
// POR QUE ESCONDER O BOTÃO NÃO É DESLIGAR
//
// O menu do JOE é montado no navegador. Esconder um item de lá tira o caminho
// óbvio — e só. Quem abrir o console do navegador, ou tiver a URL de uma tela
// que já usou antes, continua chamando a rota, e a rota continua respondendo.
// Um diretor que desliga "Analytics" para os vendedores acredita que fechou uma
// porta; sem o que está aqui, ele apenas tirou a placa dela.
//
// Então a mesma decisão (lib/permissoes.ts, pura e testada) roda nos dois
// lugares: no navegador para montar o menu, e aqui para atender — ou não — a
// requisição. O navegador decide o que é confortável; o servidor decide o que
// é permitido.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Caches curtos.
 *
 * Trinta segundos, o mesmo do vínculo em tenant.ts, e pelo mesmo motivo: isto é
 * lido em toda requisição e não pode virar uma consulta por clique.
 *
 * Meio minuto é o atraso máximo entre alguém virar uma chave e ela valer em
 * OUTRA instância do servidor. Na instância que gravou, a rota que grava limpa
 * o cache na hora — o cache existe para o caminho normal, não para atrasar a
 * decisão.
 */
type Marcas = Record<string, boolean>;
type Guardado = { marcas: Marcas; em: number };
const VALIDADE_MS = 30_000;
const excecoesEmCache = new Map<number, Guardado>();
const perfisEmCache = new Map<string, Guardado>();

export function esquecerPermissoes(userId?: number): void {
  if (userId === undefined) excecoesEmCache.clear();
  else excecoesEmCache.delete(userId);
}

export function esquecerPerfil(empresaId?: number): void {
  if (empresaId === undefined) { perfisEmCache.clear(); return; }
  for (const papel of ["gestor", "vendedor"]) perfisEmCache.delete(`${empresaId}:${papel}`);
}

function soBooleanos(linhas: { modulo: string; permitido: unknown }[]): Marcas {
  const marcas: Marcas = {};
  for (const l of linhas) if (typeof l.permitido === "boolean") marcas[l.modulo] = l.permitido;
  return marcas;
}

/**
 * O que foi marcado para esta pessoa.
 *
 * Quando a leitura falha, devolve `{}` — ou seja, "segue o perfil".
 *
 * Reparem que aqui falhar-fechado seria ERRADO, ao contrário do que vale em
 * lib/portais.ts. Lá, a dúvida era sobre a parede entre clientes, e o custo de
 * abrir é vazamento. Aqui a dúvida é sobre uma preferência dentro da empresa,
 * e fechar tudo numa instabilidade de banco tiraria o app inteiro de todo mundo
 * ao mesmo tempo. Cair no padrão é o comportamento que uma pessoa nova já
 * teria, e nenhum padrão dá acesso a nada acima do teto do papel — o teto
 * continua valendo, e ele não depende desta consulta.
 */
async function excecoesDe(userId: number): Promise<Marcas> {
  const agora = Date.now();
  const g = excecoesEmCache.get(userId);
  if (g && agora - g.em < VALIDADE_MS) return g.marcas;
  try {
    const linhas = await db
      .select({ modulo: userPermissionsTable.modulo, permitido: userPermissionsTable.permitido })
      .from(userPermissionsTable)
      .where(eq(userPermissionsTable.userId, userId));
    // Marcação acima do teto do papel (lixo de versão anterior, ou alguém
    // escrevendo no banco por fora) pode até estar aqui: quem barra é o teto em
    // permissoes.ts, que é consultado ANTES da marcação e não depende dela.
    const marcas = soBooleanos(linhas);
    excecoesEmCache.set(userId, { marcas, em: agora });
    return marcas;
  } catch {
    return {};
  }
}

/** O perfil de um papel na empresa: o que o diretor marcou para todos daquele papel. Mesma regra de falha: `{}` é o padrão do JOE. */
export async function perfilDaEmpresa(empresaId: number | null | undefined, papel: PapelConfiguravel): Promise<Marcas> {
  if (!Number.isSafeInteger(empresaId as number) || (empresaId as number) <= 0) return {};
  const chave = `${empresaId}:${papel}`;
  const agora = Date.now();
  const g = perfisEmCache.get(chave);
  if (g && agora - g.em < VALIDADE_MS) return g.marcas;
  try {
    const linhas = await db
      .select({ modulo: perfisDeAcessoTable.modulo, permitido: perfisDeAcessoTable.permitido })
      .from(perfisDeAcessoTable)
      .where(and(eq(perfisDeAcessoTable.companyId, empresaId as number), eq(perfisDeAcessoTable.papel, papel)));
    const marcas = soBooleanos(linhas);
    perfisEmCache.set(chave, { marcas, em: agora });
    return marcas;
  } catch {
    return {};
  }
}

/** Tudo o que decide o acesso de uma pessoa: o papel, o perfil da empresa para ele e as exceções dela. */
async function marcasDe(userId: number, papel: string, empresaId: number | null | undefined) {
  if (!ehPapelConfiguravel(papel)) return { perfil: {}, excecoes: {} };
  const [perfil, excecoes] = await Promise.all([perfilDaEmpresa(empresaId, papel), excecoesDe(userId)]);
  return { perfil, excecoes };
}

/** Esta requisição pode abrir este módulo? */
export async function podeAbrirModulo(req: Request, chave: string): Promise<boolean> {
  const papel = req.user?.role ?? "vendedor";
  const uid = req.user?.userId;
  if (uid === undefined) return false;
  // Master Admin e diretor não dependem de marcação nenhuma (ver
  // permissoes.ts). Isto é só economia de consulta — o resultado seria o mesmo
  // pelo caminho de baixo.
  if (!ehPapelConfiguravel(papel)) return podeAbrir({ papel, chave });
  // A empresa é a da requisição: para gestor e vendedor ela é sempre a deles,
  // porque só o Master Admin atravessa a parede (lib/portais.ts).
  return podeAbrir({ papel, chave, ...(await marcasDe(uid, papel, req.ownerId)) });
}

/**
 * Tudo que esta pessoa abre — é o que a tela usa para montar o menu.
 *
 * Recebe a empresa explicitamente porque o login e o /me respondem ANTES de
 * haver empresa resolvida na requisição: quem acabou de entrar recebe o menu
 * na mesma resposta do token. Sem isso, o primeiro desenho do menu sairia da
 * tabela fixa do HTML e mostraria telas que dão 403 ao abrir.
 */
export async function modulosDoUsuario(userId: number, papel: string, empresaId: number | null | undefined): Promise<string[]> {
  if (!ehPapelConfiguravel(papel)) return modulosDe({ papel });
  return modulosDe({ papel, ...(await marcasDe(userId, papel, empresaId)) });
}

/**
 * A porta, para montar em cima de um grupo de rotas.
 *
 * Devolve 403 com o nome do módulo em linguagem de gente: quem levou o "não"
 * estava trabalhando, e "acesso negado" não diz o que fazer. Com o nome do
 * módulo e de quem libera, a pessoa sabe exatamente o que pedir.
 */
export function exigeModulo(chave: string) {
  const nome = MODULOS.find((m) => m.chave === chave)?.nome ?? chave;
  return async function (req: Request, res: Response, next: NextFunction): Promise<void> {
    if (await podeAbrirModulo(req, chave)) {
      next();
      return;
    }
    const quemLibera = req.user?.role === "gestor" ? "ao diretor da sua empresa" : "ao gestor ou ao diretor da sua empresa";
    res.status(403).json({
      error: `Seu acesso a ${nome} está desligado. Peça ${quemLibera} para liberar em Usuários & Acessos → Perfis de acesso.`,
      modulo: chave,
    });
  };
}
