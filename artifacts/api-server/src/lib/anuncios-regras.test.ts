import { test } from "node:test";
import assert from "node:assert/strict";
import { leadsDoAnuncio, chaveDoTelefone, chaveDoCampo } from "./anuncios-regras.ts";

test("Meta pelo Zapier: os campos do formulário, a plataforma, a campanha e as perguntas extras na observação (sem ids)", () => {
  const r = leadsDoAnuncio({
    id: "1234567890", created_time: "2026-10-30T15:00:00+0000", ad_id: "99", ad_name: "Vídeo depoimento", adset_name: "Engenheiros BH",
    campaign_id: "88", campaign_name: "Black Friday Leads", form_name: "Orçamento", is_organic: "false", platform: "ig",
    full_name: "Ana Reis", email: "ANA@REIS.COM.BR", phone_number: "+5531991727502", company_name: "Reis Engenharia",
    "Qual o tamanho da sua equipe?": "11 a 50",
  }, "meta");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.teste, false);
  const l = r.leads[0]!;
  assert.deepEqual({ ...l, mensagem: undefined }, {
    nome: "Ana Reis", email: "ana@reis.com.br", telefone: "+5531991727502", empresa: "Reis Engenharia", cargo: null, mensagem: undefined,
    origem: "Meta Ads (Instagram)", fonte: "meta", utmSource: "instagram", utmMedium: "paid_social", utmCampaign: "black friday leads",
    utmContent: "vídeo depoimento", utmTerm: "engenheiros bh", externo: "1234567890",
  });
  assert.equal(l.mensagem, "Formulário: Orçamento\nQual o tamanho da sua equipe?: 11 a 50");
});

test("Meta pelo Make/n8n: o lead como a API da Meta manda (field_data), sem dizer a origem no endereço", () => {
  const r = leadsDoAnuncio({ id: "777", platform: "fb", field_data: [{ name: "full_name", values: ["Bruno Lima"] }, { name: "email", values: ["bruno@lima.com.br"] }, { name: "cidade", values: ["Contagem"] }] });
  assert.equal(r.ok && r.fonte, "meta");
  if (!r.ok) return;
  assert.equal(r.leads[0]!.origem, "Meta Ads (Facebook)");
  assert.equal(r.leads[0]!.empresa, "Bruno Lima");
  assert.equal(r.leads[0]!.mensagem, "Cidade: Contagem");
});

test("Google Ads: as colunas do formulário; o envio de teste não vira lead; a chave nunca vai para a observação", () => {
  const corpo = {
    lead_id: "TeSter-123", api_version: "1.0", form_id: 40000000000, campaign_id: 12345678901, google_key: "anu_chave", is_test: false, gcl_id: "gcl-1",
    user_column_data: [
      { column_name: "Full Name", string_value: "Carla Dias", column_id: "FULL_NAME" },
      { column_name: "User Email", string_value: "carla@dias.com.br", column_id: "EMAIL" },
      { column_name: "User Phone", string_value: "+55 31 98888-7777", column_id: "PHONE_NUMBER" },
      { column_name: "Qual serviço você procura?", string_value: "Consultoria fiscal", column_id: "SERVICE" },
    ],
  };
  const r = leadsDoAnuncio(corpo);
  assert.equal(r.ok && r.fonte, "google");
  if (!r.ok) return;
  const l = r.leads[0]!;
  assert.equal(l.nome, "Carla Dias"); assert.equal(l.email, "carla@dias.com.br"); assert.equal(l.origem, "Google Ads");
  assert.equal(l.utmSource, "google"); assert.equal(l.utmMedium, "cpc"); assert.equal(l.utmCampaign, "12345678901"); assert.equal(l.externo, "TeSter-123");
  assert.equal(l.mensagem, "Qual serviço você procura?: Consultoria fiscal");
  const t = leadsDoAnuncio({ ...corpo, is_test: true });
  assert.deepEqual(t, { ok: true, teste: true, fonte: "google", leads: [] });
});

test("RD Station: cada lead da conversão, com a origem do tráfego e as respostas do formulário (sem o cadastro todo)", () => {
  const r = leadsDoAnuncio({ leads: [{
    uuid: "c2f3", email: "duda@prado.com.br", name: "Duda Prado", company: "Prado Alimentos", job_title: "Compras", personal_phone: "(31) 3333-4444",
    city: "Belo Horizonte", bio: "longa", public_url: "http://rd/x", lead_stage: "Lead", fit_score: "a", tags: ["x"],
    last_conversion: { content: { identificador: "orcamento-site", nome: "Duda Prado", email_lead: "duda@prado.com.br", "Quantas lojas?": "3", traffic_source: "google" },
      conversion_origin: { source: "Google", medium: "cpc", campaign: "Marca", channel: "Paid Search" } },
  }] });
  assert.equal(r.ok && r.fonte, "rd");
  if (!r.ok) return;
  const l = r.leads[0]!;
  assert.equal(l.origem, "RD Station"); assert.equal(l.cargo, "Compras"); assert.equal(l.telefone, "(31) 3333-4444");
  assert.equal(l.utmSource, "google"); assert.equal(l.utmMedium, "cpc"); assert.equal(l.utmCampaign, "marca"); assert.equal(l.externo, "c2f3");
  assert.equal(l.mensagem, "Conversão no RD Station: orcamento-site\nCidade: Belo Horizonte\nQuantas lojas?: 3");
});

test("Sem e-mail nem telefone não entra; e-mail torto é ignorado se houver telefone; nome vem do e-mail se faltar", () => {
  assert.deepEqual(leadsDoAnuncio({ full_name: "Sem Contato" }), { ok: false, erro: "O lead chegou sem e-mail e sem telefone: não há como falar com ele." });
  const r = leadsDoAnuncio({ nome: "Eva", email: "eva@", telefone: "31999990000" });
  assert.equal(r.ok && r.leads[0]!.email, null);
  const s = leadsDoAnuncio({ email: "joao.silva@x.com" });
  assert.equal(s.ok && s.leads[0]!.nome, "joao.silva");
  assert.equal(s.ok && s.leads[0]!.origem, "Anúncio");
});

test("O mesmo telefone com e sem 55 e com o 9 a mais vira a mesma chave", () => {
  assert.equal(chaveDoTelefone("+55 31 99172-7502"), "3191727502");
  assert.equal(chaveDoTelefone("31991727502"), "3191727502");
  assert.equal(chaveDoTelefone("(31) 9172-7502"), "3191727502");
  assert.equal(chaveDoTelefone("12345"), null);
  assert.equal(chaveDoCampo("Qual o seu Cargo?"), "qual_o_seu_cargo");
});
