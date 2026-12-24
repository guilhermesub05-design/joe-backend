// ─────────────────────────────────────────────────────────────────────────────
// Onde mora a sessão do WhatsApp — o disco (as regras estão em whatsapp-pasta.ts)
//
// Decide UMA vez, na primeira vez que alguém precisa (a retomada das sessões no
// arranque, ou a primeira tela do WhatsApp aberta): cria a pasta fora do app e
// traz para ela a sessão que estava dentro da pasta do app. É síncrono de
// propósito — nenhuma sessão pode nascer antes de a mudança terminar, senão
// ela nasceria vazia (pedindo QR) ao lado da antiga.
// ─────────────────────────────────────────────────────────────────────────────
import os from "node:os";
import path from "node:path";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { logger } from "./logger";
import {
  PASTA_LEGADA, candidatosDeLocal, identidadeDoBanco, legadasParaMigrar, pastaDaEmpresa, type LocalDasSessoes,
} from "./whatsapp-pasta";

// A mesma escolha do @workspace/db: DATABASE_URL, ou SUPABASE_URL quando ela
// guarda uma connection string do Postgres. Nunca vai para o log.
function urlDoBanco(): string | undefined {
  const direto = process.env.DATABASE_URL?.trim();
  if (direto) return direto;
  const supa = process.env.SUPABASE_URL?.trim();
  return supa && /^postgres(ql)?:\/\//i.test(supa) ? supa : undefined;
}

let escolhido: LocalDasSessoes | null = null;

export function localDasSessoes(): LocalDasSessoes {
  if (escolhido) return escolhido;
  const cwd = process.cwd();
  let home: string | null = null;
  try { home = os.homedir() || null; } catch { home = null; }
  const banco = identidadeDoBanco(urlDoBanco());

  for (const c of candidatosDeLocal({ env: process.env.WPP_SESSION_DIR, cwd, home, banco: banco.chave })) {
    if (c.tipo === "explicita") {
      logger.info({ base: c.base }, "[whatsapp] sessões na pasta de WPP_SESSION_DIR");
      return (escolhido = c);
    }
    if (c.tipo === "legado") {
      logger.warn({ base: c.base },
        "[whatsapp] sessões DENTRO da pasta do app (não deu para usar uma pasta fora dela): um deploy que troque a pasta derruba o WhatsApp. Defina WPP_SESSION_DIR para um caminho fora do app.");
      return (escolhido = c);
    }
    try {
      mkdirSync(c.raiz, { recursive: true, mode: 0o700 });
      try { chmodSync(c.raiz, 0o700); } catch { /* Windows: sem permissões POSIX */ }
      escreverLeiaMe(c.raiz, banco.rotulo);
    } catch (err) {
      logger.warn({ raiz: c.raiz, msg: (err as Error)?.message }, "[whatsapp] não deu para usar esta pasta para as sessões — tento a próxima");
      continue;
    }
    escolhido = c;
    migrarDaPastaDoApp(c, cwd);
    logger.info({ raiz: c.raiz }, "[whatsapp] sessões fora da pasta do app — sobrevivem ao deploy");
    return c;
  }
  // candidatosDeLocal sempre termina no legado; isto é só a rede de segurança do tipo.
  return (escolhido = { tipo: "legado", base: path.join(cwd, PASTA_LEGADA) });
}

function escreverLeiaMe(raiz: string, rotulo: string): void {
  const arq = path.join(raiz, "LEIA-ME.txt");
  if (existsSync(arq)) return;
  writeFileSync(arq, [
    "Sessões do WhatsApp do JOE — uma pasta por empresa (empresa-<id>).",
    `Banco: ${rotulo}.`,
    "",
    "Aqui dentro estão as credenciais do WhatsApp conectado, as conversas da Caixa de Entrada e a mídia baixada.",
    "Quem copiar esta pasta consegue usar o WhatsApp da empresa: não envie para o GitHub nem compartilhe.",
    "Para desconectar, use o botão Desconectar na tela do WhatsApp do JOE (não apague à mão com o app rodando).",
    "",
  ].join("\n"), { mode: 0o600 });
}

// A sessão de antes (dentro da pasta do app) vem para cá, uma vez. Só a que
// tem pareamento (creds.json); se a empresa já tem pasta aqui, a antiga fica
// onde está. Mover é instantâneo no mesmo disco; entre discos, copia para um
// nome provisório e renomeia no fim — uma cópia pela metade nunca vira sessão.
function migrarDaPastaDoApp(local: LocalDasSessoes, cwd: string): void {
  let nomes: string[] = [];
  try { nomes = readdirSync(cwd); } catch { return; }
  for (const { nome, dono } of legadasParaMigrar(nomes)) {
    const origem = path.join(cwd, nome);
    const destino = pastaDaEmpresa(local, dono);
    try {
      if (!existsSync(path.join(origem, "creds.json"))) continue;
      if (existsSync(destino)) {
        logger.warn({ dono, origem }, "[whatsapp] já existe sessão desta empresa fora da pasta do app — a antiga (dentro do app) fica como está");
        continue;
      }
      try {
        renameSync(origem, destino);
        logger.info({ dono, destino }, "[whatsapp] sessão movida para fora da pasta do app");
      } catch {
        const provisorio = `${destino}.copiando`;
        rmSync(provisorio, { recursive: true, force: true });
        cpSync(origem, provisorio, { recursive: true });
        renameSync(provisorio, destino);
        logger.info({ dono, destino }, "[whatsapp] sessão copiada para fora da pasta do app (a antiga ficou; pode ser apagada)");
      }
    } catch (err) {
      logger.error({ dono, msg: (err as Error)?.message }, "[whatsapp] não consegui trazer a sessão antiga — ela continua na pasta do app; tento de novo no próximo arranque");
    }
  }
}
