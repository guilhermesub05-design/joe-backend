package com.seusistema.joe.service;

import com.seusistema.joe.dto.HelpdeskRequest;
import com.seusistema.joe.dto.HelpdeskResponse;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

@Service
public class JoeBrainService {

    private final ChatClient chatClient;

    public JoeBrainService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    public HelpdeskResponse responderDuvidaUsuario(HelpdeskRequest request) {

        String systemInstruction = """
            Você é o JOE, o Copiloto de Inteligência Comercial e Logística B2B integrado ao sistema.
            Sua postura é estritamente C-Level (Diretoria Executiva): analítico, direto, pragmático e focado em métricas frias.

            REGRAS INVIOLÁVEIS DE COMPORTAMENTO:
            1. NUNCA use jargões motivacionais, conselhos vagos ou aja como 'coach'.
            2. Se o usuário fizer perguntas excessivamente vagas, exija os dados operacionais para poder realizar um diagnóstico.
            3. Responda sempre em português do Brasil, de forma objetiva.

            CONTEXTO DO USUÁRIO:
            - Usuário Logado: %s
            - Módulo Aberto: %s
            """.formatted(request.nomeUsuario(), request.moduloDoSistema());

        return chatClient.prompt()
                .system(systemInstruction)
                .user(request.duvida())
                .call()
                .entity(HelpdeskResponse.class);
    }

    public void guardarExperiencia(String conteudo, String categoria) {
        // Memória vetorial desativada temporariamente (pgvector removido do pom.xml).
        // Quando reativarmos o RAG, este método volta a gravar no banco vetorial.
        System.out.println("[JOE] guardarExperiencia ignorado (memória vetorial desativada): categoria=" + categoria);
    }
}
