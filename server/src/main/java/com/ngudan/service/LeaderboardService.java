package com.ngudan.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import io.quarkus.redis.datasource.RedisDataSource;
import io.quarkus.redis.datasource.sortedset.ScoredValue;
import io.quarkus.redis.datasource.sortedset.SortedSetCommands;
import io.quarkus.redis.datasource.sortedset.ZRangeArgs;
import io.quarkus.runtime.Startup;
import jakarta.annotation.PostConstruct;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.context.control.ActivateRequestContext;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jboss.logging.Logger;

/**
 * Redis Sorted Set Leaderboard Service (Step 6C):
 *   - `lb:money`    : Ranked by authoritative VND balance
 *   - `lb:catch_kg` : Ranked by career total fish caught (kg)
 * Auto-hydrates from PostgreSQL `player_saves` at @Startup if Redis ZSETs are empty.
 */
@Startup
@ApplicationScoped
public class LeaderboardService {

    private static final Logger LOG = Logger.getLogger(LeaderboardService.class);
    public static final String KEY_MONEY = "lb:money";
    public static final String KEY_CATCH = "lb:catch_kg";

    private final SortedSetCommands<String, String> zset;

    @Inject
    ObjectMapper objectMapper;

    @Inject
    public LeaderboardService(RedisDataSource redisDataSource) {
        this.zset = redisDataSource.sortedSet(String.class);
    }

    public record LeaderboardEntry(
            int rank,
            Long playerId,
            String displayName,
            String boatCode,
            long money,
            double totalFishCaughtKg,
            int shipTier
    ) {}

    public record LeaderboardResponse(
            String by,
            List<LeaderboardEntry> top,
            LeaderboardEntry me
    ) {}

    @PostConstruct
    void initOnStartup() {
        try {
            hydrateIfEmpty();
        } catch (Throwable t) {
            LOG.warnf("Could not pre-hydrate Redis leaderboard at startup (will retry on demand): %s", t.getMessage());
        }
    }

    @ActivateRequestContext
    @Transactional
    public void hydrateIfEmpty() {
        long moneyCount = safeZCard(KEY_MONEY);
        long catchCount = safeZCard(KEY_CATCH);
        if (moneyCount > 0 && catchCount > 0) {
            return;
        }
        List<PlayerSaveEntity> allSaves = PlayerSaveEntity.listAll();
        int synced = 0;
        for (PlayerSaveEntity save : allSaves) {
            if (save.player != null && save.player.id != null) {
                updatePlayerScore(save.player.id, save.money, save.totalFishCaughtKg);
                synced++;
            }
        }
        if (synced > 0) {
            LOG.infof("Hydrated Redis leaderboards (%s, %s) with %d captains from PostgreSQL.", KEY_MONEY, KEY_CATCH, synced);
        }
    }

    public void updatePlayerScore(Long playerId, long money, double totalFishCaughtKg) {
        if (playerId == null) return;
        String member = String.valueOf(playerId);
        try {
            zset.zadd(KEY_MONEY, (double) Math.max(0L, money), member);
            zset.zadd(KEY_CATCH, Math.max(0.0, totalFishCaughtKg), member);
        } catch (Exception e) {
            LOG.debugf("Redis leaderboard update skipped for player %d: %s", playerId, e.getMessage());
        }
    }

    @Transactional
    public LeaderboardResponse getLeaderboard(String byParam, int rawLimit, Long callerPlayerId) {
        String by = "catch".equalsIgnoreCase(byParam) ? "catch" : "money";
        String key = "catch".equals(by) ? KEY_CATCH : KEY_MONEY;
        int limit = Math.max(1, Math.min(50, rawLimit));

        // Ensure Redis is hydrated if it was flushed while app stayed running
        if (safeZCard(key) == 0) {
            hydrateIfEmpty();
        }

        List<ScoredValue<String>> topScored = null;
        try {
            topScored = zset.zrangeWithScores(key, 0, limit - 1, new ZRangeArgs().rev());
        } catch (Exception e) {
            LOG.warnf("Redis ZRANGE failed, falling back to PostgreSQL: %s", e.getMessage());
        }

        List<LeaderboardEntry> topEntries = new ArrayList<>();
        LeaderboardEntry callerEntry = null;

        if (topScored != null && !topScored.isEmpty()) {
            List<Long> ids = new ArrayList<>(topScored.size());
            for (ScoredValue<String> sv : topScored) {
                try {
                    ids.add(Long.parseLong(sv.value()));
                } catch (NumberFormatException ignored) {
                    // Skip invalid key
                }
            }

            Map<Long, PlayerEntity> playersById = new HashMap<>();
            Map<Long, PlayerSaveEntity> savesByPlayerId = new HashMap<>();
            if (!ids.isEmpty()) {
                List<PlayerEntity> players = PlayerEntity.list("id in ?1", ids);
                for (PlayerEntity p : players) {
                    playersById.put(p.id, p);
                }
                List<PlayerSaveEntity> saves = PlayerSaveEntity.list("player.id in ?1", ids);
                for (PlayerSaveEntity s : saves) {
                    if (s.player != null) {
                        savesByPlayerId.put(s.player.id, s);
                    }
                }
            }

            int rank = 1;
            for (ScoredValue<String> sv : topScored) {
                Long pid;
                try {
                    pid = Long.parseLong(sv.value());
                } catch (NumberFormatException e) {
                    continue;
                }
                PlayerEntity p = playersById.get(pid);
                if (p == null) continue;
                PlayerSaveEntity s = savesByPlayerId.get(pid);
                long money = s != null ? s.money : ("money".equals(by) ? Math.round(sv.score()) : 0L);
                double catchKg = s != null ? s.totalFishCaughtKg : ("catch".equals(by) ? sv.score() : 0.0);

                LeaderboardEntry entry = new LeaderboardEntry(
                        rank++,
                        pid,
                        p.displayName,
                        p.boatCode,
                        money,
                        Math.round(catchKg * 10.0) / 10.0,
                        extractShipTier(s)
                );
                topEntries.add(entry);
                if (callerPlayerId != null && callerPlayerId.equals(pid)) {
                    callerEntry = entry;
                }
            }

            // Compute caller's personal rank if outside Top N
            if (callerPlayerId != null && callerEntry == null) {
                callerEntry = resolveCallerRank(key, callerPlayerId);
            }
        } else {
            // PostgreSQL fallback if Redis unavailable
            String orderField = "catch".equals(by) ? "totalFishCaughtKg DESC" : "money DESC";
            List<PlayerSaveEntity> rows = PlayerSaveEntity.find("ORDER BY " + orderField).page(0, limit).list();
            int rank = 1;
            for (PlayerSaveEntity s : rows) {
                if (s.player == null) continue;
                LeaderboardEntry entry = new LeaderboardEntry(
                        rank++,
                        s.player.id,
                        s.player.displayName,
                        s.player.boatCode,
                        s.money,
                        Math.round(s.totalFishCaughtKg * 10.0) / 10.0,
                        extractShipTier(s)
                );
                topEntries.add(entry);
                if (callerPlayerId != null && callerPlayerId.equals(s.player.id)) {
                    callerEntry = entry;
                }
            }
        }

        return new LeaderboardResponse(by, topEntries, callerEntry);
    }

    private LeaderboardEntry resolveCallerRank(String key, Long callerPlayerId) {
        PlayerEntity p = PlayerEntity.findById(callerPlayerId);
        if (p == null) return null;
        PlayerSaveEntity s = PlayerSaveEntity.findByPlayerId(callerPlayerId);
        long money = s != null ? s.money : 0L;
        double catchKg = s != null ? s.totalFishCaughtKg : 0.0;

        int rank = 0;
        try {
            java.util.OptionalLong zeroBased = zset.zrevrank(key, String.valueOf(callerPlayerId));
            if (zeroBased != null && zeroBased.isPresent()) {
                rank = (int) (zeroBased.getAsLong() + 1);
            }
        } catch (Exception ignored) {
            rank = 0;
        }
        return new LeaderboardEntry(
                rank,
                p.id,
                p.displayName,
                p.boatCode,
                money,
                Math.round(catchKg * 10.0) / 10.0,
                extractShipTier(s)
        );
    }

    private int extractShipTier(PlayerSaveEntity save) {
        if (save == null || save.saveJson == null || save.saveJson.isBlank()) return 1;
        try {
            JsonNode root = objectMapper.readTree(save.saveJson);
            return root != null && root.path("shipTier").asInt(1) == 2 ? 2 : 1;
        } catch (Exception ignored) {
            return 1;
        }
    }

    private long safeZCard(String key) {
        try {
            return zset.zcard(key);
        } catch (Exception e) {
            return 0L;
        }
    }
}
