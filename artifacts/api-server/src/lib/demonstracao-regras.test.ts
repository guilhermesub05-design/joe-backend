import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DEMONSTRACAO, vereditoDaDemonstracao, caminhoDaRegra, mensagemDoBarrado, mensagemDaIaEsgotada,
  vencimentoDaDemonstracao, emailDoVisitante, chaveValida, resumoDasDemonstracoes,
} from "./demonstracao-regras.ts";

const tipo = (m: string, c: string) => vereditoDaDemonstracao(m, c).tipo;
const acao = (m: string, c: string) => { const v = vereditoDaDemonstracao(m, c); return v.tipo === "barrado" ? v.acao : null; };

describe("o que a demonstração deixa fazer", () => {
  test("ler é sempre livre", () => {
    for (const c of ["/leads", "/whatsapp/status", "/admin/infra", "/me", "/inbox/messages"]) assert.equal(tipo("GET", c), "livre", c);
    assert.equal(tipo("HEAD", "/qualquer"), "livre");
  });
  test("mexer dentro da empresa de exemplo é livre", () => {
    const livres: Array<[string, string]> = [
      ["POST", "/logout"], ["POST", "/leads"], ["POST", "/leads/move"], ["PUT", "/leads/12"], ["DELETE", "/leads/12"],
      ["POST", "/leads/12/history"], ["POST", "/leads/12/objecoes/contornar"], ["PUT", "/board/lists/3"],
      ["POST", "/contacts"], ["POST", "/meetings"], ["PUT", "/meetings/4"], ["POST", "/products"],
      ["PUT", "/products/precificacao/padrao"], ["POST", "/financeiro/lancamentos"], ["POST", "/financeiro/lancamentos/9/liquidar"],
      ["POST", "/marketing/gastos"], ["POST", "/marketing/importar"], ["PUT", "/cs/implantacoes/2"], ["PUT", "/carteira/contas/7"],
      ["PUT", "/perfis/vendedor"], ["PUT", "/users/5/permissoes"], ["POST", "/users/5/equipe"], ["PATCH", "/objecoes/3"],
      ["POST", "/proposals"], ["PUT", "/proposals/8"], ["POST", "/copilot/salvar"], ["POST", "/importar/negocios"],
      ["POST", "/migracao"], ["POST", "/migracao/3/iniciar"], ["PUT", "/joe/memoria/prompt-mestre"], ["POST", "/dm"],
      ["POST", "/notifications/read-all"], ["POST", "/vender"], ["POST", "/sales"], ["POST", "/chat"],
      ["POST", "/b2b/distribuicao-disc/aplicar"],
    ];
    for (const [m, c] of livres) assert.equal(tipo(m, c), "livre", `${m} ${c}`);
  });
  test("a IA é liberada contando contra o teto", () => {
    for (const c of ["/ai/chat", "/support/ai", "/agente/conversar", "/joe/tts", "/copilot/analisar-texto", "/carteira/radar",
      "/b2b/triagem", "/b2b/distribuicao-disc", "/b2b/gestor/forecast", "/analisar-lead", "/gerar-copy"]) {
      assert.equal(tipo("POST", c), "ia", c);
    }
  });
  test("o que sai do JOE fica barrado, com o nome do que é", () => {
    assert.equal(acao("POST", "/whatsapp/send"), "o WhatsApp e as mensagens automáticas");
    assert.equal(acao("POST", "/whatsapp/connect"), "o WhatsApp e as mensagens automáticas");
    assert.equal(acao("POST", "/b2b/disparo"), "o WhatsApp e as mensagens automáticas");
    assert.equal(acao("POST", "/agente/confirmar"), "o WhatsApp e as mensagens automáticas", "a ação externa do agente pede confirmação: é envio");
    assert.equal(acao("POST", "/funil/flows/2/iniciar"), "o WhatsApp e as mensagens automáticas");
    assert.equal(acao("POST", "/proposals/8/email"), "o envio de e-mails");
    assert.equal(acao("POST", "/commissions/dispatch"), "o envio de e-mails");
    assert.equal(acao("POST", "/inbox/send"), "o envio de e-mails");
    assert.equal(acao("POST", "/users"), "os convites e as senhas da equipe");
    assert.equal(acao("POST", "/users/5/convite"), "os convites e as senhas da equipe");
    assert.equal(acao("POST", "/plano/assinar"), "a assinatura e os pagamentos");
    assert.equal(acao("POST", "/plano/pedir-upgrade"), "a assinatura e os pagamentos");
    assert.equal(acao("PUT", "/me/password"), "o seu perfil e a sua senha");
    assert.equal(acao("POST", "/uploads"), "o envio de arquivos");
    assert.equal(acao("POST", "/support/tickets"), "os chamados do suporte");
    assert.equal(acao("POST", "/copilot/vivo/iniciar"), "o Copilot ao vivo");
    assert.equal(acao("POST", "/migracao/hubspot/conectar"), "as integrações com outros sistemas");
    assert.equal(acao("POST", "/integrations/hubspot/push"), "as integrações com outros sistemas");
    assert.equal(acao("POST", "/settings"), "as configurações da empresa");
    assert.equal(acao("POST", "/admin/empresas/3/apagar"), "o painel da plataforma");
    assert.equal(acao("POST", "/rota-que-ainda-nao-existe"), "esta ação", "o que ninguém listou nasce barrado");
  });
  test("maiúsculas, barra no fim e consulta não abrem caminho", () => {
    assert.equal(caminhoDaRegra("/Leads/12/?x=1"), "/leads/12");
    assert.equal(tipo("POST", "/LEADS"), "livre");
    assert.equal(tipo("POST", "/WhatsApp/Send"), "barrado");
    assert.equal(tipo("POST", "/proposals/8/email/"), "barrado");
    assert.equal(tipo("POST", "/leadsx"), "barrado", "prefixo parecido não é o mesmo caminho");
  });
});

describe("as mensagens e os dados da demonstração", () => {
  test("a mensagem do barrado convida para o cadastro", () => {
    assert.match(mensagemDoBarrado("o envio de e-mails"), /^Na demonstração fica desligado: o envio de e-mails\. Crie sua conta grátis \(14 dias do Pro, sem cartão\)/);
    assert.match(mensagemDaIaEsgotada(30), /usou os 30 pedidos à IA/);
  });
  test("vive 4 horas; o e-mail do visitante não é entregável; a chave é hexadecimal de 32", () => {
    const a = new Date("2026-10-23T12:00:00Z");
    assert.equal(vencimentoDaDemonstracao(a).toISOString(), "2026-10-23T16:00:00.000Z");
    assert.equal(DEMONSTRACAO.horas, 4);
    assert.equal(emailDoVisitante("0123456789abcdef0123456789abcdef"), "visitante-0123456789abcdef@demonstracao.joe");
    assert.equal(chaveValida("0123456789abcdef0123456789abcdef"), "0123456789abcdef0123456789abcdef");
    for (const ruim of ["", "xyz", 12, null, "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef0123456789abcde'"]) assert.equal(chaveValida(ruim), null, String(ruim));
  });
  test("o resumo da semana: abertas, quem mexeu, cadastros e as abertas agora", () => {
    const agora = new Date("2026-10-23T12:00:00Z"), h = 3_600_000;
    const l = (horasAtras: number, o: Partial<{ cadastrou: boolean; acoes: number; apagada: boolean }> = {}) => ({
      criadaEm: new Date(agora.getTime() - horasAtras * h), cadastrouEm: o.cadastrou ? agora : null, acoes: o.acoes ?? 0,
      apagadaEm: o.apagada ? agora : null, expiraEm: new Date(agora.getTime() - horasAtras * h + 4 * h),
    });
    const r = resumoDasDemonstracoes([l(1, { acoes: 3 }), l(2), l(30, { cadastrou: true, acoes: 9, apagada: true }), l(24 * 9, { apagada: true })], agora);
    assert.deepEqual(r, { dias: 7, abertas: 3, mexeram: 2, cadastros: 1, taxa: 33, agora: 2 });
    assert.equal(resumoDasDemonstracoes([], agora).taxa, null);
  });
});
