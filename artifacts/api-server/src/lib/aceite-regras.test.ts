import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  codigoCurto, codigoDoDocumento, codigoHexValido, cpfValido, dataHoraDeBrasilia, documentoDaProposta, emailValido, formatarCpf,
  hojeEmSaoPaulo, mascararCpf, nomeDoComprovante, nomeValido, reais, situacaoDoAceite,
} from "./aceite-regras.ts";
import { larguraDoTexto, paraWinAnsi, quebrarLinhas } from "./pdf-simples.ts";
import { comprovanteDoAceite } from "./aceite-comprovante.ts";

test("CPF: os dígitos verificadores, com ou sem pontos; o mascarado mostra só o miolo", () => {
  assert.equal(cpfValido("529.982.247-25"), "52998224725");
  assert.equal(cpfValido("52998224725"), "52998224725");
  assert.equal(cpfValido("529.982.247-26"), null);
  assert.equal(cpfValido("111.111.111-11"), null);
  assert.equal(cpfValido("1234567890"), null);
  assert.equal(cpfValido(null), null);
  assert.equal(formatarCpf("52998224725"), "529.982.247-25");
  assert.equal(mascararCpf("52998224725"), "***.982.247-**");
});

test("nome completo e e-mail: o que passa e o que não passa", () => {
  assert.equal(nomeValido("  Ana   Lima  "), "Ana Lima");
  assert.equal(nomeValido("Maria de Souza"), "Maria de Souza");
  assert.equal(nomeValido("Ana"), null);
  assert.equal(nomeValido("A B"), null);
  assert.equal(nomeValido("Ana <b>Lima</b>"), null);
  assert.equal(nomeValido("Ana http://x.com"), null);
  assert.equal(emailValido(" Ana@Reis.com.br "), "ana@reis.com.br");
  assert.equal(emailValido("ana@reis"), null);
  assert.equal(emailValido("ana reis@x.com"), null);
});

test("o código do documento: o mesmo documento dá o mesmo código; mudar qualquer coisa muda", () => {
  const anexos = [{ nome: "contrato.pdf", tamanho: 1000, sha256: "a".repeat(64) }];
  const base = { tipo: "proposta", titulo: "Proposta Reis", empresa: "Reis Engenharia", valor: "8000", validade: "2026-12-15", conteudo: "Escopo.\r\nItem 1" };
  const c = codigoDoDocumento(documentoDaProposta(base, "Acme Teste", anexos));
  assert.match(c, /^[0-9a-f]{64}$/);
  // Formas diferentes do mesmo valor e da mesma quebra de linha.
  assert.equal(codigoDoDocumento(documentoDaProposta({ ...base, valor: 8000, conteudo: "Escopo.\nItem 1" }, "Acme Teste", anexos)), c);
  assert.equal(codigoDoDocumento(documentoDaProposta({ ...base, valor: "8000.00" }, "Acme Teste", anexos)), c);
  for (const muda of [{ valor: "8000.01" }, { validade: "2026-12-16" }, { conteudo: "Escopo.\nItem 2" }, { titulo: "Proposta Reis 2" }, { empresa: "Outra" }, { tipo: "contrato" }]) {
    assert.notEqual(codigoDoDocumento(documentoDaProposta({ ...base, ...muda }, "Acme Teste", anexos)), c, JSON.stringify(muda));
  }
  assert.notEqual(codigoDoDocumento(documentoDaProposta(base, "Acme", anexos)), c);
  assert.notEqual(codigoDoDocumento(documentoDaProposta(base, "Acme Teste", [{ ...anexos[0]!, sha256: "b".repeat(64) }])), c);
  assert.notEqual(codigoDoDocumento(documentoDaProposta(base, "Acme Teste", [])), c);
  assert.equal(codigoCurto("2cd3facafb61718825f614e80f8890664dc817f34cf9d1f942ff1b61ce143ae8"), "2CD3-FACA-FB61-7188-25F6");
  assert.equal(codigoHexValido(c.toUpperCase()), c);
  assert.equal(codigoHexValido("xyz"), null);
});

test("pode aceitar: a aceita, a recusada e a vencida não; no dia da validade ainda pode", () => {
  const hoje = "2026-10-25";
  assert.deepEqual(situacaoDoAceite({ status: "enviado", validade: "2026-12-15", aceita: false, hoje }), { pode: true });
  assert.deepEqual(situacaoDoAceite({ status: "rascunho", validade: null, aceita: false, hoje }), { pode: true });
  assert.deepEqual(situacaoDoAceite({ status: "aprovado", validade: "2026-10-25", aceita: false, hoje }), { pode: true });
  assert.equal((situacaoDoAceite({ status: "enviado", validade: "2026-10-24", aceita: false, hoje }) as { motivo: string }).motivo, "vencida");
  assert.match((situacaoDoAceite({ status: "enviado", validade: "2026-10-24", aceita: false, hoje }) as { texto: string }).texto, /venceu em 24\/10\/2026/);
  assert.equal((situacaoDoAceite({ status: "rejeitado", validade: null, aceita: false, hoje }) as { motivo: string }).motivo, "recusada");
  assert.equal((situacaoDoAceite({ status: "enviado", validade: null, aceita: true, hoje }) as { motivo: string }).motivo, "aceita");
  assert.match((situacaoDoAceite({ tipo: "contrato", status: "enviado", validade: null, aceita: true, hoje }) as { texto: string }).texto, /Este contrato já foi aceito/);
});

test("as datas em Brasília e o valor em reais", () => {
  assert.equal(hojeEmSaoPaulo(new Date("2026-10-25T02:30:00Z")), "2026-10-24");
  assert.equal(hojeEmSaoPaulo(new Date("2026-10-25T03:30:00Z")), "2026-10-25");
  assert.equal(dataHoraDeBrasilia(new Date("2026-10-25T17:03:12Z")), "25/10/2026 às 14:03:12 (horário de Brasília)");
  assert.equal(reais(8000), "R$ 8.000,00");
  assert.equal(reais("1234567.5"), "R$ 1.234.567,50");
  assert.equal(nomeDoComprovante({ tipo: "contrato", id: 7 }), "comprovante-aceite-contrato-7.pdf");
});

test("PDF: o português cabe no WinAnsi; seta vira texto, emoji some; a quebra respeita a largura", () => {
  assert.equal(paraWinAnsi("ação → ✓ 🚀 ă"), "ação -> v  a");
  assert.equal(paraWinAnsi("“aspas” — e…"), "\x93aspas\x94 \x97 e\x85");
  const linhas = quebrarLinhas(paraWinAnsi("palavra ".repeat(40) + "X".repeat(120)), "normal", 10, 200);
  for (const l of linhas) assert.ok(larguraDoTexto(l, "normal", 10) <= 200, l);
  assert.ok(linhas.length > 5);
});

test("o comprovante em PDF: um PDF inteiro (xref certo) com quem aceitou, o CPF mascarado e o código", () => {
  const doc = documentoDaProposta({ tipo: "proposta", titulo: "Proposta Reis", empresa: "Reis Engenharia", valor: "8000", validade: "2026-12-15", conteudo: "Escopo da obra.\n".repeat(120) }, "Acme Teste", [{ nome: "contrato.pdf", tamanho: 254000, sha256: "a".repeat(64) }]);
  const codigo = codigoDoDocumento(doc);
  const pdf = comprovanteDoAceite({ propostaId: 42, doc, codigo, link: "https://joeapp.com.br/proposta/abc", aceite: { nome: "Ana Lima Souza", email: "ana@reis.com.br", cpf: "52998224725", ip: "189.10.20.30", navegador: "Chrome no Android", em: new Date("2026-10-25T17:03:12Z") } });
  const bruto = pdf.toString("latin1");
  assert.ok(bruto.startsWith("%PDF-1.4\n"));
  assert.ok(bruto.endsWith("%%EOF\n"));
  const inicioXref = Number(bruto.match(/startxref\n(\d+)\n%%EOF\n$/)![1]);
  assert.equal(bruto.slice(inicioXref, inicioXref + 4), "xref");
  const entradas = [...bruto.slice(inicioXref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  entradas.forEach((pos, i) => assert.equal(bruto.slice(pos, pos + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`, `objeto ${i + 1}`));
  // O texto de verdade, se o pdftotext estiver na máquina.
  let texto = "";
  const pasta = mkdtempSync(path.join(tmpdir(), "comprovante-"));
  try {
    writeFileSync(path.join(pasta, "c.pdf"), pdf);
    texto = execFileSync("pdftotext", ["-layout", path.join(pasta, "c.pdf"), "-"], { encoding: "utf8" });
  } catch { /* sem o pdftotext: fica só a estrutura */ } finally { rmSync(pasta, { recursive: true, force: true }); }
  if (texto) {
    for (const t of ["COMPROVANTE DE ACEITE", "Ana Lima Souza", "***.982.247-**", "25/10/2026 às 14:03:12", "189.10.20.30", codigoCurto(codigo), codigo.slice(0, 32), "R$ 8.000,00", "15/12/2026", "contrato.pdf"]) {
      assert.ok(texto.includes(t), `faltou "${t}" no PDF`);
    }
    assert.ok(!texto.includes("52998224725") && !texto.includes("529.982.247-25"), "o CPF inteiro não sai no comprovante");
  }
});
