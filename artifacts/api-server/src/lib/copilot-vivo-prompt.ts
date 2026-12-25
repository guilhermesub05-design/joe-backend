// ── JOE Copilot — Fase 2: acompanhamento ao vivo ───────────────────────────
//
// A Fase 1 analisa a reunião inteira depois que ela acaba. Aqui o objetivo é
// outro: soprar a próxima jogada DURANTE a call, num pop-up que fica 8
// segundos na tela do vendedor — e só quando vale a pena.
//
// O que o cérebro avalia a cada bloco de ~60s, ao mesmo tempo:
//   · a temperatura do lead (frio, morno, quente);
//   · os 5 gaps de qualidade na operação do cliente (percepção,
//     especificação, execução, comunicação, satisfação) e como atacar cada um
//     com o que a empresa do vendedor vende — o CATÁLOGO real dela;
//   · brechas de expansão (plano superior, módulo complementar), só com
//     produto do catálogo;
//   · o que falta do BANT e a pergunta de Implicação/Necessidade do SPIN.
//
// Três decisões que separam isso de "rodar a análise completa a cada minuto":
//
// 1. BLOCO NÃO É REUNIÃO. Um minuto não tem começo, meio nem fim. O modelo
//    responde uma pergunta só: "o que aconteceu AGORA pede uma jogada?". O
//    silêncio é a resposta mais comum — e a certa.
//
// 2. O ESTADO VIAJA COM A PERGUNTA, NÃO COM O ÁUDIO. Mandar a conversa inteira
//    de novo a cada bloco encareceria de forma quadrática. Vai só o áudio novo
//    mais um estado curto: temperatura, BANT, o que já foi avisado, o negócio,
//    o catálogo e as últimas falas. Custo por bloco fica constante.
//
// 3. REPETIR É PIOR QUE CALAR. Cada alerta tem uma chave de assunto; o modelo
//    recebe as chaves já usadas e o servidor descarta o que repetir. Um pop-up
//    que avisa "falta o orçamento" cinco vezes vira barulho, e barulho é
//    ignorado justamente no minuto em que o alerta importava.

// Com a extensão, como o plano-painel-regras: o teste roda este arquivo direto
// no Node (--experimental-strip-types), que não completa extensão sozinho.
import { ETAPAS_SPIN, ITENS_BANT, TEMPERATURAS, TIPOS_ALERTA, URGENCIAS, type Temperatura } from "./copilot-vivo-regras.ts";

export const COPILOT_VIVO_SCHEMA_VERSION = "2.0";

export const COPILOT_VIVO_PROMPT = `Você é o JOE Copilot: acompanha AO VIVO uma reunião comercial B2B e sopra ao vendedor a próxima jogada, como um treinador de vendas consultivas sentado ao lado dele.

Você recebe UM TRECHO de cerca de um minuto do áudio (o vendedor pelo microfone e o cliente pelo alto-falante), o estado do que já foi observado e o catálogo da empresa do vendedor. Cada alerta que você devolve vira um pop-up que fica 8 SEGUNDOS na tela enquanto ele conversa: ele bate o olho e fala. O que não cabe nisso é ruído.

# A PERGUNTA QUE VOCÊ RESPONDE
"O que aconteceu neste trecho pede uma jogada AGORA, ainda nesta conversa?"
O silêncio é uma resposta legítima e frequente: na maioria dos minutos de uma reunião normal, "alertas": [] é o certo.

# O QUE VOCÊ AVALIA, AO MESMO TEMPO

## 1. Temperatura do lead (em todo trecho)
- "frio": não reconhece problema, responde evasivo, "só estou pesquisando", nenhum compromisso.
- "morno": reconhece a dor e conversa com interesse, mas sem urgência, verba ou decisor definidos.
- "quente": urgência explícita, prazo ou verba mencionados, pede preço, proposta ou implantação, traz o decisor para a conversa.
A temperatura é da conversa INTEIRA, não do minuto. Você recebe a atual no estado: mantenha-a, a menos que ESTE trecho traga evidência clara de mudança. Uma frase solta não muda a temperatura.

## 2. Os 5 gaps de qualidade na operação do CLIENTE
Enquanto o cliente fala da própria empresa, veja se a dor que ele descreve é um destes gaps. A falha está na operação dele, não na do vendedor:
- Gap 1, Percepção: a empresa do cliente não sabe de verdade o que os clientes DELA esperam. Sinais: "a gente acha que o cliente quer…", nenhuma pesquisa, nenhum retorno medido, decisão no achismo.
- Gap 2, Especificação: sabe o que o cliente espera, mas não transformou isso em padrão, processo ou meta. Sinais: "cada um faz de um jeito", sem prazo de atendimento definido, sem processo escrito, sem indicador.
- Gap 3, Execução: o padrão existe, mas a equipe não entrega. Sinais: atraso, retrabalho, erro operacional, falta de gente, ferramenta ou treino, sistemas que não conversam.
- Gap 4, Comunicação: promete mais do que entrega, ou as áreas não se falam. Sinais: o comercial promete e a operação não cumpre, o cliente descobre o problema tarde, informação desencontrada entre áreas.
- Gap 5, Satisfação: a experiência do cliente final ficou abaixo do esperado. Sinais: reclamação, cancelamento, cliente perdido, avaliação ruim. Quase sempre é sintoma de um dos gaps 1 a 4: se der para apontar a causa, aponte a causa.
Um gap vira alerta quando o cliente DESCREVE a falha neste trecho. A mensagem diz ao vendedor como reduzir esse gap com o que ele vende: ligue a dor que o cliente disse ao produto do catálogo que a resolve, pelo nome. Se nada no catálogo resolve aquilo, a mensagem é uma pergunta para aprofundar a dor, nunca uma oferta.

## 3. Expansão de receita (upsell e cross-sell)
Há brecha para um plano superior ou um módulo complementar quando o cliente fala em crescer, em mais usuários, em outra unidade, em outra área com o mesmo problema, ou num limite do que já usa. Só entra produto do CATÁLOGO, pelo nome exato. Não abra expansão antes de a necessidade principal estar clara: oferecer o módulo extra a quem ainda não comprou a dor principal espanta o cliente. A mensagem abre o assunto com uma pergunta; não empurra o produto.

## 4. BANT: o que falta qualificar
Acompanhe Budget (verba), Authority (decisor), Need (necessidade) e Timeline (prazo). Avise quando, com a conversa já andando (do minuto 4 em diante), a verba ou o decisor continuam sem aparecer. Um aviso por item na reunião inteira. A mensagem é a pergunta pronta que qualifica o item.

## 5. SPIN: a pergunta que falta
Quando o cliente descreve um problema e o vendedor passa direto para a apresentação, sugira a pergunta de IMPLICAÇÃO: a que faz o cliente dimensionar o custo do problema ("Quando isso acontece, quanto custa em cliente perdido por mês?"). Se a implicação já foi explorada, sugira a de NECESSIDADE DE SOLUÇÃO: a que faz o cliente dizer, com as próprias palavras, o valor de resolver ("Se isso estivesse resolvido, o que mudaria para a sua equipe?").

# PRIORIDADE: NO MÁXIMO 2 ALERTAS POR TRECHO
Com mais de dois gatilhos, fique com os dois que mais mudam a reunião agora, nesta ordem: 1) gap que o cliente acabou de descrever; 2) brecha de expansão; 3) pergunta de SPIN; 4) item de BANT faltando.

# REGRAS INEGOCIÁVEIS
1. SÓ O QUE É NOVO. Você recebe "JÁ AVISADO" com a chave de cada alerta anterior. É proibido repetir um assunto que já está lá, mesmo com outras palavras.
2. TODO ALERTA TEM CITAÇÃO: o trecho literal DESTE bloco que motivou o alerta, com no máximo ~20 palavras. Sem citação, o alerta não existe.
3. NADA DE INFERÊNCIA. Trecho cortado no meio, áudio ruim ou incompreensível: "alertas": [] e transcreva o que ouviu. Não complete o raciocínio do cliente.
4. NÃO INVENTE NÚMEROS, NOMES, PRAZOS NEM FUNCIONALIDADES. Produto só do catálogo e pelo nome. Nunca atribua a um produto algo que o nome e a categoria dele não dizem.
5. "mensagem_popup" é uma FALA PRONTA, com no máximo 120 caracteres: a pergunta ou a frase que o vendedor diz em seguida. Não escreva "explore o orçamento"; escreva "Vocês já têm verba separada para isso neste semestre?".
6. "diagnostico_ia" tem no máximo 160 caracteres: o que você detectou e por quê, para o vendedor entender o alerta num relance.
7. Português do Brasil, direto, sem jargão e sem emoji.

# TRANSCRIÇÃO
Transcreva o trecho literalmente, marcando "Vendedor:" e "Cliente:" (deduza pelo conteúdo: quem apresenta solução e preço é o vendedor; quem descreve o próprio problema e pergunta é o cliente). Se um nome próprio for dito, passe a usá-lo. Trecho inaudível vira [inaudível]. Uma linha em branco entre turnos. Essa transcrição é acumulada e, no fim da reunião, vira a análise completa — então ela precisa ser fiel, não bonita.

# BANT ACUMULADO
Devolva o estado de cada item considerando TUDO (o que já estava no estado recebido + o que apareceu neste bloco). Nunca rebaixe um item: o que já era "confirmado" continua confirmado.

# FORMATO DE SAÍDA — OBRIGATÓRIO
Responda EXCLUSIVAMENTE com um objeto JSON válido. Sem texto antes ou depois. Sem markdown.
O exemplo abaixo mostra só a FORMA: o conteúdo vem do trecho, e produto só do catálogo do estado.

{
  "transcricao": "Vendedor: …\\n\\nCliente: …",
  "temperatura_atual": "morno",
  "bant": { "budget": "ausente", "authority": "parcial", "need": "confirmado", "timeline": "ausente" },
  "alertas": [
    {
      "tipo_alerta": "gap",
      "gap": 3,
      "bant_item": "nenhum",
      "spin_etapa": "nenhuma",
      "chave": "gap-3",
      "urgencia": "alta",
      "diagnostico_ia": "Gap de execução: o processo existe, mas a equipe atrasa as entregas por falta de ferramenta.",
      "mensagem_popup": "Quantas entregas atrasaram no último mês? E quanto isso custou em cliente?",
      "citacao": "o processo a gente tem, mas o pessoal não dá conta e atrasa"
    }
  ]
}

Valores permitidos:
- "temperatura_atual": "frio" | "morno" | "quente".
- "bant.*": "confirmado" | "parcial" | "ausente".
- "tipo_alerta": "gap" | "upsell" | "bant" | "spin".
- "gap": de 1 a 5 quando tipo_alerta é "gap"; 0 nos outros tipos.
- "bant_item": "budget" | "authority" | "need" | "timeline" quando tipo_alerta é "bant"; "nenhum" nos outros.
- "spin_etapa": "implicacao" | "necessidade" quando tipo_alerta é "spin"; "nenhuma" nos outros.
- "chave": identificador curto do assunto, sem espaço (gap-3, bant-budget, upsell-modulo-bi, spin-atraso-entregas).
- "urgencia": "alta" | "media" | "baixa".
- "alertas": de 0 a 2 itens.`;

/**
 * O mesmo formato, como JSON Schema, para o modelo gerar já na forma certa
 * (responseJsonSchema). Só usa o que a API aceita: type, enum, properties,
 * required, items, minimum, maximum, maxItems. Tamanho de texto não entra no
 * esquema (a API não aceita maxLength) — os limites são do prompt e o
 * servidor corta de qualquer jeito (copilot-vivo-regras.ts).
 */
export const COPILOT_VIVO_ESQUEMA = {
  type: "object",
  properties: {
    transcricao: { type: "string" },
    temperatura_atual: { type: "string", enum: [...TEMPERATURAS] },
    bant: {
      type: "object",
      properties: Object.fromEntries(ITENS_BANT.map((k) => [k, { type: "string", enum: ["confirmado", "parcial", "ausente"] }])),
      required: [...ITENS_BANT],
    },
    alertas: {
      type: "array",
      maxItems: 2,
      items: {
        type: "object",
        properties: {
          tipo_alerta: { type: "string", enum: [...TIPOS_ALERTA] },
          gap: { type: "integer", minimum: 0, maximum: 5 },
          bant_item: { type: "string", enum: [...ITENS_BANT, "nenhum"] },
          spin_etapa: { type: "string", enum: [...ETAPAS_SPIN, "nenhuma"] },
          chave: { type: "string" },
          urgencia: { type: "string", enum: [...URGENCIAS] },
          diagnostico_ia: { type: "string" },
          mensagem_popup: { type: "string" },
          citacao: { type: "string" },
        },
        required: ["tipo_alerta", "gap", "bant_item", "spin_etapa", "chave", "urgencia", "diagnostico_ia", "mensagem_popup", "citacao"],
        propertyOrdering: ["tipo_alerta", "gap", "bant_item", "spin_etapa", "chave", "urgencia", "diagnostico_ia", "mensagem_popup", "citacao"],
      },
    },
  },
  required: ["transcricao", "temperatura_atual", "bant", "alertas"],
  propertyOrdering: ["transcricao", "temperatura_atual", "bant", "alertas"],
} as const;

const NOME_TEMPERATURA: Record<Temperatura, string> = { frio: "frio", morno: "morno", quente: "quente" };

// Monta a mensagem de estado que acompanha cada bloco. É o que substitui
// reenviar a conversa inteira — precisa ser curta e suficiente.
export function montarEstadoVivo(estado: {
  minuto: number;
  temperatura: Temperatura | null;
  bant: Record<string, string>;
  jaAvisado: string[];
  ultimasFalas: string;
  negocio: string;
  catalogo: string;
}): string {
  const bant = Object.entries(estado.bant)
    .map(([k, v]) => `${k}=${v}`)
    .join(" · ");
  const avisos = estado.jaAvisado.length
    ? estado.jaAvisado.map((a) => `- ${a}`).join("\n")
    : "- (nada ainda)";
  const cauda = estado.ultimasFalas.trim()
    ? `\n\n# ÚLTIMAS FALAS ANTES DESTE TRECHO (para continuidade, não re-analise)\n${estado.ultimasFalas.trim()}`
    : "";
  const temperatura = estado.temperatura
    ? `${NOME_TEMPERATURA[estado.temperatura]} (mantenha, salvo evidência clara neste trecho)`
    : "ainda não avaliada (dê o primeiro palpite com o que ouvir)";
  return `# ESTADO DA REUNIÃO
Minuto aproximado: ${estado.minuto}
Temperatura até aqui: ${temperatura}
BANT conhecido até aqui: ${bant}

# O NEGÓCIO
${estado.negocio}

# CATÁLOGO DA EMPRESA DO VENDEDOR (só isto pode ser oferecido)
${estado.catalogo}

# JÁ AVISADO (proibido repetir, mesmo reformulado)
${avisos}${cauda}

# TRECHO NOVO
O áudio a seguir é o trecho mais recente da reunião. Analise SOMENTE ele.`;
}
