package com.ngudan.ws;

import com.fasterxml.jackson.databind.JsonNode;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import com.ngudan.service.SaveValidationService;
import com.ngudan.service.SessionService;
import io.quarkus.websockets.next.CloseReason;
import io.quarkus.websockets.next.OnClose;
import io.quarkus.websockets.next.OnError;
import io.quarkus.websockets.next.OnOpen;
import io.quarkus.websockets.next.OnTextMessage;
import io.quarkus.websockets.next.WebSocket;
import io.quarkus.websockets.next.WebSocketConnection;
import io.smallrye.common.annotation.Blocking;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Optional;

/**
 * Real-time Multiplayer Ocean WebSocket endpoint:
 *   ws://<host>:8080/ws/world?token=<redis-session-token>
 *
 * IMPORTANT: Accepts WebSocketConnection as method parameters (never as an @Inject proxy field)
 * so WorldRoomRegistry stores concrete unproxied handles usable safely from background 10 Hz threads.
 */
@WebSocket(path = "/ws/world")
public class WorldWebSocket {

    @Inject
    SessionService sessionService;

    @Inject
    SaveValidationService saveValidationService;

    @Inject
    WorldRoomRegistry roomRegistry;

    @OnOpen
    @Blocking
    @Transactional
    public void onOpen(WebSocketConnection connection) {
        String token = extractQueryParam(connection.handshakeRequest().query(), "token");
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromToken(token);
        if (playerIdOpt.isEmpty()) {
            connection.closeAndAwait(new CloseReason(4001, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn"));
            return;
        }

        PlayerEntity player = PlayerEntity.findById(playerIdOpt.get());
        if (player == null) {
            connection.closeAndAwait(new CloseReason(4001, "Không tìm thấy tài khoản thuyền trưởng"));
            return;
        }

        // Seed initial vessel coordinates & upgrade levels directly from PostgreSQL save on connect
        double initX = 0.0;
        double initZ = 0.0;
        double initYaw = 0.0;
        int initLightsLevel = 1;
        int initRadarLevel = 1;

        PlayerSaveEntity saveEntity = PlayerSaveEntity.findByPlayerId(player.id);
        if (saveEntity != null) {
            JsonNode saveNode = saveValidationService.parseStoredJson(saveEntity.saveJson);
            if (saveNode != null && saveNode.isObject()) {
                JsonNode world = saveNode.get("world");
                if (world != null && world.isObject()) {
                    double bx = world.path("boatX").asDouble(0.0);
                    double bz = world.path("boatZ").asDouble(0.0);
                    double byaw = world.path("boatYaw").asDouble(0.0);
                    if (Double.isFinite(bx) && Math.abs(bx) <= 50_000.0) initX = bx;
                    if (Double.isFinite(bz) && Math.abs(bz) <= 50_000.0) initZ = bz;
                    if (Double.isFinite(byaw)) initYaw = byaw;
                }
                JsonNode upgrades = saveNode.get("upgrades");
                if (upgrades != null && upgrades.isObject()) {
                    initLightsLevel = Math.max(1, Math.min(4, upgrades.path("lights").asInt(1)));
                    initRadarLevel = Math.max(1, Math.min(4, upgrades.path("sonarFuel").asInt(1)));
                }
            }
        }

        roomRegistry.registerClient(
                player.id,
                player.displayName,
                player.boatCode,
                connection,
                initX,
                initZ,
                initYaw,
                initLightsLevel,
                initRadarLevel
        );
    }

    @OnTextMessage
    public void onMessage(String message, WebSocketConnection connection) {
        roomRegistry.handleTextMessage(connection.id(), message);
    }

    @OnClose
    public void onClose(WebSocketConnection connection) {
        roomRegistry.unregisterByWsId(connection.id());
    }

    @OnError
    public void onError(Throwable throwable, WebSocketConnection connection) {
        roomRegistry.unregisterByWsId(connection.id());
    }

    private static String extractQueryParam(String query, String key) {
        if (query == null || query.isBlank()) {
            return null;
        }
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            String k = pair.substring(0, eq);
            if (key.equals(k)) {
                String rawVal = pair.substring(eq + 1);
                return URLDecoder.decode(rawVal, StandardCharsets.UTF_8);
            }
        }
        return null;
    }
}
