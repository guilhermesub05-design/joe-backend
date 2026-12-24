// O comprovante do aceite em PDF: quem aceitou, quando, de onde, o código do
// documento e o documento aceito inteiro (o texto, o valor, a validade, os arquivos).
// Vai para o cliente e para o vendedor por e-mail, e fica para baixar na página da
// proposta e na lista de propostas do JOE.
import { PdfSimples, type Cor } from "./pdf-simples.ts";
import { codigoCurto, dataBr, dataHoraDeBrasilia, mascararCpf, reais, tamanhoDoArquivo, type DocumentoAceito } from "./aceite-regras.ts";

export type DadosDoComprovante = {
  propostaId: number;
  doc: DocumentoAceito;
  codigo: string;
  aceite: { nome: string; email: string; cpf: string; ip: string | null; navegador: string | null; em: Date };
  link: string | null;
};

const TINTA: Cor = [0.06, 0.09, 0.16];
const TINTA_2: Cor = [0.28, 0.33, 0.41];
const TINTA_3: Cor = [0.47, 0.53, 0.6];
const MARCA: Cor = [0.05, 0.45, 0.56];
const VERDE: Cor = [0.06, 0.46, 0.43];
const LINHA: Cor = [0.89, 0.91, 0.94];

export function comprovanteDoAceite(d: DadosDoComprovante): Buffer {
  const contrato = d.doc.tipo === "contrato";
  const nomeDoc = contrato ? "Contrato" : "Proposta";
  const pdf = new PdfSimples({
    titulo: `Comprovante de aceite — ${d.doc.titulo}`,
    rodape: (n, total) => ({ esquerda: `JOE · comprovante de aceite · ${nomeDoc.toLowerCase()} nº ${d.propostaId} · código ${codigoCurto(d.codigo)}`, direita: `página ${n} de ${total}` }),
  });
  const x = pdf.margem.esquerda, w = pdf.largura;

  // ── O cabeçalho ──
  pdf.texto("COMPROVANTE DE ACEITE", { fonte: "negrito", tamanho: 8.5, cor: MARCA, entrelinha: 14 });
  pdf.espaco(2);
  pdf.texto(d.doc.titulo || nomeDoc, { fonte: "negrito", tamanho: 18, entrelinha: 23 });
  pdf.espaco(2);
  pdf.texto(`${nomeDoc} ${d.doc.de ? `de ${d.doc.de} ` : ""}para ${d.doc.para}`, { tamanho: 11, cor: TINTA_2, entrelinha: 16 });
  pdf.espaco(14);

  // ── Quem aceitou (uma caixa: não quebra de página no meio) ──
  const pares: Array<[string, string]> = [
    ["Aceito por", d.aceite.nome],
    ["E-mail", d.aceite.email],
    ["CPF", mascararCpf(d.aceite.cpf)],
    ["Data e hora", dataHoraDeBrasilia(d.aceite.em)],
    ["Endereço IP", d.aceite.ip || "não informado"],
    ["Navegador", d.aceite.navegador || "não informado"],
  ];
  const rotuloW = 92, pad = 14, tam = 10, entre = 14.5;
  const linhasDosPares = pares.map(([, v]) => pdf.linhas(v, { tamanho: tam, largura: w - pad * 2 - rotuloW }));
  const alturaCaixa = pad + 18 + linhasDosPares.reduce((s, l) => s + l.length * entre, 0) + pad - 4;
  pdf.garantir(alturaCaixa);
  pdf.retangulo(x, pdf.y, w, alturaCaixa, { fundo: [0.94, 0.99, 0.98], borda: [0.6, 0.96, 0.89] });
  let y = pdf.y + pad;
  pdf.escreverEm(x + pad, y, `${contrato ? "Contrato aceito" : "Proposta aceita"} pelo cliente`, "negrito", 11, VERDE);
  y += 18;
  pares.forEach(([rotulo], i) => {
    pdf.escreverEm(x + pad, y, rotulo, "negrito", 9, TINTA_3);
    for (const l of linhasDosPares[i]!) { pdf.escreverEm(x + pad + rotuloW, y - 0.5, l, "normal", tam, TINTA); y += entre; }
  });
  pdf.y += alturaCaixa + 12;

  // ── O código do documento ──
  const explica = `É a impressão digital (SHA-256) do texto, do valor, da validade, das partes e de cada arquivo aceitos: qualquer mudança daria outro código. O mesmo código aparece na página ${contrato ? "do contrato" : "da proposta"}${d.link ? `: ${d.link}` : "."}`;
  const linhasExplica = pdf.linhas(explica, { tamanho: 8.5, largura: w - pad * 2 });
  const alturaCodigo = pad + 16 + 2 * 12 + 6 + linhasExplica.length * 11.5 + pad - 4;
  pdf.garantir(alturaCodigo);
  pdf.retangulo(x, pdf.y, w, alturaCodigo, { fundo: [0.97, 0.98, 0.99], borda: LINHA });
  y = pdf.y + pad;
  pdf.escreverEm(x + pad, y, `Código do documento · ${codigoCurto(d.codigo)}`, "negrito", 10, TINTA);
  y += 16;
  for (const parte of [d.codigo.slice(0, 32), d.codigo.slice(32)]) { pdf.escreverEm(x + pad, y, parte, "mono", 9.5, TINTA_2); y += 12; }
  y += 6;
  for (const l of linhasExplica) { pdf.escreverEm(x + pad, y, l, "normal", 8.5, TINTA_3); y += 11.5; }
  pdf.y += alturaCodigo + 20;

  // ── O documento aceito ──
  pdf.garantir(60);
  pdf.texto(`${contrato ? "O contrato aceito" : "A proposta aceita"}`, { fonte: "negrito", tamanho: 12.5, entrelinha: 18 });
  pdf.espaco(2);
  const numeros: string[] = [];
  if (parseFloat(d.doc.valor) > 0) numeros.push(`Valor: ${reais(d.doc.valor)}`);
  if (d.doc.validade) numeros.push(`${contrato ? "Vigência até" : "Válida até"}: ${dataBr(d.doc.validade)}`);
  numeros.push(`${nomeDoc} nº ${d.propostaId}`);
  pdf.texto(numeros.join("   ·   "), { tamanho: 10, cor: TINTA_2, entrelinha: 15 });
  pdf.espaco(6);
  pdf.regua(LINHA);
  pdf.espaco(10);
  if (d.doc.conteudo.trim()) pdf.texto(d.doc.conteudo, { tamanho: 10.5, entrelinha: 15.5 });
  else pdf.texto("(sem texto: o que foi aceito está no título, no valor e nos arquivos)", { tamanho: 10, cor: TINTA_3 });
  if (d.doc.anexos.length) {
    pdf.espaco(10);
    pdf.garantir(40);
    pdf.texto("Arquivos aceitos junto", { fonte: "negrito", tamanho: 10.5, entrelinha: 16 });
    for (const a of d.doc.anexos) {
      pdf.texto(`• ${a.nome} (${tamanhoDoArquivo(a.tamanho)})`, { tamanho: 10, entrelinha: 14 });
      pdf.texto(`SHA-256 ${a.sha256 ?? "(arquivo não encontrado no servidor)"}`, { fonte: "mono", tamanho: 7.5, cor: TINTA_3, recuo: 10, entrelinha: 11 });
    }
  }
  pdf.espaco(16);
  pdf.garantir(50);
  pdf.regua(LINHA);
  pdf.espaco(8);
  pdf.texto(
    `Aceite eletrônico registrado pelo JOE (joeapp.com.br)${d.doc.de ? ` a pedido de ${d.doc.de}` : ""}. Quem aceitou informou o nome, o e-mail e o CPF acima e marcou que leu e aceita ${contrato ? "este contrato" : "esta proposta"}; o JOE registrou a data, a hora, o endereço IP e o navegador.`,
    { tamanho: 8.5, cor: TINTA_3, entrelinha: 12 },
  );
  return pdf.gerar();
}
