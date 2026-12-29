// ─────────────────────────────────────────────────────────────────────────────
// A tela concorda com a matriz de planos?
//
// O defeito que este arquivo existe para pegar já aconteceu neste projeto: o
// cadeado do Copilot ficou aceso no plano Pro porque alguém acrescentou uma
// string numa lista e esqueceu da outra. O cadeado é desenhado no HTML, a
// regra mora no servidor, e nada obrigava os dois a combinarem.
//
// Agora obriga. Este teste lê o index.html como TEXTO — sem navegador, sem
// servidor, em milissegundos — e confere as três amarras que, se soltarem,
// deixam a tela mentindo:
//
//   1. todo cadeado `lk-X` aponta para um recurso X que existe na matriz;
//   2. todo `accessGuard(aba, X)` usa um X que existe na matriz;
//   3. todo item pago tem cadeado E guarda — um sem o outro é meio caminho:
//      cadeado sem guarda abre a tela mesmo travada; guarda sem cadeado trava
//      sem avisar.
// ─────────────────────────────────────────────────────────────────────────────
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { RECURSOS, planoAtende } from "./plano-regras.ts";

const HTML = path.join(import.meta.dirname, "..", "..", "public", "index.html");
const html = fs.readFileSync(HTML, "utf8");

// Só o menu lateral: o resto do arquivo tem cadeados de outras naturezas.
const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>"));

const cadeados = [...nav.matchAll(/id="lk-([a-z0-9_]+)"/g)].map((m) => m[1]!);
const guardas = [...nav.matchAll(/accessGuard\('([a-z0-9_]+)','([a-z0-9_]+)'\)/g)]
  .map(([, aba, recurso]) => ({ aba: aba!, recurso: recurso! }));

test("o menu tem cadeados e guardas — se der zero, o regex parou de casar", () => {
  // Sem esta, uma mudança de aspas ou de formatação no HTML transformaria os
  // testes abaixo em "nenhum item para conferir", que passa e não prova nada.
  assert.ok(cadeados.length >= 8, `achei ${cadeados.length} cadeados no menu`);
  assert.ok(guardas.length >= 8, `achei ${guardas.length} guardas no menu`);
});

test("todo cadeado do menu aponta para um recurso que existe", () => {
  for (const c of cadeados) {
    assert.ok(c in RECURSOS, `o cadeado lk-${c} não corresponde a recurso nenhum — fica aceso para sempre`);
  }
});

test("toda guarda do menu usa um recurso que existe", () => {
  // accessGuard consulta o recurso no que o servidor mandou. Um nome que não
  // existe lá volta como "não liberado" e tranca a tela em TODO plano.
  for (const { aba, recurso } of guardas) {
    assert.ok(recurso in RECURSOS, `accessGuard('${aba}','${recurso}') usa um recurso inexistente`);
  }
});

// Reformulação PME (#17): recursos que moram dentro de outra tela (sem item de menu).
const DENTRO_DE_OUTRA_TELA = ["comissoes", "portais", "margem"];

test("item pago tem cadeado E guarda — nunca só um dos dois", () => {
  const comCadeado = new Set(cadeados);
  const comGuarda = new Set(guardas.map((g) => g.recurso));
  for (const [chave, def] of Object.entries(RECURSOS)) {
    if (chave === "copilot_vivo") continue;       // vive dentro do Copilot, não é item de menu
    if (DENTRO_DE_OUTRA_TELA.includes(chave)) continue; // conferidos no teste de baixo
    if (planoAtende("free", def.minimo)) continue; // liberado para todos: não precisa de nenhum dos dois
    assert.ok(comCadeado.has(chave), `${def.nome} é pago e não tem cadeado no menu — trava sem avisar`);
    assert.ok(comGuarda.has(chave), `${def.nome} é pago e não tem accessGuard — o clique abre a tela travada`);
  }
});

test("Comissões e Portal do cliente (dentro de outras telas) têm guarda com a oferta antes de abrir", () => {
  for (const r of DENTRO_DE_OUTRA_TELA) {
    assert.ok(r in RECURSOS, `${r} existe na matriz`);
    assert.ok(new RegExp(`recursoLiberado\\('${r}'\\)\\)\\{accessGuard\\('[a-z]+','${r}'\\)`).test(html), `${r}: a tela confere o plano e mostra a oferta`);
  }
});

test("o Gratuito (a isca, #35) abre o Kanban, os Contatos e a Agenda; sem Ranking, WhatsApp, IA nem Propostas", () => {
  // Decisão do Leandro (07/11/2026): a escada desceu um degrau e o Gratuito
  // ficou só com o Kanban e a Agenda. O cadeado no HTML continua certo: quem
  // acende é o applyPlan, a partir do que o servidor liberou. O que este teste
  // tranca é a REGRA — mudar de novo tem que ser uma mudança consciente.
  const livres = (Object.keys(RECURSOS) as (keyof typeof RECURSOS)[]).filter((k) => planoAtende("free", RECURSOS[k].minimo));
  assert.deepEqual(livres.sort(), ["agenda", "contatos", "kanban"]);
  assert.equal(RECURSOS.ranking.minimo, "pro");
  for (const r of ["whatsapp", "b2bai", "propostas", "ranking"] as const) assert.notEqual(RECURSOS[r].minimo, "free", r);
});

test("nenhum item pago ficou com crachá de plano errado ao lado", () => {
  // O Copilot tinha um selo "PRO" escrito à mão enquanto a matriz dizia outra
  // coisa. Selo de plano no HTML é uma terceira cópia da regra: ou ele sai, ou
  // vira a próxima divergência.
  const paraPro = Object.entries(RECURSOS)
    .filter(([, d]) => d.minimo === "pro")
    .map(([k]) => k);
  for (const linha of nav.split("\n")) {
    if (!linha.includes(">PRO<")) continue;
    const dono = [...linha.matchAll(/accessGuard\('[a-z0-9_]+','([a-z0-9_]+)'\)/g)].map((m) => m[1]!);
    for (const r of dono) {
      assert.ok(paraPro.includes(r), `o item de ${r} mostra o selo PRO, mas a matriz diz ${RECURSOS[r as keyof typeof RECURSOS].minimo}`);
    }
  }
});
