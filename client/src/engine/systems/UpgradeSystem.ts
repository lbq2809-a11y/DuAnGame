import type {
  UpgradeCardSnapshot,
  UpgradeCategoryId,
  UpgradeLevel,
  UpgradeLevels,
} from '../../types/environment';

const MS_TO_KNOTS = 1.943844;

export const UPGRADE_ORDER: readonly UpgradeCategoryId[] = [
  'engine',
  'lights',
  'net',
  'hold',
  'sonarFuel',
];

export const DEFAULT_UPGRADE_LEVELS: UpgradeLevels = {
  engine: 1,
  lights: 1,
  net: 1,
  hold: 1,
  sonarFuel: 1,
};

interface EngineTier {
  costVnd: number;
  maxSpeedMs: number;
  accelMult: number;
  rudderMult: number;
  fuelBurnMult: number;
  wakeBoost: number;
}

interface LightsTier {
  costVnd: number;
  oceanRadius: number;
  fishPullRadius: number;
  gatherSpeedMult: number;
  intensityMult: number;
  coolColorBlend: number;
}

interface NetTier {
  costVnd: number;
  maxMeters: number;
  haulDurationSec: number;
  retentionBonus: number;
}

interface HoldTier {
  costVnd: number;
  fishCapacityKg: number;
  iceCapacityKg: number;
  iceMeltMult: number;
}

interface SonarFuelTier {
  costVnd: number;
  sonarRangeMeters: number;
  maxFuelLiters: number;
  showRoofRadar: boolean;
}

const ENGINE_TIERS: readonly EngineTier[] = [
  { costVnd: 0, maxSpeedMs: 6.0, accelMult: 1.0, rudderMult: 1.0, fuelBurnMult: 1.0, wakeBoost: 1.0 },
  { costVnd: 4_500_000, maxSpeedMs: 7.0, accelMult: 1.18, rudderMult: 1.12, fuelBurnMult: 0.94, wakeBoost: 1.05 },
  { costVnd: 12_500_000, maxSpeedMs: 8.0, accelMult: 1.38, rudderMult: 1.24, fuelBurnMult: 0.88, wakeBoost: 1.24 },
  { costVnd: 28_000_000, maxSpeedMs: 9.0, accelMult: 1.6, rudderMult: 1.38, fuelBurnMult: 0.82, wakeBoost: 1.42 },
];

const LIGHTS_TIERS: readonly LightsTier[] = [
  { costVnd: 0, oceanRadius: 55, fishPullRadius: 85, gatherSpeedMult: 1.0, intensityMult: 1.0, coolColorBlend: 0.0 },
  { costVnd: 4_000_000, oceanRadius: 70, fishPullRadius: 115, gatherSpeedMult: 1.25, intensityMult: 1.12, coolColorBlend: 0.15 },
  { costVnd: 11_500_000, oceanRadius: 85, fishPullRadius: 145, gatherSpeedMult: 1.52, intensityMult: 1.28, coolColorBlend: 0.45 },
  { costVnd: 26_000_000, oceanRadius: 105, fishPullRadius: 180, gatherSpeedMult: 1.8, intensityMult: 1.45, coolColorBlend: 0.78 },
];

const NET_TIERS: readonly NetTier[] = [
  { costVnd: 0, maxMeters: 240, haulDurationSec: 5.5, retentionBonus: 0.0 },
  { costVnd: 5_000_000, maxMeters: 310, haulDurationSec: 4.5, retentionBonus: 0.05 },
  { costVnd: 14_000_000, maxMeters: 390, haulDurationSec: 3.6, retentionBonus: 0.1 },
  { costVnd: 32_000_000, maxMeters: 480, haulDurationSec: 2.8, retentionBonus: 0.15 },
];

const HOLD_TIERS: readonly HoldTier[] = [
  { costVnd: 0, fishCapacityKg: 2_000, iceCapacityKg: 400, iceMeltMult: 1.0 },
  { costVnd: 5_500_000, fishCapacityKg: 3_500, iceCapacityKg: 650, iceMeltMult: 0.85 },
  { costVnd: 15_500_000, fishCapacityKg: 5_500, iceCapacityKg: 950, iceMeltMult: 0.7 },
  { costVnd: 35_000_000, fishCapacityKg: 8_000, iceCapacityKg: 1_300, iceMeltMult: 0.55 },
];

const SONAR_FUEL_TIERS: readonly SonarFuelTier[] = [
  { costVnd: 0, sonarRangeMeters: 200, maxFuelLiters: 300, showRoofRadar: false },
  { costVnd: 4_200_000, sonarRangeMeters: 260, maxFuelLiters: 450, showRoofRadar: true },
  { costVnd: 12_500_000, sonarRangeMeters: 320, maxFuelLiters: 650, showRoofRadar: true },
  { costVnd: 29_000_000, sonarRangeMeters: 400, maxFuelLiters: 900, showRoofRadar: true },
];

export interface ResolvedUpgradeStats {
  engineLevel: UpgradeLevel;
  maxSpeedMs: number;
  accelMult: number;
  rudderMult: number;
  fuelBurnMult: number;
  wakeBoost: number;

  lightsLevel: UpgradeLevel;
  oceanLightRadius: number;
  fishPullRadius: number;
  gatherSpeedMult: number;
  lightIntensityMult: number;
  lightCoolColorBlend: number;

  netLevel: UpgradeLevel;
  maxNetMeters: number;
  haulDurationSec: number;
  catchRetentionBonus: number;

  holdLevel: UpgradeLevel;
  fishCapacityKg: number;
  iceCapacityKg: number;
  iceMeltMult: number;

  sonarFuelLevel: UpgradeLevel;
  sonarRangeMeters: number;
  maxFuelLiters: number;
  showRoofRadar: boolean;
}

function clampLevel(lvl: number): UpgradeLevel {
  if (lvl <= 1) return 1;
  if (lvl === 2) return 2;
  if (lvl === 3) return 3;
  return 4;
}

function formatKnots(ms: number): string {
  return `${(ms * MS_TO_KNOTS).toFixed(1)} kt`;
}

/**
 * Vessel Upgrade Progression Manager (Step 4C):
 *   - 5 maritime engineering categories × 4 tiers (Lv 1 base -> Lv 4 offshore flagship)
 *   - Resolves concrete live physics/fishing/economy/visual multipliers for every engine subsystem.
 */
export class UpgradeSystem {
  private levels: UpgradeLevels = { ...DEFAULT_UPGRADE_LEVELS };

  public getLevels(): UpgradeLevels {
    return { ...this.levels };
  }

  public setLevels(next: Partial<UpgradeLevels>): void {
    this.levels = {
      engine: clampLevel(next.engine ?? 1),
      lights: clampLevel(next.lights ?? 1),
      net: clampLevel(next.net ?? 1),
      hold: clampLevel(next.hold ?? 1),
      sonarFuel: clampLevel(next.sonarFuel ?? 1),
    };
  }

  public reset(): void {
    this.levels = { ...DEFAULT_UPGRADE_LEVELS };
  }

  public getNextUpgradeCost(id: UpgradeCategoryId): number | null {
    const lvl = this.levels[id];
    if (lvl >= 4) return null;
    const nextIdx = lvl; // 0-based index for (lvl + 1)
    switch (id) {
      case 'engine':
        return ENGINE_TIERS[nextIdx].costVnd;
      case 'lights':
        return LIGHTS_TIERS[nextIdx].costVnd;
      case 'net':
        return NET_TIERS[nextIdx].costVnd;
      case 'hold':
        return HOLD_TIERS[nextIdx].costVnd;
      case 'sonarFuel':
        return SONAR_FUEL_TIERS[nextIdx].costVnd;
    }
  }

  public getCategoryDisplayName(id: UpgradeCategoryId): string {
    switch (id) {
      case 'engine':
        return 'Động cơ Diesel';
      case 'lights':
        return 'Giàn đèn Cao áp';
      case 'net':
        return 'Lưới Vây & Tời Kéo';
      case 'hold':
        return 'Hầm Cá & Cách Nhiệt';
      case 'sonarFuel':
        return 'Radar Sonar & Bình Dầu';
    }
  }

  /** Increments a category by 1 level (caller verifies & deducts funds first). */
  public applyUpgradeLevelUp(id: UpgradeCategoryId): UpgradeLevel | null {
    const cur = this.levels[id];
    if (cur >= 4) return null;
    const next = clampLevel(cur + 1);
    this.levels[id] = next;
    return next;
  }

  public resolveStats(): ResolvedUpgradeStats {
    const e = ENGINE_TIERS[this.levels.engine - 1];
    const l = LIGHTS_TIERS[this.levels.lights - 1];
    const n = NET_TIERS[this.levels.net - 1];
    const h = HOLD_TIERS[this.levels.hold - 1];
    const sf = SONAR_FUEL_TIERS[this.levels.sonarFuel - 1];

    return {
      engineLevel: this.levels.engine,
      maxSpeedMs: e.maxSpeedMs,
      accelMult: e.accelMult,
      rudderMult: e.rudderMult,
      fuelBurnMult: e.fuelBurnMult,
      wakeBoost: e.wakeBoost,

      lightsLevel: this.levels.lights,
      oceanLightRadius: l.oceanRadius,
      fishPullRadius: l.fishPullRadius,
      gatherSpeedMult: l.gatherSpeedMult,
      lightIntensityMult: l.intensityMult,
      lightCoolColorBlend: l.coolColorBlend,

      netLevel: this.levels.net,
      maxNetMeters: n.maxMeters,
      haulDurationSec: n.haulDurationSec,
      catchRetentionBonus: n.retentionBonus,

      holdLevel: this.levels.hold,
      fishCapacityKg: h.fishCapacityKg,
      iceCapacityKg: h.iceCapacityKg,
      iceMeltMult: h.iceMeltMult,

      sonarFuelLevel: this.levels.sonarFuel,
      sonarRangeMeters: sf.sonarRangeMeters,
      maxFuelLiters: sf.maxFuelLiters,
      showRoofRadar: sf.showRoofRadar,
    };
  }

  public getCardSnapshots(): UpgradeCardSnapshot[] {
    return UPGRADE_ORDER.map((id) => this.buildCardSnapshot(id));
  }

  private buildCardSnapshot(id: UpgradeCategoryId): UpgradeCardSnapshot {
    const level = this.levels[id];
    const isMaxed = level >= 4;
    const curIdx = level - 1;
    const nextIdx = isMaxed ? curIdx : level;

    switch (id) {
      case 'engine': {
        const c = ENGINE_TIERS[curIdx];
        const n = ENGINE_TIERS[nextIdx];
        return {
          id,
          name: 'Động cơ Diesel',
          subtitle: 'Tăng tốc độ tối đa, gia tốc chân vịt, độ nhạy lái & tiết kiệm dầu',
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Tốc độ: ${formatKnots(c.maxSpeedMs)} · Hao dầu: ${Math.round(c.fuelBurnMult * 100)}%`,
          nextStatsText: isMaxed
            ? null
            : `Tốc độ: ${formatKnots(n.maxSpeedMs)} · Hao dầu: ${Math.round(n.fuelBurnMult * 100)}%`,
        };
      }
      case 'lights': {
        const c = LIGHTS_TIERS[curIdx];
        const n = LIGHTS_TIERS[nextIdx];
        return {
          id,
          name: 'Giàn đèn Cao áp',
          subtitle: 'Tăng bán kính chiếu sáng, tầm hút cá & tốc độ gom đàn ban đêm',
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Sáng biển ${c.oceanRadius}m · Hút cá ${c.fishPullRadius}m · Gom ${Math.round(c.gatherSpeedMult * 100)}%`,
          nextStatsText: isMaxed
            ? null
            : `Sáng biển ${n.oceanRadius}m · Hút cá ${n.fishPullRadius}m · Gom ${Math.round(n.gatherSpeedMult * 100)}%`,
        };
      }
      case 'net': {
        const c = NET_TIERS[curIdx];
        const n = NET_TIERS[nextIdx];
        return {
          id,
          name: 'Lưới Vây & Tời Kéo',
          subtitle: 'Mở rộng vòng vây, rút ngắn thời gian kéo tời & giữ cá chặt hơn',
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Dài ${c.maxMeters}m · Kéo ${c.haulDurationSec.toFixed(1)}s · Giữ cá +${Math.round(c.retentionBonus * 100)}%`,
          nextStatsText: isMaxed
            ? null
            : `Dài ${n.maxMeters}m · Kéo ${n.haulDurationSec.toFixed(1)}s · Giữ cá +${Math.round(n.retentionBonus * 100)}%`,
        };
      }
      case 'hold': {
        const c = HOLD_TIERS[curIdx];
        const n = HOLD_TIERS[nextIdx];
        return {
          id,
          name: 'Hầm Cá & Cách Nhiệt',
          subtitle: 'Tăng sức chứa cá, khoang đá lạnh & giảm tốc độ tan đá ngoài khơi',
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Hầm ${c.fishCapacityKg.toLocaleString('vi-VN')} kg · Đá ${c.iceCapacityKg} kg · Tan đá ${Math.round(c.iceMeltMult * 100)}%`,
          nextStatsText: isMaxed
            ? null
            : `Hầm ${n.fishCapacityKg.toLocaleString('vi-VN')} kg · Đá ${n.iceCapacityKg} kg · Tan đá ${Math.round(n.iceMeltMult * 100)}%`,
        };
      }
      case 'sonarFuel': {
        const c = SONAR_FUEL_TIERS[curIdx];
        const n = SONAR_FUEL_TIERS[nextIdx];
        return {
          id,
          name: 'Radar Sonar & Bình Dầu',
          subtitle: 'Mở rộng tầm quét Sonar (gắn radar xoay nóc cabin từ Cấp 2) & tăng bình dầu',
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Sonar ${c.sonarRangeMeters}m · Bình dầu ${c.maxFuelLiters} L`,
          nextStatsText: isMaxed
            ? null
            : `Sonar ${n.sonarRangeMeters}m · Bình dầu ${n.maxFuelLiters} L`,
        };
      }
    }
  }
}
