package com.ngudan.ws;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ngudan.service.EconomyService;
import com.ngudan.service.SessionService;
import com.ngudan.service.TradeService;
import com.ngudan.service.VhfChatService;
import com.ngudan.service.WorldClockService;
import io.quarkus.runtime.Startup;
import io.quarkus.websockets.next.OpenConnections;
import io.quarkus.websockets.next.WebSocketConnection;
import io.smallrye.mutiny.infrastructure.Infrastructure;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.jboss.logging.Logger;

/**
 * Single authoritative @ApplicationScoped Multiplayer Ocean Room Registry (Step 6B.7).
 *
 * Key architectural guarantees:
 * 1. Always resolves unproxied concrete WebSocketConnection instances (via OpenConnections / param)
 *    so background broadcast threads NEVER hit CDI WebSocketSessionContext ContextNotActiveException.
 * 2. Tracks each connection with a unique UUID connectionId so React StrictMode old onClose()
 *    can NEVER delete a newer active connection for the same playerId.
 * 3. Immortal 10 Hz daemon ScheduledExecutorService wrapped in catch (Throwable) so the broadcast
 *    heartbeat can NEVER die silently.
 */
@Startup
@ApplicationScoped
public class WorldRoomRegistry {

    private static final Logger LOG = Logger.getLogger(WorldRoomRegistry.class);
    private static final long HORN_BROADCAST_COOLDOWN_MS = 350L;
    private static final long CHAT_RATE_LIMIT_MS = 1_500L;
    private static final int MAX_CHAT_LENGTH = 160;
    private static final int MAX_NET_POINTS = 36;
    private static final double TRADE_INVITE_MAX_DIST = 48.0;
    private static final double TRADE_DRIFT_CANCEL_DIST = 75.0;
    private static final long TRADE_INVITE_TIMEOUT_MS = 30_000L;
    private static final double SOS_ASSIST_MAX_DIST = 75.0;
    private static final long SOS_ASSIST_REWARD_VND = 500_000L;

    private final ConcurrentHashMap<Long, ActiveClient> clientsByPlayer = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, ActiveClient> clientsByConnId = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> wsIdToConnId = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, TradeSession> tradesById = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Long, String> playerActiveTradeId = new ConcurrentHashMap<>();
    private final AtomicLong broadcastSeq = new AtomicLong(0L);
    private final AtomicLong chatMsgSeq = new AtomicLong(System.currentTimeMillis());
    private volatile boolean stormWarnBroadcasted = false;

    private ScheduledExecutorService broadcastExecutor;

    @Inject
    ObjectMapper objectMapper;

    @Inject
    SessionService sessionService;

    @Inject
    WorldClockService worldClockService;

    @Inject
    TradeService tradeService;

    @Inject
    EconomyService economyService;

    @Inject
    VhfChatService vhfChatService;

    @Inject
    OpenConnections openConnections;

    @PostConstruct
    void startBroadcastLoop() {
        broadcastExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "ngudan-world-broadcast-10hz");
            t.setDaemon(true);
            return t;
        });
        broadcastExecutor.scheduleAtFixedRate(this::safeBroadcastTick, 100, 100, TimeUnit.MILLISECONDS);
        LOG.info("WorldRoomRegistry 10 Hz broadcast loop started (Trade DB uses Quarkus worker pool).");
    }

    @PreDestroy
    void stopBroadcastLoop() {
        if (broadcastExecutor != null) {
            broadcastExecutor.shutdownNow();
            LOG.info("WorldRoomRegistry 10 Hz broadcast loop stopped.");
        }
    }

    /** Registers a freshly authenticated WebSocket connection and immediately pushes a full snapshot. */
    public void registerClient(
            Long playerId,
            String displayName,
            String boatCode,
            WebSocketConnection rawConnection,
            double initialX,
            double initialZ,
            double initialYaw,
            int initialLightsLevel,
            int initialRadarLevel
    ) {
        // Resolve concrete unproxied WebSocketConnection from OpenConnections so background threads can write safely
        WebSocketConnection concreteConn = openConnections.stream()
                .filter(c -> rawConnection.id().equals(c.id()))
                .findFirst()
                .orElse(rawConnection);

        PlayerPresence presence = new PlayerPresence(
                playerId,
                displayName,
                boatCode,
                initialX,
                initialZ,
                initialYaw,
                initialLightsLevel,
                initialRadarLevel
        );
        ActiveClient incoming = new ActiveClient(concreteConn, presence);

        // Register new client mappings FIRST, then close superseded socket if any (immune to StrictMode races)
        clientsByConnId.put(incoming.connectionId, incoming);
        wsIdToConnId.put(incoming.wsId, incoming.connectionId);
        ActiveClient previous = clientsByPlayer.put(playerId, incoming);

        if (previous != null && !previous.connectionId.equals(incoming.connectionId)) {
            clientsByConnId.remove(previous.connectionId);
            wsIdToConnId.remove(previous.wsId, previous.connectionId);
            previous.closeQuietly(4002, "Phiên đăng nhập đã được mở ở tab khác");
        }

        sessionService.setOnlinePlayerCount(clientsByPlayer.size());
        LOG.infof(
                "Ocean JOIN: playerId=%d %s (%s) conn=%s pos=(%.1f, %.1f) online=%d",
                playerId,
                displayName,
                boatCode,
                incoming.connectionId,
                initialX,
                initialZ,
                clientsByPlayer.size()
        );

        // Immediately send full WORLD_SNAPSHOT & last 20 VHF chat messages to the newly joined player
        sendImmediateSnapshotTo(incoming);
        sendChatHistoryTo(incoming);

        // Notify all other online captains
        ObjectNode joinEvent = objectMapper.createObjectNode();
        joinEvent.put("type", "PLAYER_JOIN");
        joinEvent.put("playerId", playerId);
        joinEvent.put("displayName", displayName);
        joinEvent.put("boatCode", boatCode);
        joinEvent.put("onlineCount", clientsByPlayer.size());
        broadcastEventExcept(playerId, joinEvent.toString());

        // Announce new arrival cleanly on VHF Channel 16 (skip spam when merely replacing own tab)
        if (previous == null) {
            broadcastSystemChat("⚓ Tàu " + boatCode + " (" + displayName + ") vừa ra khơi.");
        }
    }

    /**
     * Unregisters a closing WebSocket connection strictly by its unique connectionId.
     * NEVER deletes a newer live ActiveClient that already replaced this playerId!
     */
    public void unregisterByWsId(String wsId) {
        if (wsId == null) {
            return;
        }
        String closingConnId = wsIdToConnId.remove(wsId);
        if (closingConnId == null) {
            return;
        }
        ActiveClient closing = clientsByConnId.remove(closingConnId);
        if (closing == null) {
            return;
        }

        ActiveClient current = clientsByPlayer.get(closing.playerId);
        if (current != null && current.connectionId.equals(closing.connectionId)) {
            if (clientsByPlayer.remove(closing.playerId, current)) {
                cancelPlayerTradeIfAny(closing.playerId, "Tàu " + closing.presence.boatCode + " đã ngắt kết nối.");
                sessionService.setOnlinePlayerCount(clientsByPlayer.size());
                LOG.infof(
                        "Ocean LEAVE: playerId=%d %s (%s) conn=%s online=%d",
                        closing.playerId,
                        closing.presence.displayName,
                        closing.presence.boatCode,
                        closing.connectionId,
                        clientsByPlayer.size()
                );

                ObjectNode leaveEvent = objectMapper.createObjectNode();
                leaveEvent.put("type", "PLAYER_LEAVE");
                leaveEvent.put("playerId", closing.playerId);
                leaveEvent.put("displayName", closing.presence.displayName);
                leaveEvent.put("boatCode", closing.presence.boatCode);
                leaveEvent.put("onlineCount", clientsByPlayer.size());
                broadcastEventExcept(closing.playerId, leaveEvent.toString());
            }
        }
    }

    /** Processes incoming STATE / HORN / PING / VOICE_* / TRADE_* text messages from the active connection. */
    public void handleTextMessage(String wsId, String rawJson) {
        if (wsId == null || rawJson == null || rawJson.length() > 32_768) {
            return;
        }
        String connId = wsIdToConnId.get(wsId);
        if (connId == null) {
            return;
        }
        ActiveClient client = clientsByConnId.get(connId);
        if (client == null) {
            return;
        }
        // Reject updates from superseded sockets
        ActiveClient active = clientsByPlayer.get(client.playerId);
        if (active == null || !active.connectionId.equals(client.connectionId)) {
            return;
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(rawJson);
        } catch (Exception e) {
            return;
        }
        if (root == null || !root.isObject()) {
            return;
        }
        String type = root.path("type").asText("");
        if (type.isEmpty()) {
            return;
        }

        long nowMs = System.currentTimeMillis();
        PlayerPresence p = client.presence;
        p.updatedAtMs = nowMs;

        switch (type) {
            case "STATE" -> {
                try {
                    ClientStateMessage msg = objectMapper.treeToValue(root, ClientStateMessage.class);
                    if (msg != null) applyStateMessage(p, msg);
                } catch (Exception ignored) {
                    // Ignore malformed state frame
                }
            }
            case "HORN" -> {
                try {
                    ClientStateMessage msg = objectMapper.treeToValue(root, ClientStateMessage.class);
                    if (msg != null) applyHornMessage(p, msg, nowMs);
                } catch (Exception ignored) {
                    // Ignore
                }
            }
            case "PING" -> client.sendTextNonBlocking("{\"type\":\"PONG\"}", false);

            // --- VHF Channel 16 Community Text Chat (Step 6C) ---
            case "CHAT_SEND" -> handleChatSend(client, root, nowMs);

            // --- Synchronized NPC VHF Radio Chat Relay ---
            case "npc_vhf_chat" -> handleNpcVhfChatRelay(client, root, nowMs);

            // --- Synchronized 3D Maritime SOS Distress & Player Rescue ---
            case "sos_start" -> handleSosStart(client, root, nowMs);
            case "sos_cancel" -> handleSosCancel(client);
            case "sos_assist" -> handleSosAssist(client, root);

            // --- Synchronized 3D Rescue Towing Vessel & Tow Rope ---
            case "tow_state" -> handleTowState(client, root);

            // --- Walkie-Talkie VHF Audio Broadcast over WebSocket ---
            case "vhf_audio" -> handleVhfAudioBroadcast(client, root);
            case "VOICE_SPEAKING" -> handleVoiceSpeaking(client, root);

            // --- Legacy WebRTC signaling kept harmlessly for backwards compatibility ---
            case "VOICE_OFFER", "VOICE_ANSWER", "VOICE_ICE" -> relayVoiceSignal(client, type, root);

            // --- Alongside Sea Trading (Step 6D) ---
            case "TRADE_INVITE" -> handleTradeInvite(client, root);
            case "TRADE_ACCEPT" -> handleTradeAccept(client, root);
            case "TRADE_DECLINE" -> handleTradeDecline(client, root);
            case "TRADE_UPDATE_OFFER" -> handleTradeUpdateOffer(client, root);
            case "TRADE_CONFIRM" -> handleTradeConfirm(client, root);
            case "TRADE_CANCEL" -> handleTradeCancel(client, root);
            default -> {
                // Ignore unknown packet types cleanly
            }
        }
    }

    // =========================================================================
    // VHF Channel 16 Community Text Chat (Redis List history + Rate Limit)
    // =========================================================================

    private void handleChatSend(ActiveClient sender, JsonNode root, long nowMs) {
        if ((nowMs - sender.presence.lastChatSentMs) < CHAT_RATE_LIMIT_MS) {
            return;
        }
        String raw = root.path("text").asText("");
        String cleaned = raw.trim().replaceAll("\\s+", " ");
        if (cleaned.isEmpty()) {
            return;
        }
        if (cleaned.length() > MAX_CHAT_LENGTH) {
            cleaned = cleaned.substring(0, MAX_CHAT_LENGTH);
        }

        sender.presence.lastChatSentMs = nowMs;
        ObjectNode chatMsg = objectMapper.createObjectNode();
        chatMsg.put("type", "CHAT_MSG");
        chatMsg.put("id", String.valueOf(chatMsgSeq.incrementAndGet()));
        chatMsg.put("playerId", sender.playerId);
        chatMsg.put("displayName", sender.presence.displayName);
        chatMsg.put("boatCode", sender.presence.boatCode);
        chatMsg.put("text", cleaned);
        chatMsg.put("timestamp", nowMs);
        chatMsg.put("system", false);

        vhfChatService.appendMessage(chatMsg);
        broadcastEventAll(chatMsg.toString());
    }

    /** Relays an NPC fisherman VHF radio message to all other online players (excludes sender to avoid duplicates). */
    private void handleNpcVhfChatRelay(ActiveClient sender, JsonNode root, long nowMs) {
        String rawMessage = root.path("message").asText("");
        String cleanedMessage = rawMessage.trim().replaceAll("\\s+", " ");
        if (cleanedMessage.isEmpty()) {
            return;
        }
        if (cleanedMessage.length() > 240) {
            cleanedMessage = cleanedMessage.substring(0, 240);
        }

        String boatCode = root.path("boatCode").asText("NA-90214-TS").trim();
        if (boatCode.isEmpty()) {
            boatCode = "NA-90214-TS";
        } else if (boatCode.length() > 24) {
            boatCode = boatCode.substring(0, 24);
        }

        String displayName = root.path("displayName").asText("Ngư dân Quỳnh Lập").trim();
        if (displayName.isEmpty()) {
            displayName = "Ngư dân Quỳnh Lập";
        } else if (displayName.length() > 48) {
            displayName = displayName.substring(0, 48);
        }

        ObjectNode out = objectMapper.createObjectNode();
        out.put("type", "npc_vhf_chat");
        out.put("boatCode", boatCode);
        out.put("displayName", displayName);
        out.put("message", cleanedMessage);
        out.put("timestamp", nowMs);

        broadcastEventExcept(sender.playerId, out.toString());
    }

    // =========================================================================
    // Synchronized Maritime SOS Distress Signal & Real-Player Assist
    // =========================================================================

    private void handleSosStart(ActiveClient sender, JsonNode root, long nowMs) {
        String rawReason = root.path("reason").asText("Khẩn cấp").trim().replaceAll("\\s+", " ");
        if (rawReason.isEmpty()) {
            rawReason = "Khẩn cấp";
        } else if (rawReason.length() > 40) {
            rawReason = rawReason.substring(0, 40);
        }

        PlayerPresence p = sender.presence;
        synchronized (p) {
            p.sosActive = true;
            p.sosReason = rawReason;
            p.sosStartedAtMs = nowMs;
        }

        ObjectNode alert = objectMapper.createObjectNode();
        alert.put("type", "sos_alert");
        alert.put("senderId", sender.playerId);
        alert.put("boatCode", p.boatCode);
        alert.put("displayName", p.displayName);
        alert.put("x", round2(p.x));
        alert.put("z", round2(p.z));
        alert.put("reason", rawReason);
        alert.put("timestamp", nowMs);

        broadcastEventExcept(sender.playerId, alert.toString());
    }

    private void handleSosCancel(ActiveClient sender) {
        PlayerPresence p = sender.presence;
        synchronized (p) {
            p.sosActive = false;
            p.sosReason = "";
            p.sosStartedAtMs = 0L;
        }

        ObjectNode ev = objectMapper.createObjectNode();
        ev.put("type", "sos_cancelled");
        ev.put("playerId", sender.playerId);
        ev.put("boatCode", p.boatCode);
        broadcastEventAll(ev.toString());
    }

    private void handleTowState(ActiveClient sender, JsonNode root) {
        boolean active = root.path("active").asBoolean(false);
        PlayerPresence p = sender.presence;
        p.towingActive = active;

        ObjectNode ev = objectMapper.createObjectNode();
        ev.put("type", "tow_state");
        ev.put("playerId", sender.playerId);
        ev.put("boatCode", p.boatCode);
        ev.put("active", active);
        broadcastEventExcept(sender.playerId, ev.toString());
    }

    private void handleSosAssist(ActiveClient rescuer, JsonNode root) {
        long targetId = root.path("targetId").asLong(-1L);
        if (targetId <= 0L || Objects.equals(targetId, rescuer.playerId)) {
            return;
        }
        ActiveClient target = clientsByPlayer.get(targetId);
        if (target == null || !target.isOpen()) {
            return;
        }

        double dist = Math.hypot(
                rescuer.presence.x - target.presence.x,
                rescuer.presence.z - target.presence.z
        );
        if (dist > SOS_ASSIST_MAX_DIST) {
            return;
        }

        // Atomically claim the SOS rescue so two rescuers cannot double-claim the same reward
        synchronized (target.presence) {
            if (!target.presence.sosActive) {
                return;
            }
            target.presence.sosActive = false;
            target.presence.sosReason = "";
            target.presence.sosStartedAtMs = 0L;
        }

        final Long rescuerId = rescuer.playerId;
        final String rescuerBoatCode = rescuer.presence.boatCode;
        final String rescuerName = rescuer.presence.displayName;
        final String targetBoatCode = target.presence.boatCode;

        // Persist +500,000 VND reward & 45% restoration on Quarkus worker pool (never block event loop!)
        Infrastructure.getDefaultWorkerPool().execute(() -> {
            EconomyService.SosAssistSettlement settlement = null;
            try {
                settlement = economyService.settleSosAssistReward(rescuerId, targetId, SOS_ASSIST_REWARD_VND);
            } catch (Exception e) {
                LOG.errorf(e, "Failed to persist SOS assist reward (%d -> %d)", rescuerId, targetId);
            }

            ObjectNode baseResolved = objectMapper.createObjectNode();
            baseResolved.put("type", "sos_resolved");
            baseResolved.put("targetId", targetId);
            baseResolved.put("targetBoatCode", targetBoatCode);
            baseResolved.put("rescuerId", rescuerId);
            baseResolved.put("rescuerBoatCode", rescuerBoatCode);
            baseResolved.put("rescuerName", rescuerName);
            baseResolved.put("reward", SOS_ASSIST_REWARD_VND);

            String observerJson = baseResolved.toString();

            for (ActiveClient client : clientsByPlayer.values()) {
                if (!client.isOpen()) continue;
                if (Objects.equals(client.playerId, rescuerId) && settlement != null && settlement.rescuerSave() != null) {
                    ObjectNode forRescuer = baseResolved.deepCopy();
                    forRescuer.set("save", settlement.rescuerSave());
                    client.sendTextNonBlocking(forRescuer.toString(), false);
                } else if (Objects.equals(client.playerId, targetId) && settlement != null && settlement.targetSave() != null) {
                    ObjectNode forTarget = baseResolved.deepCopy();
                    forTarget.set("save", settlement.targetSave());
                    client.sendTextNonBlocking(forTarget.toString(), false);
                } else {
                    client.sendTextNonBlocking(observerJson, false);
                }
            }
        });
    }

    /** Persists and broadcasts a system VHF Channel 16 notice (new arrival, storm alert, big catch >= 500kg). */
    public void broadcastSystemChat(String text) {
        if (text == null || text.isBlank()) return;
        long nowMs = System.currentTimeMillis();
        ObjectNode chatMsg = objectMapper.createObjectNode();
        chatMsg.put("type", "CHAT_MSG");
        chatMsg.put("id", String.valueOf(chatMsgSeq.incrementAndGet()));
        chatMsg.put("playerId", 0L);
        chatMsg.put("displayName", "Đài VHF 16");
        chatMsg.put("boatCode", "VHF-16");
        chatMsg.put("text", text.trim());
        chatMsg.put("timestamp", nowMs);
        chatMsg.put("system", true);

        vhfChatService.appendMessage(chatMsg);
        broadcastEventAll(chatMsg.toString());
    }

    private void sendChatHistoryTo(ActiveClient target) {
        List<JsonNode> history = vhfChatService.getRecentMessages();
        ObjectNode packet = objectMapper.createObjectNode();
        packet.put("type", "CHAT_HISTORY");
        ArrayNode arr = packet.putArray("messages");
        for (JsonNode msg : history) {
            arr.add(msg);
        }
        target.sendTextNonBlocking(packet.toString(), false);
    }

    private void broadcastEventAll(String json) {
        for (ActiveClient client : clientsByPlayer.values()) {
            if (client.isOpen()) {
                client.sendTextNonBlocking(json, false);
            }
        }
    }

    // =========================================================================
    // Walkie-Talkie VHF Audio Broadcast over WebSocket (1 MB max frame)
    // =========================================================================

    private void handleVhfAudioBroadcast(ActiveClient sender, JsonNode root) {
        String audioBase64 = root.path("audioBase64").asText("");
        if (audioBase64.isEmpty() || audioBase64.length() > 950_000) {
            return;
        }
        String mimeType = root.path("mimeType").asText("audio/webm");
        if (mimeType.length() > 80) {
            mimeType = "audio/webm";
        }
        String senderName = root.path("senderName").asText("");
        if (senderName.isBlank()) {
            senderName = sender.presence.boatCode + " · " + sender.presence.displayName;
        } else if (senderName.length() > 64) {
            senderName = senderName.substring(0, 64);
        }

        ObjectNode out = objectMapper.createObjectNode();
        out.put("type", "vhf_audio");
        out.put("senderId", sender.playerId);
        out.put("senderName", senderName);
        out.put("boatCode", sender.presence.boatCode);
        out.put("displayName", sender.presence.displayName);
        out.put("mimeType", mimeType);
        out.put("audioBase64", audioBase64);

        broadcastEventExcept(sender.playerId, out.toString());
    }

    // =========================================================================
    // WebRTC VHF Voice Signaling (legacy)
    // =========================================================================

    private void relayVoiceSignal(ActiveClient sender, String type, JsonNode root) {
        long targetId = root.path("targetPlayerId").asLong(-1L);
        if (targetId <= 0 || Objects.equals(targetId, sender.playerId)) {
            return;
        }
        ActiveClient target = clientsByPlayer.get(targetId);
        if (target == null || !target.isOpen()) {
            return;
        }
        ObjectNode out = objectMapper.createObjectNode();
        out.put("type", type);
        out.put("fromPlayerId", sender.playerId);
        out.put("boatCode", sender.presence.boatCode);
        out.put("displayName", sender.presence.displayName);
        JsonNode payload = root.get("payload");
        if (payload != null) {
            out.set("payload", payload);
        }
        target.sendTextNonBlocking(out.toString(), false);
    }

    private void handleVoiceSpeaking(ActiveClient sender, JsonNode root) {
        boolean speaking = root.path("speaking").asBoolean(false);
        sender.presence.voiceSpeaking = speaking;

        ObjectNode ev = objectMapper.createObjectNode();
        ev.put("type", "VOICE_SPEAKING");
        ev.put("playerId", sender.playerId);
        ev.put("boatCode", sender.presence.boatCode);
        ev.put("displayName", sender.presence.displayName);
        ev.put("speaking", speaking);
        broadcastEventExcept(sender.playerId, ev.toString());
    }

    // =========================================================================
    // Alongside Vessel Trading (Server-Authoritative & Atomic PostgreSQL Swap)
    // =========================================================================

    private void handleTradeInvite(ActiveClient sender, JsonNode root) {
        long targetId = root.path("targetPlayerId").asLong(-1L);
        if (targetId <= 0 || Objects.equals(targetId, sender.playerId)) {
            return;
        }
        ActiveClient target = clientsByPlayer.get(targetId);
        if (target == null || !target.isOpen()) {
            sendTradeError(sender, "Tàu đối tác hiện không trực tuyến.");
            return;
        }

        double dist = Math.hypot(sender.presence.x - target.presence.x, sender.presence.z - target.presence.z);
        if (dist > TRADE_INVITE_MAX_DIST) {
            sendTradeError(sender, "Hai tàu cần áp sát trong phạm vi 40m để trao đổi áp mạn.");
            return;
        }

        if (playerActiveTradeId.containsKey(sender.playerId)) {
            sendTradeError(sender, "Bạn đang trong một phiên trao đổi khác.");
            return;
        }
        if (playerActiveTradeId.containsKey(target.playerId)) {
            sendTradeError(sender, "Tàu " + target.presence.boatCode + " đang bận trao đổi với tàu khác.");
            return;
        }

        TradeSession session = new TradeSession(
                sender.playerId,
                sender.presence.boatCode,
                sender.presence.displayName,
                target.playerId,
                target.presence.boatCode,
                target.presence.displayName
        );
        tradesById.put(session.tradeId, session);
        playerActiveTradeId.put(sender.playerId, session.tradeId);
        playerActiveTradeId.put(target.playerId, session.tradeId);

        ObjectNode inviteToTarget = objectMapper.createObjectNode();
        inviteToTarget.put("type", "TRADE_INVITE");
        inviteToTarget.put("tradeId", session.tradeId);
        inviteToTarget.put("fromPlayerId", sender.playerId);
        inviteToTarget.put("boatCode", sender.presence.boatCode);
        inviteToTarget.put("displayName", sender.presence.displayName);
        target.sendTextNonBlocking(inviteToTarget.toString(), false);

        ObjectNode pendingToSender = objectMapper.createObjectNode();
        pendingToSender.put("type", "TRADE_INVITE_SENT");
        pendingToSender.put("tradeId", session.tradeId);
        pendingToSender.put("targetPlayerId", target.playerId);
        pendingToSender.put("boatCode", target.presence.boatCode);
        pendingToSender.put("displayName", target.presence.displayName);
        sender.sendTextNonBlocking(pendingToSender.toString(), false);
    }

    private void handleTradeAccept(ActiveClient acceptor, JsonNode root) {
        String tradeId = root.path("tradeId").asText("");
        TradeSession session = tradesById.get(tradeId);
        if (session == null || !Objects.equals(session.playerBId, acceptor.playerId) || session.accepted) {
            return;
        }
        ActiveClient inviter = clientsByPlayer.get(session.playerAId);
        if (inviter == null || !inviter.isOpen()) {
            cancelTradeSession(session, "Tàu mời đã ngắt kết nối.");
            return;
        }

        double dist = Math.hypot(inviter.presence.x - acceptor.presence.x, inviter.presence.z - acceptor.presence.z);
        if (dist > TRADE_DRIFT_CANCEL_DIST) {
            cancelTradeSession(session, "Hai tàu đã trôi xa nhau quá 75m.");
            return;
        }

        session.accepted = true;
        // Load authoritative PostgreSQL balances & capacities on Quarkus worker pool (never Vert.x event loop)
        Infrastructure.getDefaultWorkerPool().execute(() -> {
            try {
                session.limitsA = tradeService.loadVesselLimits(session.playerAId);
                session.limitsB = tradeService.loadVesselLimits(session.playerBId);
                if (tradesById.containsKey(session.tradeId)) {
                    broadcastTradeState(session);
                }
            } catch (Throwable t) {
                LOG.error("Failed loading trade vessel limits", t);
                cancelTradeSession(session, "Lỗi đọc dữ liệu tàu từ máy chủ.");
            }
        });
    }

    private void handleTradeDecline(ActiveClient decliner, JsonNode root) {
        String tradeId = root.path("tradeId").asText("");
        TradeSession session = tradeId.isEmpty()
                ? findPlayerTrade(decliner.playerId)
                : tradesById.get(tradeId);
        if (session == null || !session.involves(decliner.playerId)) {
            return;
        }
        cancelTradeSession(session, "Tàu " + decliner.presence.boatCode + " đã từ chối lời mời trao đổi.");
    }

    private void handleTradeUpdateOffer(ActiveClient actor, JsonNode root) {
        String tradeId = root.path("tradeId").asText("");
        TradeSession session = tradeId.isEmpty()
                ? findPlayerTrade(actor.playerId)
                : tradesById.get(tradeId);
        if (session == null || !session.accepted || session.committing || !session.involves(actor.playerId)) {
            return;
        }
        JsonNode offerNode = root.get("offer");
        if (offerNode == null || !offerNode.isObject()) {
            return;
        }

        boolean changed = false;
        synchronized (session) {
            if (session.committing) return;
            TradeSession.Offer targetOffer = session.isPlayerA(actor.playerId) ? session.offerA : session.offerB;
            TradeSession.VesselLimits lim = session.isPlayerA(actor.playerId) ? session.limitsA : session.limitsB;

            long nextMoney = Math.max(0L, Math.min(lim.money, Math.round(offerNode.path("money").asDouble(0.0))));
            double nextFuel = Math.max(0.0, Math.min(lim.fuel, Math.round(offerNode.path("fuel").asDouble(0.0) * 10.0) / 10.0));
            double nextIce = Math.max(0.0, Math.min(lim.ice, Math.round(offerNode.path("ice").asDouble(0.0) * 10.0) / 10.0));

            if (nextMoney != targetOffer.money
                    || Math.abs(nextFuel - targetOffer.fuel) > 0.05
                    || Math.abs(nextIce - targetOffer.ice) > 0.05) {
                changed = true;
            }

            JsonNode cargoNode = offerNode.get("cargo");
            Map<String, Integer> nextCargo = new HashMap<>(8);
            for (String sp : TradeSession.SPECIES_KEYS) {
                int maxSp = lim.cargo.getOrDefault(sp, 0);
                int req = cargoNode != null && cargoNode.isObject()
                        ? (int) Math.round(cargoNode.path(sp).asDouble(0.0))
                        : 0;
                int clamped = Math.max(0, Math.min(maxSp, req));
                nextCargo.put(sp, clamped);
                if (clamped != targetOffer.cargo.getOrDefault(sp, 0)) {
                    changed = true;
                }
            }

            // Ignore identical redundant updates so ready flags are NEVER spuriously reset
            if (!changed) {
                return;
            }

            targetOffer.money = nextMoney;
            targetOffer.fuel = nextFuel;
            targetOffer.ice = nextIce;
            for (String sp : TradeSession.SPECIES_KEYS) {
                targetOffer.cargo.put(sp, nextCargo.get(sp));
            }

            // Anti-scam: genuine offer edit resets BOTH players' confirmation flags
            session.readyA = false;
            session.readyB = false;
        }

        broadcastTradeState(session);
    }

    private void handleTradeConfirm(ActiveClient actor, JsonNode root) {
        String tradeId = root.path("tradeId").asText("");
        TradeSession session = tradeId.isEmpty()
                ? findPlayerTrade(actor.playerId)
                : tradesById.get(tradeId);
        if (session == null || !session.accepted || !session.involves(actor.playerId)) {
            return;
        }

        boolean shouldCommit = false;
        boolean stateChanged = false;
        synchronized (session) {
            if (session.committing) return;
            boolean ready = root.path("ready").asBoolean(true);
            if (session.isPlayerA(actor.playerId)) {
                if (session.readyA != ready) {
                    session.readyA = ready;
                    stateChanged = true;
                }
            } else {
                if (session.readyB != ready) {
                    session.readyB = ready;
                    stateChanged = true;
                }
            }
            if (session.readyA && session.readyB) {
                session.committing = true;
                shouldCommit = true;
                stateChanged = true;
            }
        }

        if (stateChanged) {
            broadcastTradeState(session);
        }

        if (shouldCommit) {
            Infrastructure.getDefaultWorkerPool().execute(() -> executeAtomicTradeOnWorker(session));
        }
    }

    private void handleTradeCancel(ActiveClient actor, JsonNode root) {
        String tradeId = root.path("tradeId").asText("");
        TradeSession session = tradeId.isEmpty()
                ? findPlayerTrade(actor.playerId)
                : tradesById.get(tradeId);
        if (session == null || !session.involves(actor.playerId)) {
            return;
        }
        cancelTradeSession(session, "Tàu " + actor.presence.boatCode + " đã hủy phiên trao đổi.");
    }

    private void executeAtomicTradeOnWorker(TradeSession session) {
        try {
            // Re-verify both vessels are still connected & within 75m right before committing
            ActiveClient clientA = clientsByPlayer.get(session.playerAId);
            ActiveClient clientB = clientsByPlayer.get(session.playerBId);
            if (clientA == null || !clientA.isOpen() || clientB == null || !clientB.isOpen()) {
                cancelTradeSession(session, "Một trong hai tàu đã ngắt kết nối trước khi chốt.");
                return;
            }
            double dist = Math.hypot(clientA.presence.x - clientB.presence.x, clientA.presence.z - clientB.presence.z);
            if (dist > TRADE_DRIFT_CANCEL_DIST) {
                cancelTradeSession(session, "Hai tàu đã trôi xa nhau quá 75m.");
                return;
            }

            TradeService.CommitResult result = tradeService.commitAtomicTrade(session);
            if (!result.success()) {
                synchronized (session) {
                    session.committing = false;
                    session.readyA = false;
                    session.readyB = false;
                    if (result.freshLimitsA() != null) session.limitsA = result.freshLimitsA();
                    if (result.freshLimitsB() != null) session.limitsB = result.freshLimitsB();
                }
                // Broadcast reset state FIRST, then send TRADE_ERROR so UI keeps the error banner visible
                broadcastTradeState(session);
                sendTradeError(clientA, result.errorMessage());
                sendTradeError(clientB, result.errorMessage());
                return;
            }

            // Success: clean up session & send updated authoritative PlayerSaveData to both captains
            removeTradeMappings(session);

            ObjectNode doneA = objectMapper.createObjectNode();
            doneA.put("type", "TRADE_COMPLETED");
            doneA.put("tradeId", session.tradeId);
            doneA.put("partnerBoatCode", session.boatCodeB);
            doneA.set("save", result.updatedSaveA());
            clientA.sendTextNonBlocking(doneA.toString(), false);

            ObjectNode doneB = objectMapper.createObjectNode();
            doneB.put("type", "TRADE_COMPLETED");
            doneB.put("tradeId", session.tradeId);
            doneB.put("partnerBoatCode", session.boatCodeA);
            doneB.set("save", result.updatedSaveB());
            clientB.sendTextNonBlocking(doneB.toString(), false);

            LOG.infof("Atomic trade completed: %s <-> %s (tradeId=%s)", session.boatCodeA, session.boatCodeB, session.tradeId);
        } catch (Throwable t) {
            LOG.error("Atomic trade commit error", t);
            cancelTradeSession(session, "Lỗi máy chủ khi thực hiện trao đổi.");
        }
    }

    private void broadcastTradeState(TradeSession session) {
        ActiveClient clientA = clientsByPlayer.get(session.playerAId);
        ActiveClient clientB = clientsByPlayer.get(session.playerBId);

        ObjectNode packet = objectMapper.createObjectNode();
        packet.put("type", "TRADE_STATE");
        packet.put("tradeId", session.tradeId);
        packet.put("playerAId", session.playerAId);
        packet.put("boatCodeA", session.boatCodeA);
        packet.put("displayNameA", session.displayNameA);
        packet.put("playerBId", session.playerBId);
        packet.put("boatCodeB", session.boatCodeB);
        packet.put("displayNameB", session.displayNameB);
        packet.put("readyA", session.readyA);
        packet.put("readyB", session.readyB);
        packet.put("committing", session.committing);
        packet.set("offerA", serializeOffer(session.offerA));
        packet.set("offerB", serializeOffer(session.offerB));
        packet.set("limitsA", serializeLimits(session.limitsA));
        packet.set("limitsB", serializeLimits(session.limitsB));

        String json = packet.toString();
        if (clientA != null && clientA.isOpen()) clientA.sendTextNonBlocking(json, false);
        if (clientB != null && clientB.isOpen()) clientB.sendTextNonBlocking(json, false);
    }

    private ObjectNode serializeOffer(TradeSession.Offer offer) {
        ObjectNode node = objectMapper.createObjectNode();
        node.put("money", offer.money);
        node.put("fuel", round1(offer.fuel));
        node.put("ice", round1(offer.ice));
        ObjectNode cargo = node.putObject("cargo");
        for (String sp : TradeSession.SPECIES_KEYS) {
            cargo.put(sp, offer.cargo.getOrDefault(sp, 0));
        }
        return node;
    }

    private ObjectNode serializeLimits(TradeSession.VesselLimits lim) {
        ObjectNode node = objectMapper.createObjectNode();
        node.put("money", lim.money);
        node.put("fuel", round1(lim.fuel));
        node.put("maxFuel", round1(lim.maxFuel));
        node.put("ice", round1(lim.ice));
        node.put("maxIce", round1(lim.maxIce));
        node.put("usedCargoKg", lim.usedCargoKg);
        node.put("maxCargoKg", lim.maxCargoKg);
        ObjectNode cargo = node.putObject("cargo");
        for (String sp : TradeSession.SPECIES_KEYS) {
            cargo.put(sp, lim.cargo.getOrDefault(sp, 0));
        }
        return node;
    }

    private void sendTradeError(ActiveClient client, String message) {
        if (client == null || !client.isOpen()) return;
        ObjectNode err = objectMapper.createObjectNode();
        err.put("type", "TRADE_ERROR");
        err.put("message", message);
        client.sendTextNonBlocking(err.toString(), false);
    }

    private TradeSession findPlayerTrade(Long playerId) {
        String tid = playerActiveTradeId.get(playerId);
        return tid != null ? tradesById.get(tid) : null;
    }

    private void cancelPlayerTradeIfAny(Long playerId, String reason) {
        TradeSession session = findPlayerTrade(playerId);
        if (session != null) {
            cancelTradeSession(session, reason);
        }
    }

    private void removeTradeMappings(TradeSession session) {
        tradesById.remove(session.tradeId, session);
        playerActiveTradeId.remove(session.playerAId, session.tradeId);
        playerActiveTradeId.remove(session.playerBId, session.tradeId);
    }

    private void cancelTradeSession(TradeSession session, String reason) {
        if (tradesById.remove(session.tradeId) == null) {
            return;
        }
        playerActiveTradeId.remove(session.playerAId, session.tradeId);
        playerActiveTradeId.remove(session.playerBId, session.tradeId);

        ObjectNode ev = objectMapper.createObjectNode();
        ev.put("type", "TRADE_CANCELLED");
        ev.put("tradeId", session.tradeId);
        ev.put("reason", reason);
        String json = ev.toString();

        ActiveClient a = clientsByPlayer.get(session.playerAId);
        ActiveClient b = clientsByPlayer.get(session.playerBId);
        if (a != null && a.isOpen()) a.sendTextNonBlocking(json, false);
        if (b != null && b.isOpen()) b.sendTextNonBlocking(json, false);
    }

    private void checkTradeDistancesAndExpiry(long nowMs) {
        if (tradesById.isEmpty()) return;
        for (TradeSession session : new ArrayList<>(tradesById.values())) {
            if (session.committing) continue;
            if (!session.accepted && (nowMs - session.createdAtMs) > TRADE_INVITE_TIMEOUT_MS) {
                cancelTradeSession(session, "Lời mời trao đổi đã hết hạn.");
                continue;
            }
            ActiveClient a = clientsByPlayer.get(session.playerAId);
            ActiveClient b = clientsByPlayer.get(session.playerBId);
            if (a == null || !a.isOpen() || b == null || !b.isOpen()) {
                cancelTradeSession(session, "Đối tác đã ngắt kết nối.");
                continue;
            }
            double dist = Math.hypot(a.presence.x - b.presence.x, a.presence.z - b.presence.z);
            if (dist > TRADE_DRIFT_CANCEL_DIST) {
                cancelTradeSession(session, "Hai tàu đã trôi xa nhau quá 75m.");
            }
        }
    }

    private void applyStateMessage(PlayerPresence p, ClientStateMessage msg) {
        if (msg.x != null && Double.isFinite(msg.x) && Math.abs(msg.x) <= 50_000.0) {
            p.x = msg.x;
        }
        if (msg.z != null && Double.isFinite(msg.z) && Math.abs(msg.z) <= 50_000.0) {
            p.z = msg.z;
        }
        if (msg.yaw != null && Double.isFinite(msg.yaw)) {
            p.yaw = msg.yaw;
        }
        if (msg.speed != null && Double.isFinite(msg.speed)) {
            p.speed = Math.max(-5.0, Math.min(18.0, msg.speed));
        }
        if (msg.throttle != null && Double.isFinite(msg.throttle)) {
            p.throttle = Math.max(-1.0, Math.min(1.0, msg.throttle));
        }
        if (msg.rudder != null && Double.isFinite(msg.rudder)) {
            p.rudder = Math.max(-1.0, Math.min(1.0, msg.rudder));
        }
        if (msg.lightOn != null) {
            p.lightOn = msg.lightOn;
        }
        if (msg.lightsLevel != null) {
            p.lightsLevel = Math.max(1, Math.min(4, msg.lightsLevel));
        }
        if (msg.radarLevel != null) {
            p.radarLevel = Math.max(1, Math.min(4, msg.radarLevel));
        }
        if (msg.hornActive != null) {
            p.hornActive = msg.hornActive;
        }
        if (msg.towingActive != null) {
            p.towingActive = msg.towingActive;
        }

        if (msg.netState != null) {
            String ns = msg.netState;
            if (!("IDLE".equals(ns) || "DEPLOYING".equals(ns) || "CLOSING".equals(ns) || "HAULING".equals(ns))) {
                ns = "IDLE";
            }
            p.netState = ns;
            if ("IDLE".equals(ns)) {
                p.netPoints = Collections.emptyList();
            } else if (msg.netPoints != null) {
                int count = Math.min(msg.netPoints.size(), MAX_NET_POINTS);
                List<double[]> parsed = new ArrayList<>(count);
                for (int i = 0; i < count; i++) {
                    List<Double> pt = msg.netPoints.get(i);
                    if (pt != null && pt.size() >= 2) {
                        Double px = pt.get(0);
                        Double pz = pt.get(1);
                        if (px != null && pz != null && Double.isFinite(px) && Double.isFinite(pz)) {
                            parsed.add(new double[] { px, pz });
                        }
                    }
                }
                p.netPoints = parsed;
            }
        }
    }

    private void applyHornMessage(PlayerPresence p, ClientStateMessage msg, long nowMs) {
        boolean active = Boolean.TRUE.equals(msg.active) || Boolean.TRUE.equals(msg.hornActive);
        p.hornActive = active;

        if (active && (nowMs - p.lastHornBroadcastMs) >= HORN_BROADCAST_COOLDOWN_MS) {
            p.lastHornBroadcastMs = nowMs;
            ObjectNode hornEvent = objectMapper.createObjectNode();
            hornEvent.put("type", "PLAYER_HORN");
            hornEvent.put("playerId", p.playerId);
            hornEvent.put("boatCode", p.boatCode);
            hornEvent.put("x", round2(p.x));
            hornEvent.put("z", round2(p.z));
            hornEvent.put("active", true);
            broadcastEventExcept(p.playerId, hornEvent.toString());
        }
    }

    /** Immortal 10 Hz broadcast wrapper — never lets any exception terminate the executor loop. */
    private void safeBroadcastTick() {
        try {
            broadcastTick();
        } catch (Throwable t) {
            LOG.error("Broadcast tick error (loop remains alive)", t);
        }
    }

    private void broadcastTick() {
        // Always advance shared server world clock even if 0 players are connected
        WorldClockService.WorldEnvironmentSnapshot env = worldClockService.advanceAndSnapshot();
        if (env.stormWarningSec() > 1.0 && !stormWarnBroadcasted) {
            stormWarnBroadcasted = true;
            if (!clientsByPlayer.isEmpty()) {
                broadcastSystemChat(
                        "⚠️ Cảnh báo bão toàn ngư trường: Áp thấp nhiệt đới đang vào — Dự kiến GIÔNG BÃO sau 45s!"
                );
            }
        } else if (env.stormWarningSec() <= 0.1 && stormWarnBroadcasted) {
            stormWarnBroadcasted = false;
        }
        if (clientsByPlayer.isEmpty()) {
            return;
        }

        long nowMs = System.currentTimeMillis();

        // Sweep ONLY genuinely closed connections (never kick live open background tabs)
        List<ActiveClient> deadClients = null;
        for (ActiveClient client : clientsByPlayer.values()) {
            if (!client.isOpen()) {
                if (deadClients == null) {
                    deadClients = new ArrayList<>();
                }
                deadClients.add(client);
            }
        }
        if (deadClients != null) {
            for (ActiveClient dead : deadClients) {
                unregisterByWsId(dead.wsId);
            }
            if (clientsByPlayer.isEmpty()) {
                return;
            }
        }

        // Enforce 75m drift cancel & 30s invite expiry on active alongside trades
        checkTradeDistancesAndExpiry(nowMs);

        List<ActiveClient> snapshotList = new ArrayList<>(clientsByPlayer.values());
        int onlineCount = snapshotList.size();
        long seq = broadcastSeq.incrementAndGet();

        // Pre-serialize each vessel once per 100ms tick
        Map<Long, ObjectNode> vesselNodes = new HashMap<>(onlineCount * 2);
        for (ActiveClient c : snapshotList) {
            vesselNodes.put(c.playerId, serializeVesselNode(c.presence));
        }

        for (ActiveClient target : snapshotList) {
            if (!target.isOpen()) {
                continue;
            }
            ObjectNode packet = buildSnapshotEnvelope(nowMs, seq, onlineCount, env);
            ArrayNode others = packet.putArray("players");
            for (ActiveClient other : snapshotList) {
                if (!Objects.equals(other.playerId, target.playerId)) {
                    others.add(vesselNodes.get(other.playerId));
                }
            }
            target.sendTextNonBlocking(packet.toString(), true);
        }
    }

    private void sendImmediateSnapshotTo(ActiveClient target) {
        long nowMs = System.currentTimeMillis();
        long seq = broadcastSeq.incrementAndGet();
        WorldClockService.WorldEnvironmentSnapshot env = worldClockService.advanceAndSnapshot();
        List<ActiveClient> snapshotList = new ArrayList<>(clientsByPlayer.values());

        ObjectNode packet = buildSnapshotEnvelope(nowMs, seq, snapshotList.size(), env);
        ArrayNode others = packet.putArray("players");
        for (ActiveClient other : snapshotList) {
            if (!Objects.equals(other.playerId, target.playerId)) {
                others.add(serializeVesselNode(other.presence));
            }
        }
        target.sendTextNonBlocking(packet.toString(), false);
    }

    private ObjectNode buildSnapshotEnvelope(
            long nowMs,
            long seq,
            int onlineCount,
            WorldClockService.WorldEnvironmentSnapshot env
    ) {
        ObjectNode packet = objectMapper.createObjectNode();
        packet.put("type", "WORLD_SNAPSHOT");
        packet.put("serverTimeMs", nowMs);
        packet.put("seq", seq);
        packet.put("onlineCount", onlineCount);
        packet.put("timeOfDay", Math.round(env.timeOfDay() * 10000.0) / 10000.0);
        packet.put("weather", env.weather());
        packet.put("weatherNext", env.weatherNext());
        double warnRounded = Math.round(env.stormWarningSec() * 10.0) / 10.0;
        packet.put("stormWarningSec", warnRounded);
        packet.put("stormWarningSeconds", warnRounded);
        return packet;
    }

    private ObjectNode serializeVesselNode(PlayerPresence p) {
        ObjectNode node = objectMapper.createObjectNode();
        node.put("playerId", p.playerId);
        node.put("displayName", p.displayName);
        node.put("boatCode", p.boatCode);
        node.put("x", round2(p.x));
        node.put("z", round2(p.z));
        node.put("yaw", Math.round(p.yaw * 1000.0) / 1000.0);
        node.put("speed", round2(p.speed));
        node.put("throttle", round2(p.throttle));
        node.put("rudder", round2(p.rudder));
        node.put("lightOn", p.lightOn);
        node.put("lightsLevel", p.lightsLevel);
        node.put("radarLevel", p.radarLevel);
        node.put("netState", p.netState);
        node.put("hornActive", p.hornActive);
        node.put("speaking", p.voiceSpeaking);
        node.put("sosActive", p.sosActive);
        node.put("sosReason", p.sosReason != null ? p.sosReason : "");
        node.put("towingActive", p.towingActive);

        List<double[]> pts = p.netPoints;
        if (!"IDLE".equals(p.netState) && pts != null && !pts.isEmpty()) {
            ArrayNode arr = node.putArray("netPoints");
            for (double[] pt : pts) {
                ArrayNode pair = arr.addArray();
                pair.add(round1(pt[0]));
                pair.add(round1(pt[1]));
            }
        }
        return node;
    }

    private void broadcastEventExcept(Long excludePlayerId, String json) {
        for (ActiveClient client : clientsByPlayer.values()) {
            if (!Objects.equals(client.playerId, excludePlayerId) && client.isOpen()) {
                client.sendTextNonBlocking(json, false);
            }
        }
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
