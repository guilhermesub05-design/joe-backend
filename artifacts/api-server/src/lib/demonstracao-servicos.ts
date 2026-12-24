// ─────────────────────────────────────────────────────────────────────────────
// Produtos › Serviços na demonstração sem cadastro (melhorias-45): a estrutura de
// um prestador de serviço e três serviços prontos, cada um com o preço que ele
// cobra hoje — um na margem, um abaixo e um no prejuízo —, para a calculadora
// por m² e os indicadores mostrarem tudo no primeiro clique. Puro (sem banco):
// lib/demonstracao.ts grava; o teste confere os três estados.
// ─────────────────────────────────────────────────────────────────────────────
import { CONFIG_VAZIA, SERVICO_EXTRAS, type Config, type Servico } from "./servicos-regras.ts";

const fixo = (id: string, categoria: Config["fixos"][number]["categoria"], nome: string, valor: number) => ({ id, categoria, nome, valor });
export const ESTRUTURA_DA_DEMONSTRACAO: Config = {
  ...CONFIG_VAZIA,
  equipe: [
    { id: "pintor", funcao: "Pintor", forma: "mensal", valor: 320_000, encargos: 3_000, extras: 60_000 },
    { id: "ajudante", funcao: "Ajudante", forma: "mensal", valor: 200_000, encargos: 3_000, extras: 60_000 },
    { id: "aplicador", funcao: "Aplicador de dedetização", forma: "diaria", valor: 18_000, encargos: 0, extras: 3_500 },
  ],
  fixos: [
    fixo("f1", "pessoas", "Pró-labore (o seu salário)", 500_000), fixo("f2", "estrutura", "Contador", 40_000),
    fixo("f3", "estrutura", "Aluguel do depósito", 80_000), fixo("f4", "estrutura", "Internet e telefone", 15_000),
    fixo("f5", "estrutura", "Sistemas e aplicativos (JOE, nota fiscal)", 20_000), fixo("f6", "veiculos", "Parcela e seguro do veículo", 60_000),
    fixo("f7", "comercial", "Marketing e anúncios", 50_000), fixo("f8", "outros", "Ferramentas pequenas e reposição", 10_000),
  ],
  equipamentos: [
    { id: "airless", nome: "Máquina airless", compra: 600_000, revenda: 100_000, meses: 60 },
    { id: "pulverizador", nome: "Pulverizador costal motorizado", compra: 250_000, revenda: 40_000, meses: 36 },
  ],
  kmPorLitro: 1_000, precoLitro: 620, extraPorKm: 30,
  diasMes: 22, equipes: 1, ocupacao: 7_500,
  impostos: 600, impostosDetalhe: { das: 600 }, comissao: 300, reserva: 200, margem: 2_000, forma: "pix",
  precoMinimo: 35_000, arredondar: 500,
};
const material = (id: string, nome: string, preco: number, m: Partial<Servico["materiais"][number]>) =>
  ({ id, nome, modo: "rende" as const, preco, rende: null, volume: null, dose: null, cobre: null, demaos: 1, perda: 1_000, ...m });
export const SERVICOS_DA_DEMONSTRACAO: Servico[] = [
  {
    ...SERVICO_EXTRAS, nome: "Pintura interna, 2 demãos",
    descricao: "Lixamento, selador, 2 demãos de tinta acrílica, proteção dos móveis e limpeza final.",
    materiais: [material("tinta", "Tinta acrílica 18 L", 42_000, { rende: 25_000, demaos: 2 }), material("selador", "Selador 18 L", 18_000, { rende: 30_000 })],
    outrosPorM2: 50, equipe: [{ profissional: "pintor", quantidade: 1 }, { profissional: "ajudante", quantidade: 1 }],
    m2PorDia: 4_000, epiPorPessoaDia: 400, margem: null, precoMinimo: null, precoPraticado: 4_500,
  },
  {
    ...SERVICO_EXTRAS, nome: "Desinsetização residencial",
    descricao: "Aplicação de inseticida em todos os cômodos, área externa e ralos, com garantia de 90 dias.",
    materiais: [material("inseticida", "Inseticida concentrado 1 L", 30_000, { modo: "dilui", volume: 100_000, dose: 1_000, cobre: 2_000, perda: 0 })],
    outrosPorM2: 0, equipe: [{ profissional: "aplicador", quantidade: 1 }],
    m2PorDia: 40_000, epiPorPessoaDia: 600, margem: 2_500, precoMinimo: 25_000, precoPraticado: 250,
  },
  {
    ...SERVICO_EXTRAS, nome: "Limpeza pós-obra",
    descricao: "Remoção de resíduos de tinta, cimento e gesso, limpeza de vidros, pisos e esquadrias.",
    materiais: [material("removedor", "Removedor concentrado 5 L", 8_900, { modo: "dilui", volume: 500_000, dose: 5_000, cobre: 1_000, perda: 500 })],
    outrosPorM2: 30, equipe: [{ profissional: "ajudante", quantidade: 2 }],
    m2PorDia: 12_000, epiPorPessoaDia: 500, margem: null, precoMinimo: null, precoPraticado: 600,
  },
];
