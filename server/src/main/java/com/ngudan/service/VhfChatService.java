package com.ngudan.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.quarkus.redis.datasource.RedisDataSource;
import io.quarkus.redis.datasource.list.ListCommands;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import java.util.ArrayList;
import java.util.List;

/**
 * Persists the 20 most recent VHF Channel 16 community chat messages in Redis List (`vhf:chat:recent`).
 */
@ApplicationScoped
public class VhfChatService {

    private static final String CHAT_LIST_KEY = "vhf:chat:recent";
    private static final int MAX_RECENT_MESSAGES = 20;

    private final ListCommands<String, String> listCommands;
    private final ObjectMapper objectMapper;

    @Inject
    public VhfChatService(RedisDataSource redisDataSource, ObjectMapper objectMapper) {
        this.listCommands = redisDataSource.list(String.class);
        this.objectMapper = objectMapper;
    }

    public void appendMessage(ObjectNode chatMsg) {
        try {
            listCommands.rpush(CHAT_LIST_KEY, chatMsg.toString());
            listCommands.ltrim(CHAT_LIST_KEY, -MAX_RECENT_MESSAGES, -1);
        } catch (Exception ignored) {
            // Non-fatal if Redis briefly hiccups
        }
    }

    public List<JsonNode> getRecentMessages() {
        List<JsonNode> result = new ArrayList<>();
        try {
            List<String> rawList = listCommands.lrange(CHAT_LIST_KEY, 0, -1);
            if (rawList == null) return result;
            for (String raw : rawList) {
                try {
                    JsonNode node = objectMapper.readTree(raw);
                    if (node != null && node.isObject()) {
                        result.add(node);
                    }
                } catch (Exception ignored) {
                    // Skip malformed entry
                }
            }
        } catch (Exception ignored) {
            // Return empty history gracefully
        }
        return result;
    }
}
