// O Enterprise e o Master Admin (melhorias-69)
//
// O Enterprise não é um plano à parte: é o Ultra com a licença sob medida, que só o Master Admin escolhe (Command
// Center › Mudar plano / Nova empresa, e a tela de Planos). Na empresa fica settings.plan = "ultra" e
// companies.enterprise = true; a licença sob medida (limites e funcionalidades) é a de sempre. A marca só vale em cima
// do Ultra: se o plano mudar por outro caminho (a assinatura, a loja), a empresa deixa de aparecer como Enterprise.
//
// O Master Admin tem tudo liberado, sempre (o plano mais alto, sem trava de licença): quem simula a experiência de um
// cliente é o diretor da empresa, com o plano que o Master Admin escolheu para ela.
import { PLANOS, NOME_PLANO, type Plano } from "./plano-regras.ts";

export const ENTERPRISE = "enterprise" as const;
export const BASE_DO_ENTERPRISE: Plano = "ultra";
export type Escolha = Plano | typeof ENTERPRISE;
/** O que o Master Admin pode escolher para uma empresa: os planos e o Enterprise (por último, acima do Ultra). */
export const ESCOLHAS: readonly Escolha[] = [...PLANOS, ENTERPRISE];
export const nomeDaEscolha = (e: Escolha): string => (e === ENTERPRISE ? "Enterprise" : NOME_PLANO[e]);

/** A escolha da tela → o que se grava: o plano e a marca do Enterprise (null: não é escolha válida). */
export function gravarEscolha(v: unknown): { escolha: Escolha; plano: Plano; enterprise: boolean } | null {
  const s = String(v ?? "");
  if (s === ENTERPRISE) return { escolha: ENTERPRISE, plano: BASE_DO_ENTERPRISE, enterprise: true };
  return (PLANOS as readonly string[]).includes(s) ? { escolha: s as Plano, plano: s as Plano, enterprise: false } : null;
}

/** O que a empresa tem hoje, para as telas: o Enterprise só vale em cima do Ultra. */
export const escolhaDaEmpresa = (plano: Plano, enterprise: boolean | null | undefined): Escolha =>
  (enterprise === true && plano === BASE_DO_ENTERPRISE ? ENTERPRISE : plano);

/** O plano do Master Admin: o mais alto da escada. */
export const PLANO_DO_MASTER_ADMIN: Plano = PLANOS[PLANOS.length - 1]!;
