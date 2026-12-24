package com.ngudan.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import com.ngudan.ws.TradeSession;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.context.control.ActivateRequestContext;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import java.time.Instant;
import org.jboss.logging.Logger;

/**
 * Authoritative PostgreSQL transactional service for Alongside Vessel Trading (Step 6D).
 * Enforces exact UpgradeSystem capacity bounds and atomic dual-account swap with zero duplication.
 */
@ApplicationScoped
public class TradeService {

    private static final Logger LOG = Logger.getLogger(TradeService.class);

    // Must match client/src/engine/systems/UpgradeSystem.ts tier capacities 1:1 (Levels 1..5)
    private static final int[] FISH_CAPACITY_BY_LEVEL = { 2000, 3000, 4200, 5500, 7000 };
    private static final double[] ICE_CAPACITY_BY_LEVEL = { 400.0, 550.0, 720.0, 920.0, 1150.0 };
    private static final double[] FUEL_CAPACITY_BY_LEVEL = { 300.0, 400.0, 520.0, 680.0, 880.0 };

    @Inject
    ObjectMapper objectMapper;

    @Inject
    SaveValidationService saveValidationService;

    @Inject
    LeaderboardService leaderboardService;

    public record CommitResult(
            boolean success,
            String errorMessage,
            JsonNode updatedSaveA,
            JsonNode updatedSaveB,
            TradeSession.VesselLimits freshLimitsA,
            TradeSession.VesselLimits freshLimitsB
    ) {}

    /** Reads authoritative PostgreSQL vessel balances & upgrade capacities for UI display. */
    @ActivateRequestContext
    @Transactional
    public TradeSession.VesselLimits loadVesselLimits(Long playerId) {
        PlayerSaveEntity entity = ensureSaveEntity(playerId);
        ObjectNode root = parseOrCreateRoot(entity);
        return extractLimits(root);
    }

    /**
     * Atomically validates and executes a two-vessel swap in ONE PostgreSQL transaction.
     * Loads rows in deterministic ascending playerId order to prevent deadlocks.
     */
    @ActivateRequestContext
    @Transactional
    public CommitResult commitAtomicTrade(TradeSession session) {
        Long idA = session.playerAId;
        Long idB = session.playerBId;

        // Deterministic lock/load order
        PlayerSaveEntity first = ensureSaveEntity(Math.min(idA, idB));
        PlayerSaveEntity second = ensureSaveEntity(Math.max(idA, idB));
        PlayerSaveEntity entityA = idA.equals(first.player.id) ? first : second;
        PlayerSaveEntity entityB = idB.equals(first.player.id) ? first : second;

        ObjectNode saveA = parseOrCreateRoot(entityA);
        ObjectNode saveB = parseOrCreateRoot(entityB);

        TradeSession.VesselLimits limA = extractLimits(saveA);
        TradeSession.VesselLimits limB = extractLimits(saveB);

        TradeSession.Offer offA = session.offerA;
        TradeSession.Offer offB = session.offerB;

        if (offA.isEmpty() && offB.isEmpty()) {
            LOG.infof("Trade rejected [%s]: both offers empty", session.tradeId);
            return new CommitResult(false, "Chưa có vật phẩm hay tiền nào được đặt để trao đổi.", null, null, limA, limB);
        }

        // 1. Validate non-negative & sufficient balance on both vessels
        String errA = validateOfferAgainstBalance(session.boatCodeA, offA, limA);
        if (errA != null) {
            LOG.infof("Trade rejected [%s]: %s", session.tradeId, errA);
            return new CommitResult(false, errA, null, null, limA, limB);
        }
        String errB = validateOfferAgainstBalance(session.boatCodeB, offB, limB);
        if (errB != null) {
            LOG.infof("Trade rejected [%s]: %s", session.tradeId, errB);
            return new CommitResult(false, errB, null, null, limA, limB);
        }

        // 2. Validate post-swap capacity bounds on both receiving vessels
        String capErrA = validatePostSwapCapacity(session.boatCodeA, limA, offA, offB);
        if (capErrA != null) {
            LOG.infof("Trade rejected [%s]: %s", session.tradeId, capErrA);
            return new CommitResult(false, capErrA, null, null, limA, limB);
        }
        String capErrB = validatePostSwapCapacity(session.boatCodeB, limB, offB, offA);
        if (capErrB != null) {
            LOG.infof("Trade rejected [%s]: %s", session.tradeId, capErrB);
            return new CommitResult(false, capErrB, null, null, limA, limB);
        }

        // 3. Apply atomic swap to both JSON documents & SQL columns
        Instant now = Instant.now();
        applySwapToSave(saveA, limA, offA, offB, now);
        applySwapToSave(saveB, limB, offB, offA, now);

        try {
            entityA.saveJson = objectMapper.writeValueAsString(saveA);
            entityB.saveJson = objectMapper.writeValueAsString(saveB);
        } catch (Exception e) {
            throw new IllegalStateException("Lỗi tuần tự hóa dữ liệu giao dịch.", e);
        }

        entityA.money = saveA.path("money").asLong(0L);
        entityA.updatedAt = now;
        entityB.money = saveB.path("money").asLong(0L);
        entityB.updatedAt = now;
        entityA.persist();
        entityB.persist();

        // Update Redis leaderboard ZSETs safely (never roll back a valid PostgreSQL trade on Redis hiccup)
        try {
            leaderboardService.updatePlayerScore(idA, entityA.money, entityA.totalFishCaughtKg);
            leaderboardService.updatePlayerScore(idB, entityB.money, entityB.totalFishCaughtKg);
        } catch (Exception e) {
            LOG.warnf("Leaderboard sync skipped after trade %s: %s", session.tradeId, e.getMessage());
        }

        return new CommitResult(
                true,
                null,
                saveA,
                saveB,
                extractLimits(saveA),
                extractLimits(saveB)
        );
    }

    private PlayerSaveEntity ensureSaveEntity(Long playerId) {
        PlayerSaveEntity entity = PlayerSaveEntity.findByPlayerId(playerId);
        if (entity != null) {
            return entity;
        }
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            throw new IllegalStateException("Không tìm thấy tài khoản thuyền trưởng #" + playerId);
        }
        saveValidationService.createAndPersistDefaultSave(player, Instant.now());
        return PlayerSaveEntity.findByPlayerId(playerId);
    }

    private ObjectNode parseOrCreateRoot(PlayerSaveEntity entity) {
        JsonNode parsed = saveValidationService.parseStoredJson(entity.saveJson);
        if (parsed != null && parsed.isObject()) {
            return (ObjectNode) parsed;
        }
        return saveValidationService.createDefaultSaveNode(Instant.now());
    }

    private TradeSession.VesselLimits extractLimits(ObjectNode root) {
        TradeSession.VesselLimits lim = new TradeSession.VesselLimits();
        lim.money = Math.max(0L, root.path("money").asLong(0L));
        lim.fuel = Math.max(0.0, root.path("fuel").asDouble(0.0));
        lim.ice = Math.max(0.0, root.path("ice").asDouble(0.0));

        JsonNode upg = root.path("upgrades");
        int shipTier = root.path("shipTier").asInt(1) == 2 ? 2 : 1;
        int holdLv = clampLevel(upg.path("hold").asInt(1));
        int sonarLv = upg.has("sonar") && upg.get("sonar").isNumber()
                ? clampLevel(upg.get("sonar").asInt(1))
                : clampLevel(upg.path("sonarFuel").asInt(1));

        lim.maxCargoKg = FISH_CAPACITY_BY_LEVEL[holdLv - 1]
                + (shipTier == 2 ? EconomyService.STEEL_SHIP_EXTRA_HOLD_KG : 0);
        lim.maxIce = ICE_CAPACITY_BY_LEVEL[holdLv - 1];
        lim.maxFuel = FUEL_CAPACITY_BY_LEVEL[sonarLv - 1];

        JsonNode bySpecies = root.path("cargo").path("bySpeciesKg");
        int sumCargo = 0;
        for (String sp : TradeSession.SPECIES_KEYS) {
            int kg = Math.max(0, (int) Math.round(bySpecies.path(sp).asDouble(0.0)));
            lim.cargo.put(sp, kg);
            sumCargo += kg;
        }
        lim.usedCargoKg = sumCargo;
        return lim;
    }

    private String validateOfferAgainstBalance(
            String boatCode,
            TradeSession.Offer offer,
            TradeSession.VesselLimits bal
    ) {
        if (offer.money < 0 || offer.fuel < 0 || offer.ice < 0) {
            return "Số lượng trao đổi không được âm.";
        }
        if (offer.money > bal.money) {
            return "Tàu " + boatCode + " không đủ tiền mặt để giao dịch.";
        }
        if (offer.fuel > bal.fuel + 0.25) {
            return "Tàu " + boatCode + " không đủ dầu Diesel để chuyển.";
        }
        if (offer.ice > bal.ice + 0.25) {
            return "Tàu " + boatCode + " không đủ đá lạnh để chuyển.";
        }
        for (String sp : TradeSession.SPECIES_KEYS) {
            int want = offer.cargo.getOrDefault(sp, 0);
            int have = bal.cargo.getOrDefault(sp, 0);
            if (want < 0) return "Khối lượng cá trao đổi không được âm.";
            if (want > have) {
                return "Tàu " + boatCode + " không đủ cá trong hầm để giao dịch.";
            }
        }
        return null;
    }

    private String validatePostSwapCapacity(
            String boatCode,
            TradeSession.VesselLimits cur,
            TradeSession.Offer giving,
            TradeSession.Offer receiving
    ) {
        double nextFuel = Math.max(0.0, cur.fuel - giving.fuel) + receiving.fuel;
        if (nextFuel > cur.maxFuel + 0.5) {
            return "Bình dầu tàu " + boatCode + " không đủ chỗ (tối đa " + Math.round(cur.maxFuel) + " L)!";
        }
        double nextIce = Math.max(0.0, cur.ice - giving.ice) + receiving.ice;
        if (nextIce > cur.maxIce + 0.5) {
            return "Hầm đá tàu " + boatCode + " không đủ chỗ (tối đa " + Math.round(cur.maxIce) + " kg)!";
        }
        int nextCargo = cur.usedCargoKg;
        for (String sp : TradeSession.SPECIES_KEYS) {
            nextCargo -= giving.cargo.getOrDefault(sp, 0);
            nextCargo += receiving.cargo.getOrDefault(sp, 0);
        }
        if (nextCargo > cur.maxCargoKg) {
            return "Hầm cá tàu " + boatCode + " không đủ chỗ trống (tối đa " + cur.maxCargoKg + " kg)!";
        }
        return null;
    }

    private void applySwapToSave(
            ObjectNode root,
            TradeSession.VesselLimits cur,
            TradeSession.Offer giving,
            TradeSession.Offer receiving,
            Instant now
    ) {
        long nextMoney = Math.max(0L, cur.money - giving.money + receiving.money);
        double nextFuel = Math.min(cur.maxFuel, Math.max(0.0, cur.fuel - giving.fuel + receiving.fuel));
        double nextIce = Math.min(cur.maxIce, Math.max(0.0, cur.ice - giving.ice + receiving.ice));

        root.put("savedAt", now.toString());
        root.put("money", nextMoney);
        root.put("fuel", Math.round(nextFuel * 10.0) / 10.0);
        root.put("ice", Math.round(nextIce * 10.0) / 10.0);

        ObjectNode cargoNode = root.has("cargo") && root.get("cargo").isObject()
                ? (ObjectNode) root.get("cargo")
                : root.putObject("cargo");
        ObjectNode bySpeciesNode = cargoNode.has("bySpeciesKg") && cargoNode.get("bySpeciesKg").isObject()
                ? (ObjectNode) cargoNode.get("bySpeciesKg")
                : cargoNode.putObject("bySpeciesKg");
        ObjectNode goldenNode = cargoNode.has("goldenBySpeciesKg") && cargoNode.get("goldenBySpeciesKg").isObject()
                ? (ObjectNode) cargoNode.get("goldenBySpeciesKg")
                : null;

        int totalAfter = 0;
        for (String sp : TradeSession.SPECIES_KEYS) {
            int nextKg = Math.max(
                    0,
                    cur.cargo.getOrDefault(sp, 0)
                            - giving.cargo.getOrDefault(sp, 0)
                            + receiving.cargo.getOrDefault(sp, 0)
            );
            bySpeciesNode.put(sp, nextKg);
            if (goldenNode != null) {
                int curGolden = Math.max(0, goldenNode.path(sp).asInt(0));
                goldenNode.put(sp, Math.min(nextKg, curGolden));
            }
            totalAfter += nextKg;
        }
        if (totalAfter == 0) {
            cargoNode.put("freshnessPct", 100);
        } else if (!cargoNode.has("freshnessPct")) {
            cargoNode.put("freshnessPct", 95);
        }
    }

    private static int clampLevel(int lv) {
        return Math.max(1, Math.min(5, lv));
    }
}
