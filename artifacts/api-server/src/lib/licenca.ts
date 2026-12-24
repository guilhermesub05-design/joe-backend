import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
import { caminhoLivre } from "./licenca-caminhos";
import { umaLeituraPorVez } from "./uma-leitura";

// ─────────────────────────────────────────────────────────────────────────────
// A licença da empresa
//
// Um botão "Suspender" que só troca um rótulo numa tabela é teatro: o cliente
// inadimplente continua trabalhando normalmente e você descobre isso no mês
// seguinte. Aqui a suspensão para o app de verdade.
//
// TRÊS DECISÕES QUE VALEM MAIS QUE O CÓDIGO
//
// 1. SUSPENDER NÃO APAGA NADA. Os dados ficam inteiros e reativar devolve a
//    empresa exatamente como estava. Cobrança atrasada se resolve na semana
//    seguinte, e um cliente que perdeu o histórico por três dias de atraso não
//    volta — nem paga.
//
// 2. VOCÊ CONTINUA ENTRANDO. O dono da plataforma atravessa a suspensão, senão
//    suspender seria também desligar a sua própria capacidade de olhar a conta
//    e entender o que aconteceu — justo quando alguém liga reclamando.
//
// 3. A PESSOA PRECISA CONSEGUIR LER O AVISO. Um bloqueio que derruba TODAS as
//    rotas deixa a tela em branco, e "não carrega nada" é indistinguível de
//    "o sistema caiu" — o cliente liga achando que é bug, não cobrança. Por
//    isso um punhado de caminhos continua aberto: sessão, logout, plano e
//    suporte. É o suficiente para o app desenhar a mensagem e para a pessoa
//    resolver ou falar com você, e nada além disso.
// ─────────────────────────────────────────────────────────────────────────────

export const STATUS_ATIVA = "ativa";
export const STATUS_SUSPENSA = "suspensa";

// Os caminhos que continuam respondendo numa empresa suspensa (sessão, logout,
// plano, suporte) e a comparação por segmento estão em lib/licenca-caminhos.ts,
// puros e testados — inclusive o "/api" da montagem, que antes fechava todos.
export { caminhoLivre } from "./licenca-caminhos";

/**
 * Status da empresa, com cache curto.
 *
 * Trinta segundos, o mesmo do resto. Reativar uma conta é urgente do ponto de
 * vista de quem está esperando para voltar a trabalhar, então a rota que muda o
 * status também limpa este cache — meio minuto é o teto, não o normal.
 */
type Guardado = { status: string; em: number };
const VALIDADE_MS = 30_000;
const cache = new Map<number, Guardado>();
// Doze pedidos da mesma tela com o cache vencido: uma leitura só (uma-leitura.ts).
const leituras = umaLeituraPorVez<number, string>();

export function esquecerLicenca(empresaId?: number): void {
  leituras.esquecer(empresaId);
  if (empresaId === undefined) cache.clear();
  else cache.delete(empresaId);
}

export async function statusDaEmpresa(empresaId: number): Promise<string> {
  if (!Number.isSafeInteger(empresaId) || empresaId <= 0) return STATUS_ATIVA;
  const agora = Date.now();
  const g = cache.get(empresaId);
  if (g && agora - g.em < VALIDADE_MS) return g.status;

  return leituras.ler(empresaId, async () => {
    const geracao = leituras.geracao();
    try {
      const [c] = await db
        .select({ status: companiesTable.status })
        .from(companiesTable)
        .where(eq(companiesTable.id, empresaId))
        .limit(1);
      // Empresa que não existe conta como ativa, e não como suspensa. Parece
      // errado, mas não é: quem decide se ela existe é o attachOwner, e tratar
      // "não achei" como suspensa transformaria qualquer tropeço de consulta num
      // aviso de inadimplência na cara de um cliente em dia.
      const status = c?.status ?? STATUS_ATIVA;
      if (geracao === leituras.geracao()) cache.set(empresaId, { status, em: agora });
      return status;
    } catch {
      // Banco instável não pode virar cobrança. E não guarda em cache: quando o
      // banco voltar, a resposta certa vale na requisição seguinte.
      return STATUS_ATIVA;
    }
  });
}

/**
 * A porta da licença. Vai depois do attachOwner, antes das rotas de trabalho.
 *
 * Responde 402 (Payment Required) — é o único código HTTP que diz exatamente
 * isto, e deixa a tela distinguir "sua licença está suspensa" de "você não tem
 * permissão" (403) e de "sua sessão caiu" (401). Três telas diferentes, três
 * conversas diferentes com o cliente.
 */
export function exigirLicencaAtiva() {
  return async function (req: Request, res: Response, next: NextFunction): Promise<void> {
    // O dono da plataforma atravessa: é ele quem suspende, e precisa poder
    // olhar a conta depois de suspender.
    if (req.user?.role === "admin") { next(); return; }
    if (caminhoLivre(req.originalUrl || req.url)) { next(); return; }

    const empresa = req.ownerId ?? 0;
    if (!empresa) { next(); return; }

    if (await statusDaEmpresa(empresa) === STATUS_SUSPENSA) {
      res.status(402).json({
        error: "O acesso da sua empresa ao JOE está suspenso. Seus dados estão guardados e voltam assim que o acesso for reativado.",
        licenca: STATUS_SUSPENSA,
      });
      return;
    }
    next();
  };
}
