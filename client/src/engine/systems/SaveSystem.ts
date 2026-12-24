import type {
  DailyOrderItem,
  DailyOrdersState,
  FishAlmanacData,
  FishSpeciesId,
  PlayerCareerStats,
  ShipTier,
  SpeciesMarketQuote,
  UpgradeLevel,
  UpgradeLevels,
  WeatherStateId,
} from '../../types/environment';
import { DEFAULT_UPGRADE_LEVELS } from './UpgradeSystem';

/**
 * Strictly Offline-only localStorage key.
 * Cloud-authenticated sessions NEVER read from or overwrite this key so Offline and
 * multiple Cloud accounts remain 100% isolated.
 */
export const SAVE_STORAGE_KEY = 'ngudan_lachquen_save_v1';
export const SAVE_SCHEMA_VERSION = 1;

/**
 * Clean serializable Player Save DTO (Schema v1), designed to persist cleanly in localStorage
 * now and serialize 1:1 to Stage 5 Java Quarkus / PostgreSQL JSONB persistence later.
 */
export interface PlayerSaveData {
  schemaVersion: 1;
  savedAt: string;
  money: number;
  fuel: number;
  ice: number;
  hullIntegrity: number;
  /** 1 = Wooden Boat (default for legacy accounts), 2 = Tier 2 Steel Offshore Trawler */
  shipTier?: ShipTier;
  upgrades: UpgradeLevels;
  cargo: {
    bySpeciesKg: Record<FishSpeciesId, number>;
    /** Subset of bySpeciesKg caught from Golden Fish Schools (1.8x sale bonus; optional for legacy saves) */
    goldenBySpeciesKg?: Record<FishSpeciesId, number>;
    freshnessPct: number;
  };
  market: Record<FishSpeciesId, SpeciesMarketQuote>;
  world: {
    timeOfDay: number;
    boatX: number;
    boatZ: number;
    boatYaw: number;
    weather?: WeatherStateId;
  };
  stats: PlayerCareerStats;
  almanac?: FishAlmanacData;
  dailyOrders?: DailyOrdersState;
}

const SPECIES_KEYS: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function sanitizeLevel(v: unknown, maxLevel: 4 | 5 = 5): UpgradeLevel {
  if (!isFiniteNumber(v)) return 1;
  const r = Math.round(v);
  if (r <= 1) return 1;
  if (r === 2) return 2;
  if (r === 3) return 3;
  if (r === 4 || maxLevel === 4) return 4;
  return 5;
}

/** Verifies restored coordinates aren't stuck inside Lạch Quèn piers, breakwater, or headland. */
export function isSafeRestoreBoatPosition(x: number, z: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.abs(x) > 50_000 || Math.abs(z) > 50_000) return false;

  // Quay apron (x in [-46, 62], z in [142, 170]) with hull safety margin
  if (x > -50 && x < 66 && z > 136 && z < 176) return false;
  // Main Pier (x in [9.6, 18.4], z in [97.8, 144.2]) with hull safety margin
  if (x > 6.5 && x < 21.5 && z > 94.5 && z < 147.5) return false;
  // West Breakwater (x in [-50, -39], z in [96, 152]) with hull safety margin
  if (x > -53.5 && x < -35.5 && z > 92.5 && z < 155.5) return false;
  // Coastal headland circles + safety margin
  if (Math.hypot(x - 12, z - 205) < 68.5) return false;
  if (Math.hypot(x - 58, z - 185) < 38.5) return false;
  return true;
}

export function writePlayerSave(data: PlayerSaveData): boolean {
  try {
    localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function clearPlayerSave(): void {
  try {
    localStorage.removeItem(SAVE_STORAGE_KEY);
  } catch {
    // Ignore restricted storage environments safely
  }
}

export function sanitizePlayerSaveData(parsed: unknown): PlayerSaveData | null {
  try {
    if (!parsed || typeof parsed !== 'object') return null;

    const obj = parsed as Record<string, unknown>;
    if (obj.schemaVersion !== SAVE_SCHEMA_VERSION) return null;

    if (
      !isFiniteNumber(obj.money) ||
      !isFiniteNumber(obj.fuel) ||
      !isFiniteNumber(obj.ice) ||
      !isFiniteNumber(obj.hullIntegrity)
    ) {
      return null;
    }

    const rawUpgrades = (obj.upgrades && typeof obj.upgrades === 'object'
      ? obj.upgrades
      : DEFAULT_UPGRADE_LEVELS) as Record<string, unknown>;
    const resolvedSonar = sanitizeLevel(rawUpgrades.sonar ?? rawUpgrades.sonarFuel, 5);
    const upgrades: UpgradeLevels = {
      engine: sanitizeLevel(rawUpgrades.engine, 5),
      hold: sanitizeLevel(rawUpgrades.hold, 5),
      sonar: resolvedSonar,
      hull: sanitizeLevel(rawUpgrades.hull, 5),
      net: sanitizeLevel(rawUpgrades.net, 5),
      lights: sanitizeLevel(rawUpgrades.lights, 4),
      sonarFuel: resolvedSonar,
    };

    const rawCargo = (obj.cargo && typeof obj.cargo === 'object'
      ? obj.cargo
      : {}) as Record<string, unknown>;
    const rawBySpecies = (rawCargo.bySpeciesKg && typeof rawCargo.bySpeciesKg === 'object'
      ? rawCargo.bySpeciesKg
      : {}) as Record<string, unknown>;
    const bySpeciesKg: Record<FishSpeciesId, number> = {
      ca_com: Math.max(0, Math.round(isFiniteNumber(rawBySpecies.ca_com) ? rawBySpecies.ca_com : 0)),
      ca_nuc: Math.max(0, Math.round(isFiniteNumber(rawBySpecies.ca_nuc) ? rawBySpecies.ca_nuc : 0)),
      ca_trich: Math.max(0, Math.round(isFiniteNumber(rawBySpecies.ca_trich) ? rawBySpecies.ca_trich : 0)),
      ca_ngu: Math.max(0, Math.round(isFiniteNumber(rawBySpecies.ca_ngu) ? rawBySpecies.ca_ngu : 0)),
    };
    const rawGoldenBySpecies = (rawCargo.goldenBySpeciesKg && typeof rawCargo.goldenBySpeciesKg === 'object'
      ? rawCargo.goldenBySpeciesKg
      : {}) as Record<string, unknown>;
    const goldenBySpeciesKg: Record<FishSpeciesId, number> = {
      ca_com: Math.min(bySpeciesKg.ca_com, Math.max(0, Math.round(isFiniteNumber(rawGoldenBySpecies.ca_com) ? rawGoldenBySpecies.ca_com : 0))),
      ca_nuc: Math.min(bySpeciesKg.ca_nuc, Math.max(0, Math.round(isFiniteNumber(rawGoldenBySpecies.ca_nuc) ? rawGoldenBySpecies.ca_nuc : 0))),
      ca_trich: Math.min(bySpeciesKg.ca_trich, Math.max(0, Math.round(isFiniteNumber(rawGoldenBySpecies.ca_trich) ? rawGoldenBySpecies.ca_trich : 0))),
      ca_ngu: Math.min(bySpeciesKg.ca_ngu, Math.max(0, Math.round(isFiniteNumber(rawGoldenBySpecies.ca_ngu) ? rawGoldenBySpecies.ca_ngu : 0))),
    };
    const freshnessPct = isFiniteNumber(rawCargo.freshnessPct)
      ? Math.min(100, Math.max(25, rawCargo.freshnessPct))
      : 100;

    // Validate market quotes (optional fallback handled by EconomyResourceSystem if partial)
    const rawMarket = (obj.market && typeof obj.market === 'object'
      ? obj.market
      : null) as Record<string, unknown> | null;
    const market = {} as Record<FishSpeciesId, SpeciesMarketQuote>;
    let marketValid = Boolean(rawMarket);
    if (rawMarket) {
      for (const sp of SPECIES_KEYS) {
        const entry = rawMarket[sp] as Record<string, unknown> | undefined;
        if (
          entry &&
          isFiniteNumber(entry.basePriceVnd) &&
          isFiniteNumber(entry.currentPriceVnd) &&
          isFiniteNumber(entry.multiplier) &&
          (entry.trend === 'high' || entry.trend === 'stable' || entry.trend === 'low')
        ) {
          market[sp] = {
            speciesId: sp,
            basePriceVnd: entry.basePriceVnd,
            currentPriceVnd: entry.currentPriceVnd,
            multiplier: entry.multiplier,
            trend: entry.trend,
          };
        } else {
          marketValid = false;
          break;
        }
      }
    }

    const rawWorld = (obj.world && typeof obj.world === 'object'
      ? obj.world
      : {}) as Record<string, unknown>;
    const timeOfDay = isFiniteNumber(rawWorld.timeOfDay)
      ? ((rawWorld.timeOfDay % 24) + 24) % 24
      : 17.25;
    let boatX = isFiniteNumber(rawWorld.boatX) ? rawWorld.boatX : 0;
    let boatZ = isFiniteNumber(rawWorld.boatZ) ? rawWorld.boatZ : 0;
    let boatYaw = isFiniteNumber(rawWorld.boatYaw) ? rawWorld.boatYaw : 0;
    if (!isSafeRestoreBoatPosition(boatX, boatZ)) {
      boatX = 0;
      boatZ = 0;
      boatYaw = 0;
    }
    const rawWeather = rawWorld.weather;
    const weather: WeatherStateId =
      rawWeather === 'CALM' ||
      rawWeather === 'BREEZY' ||
      rawWeather === 'RAIN' ||
      rawWeather === 'STORM'
        ? rawWeather
        : 'BREEZY';

    const rawStats = (obj.stats && typeof obj.stats === 'object'
      ? obj.stats
      : {}) as Record<string, unknown>;
    const stats: PlayerCareerStats = {
      totalFishCaughtKg: Math.max(0, Math.round(isFiniteNumber(rawStats.totalFishCaughtKg) ? rawStats.totalFishCaughtKg : 0)),
      totalMoneyEarnedVnd: Math.max(0, Math.round(isFiniteNumber(rawStats.totalMoneyEarnedVnd) ? rawStats.totalMoneyEarnedVnd : 0)),
      totalHauls: Math.max(0, Math.round(isFiniteNumber(rawStats.totalHauls) ? rawStats.totalHauls : 0)),
    };

    // Optional Fish Almanac (Record<FishSpeciesId, FishAlmanacEntry>)
    let almanac: FishAlmanacData | undefined;
    if (obj.almanac && typeof obj.almanac === 'object') {
      const rawMap = obj.almanac as Record<string, unknown>;
      const entries = {} as FishAlmanacData;
      for (const sp of SPECIES_KEYS) {
        const e = rawMap[sp] as Record<string, unknown> | undefined;
        entries[sp] = {
          speciesId: sp,
          discovered: Boolean(e?.discovered),
          totalCaughtKg: Math.max(0, Math.round(isFiniteNumber(e?.totalCaughtKg) ? e.totalCaughtKg : 0)),
          bestHaulKg: Math.max(0, Math.round(isFiniteNumber(e?.bestHaulKg) ? e.bestHaulKg : 0)),
          recordSpecimenKg: Math.max(
            0,
            Number((isFiniteNumber(e?.recordSpecimenKg) ? e.recordSpecimenKg : 0).toFixed(2)),
          ),
        };
      }
      almanac = entries;
    }

    // Optional Daily Orders
    let dailyOrders: DailyOrdersState | undefined;
    if (obj.dailyOrders && typeof obj.dailyOrders === 'object') {
      const rawDo = obj.dailyOrders as Record<string, unknown>;
      if (typeof rawDo.dateKey === 'string' && Array.isArray(rawDo.orders)) {
        const cleanOrders: DailyOrderItem[] = [];
        for (const item of rawDo.orders.slice(0, 4)) {
          if (!item || typeof item !== 'object') continue;
          const o = item as Record<string, unknown>;
          const kind =
            o.kind === 'deliver_species' ||
            o.kind === 'fresh_delivery' ||
            o.kind === 'total_sell_kg'
              ? o.kind
              : null;
          if (!kind || typeof o.id !== 'string' || typeof o.title !== 'string') continue;
          const target = Math.max(1, Math.round(isFiniteNumber(o.target) ? o.target : 1));
          const progress = Math.min(target, Math.max(0, Math.round(isFiniteNumber(o.progress) ? o.progress : 0)));
          const rewardVnd = Math.min(2_000_000, Math.max(0, Math.round(isFiniteNumber(o.rewardVnd) ? o.rewardVnd : 0)));
          const speciesId =
            o.speciesId === 'ca_com' ||
            o.speciesId === 'ca_nuc' ||
            o.speciesId === 'ca_trich' ||
            o.speciesId === 'ca_ngu'
              ? o.speciesId
              : undefined;
          cleanOrders.push({
            id: o.id,
            kind,
            title: o.title,
            description: typeof o.description === 'string' ? o.description : '',
            speciesId,
            minFreshnessPct: isFiniteNumber(o.minFreshnessPct) ? o.minFreshnessPct : undefined,
            target,
            progress,
            rewardVnd,
            completed: Boolean(o.completed) || progress >= target,
            claimed: Boolean(o.claimed),
          });
        }
        if (cleanOrders.length > 0) {
          dailyOrders = { dateKey: rawDo.dateKey, orders: cleanOrders };
        }
      }
    }

    const shipTier: ShipTier = obj.shipTier === 2 ? 2 : 1;

    return {
      schemaVersion: 1,
      savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
      money: Math.max(0, Math.round(obj.money)),
      fuel: Math.max(0, obj.fuel),
      ice: Math.max(0, obj.ice),
      hullIntegrity: Math.min(100, Math.max(10, obj.hullIntegrity)),
      shipTier,
      upgrades,
      cargo: { bySpeciesKg, goldenBySpeciesKg, freshnessPct },
      market: marketValid ? market : (undefined as unknown as Record<FishSpeciesId, SpeciesMarketQuote>),
      world: { timeOfDay, boatX, boatZ, boatYaw, weather },
      stats,
      almanac,
      dailyOrders,
    };
  } catch {
    return null;
  }
}

export function loadPlayerSave(): PlayerSaveData | null {
  try {
    const raw = localStorage.getItem(SAVE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return sanitizePlayerSaveData(parsed);
  } catch {
    return null;
  }
}
