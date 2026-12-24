package com.ngudan.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import com.ngudan.ws.WorldRoomRegistry;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import java.text.NumberFormat;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;

/**
 * Server-Authoritative Anti-Cheat Economy Engine (Step 6C).
 * Performs all currency, fish market sales, supply refills, vessel upgrades, and rescue fees
 * directly inside PostgreSQL transactions using canonical tier prices matching Frontend 1:1.
 */
@ApplicationScoped
public class EconomyService {

    public static final String[] SPECIES_KEYS = { "ca_com", "ca_nuc", "ca_trich", "ca_ngu" };

    private static final Map<String, Integer> BASE_PRICES = Map.of(
            "ca_com", 35_000,
            "ca_trich", 42_000,
            "ca_nuc", 55_000,
            "ca_ngu", 115_000
    );

    private static final Map<String, String> SPECIES_NAMES = Map.of(
            "ca_com", "Cá cơm",
            "ca_trich", "Cá trích",
            "ca_nuc", "Cá nục",
            "ca_ngu", "Cá ngừ con"
    );

    public static final int[] FISH_CAPACITY_BY_LEVEL = { 2000, 3000, 4200, 5500, 7000 };
    public static final double[] ICE_CAPACITY_BY_LEVEL = { 400.0, 550.0, 720.0, 920.0, 1150.0 };
    public static final double[] FUEL_CAPACITY_BY_LEVEL = { 300.0, 400.0, 520.0, 680.0, 880.0 };

    // Upgrade costs matching client/src/engine/systems/UpgradeSystem.ts 1:1 (5 Core Lv1->5: 2M/3.5M/6M/10M)
    private static final Map<String, long[]> UPGRADE_COSTS = Map.of(
            "engine", new long[] { 0L, 2_000_000L, 3_500_000L, 6_000_000L, 10_000_000L },
            "hold", new long[] { 0L, 2_000_000L, 3_500_000L, 6_000_000L, 10_000_000L },
            "sonar", new long[] { 0L, 2_000_000L, 3_500_000L, 6_000_000L, 10_000_000L },
            "hull", new long[] { 0L, 2_000_000L, 3_500_000L, 6_000_000L, 10_000_000L },
            "net", new long[] { 0L, 2_000_000L, 3_500_000L, 6_000_000L, 10_000_000L },
            "lights", new long[] { 0L, 4_000_000L, 11_500_000L, 26_000_000L }
    );

    private static final Map<String, String> UPGRADE_LABELS = Map.of(
            "engine", "Động cơ",
            "hold", "Hầm lạnh",
            "sonar", "Radar Sonar",
            "hull", "Vỏ tàu gia cố",
            "net", "Lưới & Tời thủy lực",
            "lights", "Giàn đèn Cao áp"
    );

    private static final double MARKET_MULT_MIN = 0.80; // -20% floor
    private static final double MARKET_MULT_MAX = 1.55; // +55% surge ceiling
    private static final double GOLDEN_EXTRA_MULT = 0.80; // Golden School total = 1.8x (1.0 + 0.8 bonus)

    // Tier 2 Steel Offshore Trawler ("Tàu Vỏ Thép Quỳnh Lập") authoritative rules
    public static final long STEEL_SHIP_COST_VND = 35_000_000L;
    public static final int STEEL_SHIP_EXTRA_HOLD_KG = 3_000;
    private static final int STEEL_SHIP_REQUIRED_CORE_COUNT = 3;
    private static final int STEEL_SHIP_REQUIRED_MIN_LEVEL = 3;

    private static final long FUEL_PRICE_PER_LITER = 22_000L;
    private static final long ICE_PRICE_PER_KG = 2_500L;
    private static final long REPAIR_PRICE_PER_PCT = 25_000L;
    private static final double PORT_MAINTENANCE_FEE_RATE = 0.04;
    private static final long SEA_REFUEL_FEE_VND = 600_000L;
    private static final long TOW_RESCUE_FEE_VND = 400_000L;

    @Inject
    ObjectMapper objectMapper;

    @Inject
    SaveValidationService saveValidationService;

    @Inject
    LeaderboardService leaderboardService;

    @Inject
    WorldRoomRegistry worldRoomRegistry;

    public record EconomyActionResult(
            boolean ok,
            String message,
            long deltaVnd,
            int soldKg,
            JsonNode save,
            long grossRevenueVnd,
            long marketDeltaVnd,
            long goldenBonusVnd,
            long maintenanceFeeVnd,
            double maintenanceFeeRate
    ) {
        public EconomyActionResult(boolean ok, String message, long deltaVnd, int soldKg, JsonNode save) {
            this(ok, message, deltaVnd, soldKg, save, Math.max(0L, deltaVnd), 0L, 0L, 0L, 0.0);
        }
    }

    public record SosAssistSettlement(
            ObjectNode rescuerSave,
            ObjectNode targetSave
    ) {}

    /**
     * Authoritative fish sale at Quỳnh Lập Market.
     * If `speciesId` is null/blank -> sells ALL fish in hold; otherwise sells that specific species.
     */
    @Transactional
    public EconomyActionResult sellFish(Long playerId, String speciesId) {
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        JsonNode upgradesNode = root.path("upgrades");
        int engineLv = clampCoreLevel(upgradesNode.path("engine").asInt(1));
        int holdLevel = clampCoreLevel(upgradesNode.path("hold").asInt(1));
        int sonarLv = resolveSonarLevel(upgradesNode);
        int hullLv = clampCoreLevel(upgradesNode.path("hull").asInt(1));
        int netLv = clampCoreLevel(upgradesNode.path("net").asInt(1));
        // 5 core categories: Level 1 starter sum = 5 -> exempt (0%); fee 4% activates when total > 5
        int totalCoreLevel = engineLv + holdLevel + sonarLv + hullLv + netLv;
        double feeRate = totalCoreLevel > 5 ? PORT_MAINTENANCE_FEE_RATE : 0.0;
        int shipTier = resolveShipTier(root);
        int maxHoldKg = FISH_CAPACITY_BY_LEVEL[holdLevel - 1] + (shipTier == 2 ? STEEL_SHIP_EXTRA_HOLD_KG : 0);

        ObjectNode cargoNode = ensureObject(root, "cargo");
        ObjectNode bySpecies = ensureObject(cargoNode, "bySpeciesKg");
        ObjectNode goldenBySpecies = ensureObject(cargoNode, "goldenBySpeciesKg");
        double freshnessPct = clampDouble(cargoNode.path("freshnessPct").asDouble(100.0), 25.0, 100.0);
        double freshnessMult = computeFreshnessMultiplier(freshnessPct);

        // Enforce hold capacity clamp & golden subset clamp before valuing fish (anti-cheat)
        clampCargoToCapacity(bySpecies, maxHoldKg);
        clampGoldenToCargo(bySpecies, goldenBySpecies);

        boolean sellAll = (speciesId == null || speciesId.isBlank());
        if (!sellAll && !BASE_PRICES.containsKey(speciesId)) {
            return new EconomyActionResult(false, "Loài cá không hợp lệ.", 0, 0, null);
        }

        long totalBaseRevenue = 0L;
        long totalMarketRevenue = 0L;
        long totalGoldenBonus = 0L;
        int totalSoldKg = 0;
        JsonNode marketNode = root.path("market");

        for (String sp : SPECIES_KEYS) {
            if (!sellAll && !sp.equals(speciesId)) continue;
            int kg = Math.max(0, (int) Math.round(bySpecies.path(sp).asDouble(0.0)));
            if (kg <= 0) continue;

            int goldenKg = Math.min(kg, Math.max(0, (int) Math.round(goldenBySpecies.path(sp).asDouble(0.0))));
            long baseUnitPrice = Math.round(BASE_PRICES.get(sp) * freshnessMult);
            long marketUnitPrice = Math.round(resolveSafeMarketPrice(marketNode, sp) * freshnessMult);

            totalBaseRevenue += Math.round(kg * (double) baseUnitPrice);
            totalMarketRevenue += Math.round(kg * (double) marketUnitPrice);
            totalGoldenBonus += Math.round(goldenKg * (double) marketUnitPrice * GOLDEN_EXTRA_MULT);
            totalSoldKg += kg;
            bySpecies.put(sp, 0);
            goldenBySpecies.put(sp, 0);
        }

        if (totalSoldKg <= 0) {
            return new EconomyActionResult(false, "Hầm cá không có cá để bán.", 0, 0, root);
        }

        int remainingKg = sumCargo(bySpecies);
        if (remainingKg <= 0) {
            cargoNode.put("freshnessPct", 100);
        }

        long marketDeltaVnd = totalMarketRevenue - totalBaseRevenue;
        long grossRevenue = totalMarketRevenue + totalGoldenBonus;
        long maintenanceFeeVnd = feeRate > 0.0 ? Math.round(grossRevenue * feeRate) : 0L;
        long netRevenue = Math.max(0L, grossRevenue - maintenanceFeeVnd);

        long nextMoney = Math.max(0L, root.path("money").asLong(0L) + netRevenue);
        ObjectNode statsNode = ensureObject(root, "stats");
        long nextEarned = Math.max(0L, statsNode.path("totalMoneyEarnedVnd").asLong(0L) + netRevenue);
        statsNode.put("totalMoneyEarnedVnd", nextEarned);

        Instant now = Instant.now();
        root.put("money", nextMoney);
        root.put("savedAt", now.toString());

        persistSaveAndLeaderboard(entity, root, now);

        // Broadcast celebratory VHF Channel 16 system message on big catches >= 500 kg!
        if (totalSoldKg >= 500) {
            worldRoomRegistry.broadcastSystemChat(
                    "🐟 Tàu " + player.boatCode + " (" + player.displayName + ") vừa bán mẻ cá lớn "
                            + formatNumber(totalSoldKg) + " kg tại Cảng cá Quỳnh Lập (+" + formatVnd(netRevenue) + ")!"
            );
        }

        String goldenSuffix = totalGoldenBonus > 0L
                ? " · ✨ Hoàng Kim +" + formatVnd(totalGoldenBonus)
                : "";
        String feeSuffix = maintenanceFeeVnd > 0L
                ? " (phí bến bãi 4%: -" + formatVnd(maintenanceFeeVnd) + ")"
                : "";
        String msg = sellAll
                ? "💰 Đã bán toàn bộ " + formatNumber(totalSoldKg) + " kg cá — Thực nhận +" + formatVnd(netRevenue) + goldenSuffix + feeSuffix + "!"
                : "💰 Đã bán " + formatNumber(totalSoldKg) + " kg " + SPECIES_NAMES.get(speciesId)
                        + " — Thực nhận +" + formatVnd(netRevenue) + goldenSuffix + feeSuffix + "!";
        return new EconomyActionResult(
                true,
                msg,
                netRevenue,
                totalSoldKg,
                root,
                grossRevenue,
                marketDeltaVnd,
                totalGoldenBonus,
                maintenanceFeeVnd,
                feeRate
        );
    }

    /** Authoritative Port supply refill (Diesel Fuel, Cold Ice, or Hull Repair). */
    @Transactional
    public EconomyActionResult refillSupply(Long playerId, String type, Double requestedAmount, boolean fillAll) {
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        long money = Math.max(0L, root.path("money").asLong(0L));
        JsonNode upgradesNode = root.path("upgrades");
        int engineLv = clampCoreLevel(upgradesNode.path("engine").asInt(1));
        int holdLv = clampCoreLevel(upgradesNode.path("hold").asInt(1));
        int sonarLv = resolveSonarLevel(upgradesNode);
        int hullLv = clampCoreLevel(upgradesNode.path("hull").asInt(1));
        int netLv = clampCoreLevel(upgradesNode.path("net").asInt(1));
        double avgCoreLv = (engineLv + holdLv + sonarLv + hullLv + netLv) / 5.0;
        long effectiveRepairPricePerPct = Math.round(REPAIR_PRICE_PER_PCT * (1.0 + (avgCoreLv - 1.0) * 0.15));
        double maxFuel = FUEL_CAPACITY_BY_LEVEL[sonarLv - 1];
        double maxIce = ICE_CAPACITY_BY_LEVEL[holdLv - 1];

        String normalizedType = type != null ? type.trim().toLowerCase(Locale.ROOT) : "";
        long costVnd;
        String message;

        switch (normalizedType) {
            case "fuel" -> {
                double current = clampDouble(root.path("fuel").asDouble(0.0), 0.0, maxFuel);
                double missing = Math.max(0.0, maxFuel - current);
                if (missing < 0.5) {
                    return new EconomyActionResult(false, "Bình dầu Diesel đã đầy.", 0, 0, root);
                }
                double want = fillAll ? missing : Math.min(missing, Math.max(0.0, requestedAmount != null ? requestedAmount : 50.0));
                int liters = Math.max(1, (int) Math.ceil(want));
                double actualAdd = Math.min(missing, liters);
                costVnd = Math.round(actualAdd * FUEL_PRICE_PER_LITER);
                if (money < costVnd) {
                    return new EconomyActionResult(false, "Không đủ tiền đổ dầu (" + formatVnd(costVnd) + ").", 0, 0, root);
                }
                root.put("fuel", Math.round(Math.min(maxFuel, current + actualAdd) * 10.0) / 10.0);
                message = "⛽ Đã tiếp +" + Math.round(actualAdd) + " L dầu Diesel (-" + formatVnd(costVnd) + ").";
            }
            case "ice" -> {
                double current = clampDouble(root.path("ice").asDouble(0.0), 0.0, maxIce);
                double missing = Math.max(0.0, maxIce - current);
                if (missing < 0.5) {
                    return new EconomyActionResult(false, "Khoang đá lạnh đã đầy.", 0, 0, root);
                }
                double want = fillAll ? missing : Math.min(missing, Math.max(0.0, requestedAmount != null ? requestedAmount : 100.0));
                int kgs = Math.max(1, (int) Math.ceil(want));
                double actualAdd = Math.min(missing, kgs);
                costVnd = Math.round(actualAdd * ICE_PRICE_PER_KG);
                if (money < costVnd) {
                    return new EconomyActionResult(false, "Không đủ tiền nạp đá lạnh (" + formatVnd(costVnd) + ").", 0, 0, root);
                }
                root.put("ice", Math.round(Math.min(maxIce, current + actualAdd) * 10.0) / 10.0);
                message = "🧊 Đã nạp +" + Math.round(actualAdd) + " kg đá lạnh (-" + formatVnd(costVnd) + ").";
            }
            case "hull" -> {
                double current = clampDouble(root.path("hullIntegrity").asDouble(100.0), 0.0, 100.0);
                double missing = Math.max(0.0, 100.0 - current);
                if (missing < 0.5) {
                    return new EconomyActionResult(false, "Thân tàu đang nguyên vẹn 100%.", 0, 0, root);
                }
                int repairPct = Math.max(1, (int) Math.ceil(missing));
                costVnd = repairPct * effectiveRepairPricePerPct;
                if (money < costVnd) {
                    return new EconomyActionResult(false, "Không đủ tiền sửa chữa vỏ tàu (" + formatVnd(costVnd) + ").", 0, 0, root);
                }
                root.put("hullIntegrity", 100);
                message = "🔧 Đã sửa chữa thân tàu lên 100% (-" + formatVnd(costVnd) + ").";
            }
            default -> {
                return new EconomyActionResult(false, "Loại tiếp tế không hợp lệ.", 0, 0, null);
            }
        }

        Instant now = Instant.now();
        root.put("money", money - costVnd);
        root.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, root, now);

        return new EconomyActionResult(true, message, -costVnd, 0, root);
    }

    /** Authoritative Vessel Upgrade (Core engine/hold/sonar/hull/net Lv1->5, Aux lights Lv1->4, or Tier 2 Steel Ship). */
    @Transactional
    public EconomyActionResult purchaseUpgrade(Long playerId, String rawUpgradeKey) {
        if ("shipTier2".equals(rawUpgradeKey)) {
            return purchaseSteelShip(playerId);
        }
        String upgradeKey = "sonarFuel".equals(rawUpgradeKey) ? "sonar" : rawUpgradeKey;
        if (upgradeKey == null || !UPGRADE_COSTS.containsKey(upgradeKey)) {
            return new EconomyActionResult(false, "Hạng mục nâng cấp không hợp lệ.", 0, 0, null);
        }
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        ObjectNode upgrades = ensureObject(root, "upgrades");
        long[] tierCosts = UPGRADE_COSTS.get(upgradeKey);
        int maxLevel = tierCosts.length;
        int currentLevel = "sonar".equals(upgradeKey)
                ? resolveSonarLevel(upgrades)
                : clampLevel(upgrades.path(upgradeKey).asInt(1), maxLevel);
        if (currentLevel >= maxLevel) {
            return new EconomyActionResult(false, "Hạng mục này đã đạt Cấp tối đa (Cấp " + maxLevel + ").", 0, 0, root);
        }

        int nextLevel = currentLevel + 1;
        long costVnd = tierCosts[nextLevel - 1];
        long money = Math.max(0L, root.path("money").asLong(0L));
        if (money < costVnd) {
            return new EconomyActionResult(
                    false,
                    "Không đủ tiền nâng cấp " + UPGRADE_LABELS.get(upgradeKey) + " (" + formatVnd(costVnd) + ").",
                    0,
                    0,
                    root
            );
        }

        Instant now = Instant.now();
        upgrades.put(upgradeKey, nextLevel);
        if ("sonar".equals(upgradeKey)) {
            upgrades.put("sonarFuel", nextLevel);
        }
        root.put("money", money - costVnd);
        root.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, root, now);

        String msg = "🔧 Đã nâng cấp " + UPGRADE_LABELS.get(upgradeKey) + " lên Cấp " + nextLevel + "/" + maxLevel + "!";
        return new EconomyActionResult(true, msg, -costVnd, 0, root);
    }

    /** Authoritative Tier 2 Steel Ship commissioning (35,000,000 VND; requires >= 3/5 core categories at Lv >= 3). */
    private EconomyActionResult purchaseSteelShip(Long playerId) {
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        if (resolveShipTier(root) >= 2) {
            return new EconomyActionResult(false, "Bạn đã sở hữu Tàu Vỏ Thép Quỳnh Lập (Đời 2) rồi.", 0, 0, root);
        }

        JsonNode upgrades = root.path("upgrades");
        int qualified = 0;
        if (clampCoreLevel(upgrades.path("engine").asInt(1)) >= STEEL_SHIP_REQUIRED_MIN_LEVEL) qualified++;
        if (clampCoreLevel(upgrades.path("hold").asInt(1)) >= STEEL_SHIP_REQUIRED_MIN_LEVEL) qualified++;
        if (resolveSonarLevel(upgrades) >= STEEL_SHIP_REQUIRED_MIN_LEVEL) qualified++;
        if (clampCoreLevel(upgrades.path("hull").asInt(1)) >= STEEL_SHIP_REQUIRED_MIN_LEVEL) qualified++;
        if (clampCoreLevel(upgrades.path("net").asInt(1)) >= STEEL_SHIP_REQUIRED_MIN_LEVEL) qualified++;

        if (qualified < STEEL_SHIP_REQUIRED_CORE_COUNT) {
            return new EconomyActionResult(
                    false,
                    "Cần nâng ít nhất 3/5 chỉ số cốt lõi lên từ Cấp 3 trở lên (hiện đạt " + qualified + "/3).",
                    0,
                    0,
                    root
            );
        }

        long money = Math.max(0L, root.path("money").asLong(0L));
        if (money < STEEL_SHIP_COST_VND) {
            return new EconomyActionResult(
                    false,
                    "Không đủ tiền đóng Tàu Vỏ Thép (" + formatVnd(STEEL_SHIP_COST_VND) + ").",
                    0,
                    0,
                    root
            );
        }

        Instant now = Instant.now();
        root.put("shipTier", 2);
        root.put("money", money - STEEL_SHIP_COST_VND);
        root.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, root, now);

        worldRoomRegistry.broadcastSystemChat(
                "🚢 CHÚC MỪNG! Thuyền trưởng " + player.displayName + " (" + player.boatCode
                        + ") vừa hạ thủy Tàu Vỏ Thép Quỳnh Lập (Đời 2)!"
        );

        String msg = "🚢 HẠ THỦY THÀNH CÔNG: Tàu Vỏ Thép Quỳnh Lập (Đời 2)! (+3.000 kg hầm cá, +15% tốc độ & -45% tròng trành)";
        return new EconomyActionResult(true, msg, -STEEL_SHIP_COST_VND, 0, root);
    }

    /** Authoritative SAR-37 Rescue settlement (Refuel at Sea or Tow to Port). */
    @Transactional
    public EconomyActionResult settleRescue(Long playerId, String mode, boolean wasHullFailure) {
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        long money = Math.max(0L, root.path("money").asLong(0L));
        int sonarLv = resolveSonarLevel(root.path("upgrades"));
        double maxFuel = FUEL_CAPACITY_BY_LEVEL[sonarLv - 1];
        double currentFuel = clampDouble(root.path("fuel").asDouble(0.0), 0.0, maxFuel);
        double currentHull = clampDouble(root.path("hullIntegrity").asDouble(100.0), 0.0, 100.0);

        long feePaid;
        String message;

        if ("REFUEL_AT_SEA".equalsIgnoreCase(mode)) {
            boolean fullPay = money >= SEA_REFUEL_FEE_VND;
            feePaid = Math.min(money, SEA_REFUEL_FEE_VND);
            double liters = fullPay ? 80.0 : 50.0;
            root.put("fuel", Math.round(Math.min(maxFuel, currentFuel + liters) * 10.0) / 10.0);
            message = "⛽ SAR-37 đã bơm +" + Math.round(liters) + " L dầu giữa biển (-" + formatVnd(feePaid) + ").";
        } else if ("TOW_TO_PORT".equalsIgnoreCase(mode)) {
            feePaid = Math.min(money, TOW_RESCUE_FEE_VND);
            root.put("fuel", Math.max(currentFuel, Math.min(maxFuel, 40.0)));
            if (wasHullFailure) {
                root.put("hullIntegrity", Math.max(currentHull, 25.0));
                ObjectNode cargoNode = ensureObject(root, "cargo");
                ObjectNode bySpecies = ensureObject(cargoNode, "bySpeciesKg");
                ObjectNode goldenBySpecies = ensureObject(cargoNode, "goldenBySpeciesKg");
                for (String sp : SPECIES_KEYS) {
                    int kg = Math.max(0, (int) Math.round(bySpecies.path(sp).asDouble(0.0)));
                    int nextKg = (int) Math.floor(kg * 0.6);
                    bySpecies.put(sp, nextKg);
                    int gKg = Math.max(0, (int) Math.round(goldenBySpecies.path(sp).asDouble(0.0)));
                    goldenBySpecies.put(sp, Math.min(nextKg, (int) Math.floor(gKg * 0.6)));
                }
            }
            message = "⚓ SAR-37 đã lai dắt tàu về Cảng cá Quỳnh Lập an toàn (-" + formatVnd(feePaid) + ").";
        } else {
            return new EconomyActionResult(false, "Chế độ cứu hộ không hợp lệ.", 0, 0, null);
        }

        Instant now = Instant.now();
        root.put("money", Math.max(0L, money - feePaid));
        root.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, root, now);

        return new EconomyActionResult(true, message, -feePaid, 0, root);
    }

    /**
     * Hardens non-economic PUT /api/player/save updates:
     * Preserves authoritative PostgreSQL `money` and `upgrades`, clamps cargo/fuel/ice to tier caps,
     * and keeps Redis leaderboard ZSETs synchronized.
     */
    @Transactional
    public ObjectNode mergeAndPersistSafeState(PlayerEntity player, JsonNode incomingBody) {
        SaveValidationService.ValidatedSave validated = saveValidationService.validateAndExtract(incomingBody);
        ObjectNode incomingRoot;
        try {
            incomingRoot = (ObjectNode) objectMapper.readTree(validated.canonicalJson());
        } catch (Exception e) {
            throw new IllegalArgumentException("Không thể đọc dữ liệu lưu game.");
        }

        PlayerSaveEntity entity = PlayerSaveEntity.findByPlayerId(player.id);
        Instant now = Instant.now();
        if (entity == null) {
            saveValidationService.createAndPersistDefaultSave(player, now);
            entity = PlayerSaveEntity.findByPlayerId(player.id);
        }

        ObjectNode dbRoot = parseOrCreateRoot(entity);

        // 1. Lock authoritative money, shipTier & all 5 core + 1 aux upgrade levels from PostgreSQL (anti-cheat!)
        long authMoney = Math.max(0L, dbRoot.path("money").asLong(SaveValidationService.INITIAL_MONEY_VND));
        int authShipTier = resolveShipTier(dbRoot);
        ObjectNode dbUpgrades = ensureObject(dbRoot, "upgrades");
        int authEngine = clampCoreLevel(dbUpgrades.path("engine").asInt(1));
        int authHold = clampCoreLevel(dbUpgrades.path("hold").asInt(1));
        int authSonar = resolveSonarLevel(dbUpgrades);
        int authHull = clampCoreLevel(dbUpgrades.path("hull").asInt(1));
        int authNet = clampCoreLevel(dbUpgrades.path("net").asInt(1));
        int authLights = clampLevel(dbUpgrades.path("lights").asInt(1), 4);

        ObjectNode lockedUpgrades = objectMapper.createObjectNode();
        lockedUpgrades.put("engine", authEngine);
        lockedUpgrades.put("hold", authHold);
        lockedUpgrades.put("sonar", authSonar);
        lockedUpgrades.put("hull", authHull);
        lockedUpgrades.put("net", authNet);
        lockedUpgrades.put("sonarFuel", authSonar);
        lockedUpgrades.put("lights", authLights);
        incomingRoot.put("money", authMoney);
        incomingRoot.put("shipTier", authShipTier);
        incomingRoot.set("upgrades", lockedUpgrades);

        // 2. Clamp fuel, ice, hull & fish cargo (+ golden subset) strictly to authoritative upgrade tier caps
        double maxFuel = FUEL_CAPACITY_BY_LEVEL[authSonar - 1];
        double maxIce = ICE_CAPACITY_BY_LEVEL[authHold - 1];
        int maxFishKg = FISH_CAPACITY_BY_LEVEL[authHold - 1]
                + (authShipTier == 2 ? STEEL_SHIP_EXTRA_HOLD_KG : 0);

        incomingRoot.put("fuel", Math.round(clampDouble(incomingRoot.path("fuel").asDouble(0.0), 0.0, maxFuel) * 10.0) / 10.0);
        incomingRoot.put("ice", Math.round(clampDouble(incomingRoot.path("ice").asDouble(0.0), 0.0, maxIce) * 10.0) / 10.0);
        incomingRoot.put("hullIntegrity", Math.round(clampDouble(incomingRoot.path("hullIntegrity").asDouble(100.0), 0.0, 100.0) * 10.0) / 10.0);

        ObjectNode cargoNode = ensureObject(incomingRoot, "cargo");
        ObjectNode bySpecies = ensureObject(cargoNode, "bySpeciesKg");
        ObjectNode goldenBySpecies = ensureObject(cargoNode, "goldenBySpeciesKg");
        clampCargoToCapacity(bySpecies, maxFishKg);
        clampGoldenToCargo(bySpecies, goldenBySpecies);

        // 3. Sanitize 2-phase dynamic market multipliers inside [-20% .. +55%] -> [0.80, 1.55]
        if (incomingRoot.has("market") && incomingRoot.get("market").isObject()) {
            ObjectNode marketNode = (ObjectNode) incomingRoot.get("market");
            for (String sp : SPECIES_KEYS) {
                if (marketNode.has(sp) && marketNode.get(sp).isObject()) {
                    ObjectNode q = (ObjectNode) marketNode.get(sp);
                    int base = BASE_PRICES.get(sp);
                    double mult = clampDouble(q.path("multiplier").asDouble(1.0), MARKET_MULT_MIN, MARKET_MULT_MAX);
                    q.put("basePriceVnd", base);
                    q.put("multiplier", Math.round(mult * 100.0) / 100.0);
                    q.put("currentPriceVnd", Math.round((base * mult) / 1000.0) * 1000L);
                }
            }
        }

        // 4. Preserve authoritative totalMoneyEarnedVnd; bound single-save fish delta sanity
        ObjectNode dbStats = ensureObject(dbRoot, "stats");
        ObjectNode incStats = ensureObject(incomingRoot, "stats");
        long dbEarned = Math.max(0L, dbStats.path("totalMoneyEarnedVnd").asLong(0L));
        incStats.put("totalMoneyEarnedVnd", dbEarned);
        double dbCaught = Math.max(0.0, dbStats.path("totalFishCaughtKg").asDouble(0.0));
        double incCaught = Math.max(dbCaught, Math.min(dbCaught + maxFishKg * 2.0, incStats.path("totalFishCaughtKg").asDouble(dbCaught)));
        incStats.put("totalFishCaughtKg", Math.round(incCaught));

        // 5. Preserve authoritative claimed flags on Daily Orders so claimed rewards can never be replayed
        preserveClaimedDailyOrders(dbRoot, incomingRoot);

        incomingRoot.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, incomingRoot, now);
        return incomingRoot;
    }

    /** Authoritative Daily Order reward claim (prevents double-claiming and verifies reward cap). */
    @Transactional
    public EconomyActionResult claimDailyOrder(Long playerId, String orderId) {
        if (orderId == null || orderId.isBlank()) {
            return new EconomyActionResult(false, "Thiếu mã đơn hàng hằng ngày.", 0, 0, null);
        }
        PlayerEntity player = PlayerEntity.findById(playerId);
        if (player == null) {
            return new EconomyActionResult(false, "Không tìm thấy tài khoản thuyền trưởng.", 0, 0, null);
        }
        PlayerSaveEntity entity = ensureSave(player);
        ObjectNode root = parseOrCreateRoot(entity);

        JsonNode ordersArr = root.path("dailyOrders").path("orders");
        if (!ordersArr.isArray()) {
            return new EconomyActionResult(false, "Chưa có dữ liệu đơn hàng hằng ngày trên máy chủ.", 0, 0, root);
        }

        ObjectNode matched = null;
        for (JsonNode node : ordersArr) {
            if (node.isObject() && orderId.equals(node.path("id").asText(""))) {
                matched = (ObjectNode) node;
                break;
            }
        }
        if (matched == null) {
            return new EconomyActionResult(false, "Không tìm thấy đơn hàng hằng ngày này.", 0, 0, root);
        }
        if (matched.path("claimed").asBoolean(false)) {
            return new EconomyActionResult(false, "Đơn hàng này đã được nhận thưởng rồi.", 0, 0, root);
        }
        int target = Math.max(1, matched.path("target").asInt(1));
        int progress = Math.max(0, matched.path("progress").asInt(0));
        boolean completed = matched.path("completed").asBoolean(false) || progress >= target;
        if (!completed) {
            return new EconomyActionResult(false, "Đơn hàng chưa hoàn thành đủ chỉ tiêu.", 0, 0, root);
        }

        long rewardVnd = Math.min(2_000_000L, Math.max(0L, matched.path("rewardVnd").asLong(0L)));
        if (rewardVnd <= 0L) {
            return new EconomyActionResult(false, "Mức thưởng đơn hàng không hợp lệ.", 0, 0, root);
        }

        matched.put("completed", true);
        matched.put("claimed", true);

        long nextMoney = Math.max(0L, root.path("money").asLong(0L) + rewardVnd);
        ObjectNode statsNode = ensureObject(root, "stats");
        long nextEarned = Math.max(0L, statsNode.path("totalMoneyEarnedVnd").asLong(0L) + rewardVnd);
        statsNode.put("totalMoneyEarnedVnd", nextEarned);

        Instant now = Instant.now();
        root.put("money", nextMoney);
        root.put("savedAt", now.toString());
        persistSaveAndLeaderboard(entity, root, now);

        String title = matched.path("title").asText("Đơn hàng hằng ngày");
        String msg = "🎁 Đã nhận thưởng \"" + title + "\": +" + formatVnd(rewardVnd) + "!";
        return new EconomyActionResult(true, msg, rewardVnd, 0, root);
    }

    private void preserveClaimedDailyOrders(ObjectNode dbRoot, ObjectNode incomingRoot) {
        JsonNode dbDaily = dbRoot.path("dailyOrders");
        JsonNode incDaily = incomingRoot.path("dailyOrders");
        if (!dbDaily.isObject() || !incDaily.isObject()) return;
        String dbDate = dbDaily.path("dateKey").asText("");
        String incDate = incDaily.path("dateKey").asText("");
        if (dbDate.isBlank() || !dbDate.equals(incDate)) return;

        JsonNode dbOrders = dbDaily.path("orders");
        JsonNode incOrders = incDaily.path("orders");
        if (!dbOrders.isArray() || !incOrders.isArray()) return;

        for (JsonNode dbItem : dbOrders) {
            if (!dbItem.isObject() || !dbItem.path("claimed").asBoolean(false)) continue;
            String id = dbItem.path("id").asText("");
            if (id.isBlank()) continue;
            for (JsonNode incItem : incOrders) {
                if (incItem.isObject() && id.equals(incItem.path("id").asText(""))) {
                    ((ObjectNode) incItem).put("claimed", true);
                    ((ObjectNode) incItem).put("completed", true);
                }
            }
        }
    }

    /**
     * Authoritative Player-to-Player SOS Rescue Settlement (called on Quarkus worker pool):
     * - Credits rescuer +500,000 VND (and updates Redis leaderboard)
     * - Restores distressed target vessel to at least 45% Diesel Fuel & 45% Hull Integrity
     */
    @Transactional
    public SosAssistSettlement settleSosAssistReward(Long rescuerId, Long targetId, long rewardVnd) {
        long safeReward = Math.min(1_000_000L, Math.max(0L, rewardVnd));
        Instant now = Instant.now();

        ObjectNode rescuerRoot = null;
        PlayerEntity rescuer = PlayerEntity.findById(rescuerId);
        if (rescuer != null) {
            PlayerSaveEntity rescuerSave = ensureSave(rescuer);
            rescuerRoot = parseOrCreateRoot(rescuerSave);
            long nextMoney = Math.max(0L, rescuerRoot.path("money").asLong(0L) + safeReward);
            rescuerRoot.put("money", nextMoney);
            ObjectNode rStats = ensureObject(rescuerRoot, "stats");
            long nextEarned = Math.max(0L, rStats.path("totalMoneyEarnedVnd").asLong(0L) + safeReward);
            rStats.put("totalMoneyEarnedVnd", nextEarned);
            rescuerRoot.put("savedAt", now.toString());
            persistSaveAndLeaderboard(rescuerSave, rescuerRoot, now);
        }

        ObjectNode targetRoot = null;
        PlayerEntity target = PlayerEntity.findById(targetId);
        if (target != null) {
            PlayerSaveEntity targetSave = ensureSave(target);
            targetRoot = parseOrCreateRoot(targetSave);
            int sonarLv = resolveSonarLevel(targetRoot.path("upgrades"));
            double maxFuel = FUEL_CAPACITY_BY_LEVEL[sonarLv - 1];
            double minRestoredFuel = Math.round(maxFuel * 0.45 * 10.0) / 10.0;
            double curFuel = clampDouble(targetRoot.path("fuel").asDouble(0.0), 0.0, maxFuel);
            double curHull = clampDouble(targetRoot.path("hullIntegrity").asDouble(0.0), 0.0, 100.0);

            targetRoot.put("fuel", Math.max(curFuel, minRestoredFuel));
            targetRoot.put("hullIntegrity", Math.max(curHull, 45.0));
            targetRoot.put("savedAt", now.toString());
            persistSaveAndLeaderboard(targetSave, targetRoot, now);
        }

        return new SosAssistSettlement(rescuerRoot, targetRoot);
    }

    /** Legitimate Cloud Reset ("Chơi lại từ đầu") back to Level-1 starter (3,000,000 VND). */
    @Transactional
    public ObjectNode resetPlayerSave(PlayerEntity player) {
        Instant now = Instant.now();
        ObjectNode fresh = saveValidationService.createDefaultSaveNode(now);
        PlayerSaveEntity entity = PlayerSaveEntity.findByPlayerId(player.id);
        if (entity == null) {
            entity = new PlayerSaveEntity();
            entity.player = player;
        }
        persistSaveAndLeaderboard(entity, fresh, now);
        return fresh;
    }

    private void persistSaveAndLeaderboard(PlayerSaveEntity entity, ObjectNode root, Instant now) {
        try {
            entity.saveJson = objectMapper.writeValueAsString(root);
        } catch (Exception e) {
            throw new IllegalStateException("Lỗi tuần tự hóa dữ liệu lưu game.", e);
        }
        entity.money = Math.max(0L, root.path("money").asLong(0L));
        entity.totalFishCaughtKg = Math.max(0.0, root.path("stats").path("totalFishCaughtKg").asDouble(0.0));
        entity.updatedAt = now;
        entity.persist();

        if (entity.player != null && entity.player.id != null) {
            leaderboardService.updatePlayerScore(entity.player.id, entity.money, entity.totalFishCaughtKg);
        }
    }

    private PlayerSaveEntity ensureSave(PlayerEntity player) {
        PlayerSaveEntity entity = PlayerSaveEntity.findByPlayerId(player.id);
        if (entity != null) return entity;
        saveValidationService.createAndPersistDefaultSave(player, Instant.now());
        return PlayerSaveEntity.findByPlayerId(player.id);
    }

    private ObjectNode parseOrCreateRoot(PlayerSaveEntity entity) {
        JsonNode parsed = saveValidationService.parseStoredJson(entity.saveJson);
        if (parsed != null && parsed.isObject()) {
            return (ObjectNode) parsed;
        }
        return saveValidationService.createDefaultSaveNode(Instant.now());
    }

    private ObjectNode ensureObject(ObjectNode parent, String field) {
        if (parent.has(field) && parent.get(field).isObject()) {
            return (ObjectNode) parent.get(field);
        }
        return parent.putObject(field);
    }

    private void clampCargoToCapacity(ObjectNode bySpecies, int maxHoldKg) {
        int remaining = maxHoldKg;
        for (String sp : SPECIES_KEYS) {
            int raw = Math.max(0, (int) Math.round(bySpecies.path(sp).asDouble(0.0)));
            int clamped = Math.min(raw, remaining);
            bySpecies.put(sp, clamped);
            remaining -= clamped;
        }
    }

    private void clampGoldenToCargo(ObjectNode bySpecies, ObjectNode goldenBySpecies) {
        for (String sp : SPECIES_KEYS) {
            int have = Math.max(0, bySpecies.path(sp).asInt(0));
            int rawGolden = Math.max(0, (int) Math.round(goldenBySpecies.path(sp).asDouble(0.0)));
            goldenBySpecies.put(sp, Math.min(have, rawGolden));
        }
    }

    private int sumCargo(ObjectNode bySpecies) {
        int sum = 0;
        for (String sp : SPECIES_KEYS) {
            sum += Math.max(0, (int) Math.round(bySpecies.path(sp).asDouble(0.0)));
        }
        return sum;
    }

    private int resolveSafeMarketPrice(JsonNode marketNode, String speciesId) {
        int base = BASE_PRICES.getOrDefault(speciesId, 35_000);
        if (marketNode != null && marketNode.has(speciesId)) {
            double mult = clampDouble(
                    marketNode.path(speciesId).path("multiplier").asDouble(1.0),
                    MARKET_MULT_MIN,
                    MARKET_MULT_MAX
            );
            return (int) (Math.round((base * mult) / 1000.0) * 1000L);
        }
        return base;
    }

    private double computeFreshnessMultiplier(double freshnessPct) {
        if (freshnessPct >= 95.0) return 1.05;
        if (freshnessPct >= 85.0) return 1.0;
        double t = clampDouble((freshnessPct - 25.0) / 60.0, 0.0, 1.0);
        return 0.45 + 0.55 * t;
    }

    private static int resolveShipTier(JsonNode root) {
        if (root == null || !root.isObject()) return 1;
        return root.path("shipTier").asInt(1) == 2 ? 2 : 1;
    }

    private static int resolveSonarLevel(JsonNode upgrades) {
        if (upgrades == null || !upgrades.isObject()) return 1;
        if (upgrades.has("sonar") && upgrades.get("sonar").isNumber()) {
            return clampCoreLevel(upgrades.get("sonar").asInt(1));
        }
        return clampCoreLevel(upgrades.path("sonarFuel").asInt(1));
    }

    private static int clampCoreLevel(int lv) {
        return Math.max(1, Math.min(5, lv));
    }

    private static int clampLevel(int lv, int maxLevel) {
        return Math.max(1, Math.min(maxLevel, lv));
    }

    private static double clampDouble(double v, double min, double max) {
        if (!Double.isFinite(v)) return min;
        return Math.max(min, Math.min(max, v));
    }

    private static String formatNumber(long n) {
        return NumberFormat.getIntegerInstance(Locale.forLanguageTag("vi-VN")).format(n);
    }

    private static String formatVnd(long amount) {
        return formatNumber(amount) + " đ";
    }
}
