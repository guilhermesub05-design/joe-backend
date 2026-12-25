import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { FASES, saudeDaImplantacao, nivelDoScore, lerAtualizacao, lerContato, resumoDasImplantacoes } from "./cs-regras.ts";

const D = (s: string) => new Date(s);
const agora = D("2026-10-20T12:00:00-03:00");

describe("o health score", () => {
  test("recém-ganho, com contato e kick-off marcado: 100, saudável, sem motivo", () => {
    const s = saudeDaImplantacao({ fase: "kickoff", faseDesde: D("2026-10-19T10:00:00-03:00"), ganhoEm: D("2026-10-19T10:00:00-03:00"), ultimoContatoEm: null, sentimento: null, kickoffEm: null }, agora);
    assert.deepEqual([s.score, s.nivel, s.motivos.length, s.dias_na_fase], [100, "saudavel", 0, 1]);
  });
  test("parado no kick-off, sem data e sem contato: cada motivo com os seus pontos", () => {
    // 12 dias na fase (prazo 7 → 5 × 3 = 15), 12 sem contato (5 × 2 = 10), sem data (15).
    const s = saudeDaImplantacao({ fase: "kickoff", faseDesde: D("2026-10-08T12:00:00-03:00"), ganhoEm: D("2026-10-08T12:00:00-03:00"), ultimoContatoEm: null, sentimento: null, kickoffEm: null }, agora);
    assert.deepEqual(s.motivos.map((m) => m.pontos), [15, 10, 15]);
    assert.equal(s.score, 60);
    assert.equal(s.nivel, "atencao");
    assert.match(s.motivos[0]!.texto, /Há 12 dias em Aguardando Kick-off — o prazo é de 7/);
    assert.match(s.motivos[1]!.texto, /Nenhum contato registrado desde a venda/);
  });
  test("os tetos: fase até 40, contato até 30; insatisfeito tira 30 → risco", () => {
    const s = saudeDaImplantacao({ fase: "treinamento", faseDesde: D("2026-07-01T12:00:00-03:00"), ganhoEm: D("2026-06-01T12:00:00-03:00"), ultimoContatoEm: D("2026-07-01T12:00:00-03:00"), sentimento: "negativo", kickoffEm: "2026-06-05" }, agora);
    assert.deepEqual(s.motivos.map((m) => m.pontos), [40, 30, 30]);
    assert.equal(s.score, 0);
    assert.equal(s.nivel, "risco");
  });
  test("adoção concluída: prazo e contato não contam mais, só o sentimento", () => {
    const s = saudeDaImplantacao({ fase: "adocao", faseDesde: D("2026-01-01T12:00:00-03:00"), ganhoEm: D("2025-12-01T12:00:00-03:00"), ultimoContatoEm: null, sentimento: "neutro", kickoffEm: null }, agora);
    assert.deepEqual([s.score, s.motivos.length], [90, 1]);
  });
  test("as faixas: 70 saudável, 40 atenção, abaixo risco", () => {
    assert.deepEqual([nivelDoScore(70), nivelDoScore(69), nivelDoScore(40), nivelDoScore(39)], ["saudavel", "atencao", "atencao", "risco"]);
    assert.deepEqual(FASES.map((f) => f.id), ["kickoff", "treinamento", "configuracao", "adocao"]);
  });
});

describe("o que a tela manda", () => {
  test("só os campos que vieram; vazio vira null", () => {
    assert.deepEqual(lerAtualizacao({ fase: "treinamento" }, "2026-10-20"), { ok: true, valor: { fase: "treinamento" } });
    assert.deepEqual(lerAtualizacao({ responsavel_id: "", kickoff_em: "", sentimento: "", notas: "  " }, "2026-10-20"), { ok: true, valor: { responsavelId: null, kickoffEm: null, sentimento: null, notas: null } });
    assert.deepEqual(lerAtualizacao({ responsavel_id: "12", kickoff_em: "2026-10-27", sentimento: "positivo", notas: " ok " }, "2026-10-20"), { ok: true, valor: { responsavelId: 12, kickoffEm: "2026-10-27", sentimento: "positivo", notas: "ok" } });
  });
  test("recusa o que não existe", () => {
    for (const b of [{ fase: "vendida" }, { responsavel_id: "x" }, { kickoff_em: "31/10/2026" }, { kickoff_em: "2026-02-30" }, { kickoff_em: "2031-01-01" }, { sentimento: "feliz" }, { notas: "x".repeat(4001) }, {}]) {
      assert.equal(lerAtualizacao(b as Record<string, unknown>, "2026-10-20").ok, false, JSON.stringify(b).slice(0, 40));
    }
  });
  test("o contato: canal conhecido (outro por padrão) e o texto", () => {
    assert.deepEqual(lerContato({ texto: " Ligou para alinhar o kick-off " }), { ok: true, valor: { canal: "outro", texto: "Ligou para alinhar o kick-off" } });
    assert.equal(lerContato({ canal: "whatsapp", texto: "" }).ok, false);
    assert.equal(lerContato({ canal: "pombo", texto: "oi" }).ok, false);
  });
});

test("o resumo do topo: ativas, risco, atenção, kick-off sem data e concluídas no mês", () => {
  const saude = (n: "saudavel" | "atencao" | "risco") => ({ score: 0, nivel: n, motivos: [], dias_na_fase: 0, dias_sem_contato: 0 });
  const r = resumoDasImplantacoes([
    { fase: "kickoff", kickoffEm: null, concluidaDia: null, saude: saude("risco") },
    { fase: "kickoff", kickoffEm: "2026-10-22", concluidaDia: null, saude: saude("saudavel") },
    { fase: "configuracao", kickoffEm: null, concluidaDia: null, saude: saude("atencao") },
    { fase: "adocao", kickoffEm: null, concluidaDia: "2026-10-03", saude: saude("risco") },
    { fase: "adocao", kickoffEm: null, concluidaDia: "2026-09-29", saude: saude("saudavel") },
  ], "2026-10-20");
  assert.deepEqual(r, { ativas: 3, risco: 1, atencao: 1, aguardando_kickoff: 2, kickoff_sem_data: 1, concluidas_mes: 1 });
});
