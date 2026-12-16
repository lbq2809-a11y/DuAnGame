package com.ngudan.service;

import io.quarkus.redis.datasource.RedisDataSource;
import io.quarkus.redis.datasource.keys.KeyCommands;
import io.quarkus.redis.datasource.value.ValueCommands;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Optional;

/**
 * Manages authenticated player sessions in Redis:
 *   key   = "session:<64-char-hex-token>"
 *   value = "<playerId>"
 *   TTL   = 7 days (604800 seconds)
 */
@ApplicationScoped
public class SessionService {

    private static final String SESSION_PREFIX = "session:";
    private static final long SESSION_TTL_SECONDS = 604_800L; // 7 days
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();
    private static final HexFormat HEX_FORMAT = HexFormat.of();

    private final RedisDataSource redisDataSource;
    private final ValueCommands<String, String> valueCommands;
    private final KeyCommands<String> keyCommands;

    @Inject
    public SessionService(RedisDataSource redisDataSource) {
        this.redisDataSource = redisDataSource;
        this.valueCommands = redisDataSource.value(String.class);
        this.keyCommands = redisDataSource.key();
    }

    public String createSession(Long playerId) {
        byte[] bytes = new byte[32];
        SECURE_RANDOM.nextBytes(bytes);
        String token = HEX_FORMAT.formatHex(bytes);
        valueCommands.setex(SESSION_PREFIX + token, SESSION_TTL_SECONDS, String.valueOf(playerId));
        return token;
    }

    public Optional<Long> resolvePlayerIdFromHeader(String authorizationHeader) {
        Optional<String> tokenOpt = extractBearerToken(authorizationHeader);
        if (tokenOpt.isEmpty()) {
            return Optional.empty();
        }
        return resolvePlayerIdFromToken(tokenOpt.get());
    }

    public Optional<Long> resolvePlayerIdFromToken(String token) {
        if (token == null) {
            return Optional.empty();
        }
        String trimmed = token.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128) {
            return Optional.empty();
        }
        String rawId = valueCommands.get(SESSION_PREFIX + trimmed);
        if (rawId == null || rawId.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(Long.parseLong(rawId.trim()));
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
    }

    public void setOnlinePlayerCount(int count) {
        try {
            valueCommands.set("online_players", String.valueOf(Math.max(0, count)));
        } catch (Exception ignored) {
            // Non-critical telemetry metric
        }
    }

    public boolean deleteSessionFromHeader(String authorizationHeader) {
        Optional<String> tokenOpt = extractBearerToken(authorizationHeader);
        if (tokenOpt.isEmpty()) {
            return false;
        }
        int deleted = keyCommands.del(SESSION_PREFIX + tokenOpt.get());
        return deleted > 0;
    }

    public Optional<String> extractBearerToken(String authorizationHeader) {
        if (authorizationHeader == null) {
            return Optional.empty();
        }
        String trimmed = authorizationHeader.trim();
        if (trimmed.length() <= 7 || !trimmed.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return Optional.empty();
        }
        String token = trimmed.substring(7).trim();
        if (token.isEmpty() || token.length() > 128) {
            return Optional.empty();
        }
        return Optional.of(token);
    }

    public boolean ping() {
        try {
            var response = redisDataSource.execute("PING");
            return response != null && "PONG".equalsIgnoreCase(response.toString());
        } catch (Exception e) {
            return false;
        }
    }
}
