import { test } from "node:test";
import assert from "node:assert/strict";
import { NAO_EXECUTADA, deuCerto, fecharChamadasSemResposta, resumoDosResultados } from "./pendencias-regras.ts";
import type { Mensagem } from "./provedores.ts";

const chamadas = (...ids: string[]): Mensagem => ({ role: "assistant", content: [{ type: "text", text: "Vou mandar." }, ...ids.map((id) => ({ type: "tool_use" as const, id, name: "enviar_whatsapp", input: { lead_id: 1 } }))] });
const naoExecutada = (id: string) => ({ type: "tool_result" as const, tool_use_id: id, is_error: true, content: JSON.stringify({ recusado: NAO_EXECUTADA }) });

test("as chamadas sem resposta ganham \"não executada\", junto da mensagem seguinte da pessoa (melhorias-70)", () => {
  // A pessoa escreveu em vez de tocar em Enviar: as três chamadas fecham antes do texto dela.
  const h1 = fecharChamadasSemResposta([{ role: "user", content: "manda" }, chamadas("a", "b", "c"), { role: "user", content: "e o outro?" }]);
  assert.deepEqual(h1[2], { role: "user", content: [naoExecutada("a"), naoExecutada("b"), naoExecutada("c"), { type: "text", text: "e o outro?" }] });
  // Só uma das três voltou: as outras duas entram depois dela.
  const ok = { type: "tool_result" as const, tool_use_id: "a", content: "{\"ok\":true}" };
  const h2 = fecharChamadasSemResposta([chamadas("a", "b", "c"), { role: "user", content: [ok] }]);
  assert.deepEqual(h2[1], { role: "user", content: [ok, naoExecutada("b"), naoExecutada("c")] });
  // A conversa acabou numa chamada: a resposta vira uma mensagem nova.
  const h3 = fecharChamadasSemResposta([chamadas("a")]);
  assert.equal(h3.length, 2);
  assert.deepEqual(h3[1], { role: "user", content: [naoExecutada("a")] });
  // O que já estava certo não muda.
  const certo: Mensagem[] = [chamadas("a"), { role: "user", content: [ok] }, { role: "assistant", content: "Pronto." }];
  assert.deepEqual(fecharChamadasSemResposta(certo), certo);
});

test("o resumo do que aconteceu sai dos resultados, e o erro da ferramenta não conta como feito (melhorias-70)", () => {
  assert.equal(resumoDosResultados([
    { type: "tool_result", tool_use_id: "a", content: JSON.stringify({ ok: true, mensagem: "Mensagem enviada para Ana." }) },
    { type: "tool_result", tool_use_id: "b", content: JSON.stringify({ erro: "O WhatsApp desta conta não está conectado." }) },
    { type: "tool_result", tool_use_id: "c", is_error: true, content: JSON.stringify({ recusado: "A pessoa não autorizou." }) },
    { type: "text", text: "ignorado" }, { type: "tool_result", tool_use_id: "d", content: "não é json" },
  ]), "Mensagem enviada para Ana. Não consegui: O WhatsApp desta conta não está conectado. Não feito: ficou sem a sua aprovação.");
  assert.equal(deuCerto({ ok: true }), true);
  assert.equal(deuCerto({ erro: "x" }), false);
  assert.equal(deuCerto(null), true);
});
