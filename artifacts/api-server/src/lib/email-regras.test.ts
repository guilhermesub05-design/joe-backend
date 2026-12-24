import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ANEXOS_MAX_BYTES, assuntoCom, criterioDoContato, empresaDoEndereco, enderecosDoParametro, cabecalhoDoAnexo, caminhoDaPasta, comoEntregar, criterioDeBusca, enderecoDe, faixaDaPagina, hostValido,
  idDeMensagem, ipInterno, lerAnexosParaEnviar, lerManterAnexos, nomeDeArquivo, pastaDoParametro, portaPermitida, referencias,
  responderATodos, textoDaBusca, uidsDaPagina,
} from "./email-regras.ts";

describe("as pastas", () => {
  const gmail = [{ path: "INBOX" }, { path: "[Gmail]/Todos os e-mails", specialUse: "\\All" }, { path: "[Gmail]/Rascunhos", specialUse: "\\Drafts" },
    { path: "[Gmail]/Com estrela", specialUse: "\\Flagged" }, { path: "[Gmail]/Lixeira", specialUse: "\\Trash" }];
  const dovecot = [{ path: "INBOX" }, { path: "Archive", specialUse: "\\Archive" }, { path: "Junk", specialUse: "\\Junk" }, { path: "Sent", specialUse: "\\Sent" }];
  test("cada pasta lógica acha o caminho pelo special-use; o Arquivo do Gmail é o Todos os e-mails", () => {
    assert.equal(caminhoDaPasta("archive", gmail), "[Gmail]/Todos os e-mails");
    assert.equal(caminhoDaPasta("archive", dovecot), "Archive");
    assert.equal(caminhoDaPasta("drafts", gmail), "[Gmail]/Rascunhos");
    assert.equal(caminhoDaPasta("spam", gmail), null, "sem a pasta, null (a barra lateral esconde)");
    assert.equal(caminhoDaPasta("inbox", []), "INBOX");
    assert.equal(pastaDoParametro("DRAFTS"), "drafts");
    assert.equal(pastaDoParametro("../etc"), "inbox");
  });
});

describe("a busca e a paginação", () => {
  test("no Gmail, a busca do próprio Gmail; nos outros, assunto, remetente, destinatário ou corpo", () => {
    assert.deepEqual(criterioDeBusca("has:attachment proposta", true), { gmraw: "has:attachment proposta" });
    assert.deepEqual(criterioDeBusca("proposta", false), { or: [{ subject: "proposta" }, { from: "proposta" }, { to: "proposta" }, { body: "proposta" }] });
    assert.equal(criterioDeBusca("", true), null);
    assert.equal(textoDaBusca("  pro\u0000posta \n x ".padEnd(300, "a")).length, 200);
    assert.equal(textoDaBusca(" a\tb "), "a b");
  });
  test("a página 0 traz as 30 mais novas; a última diz que não há mais", () => {
    assert.deepEqual(faixaDaPagina(75, 0), { inicio: 46, fim: 75, mais: true });
    assert.deepEqual(faixaDaPagina(75, 2), { inicio: 1, fim: 15, mais: false });
    assert.equal(faixaDaPagina(75, 3), null);
    assert.equal(faixaDaPagina(0, 0), null);
    assert.deepEqual(uidsDaPagina([5, 90, 7, 40], 0, 3), { uids: [90, 40, 7], mais: true });
    assert.deepEqual(uidsDaPagina([5, 90, 7, 40], 1, 3), { uids: [5], mais: false });
  });
});

describe("os anexos", () => {
  test("foto e PDF abrem no navegador; HTML, SVG e o resto só baixam (sem rodar nada)", () => {
    assert.deepEqual(comoEntregar("application/pdf"), { tipo: "application/pdf", disposicao: "inline" });
    assert.deepEqual(comoEntregar("IMAGE/PNG; name=x"), { tipo: "image/png", disposicao: "inline" });
    for (const t of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/javascript", undefined]) {
      assert.deepEqual(comoEntregar(t), { tipo: "application/octet-stream", disposicao: "attachment" }, String(t));
    }
  });
  test("o nome do arquivo: sem caminho, sem controle; no cabeçalho, ASCII de reserva e UTF-8", () => {
    assert.equal(nomeDeArquivo("../../etc/passwd"), "passwd");
    assert.equal(nomeDeArquivo("C:\\docs\\Proposta\u0007.pdf"), "Proposta.pdf");
    assert.equal(nomeDeArquivo("..."), "anexo");
    assert.equal(cabecalhoDoAnexo("Orçamento \"final\".pdf", "inline"), "inline; filename=\"Orcamento _final_.pdf\"; filename*=UTF-8''Or%C3%A7amento%20%22final%22.pdf");
  });
  test("os anexos para enviar: base64 conferido, nome limpo, tipo conferido; 18 MB no total", () => {
    const ok = lerAnexosParaEnviar([{ nome: "a/b.txt", tipo: "text/plain", base64: Buffer.from("olá").toString("base64") }, { nome: "x", tipo: "evil type", base64: "data:x;base64,AAAA" }]);
    assert.ok("anexos" in ok);
    assert.equal(ok.anexos[0]!.filename, "b.txt");
    assert.equal(ok.anexos[0]!.content.toString(), "olá");
    assert.equal(ok.anexos[1]!.contentType, "application/octet-stream");
    assert.equal(ok.bytes, 7);
    assert.ok("erro" in lerAnexosParaEnviar([{ nome: "x", base64: "não é base64!" }]));
    assert.ok("erro" in lerAnexosParaEnviar("x"));
    const grande = Buffer.alloc(10 * 1024 * 1024).toString("base64");
    const r = lerAnexosParaEnviar([{ nome: "a", base64: grande }, { nome: "b", base64: grande }]);
    assert.ok("erro" in r && /18 MB/.test(r.erro));
    assert.ok("erro" in lerAnexosParaEnviar([{ nome: "a", base64: "AAAA" }], ANEXOS_MAX_BYTES), "conta o que já veio de outra mensagem");
    assert.deepEqual(lerAnexosParaEnviar(undefined), { anexos: [], bytes: 0 });
  });
  test("os anexos que vão junto (Encaminhar, rascunho): uid, pasta e índices conferidos", () => {
    assert.deepEqual(lerManterAnexos({ uid: 12, folder: "drafts", indices: [0, 2, 2, -1, "x", 1] }), { uid: 12, pasta: "drafts", indices: [0, 2, 1] });
    assert.equal(lerManterAnexos({ uid: 0, indices: [0] }), null);
    assert.equal(lerManterAnexos({ uid: 5, indices: [] }), null);
  });
});

describe("responder", () => {
  test("responder a todos: o Reply-To (ou quem escreveu) no Para; os demais em Cc, sem a minha conta e sem repetir", () => {
    const r = responderATodos({ from: ["Ana <ana@cliente.com>"], replyTo: ["vendas@cliente.com"], to: ["eu@joe.com", "Beto <beto@cliente.com>"], cc: ["ANA@cliente.com", "carla@x.com"] }, "Eu <EU@joe.com>");
    assert.deepEqual(r, { to: ["vendas@cliente.com"], cc: ["Beto <beto@cliente.com>", "ANA@cliente.com", "carla@x.com"] });
    assert.deepEqual(responderATodos({ from: ["ana@c.com"], to: ["eu@joe.com"], cc: [] }, "eu@joe.com"), { to: ["ana@c.com"], cc: [] });
    assert.deepEqual(responderATodos({ from: ["Eu <eu@joe.com>"], to: ["ana@c.com", "beto@c.com"], cc: ["carla@c.com"] }, "eu@joe.com"),
      { to: ["ana@c.com", "beto@c.com"], cc: ["carla@c.com"] }, "a mensagem que eu mandei: o Para volta a ser quem recebeu");
    assert.equal(enderecoDe("Nome <A@B.com.br>"), "a@b.com.br");
  });
  test("Re:/Fwd: sem empilhar; Message-ID e referências conferidos", () => {
    assert.equal(assuntoCom("Re", "RES: Proposta"), "RES: Proposta");
    assert.equal(assuntoCom("Re", "Proposta"), "Re: Proposta");
    assert.equal(assuntoCom("Fwd", "ENC: x"), "ENC: x");
    assert.equal(assuntoCom("Fwd", ""), "Fwd: (sem assunto)");
    assert.equal(idDeMensagem("<abc.123@mail.gmail.com>"), "<abc.123@mail.gmail.com>");
    assert.equal(idDeMensagem("<a b@c>"), null);
    assert.equal(idDeMensagem("abc@d"), null);
    assert.deepEqual(referencias("<a@b> lixo <c@d>"), ["<a@b>", "<c@d>"]);
  });
});

describe("o e-mail na ficha do cliente", () => {
  test("os endereços do contato: válidos, minúsculos, sem repetir, até 5; a busca pega de, para e cópia", () => {
    assert.deepEqual(enderecosDoParametro("Ana@Cliente.com, x, ana@cliente.com; b@c.com.br <script>"), ["ana@cliente.com", "b@c.com.br"]);
    assert.equal(enderecosDoParametro(Array.from({ length: 9 }, (_, i) => `a${i}@x.com`)).length, 5);
    assert.deepEqual(criterioDoContato(["a@x.com"], true), { gmraw: "{from:a@x.com to:a@x.com cc:a@x.com}" });
    assert.deepEqual(criterioDoContato(["a@x.com", "b@y.com"], false), { or: [{ from: "a@x.com" }, { to: "a@x.com" }, { cc: "a@x.com" }, { from: "b@y.com" }, { to: "b@y.com" }, { cc: "b@y.com" }] });
    assert.equal(criterioDoContato([], false), null);
  });
  test("a empresa pelo domínio do e-mail (nunca pelos gratuitos)", () => {
    assert.equal(empresaDoEndereco("contato@padaria-pao-dourado.com.br"), "Padaria Pao Dourado");
    assert.equal(empresaDoEndereco("ana@vendas.acme.com"), "Acme");
    assert.equal(empresaDoEndereco("ze@gmail.com"), "");
    assert.equal(empresaDoEndereco("ze@uol.com.br"), "");
  });
});

describe("o servidor próprio de e-mail", () => {
  test("só portas de e-mail; nunca a rede interna; host sem esquema nem caminho", () => {
    assert.ok(portaPermitida("imap", 993) && portaPermitida("smtp", 587) && !portaPermitida("imap", 22) && !portaPermitida("smtp", 5432));
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.0.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.ok(ipInterno(ip), ip);
    for (const ip of ["8.8.8.8", "177.12.3.4", "172.32.0.1", "2804:14c::1"]) assert.ok(!ipInterno(ip), ip);
    assert.equal(hostValido("IMAP.Hostinger.com"), "imap.hostinger.com");
    assert.equal(hostValido("imap://x.com"), null);
    assert.equal(hostValido("x.com:993"), null);
    assert.equal(hostValido("localhost"), null);
  });
});
