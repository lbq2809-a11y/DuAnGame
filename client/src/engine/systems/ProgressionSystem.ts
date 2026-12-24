import type {
  CatchRecordHighlight,
  DailyOrderItem,
  DailyOrdersState,
  FishAlmanacData,
  FishSpeciesId,
  TripSummaryData,
} from '../../types/environment';

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

export interface AlmanacSpeciesMeta {
  speciesId: FishSpeciesId;
  name: string;
  avgPriceVnd: number;
  habitatHint: string;
  specimenRangeKg: readonly [number, number];
}

export const ALMANAC_SPECIES_META: Record<FishSpeciesId, AlmanacSpeciesMeta> = {
  ca_com: {
    speciesId: 'ca_com',
    name: 'Cá cơm',
    avgPriceVnd: 35_000,
    habitatHint: 'Sát Cửa biển Quỳnh Lập, dễ gom đèn ban đêm',
    specimenRangeKg: [0.06, 0.14],
  },
  ca_nuc: {
    speciesId: 'ca_nuc',
    name: 'Cá nục',
    avgPriceVnd: 55_000,
    habitatHint: 'Ngư trường tầm trung (150m–350m), đàn dày',
    specimenRangeKg: [0.35, 0.92],
  },
  ca_trich: {
    speciesId: 'ca_trich',
    name: 'Cá trích',
    avgPriceVnd: 42_000,
    habitatHint: 'Bơi nhanh tầng nước giữa, hay tụ đèn xanh',
    specimenRangeKg: [0.18, 0.45],
  },
  ca_ngu: {
    speciesId: 'ca_ngu',
    name: 'Cá ngừ con',
    avgPriceVnd: 115_000,
    habitatHint: 'Ngoài khơi xa & xuất hiện nhiều hơn khi mưa bão',
    specimenRangeKg: [2.6, 8.4],
  },
};

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function hashDateKey(dateKey: string): number {
  let h = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createDefaultAlmanac(): FishAlmanacData {
  const entries = {} as FishAlmanacData;
  for (const sp of SPECIES_ORDER) {
    entries[sp] = {
      speciesId: sp,
      discovered: false,
      totalCaughtKg: 0,
      bestHaulKg: 0,
      recordSpecimenKg: 0,
    };
  }
  return entries;
}

export function createDailyOrdersForDate(dateKey: string): DailyOrdersState {
  const h = hashDateKey(dateKey);
  const speciesPool: readonly { sp: FishSpeciesId; target: number; reward: number }[] = [
    { sp: 'ca_nuc', target: 200, reward: 1_200_000 },
    { sp: 'ca_com', target: 240, reward: 950_000 },
    { sp: 'ca_trich', target: 180, reward: 1_100_000 },
  ];
  const pick = speciesPool[h % speciesPool.length];
  const speciesName = ALMANAC_SPECIES_META[pick.sp].name;

  const orders: DailyOrderItem[] = [
    {
      id: `ord_species_${dateKey}_${pick.sp}`,
      kind: 'deliver_species',
      title: `Giao ${pick.target} kg ${speciesName}`,
      description: `Bán đủ ${pick.target} kg ${speciesName} tại Chợ cá Quỳnh Lập trong hôm nay.`,
      speciesId: pick.sp,
      target: pick.target,
      progress: 0,
      rewardVnd: pick.reward,
      completed: false,
      claimed: false,
    },
    {
      id: `ord_fresh_${dateKey}`,
      kind: 'fresh_delivery',
      title: 'Đưa về 1 chuyến độ tươi ≥ 85%',
      description: 'Bán một lô cá (≥ 50 kg) giữ độ tươi tối thiểu 85% bằng đá lạnh.',
      minFreshnessPct: 85,
      target: 1,
      progress: 0,
      rewardVnd: 1_000_000,
      completed: false,
      claimed: false,
    },
  ];

  return { dateKey, orders };
}

/**
 * Pure TypeScript Progression Manager (Zero React / Three.js dependencies):
 *   - Fish Almanac ("Sổ Tay Cá"): discovery flags, lifetime kg, heaviest single haul & specimen records
 *   - Port Daily Orders ("Đơn Hàng Hằng Ngày"): 2 rotating daily orders with VND rewards
 *   - Active Voyage Ledger: builds Trip Summary Modal metrics when the captain sells fish at Port
 */
export class ProgressionSystem {
  private almanac: FishAlmanacData = createDefaultAlmanac();
  private dailyOrders: DailyOrdersState = createDailyOrdersForDate(getLocalDateKey());

  // Current voyage ledger for Trip Summary Modal
  private tripSupplyCostVnd = 0;
  private tripNewSpecies = new Set<string>();
  private tripNewRecords: string[] = [];
  private tripSeq = 0;

  // Accumulates individual species sales within the same docking visit until hold empties
  private sessionSoldKg = 0;
  private sessionWeightedFreshness = 0;
  private sessionGrossRevenueVnd = 0;
  private sessionMarketDeltaVnd = 0;
  private sessionGoldenBonusVnd = 0;
  private sessionMaintenanceFeeVnd = 0;
  private sessionMaintenanceFeeRate = 0;
  private sessionSoldBySpecies: Record<FishSpeciesId, number> = {
    ca_com: 0,
    ca_nuc: 0,
    ca_trich: 0,
    ca_ngu: 0,
  };

  /** Ensures daily orders roll over cleanly if a new calendar date starts. */
  public ensureCurrentDateOrders(): void {
    const today = getLocalDateKey();
    if (this.dailyOrders.dateKey !== today) {
      this.dailyOrders = createDailyOrdersForDate(today);
    }
  }

  /**
   * Records a successful purse-seine haul into the Fish Almanac.
   * Golden School hauls roll heavily weighted trophy specimens for high personal record rates!
   */
  public recordHaul(
    bySpeciesKg: Record<FishSpeciesId, number>,
    goldenBySpeciesKg?: Record<FishSpeciesId, number>,
  ): CatchRecordHighlight[] {
    const highlights: CatchRecordHighlight[] = [];

    for (const sp of SPECIES_ORDER) {
      const kg = Math.max(0, Math.round(bySpeciesKg[sp] ?? 0));
      if (kg <= 0) continue;

      const entry = this.almanac[sp];
      const meta = ALMANAC_SPECIES_META[sp];
      const wasDiscovered = entry.discovered;
      const prevBest = entry.bestHaulKg;
      const hadGolden = (goldenBySpeciesKg?.[sp] ?? 0) > 0;

      entry.discovered = true;
      entry.totalCaughtKg += kg;

      // Estimate a realistic trophy specimen weight (Golden School hauls strongly favor record-breaking specimens!)
      const [minSp, maxSp] = meta.specimenRangeKg;
      const haulBonus = Math.min(1, kg / 350);
      const rawSpecimen = hadGolden
        ? minSp + (maxSp - minSp) * (0.85 + 0.32 * Math.random())
        : minSp + (maxSp - minSp) * (0.45 + 0.55 * Math.random() * (0.65 + 0.35 * haulBonus));
      const specimenKg = Number(rawSpecimen.toFixed(2));
      const brokeSpecimenRecord = specimenKg > entry.recordSpecimenKg;
      if (brokeSpecimenRecord) {
        entry.recordSpecimenKg = specimenKg;
      }

      if (!wasDiscovered) {
        entry.bestHaulKg = kg;
        highlights.push({
          speciesId: sp,
          speciesName: meta.name,
          haulKg: kg,
          specimenKg,
          isNewSpecies: true,
          isNewRecord: false,
        });
        this.tripNewSpecies.add(meta.name);
      } else if (kg > prevBest || (hadGolden && brokeSpecimenRecord)) {
        if (kg > prevBest) entry.bestHaulKg = kg;
        highlights.push({
          speciesId: sp,
          speciesName: meta.name,
          haulKg: kg,
          specimenKg,
          isNewSpecies: false,
          isNewRecord: true,
        });
        this.tripNewRecords.push(
          hadGolden
            ? `✨ ${meta.name} Hoàng Kim (${kg.toLocaleString('vi-VN')} kg)`
            : `${meta.name} (${kg.toLocaleString('vi-VN')} kg)`,
        );
      }
    }

    return highlights;
  }

  /** Records fuel, ice, or hull repair cost paid during this trip cycle for Trip Net Profit. */
  public recordSupplyCost(costVnd: number): void {
    if (!Number.isFinite(costVnd) || costVnd <= 0) return;
    this.tripSupplyCostVnd += Math.round(costVnd);
  }

  /**
   * Records fish sold at Quỳnh Lập Market, advances matching Daily Orders, and produces a
   * `TripSummaryData` payload whenever the hold is cleared (`remainingHoldKg <= 0` or `isSellAll`).
   */
  public recordFishSale(
    soldBySpecies: Record<FishSpeciesId, number>,
    grossRevenueVnd: number,
    freshnessPct: number,
    remainingHoldKg: number,
    isSellAll: boolean,
    maintenanceFeeVnd = 0,
    maintenanceFeeRate = 0,
    marketDeltaVnd = 0,
    goldenBonusVnd = 0,
  ): TripSummaryData | null {
    this.ensureCurrentDateOrders();

    let soldTotalKg = 0;
    for (const sp of SPECIES_ORDER) {
      const kg = Math.max(0, Math.round(soldBySpecies[sp] ?? 0));
      if (kg > 0) {
        soldTotalKg += kg;
        this.sessionSoldBySpecies[sp] += kg;
      }
    }
    if (soldTotalKg <= 0) return null;

    this.sessionSoldKg += soldTotalKg;
    this.sessionWeightedFreshness += soldTotalKg * freshnessPct;
    this.sessionGrossRevenueVnd += Math.max(0, Math.round(grossRevenueVnd));
    this.sessionMarketDeltaVnd += Math.round(marketDeltaVnd);
    this.sessionGoldenBonusVnd += Math.max(0, Math.round(goldenBonusVnd));
    this.sessionMaintenanceFeeVnd += Math.max(0, Math.round(maintenanceFeeVnd));
    this.sessionMaintenanceFeeRate = Math.max(this.sessionMaintenanceFeeRate, maintenanceFeeRate);

    // Advance Daily Orders progress
    for (const order of this.dailyOrders.orders) {
      if (order.claimed) continue;
      if (order.kind === 'deliver_species' && order.speciesId) {
        const spSold = Math.max(0, Math.round(soldBySpecies[order.speciesId] ?? 0));
        if (spSold > 0) {
          order.progress = Math.min(order.target, order.progress + spSold);
          if (order.progress >= order.target) {
            order.completed = true;
          }
        }
      } else if (order.kind === 'fresh_delivery') {
        const minFresh = order.minFreshnessPct ?? 85;
        if (soldTotalKg >= 50 && freshnessPct >= minFresh) {
          order.progress = Math.min(order.target, order.progress + 1);
          if (order.progress >= order.target) {
            order.completed = true;
          }
        }
      } else if (order.kind === 'total_sell_kg') {
        order.progress = Math.min(order.target, order.progress + soldTotalKg);
        if (order.progress >= order.target) {
          order.completed = true;
        }
      }
    }

    if (!isSellAll && remainingHoldKg > 0) {
      return null;
    }

    // Build Trip Summary snapshot & reset voyage ledger for next outing
    const avgFreshness =
      this.sessionSoldKg > 0 ? Math.round(this.sessionWeightedFreshness / this.sessionSoldKg) : 100;
    const summary: TripSummaryData = {
      id: ++this.tripSeq,
      totalSoldKg: this.sessionSoldKg,
      avgFreshnessPct: avgFreshness,
      grossRevenueVnd: this.sessionGrossRevenueVnd,
      marketDeltaVnd: this.sessionMarketDeltaVnd,
      goldenBonusVnd: this.sessionGoldenBonusVnd,
      portMaintenanceFeeVnd: this.sessionMaintenanceFeeVnd,
      portMaintenanceFeeRate: this.sessionMaintenanceFeeRate,
      supplyCostVnd: this.tripSupplyCostVnd,
      netProfitVnd:
        this.sessionGrossRevenueVnd - this.sessionMaintenanceFeeVnd - this.tripSupplyCostVnd,
      bySpeciesKg: { ...this.sessionSoldBySpecies },
      newSpeciesNames: Array.from(this.tripNewSpecies),
      newRecordLabels: this.tripNewRecords.slice(0, 4),
    };

    this.resetTripLedger();
    return summary;
  }

  private resetTripLedger(): void {
    this.tripSupplyCostVnd = 0;
    this.tripNewSpecies.clear();
    this.tripNewRecords = [];
    this.sessionSoldKg = 0;
    this.sessionWeightedFreshness = 0;
    this.sessionGrossRevenueVnd = 0;
    this.sessionMarketDeltaVnd = 0;
    this.sessionGoldenBonusVnd = 0;
    this.sessionMaintenanceFeeVnd = 0;
    this.sessionMaintenanceFeeRate = 0;
    this.sessionSoldBySpecies = { ca_com: 0, ca_nuc: 0, ca_trich: 0, ca_ngu: 0 };
  }

  /** Claims a completed Daily Order reward (used directly Offline; Online verified via Server API). */
  public claimDailyOrderLocal(orderId: string): {
    ok: boolean;
    rewardVnd: number;
    title: string;
  } {
    this.ensureCurrentDateOrders();
    const order = this.dailyOrders.orders.find((o) => o.id === orderId);
    if (!order || !order.completed || order.claimed) {
      return { ok: false, rewardVnd: 0, title: '' };
    }
    order.claimed = true;
    return { ok: true, rewardVnd: order.rewardVnd, title: order.title };
  }

  public getAlmanacSnapshot(): FishAlmanacData {
    return {
      ca_com: { ...this.almanac.ca_com },
      ca_nuc: { ...this.almanac.ca_nuc },
      ca_trich: { ...this.almanac.ca_trich },
      ca_ngu: { ...this.almanac.ca_ngu },
    };
  }

  public getDailyOrdersSnapshot(): DailyOrdersState {
    this.ensureCurrentDateOrders();
    return {
      dateKey: this.dailyOrders.dateKey,
      orders: this.dailyOrders.orders.map((o) => ({ ...o })),
    };
  }

  public restoreFromSave(almanac?: FishAlmanacData, dailyOrders?: DailyOrdersState): void {
    const freshAlmanac = createDefaultAlmanac();
    if (almanac) {
      for (const sp of SPECIES_ORDER) {
        const src = almanac[sp];
        if (src) {
          freshAlmanac[sp] = {
            speciesId: sp,
            discovered: Boolean(src.discovered),
            totalCaughtKg: Math.max(0, Math.round(src.totalCaughtKg || 0)),
            bestHaulKg: Math.max(0, Math.round(src.bestHaulKg || 0)),
            recordSpecimenKg: Math.max(0, Number((src.recordSpecimenKg || 0).toFixed(2))),
          };
        }
      }
    }
    this.almanac = freshAlmanac;

    const today = getLocalDateKey();
    if (dailyOrders && dailyOrders.dateKey === today && Array.isArray(dailyOrders.orders) && dailyOrders.orders.length > 0) {
      this.dailyOrders = {
        dateKey: today,
        orders: dailyOrders.orders.map((o) => ({ ...o })),
      };
    } else {
      this.dailyOrders = createDailyOrdersForDate(today);
    }

    this.resetTripLedger();
  }

  public reset(): void {
    this.almanac = createDefaultAlmanac();
    this.dailyOrders = createDailyOrdersForDate(getLocalDateKey());
    this.resetTripLedger();
  }
}
