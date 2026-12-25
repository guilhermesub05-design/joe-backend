import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAB_SALTOS, CAB_TOKEN, cabecalhosDaResposta, cabecalhosDoRepasse, caminhoDoDono, devePassarAVez, donoMorto,
  eleicaoLigada, motivoParaPedirAVez, podeRepetir, prazosDoAmbiente, prazosDoCiclo, processoVivo,
  retratoDosProcessos, saltosDoPedido, temCorpo, versaoMaisNova, repasseLiberado, precisaTestar, motivoDaFalhaDoRepasse, precisaDoDono,
  pedidosPorMinuto, RITMO_MINIMO,
  type DonoVisto, type LinhaDoProcesso, type EstadoDoRepasse,
} from "./processos-regras.ts";

const P = prazosDoCiclo(10_000);
const MIN = 60_000;

test("prazos de produção: vez de 30 s renovada a cada 10 s, confiança de 20 s", () => {
  assert.equal(P.cicloMs, 10_000);
  assert.equal(P.mandatoMs, 30_000);
  assert.equal(P.validadeMs, 20_000);
  assert.ok(P.validadeMs < P.mandatoMs, "o dono tem de desistir antes de a vez vencer no banco");
  assert.equal(P.semTrafegoMs, 5 * MIN);
  assert.equal(P.comTrafegoMs, 2 * MIN);
  assert.equal(P.protecaoMs, 10 * MIN);
  assert.equal(P.pedidoValeMs, MIN);
  assert.equal(P.cicloRapidoMs, 1_000);
  assert.equal(P.semRepasseMs, 2 * MIN, "sem como repassar, a vez muda em 2 min");
  assert.equal(P.conexaoMs, 1_500, "um pedido nunca espera mais que 1,5 s pela porta do dono");
  assert.equal(P.novoTesteMs, 10 * MIN);
});

test("prazos do ambiente: padrão, encurtados para teste e com limites", () => {
  assert.deepEqual(prazosDoAmbiente({}), P);
  const t = prazosDoAmbiente({ JOE_DONO_CICLO_MS: "500", JOE_DONO_PROTECAO_MS: "0", JOE_DONO_SEM_TRAFEGO_MS: "3000" });
  assert.equal(t.cicloMs, 500);
  assert.equal(t.mandatoMs, 1_500);
  assert.equal(t.validadeMs, 1_000);
  assert.equal(t.protecaoMs, 0);
  assert.equal(t.semTrafegoMs, 3_000);
  assert.equal(t.cicloRapidoMs, 150);
  assert.equal(prazosDoAmbiente({ JOE_DONO_CICLO_MS: "5" }).cicloMs, 200, "nunca abaixo de 200 ms");
  assert.equal(prazosDoAmbiente({ JOE_DONO_CICLO_MS: "500", JOE_DONO_SEM_REPASSE_MS: "30000" }).semRepasseMs, 30_000);
  assert.equal(prazosDoAmbiente({ JOE_DONO_CICLO_MS: "500" }).semRepasseMs, 6_000);
  assert.equal(prazosDoAmbiente({ JOE_DONO_CICLO_MS: "abc" }).cicloMs, 10_000);
  assert.equal(prazosDoAmbiente({ JOE_DONO_CICLO_MS: "  " }).cicloMs, 10_000);
});

test("a eleição só desliga com um 'desligada' explícito", () => {
  assert.equal(eleicaoLigada({}), true);
  assert.equal(eleicaoLigada({ JOE_ELEICAO: "" }), true);
  assert.equal(eleicaoLigada({ JOE_ELEICAO: "ligada" }), true);
  for (const v of ["desligada", "DESLIGADA", " off ", "0", "não", "false"]) assert.equal(eleicaoLigada({ JOE_ELEICAO: v }), false, v);
});

test("versão mais nova: o instante da compilação manda; sem data, nunca é mais nova", () => {
  assert.equal(versaoMaisNova("2026-10-11T15:20:00.000Z", "2026-10-11T15:19:59.999Z"), true);
  assert.equal(versaoMaisNova("2026-10-11T15:20:00.000Z", "2026-10-11T15:20:00.000Z"), false);
  assert.equal(versaoMaisNova("2026-10-10T00:00:00.000Z", "2026-10-11T00:00:00.000Z"), false);
  assert.equal(versaoMaisNova("2026-10-11T15:20:00Z", "a1b2c3"), true, "o dono roda uma versão sem data");
  assert.equal(versaoMaisNova("a1b2c3", "2026-10-11T15:20:00Z"), false);
  assert.equal(versaoMaisNova("", ""), false);
  assert.equal(versaoMaisNova(null, undefined), false);
});

const dono = (o: Partial<DonoVisto> = {}): DonoVisto => ({
  instancia: "maq:100:a", pid: 100, host: "maq", versao: "2026-10-11T10:00:00.000Z", porta: 40001,
  restanteMs: 25_000, donoHaMs: 20 * MIN, externaHaMs: 10_000, vistoHaMs: 3_000, ...o,
});
const eu = (o: Partial<{ instancia: string; versao: string; externaHaMs: number | null }> = {}) => ({
  instancia: "maq:200:b", versao: "2026-10-11T10:00:00.000Z", externaHaMs: 5_000 as number | null, ...o,
});

test("pedir a vez: a versão nova (o deploy) pede sempre", () => {
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2026-10-11T11:00:00.000Z", externaHaMs: null }), dono: dono(), prazos: P }), "versao");
  // ...mesmo com o dono recém-chegado e atendendo.
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2026-10-11T11:00:00.000Z" }), dono: dono({ donoHaMs: 1_000, externaHaMs: 0 }), prazos: P }), "versao");
});

test("pedir a vez: nunca para o próprio dono, nunca com a vez vencida (aí se pega), nunca sem dono", () => {
  assert.equal(motivoParaPedirAVez({ eu: eu({ instancia: "maq:100:a", versao: "2027-01-01T00:00:00.000Z" }), dono: dono(), prazos: P }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2027-01-01T00:00:00.000Z" }), dono: dono({ restanteMs: 0 }), prazos: P }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: null, prazos: P }), null);
});

test("pedir a vez pelo tráfego: só quando a hospedagem parou de mandar pedidos ao dono", () => {
  const parado = dono({ externaHaMs: 6 * MIN, donoHaMs: 20 * MIN });
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: 5_000 }), dono: parado, prazos: P }), "trafego");
  // Eu também não recebo nada: os dois ociosos (a madrugada) — ninguém troca.
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: 3 * MIN }), dono: parado, prazos: P }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: null }), dono: parado, prazos: P }), null);
  // O dono atende de vez em quando (dentro dos 5 min): fica.
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ externaHaMs: 4 * MIN }), prazos: P }), null);
  // Dono novo (menos de 10 min na vez): protegido, mesmo sem tráfego.
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ externaHaMs: null, donoHaMs: 9 * MIN }), prazos: P }), null);
  // Dono que nunca recebeu nada de fora, há mais de 10 min na vez: troca.
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ externaHaMs: null, donoHaMs: 11 * MIN }), prazos: P }), "trafego");
  // Uma versão mais velha não toma a vez pelo tráfego (senão a versão nova pediria de volta, sem fim).
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2026-10-10T00:00:00.000Z" }), dono: parado, prazos: P }), null);
});

test("sem repasse (a hospedagem isola os processos), a vez vai mais depressa para quem atende", () => {
  // Dono há 3 min, sem pedido de fora há 2,5 min: com repasse, ninguém pede (proteção de 10 min).
  const dono3 = dono({ donoHaMs: 3 * MIN, externaHaMs: 2.5 * MIN });
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono3, prazos: P }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono3, prazos: P, semRepasse: true }), "trafego");
  // Mesmo sem repasse: dono que atende (pedido de fora há 1 min) fica; dono novo (1 min) fica.
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ donoHaMs: 3 * MIN, externaHaMs: MIN }), prazos: P, semRepasse: true }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ donoHaMs: MIN, externaHaMs: null }), prazos: P, semRepasse: true }), null);
  // E eu sem tráfego, nada muda.
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: null }), dono: dono3, prazos: P, semRepasse: true }), null);
});

test("sem repasse, quem recebe a maior parte dos pedidos fica com o WhatsApp — mesmo com o dono recebendo o que transborda", () => {
  const atende = dono({ donoHaMs: 5 * MIN, externaHaMs: 10_000 }); // o dono recebe pedido de vez em quando
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: true, ritmo: { meu: 30, dono: 4 } }), "trafego");
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: true, ritmo: { meu: 30, dono: 20 } }), null, "os dois atendem parecido: fica");
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: true, ritmo: { meu: RITMO_MINIMO - 1, dono: 0 } }), null, "pouco pedido é ruído");
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: false, ritmo: { meu: 30, dono: 4 } }), null, "com repasse funcionando, o ritmo não importa");
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: dono({ donoHaMs: MIN, externaHaMs: 10_000 }), prazos: P, semRepasse: true, ritmo: { meu: 30, dono: 0 } }), null, "dono novo, protegido");
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: true, ritmo: null }), null);
});

test("quem não enxerga a pasta de sessões do dono nunca pede a vez (fecharia o WhatsApp sem ter como retomar)", () => {
  const atende = dono({ donoHaMs: 5 * MIN, externaHaMs: 10_000 });
  const parado = dono({ externaHaMs: 6 * MIN, donoHaMs: 20 * MIN });
  assert.equal(motivoParaPedirAVez({ eu: eu(), dono: atende, prazos: P, semRepasse: true, ritmo: { meu: 30, dono: 4 }, outroDisco: true }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: 5_000 }), dono: parado, prazos: P, outroDisco: true }), null);
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2099-01-01T00:00:00.000Z" }), dono: parado, prazos: P, outroDisco: true }), null, "nem a versão nova: a vez muda quando o dono sair");
  // O mesmo disco (ou ainda sem saber): as regras de sempre.
  assert.equal(motivoParaPedirAVez({ eu: eu({ versao: "2099-01-01T00:00:00.000Z" }), dono: parado, prazos: P, outroDisco: false }), "versao");
  assert.equal(motivoParaPedirAVez({ eu: eu({ externaHaMs: 5_000 }), dono: parado, prazos: P }), "trafego");
});

test("pedidos por minuto a partir do contador acumulado", () => {
  const am = [{ t: 0, n: 10 }, { t: 30_000, n: 20 }, { t: 60_000, n: 40 }, { t: 120_000, n: 70 }];
  assert.equal(pedidosPorMinuto(am, 120_000, 120_000), 30, "60 pedidos em 2 min");
  assert.equal(pedidosPorMinuto(am, 60_000, 120_000), 30, "30 pedidos no último minuto");
  assert.equal(pedidosPorMinuto([{ t: 0, n: 1 }], 60_000, 0), null, "uma amostra só");
  assert.equal(pedidosPorMinuto([{ t: 0, n: 1 }, { t: 10_000, n: 5 }], 120_000, 10_000), null, "janela curta demais");
  assert.equal(pedidosPorMinuto([{ t: 0, n: 9 }, { t: 70_000, n: 3 }], 120_000, 70_000), 0, "contador que voltou (processo novo) não dá ritmo negativo");
});

test("repasse: só depois do teste aprovado; testa de novo o que falhou, depois de um tempo", () => {
  const ok: EstadoDoRepasse = { instancia: "d1", estado: "ok", em: 0, erro: null };
  const falhou: EstadoDoRepasse = { instancia: "d1", estado: "falhou", em: 1_000, erro: "TEMPO" };
  const testando: EstadoDoRepasse = { instancia: "d1", estado: "testando", em: 1_000, erro: null };
  assert.equal(repasseLiberado(ok, "d1"), true);
  assert.equal(repasseLiberado(ok, "d2"), false, "o teste valeu para outro dono");
  assert.equal(repasseLiberado(falhou, "d1"), false);
  assert.equal(repasseLiberado(testando, "d1"), false, "enquanto testa, atende aqui");
  assert.equal(repasseLiberado(null, "d1"), false);
  assert.equal(precisaTestar(null, "d1", 0, P), true);
  assert.equal(precisaTestar(ok, "d2", 0, P), true, "dono novo, teste novo");
  assert.equal(precisaTestar(ok, "d1", 99 * MIN, P), false, "aprovado vale até um repasse falhar");
  assert.equal(precisaTestar(falhou, "d1", 1_000 + 9 * MIN, P), false);
  assert.equal(precisaTestar(falhou, "d1", 1_000 + 10 * MIN, P), true);
  assert.equal(precisaTestar(testando, "d1", 1_000 + 5_000, P), false);
  assert.equal(precisaTestar(testando, "d1", 1_000 + 7_000, P), true, "um teste que se perdeu");
  assert.match(motivoDaFalhaDoRepasse("TEMPO"), /não respondeu a tempo/);
  assert.match(motivoDaFalhaDoRepasse("ECONNREFUSED"), /recusou/);
  assert.match(motivoDaFalhaDoRepasse("OUTRO_DONO"), /não é o dono/);
  assert.equal(motivoDaFalhaDoRepasse("EXYZ"), "falhou (EXYZ)");
  assert.equal(motivoDaFalhaDoRepasse(null), "falhou");
});

test("passar a vez: pedido recente de um processo vivo", () => {
  const base = { eu: "maq:100:a", pedidoPor: "maq:200:b", pedidoHaMs: 2_000, pedinteVistoHaMs: 4_000, prazos: P };
  assert.equal(devePassarAVez(base), true);
  assert.equal(devePassarAVez({ ...base, pedidoPor: null }), false);
  assert.equal(devePassarAVez({ ...base, pedidoPor: "maq:100:a" }), false, "o meu próprio pedido não conta");
  assert.equal(devePassarAVez({ ...base, pedidoHaMs: 61_000 }), false, "pedido velho é esquecido");
  assert.equal(devePassarAVez({ ...base, pedidoHaMs: null }), false);
  assert.equal(devePassarAVez({ ...base, pedinteVistoHaMs: 21_000 }), false, "quem pediu sumiu: não passa para um morto");
  assert.equal(devePassarAVez({ ...base, pedinteVistoHaMs: null }), false);
});

test("dono morto: só com as quatro provas juntas", () => {
  const base = { dono: dono({ vistoHaMs: 25_000 }), meuHost: "maq", portaRecusou: true, processoExiste: false, prazos: P };
  assert.equal(donoMorto(base), true);
  assert.equal(donoMorto({ ...base, dono: dono({ vistoHaMs: null }) }), true);
  assert.equal(donoMorto({ ...base, meuHost: "outra" }), false, "de outra máquina não dá para saber");
  assert.equal(donoMorto({ ...base, portaRecusou: false }), false);
  assert.equal(donoMorto({ ...base, processoExiste: true }), false, "o processo existe: está ocupado, não morto");
  assert.equal(donoMorto({ ...base, dono: dono({ vistoHaMs: 5_000 }) }), false, "deu sinal de vida agora há pouco");
  assert.equal(donoMorto({ ...base, dono: dono({ restanteMs: -1, vistoHaMs: 60_000 }) }), false, "vez vencida: é só pegar");
  assert.equal(donoMorto({ ...base, dono: null }), false);
});

test("o que vai para o dono: a API e o tempo real; a saúde e as páginas ficam", () => {
  for (const u of ["/api/me", "/api", "/api?x=1", "/api/whatsapp/status", "/api/whatsapp/media?id=1", "/socket.io/?EIO=4&transport=polling", "/socket.io/socket.io.js"]) {
    assert.equal(caminhoDoDono(u), true, u);
  }
  for (const u of ["/", "/index.html", "/assets/app.js", "/master-admin", "/api/healthz", "/api/health/db", "/api/health", "/apis", "/apixyz/me", "", undefined, null]) {
    assert.equal(caminhoDoDono(u as string), false, String(u));
  }
});

test("o que só o dono do WhatsApp consegue fazer (volta com 'tente de novo' num processo que não alcança o dono)", () => {
  for (const [m, u] of [
    ["POST", "/api/whatsapp/send"], ["GET", "/api/whatsapp/chats"], ["GET", "/api/whatsapp/chats?x=1"], ["GET", "/api/whatsapp/chats/messages?jid=1"],
    ["POST", "/api/whatsapp/chats/send"], ["POST", "/api/whatsapp/chats/read"], ["POST", "/api/whatsapp/contatos/ressincronizar"],
    ["GET", "/api/whatsapp/media?t=x"], ["POST", "/api/whatsapp/test"], ["POST", "/api/funil/leads"], ["POST", "/api/funil/leads/12/mensagem-vendedor"],
    ["POST", "/api/b2b/disparo"], ["POST", "/api/meetings"], ["put", "/api/meetings/7"],
    ["POST", "/api/admin/testes/lembretes/rodar"], ["POST", "/api/admin/alerta/teste"],
  ]) assert.equal(precisaDoDono(m, u), true, `${m} ${u}`);
  for (const [m, u] of [
    ["GET", "/api/whatsapp/status"], ["POST", "/api/whatsapp/connect"], ["POST", "/api/whatsapp/disconnect"], ["GET", "/api/whatsapp/media-token"],
    ["POST", "/api/whatsapp/log"], ["GET", "/api/funil/leads"], ["GET", "/api/meetings"], ["DELETE", "/api/meetings/7"], ["POST", "/api/funil/leads/12/automacao"],
    ["GET", "/api/me"], ["POST", "/api/whatsapp/sendx"], [undefined, undefined],
    ["GET", "/api/admin/testes/ativacao"], ["GET", "/api/admin/alerta"], ["PUT", "/api/admin/alerta"],
  ]) assert.equal(precisaDoDono(m as string, u as string), false, `${m} ${u}`);
});

test("cabeçalhos do repasse: os do navegador, sem os de conexão nem os internos de fora", () => {
  const raw = [
    "Host", "joeapp.com.br", "Connection", "keep-alive", "X-Forwarded-For", "200.1.2.3",
    "Cookie", "a=1", "X-Joe-Repassado", "falso", "x-joe-saltos", "9", "Content-Length", "12", "Upgrade", "websocket",
  ];
  const r = cabecalhosDoRepasse(raw, "TOKEN", 1);
  assert.deepEqual(r, ["Host", "joeapp.com.br", "X-Forwarded-For", "200.1.2.3", "Cookie", "a=1", "Content-Length", "12", CAB_TOKEN, "TOKEN", CAB_SALTOS, "1"]);
  // Num upgrade, Connection e Upgrade ficam.
  const u = cabecalhosDoRepasse(["Host", "h", "Connection", "Upgrade", "Upgrade", "websocket", "Sec-WebSocket-Key", "k"], "T", 2, true);
  assert.deepEqual(u, ["Host", "h", "Connection", "Upgrade", "Upgrade", "websocket", "Sec-WebSocket-Key", "k", CAB_TOKEN, "T", CAB_SALTOS, "2"]);
  // Cabeçalho repetido (dois Set-Cookie na resposta) passa inteiro.
  assert.deepEqual(cabecalhosDaResposta(["Set-Cookie", "a=1", "Set-Cookie", "b=2", "Transfer-Encoding", "chunked", "Connection", "close", "Content-Type", "x"]),
    ["Set-Cookie", "a=1", "Set-Cookie", "b=2", "Content-Type", "x"]);
});

test("saltos, corpo e repetição", () => {
  assert.equal(saltosDoPedido(undefined), 1);
  assert.equal(saltosDoPedido("2"), 2);
  assert.equal(saltosDoPedido(["3", "4"]), 3);
  assert.equal(saltosDoPedido("x"), 1);
  assert.equal(saltosDoPedido("0"), 1);
  assert.equal(temCorpo({}), false);
  assert.equal(temCorpo({ "content-length": "0" }), false);
  assert.equal(temCorpo({ "content-length": "10" }), true);
  assert.equal(temCorpo({ "transfer-encoding": "chunked" }), true);
  assert.equal(podeRepetir("GET", {}), true);
  assert.equal(podeRepetir("head", {}), true);
  assert.equal(podeRepetir("GET", { "content-length": "3" }), false);
  assert.equal(podeRepetir("POST", {}), false, "um POST repetido poderia gravar duas vezes");
  assert.equal(podeRepetir("DELETE", {}), false);
});

const linha = (o: Partial<LinhaDoProcesso>): LinhaDoProcesso => ({
  instancia: "maq:1:a", grupo: "g1", pid: 1, host: "maq", versao: "2026-10-11T10:00:00.000Z",
  iniciadoHaMs: 30 * MIN, vistoHaMs: 4_000, dono: false, donoDesdeHaMs: null, donoAteHaMs: null,
  externas: 0, repassadas: 0, recebidas: 0, externaHaMs: null, memoriaMb: 120, portaInterna: true,
  encerradoHaMs: null, motivo: null, ...o,
});

test("processo vivo: sinal recente e sem aviso de encerramento", () => {
  assert.equal(processoVivo({ vistoHaMs: 25_000, encerradoHaMs: null }, P), true);
  assert.equal(processoVivo({ vistoHaMs: 31_000, encerradoHaMs: null }, P), false);
  assert.equal(processoVivo({ vistoHaMs: 1_000, encerradoHaMs: 500 }, P), false);
});

test("retrato dos processos: o dono primeiro, os que saíram, as trocas e os outros lugares", () => {
  const r = retratoDosProcessos({
    grupo: "g1", euInstancia: "maq:2:b", prazos: P,
    linhas: [
      linha({ instancia: "maq:1:a", pid: 1, iniciadoHaMs: 50 * MIN, diagnostico: { repasse: "a porta interna do dono não respondeu a tempo", disco: "outro disco", devolvidas: 3 } }),
      linha({ instancia: "maq:2:b", pid: 2, dono: true, donoDesdeHaMs: 40 * MIN, iniciadoHaMs: 45 * MIN, externas: 10, recebidas: 30 }),
      linha({ instancia: "maq:3:c", pid: 3, iniciadoHaMs: 2 * 3_600_000, vistoHaMs: 3_600_000, dono: false, donoDesdeHaMs: 3 * 3_600_000 }),
      linha({ instancia: "maq:4:d", pid: 4, iniciadoHaMs: 70 * MIN, vistoHaMs: 61 * MIN, encerradoHaMs: 61 * MIN, motivo: "desligado pela hospedagem (SIGTERM)" }),
      linha({ instancia: "maq:5:e", pid: 5, iniciadoHaMs: 30 * 3_600_000, vistoHaMs: 26 * 3_600_000 }),
      linha({ instancia: "pc:9:z", grupo: "g2", host: "DESKTOP-LEANDRO", pid: 9, vistoHaMs: 8_000 }),
      linha({ instancia: "pc:10:y", grupo: "g2", host: "DESKTOP-LEANDRO", pid: 10, vistoHaMs: 2_000 }),
      linha({ instancia: "velho:1:x", grupo: "g3", host: "velho", pid: 11, vistoHaMs: 3_600_000 }),
    ],
  });
  assert.deepEqual(r.vivos.map((v) => [v.pid, v.papel]), [[2, "dono"], [1, "repassa"]]);
  assert.equal(r.dono?.pid, 2);
  assert.equal(r.vivos[0]!.esteAtende, true);
  assert.equal(r.vivos[0]!.rotulo, "dono do WhatsApp");
  assert.equal(r.vivos[0]!.donoHaMs, 40 * MIN);
  assert.equal(r.vivos[1]!.donoHaMs, null, "quem repassa não tem tempo de dono");
  assert.equal(r.vivos[0]!.repasse, null, "o dono não repassa");
  assert.equal(r.vivos[1]!.repasse, "a porta interna do dono não respondeu a tempo");
  assert.equal(r.vivos[1]!.disco, "outro disco");
  assert.equal(r.vivos[1]!.devolvidas, 3);
  assert.equal(r.vivos[0]!.devolvidas, 0);
  assert.equal(r.comecaram24h, 4, "os pids 1, 2, 3 e 4 começaram nas últimas 24 h; o 5 não");
  // O mais recente primeiro.
  assert.deepEqual(r.sairam24h, [
    { pid: 3, haMs: 3_600_000, motivo: "sumiu sem avisar" },
    { pid: 4, haMs: 61 * MIN, motivo: "desligado pela hospedagem (SIGTERM)" },
  ]);
  assert.equal(r.trocasDeDono24h, 2);
  assert.deepEqual(r.outrosLugares, [{ host: "DESKTOP-LEANDRO", processos: 2, vistoHaMs: 2_000 }]);
});

test("retrato sem dono vivo", () => {
  const r = retratoDosProcessos({ grupo: "g1", euInstancia: "x", prazos: P, linhas: [linha({ vistoHaMs: 40_000, dono: true })] });
  assert.equal(r.dono, null);
  assert.deepEqual(r.vivos, []);
});
