// ─────────────────────────────────────────────────────────────────────────────
// A saúde da plataforma, no Command Center (lib/saude.ts)
//
//   GET /admin/saude   banco, e-mail, cobrança, IA, WhatsApp, alertas e os
//                      erros 500 das últimas 24 h — e o endereço para colar no
//                      monitor de disponibilidade (UptimeRobot).
//
// Nada de valor de chave aqui: só "configurado" ou "falta", e o que deixa de
// funcionar quando falta.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter } from "express";
import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { db, cobrancaEventosTable } from "@workspace/db";
import { exigePlataforma } from "../lib/tenant";
import { NO_AR_DESDE, erros500NasUltimas24h, pingDoBanco, versaoDoServidor } from "../lib/saude";
import { dominioPublico } from "../lib/ambiente-regras";
import { contaDaPlataforma } from "../lib/email-plataforma";
import { asaasConfigurado, ambienteAsaas } from "../lib/asaas";
import { temChaveGemini, hasGeminiFallback, cotaPrincipalGeminiEsgotadaHoje } from "../lib/gemini";
import { retratoDoWhatsapp } from "../lib/whatsapp";
import { configDoAlerta, remetenteDoAlerta } from "../lib/alerta";

const router: IRouter = Router();

type Estado = "ok" | "atencao" | "desligado";
type Item = { nome: string; estado: Estado; detalhe: string };

function quandoFoi(d: Date, agora = Date.now()): string {
  const min = Math.round((agora - d.getTime()) / 60_000);
  if (min < 1) return "agora há pouco";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `há ${h} h`;
  return `em ${d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}`;
}

router.get("/admin/saude", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const itens: Item[] = [];

  // O banco
  const banco = await pingDoBanco();
  let tamanho = "";
  if (banco.ok) {
    try {
      const r = await db.execute(sql`select pg_database_size(current_database())::bigint as b`);
      const b = Number((r.rows[0] as { b?: unknown } | undefined)?.b);
      if (Number.isFinite(b)) tamanho = ` · ${Math.round(b / 1_048_576)} MB`;
    } catch { /* sem permissão para medir: segue sem o tamanho */ }
  }
  itens.push({
    nome: "Banco de dados",
    estado: banco.ok ? (banco.ms > 1_500 ? "atencao" : "ok") : "atencao",
    detalhe: banco.ok
      ? `responde em ${banco.ms} ms${tamanho}${banco.ms > 1_500 ? " — lento: as telas vão demorar" : ""}`
      : `não respondeu (${banco.codigo})${banco.dica ? ` — ${banco.dica}` : ""}`,
  });

  // O e-mail da plataforma: o SMTP do servidor ou a conta de e-mail da Matriz
  // (a mesma resposta de quem manda — lib/email-plataforma.ts).
  const conta = await contaDaPlataforma().catch(() => null);
  itens.push(conta
    ? { nome: "E-mail da plataforma", estado: "ok", detalhe: `configurado (${conta.origem === "servidor" ? "SMTP do servidor" : "conta de e-mail da Matriz"}): convites, redefinição de senha e resumo semanal saem por e-mail` }
    : { nome: "E-mail da plataforma", estado: "atencao", detalhe: "sem conta de e-mail da plataforma (nem SMTP_HOST, SMTP_USER e SMTP_PASS no servidor): convites, redefinição de senha e resumo semanal não saem por e-mail" });

  // A cobrança
  if (!asaasConfigurado()) {
    itens.push({ nome: "Cobrança automática (Asaas)", estado: "desligado", detalhe: "falta ASAAS_API_KEY: “Assinar” abre um chamado no Suporte, como antes" });
  } else {
    const [ultimo] = await db.select({ em: cobrancaEventosTable.recebidoEm }).from(cobrancaEventosTable).orderBy(desc(cobrancaEventosTable.recebidoEm)).limit(1);
    const [comErro] = await db.select({ n: sql<number>`count(*)::int` }).from(cobrancaEventosTable)
      .where(and(eq(cobrancaEventosTable.processado, false), isNotNull(cobrancaEventosTable.erro), gt(cobrancaEventosTable.recebidoEm, sql`now() - interval '7 days'`)));
    const semToken = !process.env.ASAAS_WEBHOOK_TOKEN?.trim();
    const partes = [ambienteAsaas() === "producao" ? "produção" : "sandbox (cobranças de teste)"];
    if (semToken) partes.push("falta ASAAS_WEBHOOK_TOKEN: os avisos do Asaas são recusados (a conferência de 30 em 30 minutos ainda reconhece os pagamentos)");
    partes.push(ultimo?.em ? `último aviso do Asaas ${quandoFoi(ultimo.em)}` : "nenhum aviso do Asaas recebido ainda");
    if (comErro?.n) partes.push(`${comErro.n} aviso(s) com erro nos últimos 7 dias — o Asaas reenvia sozinho`);
    itens.push({ nome: "Cobrança automática (Asaas)", estado: semToken || comErro?.n ? "atencao" : "ok", detalhe: partes.join(" · ") });
  }

  // A IA
  const temIa = temChaveGemini(), esgotou = cotaPrincipalGeminiEsgotadaHoje(), reserva = hasGeminiFallback();
  itens.push({
    nome: "Inteligência artificial (Gemini)",
    estado: !temIa || (esgotou && !reserva) ? "atencao" : "ok",
    detalhe: !temIa ? "sem chave do Gemini da plataforma: o JOE e as análises só funcionam para quem cadastrou a própria chave"
      : esgotou ? (reserva ? "a cota da chave principal acabou hoje; a chave reserva está segurando" : "a cota da chave principal acabou hoje e não há chave reserva")
      : `chave configurada${reserva ? ", com reserva" : ""}`,
  });

  // O WhatsApp das empresas
  // Só as empresas que parearam o WhatsApp (a mesma conta do Command Center).
  const wpp = retratoDoWhatsapp();
  const sessoes = wpp.pareadas.length, conectadas = wpp.conectadas.length;
  itens.push({
    nome: "WhatsApp das empresas",
    estado: sessoes > conectadas ? "atencao" : "ok",
    detalhe: !sessoes ? "nenhuma empresa com o WhatsApp conectado nesta instância"
      : `${conectadas} de ${sessoes} ${sessoes === 1 ? "empresa conectada" : "empresas conectadas"}${sessoes > conectadas ? " — as outras caíram: se não voltarem sozinhas, alguém precisa ler o QR code de novo" : ""}`,
  });

  // O alerta de falha
  // O alerta de falhas: a mesma regra do Command Center (lib/alerta.ts).
  const alerta = await configDoAlerta().catch(() => ({ numero: null, email: null, numeroDoServidor: false }));
  const pronto = (alerta.numero && (await remetenteDoAlerta().catch(() => null)) !== null) || (alerta.email && !!conta);
  itens.push(pronto
    ? { nome: "Alerta de falhas", estado: "ok", detalhe: "uma falha grave do servidor chega no seu WhatsApp ou no e-mail de reserva" }
    : { nome: "Alerta de falhas", estado: "atencao", detalhe: alerta.numero || alerta.email ? "cadastrado, mas sem por onde sair agora (Command Center › Ajustes & Chaves)" : "não cadastrado: uma falha grave do servidor só fica no log" });

  // Os erros 500
  const e500 = erros500NasUltimas24h();
  itens.push({
    nome: "Erros do servidor",
    estado: e500 ? "atencao" : "ok",
    detalhe: e500 ? `${e500} ${e500 === 1 ? "resposta de erro (500)" : "respostas de erro (500)"} nas últimas 24 h nesta instância — o detalhe está no log` : "nenhuma resposta de erro (500) nas últimas 24 h nesta instância",
  });

  const host = req.get("host") ?? "";
  const publico = dominioPublico(host);
  res.json({
    servidor: {
      versao: versaoDoServidor(), no_ar_desde: NO_AR_DESDE.toISOString(),
      memoria_mb: Math.round(process.memoryUsage().rss / 1_048_576), node: process.version,
    },
    itens,
    monitor: { url: publico ? `https://${publico}/api/health/db` : `${req.protocol}://${host}/api/health/db` },
  });
});

export default router;
