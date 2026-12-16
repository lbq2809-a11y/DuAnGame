package com.ngudan.ws;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * In-memory state of an active or pending alongside-sea trade between two vessels (Step 6D).
 */
public final class TradeSession {

    public static final String[] SPECIES_KEYS = { "ca_com", "ca_nuc", "ca_trich", "ca_ngu" };

    public static final class Offer {
        public long money = 0L;
        public double fuel = 0.0;
        public double ice = 0.0;
        public final Map<String, Integer> cargo = new LinkedHashMap<>();

        public Offer() {
            for (String sp : SPECIES_KEYS) {
                cargo.put(sp, 0);
            }
        }

        public boolean isEmpty() {
            if (money > 0 || fuel > 0.05 || ice > 0.05) return false;
            for (Integer kg : cargo.values()) {
                if (kg != null && kg > 0) return false;
            }
            return true;
        }
    }

    public static final class VesselLimits {
        public long money = 0L;
        public double fuel = 0.0;
        public double maxFuel = 300.0;
        public double ice = 0.0;
        public double maxIce = 400.0;
        public int usedCargoKg = 0;
        public int maxCargoKg = 2000;
        public final Map<String, Integer> cargo = new LinkedHashMap<>();

        public VesselLimits() {
            for (String sp : SPECIES_KEYS) {
                cargo.put(sp, 0);
            }
        }
    }

    public final String tradeId = UUID.randomUUID().toString();
    public final Long playerAId;
    public final String boatCodeA;
    public final String displayNameA;

    public final Long playerBId;
    public final String boatCodeB;
    public final String displayNameB;

    public final long createdAtMs = System.currentTimeMillis();

    public volatile boolean accepted = false;
    public volatile boolean readyA = false;
    public volatile boolean readyB = false;
    public volatile boolean committing = false;

    public final Offer offerA = new Offer();
    public final Offer offerB = new Offer();

    public volatile VesselLimits limitsA = new VesselLimits();
    public volatile VesselLimits limitsB = new VesselLimits();

    public TradeSession(
            Long playerAId,
            String boatCodeA,
            String displayNameA,
            Long playerBId,
            String boatCodeB,
            String displayNameB
    ) {
        this.playerAId = playerAId;
        this.boatCodeA = boatCodeA;
        this.displayNameA = displayNameA;
        this.playerBId = playerBId;
        this.boatCodeB = boatCodeB;
        this.displayNameB = displayNameB;
    }

    public boolean involves(Long playerId) {
        return playerAId.equals(playerId) || playerBId.equals(playerId);
    }

    public boolean isPlayerA(Long playerId) {
        return playerAId.equals(playerId);
    }

    public Long getOtherPlayerId(Long playerId) {
        return playerAId.equals(playerId) ? playerBId : playerAId;
    }
}
