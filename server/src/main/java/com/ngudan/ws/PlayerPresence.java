package com.ngudan.ws;

import java.util.Collections;
import java.util.List;

/**
 * Mutable real-time vessel presence stored inside ActiveClient.
 */
public final class PlayerPresence {

    public final Long playerId;
    public final String displayName;
    public final String boatCode;

    public volatile double x;
    public volatile double z;
    public volatile double yaw;
    public volatile double speed = 0.0;
    public volatile double throttle = 0.0;
    public volatile double rudder = 0.0;

    public volatile boolean lightOn = false;
    public volatile int lightsLevel = 1;
    public volatile int radarLevel = 1;

    public volatile String netState = "IDLE";
    public volatile List<double[]> netPoints = Collections.emptyList();

    public volatile boolean hornActive = false;
    public volatile boolean voiceSpeaking = false;
    public volatile boolean sosActive = false;
    public volatile String sosReason = "";
    public volatile long sosStartedAtMs = 0L;
    public volatile boolean towingActive = false;
    public volatile long lastHornBroadcastMs = 0L;
    public volatile long lastChatSentMs = 0L;
    public volatile long updatedAtMs;

    public PlayerPresence(
            Long playerId,
            String displayName,
            String boatCode,
            double initialX,
            double initialZ,
            double initialYaw,
            int initialLightsLevel,
            int initialRadarLevel
    ) {
        this.playerId = playerId;
        this.displayName = displayName;
        this.boatCode = boatCode;
        this.x = initialX;
        this.z = initialZ;
        this.yaw = initialYaw;
        this.lightsLevel = initialLightsLevel;
        this.radarLevel = initialRadarLevel;
        this.updatedAtMs = System.currentTimeMillis();
    }
}
