import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  decidir,
  ferramentasVisiveis,
  conferirCatalogo,
  resumirChamada,
  type Ferramenta,
} from "./politica.ts";

const CATALOGO: Ferramenta[] = [
  { nome: "ler_funil", nivel: "leitura", descricao: "Lista os negócios do funil com estágio e valor." },
  { nome: "ler_lead", nivel: "leitura", descricao: "Abre a ficha completa de um lead." },
  { nome: "mover_card", nivel: "escrita", descricao: "Move um negócio para outra coluna do Kanban." },
  { nome: "anotar_lead", nivel: "escrita", descricao: "Grava uma anotação no histórico do lead." },
  { nome: "enviar_whatsapp", nivel: "externo", descricao: "Envia uma mensagem de WhatsApp para o lead." },
  { nome: "enviar_email", nivel: "externo", descricao: "Envia um e-mail para o lead." },
];

describe("decidir — a trava", () => {
  test("REGRA DE OURO: nada sai para o cliente sem confirmação", () => {
    for (const nome of ["enviar_whatsapp", "enviar_email"]) {
      const d = decidir({ nome, catalogo: CATALOGO, modo: "externo" });
      assert.equal(d.acao, "confirmar", nome);
      assert.match((d as { motivo: string }).motivo, /não tem como desfazer/i);
    }
  });

  test("ler nunca pede confirmação no modo padrão", () => {
    for (const nome of ["ler_funil", "ler_lead"]) {
      assert.equal(decidir({ nome, catalogo: CATALOGO, modo: "externo" }).acao, "executar", nome);
    }
  });

  test("mexer no CRM corre solto no modo padrão — é reversível e não sai daqui", () => {
    assert.equal(decidir({ nome: "mover_card", catalogo: CATALOGO, modo: "externo" }).acao, "executar");
    assert.equal(decidir({ nome: "anotar_lead", catalogo: CATALOGO, modo: "externo" }).acao, "executar");
  });

  test("FALHA FECHADO: ferramenta que não existe é recusada, não executada", () => {
    // O modelo inventa nome de ferramenta. Acontece. A resposta certa é não.
    const d = decidir({ nome: "apagar_tudo", catalogo: CATALOGO, modo: "externo" });
    assert.equal(d.acao, "recusar");
    assert.match((d as { motivo: string }).motivo, /não existe/i);
  });

  test("FALHA FECHADO: nome parecido não passa por semelhança", () => {
    for (const quase of ["enviar_whats", "ENVIAR_WHATSAPP", "enviar_whatsapp ", "ler_funil2"]) {
      assert.equal(decidir({ nome: quase, catalogo: CATALOGO, modo: "externo" }).acao, "recusar", quase);
    }
  });

  test("ferramenta desligada pela empresa é recusada, mesmo sendo só leitura", () => {
    const d = decidir({ nome: "ler_funil", catalogo: CATALOGO, modo: "externo", desativadas: ["ler_funil"] });
    assert.equal(d.acao, "recusar");
    assert.match((d as { motivo: string }).motivo, /desligada/i);
  });

  test('no modo "escrita", até mover um card pede confirmação', () => {
    assert.equal(decidir({ nome: "mover_card", catalogo: CATALOGO, modo: "escrita" }).acao, "confirmar");
    assert.equal(decidir({ nome: "enviar_whatsapp", catalogo: CATALOGO, modo: "escrita" }).acao, "confirmar");
    assert.equal(decidir({ nome: "ler_funil", catalogo: CATALOGO, modo: "escrita" }).acao, "executar",
      "ler continua livre — senão o agente vira formulário");
  });

  test('no modo "nenhum", ferramenta inexistente CONTINUA recusada', () => {
    // O modo solto dispensa confirmação, não a existência da ferramenta.
    assert.equal(decidir({ nome: "enviar_whatsapp", catalogo: CATALOGO, modo: "nenhum" }).acao, "executar");
    assert.equal(decidir({ nome: "inventada", catalogo: CATALOGO, modo: "nenhum" }).acao, "recusar");
    assert.equal(
      decidir({ nome: "ler_funil", catalogo: CATALOGO, modo: "nenhum", desativadas: ["ler_funil"] }).acao,
      "recusar",
      "desligada continua desligada",
    );
  });

  test("catálogo vazio não deixa nada passar", () => {
    assert.equal(decidir({ nome: "ler_funil", catalogo: [], modo: "nenhum" }).acao, "recusar");
  });
});

describe("ferramentasVisiveis", () => {
  test("o modelo não vê o que a empresa desligou", () => {
    const v = ferramentasVisiveis(CATALOGO, ["enviar_whatsapp", "enviar_email"]);
    assert.deepEqual(v.map((f) => f.nome), ["ler_funil", "ler_lead", "mover_card", "anotar_lead"]);
  });

  test("sem desligadas, vê tudo", () => {
    assert.equal(ferramentasVisiveis(CATALOGO).length, CATALOGO.length);
  });
});

describe("conferirCatalogo", () => {
  test("catálogo bom não tem problema", () => {
    assert.deepEqual(conferirCatalogo(CATALOGO), []);
  });

  test("pega nome repetido — senão uma ferramenta herda o nível da outra", () => {
    const ruim: Ferramenta[] = [
      ...CATALOGO,
      { nome: "ler_funil", nivel: "externo", descricao: "Um gêmeo maligno da leitura." },
    ];
    assert.match(conferirCatalogo(ruim).join(" "), /repetida/);
  });

  test("pega nome malformado e descrição vazia", () => {
    const ruim: Ferramenta[] = [
      { nome: "Ler-Funil", nivel: "leitura", descricao: "Descrição adequada aqui." },
      { nome: "ok_nome", nivel: "leitura", descricao: "curta" },
    ];
    const p = conferirCatalogo(ruim);
    assert.equal(p.length, 2);
    assert.match(p.join(" "), /inválido/);
    assert.match(p.join(" "), /descrição/);
  });
});

describe("resumirChamada — o que a pessoa lê antes de autorizar", () => {
  test("mostra para quem vai e a mensagem inteira", () => {
    const t = resumirChamada("enviar_whatsapp", {
      telefone: "5531999998888",
      mensagem: "Oi Maria, tudo bem? Passando pra saber da proposta.",
    });
    assert.match(t, /5531999998888/);
    assert.match(t, /Passando pra saber da proposta/);
  });

  test("corta texto gigante para o card não virar um muro", () => {
    const t = resumirChamada("enviar_email", { email: "a@b.com", corpo: "x".repeat(5000) });
    assert.ok(t.length < 600, `ficou com ${t.length} caracteres`);
    assert.match(t, /…$/);
  });

  test("sem argumentos conhecidos, ao menos diz qual ferramenta é", () => {
    assert.equal(resumirChamada("ler_funil", {}), "ler_funil");
  });

  test("aguenta argumento que não é texto", () => {
    const t = resumirChamada("mover_card", { lead_id: 42, lista: { id: 3, nome: "Ganho" } });
    assert.match(t, /42/);
    assert.match(t, /Ganho/);
  });
});
