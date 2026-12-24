import * as THREE from 'three';
import type {
  EconomyTelemetry,
  FishSpeciesId,
  GameAlertEvent,
  PriceTrend,
  SpeciesMarketQuote,
} from '../../types/environment';

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

const SPECIES_LABELS: Record<FishSpeciesId, string> = {
  ca_com: 'Cá cơm',
  ca_nuc: 'Cá nục',
  ca_trich: 'Cá trích',
  ca_ngu: 'Cá ngừ con',
};

const BASE_MARKET_PRICES_VND: Record<FishSpeciesId, number> = {
  ca_com: 35_000,
  ca_trich: 42_000,
  ca_nuc: 55_000,
  ca_ngu: 115_000,
};

export const INITIAL_MONEY_VND = 3_000_000;
export const DEFAULT_MAX_FUEL_LITERS = 300;
export const DEFAULT_MAX_ICE_KG = 400;

export const FUEL_PRICE_PER_LITER = 22_000;
export const ICE_PRICE_PER_KG = 2_500;
export const REPAIR_PRICE_PER_PCT = 25_000;
export const RESCUE_FEE_VND = 400_000;
export const SEA_REFUEL_FEE_VND = 600_000;
export const SEA_REFUEL_FULL_LITERS = 80;
export const SEA_REFUEL_FALLBACK_LITERS = 50;
export const RESCUE_EMERGENCY_FUEL_LITERS = 40;

const MARKET_REFRESH_REAL_SECONDS = 240; // Every 4 real minutes OR every in-game 06:00 morning
const SOLID_DAMAGE_THRESHOLD_MS = 2.2; // Gentle docking bumps (< 2.2 m/s) deal 0 damage
const SOLID_DAMAGE_COOLDOWN_SEC = 0.65;
const HULL_SLOWDOWN_THRESHOLD_PCT = 35;

export interface EconomyUpdateInput {
  dt: number;
  timeOfDayHours: number;
  timePaused: boolean;
  isDocked: boolean;
  isBeingRescued: boolean;
  throttle: number;
  speedMs: number;
  waveIntensity: number;
  fishingLightOn: boolean;
  fishingLightPower: number;
  holdUsedKg: number;
  holdCapacityKg: number;
  solidImpactSpeed: number;
}

export interface EconomyStepResult {
  fuelOut: boolean;
  hullDamagedSlowdown: boolean;
  /** True on the exact frame hull integrity hits 0% -> triggers automatic emergency tow */
  triggerHullFailureRescue: boolean;
}

export interface FishSaleSettlement {
  grossRevenueVnd: number;
  maintenanceFeeVnd: number;
  maintenanceFeeRate: number;
  netRevenueVnd: number;
}

function formatVndShort(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

/**
 * Pure-engine Economy & Maritime Survival Resource Manager (Step 4B):
 *   - VND currency wallet & fluctuating daily Fish Market quotes (0.80x..1.30x)
 *   - Diesel fuel consumption (engine telegraph + fishing-light generator) & empty-tank rescue
 *   - Ice hold melting & weighted fish-hold freshness affecting final sale price
 *   - Hull integrity from hard solid pier/island impacts (> 2.2 m/s) & storm full-throttle wear
 */
export class EconomyResourceSystem {
  private moneyVnd = INITIAL_MONEY_VND;
  private fuelLiters = DEFAULT_MAX_FUEL_LITERS;
  private maxFuelLiters = DEFAULT_MAX_FUEL_LITERS;
  private fuelBurnMult = 1.0;

  private iceKg = DEFAULT_MAX_ICE_KG;
  private maxIceKg = DEFAULT_MAX_ICE_KG;
  private iceMeltMult = 1.0;
  private freshnessDecayMult = 1.0;
  private chilledFreshnessFloor = 82;
  private freshnessPct = 100;

  private hullPct = 100;
  private hullRepairCostMult = 1.0;
  private portMaintenanceFeeRate = 0;
  private totalCoreUpgradeLevel = 3;
  private averageShipLevel = 1.0;
  private impactDamageCooldown = 0;

  private marketQuotes: Record<FishSpeciesId, SpeciesMarketQuote>;
  private secondsSinceMarketRefresh = 0;
  private prevTimeOfDayHours: number | null = null;

  // One-shot alert state guards so alerts don't spam every frame
  private lowFuelWarned = false;
  private fuelEmptyWarned = false;
  private lowIceWarned = false;
  private iceEmptyWarned = false;
  private lowHullWarned = false;
  private lastSupplySpendCostVnd = 0;

  private alertSeq = 0;
  private lastAlert: GameAlertEvent | null = null;

  private readonly stepResultOut: EconomyStepResult = {
    fuelOut: false,
    hullDamagedSlowdown: false,
    triggerHullFailureRescue: false,
  };

  constructor(initialTimeOfDayHours: number) {
    this.prevTimeOfDayHours = initialTimeOfDayHours;
    this.marketQuotes = this.generateMarketQuotes(false);
  }

  private emitAlert(severity: GameAlertEvent['severity'], message: string): void {
    this.lastAlert = {
      id: ++this.alertSeq,
      severity,
      message,
    };
  }

  private generateMarketQuotes(announce: boolean): Record<FishSpeciesId, SpeciesMarketQuote> {
    const next = {} as Record<FishSpeciesId, SpeciesMarketQuote>;
    for (const sp of SPECIES_ORDER) {
      const base = BASE_MARKET_PRICES_VND[sp];
      const mult = 0.8 + Math.random() * 0.5; // [0.80, 1.30]
      const current = Math.round((base * mult) / 1000) * 1000;
      let trend: PriceTrend = 'stable';
      if (mult >= 1.09) trend = 'high';
      else if (mult <= 0.91) trend = 'low';

      next[sp] = {
        speciesId: sp,
        basePriceVnd: base,
        currentPriceVnd: current,
        multiplier: mult,
        trend,
      };
    }

    if (announce) {
      this.emitAlert('info', 'Chợ cá Quỳnh Lập vừa cập nhật bảng giá thu mua mới!');
    }
    return next;
  }

  /**
   * Computes sell-price multiplier from current Fish Hold freshness:
   *  - >= 95%: 1.05x (+5% fresh bonus)
   *  - 85%..95%: 1.00x (full market price)
   *  - 25%..85%: linear ramp 0.45x..1.00x
   */
  public getFreshnessPriceMultiplier(): number {
    if (this.freshnessPct >= 95) return 1.05;
    if (this.freshnessPct >= 85) return 1.0;
    const t = THREE.MathUtils.clamp((this.freshnessPct - 25) / 60, 0, 1);
    return 0.45 + t * 0.55;
  }

  /** Updates weighted average freshness when fresh fish (100%) enters the hold. */
  public onFishCaught(
    addedKg: number,
    previousUsedKg: number,
    newUsedKg: number,
    holdFullClipped: boolean,
  ): void {
    if (addedKg > 0 && newUsedKg > 0) {
      const prevWeight = Math.max(0, previousUsedKg);
      this.freshnessPct = THREE.MathUtils.clamp(
        (prevWeight * this.freshnessPct + addedKg * 100) / (prevWeight + addedKg),
        25,
        100,
      );
    }
    if (holdFullClipped) {
      this.emitAlert('warning', 'Hầm cá đã đầy! Hãy quay về Cảng cá Quỳnh Lập để bán cá.');
    }
  }

  public update(input: EconomyUpdateInput): EconomyStepResult {
    const dt = Math.min(Math.max(input.dt, 0), 0.05);
    this.stepResultOut.triggerHullFailureRescue = false;

    if (this.impactDamageCooldown > 0) {
      this.impactDamageCooldown = Math.max(0, this.impactDamageCooldown - dt);
    }

    // 1. Dynamic Market Price Refresh (every in-game 06:00 morning OR every 4 real minutes)
    this.secondsSinceMarketRefresh += dt;
    let crossedMorning6AM = false;
    if (this.prevTimeOfDayHours !== null && !input.timePaused) {
      const prevH = this.prevTimeOfDayHours;
      const currH = input.timeOfDayHours;
      // Only treat as natural progression crossing (delta < 1 hour avoids DebugHUD slider spam)
      const diff = currH >= prevH ? currH - prevH : currH + 24 - prevH;
      if (diff > 0 && diff < 1.0 && prevH < 6.0 && currH >= 6.0) {
        crossedMorning6AM = true;
      }
    }
    this.prevTimeOfDayHours = input.timeOfDayHours;

    if (crossedMorning6AM || this.secondsSinceMarketRefresh >= MARKET_REFRESH_REAL_SECONDS) {
      this.secondsSinceMarketRefresh = 0;
      this.marketQuotes = this.generateMarketQuotes(true);
    }

    // 2. Diesel Fuel Consumption (paused while moored at Port pier or during active Rescue)
    if (!input.isDocked && !input.isBeingRescued && this.fuelLiters > 0) {
      const absThrottle = Math.abs(input.throttle);
      let engineBurnRate = 0.03; // Idle (MO)
      if (absThrottle > 0.05) {
        if (input.throttle < 0) {
          engineBurnRate = 0.18; // Astern (Lùi)
        } else if (absThrottle < 0.5) {
          engineBurnRate = 0.14; // 1/3 Ahead
        } else if (absThrottle < 0.85) {
          engineBurnRate = 0.28; // 2/3 Ahead
        } else {
          engineBurnRate = 0.45; // Full Ahead (Hết ga)
        }
      }

      const lightGeneratorLoad = input.fishingLightOn || input.fishingLightPower > 0.12
        ? 0.18 * Math.max(input.fishingLightOn ? 1 : 0, input.fishingLightPower)
        : 0;

      this.fuelLiters = Math.max(
        0,
        this.fuelLiters - (engineBurnRate * this.fuelBurnMult + lightGeneratorLoad) * dt,
      );

      const fuelRatio = this.fuelLiters / this.maxFuelLiters;
      if (this.fuelLiters <= 0) {
        if (!this.fuelEmptyWarned) {
          this.fuelEmptyWarned = true;
          this.emitAlert(
            'danger',
            'Hết dầu Diesel! Động cơ & đèn đánh cá đã tắt — Bấm gọi tàu cứu hộ về cảng.',
          );
        }
      } else if (fuelRatio < 0.25 && !this.lowFuelWarned) {
        this.lowFuelWarned = true;
        this.emitAlert(
          'warning',
          'Cẩn thận: Dầu sắp cạn (< 25%), nên quay về Cảng cá Quỳnh Lập tiếp dầu!',
        );
      }
    }

    // 3. Ice Melting & Fish Hold Freshness Decay (paused while moored at Port)
    if (input.holdUsedKg <= 0) {
      this.freshnessPct = 100;
    }

    if (!input.isDocked) {
      if (this.iceKg > 0) {
        const holdFillRatio =
          input.holdCapacityKg > 0 ? input.holdUsedKg / input.holdCapacityKg : 0;
        const meltRate = (0.15 + holdFillRatio * 0.35) * this.iceMeltMult;
        this.iceKg = Math.max(0, this.iceKg - meltRate * dt);
      }

      const iceRatio = this.maxIceKg > 0 ? this.iceKg / this.maxIceKg : 0;
      if (input.holdUsedKg > 0 && this.iceKg > 0 && iceRatio < 0.25 && !this.lowIceWarned) {
        this.lowIceWarned = true;
        this.emitAlert(
          'warning',
          'Cẩn thận: Đá lạnh sắp hết (< 25%), nên quay về cảng sớm kẻo cá giảm độ tươi!',
        );
      }

      if (input.holdUsedKg > 0) {
        if (this.iceKg > 0) {
          // Chilled with ice: Cold Hold upgrades reduce freshness decay (-12%/level) & raise floor (>= 85% from Lv2+)
          this.freshnessPct = Math.max(
            this.chilledFreshnessFloor,
            this.freshnessPct - 0.038 * this.freshnessDecayMult * dt,
          );
        } else {
          // No ice left! Freshness drops noticeably, slowed by Cold Hold insulation (-12%/level)
          this.freshnessPct = Math.max(
            25,
            this.freshnessPct - 0.8 * this.freshnessDecayMult * dt,
          );
          if (!this.iceEmptyWarned) {
            this.iceEmptyWarned = true;
            this.emitAlert(
              'warning',
              'Hết đá lạnh! Cá trong hầm đang giảm độ tươi nhanh — Hãy về cảng bán sớm!',
            );
          }
        }
      }
    }

    // 4. Hull Integrity: Hard Solid Impacts (> 2.2 m/s) + Full-Throttle Storm Wear
    if (
      !input.isDocked &&
      !input.isBeingRescued &&
      input.solidImpactSpeed > SOLID_DAMAGE_THRESHOLD_MS &&
      this.impactDamageCooldown <= 0
    ) {
      this.impactDamageCooldown = SOLID_DAMAGE_COOLDOWN_SEC;
      // Gentle docking (< 2.2 m/s) = 0%; hard ram (4..6 m/s) = ~7%..14%
      const dmg = THREE.MathUtils.clamp((input.solidImpactSpeed - 2.0) * 3.4, 2.5, 16.0);
      this.hullPct = Math.max(0, this.hullPct - dmg);
      const roundedDmg = Math.round(dmg);
      this.emitAlert(
        this.hullPct < HULL_SLOWDOWN_THRESHOLD_PCT ? 'danger' : 'warning',
        `Va chạm mạnh vào cầu cảng/bờ đá! Thân tàu hư hại -${roundedDmg}% (còn ${Math.round(this.hullPct)}%)`,
      );
    }

    // Mild hull fatigue when slamming full throttle into severe storm waves (>= 1.7x)
    if (
      !input.isDocked &&
      input.waveIntensity >= 1.7 &&
      input.throttle >= 0.95 &&
      Math.abs(input.speedMs) > 3.2
    ) {
      this.hullPct = Math.max(0, this.hullPct - 0.45 * dt);
    }

    if (this.hullPct < HULL_SLOWDOWN_THRESHOLD_PCT && this.hullPct > 0 && !this.lowHullWarned) {
      this.lowHullWarned = true;
      this.emitAlert(
        'danger',
        'Thân tàu hư hại nặng (< 35%)! Tốc độ bị giới hạn 75% — Hãy về cảng sửa chữa.',
      );
    }

    if (this.hullPct <= 0 && !input.isBeingRescued) {
      this.stepResultOut.triggerHullFailureRescue = true;
    }

    this.stepResultOut.fuelOut = this.fuelLiters <= 0;
    this.stepResultOut.hullDamagedSlowdown = this.hullPct < HULL_SLOWDOWN_THRESHOLD_PCT;
    return this.stepResultOut;
  }

  /** Called when SAR-37 finishes pumping emergency Diesel at sea (80L for 600k, or 50L for all available money). */
  public applySeaRefuel(): { feeCharged: number; litersAdded: number } {
    const canAffordFull = this.moneyVnd >= SEA_REFUEL_FEE_VND;
    const feeCharged = canAffordFull ? SEA_REFUEL_FEE_VND : Math.max(0, this.moneyVnd);
    const targetLiters = canAffordFull ? SEA_REFUEL_FULL_LITERS : SEA_REFUEL_FALLBACK_LITERS;

    this.moneyVnd = Math.max(0, this.moneyVnd - feeCharged);
    const before = this.fuelLiters;
    this.fuelLiters = Math.min(this.maxFuelLiters, this.fuelLiters + targetLiters);
    const litersAdded = Math.round(this.fuelLiters - before);

    this.fuelEmptyWarned = false;
    if (this.fuelLiters / this.maxFuelLiters >= 0.2) {
      this.lowFuelWarned = false;
    }

    this.emitAlert(
      'success',
      `SAR-37 đã bơm xong +${litersAdded} L dầu Diesel (phí ${formatVndShort(feeCharged)}). Chúc bạn tiếp tục đánh bắt an toàn!`,
    );
    return { feeCharged, litersAdded };
  }

  /** Called when SAR-37 finishes towing the vessel into Cảng cá Quỳnh Lập docking berth. */
  public applyTowArrival(
    wasHullFailure: boolean,
    lostKg: number,
    remainingHoldKg: number,
  ): { feeCharged: number } {
    const feeCharged = Math.min(this.moneyVnd, RESCUE_FEE_VND);
    this.moneyVnd = Math.max(0, this.moneyVnd - feeCharged);

    if (this.fuelLiters < RESCUE_EMERGENCY_FUEL_LITERS) {
      this.fuelLiters = RESCUE_EMERGENCY_FUEL_LITERS;
      this.fuelEmptyWarned = false;
      this.lowFuelWarned = false;
    }

    if (wasHullFailure) {
      this.hullPct = Math.max(this.hullPct, 25);
      if (remainingHoldKg <= 0) {
        this.freshnessPct = 100;
      }
      this.lowHullWarned = true;
      const lostMsg = lostKg > 0 ? `thất thoát ${lostKg.toLocaleString('vi-VN')} kg cá, ` : '';
      this.emitAlert(
        'danger',
        `SAR-37 đã lai dắt tàu vỡ vỏ về Cảng cá Quỳnh Lập (${lostMsg}vá tạm 25% vỏ, phí ${formatVndShort(feeCharged)}).`,
      );
    } else {
      this.emitAlert(
        'success',
        `SAR-37 đã lai dắt tàu vào Cảng cá Quỳnh Lập an toàn (phí ${formatVndShort(feeCharged)}, cấp tạm ${RESCUE_EMERGENCY_FUEL_LITERS} L dầu).`,
      );
    }
    return { feeCharged };
  }

  /**
   * Restores minimum Diesel fuel ratio (e.g. 0.45 for player assist, 0.40 for NPC camaraderie rescue)
   * and minimum Hull integrity right at sea without towing back to port.
   */
  public applyFieldSosRescue(
    minFuelRatio: number,
    minHullPct: number,
    rescuerDescription: string,
  ): void {
    const targetFuel = Math.round(this.maxFuelLiters * THREE.MathUtils.clamp(minFuelRatio, 0.1, 1.0));
    if (this.fuelLiters < targetFuel) {
      this.fuelLiters = targetFuel;
    }
    if (this.hullPct < minHullPct) {
      this.hullPct = minHullPct;
    }
    this.fuelEmptyWarned = false;
    if (this.fuelLiters / this.maxFuelLiters >= 0.28) {
      this.lowFuelWarned = false;
    }
    if (this.hullPct >= HULL_SLOWDOWN_THRESHOLD_PCT) {
      this.lowHullWarned = false;
    }
    const fuelPctLabel = Math.round(minFuelRatio * 100);
    this.emitAlert(
      'success',
      `✅ ${rescuerDescription} đã tiếp tối thiểu ${fuelPctLabel}% dầu & ${Math.round(minHullPct)}% thân tàu!`,
    );
  }

  /** Debug test helper: drains fuel tank to 0L immediately to test VHF rescue flows. */
  public drainFuelForTest(): void {
    this.fuelLiters = 0;
    this.lowFuelWarned = true;
    this.fuelEmptyWarned = true;
    this.emitAlert(
      'danger',
      '[Test] Đã xả cạn dầu Diesel (0 L) — Mở Bộ đàm VHF Kênh 16 để gọi tàu SAR-37!',
    );
  }

  public notifyRescueDispatch(message: string): void {
    this.emitAlert('info', message);
  }

  public emitSystemAlert(severity: GameAlertEvent['severity'], message: string): void {
    this.emitAlert(severity, message);
  }

  /** Computes effective per-kg price including freshness multiplier for a given species. */
  public getEffectiveUnitPrice(speciesId: FishSpeciesId): number {
    const quote = this.marketQuotes[speciesId];
    return Math.round(quote.currentPriceVnd * this.getFreshnessPriceMultiplier());
  }

  /** Effective hull repair cost per 1% damage (+15% per average ship upgrade level). */
  public getEffectiveRepairPricePerPct(): number {
    return Math.round(REPAIR_PRICE_PER_PCT * this.hullRepairCostMult);
  }

  /** Sells a single species quantity from the Fish Hold and credits net VND (after 4% dock/engine fee if total levels > 3). */
  public creditFishSale(
    speciesId: FishSpeciesId,
    soldKg: number,
    remainingHoldKg: number,
  ): FishSaleSettlement {
    if (soldKg <= 0) {
      return {
        grossRevenueVnd: 0,
        maintenanceFeeVnd: 0,
        maintenanceFeeRate: this.portMaintenanceFeeRate,
        netRevenueVnd: 0,
      };
    }
    const unitPrice = this.getEffectiveUnitPrice(speciesId);
    const grossRevenueVnd = Math.round(soldKg * unitPrice);
    const maintenanceFeeVnd =
      this.portMaintenanceFeeRate > 0 ? Math.round(grossRevenueVnd * this.portMaintenanceFeeRate) : 0;
    const netRevenueVnd = Math.max(0, grossRevenueVnd - maintenanceFeeVnd);

    this.moneyVnd += netRevenueVnd;
    if (remainingHoldKg <= 0) {
      this.freshnessPct = 100;
    }
    const feeNote =
      maintenanceFeeVnd > 0 ? ` (đã trừ phí bến bãi 4%: -${formatVndShort(maintenanceFeeVnd)})` : '';
    this.emitAlert(
      'success',
      `Đã bán ${soldKg.toLocaleString('vi-VN')} kg ${SPECIES_LABELS[speciesId]} thu về +${formatVndShort(netRevenueVnd)}${feeNote}!`,
    );
    return {
      grossRevenueVnd,
      maintenanceFeeVnd,
      maintenanceFeeRate: this.portMaintenanceFeeRate,
      netRevenueVnd,
    };
  }

  /** Sells the entire Fish Hold and credits net VND (after 4% dock/engine fee if total levels > 3). */
  public creditSellAllFish(soldBySpecies: Record<FishSpeciesId, number>): FishSaleSettlement {
    let totalKg = 0;
    let grossRevenueVnd = 0;
    for (const sp of SPECIES_ORDER) {
      const kg = soldBySpecies[sp];
      if (kg > 0) {
        totalKg += kg;
        grossRevenueVnd += Math.round(kg * this.getEffectiveUnitPrice(sp));
      }
    }
    if (totalKg <= 0) {
      return {
        grossRevenueVnd: 0,
        maintenanceFeeVnd: 0,
        maintenanceFeeRate: this.portMaintenanceFeeRate,
        netRevenueVnd: 0,
      };
    }

    const maintenanceFeeVnd =
      this.portMaintenanceFeeRate > 0 ? Math.round(grossRevenueVnd * this.portMaintenanceFeeRate) : 0;
    const netRevenueVnd = Math.max(0, grossRevenueVnd - maintenanceFeeVnd);

    this.moneyVnd += netRevenueVnd;
    this.freshnessPct = 100;
    const feeNote =
      maintenanceFeeVnd > 0 ? ` (phí bến bãi 4%: -${formatVndShort(maintenanceFeeVnd)})` : '';
    this.emitAlert(
      'success',
      `Chốt đơn toàn bộ ${totalKg.toLocaleString('vi-VN')} kg cá — Thực nhận +${formatVndShort(netRevenueVnd)}${feeNote}!`,
    );
    return {
      grossRevenueVnd,
      maintenanceFeeVnd,
      maintenanceFeeRate: this.portMaintenanceFeeRate,
      netRevenueVnd,
    };
  }

  public buyFuel(amountLiters: number | 'full'): boolean {
    this.lastSupplySpendCostVnd = 0;
    const missing = Math.max(0, this.maxFuelLiters - this.fuelLiters);
    if (missing < 0.05) return false;
    const targetLiters = amountLiters === 'full' ? missing : Math.min(missing, amountLiters);
    const cost = Math.round(targetLiters * FUEL_PRICE_PER_LITER);
    if (cost <= 0 || this.moneyVnd < cost) return false;

    this.moneyVnd -= cost;
    this.lastSupplySpendCostVnd = cost;
    this.fuelLiters = Math.min(this.maxFuelLiters, this.fuelLiters + targetLiters);
    if (this.fuelLiters / this.maxFuelLiters >= 0.28) {
      this.lowFuelWarned = false;
    }
    this.fuelEmptyWarned = false;
    this.emitAlert(
      'success',
      `Đã tiếp +${Math.round(targetLiters)} L dầu Diesel (-${formatVndShort(cost)}).`,
    );
    return true;
  }

  public buyIce(amountKg: number | 'full'): boolean {
    this.lastSupplySpendCostVnd = 0;
    const missing = Math.max(0, this.maxIceKg - this.iceKg);
    if (missing < 0.05) return false;
    const targetKg = amountKg === 'full' ? missing : Math.min(missing, amountKg);
    const cost = Math.round(targetKg * ICE_PRICE_PER_KG);
    if (cost <= 0 || this.moneyVnd < cost) return false;

    this.moneyVnd -= cost;
    this.lastSupplySpendCostVnd = cost;
    this.iceKg = Math.min(this.maxIceKg, this.iceKg + targetKg);
    if (this.iceKg / this.maxIceKg >= 0.28) {
      this.lowIceWarned = false;
    }
    if (this.iceKg > 10) {
      this.iceEmptyWarned = false;
    }
    this.emitAlert(
      'success',
      `Đã nạp +${Math.round(targetKg)} kg đá lạnh bảo quản (-${formatVndShort(cost)}).`,
    );
    return true;
  }

  public repairHullFull(): boolean {
    this.lastSupplySpendCostVnd = 0;
    const missingPct = Math.max(0, 100 - this.hullPct);
    if (missingPct < 0.5) return false;
    const cost = Math.round(missingPct * this.getEffectiveRepairPricePerPct());
    if (cost <= 0 || this.moneyVnd < cost) return false;

    this.moneyVnd -= cost;
    this.lastSupplySpendCostVnd = cost;
    this.hullPct = 100;
    this.lowHullWarned = false;
    this.emitAlert('success', `Đã sửa chữa thân tàu về 100% (-${formatVndShort(cost)}).`);
    return true;
  }

  public getLastSupplySpendCostVnd(): number {
    return this.lastSupplySpendCostVnd;
  }

  /** Credits a Daily Order reward in Offline mode with celebratory toast. */
  public creditBonusReward(amountVnd: number, label: string): void {
    const clean = Math.max(0, Math.round(amountVnd));
    if (clean <= 0) return;
    this.moneyVnd += clean;
    this.emitAlert('success', `🎁 Đã nhận thưởng "${label}": +${formatVndShort(clean)}!`);
  }

  /** Applies tank capacities, freshness efficiency & anti-inflation multipliers from UpgradeSystem. */
  public applyUpgrades(
    maxFuelLiters: number,
    maxIceKg: number,
    fuelBurnMult: number,
    iceMeltMult: number,
    freshnessDecayMult = 1.0,
    chilledFreshnessFloor = 82,
    hullRepairCostMult = 1.0,
    portMaintenanceFeeRate = 0,
    totalCoreUpgradeLevel = 3,
    averageShipLevel = 1.0,
  ): void {
    this.maxFuelLiters = Math.max(100, maxFuelLiters);
    this.maxIceKg = Math.max(100, maxIceKg);
    this.fuelBurnMult = THREE.MathUtils.clamp(fuelBurnMult, 0.4, 1.2);
    this.iceMeltMult = THREE.MathUtils.clamp(iceMeltMult, 0.3, 1.2);
    this.freshnessDecayMult = THREE.MathUtils.clamp(freshnessDecayMult, 0.3, 1.2);
    this.chilledFreshnessFloor = THREE.MathUtils.clamp(chilledFreshnessFloor, 80, 96);
    this.hullRepairCostMult = THREE.MathUtils.clamp(hullRepairCostMult, 1.0, 2.5);
    this.portMaintenanceFeeRate = THREE.MathUtils.clamp(portMaintenanceFeeRate, 0, 0.2);
    this.totalCoreUpgradeLevel = Math.max(3, Math.round(totalCoreUpgradeLevel));
    this.averageShipLevel = THREE.MathUtils.clamp(averageShipLevel, 1.0, 5.0);
    this.fuelLiters = Math.min(this.fuelLiters, this.maxFuelLiters);
    this.iceKg = Math.min(this.iceKg, this.maxIceKg);
  }

  /** Deducts upgrade cost from wallet and emits celebratory upgrade toast. */
  public spendForUpgrade(
    costVnd: number,
    categoryName: string,
    newLevel: number,
    maxLevel = 5,
  ): boolean {
    if (costVnd <= 0 || this.moneyVnd < costVnd) return false;
    this.moneyVnd -= costVnd;
    this.emitAlert(
      'success',
      `🔧 Đã nâng cấp ${categoryName} lên Cấp ${newLevel}/${maxLevel} (-${formatVndShort(costVnd)})!`,
    );
    return true;
  }

  /** Restores wallet, fuel, ice, hull, freshness & market quotes from SaveSystem. */
  public restoreFromSave(data: {
    money: number;
    fuel: number;
    ice: number;
    hullIntegrity: number;
    freshnessPct: number;
    market?: Record<FishSpeciesId, SpeciesMarketQuote>;
    timeOfDay: number;
  }): void {
    this.moneyVnd = Math.max(0, Math.round(data.money));
    this.fuelLiters = THREE.MathUtils.clamp(data.fuel, 0, this.maxFuelLiters);
    this.iceKg = THREE.MathUtils.clamp(data.ice, 0, this.maxIceKg);
    this.hullPct = THREE.MathUtils.clamp(data.hullIntegrity, 10, 100);
    this.freshnessPct = THREE.MathUtils.clamp(data.freshnessPct, 25, 100);
    if (data.market) {
      this.marketQuotes = {
        ca_com: { ...data.market.ca_com },
        ca_nuc: { ...data.market.ca_nuc },
        ca_trich: { ...data.market.ca_trich },
        ca_ngu: { ...data.market.ca_ngu },
      };
    }
    this.prevTimeOfDayHours = data.timeOfDay;
    this.lowFuelWarned = this.fuelLiters / this.maxFuelLiters < 0.25;
    this.fuelEmptyWarned = this.fuelLiters <= 0;
    this.lowIceWarned = this.iceKg / this.maxIceKg < 0.25;
    this.iceEmptyWarned = this.iceKg <= 0;
    this.lowHullWarned = this.hullPct < HULL_SLOWDOWN_THRESHOLD_PCT;
  }

  /** Resets all resources & money to fresh new-game defaults. */
  public resetToInitial(timeOfDayHours: number): void {
    this.moneyVnd = INITIAL_MONEY_VND;
    this.maxFuelLiters = DEFAULT_MAX_FUEL_LITERS;
    this.fuelLiters = DEFAULT_MAX_FUEL_LITERS;
    this.fuelBurnMult = 1.0;
    this.maxIceKg = DEFAULT_MAX_ICE_KG;
    this.iceKg = DEFAULT_MAX_ICE_KG;
    this.iceMeltMult = 1.0;
    this.freshnessDecayMult = 1.0;
    this.chilledFreshnessFloor = 82;
    this.freshnessPct = 100;
    this.hullPct = 100;
    this.hullRepairCostMult = 1.0;
    this.portMaintenanceFeeRate = 0;
    this.totalCoreUpgradeLevel = 3;
    this.averageShipLevel = 1.0;
    this.impactDamageCooldown = 0;
    this.secondsSinceMarketRefresh = 0;
    this.prevTimeOfDayHours = timeOfDayHours;
    this.marketQuotes = this.generateMarketQuotes(false);
    this.lowFuelWarned = false;
    this.fuelEmptyWarned = false;
    this.lowIceWarned = false;
    this.iceEmptyWarned = false;
    this.lowHullWarned = false;
    this.emitAlert('info', 'Đã khởi tạo lại hành trình đánh bắt mới từ đầu!');
  }

  /** Debug test helper for DebugHUD [+5tr đ (Test)] button. */
  public addTestMoney(amountVnd = 5_000_000): void {
    this.moneyVnd += amountVnd;
    this.emitAlert('info', `[Test] Đã cộng +${formatVndShort(amountVnd)} vào ví.`);
  }

  public getTelemetry(): EconomyTelemetry {
    return {
      moneyVnd: Math.round(this.moneyVnd),
      fuelLiters: this.fuelLiters,
      maxFuelLiters: this.maxFuelLiters,
      fuelOut: this.fuelLiters <= 0,
      iceKg: this.iceKg,
      maxIceKg: this.maxIceKg,
      freshnessPct: this.freshnessPct,
      freshnessPriceMultiplier: this.getFreshnessPriceMultiplier(),
      hullPct: this.hullPct,
      hullDamagedSlowdown: this.hullPct < HULL_SLOWDOWN_THRESHOLD_PCT,
      marketQuotes: {
        ca_com: { ...this.marketQuotes.ca_com },
        ca_nuc: { ...this.marketQuotes.ca_nuc },
        ca_trich: { ...this.marketQuotes.ca_trich },
        ca_ngu: { ...this.marketQuotes.ca_ngu },
      },
      fuelPricePerLiter: FUEL_PRICE_PER_LITER,
      icePricePerKg: ICE_PRICE_PER_KG,
      repairPricePerPct: this.getEffectiveRepairPricePerPct(),
      repairCostMultiplier: this.hullRepairCostMult,
      portMaintenanceFeeRate: this.portMaintenanceFeeRate,
      totalCoreUpgradeLevel: this.totalCoreUpgradeLevel,
      averageShipLevel: this.averageShipLevel,
      rescueFeeVnd: RESCUE_FEE_VND,
      lastAlert: this.lastAlert,
    };
  }
}
