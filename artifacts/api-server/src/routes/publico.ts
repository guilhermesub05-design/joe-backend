import { Router, type IRouter } from "express";
import { matrizDePlanos, NOME_PLANO } from "../lib/plano";
import { TESTE_DO_CADASTRO } from "../lib/vitrine-regras";
import { MESES_PAGOS_NO_ANUAL, PRECO_MENSAL, PRECO_VENDEDOR_AVULSO, PISO_DO_PERSONALIZADO, VENDEDORES_DO_PERSONALIZADO, lerModulos, lerAvulsos, valorDoPacote, valorDosModulos } from "../lib/cobranca-regras";
import { sugestaoDePlanoFechado, implantacaoDoPacote } from "../lib/precos-2027-regras";
import { estimativaMeta, lerVolume } from "../lib/custo-meta-regras";
import { enterpriseParaQuem } from "../lib/planos-config-regras";
import { vitrineCompleta } from "../lib/planos-config";
import { tokensPorPlano } from "../lib/ia-carteira-regras";
import { desligarDicas } from "../lib/teste-ativacao-banco";
import { isDatabaseConfigured } from "@workspace/db";
import { abrirDemonstracao, demonstracoesAbertas, reservarVagaDaApresentacao, devolverVagaDaApresentacao } from "../lib/demonstracao";
import { DEMONSTRACAO, MENSAGEM_CHEIA, MENSAGEM_MUITAS, tokenDaApresentacao } from "../lib/demonstracao-regras";
import { Limitador } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";
import { lerAjuste } from "../lib/ajustes-plataforma";
import { lerDadosLegais, dadosParaOPublico } from "../lib/documentos-legais";
import { cnpjValido, soDigitos } from "../lib/provisionamento-regras";
import { consultarCnpjNaReceita } from "../lib/cnpj-receita";
import { fichaDoCnpj } from "../lib/prospeccao-regras";
import { formatarCnae, listaDeRamos, ramoPeloCnae } from "../lib/ramo-regras";
import { imagemPublica, IMAGENS, marcaPublicaPorEndereco, type TipoDaImagem } from "../lib/marca";
import { provaPublica, ecoDoServidor, marcaDoHost } from "../lib/dominio";
import { manifestoDaMarca } from "../lib/marca-pagina";

// ─────────────────────────────────────────────────────────────────────────────
// O que é público (sem login): a vitrine dos planos que a landing desenha.
// Montado antes do requireAuth em routes/index.ts. Só leitura, e só o que já
// é de vitrine: preço, a frase de cada plano, as funcionalidades e as cotas.
// ─────────────────────────────────────────────────────────────────────────────
const router: IRouter = Router();

router.get("/publico/planos", async (_req, res): Promise<void> => {
  const matriz = await matrizDePlanos();
  const v = await vitrineCompleta(matriz);
  // melhorias-54: o que o Master Admin muda no Command Center aparece na hora no site.
  res.set("Cache-Control", "no-cache");
  res.json({
    planos: v.planos,
    teste: { plano: TESTE_DO_CADASTRO.plano, nome: NOME_PLANO[TESTE_DO_CADASTRO.plano], dias: TESTE_DO_CADASTRO.dias },
    anual: { meses_pagos: MESES_PAGOS_NO_ANUAL },
    tokens_por_plano: tokensPorPlano(),
    // Grade enxuta (#37): o Custom é sob consulta — sem preço público (base, piso, módulos e implantação ficam
    // na negociação interna, no app e no Command Center).
    personalizado: v.personalizado ? {
      sob_consulta: true, vendedores: v.personalizado.vendedores, conversas: v.personalizado.conversas,
      base_itens: v.personalizado.base_itens, modulos: v.personalizado.itens.map((i) => ({ chave: i.chave, nome: i.nome, detalhe: i.detalhe })),
    } : null,
    // Validação da 129: o Enterprise é sob consulta — sem preço no site.
    enterprise: enterpriseParaQuem(v.enterprise),
  });
});

router.get("/publico/dicas/sair", async (req, res): Promise<void> => {
  const nome = await desligarDicas(String(req.query.t ?? "")).catch(() => null);
  const msg = nome ? "Pronto: você não vai mais receber as dicas do teste do JOE." : "Este link não vale mais. Se continuar recebendo as dicas, responda o e-mail que a gente desliga.";
  res.status(nome ? 200 : 404).type("html").send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Dicas do teste — JOE</title></head>`
    + `<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f19;color:#e2e8f0;font:16px/1.5 -apple-system,Segoe UI,Arial,sans-serif"><main style="max-width:440px;padding:24px;text-align:center"><p style="font-size:18px;margin:0 0 10px">${msg}</p><p style="margin:0"><a href="/app" style="color:#22d3ee">Abrir o JOE</a></p></main></body></html>`);
});

// Quem é a empresa por trás do JOE, para os Termos de Uso e a Política de
// Privacidade (as páginas públicas preenchem com isto). O Master Admin grava em
// Command Center › Plataforma › Documentos legais (lib/documentos-legais.ts).
router.get("/publico/legal", async (_req, res): Promise<void> => {
  res.set("Cache-Control", "public, max-age=300");
  const dados = lerDadosLegais(await lerAjuste("dados_legais").catch(() => undefined));
  res.json(dadosParaOPublico(dados));
});

// ── A demonstração sem cadastro (lib/demonstracao.ts) ──────────────────────
// O botão "Ver a demonstração" da landing: monta a empresa de exemplo do
// visitante e devolve a sessão dele. Os tetos: por endereço de internet (por
// hora), por processo (contra rajada) e no total de abertas (no banco).
const demosPorIp = new Limitador(DEMONSTRACAO.porIpPorHora, 60 * 60_000);
const demosEmRajada = new Limitador(60, 10 * 60_000);

router.post("/publico/demonstracao", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  if (!isDatabaseConfigured) { res.status(503).json({ error: "A demonstração está fora do ar agora. Tente de novo em instantes." }); return; }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  // A apresentação ao vivo (melhorias-45): quem veio pelo link dela usa uma vaga
  // da apresentação no lugar do teto por rede. Link vencido ou lotado: vale o teto.
  const evento = tokenDaApresentacao((req.body ?? {}).evento);
  const daApresentacao = evento ? await reservarVagaDaApresentacao(evento).catch(() => false) : false;
  const devolver = () => (daApresentacao && evento ? devolverVagaDaApresentacao(evento).catch(() => undefined) : undefined);
  if (!daApresentacao && !demosPorIp.permite(ip)) { res.status(429).json({ error: MENSAGEM_MUITAS }); return; }
  if (!demosEmRajada.permite("*")) { await devolver(); res.status(503).json({ error: MENSAGEM_CHEIA }); return; }
  try {
    if ((await demonstracoesAbertas()) >= DEMONSTRACAO.abertasNoMaximo) { await devolver(); res.status(503).json({ error: MENSAGEM_CHEIA }); return; }
    res.status(201).json(await abrirDemonstracao());
  } catch (err) {
    await devolver();
    req.log.error({ err }, "[demonstração] não consegui montar");
    res.status(503).json({ error: "Não consegui montar a demonstração agora. Tente de novo em instantes." });
  }
});

// ── O CNPJ do "Criar conta grátis" (melhorias-80) ───────────────────────────
// No cadastro, a pessoa digita o CNPJ e o nome da empresa vem da Receita
// (lib/cnpj-receita.ts: a mesma consulta, com a memória de um dia, da ficha do
// lead). A rota é aberta, então devolve só o que a tela de cadastro mostra —
// nome, razão social, situação e cidade; nada de sócios, telefone, e-mail ou
// endereço — e tem dois tetos: por endereço de internet e no total, porque a
// BrasilAPI é gratuita e tem os limites dela.
const cnpjPorIp = new Limitador(30, 60 * 60_000);
const cnpjNoTotal = new Limitador(1500, 60 * 60_000);

router.get("/publico/cnpj/:cnpj", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  const cnpj = soDigitos(req.params.cnpj);
  if (!cnpjValido(cnpj)) {
    res.status(400).json({ error: "CNPJ inválido: confira os números (os dois últimos são dígitos verificadores)." });
    return;
  }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (!cnpjPorIp.permite(ip) || !cnpjNoTotal.permite("*")) {
    res.status(429).json({ error: "Muitas consultas de CNPJ agora. Preencha o nome da empresa à mão." });
    return;
  }
  const r = await consultarCnpjNaReceita(cnpj);
  if (r.status === "nao_existe") {
    res.status(404).json({ error: "Este CNPJ não está na base da Receita Federal. Confira os números." });
    return;
  }
  const ficha = r.status === "ok" ? fichaDoCnpj(cnpj, r.bruto) : null;
  if (!ficha) {
    req.log?.warn?.({ err: r.status === "fora" ? r.motivo : "resposta sem razão social" }, "[cnpj] a consulta da Receita não respondeu (cadastro)");
    res.status(502).json({ error: "A consulta da Receita não respondeu agora. Preencha o nome da empresa à mão." });
    return;
  }
  res.json({
    cnpj: ficha.cnpj,
    cnpj_formatado: ficha.cnpj_formatado,
    nome: ficha.nome_fantasia || ficha.razao_social,
    razao_social: ficha.razao_social,
    nome_fantasia: ficha.nome_fantasia,
    situacao: ficha.situacao,
    ativa: ficha.ativa,
    cidade: ficha.endereco?.cidade ?? null,
    uf: ficha.endereco?.uf ?? null,
    // melhorias-99: o ramo pelo CNAE principal (a tela escolhe sozinha; a pessoa pode trocar).
    cnae: ficha.cnae,
    cnae_texto: ficha.cnae ? [formatarCnae(ficha.cnae), ficha.atividade].filter(Boolean).join(" · ") : null,
    ramo: ramoPeloCnae(ficha.cnae)?.codigo ?? null,
  });
});

// melhorias-99: os ramos (o cadastro e Configurações montam a lista com eles).
router.get("/publico/ramos", (_req, res): void => {
  res.set("Cache-Control", "no-cache");
  res.json({ ramos: listaDeRamos() });
});

// ── melhorias-83: as imagens da marca própria, abertas (a tela de entrar e o card do link vêm antes do login) ──
// Só a da marca publicada de quem tem o direito. O ?v= muda a cada vez que a empresa salva a marca.
router.get("/publico/marca/:endereco/imagem/:tipo", async (req, res): Promise<void> => {
  const tipo = String(req.params.tipo) as TipoDaImagem;
  if (!(IMAGENS as readonly string[]).includes(tipo)) { res.status(404).end(); return; }
  const img = await imagemPublica(String(req.params.endereco ?? ""), tipo).catch(() => null);
  if (!img) { res.status(404).end(); return; }
  res.setHeader("Content-Type", img.tipo);
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(img.bytes);
});

// melhorias-84: o "app instalado" com a marca (nome, ícone, cores). No endereço da empresa, ele abre em /login.
router.get("/publico/marca/:endereco/manifest.webmanifest", async (req, res): Promise<void> => {
  const m = await marcaPublicaPorEndereco(String(req.params.endereco ?? "")).catch(() => null);
  if (!m) { res.status(404).end(); return; }
  const doHost = await marcaDoHost(req.get("host")).catch(() => null);
  const inicio = doHost && doHost.marca.endereco === m.endereco ? "/login" : `/login?marca=${encodeURIComponent(m.endereco)}`;
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("application/manifest+json").send(JSON.stringify(manifestoDaMarca(m, inicio)));
});

// ── melhorias-84: o domínio próprio ──
// A prova: o servidor do JOE abre https://<domínio>/api/publico/dominio/prova; respondendo a marca do código certo, o
// domínio chega mesmo ao JOE (o código não sai daqui, só um resumo dele).
const provasPorIp = new Limitador(120, 60 * 60_000);
router.get("/publico/dominio/prova", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (!provasPorIp.permite(ip)) { res.status(429).json({ error: "Muitas consultas. Tente mais tarde." }); return; }
  const p = await provaPublica(req.query.d).catch(() => null);
  if (!p) { res.status(404).json({ error: "Domínio não cadastrado." }); return; }
  res.json(p);
});
// O subdomínio funciona? Um endereço de teste qualquer (*.<domínio neutro>) chega a este mesmo servidor.
router.get("/publico/dominio/eco", (_req, res): void => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ eco: ecoDoServidor() });
});

// Issue #17: o montador do Custom com o preço em tempo real, o piso, a sugestão de plano fechado e a
// implantação. Sem login: o site e a tela de Planos usam o mesmo cálculo da cobrança.
router.post("/publico/personalizado/preco", async (req, res): Promise<void> => {
  // Grade enxuta (#37): sem preço público do Custom — o cálculo continua na cobrança e no app, para o consultor.
  if (!req.user) { res.status(410).json({ error: "O Custom é sob consulta: fale com o consultor do JOE.", sob_consulta: true }); return; }
  const matriz = await matrizDePlanos().catch(() => undefined);
  const modulos = lerModulos(req.body?.modulos, false) ?? {};
  const extras = lerAvulsos(req.body?.extras) ?? 0;
  const ciclo = req.body?.ciclo === "anual" ? "anual" : "mensal";
  const semPiso = PRECO_MENSAL.personalizado + valorDosModulos(modulos) + extras * PRECO_VENDEDOR_AVULSO;
  const mensal = valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos: extras, modulos });
  const impl = implantacaoDoPacote({ plano: "personalizado", ciclo });
  res.json({
    base: PRECO_MENSAL.personalizado, piso: PISO_DO_PERSONALIZADO, usuario_extra: PRECO_VENDEDOR_AVULSO,
    usuarios: VENDEDORES_DO_PERSONALIZADO + extras, soma: Math.round(semPiso * 100) / 100, no_piso: semPiso < PISO_DO_PERSONALIZADO,
    mensal, valor_no_ciclo: valorDoPacote({ plano: "personalizado", ciclo, avulsos: extras, modulos }), ciclo,
    sugestao: sugestaoDePlanoFechado({ modulos, extras, matriz }),
    implantacao: { tabela: impl.tabela, cobrar: impl.cobrar, abatida: impl.abatida },
  });
});

// Issue #17: a estimativa do custo da Meta (WhatsApp oficial), antes de ativar. Repasse transparente, sem margem.
router.post("/publico/custo-meta", (req, res): void => {
  res.json(estimativaMeta(lerVolume((req.body ?? {}) as Record<string, unknown>)));
});

export default router;
