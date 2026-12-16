package com.ngudan.ws;

import io.quarkus.websockets.next.CloseReason;
import io.quarkus.websockets.next.WebSocketConnection;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jboss.logging.Logger;

/**
 * Encapsulates a single live WebSocket connection with its own unique UUID connectionId,
 * unproxied WebSocketConnection handle, PlayerPresence state, and non-overlapping async send guard.
 */
public final class ActiveClient {

    private static final Logger LOG = Logger.getLogger(ActiveClient.class);

    public final String connectionId = UUID.randomUUID().toString();
    public final String wsId;
    public final Long playerId;
    public final WebSocketConnection connection;
    public final PlayerPresence presence;

    /** Prevents overlapping WebSocket frames (TEXT_FULL_WRITING) on slow connections */
    private final AtomicBoolean writeInFlight = new AtomicBoolean(false);
    private volatile long writeStartedAtMs = 0L;

    public ActiveClient(WebSocketConnection unproxiedConnection, PlayerPresence presence) {
        this.wsId = unproxiedConnection.id();
        this.playerId = presence.playerId;
        this.connection = unproxiedConnection;
        this.presence = presence;
    }

    public boolean isOpen() {
        try {
            return connection.isOpen();
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * Thread-safe, non-blocking WebSocket text send.
     * If a previous frame is still being flushed for this socket, skips this 100ms tick cleanly
     * (snapshots are idempotent, so next 100ms tick carries fresher state).
     */
    public void sendTextNonBlocking(String payload, boolean allowDropIfBusy) {
        if (!isOpen()) {
            return;
        }
        if (allowDropIfBusy) {
            long now = System.currentTimeMillis();
            // Safety release in case an underlying Netty callback never fires on abrupt disconnect
            if (writeInFlight.get() && (now - writeStartedAtMs) > 2000L) {
                writeInFlight.set(false);
            }
            if (!writeInFlight.compareAndSet(false, true)) {
                return;
            }
            writeStartedAtMs = now;
        }
        try {
            connection.sendText(payload).subscribe().with(
                    ignored -> {
                        if (allowDropIfBusy) {
                            writeInFlight.set(false);
                        }
                    },
                    err -> {
                        if (allowDropIfBusy) {
                            writeInFlight.set(false);
                        }
                        LOG.debugf("WS send failed [conn=%s player=%d]: %s", connectionId, playerId, err.getMessage());
                    }
            );
        } catch (Throwable t) {
            if (allowDropIfBusy) {
                writeInFlight.set(false);
            }
            LOG.debugf("WS send exception [conn=%s player=%d]: %s", connectionId, playerId, t.getMessage());
        }
    }

    public void closeQuietly(int code, String reason) {
        try {
            if (isOpen()) {
                connection.close(new CloseReason(code, reason)).subscribe().with(
                        ignored -> {},
                        err -> {}
                );
            }
        } catch (Throwable ignored) {
            // Connection already closing/closed
        }
    }
}
