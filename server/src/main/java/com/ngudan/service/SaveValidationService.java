package com.ngudan.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import java.time.Instant;
import java.util.List;

/**
 * Validates Frontend PlayerSaveData JSON payloads before storing in PostgreSQL
 * to prevent corrupted data or obvious negative/out-of-range tampering,
 * and builds canonical server-side starter saves for newly registered accounts.
 */
@ApplicationScoped
public class SaveValidationService {

    public static final long INITIAL_MONEY_VND = 3_000_000L;
    private static final int MAX_SAVE_BYTES = 64 * 1024;
    private static final long MAX_REASONABLE_MONEY = 100_000_000_000L; // 100 billion VND sanity cap
    private static final List<String> CORE_UPGRADE_KEYS = List.of("engine", "hold", "sonar", "hull", "net");
    private static final List<String> AUX_UPGRADE_KEYS = List.of("lights");

    @Inject
    ObjectMapper objectMapper;

    public record ValidatedSave(String canonicalJson, long money, double totalFishCaughtKg) {}

    /**
     * Builds the canonical Level-1 starter PlayerSaveData (schemaVersion = 1) on the server
     * so new Cloud accounts always start fresh (3,000,000 VND, Lv1 gear, port entrance)
     * and never inherit local Offline saves.
     */
    public ObjectNode createDefaultSaveNode(Instant now) {
        ObjectNode root = objectMapper.createObjectNode();
        root.put("schemaVersion", 1);
        root.put("savedAt", now.toString());
        root.put("money", INITIAL_MONEY_VND);
        root.put("fuel", 300.0);
        root.put("ice", 400.0);
        root.put("hullIntegrity", 100.0);
        root.put("shipTier", 1);

        ObjectNode upgrades = root.putObject("upgrades");
        upgrades.put("engine", 1);
        upgrades.put("hold", 1);
        upgrades.put("sonar", 1);
        upgrades.put("hull", 1);
        upgrades.put("net", 1);
        upgrades.put("lights", 1);
        upgrades.put("sonarFuel", 1);

        ObjectNode cargo = root.putObject("cargo");
        ObjectNode bySpeciesKg = cargo.putObject("bySpeciesKg");
        bySpeciesKg.put("ca_com", 0);
        bySpeciesKg.put("ca_nuc", 0);
        bySpeciesKg.put("ca_trich", 0);
        bySpeciesKg.put("ca_ngu", 0);
        ObjectNode goldenBySpeciesKg = cargo.putObject("goldenBySpeciesKg");
        goldenBySpeciesKg.put("ca_com", 0);
        goldenBySpeciesKg.put("ca_nuc", 0);
        goldenBySpeciesKg.put("ca_trich", 0);
        goldenBySpeciesKg.put("ca_ngu", 0);
        cargo.put("freshnessPct", 100);

        ObjectNode market = root.putObject("market");
        putDefaultQuote(market, "ca_com", 35_000);
        putDefaultQuote(market, "ca_nuc", 55_000);
        putDefaultQuote(market, "ca_trich", 42_000);
        putDefaultQuote(market, "ca_ngu", 115_000);

        ObjectNode world = root.putObject("world");
        world.put("timeOfDay", 17.25);
        world.put("boatX", 0.0);
        world.put("boatZ", 0.0);
        world.put("boatYaw", 0.0);
        world.put("weather", "BREEZY");

        ObjectNode stats = root.putObject("stats");
        stats.put("totalFishCaughtKg", 0);
        stats.put("totalMoneyEarnedVnd", 0);
        stats.put("totalHauls", 0);

        return root;
    }

    /** Creates and persists a fresh default PlayerSaveEntity for the given player. */
    public JsonNode createAndPersistDefaultSave(PlayerEntity player, Instant now) {
        ObjectNode defaultNode = createDefaultSaveNode(now);
        String json;
        try {
            json = objectMapper.writeValueAsString(defaultNode);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Không thể tạo dữ liệu khởi đầu mặc định cho tài khoản mới.", e);
        }

        PlayerSaveEntity saveEntity = new PlayerSaveEntity();
        saveEntity.player = player;
        saveEntity.saveJson = json;
        saveEntity.money = INITIAL_MONEY_VND;
        saveEntity.totalFishCaughtKg = 0.0;
        saveEntity.updatedAt = now;
        saveEntity.persist();
        return defaultNode;
    }

    private void putDefaultQuote(ObjectNode market, String speciesId, int basePriceVnd) {
        ObjectNode quote = market.putObject(speciesId);
        quote.put("speciesId", speciesId);
        quote.put("basePriceVnd", basePriceVnd);
        quote.put("currentPriceVnd", basePriceVnd);
        quote.put("multiplier", 1.0);
        quote.put("trend", "stable");
    }

    public ValidatedSave validateAndExtract(JsonNode root) {
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("Dữ liệu lưu game không hợp lệ (không phải JSON object).");
        }

        // 1. Schema version check
        JsonNode schemaNode = root.get("schemaVersion");
        if (schemaNode == null || !schemaNode.isIntegralNumber() || schemaNode.asInt() != 1) {
            throw new IllegalArgumentException("Phiên bản dữ liệu lưu (schemaVersion) không được hỗ trợ.");
        }

        // 2. Core numeric fields (money, fuel, ice, hullIntegrity)
        long money = requireNonNegativeLong(root, "money", MAX_REASONABLE_MONEY);
        double fuel = requireFiniteRange(root, "fuel", 0.0, 10_000.0);
        double ice = requireFiniteRange(root, "ice", 0.0, 20_000.0);
        double hull = requireFiniteRange(root, "hullIntegrity", 0.0, 100.0);
        if (Double.isNaN(fuel) || Double.isNaN(ice) || Double.isNaN(hull)) {
            throw new IllegalArgumentException("Tài nguyên tàu không hợp lệ.");
        }

        // 2b. Optional shipTier (1 = Wooden boat, 2 = Steel offshore trawler; defaults to 1 for legacy saves)
        JsonNode shipTierNode = root.get("shipTier");
        if (shipTierNode != null) {
            if (!shipTierNode.isIntegralNumber()) {
                throw new IllegalArgumentException("Đời tàu (shipTier) không hợp lệ.");
            }
            int st = shipTierNode.asInt();
            if (st < 1 || st > 2) {
                throw new IllegalArgumentException("Đời tàu (shipTier) phải là 1 hoặc 2.");
            }
        }

        // 3. Upgrade levels: backward-compatible validation (core engine/hold/sonar in [1..5], aux lights/net in [1..4])
        JsonNode upgradesNode = root.get("upgrades");
        if (upgradesNode != null && !upgradesNode.isObject()) {
            throw new IllegalArgumentException("Thông tin cấp nâng cấp tàu (upgrades) không hợp lệ.");
        }
        if (upgradesNode != null) {
            for (String key : CORE_UPGRADE_KEYS) {
                JsonNode lvlNode = upgradesNode.get(key);
                if (lvlNode == null && "sonar".equals(key)) {
                    lvlNode = upgradesNode.get("sonarFuel");
                }
                if (lvlNode != null) {
                    if (!lvlNode.isIntegralNumber()) {
                        throw new IllegalArgumentException("Cấp nâng cấp '" + key + "' không hợp lệ.");
                    }
                    int lvl = lvlNode.asInt();
                    if (lvl < 1 || lvl > 5) {
                        throw new IllegalArgumentException("Cấp nâng cấp '" + key + "' phải nằm trong khoảng 1..5.");
                    }
                }
            }
            for (String key : AUX_UPGRADE_KEYS) {
                JsonNode lvlNode = upgradesNode.get(key);
                if (lvlNode != null) {
                    if (!lvlNode.isIntegralNumber()) {
                        throw new IllegalArgumentException("Cấp nâng cấp '" + key + "' không hợp lệ.");
                    }
                    int lvl = lvlNode.asInt();
                    if (lvl < 1 || lvl > 4) {
                        throw new IllegalArgumentException("Cấp nâng cấp '" + key + "' phải nằm trong khoảng 1..4.");
                    }
                }
            }
        }

        // 4. Optional cargo & golden subset non-negative verification
        JsonNode cargo = root.get("cargo");
        if (cargo != null && cargo.isObject()) {
            JsonNode bySpecies = cargo.get("bySpeciesKg");
            if (bySpecies != null && bySpecies.isObject()) {
                bySpecies.fields().forEachRemaining(entry -> {
                    if (!entry.getValue().isNumber() || entry.getValue().asDouble() < 0.0) {
                        throw new IllegalArgumentException("Khối lượng cá trong hầm không được âm.");
                    }
                });
            }
            JsonNode goldenBySpecies = cargo.get("goldenBySpeciesKg");
            if (goldenBySpecies != null && goldenBySpecies.isObject()) {
                goldenBySpecies.fields().forEachRemaining(entry -> {
                    if (!entry.getValue().isNumber() || entry.getValue().asDouble() < 0.0) {
                        throw new IllegalArgumentException("Khối lượng cá Hoàng Kim không được âm.");
                    }
                });
            }
        }

        // 5. Extract career stats for leaderboard columns (Step 6C)
        double totalFishCaughtKg = 0.0;
        JsonNode stats = root.get("stats");
        if (stats != null && stats.isObject()) {
            JsonNode fishNode = stats.get("totalFishCaughtKg");
            if (fishNode != null && fishNode.isNumber()) {
                double val = fishNode.asDouble();
                if (!Double.isFinite(val) || val < 0.0) {
                    throw new IllegalArgumentException("Tổng sản lượng cá không hợp lệ.");
                }
                totalFishCaughtKg = val;
            }
        }

        String canonicalJson;
        try {
            canonicalJson = objectMapper.writeValueAsString(root);
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("Không thể tuần tự hóa dữ liệu lưu game.");
        }

        if (canonicalJson.length() > MAX_SAVE_BYTES) {
            throw new IllegalArgumentException("Dung lượng dữ liệu lưu vượt quá giới hạn cho phép.");
        }

        return new ValidatedSave(canonicalJson, money, totalFishCaughtKg);
    }

    public JsonNode parseStoredJson(String rawJson) {
        if (rawJson == null || rawJson.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readTree(rawJson);
        } catch (JsonProcessingException e) {
            return null;
        }
    }

    private long requireNonNegativeLong(JsonNode parent, String field, long maxAllowed) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isNumber()) {
            throw new IllegalArgumentException("Trường '" + field + "' phải là số hợp lệ.");
        }
        double val = node.asDouble();
        if (!Double.isFinite(val) || val < 0.0 || val > maxAllowed) {
            throw new IllegalArgumentException("Trường '" + field + "' nằm ngoài giới hạn hợp lệ.");
        }
        return Math.round(val);
    }

    private double requireFiniteRange(JsonNode parent, String field, double min, double max) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isNumber()) {
            throw new IllegalArgumentException("Trường '" + field + "' phải là số hợp lệ.");
        }
        double val = node.asDouble();
        if (!Double.isFinite(val) || val < min || val > max) {
            throw new IllegalArgumentException(
                    "Trường '" + field + "' phải nằm trong khoảng " + min + ".." + max + "."
            );
        }
        return val;
    }
}
