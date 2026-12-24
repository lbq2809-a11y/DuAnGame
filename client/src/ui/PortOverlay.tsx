import { useEffect, useState } from 'react';
import type {
  DailyOrdersState,
  EconomyTelemetry,
  FishHoldState,
  FishSpeciesId,
  PlayerCareerStats,
  PriceTrend,
  SteelShipStatus,
  UpgradeCardSnapshot,
  UpgradeCategoryId,
} from '../types/environment';

interface PortOverlayProps {
  portName: string;
  hold: FishHoldState;
  economy: EconomyTelemetry;
  upgrades: UpgradeCardSnapshot[];
  steelShip: SteelShipStatus;
  stats: PlayerCareerStats;
  dailyOrders: DailyOrdersState;
  onUndock: () => void;
  onSellSpecies: (speciesId: FishSpeciesId) => void;
  onSellAllFish: () => void;
  onBuyFuel: (amount: number | 'full') => void;
  onBuyIce: (amount: number | 'full') => void;
  onRepairHull: () => void;
  onPurchaseUpgrade: (id: UpgradeCategoryId) => void;
  onPurchaseSteelShip: () => void;
  onClaimDailyOrder: (orderId: string) => void;
  onOpenAlmanac: () => void;
  onSaveNow: () => void;
  onResetProgress: () => void;
}

type PortTab = 'market' | 'supplies' | 'upgrades';

const SPECIES_LABELS: Record<FishSpeciesId, string> = {
  ca_com: 'Cá cơm',
  ca_nuc: 'Cá nục',
  ca_trich: 'Cá trích',
  ca_ngu: 'Cá ngừ con',
};

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

function formatSignedVnd(amount: number): string {
  const rounded = Math.round(amount);
  if (rounded === 0) return '0 đ';
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toLocaleString('vi-VN')} đ`;
}

function formatMmSs(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getTrendBadge(trend: PriceTrend, multiplier: number): { text: string; className: string } {
  const pct = Math.round((multiplier - 1) * 100);
  if (trend === 'high' || pct >= 8) {
    return {
      text: `+${pct}% ▲`,
      className:
        pct >= 30
          ? 'border-amber-300/75 bg-amber-500/25 text-amber-200'
          : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (trend === 'low' || pct <= -8) {
    return {
      text: `${pct}% ▼`,
      className: 'border-rose-400/40 bg-rose-500/15 text-rose-300',
    };
  }
  return {
    text: 'Ổn định —',
    className: 'border-slate-500/40 bg-slate-700/30 text-slate-300',
  };
}

function getFreshnessStatus(freshnessPct: number): { label: string; className: string } {
  if (freshnessPct >= 85) {
    return {
      label: freshnessPct >= 95 ? 'Tươi rói (+5%)' : 'Tươi tốt',
      className: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (freshnessPct >= 60) {
    return {
      label: 'Khá',
      className: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    label: 'Bắt đầu ươn',
    className: 'border-rose-400/40 bg-rose-500/15 text-rose-300',
  };
}

export function PortOverlay({
  portName,
  hold,
  economy,
  upgrades,
  steelShip,
  stats,
  dailyOrders,
  onUndock,
  onSellSpecies,
  onSellAllFish,
  onBuyFuel,
  onBuyIce,
  onRepairHull,
  onPurchaseUpgrade,
  onPurchaseSteelShip,
  onClaimDailyOrder,
  onOpenAlmanac,
  onSaveNow,
  onResetProgress,
}: PortOverlayProps) {
  const [activeTab, setActiveTab] = useState<PortTab>('market');
  const [showAuxUpgrades, setShowAuxUpgrades] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  const holdPct = Math.min(100, Math.round((hold.usedKg / hold.capacityKg) * 100));
  const fuelPct = Math.min(100, Math.round((economy.fuelLiters / economy.maxFuelLiters) * 100));
  const icePct = Math.min(100, Math.round((economy.iceKg / economy.maxIceKg) * 100));
  const hullPctRounded = Math.round(economy.hullPct);
  const freshnessRounded = Math.round(economy.freshnessPct);
  const freshnessBadge = getFreshnessStatus(economy.freshnessPct);

  // Market revenue calculation matching EconomyResourceSystem (base * marketMult * freshness + Golden x1.8)
  const speciesRows = SPECIES_ORDER.map((sp) => {
    const quote = economy.marketQuotes[sp];
    const kg = hold.bySpeciesKg[sp];
    const goldenKg = Math.min(kg, hold.goldenBySpeciesKg?.[sp] ?? 0);
    const baseUnitPrice = Math.round(quote.basePriceVnd * economy.freshnessPriceMultiplier);
    const effectiveUnitPrice = Math.round(quote.currentPriceVnd * economy.freshnessPriceMultiplier);
    const baseSubtotal = Math.round(kg * baseUnitPrice);
    const marketSubtotal = Math.round(kg * effectiveUnitPrice);
    const goldenBonus = Math.round(goldenKg * effectiveUnitPrice * 0.8);
    const subtotal = marketSubtotal + goldenBonus;
    return {
      speciesId: sp,
      label: SPECIES_LABELS[sp],
      quote,
      kg,
      goldenKg,
      effectiveUnitPrice,
      marketDelta: marketSubtotal - baseSubtotal,
      goldenBonus,
      subtotal,
    };
  });
  const totalSellAllGrossVnd = speciesRows.reduce((acc, r) => acc + r.subtotal, 0);
  const totalMarketDeltaVnd = speciesRows.reduce((acc, r) => acc + r.marketDelta, 0);
  const totalGoldenBonusVnd = speciesRows.reduce((acc, r) => acc + r.goldenBonus, 0);
  const sellAllMaintenanceFeeVnd =
    economy.portMaintenanceFeeRate > 0
      ? Math.round(totalSellAllGrossVnd * economy.portMaintenanceFeeRate)
      : 0;
  const totalSellAllNetVnd = Math.max(0, totalSellAllGrossVnd - sellAllMaintenanceFeeVnd);

  const coreUpgrades = upgrades.filter((u) => u.isCore);
  const auxUpgrades = upgrades.filter((u) => !u.isCore);
  const repairSurchargePct = Math.round(Math.max(0, economy.repairCostMultiplier - 1) * 100);

  // Resupply & Repair exact cost calculations
  const missingFuel = Math.max(0, economy.maxFuelLiters - economy.fuelLiters);
  const fuel50Liters = Math.min(50, missingFuel);
  const fuel50Cost = Math.round(fuel50Liters * economy.fuelPricePerLiter);
  const fuelFullCost = Math.round(missingFuel * economy.fuelPricePerLiter);

  const missingIce = Math.max(0, economy.maxIceKg - economy.iceKg);
  const ice100Kg = Math.min(100, missingIce);
  const ice100Cost = Math.round(ice100Kg * economy.icePricePerKg);
  const iceFullCost = Math.round(missingIce * economy.icePricePerKg);

  const missingHullPct = Math.max(0, 100 - economy.hullPct);
  const repairFullCost = Math.round(missingHullPct * economy.repairPricePerPct);

  return (
    <div className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm">
      <div
        className={`flex max-h-[85dvh] w-[92vw] flex-col overflow-hidden rounded-2xl border border-sky-400/30 bg-slate-950/95 text-slate-100 shadow-2xl ${
          activeTab === 'upgrades' ? 'max-w-lg' : 'max-w-lg md:max-w-2xl'
        }`}
      >
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-sky-950/45 px-3 py-2 md:px-5 md:py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] font-semibold tracking-wider text-sky-300 uppercase md:text-[11px]">
              <span>⚓ Đã cập bến</span>
              <span className="hidden text-white/25 sm:inline">·</span>
              <span className="hidden font-mono text-[10px] font-normal tracking-normal text-slate-300 normal-case tabular-nums sm:inline">
                {stats.totalHauls} mẻ · {stats.totalFishCaughtKg.toLocaleString('vi-VN')} kg cá ·
                Doanh thu {formatVnd(stats.totalMoneyEarnedVnd)}
              </span>
            </div>
            <h2 className="truncate text-sm font-bold text-white md:text-lg">{portName}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenAlmanac}
              className="cursor-pointer rounded-lg border border-teal-400/40 bg-teal-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-teal-200 transition hover:bg-teal-500/30 hover:text-white md:text-xs"
            >
              📖 <span className="hidden sm:inline">Sổ cá</span>
            </button>
            <button
              type="button"
              onClick={onUndock}
              className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-100 transition hover:border-sky-400/60 hover:bg-sky-500/25 hover:text-white md:px-3 md:text-xs"
            >
              ✕ Rời cảng <span className="hidden sm:inline">[E]</span>
            </button>
          </div>
        </div>

        {/* Compact Summary Strip: Money, Hold, Fuel, Ice, Hull */}
        <div className="grid shrink-0 grid-cols-3 gap-1 border-b border-white/10 bg-slate-900/80 px-2.5 py-1.5 text-[10px] sm:grid-cols-5 sm:gap-2 sm:px-5 sm:py-2 sm:text-[11px]">
          <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-2 py-1 sm:px-2.5 sm:py-1.5">
            <div className="text-[9px] text-amber-200/80 sm:text-[10px]">Tiền hiện có</div>
            <div className="truncate font-mono text-[11px] font-bold text-amber-300 tabular-nums sm:text-xs">
              {formatVnd(economy.moneyVnd)}
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 sm:px-2.5 sm:py-1.5">
            <div className="text-[9px] text-slate-400 sm:text-[10px]">Hầm cá</div>
            <div className="truncate font-mono text-[11px] font-bold text-teal-300 tabular-nums sm:text-xs">
              {hold.usedKg.toLocaleString('vi-VN')}/{hold.capacityKg.toLocaleString('vi-VN')}kg
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 sm:px-2.5 sm:py-1.5">
            <div className="text-[9px] text-slate-400 sm:text-[10px]">Dầu Diesel</div>
            <div
              className={`truncate font-mono text-[11px] font-bold tabular-nums sm:text-xs ${
                fuelPct < 20 ? 'text-rose-400' : fuelPct < 40 ? 'text-amber-300' : 'text-sky-300'
              }`}
            >
              {Math.round(economy.fuelLiters)}/{economy.maxFuelLiters}L
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 sm:px-2.5 sm:py-1.5">
            <div className="text-[9px] text-slate-400 sm:text-[10px]">Đá lạnh</div>
            <div
              className={`truncate font-mono text-[11px] font-bold tabular-nums sm:text-xs ${
                icePct < 15 ? 'text-rose-400' : 'text-cyan-300'
              }`}
            >
              {Math.round(economy.iceKg)}/{economy.maxIceKg}kg
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 sm:px-2.5 sm:py-1.5">
            <div className="text-[9px] text-slate-400 sm:text-[10px]">Độ bền vỏ</div>
            <div
              className={`font-mono text-[11px] font-bold tabular-nums sm:text-xs ${
                hullPctRounded < 35
                  ? 'text-rose-400'
                  : hullPctRounded < 70
                    ? 'text-amber-300'
                    : 'text-emerald-300'
              }`}
            >
              {hullPctRounded}%
            </div>
          </div>
        </div>

        {/* 3 Stage-3 Tabs */}
        <div className="grid shrink-0 grid-cols-3 border-b border-white/10 bg-slate-900/60 text-[11px] font-semibold md:text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('market')}
            className={`cursor-pointer border-b-2 py-2 transition md:py-2.5 ${
              activeTab === 'market'
                ? 'border-sky-400 bg-sky-500/10 text-sky-200'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Chợ bán cá
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('supplies')}
            className={`cursor-pointer border-b-2 py-2 transition md:py-2.5 ${
              activeTab === 'supplies'
                ? 'border-amber-400 bg-amber-500/10 text-amber-200'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Tiếp tế &amp; Sửa
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('upgrades')}
            className={`cursor-pointer border-b-2 py-2 transition md:py-2.5 ${
              activeTab === 'upgrades'
                ? 'border-emerald-400 bg-emerald-500/10 text-emerald-200'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            🔧 Xưởng Tàu
          </button>
        </div>

        {/* Tab Content (smooth vertical scroll on small mobile viewports) */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3.5 sm:p-5">
          {activeTab === 'market' && (
            <div className="space-y-3.5">
              {/* 2-Phase Dynamic Market Surge Banner & Countdown */}
              {economy.marketEvent.phase === 'ANNOUNCED' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/50 bg-amber-950/35 px-3 py-2 text-[11px]">
                  <span className="font-semibold text-amber-200">
                    📢 Sắp sốt giá: Thương lái chuẩn bị gom mạnh{' '}
                    <strong className="text-white">{economy.marketEvent.surgeSpeciesName}</strong>{' '}
                    (+{economy.marketEvent.surgeBonusPct}%)!
                  </span>
                  <span className="rounded bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-300 tabular-nums">
                    ⏱ {formatMmSs(economy.marketEvent.remainingSeconds)}
                  </span>
                </div>
              )}
              {economy.marketEvent.phase === 'SURGE' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/55 bg-emerald-950/35 px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                    <span className="text-emerald-200">🔥 Đang sốt giá:</span>
                    <span className="rounded bg-amber-500/25 px-1.5 py-0.5 text-amber-200">
                      {economy.marketEvent.surgeSpeciesName} +{economy.marketEvent.surgeBonusPct}%
                    </span>
                    {economy.marketEvent.glutSpeciesName && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-200">
                        Dư nguồn: {economy.marketEvent.glutSpeciesName} -
                        {economy.marketEvent.glutDiscountPct}%
                      </span>
                    )}
                  </div>
                  <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-xs font-bold text-emerald-200 tabular-nums">
                    ⏱ {formatMmSs(economy.marketEvent.remainingSeconds)}
                  </span>
                </div>
              )}

              {/* Daily Orders Strip (2 rotating short port orders with claimable VND rewards) */}
              {dailyOrders.orders.length > 0 && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-950/20 p-2.5 sm:p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold tracking-wide text-amber-300 uppercase">
                      📋 Đơn Hàng Hằng Ngày ({dailyOrders.dateKey})
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Hoàn thành tại chợ cá để nhận thưởng
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {dailyOrders.orders.map((ord) => {
                      const pct = Math.min(100, Math.round((ord.progress / Math.max(1, ord.target)) * 100));
                      return (
                        <div
                          key={ord.id}
                          className="flex flex-col justify-between gap-1.5 rounded-lg border border-white/10 bg-slate-950/75 p-2.5 text-[11px]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-bold text-white">{ord.title}</div>
                              <div className="text-[10px] text-slate-400">
                                Tiến độ:{' '}
                                <span className="font-mono font-semibold text-sky-300 tabular-nums">
                                  {ord.progress}/{ord.target}
                                  {ord.kind === 'deliver_species' || ord.kind === 'total_sell_kg'
                                    ? ' kg'
                                    : ' chuyến'}
                                </span>
                              </div>
                            </div>
                            <span className="shrink-0 rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300 tabular-nums">
                              +{formatVnd(ord.rewardVnd)}
                            </span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                            <div
                              style={{ width: `${pct}%` }}
                              className={`h-full rounded-full transition-[width] ${
                                ord.claimed
                                  ? 'bg-emerald-500'
                                  : ord.completed
                                    ? 'bg-amber-400'
                                    : 'bg-sky-400'
                              }`}
                            />
                          </div>
                          {ord.claimed ? (
                            <div className="text-right text-[10px] font-semibold text-emerald-300">
                              ✓ Đã nhận thưởng
                            </div>
                          ) : ord.completed ? (
                            <button
                              type="button"
                              onClick={() => onClaimDailyOrder(ord.id)}
                              className="w-full cursor-pointer rounded-md border border-amber-300 bg-amber-400/90 py-1 text-[11px] font-black text-slate-950 shadow transition hover:bg-amber-300"
                            >
                              🎁 Nhận thưởng +{formatVnd(ord.rewardVnd)}
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Freshness & Hold Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-slate-900/70 px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-300">Độ tươi hầm cá:</span>
                  <span className="font-mono font-bold text-white tabular-nums">
                    {hold.usedKg > 0 ? `${freshnessRounded}%` : '—'}
                  </span>
                  {hold.usedKg > 0 && (
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${freshnessBadge.className}`}
                    >
                      {freshnessBadge.label}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>Hệ số giá:</span>
                  <span className="font-mono font-bold text-sky-300 tabular-nums">
                    {Math.round(economy.freshnessPriceMultiplier * 100)}%
                  </span>
                  <span className="text-white/20">·</span>
                  <span>Đầy hầm {holdPct}%</span>
                </div>
              </div>

              {/* Market Table */}
              <div className="overflow-hidden rounded-xl border border-white/10 bg-slate-900/60">
                <div className="grid grid-cols-12 border-b border-white/10 bg-slate-900/90 px-3.5 py-2 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                  <div className="col-span-3">Loài cá</div>
                  <div className="col-span-3">Giá chợ hôm nay</div>
                  <div className="col-span-2 text-right">Trong hầm</div>
                  <div className="col-span-2 text-right">Thành tiền</div>
                  <div className="col-span-2 text-right">Bán lẻ</div>
                </div>

                <div className="divide-y divide-white/10">
                  {speciesRows.map((row) => {
                    const trend = getTrendBadge(row.quote.trend, row.quote.multiplier);
                    const hasFish = row.kg > 0;
                    return (
                      <div
                        key={row.speciesId}
                        className="grid grid-cols-12 items-center px-3.5 py-2.5 text-xs"
                      >
                        <div className="col-span-3">
                          <div className="font-semibold text-white">{row.label}</div>
                          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                            Thực nhận: {formatVnd(row.effectiveUnitPrice)}/kg
                          </div>
                          {row.goldenKg > 0 && (
                            <div className="mt-0.5 inline-block rounded border border-amber-300/60 bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] font-bold text-amber-200">
                              ✨ {row.goldenKg}kg Hoàng Kim ×1.8
                            </div>
                          )}
                        </div>

                        <div className="col-span-3 flex flex-col items-start gap-0.5">
                          <span className="font-mono font-semibold text-sky-200 tabular-nums">
                            {formatVnd(row.quote.currentPriceVnd)}/kg
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${trend.className}`}
                          >
                            {trend.text}
                          </span>
                        </div>

                        <div className="col-span-2 text-right font-mono font-semibold text-slate-100 tabular-nums">
                          {row.kg.toLocaleString('vi-VN')} kg
                        </div>

                        <div className="col-span-2 text-right font-mono font-bold text-amber-300 tabular-nums">
                          {hasFish ? formatVnd(row.subtotal) : '—'}
                        </div>

                        <div className="col-span-2 text-right">
                          <button
                            type="button"
                            disabled={!hasFish}
                            onClick={() => onSellSpecies(row.speciesId)}
                            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                              hasFish
                                ? 'cursor-pointer border-sky-400/50 bg-sky-500/20 text-sky-100 hover:bg-sky-500/40'
                                : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                            }`}
                          >
                            Bán
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Port Maintenance Fee, Market Surge Delta & Sell All CTA */}
              <div className="flex flex-col gap-2 rounded-xl border border-white/10 bg-slate-900/65 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5 text-[11px]">
                  {hold.usedKg > 0 && (
                    <div className="text-slate-300">
                      Chênh lệch giá thị trường:{' '}
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          totalMarketDeltaVnd > 0
                            ? 'text-emerald-300'
                            : totalMarketDeltaVnd < 0
                              ? 'text-rose-300'
                              : 'text-slate-400'
                        }`}
                      >
                        {formatSignedVnd(totalMarketDeltaVnd)}
                      </span>
                    </div>
                  )}
                  {totalGoldenBonusVnd > 0 && (
                    <div className="text-amber-200">
                      ✨ Thưởng Luồng Cá Hoàng Kim (×1.8):{' '}
                      <span className="font-mono font-bold text-amber-300 tabular-nums">
                        +{formatVnd(totalGoldenBonusVnd)}
                      </span>
                    </div>
                  )}
                  <div className="text-slate-300">
                    Phí bến bãi &amp; bảo dưỡng máy:{' '}
                    {economy.portMaintenanceFeeRate > 0 ? (
                      <span className="font-mono font-semibold text-amber-300 tabular-nums">
                        4%{hold.usedKg > 0 ? ` (-${formatVnd(sellAllMaintenanceFeeVnd)})` : ''}
                      </span>
                    ) : (
                      <span className="font-semibold text-emerald-300">
                        Miễn phí 0 đ (Tân thủ Cấp 1)
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Giá bán = Giá cơ bản × Hệ số thị trường × Độ tươi cá.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={hold.usedKg <= 0}
                  onClick={onSellAllFish}
                  className={`shrink-0 rounded-xl border px-4 py-2 text-xs font-bold transition ${
                    hold.usedKg > 0
                      ? 'cursor-pointer border-emerald-300/80 bg-emerald-500/85 text-slate-950 shadow-lg shadow-emerald-500/25 hover:bg-emerald-400'
                      : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                  }`}
                >
                  {hold.usedKg > 0
                    ? `Bán toàn bộ (+${formatVnd(totalSellAllNetVnd)})`
                    : 'Hầm cá đang trống'}
                </button>
              </div>
            </div>
          )}

          {activeTab === 'supplies' && (
            <div className="space-y-3">
              {/* 1. Diesel Fuel Station */}
              <div className="rounded-xl border border-white/10 bg-slate-900/70 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold text-sky-200">⛽ Trạm dầu Diesel</div>
                    <div className="text-[11px] text-slate-400">
                      Đơn giá:{' '}
                      <span className="font-mono text-slate-200">
                        {formatVnd(economy.fuelPricePerLiter)} / L
                      </span>
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs font-bold text-white tabular-nums">
                    {Math.round(economy.fuelLiters)} / {economy.maxFuelLiters} L ({fuelPct}%)
                  </div>
                </div>
                <div className="mb-3 h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${fuelPct}%` }}
                    className={`h-full rounded-full transition-[width] ${
                      fuelPct < 15
                        ? 'bg-rose-500'
                        : fuelPct < 30
                          ? 'bg-amber-400'
                          : 'bg-sky-400'
                    }`}
                  />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={missingFuel < 0.5 || economy.moneyVnd < fuel50Cost}
                    onClick={() => onBuyFuel(50)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      missingFuel >= 0.5 && economy.moneyVnd >= fuel50Cost
                        ? 'cursor-pointer border-sky-400/50 bg-sky-500/20 text-sky-100 hover:bg-sky-500/35'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    +{Math.round(fuel50Liters)} L ({formatVnd(fuel50Cost)})
                  </button>
                  <button
                    type="button"
                    disabled={missingFuel < 0.5 || economy.moneyVnd < fuelFullCost}
                    onClick={() => onBuyFuel('full')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                      missingFuel >= 0.5 && economy.moneyVnd >= fuelFullCost
                        ? 'cursor-pointer border-sky-300 bg-sky-500/80 text-slate-950 hover:bg-sky-400'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    {missingFuel < 0.5
                      ? 'Đã đầy bình'
                      : `Đổ đầy bình (${formatVnd(fuelFullCost)})`}
                  </button>
                </div>
              </div>

              {/* 2. Ice Cold Storage */}
              <div className="rounded-xl border border-white/10 bg-slate-900/70 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold text-cyan-200">🧊 Kho đá lạnh bảo quản</div>
                    <div className="text-[11px] text-slate-400">
                      Đơn giá:{' '}
                      <span className="font-mono text-slate-200">
                        {formatVnd(economy.icePricePerKg)} / kg
                      </span>{' '}
                      · Giữ độ tươi cá đạt 90%–100%
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs font-bold text-white tabular-nums">
                    {Math.round(economy.iceKg)} / {economy.maxIceKg} kg ({icePct}%)
                  </div>
                </div>
                <div className="mb-3 h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${icePct}%` }}
                    className={`h-full rounded-full transition-[width] ${
                      icePct < 15 ? 'bg-rose-400' : 'bg-cyan-400'
                    }`}
                  />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={missingIce < 0.5 || economy.moneyVnd < ice100Cost}
                    onClick={() => onBuyIce(100)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      missingIce >= 0.5 && economy.moneyVnd >= ice100Cost
                        ? 'cursor-pointer border-cyan-400/50 bg-cyan-500/20 text-cyan-100 hover:bg-cyan-500/35'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    +{Math.round(ice100Kg)} kg ({formatVnd(ice100Cost)})
                  </button>
                  <button
                    type="button"
                    disabled={missingIce < 0.5 || economy.moneyVnd < iceFullCost}
                    onClick={() => onBuyIce('full')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                      missingIce >= 0.5 && economy.moneyVnd >= iceFullCost
                        ? 'cursor-pointer border-cyan-300 bg-cyan-500/80 text-slate-950 hover:bg-cyan-400'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    {missingIce < 0.5
                      ? 'Đã đầy hầm đá'
                      : `Nạp đầy đá (${formatVnd(iceFullCost)})`}
                  </button>
                </div>
              </div>

              {/* 3. Hull Repair Workshop */}
              <div className="rounded-xl border border-white/10 bg-slate-900/70 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold text-amber-200">🔧 Xưởng sửa chữa thân tàu</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span>Chi phí:</span>
                      <span className="font-mono text-slate-200">
                        {formatVnd(economy.repairPricePerPct)} / 1% hư hại
                      </span>
                      {repairSurchargePct > 0 && (
                        <span className="rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                          +{repairSurchargePct}% cấp tàu TB {economy.averageShipLevel.toFixed(1)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div
                    className={`text-right font-mono text-xs font-bold tabular-nums ${
                      hullPctRounded < 35
                        ? 'text-rose-400'
                        : hullPctRounded < 75
                          ? 'text-amber-300'
                          : 'text-emerald-300'
                    }`}
                  >
                    Độ bền: {hullPctRounded}% ({Math.round((economy.hullPct / 100) * economy.hullMaxDurability)}/{economy.hullMaxDurability})
                  </div>
                </div>
                <div className="mb-3 h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${hullPctRounded}%` }}
                    className={`h-full rounded-full transition-[width] ${
                      hullPctRounded < 35
                        ? 'bg-rose-500'
                        : hullPctRounded < 70
                          ? 'bg-amber-400'
                          : 'bg-emerald-400'
                    }`}
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={missingHullPct < 0.5 || economy.moneyVnd < repairFullCost}
                    onClick={onRepairHull}
                    className={`rounded-lg border px-3.5 py-1.5 text-xs font-bold transition ${
                      missingHullPct >= 0.5 && economy.moneyVnd >= repairFullCost
                        ? 'cursor-pointer border-amber-300 bg-amber-500/85 text-slate-950 hover:bg-amber-400'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    {missingHullPct < 0.5
                      ? 'Thân tàu nguyên vẹn 100%'
                      : `Sửa chữa toàn bộ về 100% (${formatVnd(repairFullCost)})`}
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'upgrades' && (
            <div className="space-y-3">
              {/* Featured Tier 2 Vessel Commissioning Card: Tàu Vỏ Thép Quỳnh Lập (Đời 2) */}
              <div
                className={`rounded-2xl border p-3.5 shadow-lg ${
                  steelShip.isOwned
                    ? 'border-amber-300/60 bg-gradient-to-br from-amber-950/45 via-sky-950/55 to-slate-900/90'
                    : 'border-sky-400/50 bg-gradient-to-br from-sky-950/55 via-slate-900/90 to-slate-950'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-black text-white">
                        🚢 Đóng Mới: Tàu Vỏ Thép Quỳnh Lập (Đời 2)
                      </span>
                      {steelShip.isOwned && (
                        <span className="rounded-full border border-amber-300/75 bg-amber-400/20 px-2 py-0.5 text-[10px] font-black text-amber-200">
                          ⭐ Vỏ Thép · Đang vận hành
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-snug text-slate-300">
                      Tàu vỏ thép đánh bắt xa bờ 20,5m · Cabin 2 tầng xanh hải quân/trắng, giàn đèn pha cao &amp; tời thủy lực cỡ lớn.
                    </p>
                  </div>
                  {!steelShip.isOwned && (
                    <div className="shrink-0">
                      <button
                        type="button"
                        disabled={!steelShip.isEligible || economy.moneyVnd < steelShip.costVnd}
                        onClick={onPurchaseSteelShip}
                        className={`rounded-xl border px-3 py-2 text-xs font-black tabular-nums transition ${
                          steelShip.isEligible && economy.moneyVnd >= steelShip.costVnd
                            ? 'cursor-pointer border-amber-300 bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 shadow-lg shadow-amber-500/25 hover:brightness-110'
                            : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                        }`}
                      >
                        Đóng tàu · {formatVnd(steelShip.costVnd)}
                      </button>
                    </div>
                  )}
                </div>

                {/* Clear Tier 2 Power & Physics Benefits */}
                <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px] sm:grid-cols-4">
                  <div className="rounded-lg border border-sky-400/25 bg-slate-950/65 px-2 py-1 text-center">
                    <div className="text-slate-400">Hầm cá</div>
                    <div className="font-mono font-bold text-teal-300">+3.000 kg</div>
                  </div>
                  <div className="rounded-lg border border-sky-400/25 bg-slate-950/65 px-2 py-1 text-center">
                    <div className="text-slate-400">Tốc độ</div>
                    <div className="font-mono font-bold text-emerald-300">+15%</div>
                  </div>
                  <div className="rounded-lg border border-sky-400/25 bg-slate-950/65 px-2 py-1 text-center">
                    <div className="text-slate-400">Đầm sóng</div>
                    <div className="font-mono font-bold text-sky-300">-45% lắc</div>
                  </div>
                  <div className="rounded-lg border border-amber-400/25 bg-slate-950/65 px-2 py-1 text-center">
                    <div className="text-slate-400">Danh hiệu</div>
                    <div className="font-bold text-amber-300">⭐ Vỏ Thép</div>
                  </div>
                </div>

                {!steelShip.isOwned && (
                  <div
                    className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[10px] font-semibold ${
                      steelShip.isEligible
                        ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                        : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    <span>
                      {steelShip.isEligible
                        ? '✅ Đủ điều kiện đóng mới Tàu Vỏ Thép!'
                        : `🔒 Điều kiện: Nâng ít nhất ${steelShip.requiredCoreCount}/5 chỉ số lên từ Cấp ${steelShip.requiredMinLevel}+`}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">
                      {steelShip.qualifiedCoreCount}/{steelShip.requiredCoreCount}
                    </span>
                  </div>
                )}
              </div>

              {/* Compact Shipyard Fleet Economy Strip */}
              <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-950/20 px-2.5 py-2 text-center text-[10px]">
                <div>
                  <div className="text-slate-400">Cấp tàu TB</div>
                  <div className="font-mono text-xs font-bold text-emerald-300 tabular-nums">
                    {economy.averageShipLevel.toFixed(1)} / 5.0
                  </div>
                </div>
                <div className="border-x border-white/10">
                  <div className="text-slate-400">Hệ số sửa vỏ</div>
                  <div
                    className={`font-mono text-xs font-bold tabular-nums ${
                      repairSurchargePct > 0 ? 'text-amber-300' : 'text-slate-200'
                    }`}
                  >
                    {repairSurchargePct > 0 ? `+${repairSurchargePct}%` : 'Chuẩn (0%)'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Phí bến bãi</div>
                  <div
                    className={`font-mono text-xs font-bold tabular-nums ${
                      economy.portMaintenanceFeeRate > 0 ? 'text-amber-300' : 'text-emerald-300'
                    }`}
                  >
                    {economy.portMaintenanceFeeRate > 0 ? '4% bán cá' : 'Miễn phí'}
                  </div>
                </div>
              </div>

              {/* 3 Core Shipyard Upgrades (Lv 1 -> Lv 5) */}
              <div className="space-y-2.5">
                {coreUpgrades.map((u) => {
                  const canAfford =
                    !u.isMaxed && u.nextCostVnd !== null && economy.moneyVnd >= u.nextCostVnd;
                  const segments = Array.from({ length: u.maxLevel }, (_, idx) => idx + 1);

                  return (
                    <div
                      key={u.id}
                      className="rounded-xl border border-white/15 bg-slate-900/80 p-3 transition hover:border-emerald-400/35"
                    >
                      <div className="flex flex-col gap-2.5">
                        {/* Top row: Name + 1-5 level bar + Upgrade CTA */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-white">
                                {u.icon} {u.name}
                              </span>
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                                Cấp {u.level}/{u.maxLevel}
                              </span>
                            </div>
                            {/* 5-segment progress meter */}
                            <div className="flex items-center gap-1">
                              {segments.map((seg) => (
                                <span
                                  key={seg}
                                  className={`h-1.5 flex-1 max-w-[34px] rounded-full transition-colors ${
                                    seg <= u.level ? 'bg-emerald-400' : 'bg-slate-700/90'
                                  }`}
                                />
                              ))}
                            </div>
                          </div>

                          <div className="shrink-0">
                            {u.isMaxed ? (
                              <span className="inline-block rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-2.5 py-1.5 text-[11px] font-bold text-emerald-300">
                                ✓ TỐI ĐA
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={!canAfford}
                                onClick={() => onPurchaseUpgrade(u.id)}
                                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold tabular-nums transition ${
                                  canAfford
                                    ? 'cursor-pointer border-emerald-300/80 bg-emerald-500/90 text-slate-950 shadow-md shadow-emerald-500/20 hover:bg-emerald-400'
                                    : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                                }`}
                              >
                                Nâng cấp · {formatVnd(u.nextCostVnd ?? 0)}
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="text-[11px] leading-snug text-slate-400">{u.subtitle}</div>

                        {/* Before -> After Live Stats */}
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/10 bg-slate-950/75 px-2.5 py-1.5 font-mono text-[11px] tabular-nums">
                          <span className="text-sky-200">{u.currentStatsText}</span>
                          {u.nextStatsText && (
                            <>
                              <span className="font-bold text-amber-300">→</span>
                              <span className="font-semibold text-emerald-300">
                                {u.nextStatsText}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Milestone Unlocks (e.g. Radar Lv 3 Gold High-Value & Lv 5 Deep Offshore) */}
                        {u.milestoneHints.length > 0 && (
                          <div className="space-y-1 pt-0.5">
                            {u.milestoneHints.map((m) => (
                              <div
                                key={m.level}
                                className={`flex items-start gap-1.5 rounded-md border px-2 py-1 text-[10px] leading-snug ${
                                  m.unlocked
                                    ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                                    : 'border-amber-400/20 bg-amber-500/5 text-amber-200/85'
                                }`}
                              >
                                <span className="shrink-0">{m.unlocked ? '✅' : '🔒'}</span>
                                <span>{m.text}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Collapsible Auxiliary Fishing Gear (High-Pressure Lights) for full backward compatibility */}
              {auxUpgrades.length > 0 && (
                <div className="border-t border-white/10 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAuxUpgrades((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-white/10 bg-slate-900/60 px-3 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:border-white/20 hover:text-white"
                  >
                    <span>💡 Thiết bị đánh bắt phụ trợ (Giàn đèn Cao áp)</span>
                    <span>{showAuxUpgrades ? '▲' : '▼'}</span>
                  </button>

                  {showAuxUpgrades && (
                    <div className="mt-2 space-y-2">
                      {auxUpgrades.map((u) => {
                        const canAfford =
                          !u.isMaxed && u.nextCostVnd !== null && economy.moneyVnd >= u.nextCostVnd;
                        const segments = Array.from({ length: u.maxLevel }, (_, idx) => idx + 1);
                        return (
                          <div
                            key={u.id}
                            className="rounded-xl border border-white/10 bg-slate-900/70 p-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-white">
                                    {u.icon} {u.name}
                                  </span>
                                  <span className="font-mono text-[10px] font-semibold text-sky-300">
                                    Cấp {u.level}/{u.maxLevel}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    {segments.map((seg) => (
                                      <span
                                        key={seg}
                                        className={`h-1 w-3.5 rounded-full ${
                                          seg <= u.level ? 'bg-sky-400' : 'bg-slate-700'
                                        }`}
                                      />
                                    ))}
                                  </div>
                                </div>
                                <div className="font-mono text-[10px] text-slate-300 tabular-nums">
                                  <span>{u.currentStatsText}</span>
                                  {u.nextStatsText && (
                                    <>
                                      <span className="mx-1 text-amber-300">→</span>
                                      <span className="text-emerald-300">{u.nextStatsText}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                              {u.isMaxed ? (
                                <span className="rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-bold text-emerald-300">
                                  ✓ TỐI ĐA
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={!canAfford}
                                  onClick={() => onPurchaseUpgrade(u.id)}
                                  className={`rounded-lg border px-2.5 py-1 text-[10px] font-bold tabular-nums transition ${
                                    canAfford
                                      ? 'cursor-pointer border-sky-300/80 bg-sky-500/85 text-slate-950 hover:bg-sky-400'
                                      : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                                  }`}
                                >
                                  {formatVnd(u.nextCostVnd ?? 0)}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer with Manual Save & 2-Step Safe Reset */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-slate-900/70 px-4 py-2.5 sm:px-5 sm:py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSaveNow}
              className="cursor-pointer rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-semibold text-sky-200 transition hover:bg-sky-500/30"
            >
              💾 Lưu ngay
            </button>
            <button
              type="button"
              onClick={() => {
                if (confirmReset) {
                  setConfirmReset(false);
                  onResetProgress();
                } else {
                  setConfirmReset(true);
                }
              }}
              className={`cursor-pointer rounded-lg border px-3 py-1.5 text-[11px] font-semibold transition ${
                confirmReset
                  ? 'border-rose-400 bg-rose-600/80 text-white hover:bg-rose-500'
                  : 'border-white/15 bg-white/5 text-slate-400 hover:border-rose-400/50 hover:text-rose-200'
              }`}
            >
              {confirmReset ? 'Xác nhận xóa dữ liệu?' : 'Chơi lại từ đầu'}
            </button>
          </div>

          <button
            type="button"
            onClick={onUndock}
            className="cursor-pointer rounded-lg border border-emerald-400/60 bg-emerald-500/25 px-4 py-1.5 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/40 hover:text-white"
          >
            [E] Rời cảng ra khơi
          </button>
        </div>
      </div>
    </div>
  );
}
