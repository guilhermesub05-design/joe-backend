import { lerPrecoTravado, lerImplantacaoNegociada, ESCOPO_DA_TRAVA } from "../lib/precos-2027-regras";
import { IMPLANTACAO, NOME_DO_PLANO as NOME_DO_PLANO_PAGO } from "../lib/cobranca-regras";
import { Router, type IRouter, type Request, type Response } from "express";
import { CONFIG_PADRAO, lerConfigDosPlanos, type ConfigDosPlanos } from "../lib/planos-config-regras";
import { configDosPlanos, gravarConfigDosPlanos, guardarTabelaAnterior } from "../lib/planos-config";
import {
  INCLUI_O_MODULO, MODULOS_PADRAO, NOME_DO_PLANO, PLANOS_PAGOS, PRECO_MENSAL, PRECO_VENDEDOR_AVULSO, REQUISITO_DO_MODULO, VENDEDORES_DO_PERSONALIZADO,
  mesmaTabela, tabelaEmVigor,
} from "../lib/cobranca-regras";
import { passarAosPrecosDeAgora } from "../lib/cobranca-banco";
import { esquecerSobMedida } from "../lib/licenca-sob-medida";
import { asc, eq, inArray, isNull } from "drizzle-orm";
import { db, auditLogsTable, companiesTable, usersTable } from "@workspace/db";
import { exigePlataforma, getPlatformOwnerId, ownerId } from "../lib/tenant";
import { ativacaoDosTestes, enviarLembretesDoTeste } from "../lib/teste-ativacao-banco";
import { contaDaPlataforma } from "../lib/email-plataforma";
import { remetenteVistoDaqui } from "../lib/remetente-visto";
import { resumoDaSemana, apresentacaoAtual, abrirApresentacao, encerrarApresentacao, type Apresentacao } from "../lib/demonstracao";
import { lerApresentacao } from "../lib/demonstracao-regras";
import {
  ABAS_DE_SERVICOS, DA_CATEGORIA, NOME_DA_ABA, RAMOS, SEMPRE, lerConfigDosRamos, lerRamo, listaDeRamos, ramoDoCodigo, type ConfigDosRamos,
} from "../lib/ramo-regras";
import {
  ICONES_DE_SEGMENTO, MAX_SEGMENTOS, MODULOS_PRONTOS, categoriasDoSegmento, configComSegmento, configSemSegmento, ehPronto,
  lerPedidoDeSegmento, segmentosDaTela, type Segmento,
} from "../lib/servicos-segmentos-regras";
import { codigosDosSegmentos, gravarSegmentos, segmentosGuardados } from "../lib/servicos-segmentos";
import { configDosRamos, gravarConfigDosRamos, ramosEmVigor } from "../lib/ramos-config";
import {
  MATRIZ_PADRAO, MAX_DIAS_DE_TESTE, NOME_PLANO, PLANOS, RECURSOS, planosDoRecurso,
  concederTeste, cotasEfetivasPorPlano, diasRestantes, encerrarTeste, esquecerMatriz,
  gravarMatriz, historicoDeTestes, matrizDePlanos, minimoNaMatriz, planoAtende,
  planoContratado, situacaoDasEmpresas, situacaoDoTeste, testesAtivos,
  type Plano, type PlanoChave, type Recurso,
} from "../lib/plano";
import {
  CONSOMEM_MODELO, DEPENDE_DE, assinaturaDasMudancas, empresasPorPlano, listaDePlanos,
  resumoDoImpacto, validarMudancas,
} from "../lib/plano-painel-regras";

// ─────────────────────────────────────────────────────────────────────────────
// O painel de planos (só o dono da plataforma)
//
// Duas coisas moram aqui:
//
//   1. A MATRIZ — qual plano abre cada funcionalidade. Mudar uma linha muda o
//      produto de todos os clientes de uma vez, então gravar é em DOIS passos:
//      o primeiro devolve o impacto (quantas empresas ganham e perdem, que cota
//      passa a valer) e uma assinatura; o segundo só grava se trouxer de volta
//      a MESMA assinatura. Ninguém confirma um impacto que não viu.
//
//   2. OS TESTES POR TEMPO — "30 dias de Pro para a Acme", como o LinkedIn
//      Premium. Standard e Pro são ofertas separadas, cada uma com histórico.
//
// Nenhuma decisão de regra mora nesta rota. Validar a matriz, medir o impacto,
// contar as empresas e calcular o plano em vigor são funções puras (testadas e
// mutadas em plano-painel-regras e plano-teste-regras) ou a camada de banco
// que as travas também usam. Aqui é só costura: ler, chamar, responder.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();

// Só o dono da plataforma, e só do portal DELE. De dentro da empresa de um
// cliente a matriz e os testes ficam fora de alcance: ali ele é alguém daquela
// empresa, e a matriz mostra quantas empresas existem e em que plano cada uma
// está — a carteira inteira de clientes.
function soAdmin(req: Request, res: Response): boolean {
  return exigePlataforma(req, res);
}

function idValido(v: unknown): number | null {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const dataBR = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

// A auditoria vai para a empresa da PLATAFORMA, nunca para a do cliente. O
// log de auditoria de uma empresa é visível para o gestor dela, e o que se
// decide aqui é assunto seu: a matriz vale para todos, e a concessão de um
// teste é negociação. Nem `ownerId(req)` serve — quando você está dentro do
// portal de um cliente dando suporte, ele aponta para a empresa DELE.
//
// Falhar aqui não desfaz nem esconde o que já foi gravado. Responder 500 depois
// de gravar a matriz faria a pessoa achar que não gravou e clicar de novo.
async function auditar(req: Request, evento: string, detalhes: string, empresaId: number | null = null): Promise<void> {
  try {
    await db.insert(auditLogsTable).values({
      ownerId: (await getPlatformOwnerId()) ?? ownerId(req),
      operador: req.user?.name ?? "Admin", evento, detalhes,
      // Command Center › Auditoria (lib/auditoria-plataforma.ts).
      plataforma: true, empresaId,
    });
  } catch (err) {
    req.log?.error?.({ err, evento }, "[planos] auditoria não gravou");
  }
}

// ── GET /admin/planos — a matriz, as cotas e a carteira ────────────────────

router.get("/admin/planos", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const agora = new Date();
    const [matriz, empresas] = await Promise.all([matrizDePlanos(), situacaoDasEmpresas(agora)]);
    res.json({
      planos: PLANOS.map((p) => ({ chave: p, nome: NOME_PLANO[p] })),
      recursos: (Object.keys(RECURSOS) as Recurso[]).map((r) => ({
        chave: r,
        nome: RECURSOS[r].nome,
        minimo: minimoNaMatriz(r, matriz),
        // O padrão do código, para a tela marcar o que foi mexido e oferecer
        // "voltar ao padrão" sem ninguém precisar lembrar qual era.
        padrao: RECURSOS[r].minimo,
        // Chave por plano: os planos que têm (agora) e os do padrão do código.
        planos: planosDoRecurso(r, matriz),
        padrao_planos: planosDoRecurso(r, MATRIZ_PADRAO),
        vitrine: Boolean(RECURSOS[r].vitrine),
        depende_de: DEPENDE_DE[r] ?? null,
        consome_modelo: CONSOMEM_MODELO.has(r),
      })),
      cotas_por_plano: cotasEfetivasPorPlano(matriz),
      empresas: empresas.map((e) => ({
        id: e.id,
        nome: e.nome,
        status: e.status,
        contratado: e.contratado,
        plano: e.plano,
        em_teste: e.emTeste,
        dias_restantes: e.diasRestantes,
        testes_ativos: e.testesAtivos.map((t) => ({
          id: t.id, plano: t.plano, expira_em: t.expiraEm, dias_restantes: diasRestantes(t, agora),
        })),
      })),
      empresas_por_plano: empresasPorPlano(empresas),
      max_dias_teste: MAX_DIAS_DE_TESTE,
    });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] leitura do painel");
    res.status(500).json({ error: "Não consegui ler os planos." });
  }
});

// ── POST /admin/planos/matriz — prévia e gravação ──────────────────────────
//
// Corpo: { matriz: { recurso: plano, ... }, confirmo?: "<assinatura>" }
//
// Sem `confirmo`: devolve a prévia (mudanças, impacto, assinatura) e não grava.
// Com `confirmo` igual à assinatura recalculada agora: grava tudo junto.
// Com `confirmo` diferente: 409 e a prévia nova — a matriz mudou por baixo.

router.post("/admin/planos/matriz", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    // Relê do banco, sem o cache: a prévia e a gravação comparam com a matriz
    // de AGORA. Com 15s de cache, uma mudança feita em outra instância do app
    // ficaria fora da conta e a assinatura não a pegaria.
    esquecerMatriz();
    const matrizAtual = await matrizDePlanos();
    const { mudancas, recusadas } = validarMudancas(req.body?.matriz, matrizAtual);
    if (recusadas.length) {
      res.status(400).json({ error: recusadas.join(" "), recusadas });
      return;
    }

    const empresas = await situacaoDasEmpresas();
    const impacto = resumoDoImpacto(matrizAtual, mudancas, empresasPorPlano(empresas));
    const assinatura = assinaturaDasMudancas(mudancas);

    if (!mudancas.length) {
      res.json({ gravado: false, previa: false, mudancas, impacto, assinatura });
      return;
    }

    const confirmo = req.body?.confirmo;
    if (confirmo === undefined || confirmo === null || confirmo === "") {
      res.json({ gravado: false, previa: true, mudancas, impacto, assinatura });
      return;
    }
    if (confirmo !== assinatura) {
      res.status(409).json({
        error: "A matriz mudou desde a prévia. Confira o impacto de novo antes de gravar.",
        gravado: false, previa: true, mudancas, impacto, assinatura,
      });
      return;
    }

    const ok = await gravarMatriz(mudancas.map((m) => ({ recurso: m.recurso, planos: m.para })), req.user!.userId);
    if (!ok) {
      // Não deveria acontecer: validarMudancas já recusou o que gravarMatriz
      // recusaria. Se acontecer, é porque as duas validações divergiram — e é
      // melhor dizer "não gravei" do que gravar metade.
      res.status(400).json({ error: "Pedido inválido — nada foi gravado." });
      return;
    }

    const resumo = mudancas
      .map((m) => `${RECURSOS[m.recurso].nome}: ${listaDePlanos(m.de)} → ${listaDePlanos(m.para)}`)
      .join("; ");
    await auditar(req, "PLANOS_MATRIZ", resumo);
    req.log?.info?.({ admin: req.user!.userId, mudancas }, "[planos] matriz alterada");
    res.json({ gravado: true, previa: false, mudancas, impacto, assinatura });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] gravação da matriz");
    res.status(500).json({ error: "Não consegui gravar a matriz de planos." });
  }
});

// ── Testes por tempo ───────────────────────────────────────────────────────

// ── Os cards, os limites e os preços avulsos (melhorias-54) ─────────────────
// O Master Admin edita à mão o que cada card diz, os limites de cada plano
// (vendedores, reuniões do Copilot, propostas, tokens de IA) e o preço de cada
// funcionalidade no Personalizado. Vale na hora: a tela de Planos e o site
// leem a mesma configuração (lib/planos-config.ts).
router.get("/admin/planos/config", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const config = await configDosPlanos();
    res.json({
      config, padrao: CONFIG_PADRAO,
      planos: PLANOS.map((p) => ({ chave: p, nome: NOME_PLANO[p], preco: p === "free" ? 0 : PRECO_MENSAL[p] })),
      recursos: (Object.keys(RECURSOS) as Recurso[]).map((r) => ({ chave: r, nome: RECURSOS[r].nome })),
      itens: Object.entries(MODULOS_PADRAO).filter(([k]) => k !== "ia").map(([k, d]) => ({ chave: k, nome: d.nome, requisito: REQUISITO_DO_MODULO[k] ?? null, inclui: INCLUI_O_MODULO[k] ?? [] })),
      personalizado: { base: PRECO_MENSAL.personalizado, vendedores: VENDEDORES_DO_PERSONALIZADO, avulso: PRECO_VENDEDOR_AVULSO },
    });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] leitura da configuração");
    res.status(500).json({ error: "Não consegui ler a configuração dos planos." });
  }
});

router.put("/admin/planos/config", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const { config, erros } = lerConfigDosPlanos(req.body?.config);
  if (erros.length) { res.status(400).json({ error: `Confira: ${erros[0]}`, erros }); return; }
  try {
    const antes = await configDosPlanos();
    const tabelaAntes = tabelaEmVigor();
    await gravarConfigDosPlanos(config, req.user?.name ?? "Master Admin");
    esquecerMatriz();
    esquecerSobMedida();
    await auditar(req, "PLANOS_CONFIG", resumoDaConfig(antes, config) || "Configuração dos planos regravada sem mudança.");
    // melhorias-101: mudou preço, a tabela de antes vai para a lista, e quem assina por ela passa ao preço
    // novo na próxima cobrança (em segundo plano; a varredura da cobrança repete o que não passar agora).
    const precosMudaram = !mesmaTabela(tabelaAntes, tabelaEmVigor());
    if (precosMudaram) {
      await guardarTabelaAnterior(tabelaAntes, req.user?.name ?? "Master Admin");
      void passarAosPrecosDeAgora().catch((err) => req.log?.warn?.({ msg: (err as Error)?.message }, "[planos] a troca de preço não passou agora — a varredura da cobrança tenta de novo"));
    }
    res.json({ gravado: true, config, precos_mudaram: precosMudaram });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] gravação da configuração");
    res.status(500).json({ error: "Não consegui gravar a configuração dos planos." });
  }
});

/** "Pro · vendedores: 15 → 20; preço avulso de Dashboard: R$ 19 → R$ 25" — para a auditoria. */
function resumoDaConfig(a: ConfigDosPlanos, b: ConfigDosPlanos): string {
  const partes: string[] = [];
  const v = (x: number | null) => (x === null ? "ilimitado" : String(x));
  for (const p of PLANOS) {
    for (const k of ["vendedores", "reunioes", "propostas"] as const) if (a.cotas[p][k] !== b.cotas[p][k]) partes.push(`${NOME_PLANO[p]} · ${k}: ${v(a.cotas[p][k])} → ${v(b.cotas[p][k])}`);
    if (a.planos[p].para !== b.planos[p].para || a.planos[p].extras.join("|") !== b.planos[p].extras.join("|")) partes.push(`${NOME_PLANO[p]} · textos do card`);
  }
  for (const r of Object.keys(RECURSOS) as Recurso[]) if (a.textos[r] !== b.textos[r]) partes.push(`texto de ${RECURSOS[r].nome}`);
  for (const k of new Set([...Object.keys(a.precos), ...Object.keys(b.precos)])) {
    if (a.precos[k] !== b.precos[k]) partes.push(`avulso ${MODULOS_PADRAO[k]?.nome ?? k}: ${a.precos[k] ?? "—"} → ${b.precos[k] ?? "—"}`);
  }
  for (const p of PLANOS_PAGOS) if (a.precosDosPlanos.mensal[p] !== b.precosDosPlanos.mensal[p]) partes.push(`${p === "personalizado" ? "base do Personalizado" : `preço do ${NOME_DO_PLANO[p]}`}: R$ ${a.precosDosPlanos.mensal[p]} → R$ ${b.precosDosPlanos.mensal[p]}`);
  if (a.precosDosPlanos.avulso !== b.precosDosPlanos.avulso) partes.push(`vendedor a mais: R$ ${a.precosDosPlanos.avulso} → R$ ${b.precosDosPlanos.avulso}`);
  if (a.precosDosPlanos.mesesAnual !== b.precosDosPlanos.mesesAnual) partes.push(`anual: ${a.precosDosPlanos.mesesAnual} → ${b.precosDosPlanos.mesesAnual} meses pagos`);
  if (a.precosDosPlanos.enterprise !== b.precosDosPlanos.enterprise) partes.push(`Enterprise a partir de: R$ ${a.precosDosPlanos.enterprise} → R$ ${b.precosDosPlanos.enterprise}`);
  if (a.popular !== b.popular) partes.push(`Mais popular: ${a.popular ?? "nenhum"} → ${b.popular ?? "nenhum"}`);
  if (a.enterprise.para !== b.enterprise.para || a.enterprise.extras.join("|") !== b.enterprise.extras.join("|")) partes.push("textos do Enterprise");
  return partes.join("; ").slice(0, 1500);
}

async function empresaPeloId(req: Request, res: Response): Promise<{ id: number; nome: string } | null> {
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return null; }
  const [empresa] = await db
    .select({ id: companiesTable.id, nome: companiesTable.nome })
    .from(companiesTable)
    .where(eq(companiesTable.id, id))
    .limit(1);
  if (!empresa) { res.status(404).json({ error: "Empresa não encontrada." }); return null; }
  return empresa;
}

// GET — o histórico da empresa: o que ela já testou, quando, e como acabou.
router.get("/admin/planos/empresas/:id/testes", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const empresa = await empresaPeloId(req, res);
    if (!empresa) return;

    const hist = await historicoDeTestes(empresa.id);
    const ids = [...new Set(hist.map((h) => h.concedidoPor).filter((v): v is number => v != null))];
    const pessoas = ids.length
      ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, ids))
      : [];
    const nomeDe = new Map(pessoas.map((p) => [p.id, p.name]));

    const agora = new Date();
    res.json({
      empresa,
      contratado: await planoContratado(empresa.id),
      testes: hist.map((h) => {
        const t = { plano: h.plano as PlanoChave, expiraEm: h.expiraEm, encerradoEm: h.encerradoEm };
        const situacao = situacaoDoTeste(t, agora);
        return {
          id: h.id,
          plano: h.plano,
          plano_nome: NOME_PLANO[h.plano as Plano] ?? h.plano,
          criado_em: h.criadoEm,
          expira_em: h.expiraEm,
          encerrado_em: h.encerradoEm,
          situacao,
          dias_restantes: situacao === "ativo" ? diasRestantes(t, agora) : 0,
          concedido_por: h.concedidoPor != null ? (nomeDe.get(h.concedidoPor) ?? null) : null,
          obs: h.obs,
        };
      }),
    });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] histórico de testes");
    res.status(500).json({ error: "Não consegui ler o histórico de testes." });
  }
});

// POST — concede. Corpo: { plano: "standard" | "pro", dias: 1..365, obs? }
router.post("/admin/planos/empresas/:id/testes", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const empresa = await empresaPeloId(req, res);
    if (!empresa) return;

    const plano = String(req.body?.plano ?? "");
    if (!(PLANOS as string[]).includes(plano) || plano === "free") {
      const pagos = PLANOS.filter((p) => p !== "free").map((p) => NOME_PLANO[p]).join(" ou ");
      res.status(400).json({ error: `Escolha o plano do teste: ${pagos}.` });
      return;
    }
    const nomePlano = NOME_PLANO[plano as Plano];

    // Inteiro, e recusado — não arredondado — quando não é: "7,5 dias" na
    // tela e 7 no banco seria a data da tela mentindo para quem concedeu.
    const dias = Number(req.body?.dias);
    if (!Number.isInteger(dias) || dias < 1 || dias > MAX_DIAS_DE_TESTE) {
      res.status(400).json({ error: `Prazo inválido: de 1 a ${MAX_DIAS_DE_TESTE} dias.` });
      return;
    }

    // Teste só sobe. Conceder o Standard a quem paga o Pro não muda nada, e
    // gravar a linha deixaria no histórico uma "cortesia" que nunca existiu.
    const contratado = await planoContratado(empresa.id);
    if (planoAtende(contratado, plano as Plano)) {
      res.status(400).json({
        error: `${empresa.nome} já tem o plano ${NOME_PLANO[contratado]} contratado — um teste do ${nomePlano} não mudaria nada.`,
      });
      return;
    }

    // Um teste do mesmo plano por vez. Dois correndo juntos não quebram nada
    // (vale o que dura mais), mas deixam o histórico ilegível — e mudar o
    // prazo tem um caminho claro: encerrar este e conceder outro.
    const mesmo = (await testesAtivos(empresa.id)).find((t) => t.plano === plano);
    if (mesmo) {
      res.status(409).json({
        error: `${empresa.nome} já tem um teste do ${nomePlano} valendo até ${dataBR(mesmo.expiraEm)}. Para mudar o prazo, encerre esse e conceda outro.`,
      });
      return;
    }

    const obs = typeof req.body?.obs === "string" ? req.body.obs.trim() : undefined;
    const r = await concederTeste({ dono: empresa.id, plano, dias, porQuem: req.user!.userId, obs });
    if (!r) {
      res.status(400).json({ error: "Pedido de teste inválido — nada foi gravado." });
      return;
    }

    await auditar(req, "PLANO_TESTE_CONCEDIDO",
      `${nomePlano} por ${dias} ${dias === 1 ? "dia" : "dias"} para ${empresa.nome} (#${empresa.id}), até ${dataBR(r.expiraEm)}`, empresa.id);
    req.log?.info?.({ admin: req.user!.userId, empresa: empresa.id, plano, dias }, "[planos] teste concedido");
    res.status(201).json({ ok: true, plano, expira_em: r.expiraEm });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] concessão de teste");
    res.status(500).json({ error: "Não consegui conceder o teste." });
  }
});

// POST — encerra antes do prazo.
router.post("/admin/planos/empresas/:id/testes/:teste/encerrar", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const empresa = await empresaPeloId(req, res);
    if (!empresa) return;
    const teste = idValido(req.params.teste);
    if (!teste) { res.status(400).json({ error: "Teste inválido." }); return; }

    // O id da empresa vai junto para o banco: com o id de um teste de OUTRA
    // empresa, nada é encerrado.
    if (!(await encerrarTeste(teste, empresa.id))) {
      res.status(404).json({ error: "Esse teste não está valendo — já foi encerrado ou já acabou." });
      return;
    }

    await auditar(req, "PLANO_TESTE_ENCERRADO", `Teste #${teste} de ${empresa.nome} (#${empresa.id}) encerrado antes do prazo`, empresa.id);
    req.log?.info?.({ admin: req.user!.userId, empresa: empresa.id, teste }, "[planos] teste encerrado");
    res.json({ ok: true });
  } catch (err) {
    req.log?.error?.({ err }, "[planos] encerramento de teste");
    res.status(500).json({ error: "Não consegui encerrar o teste." });
  }
});

// ── Fazer o teste virar cliente (venda de licenças, item 2) ──────────────────
// Quem está testando, o que já fez, há quantos dias não entra e as dicas que
// recebeu — para você (ou um vendedor) ligar para quem travou.
router.get("/admin/testes/ativacao", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const [testes, conta, remetente, demonstracoes, apresentacao] = await Promise.all([
      ativacaoDosTestes(), contaDaPlataforma().catch(() => null),
      // De qualquer processo: só o dono tem a conexão na mão (lib/remetente-visto.ts).
      remetenteVistoDaqui().catch(() => null),
      // A demonstração sem cadastro: quantas abriram, mexeram e viraram cadastro (7 dias).
      resumoDaSemana().catch(() => null),
      // A apresentação ao vivo que está valendo (melhorias-45), sem o token.
      apresentacaoAtual().catch(() => null),
    ]);
    res.json({ testes, canais: { email: !!conta, whatsapp: remetente !== null }, demonstracoes, apresentacao: paraOPainel(apresentacao) });
  } catch (err) {
    req.log?.error?.({ err }, "[testes] ativação");
    res.status(500).json({ error: "Não consegui ler os testes." });
  }
});

// ── A apresentação ao vivo (melhorias-45) ────────────────────────────────────
// Por algumas horas, quem entra por joeapp.com.br/apresentacao não esbarra no
// teto de demonstrações por rede: o público inteiro testa junto, no mesmo Wi-Fi.
// O token não sai daqui (o link curto é que leva a ele).
function paraOPainel(a: Apresentacao | null) {
  return a ? { link: "/apresentacao", criada_em: a.criadaEm, expira_em: a.expiraEm, maximo: a.maximo, usados: a.usados, lotada: a.usados >= a.maximo } : null;
}
const horaBR = (d: Date) => d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

router.post("/admin/demonstracao/apresentacao", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const lido = lerApresentacao(req.body);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  try {
    const a = await abrirApresentacao(lido.horas, lido.pessoas, req.user?.name ?? "Admin");
    await auditar(req, "DEMONSTRACAO_APRESENTACAO", `Apresentação aberta: até ${lido.pessoas} pessoas, até as ${horaBR(a.expiraEm)} (${lido.horas} h).`);
    res.status(201).json({ apresentacao: paraOPainel(a) });
  } catch (err) {
    req.log?.error?.({ err }, "[apresentação] abrir");
    res.status(500).json({ error: "Não consegui abrir a apresentação agora." });
  }
});

router.post("/admin/demonstracao/apresentacao/encerrar", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const n = await encerrarApresentacao();
    if (n) await auditar(req, "DEMONSTRACAO_APRESENTACAO", "Apresentação encerrada: o teto de demonstrações por rede volta a valer.");
    res.json({ ok: true, encerradas: n });
  } catch (err) {
    req.log?.error?.({ err }, "[apresentação] encerrar");
    res.status(500).json({ error: "Não consegui encerrar a apresentação agora." });
  }
});

// "Mandar agora": as dicas devidas (a rotina faz isso sozinha de 10 em 10 min).
router.post("/admin/testes/lembretes/rodar", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    res.json(await enviarLembretesDoTeste());
  } catch (err) {
    req.log?.error?.({ err }, "[testes] dicas");
    res.status(500).json({ error: "Não consegui mandar as dicas agora." });
  }
});

// ── melhorias-100: as categorias (ramos) ─────────────────────────────────
// Pedido do dono da plataforma: cada categoria vê só as funcionalidades dela, e quem decide é ele. Aqui: o que
// cada categoria vê (o padrão do código com o que ele gravou por cima) e a categoria de cada empresa. O cadastro
// já entra na categoria do CNAE (routes/auth.ts); a empresa sem categoria vê todas, como as de antes da 99.

async function painelDasCategorias() {
  const [ramos, config, empresas, segmentos] = await Promise.all([
    ramosEmVigor(),
    configDosRamos(),
    db.select({ id: companiesTable.id, nome: companiesTable.nome, ramo: companiesTable.ramo, liberacao: companiesTable.liberacao })
      .from(companiesTable).where(isNull(companiesTable.demonstracaoAte)).orderBy(asc(companiesTable.nome)),
    segmentosGuardados(),
  ]);
  return {
    ramos: ramos.map((r) => {
      const padrao = RAMOS.find((x) => x.codigo === r.codigo)!;
      return {
        codigo: r.codigo, nome: r.nome, icone: r.icone, ve: r.ve, servicos: r.servicos,
        padrao_ve: padrao.ve, padrao_servicos: padrao.servicos, mexido: Boolean(config[r.codigo]),
      };
    }),
    recursos: [
      ...SEMPRE.map((k) => ({ chave: k, nome: RECURSOS[k].nome, sempre: true })),
      ...DA_CATEGORIA.map((k) => ({ chave: k, nome: RECURSOS[k].nome, sempre: false })),
    ],
    // melhorias-104: os segmentos de Serviços criados no botão entram na lista, marcados enquanto não ficam prontos.
    abas: [
      ...ABAS_DE_SERVICOS.map((k) => ({ chave: k as string, nome: NOME_DA_ABA[k] })),
      ...segmentos.map((s) => ({ chave: s.codigo, nome: `Serviços › ${s.nome}${ehPronto(s.codigo) ? "" : " (em construção)"}` })),
    ],
    empresas: empresas.map((e) => ({ id: e.id, nome: e.nome, ramo: ramoDoCodigo(e.ramo)?.codigo ?? null, em_conferencia: e.liberacao === "pendente" })),
  };
}

router.get("/admin/ramos", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    res.json(await painelDasCategorias());
  } catch (err) {
    req.log?.error?.({ err }, "[ramos] leitura do painel");
    res.status(500).json({ error: "Não consegui ler as categorias." });
  }
});

// Corpo: { ramos: { <codigo>: { ve: [...], servicos: [...] } } } — as categorias que vierem são regravadas inteiras;
// "voltar ao padrão" é mandar a categoria com o padrão (ou { padrao: ["<codigo>"] }).
router.put("/admin/ramos", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const corpo = (req.body ?? {}) as { ramos?: unknown; padrao?: unknown };
  const { config: novas, erros } = lerConfigDosRamos(corpo.ramos ?? {}, { extras: await codigosDosSegmentos() });
  if (erros.length) { res.status(400).json({ error: `Confira: ${erros[0]}.`, erros }); return; }
  try {
    const antes = await configDosRamos();
    const config: ConfigDosRamos = { ...antes, ...novas };
    for (const c of Array.isArray(corpo.padrao) ? corpo.padrao : []) delete config[String(c)];
    await gravarConfigDosRamos(config, req.user?.name ?? "Master Admin");
    const nomes = [...Object.keys(novas), ...(Array.isArray(corpo.padrao) ? corpo.padrao.map(String) : [])]
      .map((c) => ramoDoCodigo(c)?.nome).filter(Boolean).join(", ");
    await auditar(req, "CATEGORIAS", `O que cada categoria vê mudou: ${nomes || "nenhuma"}.`);
    res.json({ gravado: true, ...(await painelDasCategorias()) });
  } catch (err) {
    req.log?.error?.({ err }, "[ramos] gravação");
    res.status(500).json({ error: "Não consegui gravar as categorias." });
  }
});

// ── melhorias-104: os segmentos de Serviços ──────────────────────────────
// Pedido do dono da plataforma: a aba Serviços com vários segmentos (a Barbearia, o Delivery que ele ainda vai construir…)
// e um botão para ele criar os novos. O segmento novo nasce em construção: só ele vê, até o módulo ficar pronto e ele
// liberar. Quem vê cada um é a lista de abas de cada categoria — a mesma da tela de Categorias acima.
async function painelDosSegmentos() {
  const [guardados, ramos] = await Promise.all([segmentosGuardados(), ramosEmVigor()]);
  return {
    segmentos: segmentosDaTela(guardados).map((s) => ({ ...s, ramos: categoriasDoSegmento(ramos, s.codigo) })),
    categorias: listaDeRamos(ramos), icones: ICONES_DE_SEGMENTO, max: MAX_SEGMENTOS,
  };
}

/** Grava nas categorias quem vê o segmento (só as que mudam). */
async function gravarCategoriasDoSegmento(codigo: string, escolhidas: string[], porQuem: string): Promise<void> {
  const [config, ramos] = await Promise.all([configDosRamos(), ramosEmVigor()]);
  const nova = configComSegmento(config, ramos, codigo, escolhidas);
  if (JSON.stringify(nova) !== JSON.stringify(config)) await gravarConfigDosRamos(nova, porQuem);
}

/** O segmento criado no botão, ou já respondeu (o que vem com o JOE não muda aqui). */
async function segmentoDoBotao(req: Request, res: Response): Promise<{ guardados: Segmento[]; atual: Segmento } | null> {
  const codigo = String(req.params.codigo ?? "");
  const guardados = await segmentosGuardados();
  const atual = guardados.find((s) => s.codigo === codigo);
  if (atual) return { guardados, atual };
  const fixo = MODULOS_PRONTOS[codigo];
  if (fixo && !guardados.some((s) => s.codigo === codigo)) res.status(400).json({ error: `${fixo.nome} vem com o JOE: quem vê muda em Command Center › Categorias.` });
  else res.status(404).json({ error: "Esse segmento não existe mais." });
  return null;
}

router.get("/admin/servicos/segmentos", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    res.json(await painelDosSegmentos());
  } catch (err) {
    req.log?.error?.({ err }, "[segmentos] leitura");
    res.status(500).json({ error: "Não consegui ler os segmentos." });
  }
});

// Corpo: { nome, icone, descricao, ramos: [<categoria>...] } — nasce em construção (só o Master Admin vê).
router.post("/admin/servicos/segmentos", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const guardados = await segmentosGuardados();
    const lido = lerPedidoDeSegmento(req.body, guardados, null, await ramosEmVigor());
    if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
    const porQuem = req.user?.name ?? "Master Admin";
    const novo: Segmento = {
      codigo: lido.codigo, nome: lido.valor.nome, icone: lido.valor.icone, descricao: lido.valor.descricao,
      liberado: false, criadoEm: new Date().toISOString(), criadoPor: porQuem,
    };
    await gravarSegmentos([...guardados, novo], porQuem);
    await gravarCategoriasDoSegmento(novo.codigo, lido.valor.ramos, porQuem);
    await auditar(req, "SEGMENTOS", `Segmento novo em Serviços: ${novo.nome} (em construção).`);
    res.status(201).json({ codigo: novo.codigo, ...(await painelDosSegmentos()) });
  } catch (err) {
    req.log?.error?.({ err }, "[segmentos] criação");
    res.status(500).json({ error: "Não consegui criar o segmento agora." });
  }
});

// Corpo: o mesmo da criação (o código não muda) e, com o módulo pronto, { liberado: true|false }.
router.put("/admin/servicos/segmentos/:codigo", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const achou = await segmentoDoBotao(req, res);
    if (!achou) return;
    const { guardados, atual } = achou;
    const lido = lerPedidoDeSegmento(req.body, guardados, atual.codigo, await ramosEmVigor());
    if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
    const porQuem = req.user?.name ?? "Master Admin";
    const pediu = (req.body ?? {}).liberado;
    const editado: Segmento = {
      ...atual, nome: lido.valor.nome, icone: lido.valor.icone, descricao: lido.valor.descricao,
      liberado: typeof pediu === "boolean" ? ehPronto(atual.codigo) && pediu : atual.liberado,
    };
    await gravarSegmentos(guardados.map((s) => (s.codigo === atual.codigo ? editado : s)), porQuem);
    await gravarCategoriasDoSegmento(atual.codigo, lido.valor.ramos, porQuem);
    await auditar(req, "SEGMENTOS", `Segmento de Serviços mudou: ${editado.nome}.`);
    res.json({ codigo: atual.codigo, ...(await painelDosSegmentos()) });
  } catch (err) {
    req.log?.error?.({ err }, "[segmentos] edição");
    res.status(500).json({ error: "Não consegui salvar o segmento agora." });
  }
});

// Só o que ainda está em construção se apaga (com o módulo pronto, tira-se das categorias).
router.delete("/admin/servicos/segmentos/:codigo", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  try {
    const achou = await segmentoDoBotao(req, res);
    if (!achou) return;
    const { guardados, atual } = achou;
    if (ehPronto(atual.codigo)) { res.status(409).json({ error: "Esse segmento já tem o módulo pronto: tire das categorias em vez de apagar." }); return; }
    const porQuem = req.user?.name ?? "Master Admin";
    const config = await configDosRamos();
    const sem = configSemSegmento(config, atual.codigo);
    if (JSON.stringify(sem) !== JSON.stringify(config)) await gravarConfigDosRamos(sem, porQuem);
    await gravarSegmentos(guardados.filter((s) => s.codigo !== atual.codigo), porQuem);
    await auditar(req, "SEGMENTOS", `Segmento de Serviços apagado: ${atual.nome}.`);
    res.json(await painelDosSegmentos());
  } catch (err) {
    req.log?.error?.({ err }, "[segmentos] apagar");
    res.status(500).json({ error: "Não consegui apagar o segmento agora." });
  }
});

router.put("/admin/empresas/:id/ramo", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const lido = lerRamo((req.body ?? {}).ramo);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  try {
    const empresa = await empresaPeloId(req, res);
    if (!empresa) return;
    await db.update(companiesTable).set({ ramo: lido.valor }).where(eq(companiesTable.id, empresa.id));
    const nome = ramoDoCodigo(lido.valor)?.nome ?? "todas as funcionalidades";
    await auditar(req, "EMPRESA_CATEGORIA", `“${empresa.nome}” passou para a categoria ${nome}.`, empresa.id);
    res.json({ id: empresa.id, ramo: lido.valor, nome });
  } catch (err) {
    req.log?.error?.({ err }, "[ramos] categoria da empresa");
    res.status(500).json({ error: "Não consegui mudar a categoria agora." });
  }
});

// ── Issue #17: o preço de fundador e a implantação negociada do Personalizado ──
// Só o Master Admin. Quem aprovou e o motivo ficam gravados e na auditoria.
router.get("/admin/planos/empresas/:id/precos-2027", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const [e] = await db.select({ trava: companiesTable.precoTravado, negociada: companiesTable.implantacaoNegociada }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  await matrizDePlanos().catch(() => undefined);
  res.json({ preco_travado: e.trava ?? null, implantacao_negociada: e.negociada ?? null, implantacao_tabela: IMPLANTACAO, escopo_da_trava: ESCOPO_DA_TRAVA });
});

router.put("/admin/planos/empresas/:id/preco-fundador", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  await matrizDePlanos().catch(() => undefined); // o piso do Personalizado em vigor
  const r = lerPrecoTravado(req.body);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  const quem = req.user?.name ?? "Master Admin";
  const trava = { plano: r.plano, mensal: r.mensal, motivo: r.motivo, ate: r.ate, aprovadoPor: quem, em: new Date().toISOString() };
  const [e] = await db.update(companiesTable).set({ precoTravado: trava }).where(eq(companiesTable.id, id)).returning({ nome: companiesTable.nome });
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  await db.insert(auditLogsTable).values({ ownerId: id, operador: quem, evento: "PRECO_FUNDADOR_TRAVADO", plataforma: true, empresaId: id,
    detalhes: `Preço de fundador de ${e.nome}: ${NOME_DO_PLANO_PAGO[r.plano]} a R$ ${r.mensal.toLocaleString("pt-BR")}/mês${r.ate ? ` até ${r.ate}` : ""} (valor ${ESCOPO_DA_TRAVA}). Motivo: ${r.motivo}.` });
  res.json({ preco_travado: trava, escopo: ESCOPO_DA_TRAVA });
});

router.delete("/admin/planos/empresas/:id/preco-fundador", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  await db.update(companiesTable).set({ precoTravado: null }).where(eq(companiesTable.id, id));
  await db.insert(auditLogsTable).values({ ownerId: id, operador: req.user?.name ?? "Master Admin", evento: "PRECO_FUNDADOR_REMOVIDO", plataforma: true, empresaId: id, detalhes: "Preço de fundador removido: vale a tabela." });
  res.json({ preco_travado: null });
});

router.put("/admin/planos/empresas/:id/implantacao", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  await matrizDePlanos().catch(() => undefined);
  const r = lerImplantacaoNegociada(req.body, IMPLANTACAO);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  const quem = req.user?.name ?? "Master Admin";
  const negociada = { valor: r.valor, motivo: r.motivo, aprovadoPor: quem, em: new Date().toISOString() };
  const [e] = await db.update(companiesTable).set({ implantacaoNegociada: negociada }).where(eq(companiesTable.id, id)).returning({ nome: companiesTable.nome });
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  const desconto = Math.round((IMPLANTACAO - r.valor) * 100) / 100;
  await db.insert(auditLogsTable).values({ ownerId: id, operador: quem, evento: "IMPLANTACAO_NEGOCIADA", plataforma: true, empresaId: id,
    detalhes: `Implantação do Personalizado de ${e.nome}: R$ ${r.valor.toLocaleString("pt-BR")} (tabela R$ ${IMPLANTACAO.toLocaleString("pt-BR")}${desconto > 0 ? `, desconto de R$ ${desconto.toLocaleString("pt-BR")} aprovado por ${quem}. Motivo: ${r.motivo}` : ""}).` });
  res.json({ implantacao_negociada: negociada, implantacao_tabela: IMPLANTACAO, desconto });
});

router.delete("/admin/planos/empresas/:id/implantacao", async (req, res): Promise<void> => {
  if (!soAdmin(req, res)) return;
  const id = idValido(req.params.id);
  if (!id) { res.status(400).json({ error: "Empresa inválida." }); return; }
  await db.update(companiesTable).set({ implantacaoNegociada: null }).where(eq(companiesTable.id, id));
  await db.insert(auditLogsTable).values({ ownerId: id, operador: req.user?.name ?? "Master Admin", evento: "IMPLANTACAO_NEGOCIADA_REMOVIDA", plataforma: true, empresaId: id, detalhes: "Implantação negociada removida: vale o valor de tabela." });
  res.json({ implantacao_negociada: null });
});

export default router;
