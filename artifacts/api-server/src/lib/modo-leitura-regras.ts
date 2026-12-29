// Issue #17: o Gratuito para sempre sai; o cadastro ganha 14 dias do Pro. Acabado
// o teste do cadastro, sem assinatura valendo, a empresa fica em MODO LEITURA:
// vê tudo o que tem, não cria nem edita, até assinar. Nada é apagado.
// Quem já estava no Gratuito sem nunca ter tido o teste do cadastro continua como
// estava (plano antigo não quebra). Puro, sem banco.
import { caminhoNaApi } from "./licenca-caminhos.ts";

export type TesteDaEmpresa = { origem: string; expiraEm: Date; encerradoEm: Date | null };

// Issue #35 (decisão de Leandro e Charlie, 29/12/2026): o Gratuito volta como plano de verdade (a isca, com
// teto de 30 negócios ativos). Acabado o teste do cadastro, a empresa volta ao Gratuito FUNCIONANDO, como os
// Termos dizem: nada é apagado, e o que não cabe no Gratuito fica atrás do cadeado com o plano que libera.
// O modo leitura deixa de existir; a porta continua montada (não custa nada) e sempre deixa passar.
export function emModoLeitura(o: { contratado: string; assinaturaValendo: boolean; testes: readonly TesteDaEmpresa[]; agora: Date }): boolean {
  void o;
  return false;
}

/** O que continua liberado em modo leitura: ler, entrar e sair, o suporte e assinar. */
const LIVRES_NA_LEITURA = ["/me", "/logout", "/login", "/portals", "/plano", "/support", "/suporte", "/health", "/cobranca", "/assinatura", "/termos", "/dois-fatores"];
export function liberadoNaLeitura(metodo: string, url: string): boolean {
  if (metodo === "GET" || metodo === "HEAD" || metodo === "OPTIONS") return true;
  const c = caminhoNaApi(url).replace(/\/+$/, "") || "/";
  return LIVRES_NA_LEITURA.some((l) => c === l || c.startsWith(l + "/"));
}

export const RECADO_DA_LEITURA = "O teste de 14 dias do Pro terminou. Seus dados estão guardados: assine um plano em Planos para voltar a criar e editar.";
