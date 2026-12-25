import { test } from "node:test";
import assert from "node:assert/strict";
import {
  estadoDaCota, projecaoDoMes, estadoDoBatimento, haQuantoTempo, MODULOS_PAUSAVEIS, CHAVES_DE_PAUSA, ehChaveDePausa,
  moduloPausadoDoCaminho, gravidadeDoEvento, metricasDeReceita, percentualDeCpu, limiteDoCgroup, nucleosDoCgroup, percentil,
  tokensDoGemini, tokensDaOpenAi, tokensDaAnthropic, limparErro, confirmacaoDoNome, APAGAR_POR, NAO_SAO_DE_EMPRESA,
  restanteDaElevacao, ELEVACAO_MINUTOS, ehChaveGuardada, valorDeChave, VARIAVEIS_DO_SERVIDOR, ehProvedorDeIa, PROVEDORES_DE_IA,
  NOME_DO_PROVEDOR_DE_IA, cotaDigitada, diaBr, mesBr, servicosDaTela, resumoDosServicos, comAtencao, SEM_EMAIL_DA_PLATAFORMA,
  numeroDoAlerta, numeroFormatado, emailDoAlerta, escolherRemetenteDoAlerta, estadoDoAlerta,
  type AssinaturaParaMetricas, type BatimentoParaTela, type FatosDaInfra,
} from "./command-center-regras.ts";

const MIN = 60_000;

test("cota de IA: amarelo a partir de 80%, vermelho a partir de 100%; sem cota, só o consumo", () => {
  assert.deepEqual(estadoDaCota(0, 1_000_000), { pct: 0, estado: "ok" });
  assert.deepEqual(estadoDaCota(799_999, 1_000_000), { pct: 80, estado: "atencao" }, "79,9999% arredonda para 80,0 — e já é amarelo");
  assert.deepEqual(estadoDaCota(790_000, 1_000_000), { pct: 79, estado: "ok" });
  assert.deepEqual(estadoDaCota(800_000, 1_000_000), { pct: 80, estado: "atencao" });
  assert.deepEqual(estadoDaCota(1_000_000, 1_000_000), { pct: 100, estado: "critico" });
  assert.deepEqual(estadoDaCota(2_500_000, 1_000_000), { pct: 250, estado: "critico" }, "estourada continua mostrando quanto");
  assert.deepEqual(estadoDaCota(5, null), { pct: null, estado: "sem_cota" });
  assert.deepEqual(estadoDaCota(5, 0), { pct: null, estado: "sem_cota" });
  assert.deepEqual(estadoDaCota(5, -10), { pct: null, estado: "sem_cota" });
  assert.deepEqual(estadoDaCota(5, Number.NaN), { pct: null, estado: "sem_cota" });
  assert.deepEqual(estadoDaCota(-5, 100), { pct: 0, estado: "ok" }, "consumo negativo (nunca deveria) não vira percentual negativo");
});

test("projeção do mês: no ritmo de até agora, pelo calendário de Brasília", () => {
  // 10/10 às 12h de Brasília: passaram 9,5 dias de 31 → 1.000 vira ~3.263.
  const agora = new Date("2026-10-10T15:00:00Z");
  assert.equal(projecaoDoMes(1000, agora), Math.round(1000 * (31 * 24) / (9 * 24 + 12)));
  // 01/10 às 00:30 de Brasília (03:30 UTC): ainda conta pelo menos 1 hora, sem dividir por quase zero.
  assert.equal(projecaoDoMes(10, new Date("2026-10-01T03:30:00Z")), 10 * 31 * 24);
  // 30/09 às 23h de Brasília (02:00 UTC de 01/10) ainda é setembro: o mês está quase no fim.
  assert.equal(projecaoDoMes(3000, new Date("2026-10-01T02:00:00Z")), Math.round(3000 * (30 * 24) / (29 * 24 + 23)));
  assert.equal(projecaoDoMes(0, agora), 0);
});

test("batimento de serviço periódico: em dia, atrasado, parado; logo depois do boot, aguardando", () => {
  const boot = 1_000_000_000_000, i = MIN; // agendador de 1 em 1 minuto
  const est = (ultimoOk: number | null, agora: number, ultimaFalha: number | null = null) => estadoDoBatimento({ ultimoOk, ultimaFalha, intervaloMs: i, bootEm: boot, agora });
  assert.equal(est(null, boot + 30_000), "aguardando", "acabou de subir e o agendador ainda não rodou");
  assert.equal(est(null, boot + 150_000), "aguardando", "até 2,5 intervalos sem rodar ainda é espera");
  assert.equal(est(null, boot + 151_000), "falha", "passou de 2,5 intervalos sem nunca rodar: parado");
  assert.equal(est(boot + 60_000, boot + 60_000 + 150_000), "ok");
  assert.equal(est(boot + 60_000, boot + 60_000 + 151_000), "atencao", "atrasou");
  assert.equal(est(boot + 60_000, boot + 60_000 + 300_000), "atencao");
  assert.equal(est(boot + 60_000, boot + 60_000 + 301_000), "falha", "mais de 5 intervalos: parado");
  assert.equal(est(boot + 60_000, boot + 70_000, boot + 65_000), "falha", "a última rodada falhou: vermelho na hora");
  assert.equal(est(boot + 66_000, boot + 70_000, boot + 65_000), "ok", "falhou e depois voltou: em dia");
});

test("batimento de serviço por evento (e-mail, mensagem recebida): vale o último resultado", () => {
  const boot = 1_000_000_000_000;
  const est = (ultimoOk: number | null, ultimaFalha: number | null) => estadoDoBatimento({ ultimoOk, ultimaFalha, bootEm: boot, agora: boot + 30 * 24 * 60 * MIN });
  assert.equal(est(null, null), "aguardando", "nunca usado não é falha");
  assert.equal(est(boot + 1000, null), "ok", "um e-mail há 30 dias continua ok — não mandar e-mail não é defeito");
  assert.equal(est(boot + 1000, boot + 2000), "falha");
  assert.equal(est(boot + 3000, boot + 2000), "ok");
  assert.equal(est(null, boot + 2000), "falha");
});

test("há quanto tempo", () => {
  const agora = Date.parse("2026-10-10T15:00:00Z");
  assert.equal(haQuantoTempo(null, agora), "nunca");
  assert.equal(haQuantoTempo(agora - 20_000, agora), "agora há pouco");
  assert.equal(haQuantoTempo(agora - 3 * MIN, agora), "há 3 min");
  assert.equal(haQuantoTempo(agora - 59 * MIN, agora), "há 59 min");
  assert.equal(haQuantoTempo(agora - 125 * MIN, agora), "há 2 h");
  assert.equal(haQuantoTempo(agora - 47 * 60 * MIN, agora), "há 47 h");
  assert.equal(haQuantoTempo(Date.parse("2026-10-01T02:00:00Z"), agora), "em 30/09", "a data é a de Brasília");
});

test("interruptores: cada módulo tem nome, descrição e rotas; as chaves são só as conhecidas", () => {
  assert.ok(CHAVES_DE_PAUSA.length >= 7);
  for (const k of CHAVES_DE_PAUSA) {
    const m = MODULOS_PAUSAVEIS[k];
    assert.ok(m.nome && m.descricao.length > 20, k);
    assert.ok(m.rotas.length > 0 && m.rotas.every((r) => r.startsWith("/")), k);
  }
  assert.ok(ehChaveDePausa("copilot"));
  assert.ok(!ehChaveDePausa("toString"), "nada herdado do Object vira chave");
  assert.ok(!ehChaveDePausa("__proto__"));
  assert.ok(!ehChaveDePausa(""));
  assert.ok(!ehChaveDePausa(42));
});

test("interruptores: que módulo pausado um caminho usa", () => {
  const p = (...k: string[]) => new Set(k);
  assert.equal(moduloPausadoDoCaminho("/copilot/analyze", p()), null, "nada pausado: nada bloqueia");
  assert.equal(moduloPausadoDoCaminho("/copilot/analyze", p("copilot")), "copilot");
  assert.equal(moduloPausadoDoCaminho("/copilot", p("copilot")), "copilot");
  assert.equal(moduloPausadoDoCaminho("/copilot/", p("copilot")), "copilot", "barra no fim não escapa");
  assert.equal(moduloPausadoDoCaminho("/copilot?x=1", p("copilot")), "copilot", "query não escapa");
  assert.equal(moduloPausadoDoCaminho("/copilotx", p("copilot")), null, "prefixo é por segmento, não por letra");
  assert.equal(moduloPausadoDoCaminho("/copilot/vivo/turno", p("copilot_vivo")), "copilot_vivo");
  assert.equal(moduloPausadoDoCaminho("/copilot/analyze", p("copilot_vivo")), null, "pausar só o ao vivo não para o Copilot depois da chamada");
  assert.equal(moduloPausadoDoCaminho("/funil/leads/42/copiloto", p("funil_ia")), "funil_ia", ":id casa qualquer segmento");
  assert.equal(moduloPausadoDoCaminho("/funil/leads//copiloto", p("funil_ia")), null, "segmento vazio não é um id");
  assert.equal(moduloPausadoDoCaminho("/funil/leads/42", p("funil_ia")), null, "ver o lead continua");
  assert.equal(moduloPausadoDoCaminho("/b2b/disparo", p("whatsapp_envio")), "whatsapp_envio");
  assert.equal(moduloPausadoDoCaminho("/b2b/disparo", p("ia_analises", "whatsapp_envio")), "ia_analises", "o primeiro que casar responde");
  assert.equal(moduloPausadoDoCaminho("/whatsapp/chats", p("whatsapp_envio")), null, "ler as conversas continua");
  assert.equal(moduloPausadoDoCaminho("/whatsapp/chats/send", p("whatsapp_envio")), "whatsapp_envio");
  assert.equal(moduloPausadoDoCaminho("/commissions/dispatch", p("email_envio")), "email_envio");
  assert.equal(moduloPausadoDoCaminho("/commissions/closing", p("email_envio")), null, "ver o fechamento continua");
  assert.equal(moduloPausadoDoCaminho("/admin/pausas", p(...CHAVES_DE_PAUSA)), null, "o Command Center nunca se tranca para fora");
  assert.equal(moduloPausadoDoCaminho("/me", p(...CHAVES_DE_PAUSA)), null);
});

test("gravidade dos eventos da auditoria", () => {
  assert.equal(gravidadeDoEvento("EMPRESA_APAGADA"), "critico");
  assert.equal(gravidadeDoEvento("WIPE_DATA"), "critico");
  assert.equal(gravidadeDoEvento("LEAD_EXCLUIDO"), "critico");
  assert.equal(gravidadeDoEvento("USUARIO_REMOVIDO"), "critico");
  assert.equal(gravidadeDoEvento("COBRANCA_FALHOU"), "alerta");
  assert.equal(gravidadeDoEvento("PAGAMENTO_ATRASADO"), "alerta");
  assert.equal(gravidadeDoEvento("LIMITE_DE_PLANO"), "alerta");
  assert.equal(gravidadeDoEvento("LOGIN_BLOQUEADO"), "alerta", "bloqueio pesa mais que login");
  assert.equal(gravidadeDoEvento("SUDO_CONFIRMADO"), "seguranca");
  assert.equal(gravidadeDoEvento("CHAVE_ALTERADA"), "seguranca");
  assert.equal(gravidadeDoEvento("PAUSA_LIGADA"), "seguranca");
  assert.equal(gravidadeDoEvento("PLANO_MANUAL"), "seguranca");
  assert.equal(gravidadeDoEvento("login"), "seguranca", "não depende de maiúsculas");
  assert.equal(gravidadeDoEvento("VENDA_CRIADA"), "info");
  assert.equal(gravidadeDoEvento(""), "info");
  assert.equal(gravidadeDoEvento(undefined as unknown as string), "info");
});

test("receita: MRR só das ativas; atrasadas são 'em risco'; pendente e cancelada não contam", () => {
  const agora = new Date("2026-10-10T15:00:00Z");
  const a = (empresaId: number, status: string, valor: number, criado = "2026-01-01", pago: string | null = "2026-09-05", atualizado = "2026-09-05"): AssinaturaParaMetricas =>
    ({ empresaId, status, valor, criadoEm: new Date(criado), atualizadoEm: new Date(atualizado), ultimoPagamentoEm: pago ? new Date(pago) : null });
  const m = metricasDeReceita([
    a(1, "ativa", 297), a(2, "ativa", 597), a(3, "atrasada", 297), a(4, "pendente", 997, "2026-10-08", null), a(5, "cancelada", 297, "2026-01-01", "2026-08-05", "2026-08-20"),
  ], agora);
  assert.equal(m.mrr, 894);
  assert.equal(m.emRisco, 297);
  assert.equal(m.pagantes, 3);
  assert.equal(m.atrasadas, 1);
  assert.equal(m.arpa, 397, "(297 + 597 + 297) ÷ 3");
});

test("receita: churn do mês é de quem já tinha pago e estava viva no início do mês", () => {
  const agora = new Date("2026-10-10T15:00:00Z"); // outubro (Brasília) começa 2026-10-01T03:00Z
  const a = (empresaId: number, status: string, criado: string, pago: string | null, atualizado: string): AssinaturaParaMetricas =>
    ({ empresaId, status, valor: 300, criadoEm: new Date(criado), atualizadoEm: new Date(atualizado), ultimoPagamentoEm: pago ? new Date(pago) : null });
  const lista = [
    a(1, "ativa", "2026-01-01", "2026-09-05", "2026-09-05"),
    a(2, "ativa", "2026-01-01", "2026-09-05", "2026-09-05"),
    a(3, "ativa", "2026-01-01", "2026-09-05", "2026-09-05"),
    a(4, "cancelada", "2026-01-01", "2026-09-05", "2026-10-05T12:00:00Z"), // pagou e cancelou em outubro: churn
    a(5, "cancelada", "2026-09-20", null, "2026-10-03T12:00:00Z"), // nunca pagou: venda que não fechou, não é churn
    a(6, "cancelada", "2026-01-01", "2026-08-05", "2026-09-15T12:00:00Z"), // cancelou em setembro: não é deste mês
    a(7, "ativa", "2026-10-02T12:00:00Z", "2026-10-02T12:00:00Z", "2026-10-02T12:00:00Z"), // nova em outubro: fora da base
    a(8, "cancelada", "2026-01-01", "2026-09-05", "2026-10-01T02:30:00Z"), // 30/09 23h30 Brasília: setembro
  ];
  const m = metricasDeReceita(lista, agora);
  assert.equal(m.pagantesNoInicioDoMes, 4, "1, 2, 3 e 4 (a 8 cancelou antes de outubro começar em Brasília)");
  assert.equal(m.canceladasNoMes, 1);
  assert.equal(m.churnMes, 25);
  // 3 meses (ago, set, out): ago base {1,2,3,4,6,8} pagas antes de 01/08? Pagaram em 09/05 e 08/05 → nenhuma pagou antes de agosto.
  //   set: base = pagas antes de 01/09 e vivas → só a 6 (paga 05/08) → cancelou em setembro: 1/1.
  //   out: 1/4. Média ponderada = 2/5 = 40%/mês.
  assert.equal(m.churnMedio3m, 40);
  assert.equal(m.ltv, Math.round((m.arpa / 0.4) * 100) / 100);
});

test("receita: quem paga todo mês continua na base do churn mesmo tendo pago neste mês", () => {
  const agora = new Date("2026-10-10T15:00:00Z");
  const a = (empresaId: number, status: string, primeiro: string, ultimo: string, atualizado: string): AssinaturaParaMetricas =>
    ({ empresaId, status, valor: 500, criadoEm: new Date("2026-02-01"), atualizadoEm: new Date(atualizado), ultimoPagamentoEm: new Date(ultimo), primeiroPagamentoEm: new Date(primeiro) });
  const m = metricasDeReceita([
    a(1, "ativa", "2026-02-05", "2026-10-05", "2026-10-05"), // pagou outubro também: segue na base
    a(2, "ativa", "2026-02-05", "2026-10-06", "2026-10-06"),
    a(3, "cancelada", "2026-02-05", "2026-09-05", "2026-10-07"),
    a(4, "ativa", "2026-02-05", "2026-09-05", "2026-09-05"),
  ], agora);
  assert.equal(m.pagantesNoInicioDoMes, 4);
  assert.equal(m.churnMes, 25);
  // Agosto e setembro: as 4 já pagavam, ninguém cancelou → 1 cancelamento em 12 meses-conta.
  assert.equal(m.churnMedio3m, Math.round((1 / 12) * 1000) / 10);
});

test("receita: sem cancelamento nenhum, churn 0% e LTV sem número (não é infinito)", () => {
  const agora = new Date("2026-10-10T15:00:00Z");
  const m = metricasDeReceita([
    { empresaId: 1, status: "ativa", valor: 297, criadoEm: new Date("2026-01-01"), atualizadoEm: new Date("2026-09-05"), ultimoPagamentoEm: new Date("2026-09-05") },
  ], agora);
  assert.equal(m.churnMes, 0);
  assert.equal(m.ltv, null);
  const vazio = metricasDeReceita([], agora);
  assert.deepEqual([vazio.mrr, vazio.pagantes, vazio.arpa, vazio.churnMes, vazio.ltv], [0, 0, 0, null, null]);
});

test("a máquina: CPU em % dos núcleos, limites do cgroup e percentil", () => {
  assert.equal(percentualDeCpu(500_000, 1000, 1), 50, "0,5 s de CPU em 1 s, num núcleo");
  assert.equal(percentualDeCpu(500_000, 1000, 2), 25);
  assert.equal(percentualDeCpu(5_000_000, 1000, 1), 100, "nunca passa de 100%");
  assert.equal(percentualDeCpu(100, 0, 1), 0);
  assert.equal(percentualDeCpu(100, 1000, 0), 0);
  assert.equal(limiteDoCgroup("max"), null);
  assert.equal(limiteDoCgroup("1073741824\n"), 1073741824);
  assert.equal(limiteDoCgroup("9223372036854771712"), null, "cgroup v1 sem limite");
  assert.equal(limiteDoCgroup(""), null);
  assert.equal(limiteDoCgroup(null), null);
  assert.equal(limiteDoCgroup("abc"), null);
  assert.equal(nucleosDoCgroup("150000 100000"), 1.5);
  assert.equal(nucleosDoCgroup("max 100000"), null);
  assert.equal(nucleosDoCgroup(""), null);
  assert.equal(percentil([], 95), null);
  assert.equal(percentil([5], 95), 5);
  assert.equal(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(percentil([10, 1, 9, 2, 8, 3, 7, 4, 6, 5], 50), 5);
  assert.equal(percentil(Array.from({ length: 100 }, (_, i) => i + 1), 95), 95);
});

test("tokens: cada provedor vira entrada e saída (o pensamento do Gemini é saída)", () => {
  assert.deepEqual(tokensDoGemini({ promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 500, totalTokenCount: 2000 }), { entrada: 1200, saida: 800 });
  assert.deepEqual(tokensDoGemini({ promptTokenCount: 10, toolUsePromptTokenCount: 5 }), { entrada: 15, saida: 0 });
  assert.deepEqual(tokensDoGemini(undefined), { entrada: 0, saida: 0 });
  assert.deepEqual(tokensDoGemini({ promptTokenCount: "abc", candidatesTokenCount: -4 }), { entrada: 0, saida: 0 }, "número estragado conta zero");
  assert.deepEqual(tokensDaOpenAi({ prompt_tokens: 50, completion_tokens: 7, total_tokens: 57 }), { entrada: 50, saida: 7 });
  assert.deepEqual(tokensDaOpenAi(null), { entrada: 0, saida: 0 });
  assert.deepEqual(tokensDaAnthropic({ input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 400 }), { entrada: 530, saida: 20 });
});

test("o erro que vai para a tela: uma linha, sem chave, sem token, sem senha de banco", () => {
  assert.equal(limparErro(new Error("HTTP 400 https://x/v1/models?key=AIzaSyA1234567890abcdefghijk bad")), "HTTP 400 https://x/v1/models?key=… bad");
  assert.ok(!limparErro("Bearer sk-proj-abcdefghijklmnop1234567890 recusado").includes("abcdefgh"));
  assert.ok(!limparErro("falhou: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc").includes("eyJ"));
  assert.ok(!limparErro("connect postgresql://postgres:Senha123@db.x.supabase.co:5432/postgres").includes("Senha123"));
  assert.equal(limparErro("token 0123456789abcdef0123456789abcdef0123 vazou"), "token … vazou", "sequência longa com cara de chave some");
  assert.equal(limparErro("linha 1\n  linha 2"), "linha 1 linha 2");
  assert.equal(limparErro("x".repeat(10) + " " + "palavra ".repeat(60), 40).length, 40);
  assert.equal(limparErro(""), "erro sem mensagem");
  assert.equal(limparErro(undefined), "erro sem mensagem");
});

test("apagar empresa: o nome confere sem diferença de maiúsculas e espaços", () => {
  assert.ok(confirmacaoDoNome("acme teste", "Acme Teste"));
  assert.ok(confirmacaoDoNome("  Acme   Teste ", "Acme Teste"));
  assert.ok(!confirmacaoDoNome("Acme", "Acme Teste"));
  assert.ok(!confirmacaoDoNome("", ""));
  assert.ok(!confirmacaoDoNome(undefined, "Acme"));
  // Cada tabela aparece uma vez só no plano de apagar.
  const todas = [...Object.values(APAGAR_POR).flat(), ...NAO_SAO_DE_EMPRESA];
  assert.equal(new Set(todas).size, todas.length, "tabela repetida no plano");
  assert.equal(APAGAR_POR.company_id.at(-1), "users", "os usuários saem por último (as sessões e a verificação deles antes)");
});

test("reautenticação: quanto falta", () => {
  const agora = 1_000_000;
  assert.equal(restanteDaElevacao(null, agora), 0);
  assert.equal(restanteDaElevacao(new Date(agora - 1), agora), 0);
  assert.equal(restanteDaElevacao(new Date(agora + 90_000), agora), 90_000);
  assert.equal(restanteDaElevacao(agora + 5, agora), 5);
  assert.equal(ELEVACAO_MINUTOS, 5);
});

test("chaves guardadas: nomes conhecidos e valores aceitáveis", () => {
  assert.ok(ehChaveGuardada("gemini_key"));
  assert.ok(ehChaveGuardada("email_pass"));
  assert.ok(!ehChaveGuardada("constructor"));
  assert.ok(!ehChaveGuardada("password"));
  assert.deepEqual(valorDeChave("  AIzaSyABC  "), { ok: true, valor: "AIzaSyABC" });
  assert.deepEqual(valorDeChave(""), { ok: true, valor: null }, "vazio remove");
  assert.deepEqual(valorDeChave(null), { ok: true, valor: null });
  assert.equal(valorDeChave("AIza SyABC").ok, false, "espaço no meio: colou errado");
  assert.equal(valorDeChave("a\nb").ok, false);
  assert.equal(valorDeChave("••••••••").ok, false, "a máscara nunca vira a chave");
  assert.equal(valorDeChave("x".repeat(501)).ok, false);
  assert.equal(valorDeChave(123).ok, false);
  for (const v of VARIAVEIS_DO_SERVIDOR) assert.ok(/^[A-Z][A-Z0-9_]+$/.test(v.nome) && v.falta.length > 5, v.nome);
});

test("provedores e cotas de IA", () => {
  assert.ok(ehProvedorDeIa("gemini") && ehProvedorDeIa("anthropic"));
  assert.ok(!ehProvedorDeIa("claude") && !ehProvedorDeIa("toString"));
  for (const p of PROVEDORES_DE_IA) assert.ok(NOME_DO_PROVEDOR_DE_IA[p]);
  assert.deepEqual(cotaDigitada("50.000.000"), { ok: true, cota: 50_000_000 });
  assert.deepEqual(cotaDigitada(""), { ok: true, cota: null });
  assert.deepEqual(cotaDigitada(0), { ok: true, cota: null }, "zero = sem cota");
  assert.equal(cotaDigitada("-3").ok, false);
  assert.equal(cotaDigitada("muito").ok, false);
});

test("o calendário de Brasília", () => {
  assert.equal(diaBr(new Date("2026-10-01T02:59:00Z")), "2026-09-30");
  assert.equal(diaBr(new Date("2026-10-01T03:00:00Z")), "2026-10-01");
  assert.equal(mesBr(Date.parse("2026-10-01T02:00:00Z")), "2026-09");
});

// ── "Status dos serviços" ───────────────────────────────────────────────────
const batimento = (chave: string, grupo: "servico" | "rotina", estado: BatimentoParaTela["estado"], extra: Partial<BatimentoParaTela> = {}): BatimentoParaTela => ({
  chave, nome: chave, grupo, descricao: `o que ${chave} faz.`, estado, ultimoErro: null, quando: "há 1 min", okNasUltimas24h: 0, falhasNasUltimas24h: 0, ...extra,
});
const BATIMENTOS: BatimentoParaTela[] = [
  batimento("whatsapp_envio", "servico", "aguardando"), batimento("whatsapp_recebe", "servico", "aguardando"),
  batimento("email", "servico", "aguardando"), batimento("copilot", "servico", "aguardando"), batimento("ia", "servico", "ok", { okNasUltimas24h: 1234, falhasNasUltimas24h: 1 }),
  batimento("funil", "rotina", "ok"), batimento("fluxos", "rotina", "ok"), batimento("resumo_semanal", "rotina", "ok"), batimento("cobranca", "rotina", "ok"),
];
const tudoCerto: FatosDaInfra = {
  banco: { ok: true, ms: 12, pct: 10 }, whatsapp: { sessoes: 2, conectadas: 2 }, email: "matriz",
  cobranca: { configurada: true, producao: true, semToken: false, ultimoAviso: null, avisosComErro: 0 },
  gemini: { configurada: true, reserva: true, principalEsgotadaHoje: false },
  alerta: { numero: "5531991727502", email: null, whatsappPronto: true, emailPronto: true }, erros500: 0,
};
const AGORA = Date.parse("2026-10-11T12:00:00Z");
const linha = (ls: ReturnType<typeof servicosDaTela>, chave: string) => {
  const l = ls.find((x) => x.chave === chave);
  assert.ok(l, `sem a linha ${chave}`);
  return l;
};

test("serviços na tela: a ordem — banco e sessões, os serviços, as rotinas e a configuração", () => {
  const ls = servicosDaTela(BATIMENTOS, tudoCerto, AGORA);
  assert.deepEqual(ls.map((l) => l.chave), [
    "banco", "whatsapp_sessoes", "whatsapp_envio", "whatsapp_recebe", "email", "copilot", "ia",
    "funil", "fluxos", "resumo_semanal", "cobranca", "alerta", "erros500",
  ]);
  assert.deepEqual([...new Set(ls.map((l) => l.grupo))], ["servico", "rotina", "config"]);
  assert.equal(resumoDosServicos(ls).texto, "tudo em ordem");
  assert.ok(ls.every((l) => l.estado !== "falha" && l.estado !== "atencao"), JSON.stringify(ls.filter((l) => l.aviso)));
  assert.ok(ls.every((l) => l.rotulo), "toda linha diz o estado em palavra");
  assert.equal(linha(ls, "banco").rotulo, "em ordem");
  assert.equal(linha(ls, "funil").rotulo, "em dia", "rotina em dia");
  assert.equal(linha(ls, "email").rotulo, "aguardando", "com conta, mas sem envio desde que subiu");
  assert.equal(linha(ls, "ia").conta, "1.234 ok · 1 falha", "a conta em pt-BR, no singular quando é uma");
  assert.match(linha(ls, "email").detalhe, /conta de e-mail da Matriz/);
  assert.match(servicosDaTela(BATIMENTOS, { ...tudoCerto, email: "servidor" }, AGORA)[4].detalhe, /SMTP do servidor/);
});

test("serviços na tela: sem conta de e-mail, o disparo pede atenção (mesmo sem nunca ter falhado) e o resumo avisa", () => {
  const ls = servicosDaTela(BATIMENTOS, { ...tudoCerto, email: null }, AGORA);
  const e = linha(ls, "email");
  assert.equal(e.estado, "atencao", "'aguardando' para sempre esconderia a falta de configuração");
  assert.equal(e.rotulo, "falta configurar");
  assert.equal(e.aviso, SEM_EMAIL_DA_PLATAFORMA);
  assert.match(e.aviso ?? "", /convites/);
  const r = linha(ls, "resumo_semanal");
  assert.equal(r.estado, "ok", "a rotina roda; só não tem por onde mandar");
  assert.match(r.aviso ?? "", /não tem por onde mandar/);
  // Pausado pelo interruptor continua "desligado"; uma falha continua falha (com o erro).
  const pausado = servicosDaTela(BATIMENTOS.map((b) => (b.chave === "email" ? { ...b, estado: "desligado" as const } : b)), { ...tudoCerto, email: null }, AGORA);
  assert.equal(linha(pausado, "email").estado, "desligado");
  assert.equal(linha(pausado, "email").rotulo, "pausado");
  const falhou = servicosDaTela(BATIMENTOS.map((b) => (b.chave === "email" ? { ...b, estado: "falha" as const, ultimoErro: "535 login recusado" } : b)), tudoCerto, AGORA);
  assert.equal(linha(falhou, "email").estado, "falha");
  assert.equal(linha(falhou, "email").erro, "535 login recusado");
  assert.equal(resumoDosServicos(falhou).texto, "1 falhando");
});

test("serviços na tela: o banco — lento, perto do limite, fora do ar", () => {
  assert.equal(linha(servicosDaTela(BATIMENTOS, tudoCerto, AGORA), "banco").detalhe, "responde em 12 ms");
  const lento = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, banco: { ok: true, ms: 2_400, pct: 10 } }, AGORA), "banco");
  assert.equal(lento.estado, "atencao");
  assert.match(lento.aviso ?? "", /lento/);
  assert.equal(lento.detalhe, "responde em 2.400 ms");
  const cheio = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, banco: { ok: true, ms: 20, pct: 83.4 } }, AGORA), "banco");
  assert.equal(cheio.estado, "atencao");
  assert.match(cheio.aviso ?? "", /^83,4% do limite do plano do Supabase/);
  assert.equal(linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, banco: { ok: true, ms: 20, pct: null } }, AGORA), "banco").estado, "ok", "sem medida do tamanho, sem aviso");
  const fora = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, banco: { ok: false, ms: 4_000, codigo: "ECONNREFUSED", dica: "o servidor do banco recusou a conexão" } }, AGORA), "banco");
  assert.equal(fora.estado, "falha");
  assert.equal(fora.erro, "ECONNREFUSED — o servidor do banco recusou a conexão");
  assert.equal(fora.rotulo, "fora do ar");
  assert.equal(lento.rotulo, "lento");
});

test("serviços na tela: sessões do WhatsApp, IA e alertas", () => {
  const caiu = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, whatsapp: { sessoes: 3, conectadas: 1, caidas: ["Acme", "Vertex"] } }, AGORA), "whatsapp_sessoes");
  assert.equal(caiu.estado, "atencao");
  assert.equal(caiu.rotulo, "caíram");
  assert.equal(caiu.detalhe, "1 de 3 empresas conectadas");
  assert.match(caiu.aviso ?? "", /^Caiu: Acme, Vertex\. O JOE tenta reconectar sozinho; .*ler o QR code de novo/);
  const muitas = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, whatsapp: { sessoes: 5, conectadas: 0, caidas: ["A", "B", "C", "D", "E"] } }, AGORA), "whatsapp_sessoes");
  assert.match(muitas.aviso ?? "", /^Caiu: A, B, C e mais 2\./, "os nomes param em três");
  const uma = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, whatsapp: { sessoes: 1, conectadas: 0 } }, AGORA), "whatsapp_sessoes");
  assert.equal(uma.rotulo, "caiu");
  assert.match(uma.aviso ?? "", /^O JOE tenta reconectar/, "sem os nomes, o aviso continua");
  // Ninguém pareado: não é falha, é só quem não usa (antes dizia "0 de 1, precisa ler o QR code").
  const nenhuma = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, whatsapp: { sessoes: 0, conectadas: 0 } }, AGORA), "whatsapp_sessoes");
  assert.equal(nenhuma.estado, "aguardando");
  assert.equal(nenhuma.rotulo, "nenhuma");
  assert.equal(nenhuma.aviso, null);
  // A IA: sem chave, cota principal acabou (com e sem reserva).
  const g = (gemini: FatosDaInfra["gemini"]) => linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, gemini }, AGORA), "ia");
  assert.equal(g({ configurada: false, reserva: false, principalEsgotadaHoje: false }).estado, "atencao");
  assert.match(g({ configurada: false, reserva: false, principalEsgotadaHoje: false }).aviso ?? "", /Sem chave do Gemini/);
  assert.equal(g({ configurada: true, reserva: false, principalEsgotadaHoje: true }).estado, "atencao");
  assert.equal(g({ configurada: true, reserva: false, principalEsgotadaHoje: true }).rotulo, "sem cota");
  assert.equal(g({ configurada: false, reserva: false, principalEsgotadaHoje: false }).rotulo, "falta configurar");
  const comReserva = g({ configurada: true, reserva: true, principalEsgotadaHoje: true });
  assert.equal(comReserva.estado, "ok", "a reserva está segurando: avisa, mas não pinta de amarelo");
  assert.match(comReserva.aviso ?? "", /reserva está segurando/);
  // O alerta de falhas e os erros 500.
  const semAlerta = servicosDaTela(BATIMENTOS, { ...tudoCerto, alerta: { numero: null, email: null, whatsappPronto: false, emailPronto: true }, erros500: 3 }, AGORA);
  assert.equal(linha(semAlerta, "alerta").estado, "atencao");
  assert.match(linha(semAlerta, "alerta").aviso ?? "", /Ajustes & Chaves › Alerta de falhas/);
  assert.equal(linha(semAlerta, "erros500").estado, "atencao");
  assert.equal(linha(semAlerta, "erros500").aviso, "3 respostas de erro (500) nas últimas 24 h — o detalhe está no log do servidor");
  assert.equal(resumoDosServicos(semAlerta).texto, "2 pedem atenção");
});

test("serviços na tela: a cobrança — desligada sem a chave, avisos sem token ou com erro, rotina parada", () => {
  const sem = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, cobranca: { ...tudoCerto.cobranca, configurada: false } }, AGORA), "cobranca");
  assert.equal(sem.estado, "desligado");
  assert.equal(sem.rotulo, "desligada", "sem a chave não é pausa: é desligada");
  assert.match(sem.aviso ?? "", /ASAAS_API_KEY/);
  const ok = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, cobranca: { ...tudoCerto.cobranca, ultimoAviso: AGORA - 3 * MIN } }, AGORA), "cobranca");
  assert.equal(ok.detalhe, "Asaas em produção · último aviso do Asaas há 3 min");
  assert.equal(ok.aviso, null);
  const problemas = linha(servicosDaTela(BATIMENTOS, { ...tudoCerto, cobranca: { configurada: true, producao: false, semToken: true, ultimoAviso: null, avisosComErro: 1 } }, AGORA), "cobranca");
  assert.equal(problemas.estado, "atencao");
  assert.match(problemas.detalhe, /^Asaas em sandbox/);
  assert.match(problemas.aviso ?? "", /ASAAS_WEBHOOK_TOKEN.* · 1 aviso do Asaas com erro/);
  // Rotina atrasada / parada (sem erro registrado): a tela diz quando rodou.
  const rot = (estado: BatimentoParaTela["estado"], quando: string) =>
    linha(servicosDaTela(BATIMENTOS.map((b) => (b.chave === "funil" ? { ...b, estado, quando } : b)), tudoCerto, AGORA), "funil");
  assert.equal(rot("atencao", "há 4 min").aviso, "atrasada: rodou pela última vez há 4 min");
  assert.equal(rot("atencao", "há 4 min").rotulo, "atrasada");
  assert.equal(rot("falha", "há 9 min").aviso, "parada: rodou pela última vez há 9 min");
  assert.equal(rot("falha", "há 9 min").rotulo, "parada");
  assert.equal(rot("falha", "nunca").aviso, "parada: não rodou desde que o servidor subiu");
  assert.equal(comAtencao("ok"), "atencao");
  assert.equal(comAtencao("aguardando"), "atencao");
  assert.equal(comAtencao("falha"), "falha");
  assert.equal(comAtencao("desligado"), "desligado");
  assert.equal(resumoDosServicos([{ estado: "falha" }, { estado: "falha" }, { estado: "atencao" }]).texto, "2 falhando · 1 pede atenção");
});

// ── O alerta de falhas ──────────────────────────────────────────────────────
test("alerta: o WhatsApp digitado vira 55 + DDD + número; o que não é número de verdade é recusado", () => {
  assert.deepEqual(numeroDoAlerta("31991727502"), { ok: true, numero: "5531991727502" });
  assert.deepEqual(numeroDoAlerta("(31) 99172-7502"), { ok: true, numero: "5531991727502" });
  assert.deepEqual(numeroDoAlerta("+55 31 99172-7502"), { ok: true, numero: "5531991727502" });
  assert.deepEqual(numeroDoAlerta("55991234567"), { ok: true, numero: "5555991234567" }, "DDD 55 (RS) sem o código do país");
  assert.deepEqual(numeroDoAlerta("3133334444"), { ok: true, numero: "553133334444" }, "fixo, 8 dígitos");
  assert.deepEqual(numeroDoAlerta(""), { ok: true, numero: null });
  assert.deepEqual(numeroDoAlerta(null), { ok: true, numero: null });
  assert.deepEqual(numeroDoAlerta("+1 415 555 2671"), { ok: true, numero: "14155552671" }, "de fora, com + e o código do país (EUA)");
  assert.equal(numeroDoAlerta("14155552671").ok, false, "sem o +, 11 dígitos são lidos como DDD + número do Brasil");
  for (const ruim of ["123", "31891727502", "0391727502", "3101727502", "abc", "5531891727502"]) assert.equal(numeroDoAlerta(ruim).ok, false, ruim);
  assert.equal(numeroDoAlerta({}).ok, false);
  assert.equal(numeroFormatado("5531991727502"), "+55 31 99172-7502");
  assert.equal(numeroFormatado("553133334444"), "+55 31 3333-4444");
  assert.equal(numeroFormatado("14155552671"), "+14155552671");
  assert.deepEqual(emailDoAlerta(" Leandro@Exemplo.com "), { ok: true, email: "leandro@exemplo.com" });
  assert.deepEqual(emailDoAlerta(""), { ok: true, email: null });
  assert.equal(emailDoAlerta("sem-arroba").ok, false);
});

test("alerta: sai pelo WhatsApp de uma empresa de Master Admin — nunca pelo de um cliente", () => {
  assert.equal(escolherRemetenteDoAlerta([8, 2], [1, 2]), 2, "a Matriz (2) conectada; a Acme (8) também, mas é cliente");
  assert.equal(escolherRemetenteDoAlerta([8, 9], [1, 2]), null, "só clientes conectados: o alerta NÃO sai por eles");
  assert.equal(escolherRemetenteDoAlerta([2, 1], [1, 2]), 1, "duas da casa conectadas: vale a ordem dos admins");
  assert.equal(escolherRemetenteDoAlerta([], [1, 2]), null);
});

test("alerta: a linha do Status dos serviços diz se o aviso tem por onde sair", () => {
  const e = (a: Partial<FatosDaInfra["alerta"]>) => estadoDoAlerta({ numero: null, email: null, whatsappPronto: false, emailPronto: false, ...a });
  const nada = e({});
  assert.deepEqual([nada.estado, nada.rotulo], ["atencao", "falta configurar"]);
  const ligado = e({ numero: "5531991727502", whatsappPronto: true, email: "l@x.com" });
  assert.deepEqual([ligado.estado, ligado.rotulo, ligado.aviso], ["ok", "ligado", null]);
  assert.match(ligado.detalhe, /\+55 31 99172-7502 \(e-mail l@x\.com de reserva\)/);
  const soEmail = e({ numero: "5531991727502", email: "l@x.com", emailPronto: true });
  assert.deepEqual([soEmail.estado, soEmail.rotulo], ["atencao", "só por e-mail"]);
  assert.match(soEmail.aviso ?? "", /Matriz não tem WhatsApp conectado/);
  assert.match(soEmail.aviso ?? "", /número diferente do seu/, "de você para você chega sem notificação");
  const semCanal = e({ numero: "5531991727502" });
  assert.deepEqual([semCanal.estado, semCanal.rotulo], ["falha", "sem canal"]);
  assert.match(semCanal.aviso ?? "", /não há e-mail de reserva/);
  const emailSemConta = e({ numero: "5531991727502", email: "l@x.com", emailPronto: false });
  assert.match(emailSemConta.aviso ?? "", /e-mail da plataforma não está configurado/);
  assert.deepEqual([e({ email: "l@x.com", emailPronto: true }).estado, e({ email: "l@x.com", emailPronto: true }).rotulo], ["ok", "por e-mail"]);
  assert.equal(e({ email: "l@x.com" }).estado, "falha");
});


test("serviços na tela: o dono do WhatsApp entre os processos", () => {
  const com = (processos: FatosDaInfra["processos"]) => servicosDaTela(BATIMENTOS, { ...tudoCerto, processos }, AGORA);
  const ok = com({ modo: "ligada", vivos: 3, donoPid: 4242, sairam24h: 2 });
  assert.deepEqual(ok.slice(0, 3).map((l) => l.chave), ["banco", "whatsapp_sessoes", "processos"], "logo depois das sessões");
  const l = linha(ok, "processos");
  assert.equal(l.estado, "ok");
  assert.equal(l.rotulo, "em ordem");
  assert.equal(l.detalhe, "3 processos no ar · o WhatsApp e as rotinas estão com o processo 4242");
  assert.equal(l.conta, "2 processos saíram em 24 h");
  const um = linha(com({ modo: "ligada", vivos: 1, donoPid: 7, sairam24h: 1 }), "processos");
  assert.equal(um.detalhe, "1 processo no ar · o WhatsApp e as rotinas estão com o processo 7");
  assert.equal(um.conta, "1 processo saiu em 24 h");
  assert.equal(linha(com({ modo: "ligada", vivos: 1, donoPid: 7, sairam24h: 0 }), "processos").conta, "");
  const semDono = linha(com({ modo: "ligada", vivos: 2, donoPid: null, sairam24h: 0 }), "processos");
  assert.equal(semDono.estado, "falha");
  assert.equal(semDono.rotulo, "sem dono");
  assert.match(semDono.aviso ?? "", /30 segundos/);
  const erro = linha(com({ modo: "parada por erro", vivos: 1, donoPid: null, sairam24h: 0 }), "processos");
  assert.equal(erro.estado, "falha");
  assert.match(erro.aviso ?? "", /\[processos\]/);
  const desl = linha(com({ modo: "desligada", vivos: 2, donoPid: null, sairam24h: 0 }), "processos");
  assert.equal(desl.estado, "desligado");
  assert.match(desl.aviso ?? "", /JOE_ELEICAO/);
  assert.ok(!com({ modo: "sem banco", vivos: 0, donoPid: null, sairam24h: 0 }).some((x) => x.chave === "processos"), "sem banco: a linha não aparece");
  assert.ok(!servicosDaTela(BATIMENTOS, tudoCerto, AGORA).some((x) => x.chave === "processos"), "sem o fato: a linha não aparece");
  assert.equal(resumoDosServicos(com({ modo: "ligada", vivos: 2, donoPid: null, sairam24h: 0 })).falhando, 1);
});

test("receita: a taxa da loja (Google Play) é custo — sai do MRR líquido, só das assinaturas ativas", () => {
  const agora = new Date("2026-10-24T12:00:00Z");
  const a = (id: number, status: string, valor: number, taxa?: number) => ({ empresaId: id, status, valor, criadoEm: new Date("2026-09-01"), atualizadoEm: new Date("2026-10-01"), ultimoPagamentoEm: new Date("2026-10-01"), taxa });
  const m = metricasDeReceita([a(1, "ativa", 199), a(2, "ativa", 587.9, 88.19), a(3, "atrasada", 234.9, 35.24), a(4, "cancelada", 587.9, 88.19)], agora);
  assert.deepEqual([m.mrr, m.taxasDasLojas, m.mrrLiquido], [786.9, 88.19, 698.71]);
  assert.deepEqual([metricasDeReceita([], agora).taxasDasLojas, metricasDeReceita([], agora).mrrLiquido], [0, 0]);
});
