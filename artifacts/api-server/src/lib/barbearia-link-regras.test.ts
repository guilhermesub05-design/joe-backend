// melhorias-110 — Barbearia: o cliente marca sozinho pelo link.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIG_PADRAO, lerConfigDoLink, configGuardada, lerPedidoDoLink, telefoneComDdd, cabeNaAntecedencia, dentroDaJanela, diaNoLimite,
  barbeiroMenosOcupado, podeDesmarcar, msgNovoPeloLink, diasEntre, paginaDoAgendar,
} from "./barbearia-link-regras.ts";

test("a configuração do link: ligar, a antecedência e os dias da lista, o WhatsApp com DDD e o endereço da barbearia", () => {
  const r = lerConfigDoLink({ ligado: true, antecedencia: "120", dias: 14, whatsapp: "+55 (31) 98888-7777", local: "  Rua das Flores, 10 <b>  " }, CONFIG_PADRAO);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.valor, { ligado: true, antecedenciaMin: 120, diasFrente: 14, whatsapp: "31988887777", local: "Rua das Flores, 10 b" });
  assert.equal(lerConfigDoLink({ antecedencia: 45 }, CONFIG_PADRAO).ok, false);
  assert.equal(lerConfigDoLink({ dias: 60 }, CONFIG_PADRAO).ok, false);
  const zap = lerConfigDoLink({ whatsapp: "9999-0000" }, CONFIG_PADRAO);
  assert.ok(!zap.ok && /DDD/.test(zap.erro));
  const limpa = lerConfigDoLink({ whatsapp: "", local: "" }, { ...CONFIG_PADRAO, whatsapp: "31988887777", local: "Rua" });
  assert.ok(limpa.ok && limpa.valor.whatsapp === null && limpa.valor.local === null);
  assert.deepEqual(configGuardada({ antecedenciaMin: 7, diasFrente: "x", whatsapp: "abc" }, false), CONFIG_PADRAO);
});

test("o pedido da página: serviço, com quem (0 = tanto faz), dia, horário, nome e WhatsApp; o campo escondido barra robô", () => {
  const ok = lerPedidoDoLink({ servico: "3", barbeiro: 0, data: "2026-12-10", inicio: "14:30", nome: " Ana   Paula ", telefone: "(31) 97777-1111" });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.valor, { servicoId: 3, barbeiroId: 0, data: "2026-12-10", inicio: 870, nome: "Ana Paula", telefone: "31977771111" });
  const base = { servico: 3, barbeiro: 2, data: "2026-12-10", inicio: "14:30", nome: "Ana", telefone: "31977771111" };
  assert.match((lerPedidoDoLink({ ...base, nome: "1" }) as { erro: string }).erro, /nome/);
  assert.match((lerPedidoDoLink({ ...base, telefone: "97777-1111" }) as { erro: string }).erro, /DDD/);
  assert.match((lerPedidoDoLink({ ...base, inicio: "25:00" }) as { erro: string }).erro, /horário/);
  assert.match((lerPedidoDoLink({ ...base, barbeiro: -1 }) as { erro: string }).erro, /com quem/);
  assert.equal(lerPedidoDoLink({ ...base, site: "http://spam" }).ok, false);
  assert.equal(telefoneComDdd("5531977771111"), "31977771111");
  assert.equal(telefoneComDdd("0800"), null);
});

test("o tempo: a antecedência atravessa a meia-noite, a janela de dias e os dias em que é preciso conferir horário por horário", () => {
  const agora = { data: "2026-12-05", minutos: 23 * 60 + 30 }; // 23:30
  assert.equal(diasEntre("2026-12-05", "2027-01-04"), 30);
  assert.equal(cabeNaAntecedencia("2026-12-06", 30, agora, 60), true, "00:30 de amanhã é 1 h depois");
  assert.equal(cabeNaAntecedencia("2026-12-06", 20, agora, 60), false);
  assert.equal(cabeNaAntecedencia("2026-12-05", 23 * 60 + 30, agora, 0), true, "sem antecedência, a partir de agora");
  assert.equal(dentroDaJanela("2026-12-18", "2026-12-05", 14), true);
  assert.equal(dentroDaJanela("2026-12-19", "2026-12-05", 14), false);
  assert.equal(dentroDaJanela("2026-12-04", "2026-12-05", 14), false);
  assert.equal(diaNoLimite("2026-12-06", agora, 60), true);
  assert.equal(diaNoLimite("2026-12-07", agora, 60), false);
  assert.equal(diaNoLimite("2026-12-06", agora, 1440), true, "com 1 dia de antecedência, amanhã só depois das 23:30");
  assert.equal(diaNoLimite("2026-12-07", agora, 1440), false);
});

test("tanto faz: o barbeiro com menos horários no dia; desmarcar pela página", () => {
  assert.equal(barbeiroMenosOcupado([{ id: 4, horariosNoDia: 3 }, { id: 2, horariosNoDia: 1 }, { id: 7, horariosNoDia: 1 }]), 2);
  assert.equal(barbeiroMenosOcupado([]), null);
  const agora = { data: "2026-12-05", minutos: 600 };
  const x = { status: "agendado", sinalPago: false, data: "2026-12-05", inicio: 720, agora, antecedenciaMin: 60 };
  assert.equal(podeDesmarcar(x), true);
  assert.equal(podeDesmarcar({ ...x, inicio: 650 }), false, "menos de 1 h antes");
  assert.equal(podeDesmarcar({ ...x, sinalPago: true }), false, "o sinal pago: fala com a barbearia");
  assert.equal(podeDesmarcar({ ...x, status: "cancelado" }), false);
  assert.equal(podeDesmarcar({ ...x, antecedenciaMin: 0, inicio: 601 }), true);
  assert.equal(msgNovoPeloLink("Ana", "Corte", "Lucas", "2026-12-11", 840, true), "Ana marcou Corte com Lucas, sex 11/12 às 14:00, pelo link. O horário fica guardado esperando o sinal pelo Pix.");
});

test("a página leva o nome da barbearia no título e no card do link", () => {
  const h = '<title>Agendar horário</title><meta property="og:title" content="Agendar horário" />';
  assert.equal(paginaDoAgendar(h, 'Barbearia "do Zé" & Filhos'),
    '<title>Agendar horário · Barbearia &quot;do Zé&quot; &amp; Filhos</title><meta property="og:title" content="Agendar horário · Barbearia &quot;do Zé&quot; &amp; Filhos" />');
});
