import type {
  CoreUpgradeCategoryId,
  ShipTier,
  SteelShipStatus,
  UpgradeCardSnapshot,
  UpgradeCategoryId,
  UpgradeLevel,
  UpgradeLevels,
} from '../../types/environment';

const MS_TO_KNOTS = 1.943844;

export const CORE_UPGRADE_ORDER: readonly CoreUpgradeCategoryId[] = [
  'engine',
  'hold',
  'sonar',
  'hull',
  'net',
];
export const AUX_UPGRADE_ORDER: readonly UpgradeCategoryId[] = ['lights'];

export const UPGRADE_ORDER: readonly UpgradeCategoryId[] = [
  'engine',
  'hold',
  'sonar',
  'hull',
  'net',
  'lights',
];

/** Canonical 5-tier Shipyard pricing (Lv1->2: 2M, Lv2->3: 3.5M, Lv3->4: 6M, Lv4->5: 10M) */
export const CORE_UPGRADE_COSTS: readonly number[] = [
  0,
  2_000_000,
  3_500_000,
  6_000_000,
  10_000_000,
];

/** Tier 2 Steel Offshore Trawler ("Tàu Vỏ Thép Quỳnh Lập") constants */
export const STEEL_SHIP_COST_VND = 35_000_000;
export const STEEL_SHIP_REQUIRED_CORE_COUNT = 3;
export const STEEL_SHIP_REQUIRED_MIN_LEVEL = 3;
export const STEEL_SHIP_EXTRA_HOLD_KG = 3_000;
export const STEEL_SHIP_SPEED_MULT = 1.15;
export const STEEL_SHIP_ROLL_REDUCTION = 0.45;
export const STEEL_SHIP_YAW_RATE_SCALE = 1 / 1.12; // ~12% wider turning radius for heavy steel ship feel

export const DEFAULT_UPGRADE_LEVELS: UpgradeLevels = {
  engine: 1,
  hold: 1,
  sonar: 1,
  hull: 1,
  net: 1,
  lights: 1,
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

interface HoldTier {
  costVnd: number;
  fishCapacityKg: number;
  iceCapacityKg: number;
  freshnessDecayMult: number;
  iceMeltMult: number;
  chilledFreshnessFloor: number;
}

interface SonarTier {
  costVnd: number;
  sonarRangeMeters: number;
  maxFuelLiters: number;
  showRoofRadar: boolean;
  highValueHighlight: boolean;
  deepOffshoreDetect: boolean;
}

interface HullTier {
  costVnd: number;
  /** Effective max durability multiplier (+18%/level -> 100, 118, 136, 154, 172) */
  durabilityMult: number;
  /** Damage multiplier in storms / rough seas (Lv3+ cuts storm & rough-sea hull damage by -40%+) */
  stormDamageMult: number;
  /** Roll/pitch storm stabilization damping factor [0..0.52] unlocked from Lv3+ */
  stormStabilizer: number;
}

interface NetTier {
  costVnd: number;
  maxMeters: number;
  /** Winch haul duration (-10%/level from base 5.5s -> 5.50, 4.95, 4.40, 3.85, 3.30s) */
  haulDurationSec: number;
  /** Catch yield multiplier (+14%/level -> 1.00, 1.14, 1.28, 1.42, 1.56x) */
  yieldMult: number;
  /** Retention bonus added to capture probability */
  retentionBonus: number;
  /** Rough-wave fish slippage reduction [0..0.92] unlocked from Lv3+ */
  waveSlippageProtection: number;
}

interface LightsTier {
  costVnd: number;
  oceanRadius: number;
  fishPullRadius: number;
  gatherSpeedMult: number;
  intensityMult: number;
  coolColorBlend: number;
}

/**
 * 1) Động cơ (Lv 1 -> 5): +10% max speed / level, -7% diesel burn / level,
 *    plus noticeably sharper acceleration, rudder response & Kelvin V-wake.
 */
const ENGINE_TIERS: readonly EngineTier[] = [
  { costVnd: 0, maxSpeedMs: 6.0, accelMult: 1.0, rudderMult: 1.0, fuelBurnMult: 1.0, wakeBoost: 1.0 },
  { costVnd: 2_000_000, maxSpeedMs: 6.6, accelMult: 1.14, rudderMult: 1.08, fuelBurnMult: 0.93, wakeBoost: 1.08 },
  { costVnd: 3_500_000, maxSpeedMs: 7.2, accelMult: 1.28, rudderMult: 1.16, fuelBurnMult: 0.86, wakeBoost: 1.18 },
  { costVnd: 6_000_000, maxSpeedMs: 7.8, accelMult: 1.44, rudderMult: 1.25, fuelBurnMult: 0.79, wakeBoost: 1.3 },
  { costVnd: 10_000_000, maxSpeedMs: 8.4, accelMult: 1.62, rudderMult: 1.35, fuelBurnMult: 0.72, wakeBoost: 1.44 },
];

/**
 * 2) Hầm lạnh (Lv 1 -> 5): 2.000 -> 3.000 -> 4.200 -> 5.500 -> 7.000 kg capacity
 *    & -12% freshness decay / level so offshore runs stay >= 85% fresh.
 */
const HOLD_TIERS: readonly HoldTier[] = [
  { costVnd: 0, fishCapacityKg: 2_000, iceCapacityKg: 400, freshnessDecayMult: 1.0, iceMeltMult: 1.0, chilledFreshnessFloor: 82 },
  { costVnd: 2_000_000, fishCapacityKg: 3_000, iceCapacityKg: 550, freshnessDecayMult: 0.88, iceMeltMult: 0.88, chilledFreshnessFloor: 85 },
  { costVnd: 3_500_000, fishCapacityKg: 4_200, iceCapacityKg: 720, freshnessDecayMult: 0.76, iceMeltMult: 0.76, chilledFreshnessFloor: 88 },
  { costVnd: 6_000_000, fishCapacityKg: 5_500, iceCapacityKg: 920, freshnessDecayMult: 0.64, iceMeltMult: 0.64, chilledFreshnessFloor: 91 },
  { costVnd: 10_000_000, fishCapacityKg: 7_000, iceCapacityKg: 1_150, freshnessDecayMult: 0.52, iceMeltMult: 0.52, chilledFreshnessFloor: 94 },
];

/**
 * 3) Radar Sonar (Lv 1 -> 5): +18% scan radius / level (200m -> 344m).
 *    - Lv 2+: Roof radar & Golden School off-radar edge pointer arrow
 *    - Lv 3+: High-value fish (Cá ngừ con...) render in distinct Gold/Orange on SonarHUD
 *    - Lv 5 : Unlocks Deep Offshore pelagic fish schools
 */
const SONAR_TIERS: readonly SonarTier[] = [
  { costVnd: 0, sonarRangeMeters: 200, maxFuelLiters: 300, showRoofRadar: false, highValueHighlight: false, deepOffshoreDetect: false },
  { costVnd: 2_000_000, sonarRangeMeters: 236, maxFuelLiters: 400, showRoofRadar: true, highValueHighlight: false, deepOffshoreDetect: false },
  { costVnd: 3_500_000, sonarRangeMeters: 272, maxFuelLiters: 520, showRoofRadar: true, highValueHighlight: true, deepOffshoreDetect: false },
  { costVnd: 6_000_000, sonarRangeMeters: 308, maxFuelLiters: 680, showRoofRadar: true, highValueHighlight: true, deepOffshoreDetect: false },
  { costVnd: 10_000_000, sonarRangeMeters: 344, maxFuelLiters: 880, showRoofRadar: true, highValueHighlight: true, deepOffshoreDetect: true },
];

/**
 * 4) Vỏ tàu gia cố (Lv 1 -> 5): +18% max durability / level.
 *    - Lv 3+: Unlocks -40% storm/heavy-sea hull damage reduction & anti-roll storm stabilization.
 */
const HULL_TIERS: readonly HullTier[] = [
  { costVnd: 0, durabilityMult: 1.0, stormDamageMult: 1.0, stormStabilizer: 0.0 },
  { costVnd: 2_000_000, durabilityMult: 1.18, stormDamageMult: 0.92, stormStabilizer: 0.12 },
  { costVnd: 3_500_000, durabilityMult: 1.36, stormDamageMult: 0.6, stormStabilizer: 0.36 },
  { costVnd: 6_000_000, durabilityMult: 1.54, stormDamageMult: 0.54, stormStabilizer: 0.44 },
  { costVnd: 10_000_000, durabilityMult: 1.72, stormDamageMult: 0.48, stormStabilizer: 0.52 },
];

/**
 * 5) Lưới & Tời thủy lực (Lv 1 -> 5): -10% haul duration / level, +14% catch yield / level.
 *    - Lv 3+: Heavily reduces rough-wave fish slippage when hauling in stormy swells.
 */
const NET_TIERS: readonly NetTier[] = [
  { costVnd: 0, maxMeters: 240, haulDurationSec: 5.5, yieldMult: 1.0, retentionBonus: 0.0, waveSlippageProtection: 0.0 },
  { costVnd: 2_000_000, maxMeters: 290, haulDurationSec: 4.95, yieldMult: 1.14, retentionBonus: 0.03, waveSlippageProtection: 0.15 },
  { costVnd: 3_500_000, maxMeters: 345, haulDurationSec: 4.4, yieldMult: 1.28, retentionBonus: 0.07, waveSlippageProtection: 0.68 },
  { costVnd: 6_000_000, maxMeters: 405, haulDurationSec: 3.85, yieldMult: 1.42, retentionBonus: 0.11, waveSlippageProtection: 0.82 },
  { costVnd: 10_000_000, maxMeters: 470, haulDurationSec: 3.3, yieldMult: 1.56, retentionBonus: 0.15, waveSlippageProtection: 0.92 },
];

const LIGHTS_TIERS: readonly LightsTier[] = [
  { costVnd: 0, oceanRadius: 55, fishPullRadius: 85, gatherSpeedMult: 1.0, intensityMult: 1.0, coolColorBlend: 0.0 },
  { costVnd: 4_000_000, oceanRadius: 70, fishPullRadius: 115, gatherSpeedMult: 1.25, intensityMult: 1.12, coolColorBlend: 0.15 },
  { costVnd: 11_500_000, oceanRadius: 85, fishPullRadius: 145, gatherSpeedMult: 1.52, intensityMult: 1.28, coolColorBlend: 0.45 },
  { costVnd: 26_000_000, oceanRadius: 105, fishPullRadius: 180, gatherSpeedMult: 1.8, intensityMult: 1.45, coolColorBlend: 0.78 },
];

export interface ResolvedUpgradeStats {
  shipTier: ShipTier;
  steelRollReduction: number;
  hullYawRateScale: number;

  engineLevel: UpgradeLevel;
  maxSpeedMs: number;
  accelMult: number;
  rudderMult: number;
  fuelBurnMult: number;
  wakeBoost: number;

  holdLevel: UpgradeLevel;
  fishCapacityKg: number;
  iceCapacityKg: number;
  freshnessDecayMult: number;
  iceMeltMult: number;
  chilledFreshnessFloor: number;

  sonarLevel: UpgradeLevel;
  sonarFuelLevel: UpgradeLevel;
  sonarRangeMeters: number;
  maxFuelLiters: number;
  showRoofRadar: boolean;
  highValueHighlight: boolean;
  deepOffshoreDetect: boolean;

  hullLevel: UpgradeLevel;
  hullDurabilityMult: number;
  hullMaxDurability: number;
  stormDamageMult: number;
  stormStabilizer: number;

  netLevel: UpgradeLevel;
  maxNetMeters: number;
  haulDurationSec: number;
  catchYieldMult: number;
  catchRetentionBonus: number;
  waveSlippageProtection: number;

  lightsLevel: UpgradeLevel;
  oceanLightRadius: number;
  fishPullRadius: number;
  gatherSpeedMult: number;
  lightIntensityMult: number;
  lightCoolColorBlend: number;

  /** Anti-inflation economy balance outputs across all 5 core shipyard categories */
  totalCoreUpgradeLevel: number;
  averageShipLevel: number;
  hullRepairCostMult: number;
  portMaintenanceFeeRate: number;
}

export function clampUpgradeLevel(lvl: number, maxLevel: 4 | 5 = 5): UpgradeLevel {
  const rounded = Number.isFinite(lvl) ? Math.round(lvl) : 1;
  if (rounded <= 1) return 1;
  if (rounded === 2) return 2;
  if (rounded === 3) return 3;
  if (rounded === 4 || maxLevel === 4) return 4;
  return 5;
}

function formatKnots(ms: number): string {
  return `${(ms * MS_TO_KNOTS).toFixed(1)} kt`;
}

/**
 * Shipyard Vessel Upgrade Progression Manager (Stage 2 Complete):
 *   - 5 Core Shipyard Upgrades × 5 tiers (Lv 1 -> Lv 5): Động cơ, Hầm lạnh, Radar Sonar, Vỏ gia cố, Lưới thủy lực
 *   - Anti-inflation sinks: +15% hull repair cost per average 5-stat ship level & 4% port/engine fee when total 5 core levels > 5
 *   - Full backward compatibility for legacy `lights` & `sonarFuel` fields in existing saves.
 */
export class UpgradeSystem {
  private levels: UpgradeLevels = { ...DEFAULT_UPGRADE_LEVELS };
  private shipTier: ShipTier = 1;

  public getShipTier(): ShipTier {
    return this.shipTier;
  }

  public setShipTier(tier: number | undefined): void {
    this.shipTier = tier === 2 ? 2 : 1;
  }

  public getSteelShipStatus(): SteelShipStatus {
    let qualifiedCoreCount = 0;
    for (const id of CORE_UPGRADE_ORDER) {
      if (this.levels[id] >= STEEL_SHIP_REQUIRED_MIN_LEVEL) {
        qualifiedCoreCount += 1;
      }
    }
    return {
      shipTier: this.shipTier,
      costVnd: STEEL_SHIP_COST_VND,
      qualifiedCoreCount,
      requiredCoreCount: STEEL_SHIP_REQUIRED_CORE_COUNT,
      requiredMinLevel: STEEL_SHIP_REQUIRED_MIN_LEVEL,
      isEligible: qualifiedCoreCount >= STEEL_SHIP_REQUIRED_CORE_COUNT,
      isOwned: this.shipTier === 2,
    };
  }

  public upgradeToSteelShip(): boolean {
    if (this.shipTier === 2) return false;
    this.shipTier = 2;
    return true;
  }

  public getLevels(): UpgradeLevels {
    return { ...this.levels };
  }

  public setLevels(next: Partial<UpgradeLevels>): void {
    const resolvedSonar = clampUpgradeLevel(next.sonar ?? next.sonarFuel ?? 1, 5);
    this.levels = {
      engine: clampUpgradeLevel(next.engine ?? 1, 5),
      hold: clampUpgradeLevel(next.hold ?? 1, 5),
      sonar: resolvedSonar,
      hull: clampUpgradeLevel(next.hull ?? 1, 5),
      net: clampUpgradeLevel(next.net ?? 1, 5),
      lights: clampUpgradeLevel(next.lights ?? 1, 4),
      sonarFuel: resolvedSonar,
    };
  }

  public reset(): void {
    this.levels = { ...DEFAULT_UPGRADE_LEVELS };
    this.shipTier = 1;
  }

  public getMaxLevel(id: UpgradeCategoryId): 4 | 5 {
    return id === 'lights' ? 4 : 5;
  }

  public getLevel(id: UpgradeCategoryId): UpgradeLevel {
    if (id === 'sonarFuel') return this.levels.sonar;
    return this.levels[id];
  }

  public getNextUpgradeCost(id: UpgradeCategoryId): number | null {
    const canonical: UpgradeCategoryId = id === 'sonarFuel' ? 'sonar' : id;
    const maxLvl = this.getMaxLevel(canonical);
    const lvl = this.levels[canonical];
    if (lvl >= maxLvl) return null;
    const nextIdx = lvl; // 0-based index for (lvl + 1)
    switch (canonical) {
      case 'engine':
        return ENGINE_TIERS[nextIdx].costVnd;
      case 'hold':
        return HOLD_TIERS[nextIdx].costVnd;
      case 'sonar':
        return SONAR_TIERS[nextIdx].costVnd;
      case 'hull':
        return HULL_TIERS[nextIdx].costVnd;
      case 'net':
        return NET_TIERS[nextIdx].costVnd;
      case 'lights':
        return LIGHTS_TIERS[nextIdx].costVnd;
    }
  }

  public getCategoryDisplayName(id: UpgradeCategoryId): string {
    switch (id) {
      case 'engine':
        return 'Động cơ';
      case 'hold':
        return 'Hầm lạnh';
      case 'sonar':
      case 'sonarFuel':
        return 'Radar Sonar';
      case 'hull':
        return 'Vỏ tàu gia cố';
      case 'net':
        return 'Lưới & Tời thủy lực';
      case 'lights':
        return 'Giàn đèn Cao áp';
    }
  }

  /** Increments a category by 1 level (caller verifies & deducts funds first). */
  public applyUpgradeLevelUp(id: UpgradeCategoryId): UpgradeLevel | null {
    const canonical: UpgradeCategoryId = id === 'sonarFuel' ? 'sonar' : id;
    const maxLvl = this.getMaxLevel(canonical);
    const cur = this.levels[canonical];
    if (cur >= maxLvl) return null;
    const next = clampUpgradeLevel(cur + 1, maxLvl);
    this.levels[canonical] = next;
    if (canonical === 'sonar') {
      this.levels.sonarFuel = next;
    }
    return next;
  }

  public resolveStats(): ResolvedUpgradeStats {
    const e = ENGINE_TIERS[this.levels.engine - 1];
    const h = HOLD_TIERS[this.levels.hold - 1];
    const s = SONAR_TIERS[this.levels.sonar - 1];
    const hu = HULL_TIERS[this.levels.hull - 1];
    const n = NET_TIERS[this.levels.net - 1];
    const l = LIGHTS_TIERS[clampUpgradeLevel(this.levels.lights, 4) - 1];

    // 5 Core Shipyard upgrades sum: Lv1 starter = 5 -> exempt from 4% maintenance fee
    const totalCoreUpgradeLevel =
      this.levels.engine +
      this.levels.hold +
      this.levels.sonar +
      this.levels.hull +
      this.levels.net;
    const averageShipLevel = totalCoreUpgradeLevel / 5;
    // +15% hull repair cost per average ship level above Level 1 starter
    const hullRepairCostMult = 1 + (averageShipLevel - 1) * 0.15;
    // 4% port dock & engine maintenance fee once total 5 core levels > 5 (free 0% for Lv1 starters)
    const portMaintenanceFeeRate = totalCoreUpgradeLevel > 5 ? 0.04 : 0;

    const isSteel = this.shipTier === 2;
    return {
      shipTier: this.shipTier,
      steelRollReduction: isSteel ? STEEL_SHIP_ROLL_REDUCTION : 0,
      hullYawRateScale: isSteel ? STEEL_SHIP_YAW_RATE_SCALE : 1.0,

      engineLevel: this.levels.engine,
      maxSpeedMs: e.maxSpeedMs * (isSteel ? STEEL_SHIP_SPEED_MULT : 1.0),
      accelMult: e.accelMult,
      rudderMult: e.rudderMult,
      fuelBurnMult: e.fuelBurnMult,
      wakeBoost: e.wakeBoost * (isSteel ? 1.18 : 1.0),

      holdLevel: this.levels.hold,
      fishCapacityKg: h.fishCapacityKg + (isSteel ? STEEL_SHIP_EXTRA_HOLD_KG : 0),
      iceCapacityKg: h.iceCapacityKg,
      freshnessDecayMult: h.freshnessDecayMult,
      iceMeltMult: h.iceMeltMult,
      chilledFreshnessFloor: h.chilledFreshnessFloor,

      sonarLevel: this.levels.sonar,
      sonarFuelLevel: this.levels.sonar,
      sonarRangeMeters: s.sonarRangeMeters,
      maxFuelLiters: s.maxFuelLiters,
      showRoofRadar: s.showRoofRadar,
      highValueHighlight: s.highValueHighlight,
      deepOffshoreDetect: s.deepOffshoreDetect,

      hullLevel: this.levels.hull,
      hullDurabilityMult: hu.durabilityMult,
      hullMaxDurability: Math.round(100 * hu.durabilityMult),
      stormDamageMult: hu.stormDamageMult,
      stormStabilizer: hu.stormStabilizer,

      netLevel: this.levels.net,
      maxNetMeters: n.maxMeters,
      haulDurationSec: n.haulDurationSec,
      catchYieldMult: n.yieldMult,
      catchRetentionBonus: n.retentionBonus,
      waveSlippageProtection: n.waveSlippageProtection,

      lightsLevel: clampUpgradeLevel(this.levels.lights, 4),
      oceanLightRadius: l.oceanRadius,
      fishPullRadius: l.fishPullRadius,
      gatherSpeedMult: l.gatherSpeedMult,
      lightIntensityMult: l.intensityMult,
      lightCoolColorBlend: l.coolColorBlend,

      totalCoreUpgradeLevel,
      averageShipLevel,
      hullRepairCostMult,
      portMaintenanceFeeRate,
    };
  }

  public getCardSnapshots(): UpgradeCardSnapshot[] {
    return UPGRADE_ORDER.map((id) => this.buildCardSnapshot(id));
  }

  private buildCardSnapshot(id: UpgradeCategoryId): UpgradeCardSnapshot {
    const canonical: UpgradeCategoryId = id === 'sonarFuel' ? 'sonar' : id;
    const maxLevel = this.getMaxLevel(canonical);
    const level = this.levels[canonical];
    const isMaxed = level >= maxLevel;
    const curIdx = level - 1;
    const nextIdx = isMaxed ? curIdx : level;

    switch (canonical) {
      case 'engine': {
        const c = ENGINE_TIERS[curIdx];
        const n = ENGINE_TIERS[nextIdx];
        const speedBonus = this.shipTier === 2 ? STEEL_SHIP_SPEED_MULT : 1.0;
        const curSavePct = Math.round((1 - c.fuelBurnMult) * 100);
        const nextSavePct = Math.round((1 - n.fuelBurnMult) * 100);
        return {
          id: 'engine',
          name: 'Động cơ',
          icon: '⚙️',
          subtitle: 'Tăng tốc độ tối đa (+10%/cấp), lái bốc hơn & tiết kiệm dầu Diesel (-7%/cấp)',
          isCore: true,
          level,
          maxLevel: 5,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Tốc độ ${formatKnots(c.maxSpeedMs * speedBonus)} · Tiết kiệm dầu ${curSavePct}%`,
          nextStatsText: isMaxed
            ? null
            : `Tốc độ ${formatKnots(n.maxSpeedMs * speedBonus)} · Tiết kiệm dầu ${nextSavePct}%`,
          milestoneHints: [
            {
              level: 3,
              text: 'Cấp 3: Chân vịt đồng tua cao — tăng độ nhạy lái & vệt sóng trắng rõ rệt',
              unlocked: level >= 3,
            },
            {
              level: 5,
              text: 'Cấp 5: Động cơ Turbo xa bờ (+40% tốc độ tối đa, giảm 28% hao dầu)',
              unlocked: level >= 5,
            },
          ],
        };
      }
      case 'hold': {
        const c = HOLD_TIERS[curIdx];
        const n = HOLD_TIERS[nextIdx];
        const extraKg = this.shipTier === 2 ? STEEL_SHIP_EXTRA_HOLD_KG : 0;
        const curSlowPct = Math.round((1 - c.freshnessDecayMult) * 100);
        const nextSlowPct = Math.round((1 - n.freshnessDecayMult) * 100);
        return {
          id: 'hold',
          name: 'Hầm lạnh',
          icon: '❄️',
          subtitle: 'Mở rộng sức chứa hầm cá & giảm tốc độ tụt độ tươi (-12%/cấp) khi đi xa bờ',
          isCore: true,
          level,
          maxLevel: 5,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Hầm ${(c.fishCapacityKg + extraKg).toLocaleString('vi-VN')} kg · Giảm tụt tươi -${curSlowPct}%`,
          nextStatsText: isMaxed
            ? null
            : `Hầm ${(n.fishCapacityKg + extraKg).toLocaleString('vi-VN')} kg · Giảm tụt tươi -${nextSlowPct}%`,
          milestoneHints: [
            {
              level: 3,
              text: 'Cấp 3: Vách cách nhiệt PU dày — đi xa bờ vẫn giữ độ tươi cá ≥ 88%',
              unlocked: level >= 3,
            },
            {
              level: 5,
              text: 'Cấp 5: Hầm cấp đông 7.000 kg — giảm 48% tụt tươi & nạp 1.150 kg đá',
              unlocked: level >= 5,
            },
          ],
        };
      }
      case 'sonar': {
        const c = SONAR_TIERS[curIdx];
        const n = SONAR_TIERS[nextIdx];
        return {
          id: 'sonar',
          name: 'Radar Sonar',
          icon: '📡',
          subtitle: 'Mở rộng bán kính quét (+18%/cấp), chỉ hướng Cá Hoàng Kim & phân loại cá quý',
          isCore: true,
          level,
          maxLevel: 5,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Quét ${c.sonarRangeMeters}m · Bình dầu ${c.maxFuelLiters} L`,
          nextStatsText: isMaxed
            ? null
            : `Quét ${n.sonarRangeMeters}m · Bình dầu ${n.maxFuelLiters} L`,
          milestoneHints: [
            {
              level: 2,
              text: 'Cấp 2: Gắn Radar xoay & mũi tên vàng kim chỉ hướng Luồng Cá Hoàng Kim ngoài tầm',
              unlocked: level >= 2,
            },
            {
              level: 3,
              text: 'Cấp 3: Đàn cá giá trị cao (Cá ngừ...) hiện màu vàng/cam ★ tách biệt cá nhỏ',
              unlocked: level >= 3,
            },
            {
              level: 5,
              text: 'Cấp 5: Mở khóa dò đàn cá tầng sâu ngoài khơi (biểu tượng SÂU vàng cam)',
              unlocked: level >= 5,
            },
          ],
        };
      }
      case 'hull': {
        const c = HULL_TIERS[curIdx];
        const n = HULL_TIERS[nextIdx];
        const curDur = Math.round(100 * c.durabilityMult);
        const nextDur = Math.round(100 * n.durabilityMult);
        const curStormRes = Math.round((1 - c.stormDamageMult) * 100);
        const nextStormRes = Math.round((1 - n.stormDamageMult) * 100);
        return {
          id: 'hull',
          name: 'Vỏ tàu gia cố',
          icon: '🛡️',
          subtitle: 'Tăng độ bền vỏ tối đa (+18%/cấp), chống va đập & đầm tàu khi lao vào vùng biển động',
          isCore: true,
          level,
          maxLevel: 5,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Độ bền ${curDur} · Kháng bão -${curStormRes}% sát thương`,
          nextStatsText: isMaxed
            ? null
            : `Độ bền ${nextDur} · Kháng bão -${nextStormRes}% sát thương`,
          milestoneHints: [
            {
              level: 3,
              text: 'Cấp 3: Giảm mạnh -40% sát thương bão & giảm tròng trành sóng lớn — chủ động săn cá hiếm trong giông!',
              unlocked: level >= 3,
            },
            {
              level: 5,
              text: 'Cấp 5: Vỏ bọc thép gỗ lim (độ bền 172, -52% sát thương bão & giữ tàu cực đầm)',
              unlocked: level >= 5,
            },
          ],
        };
      }
      case 'net': {
        const c = NET_TIERS[curIdx];
        const n = NET_TIERS[nextIdx];
        const curYieldPct = Math.round((c.yieldMult - 1) * 100);
        const nextYieldPct = Math.round((n.yieldMult - 1) * 100);
        return {
          id: 'net',
          name: 'Lưới & Tời thủy lực',
          icon: '🕸️',
          subtitle: 'Rút ngắn thời gian kéo tời (-10%/cấp), tăng sản lượng mỗi mẻ (+14%/cấp) & mở rộng vòng vây',
          isCore: true,
          level,
          maxLevel: 5,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Kéo ${c.haulDurationSec.toFixed(1)}s · Sản lượng +${curYieldPct}% · Dài ${c.maxMeters}m`,
          nextStatsText: isMaxed
            ? null
            : `Kéo ${n.haulDurationSec.toFixed(1)}s · Sản lượng +${nextYieldPct}% · Dài ${n.maxMeters}m`,
          milestoneHints: [
            {
              level: 3,
              text: 'Cấp 3: Giềng chì thủy lực — giảm mạnh tỷ lệ tuột cá khi kéo lưới giữa sóng to!',
              unlocked: level >= 3,
            },
            {
              level: 5,
              text: 'Cấp 5: Tời thủy lực 3.3s, +56% sản lượng mỗi mẻ & giữ lưới chắc 92% giữa bão',
              unlocked: level >= 5,
            },
          ],
        };
      }
      case 'lights': {
        const c = LIGHTS_TIERS[curIdx];
        const n = LIGHTS_TIERS[nextIdx];
        return {
          id: 'lights',
          name: 'Giàn đèn Cao áp',
          icon: '💡',
          subtitle: 'Tăng bán kính chiếu sáng, tầm hút cá & tốc độ gom đàn ban đêm',
          isCore: false,
          level,
          maxLevel: 4,
          isMaxed,
          nextCostVnd: isMaxed ? null : n.costVnd,
          currentStatsText: `Sáng ${c.oceanRadius}m · Hút cá ${c.fishPullRadius}m · Gom ${Math.round(c.gatherSpeedMult * 100)}%`,
          nextStatsText: isMaxed
            ? null
            : `Sáng ${n.oceanRadius}m · Hút cá ${n.fishPullRadius}m · Gom ${Math.round(n.gatherSpeedMult * 100)}%`,
          milestoneHints: [],
        };
      }
    }
  }
}
