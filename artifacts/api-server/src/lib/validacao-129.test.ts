import { test } from "node:test";
import assert from "node:assert/strict";
import { composicaoDaCota, composicaoEmConversas, TOKENS_POR_CONVERSA as T } from "./ia-carteira-regras.ts";
import { consumoConciliado, consumoPorProvedor } from "./ia-provedores-regras.ts";
import { enterpriseParaQuem } from "./planos-config-regras.ts";

test("129: a franquia diz de onde vem — Essential com herança de 625 mostra 300 do plano e 625 herdadas", () => {
  const c = composicaoEmConversas(composicaoDaCota({ plano: 300 * T, heranca: 2_500_000 }));
  assert.deepEqual([c.plano, c.heranca, c.vale, c.total], [300, 625, "heranca", 625]);
  const so = composicaoEmConversas(composicaoDaCota({ plano: 300 * T }));
  assert.deepEqual([so.vale, so.total], ["plano", 300]);
  const custom = composicaoEmConversas(composicaoDaCota({ plano: 0, personalizado: 500 * T, pacoteCustom: 250 * T }));
  assert.deepEqual([custom.vale, custom.pacote_custom, custom.total], ["personalizado", 250, 750]);
  const teste = composicaoEmConversas(composicaoDaCota({ plano: 1000 * T, emTeste: true }));
  assert.deepEqual([teste.teste, teste.total], [true, 100]);
});

test("129: o consumo por provedor fecha com as conversas do topo (o uso antes do registro vira uma linha)", () => {
  const vazio = consumoConciliado(consumoPorProvedor([]), 22);
  assert.equal(vazio.length, 1);
  assert.deepEqual([vazio[0]!.origem, vazio[0]!.sem_detalhe, vazio[0]!.conversas], ["plataforma", true, 22]);
  const parte = consumoConciliado(consumoPorProvedor([{ provedor: "gemini", modelo: "g", origem: "plataforma", chamadas: 5, falhas: 0, entrada: 20_000, saida: 0 }]), 22);
  assert.equal(parte.filter((l) => l.origem === "plataforma").reduce((s, l) => s + l.conversas, 0), 22, "a soma da IA do JOE é a do topo");
  const empresa = consumoConciliado(consumoPorProvedor([{ provedor: "anthropic", modelo: "c", origem: "empresa", chamadas: 3, falhas: 0, entrada: 9000, saida: 0 }]), 0);
  assert.equal(empresa.length, 1, "a conta da empresa não mexe na conta da IA do JOE");
  const igual = consumoConciliado(consumoPorProvedor([{ provedor: "gemini", modelo: "g", origem: "plataforma", chamadas: 1, falhas: 0, entrada: 4000, saida: 0 }]), 1);
  assert.equal(igual.some((l) => l.sem_detalhe), false, "sem diferença, sem linha extra");
});

test("129: o Enterprise é sob consulta — preço só para o Master Admin e quem já assina", () => {
  const e = { a_partir_de: 1497, sob_medida: true, acima_de: 897, para: "Para operações grandes", linhas: ["Tudo do Scale"] };
  const publico = enterpriseParaQuem(e)!;
  assert.equal(publico.sob_consulta, true);
  assert.equal("a_partir_de" in publico, false);
  assert.equal(JSON.stringify(publico).includes("1497"), false);
  assert.equal(JSON.stringify(publico).includes("897"), false, "nem o 'acima do Scale' com número");
  assert.equal((enterpriseParaQuem(e, { admin: true }) as { a_partir_de?: number }).a_partir_de, 1497);
  assert.equal((enterpriseParaQuem(e, { assina: true }) as { a_partir_de?: number }).a_partir_de, 1497);
  assert.equal(enterpriseParaQuem(null), null);
});
