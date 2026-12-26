// Issue #17: o Gratuito para sempre sai; o cadastro ganha 14 dias do Pro. Acabado
// o teste do cadastro, sem assinatura valendo, a empresa fica em MODO LEITURA:
// vê tudo o que tem, não cria nem edita, até assinar. Nada é apagado.
// Quem já estava no Gratuito sem nunca ter tido o teste do cadastro continua como
// estava (plano antigo não quebra). Puro, sem banco.
import { caminhoNaApi } from "./licenca-caminhos.ts";

export type TesteDaEmpresa = { origem: string; expiraEm: Date; encerradoEm: Date | null };

export function emModoLeitura(o: { contratado: string; assinaturaValendo: boolean; testes: readonly TesteDaEmpresa[]; agora: Date }): boolean {
  if (o.contratado !== "free" || o.assinaturaValendo) return false;
  const doCadastro = o.testes.filter((t) => t.origem === "cadastro");
  if (!doCadastro.length) return false;
  const fim = (t: TesteDaEmpresa) => Math.min(t.expiraEm.getTime(), t.encerradoEm?.getTime() ?? Infinity);
  return doCadastro.every((t) => fim(t) <= o.agora.getTime());
}

/** O que continua liberado em modo leitura: ler, entrar e sair, o suporte e assinar. */
const LIVRES_NA_LEITURA = ["/me", "/logout", "/login", "/portals", "/plano", "/support", "/suporte", "/health", "/cobranca", "/assinatura", "/termos", "/dois-fatores"];
export function liberadoNaLeitura(metodo: string, url: string): boolean {
  if (metodo === "GET" || metodo === "HEAD" || metodo === "OPTIONS") return true;
  const c = caminhoNaApi(url).replace(/\/+$/, "") || "/";
  return LIVRES_NA_LEITURA.some((l) => c === l || c.startsWith(l + "/"));
}

export const RECADO_DA_LEITURA = "O teste de 14 dias do Pro terminou. Seus dados estão guardados: assine um plano em Planos para voltar a criar e editar.";
