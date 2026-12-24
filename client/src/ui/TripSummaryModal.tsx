import type { FishSpeciesId, TripSummaryData } from '../types/environment';

interface TripSummaryModalProps {
  summary: TripSummaryData;
  onRefuelAndSail: () => void;
  onCloseAndLeaderboard: () => void;
  onCloseOnly: () => void;
}

const SPECIES_LABELS: Record<FishSpeciesId, string> = {
  ca_com: 'Cá cơm',
  ca_nuc: 'Cá nục',
  ca_trich: 'Cá trích',
  ca_ngu: 'Cá ngừ con',
};

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

function formatVnd(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}${Math.abs(Math.round(amount)).toLocaleString('vi-VN')} đ`;
}

export function TripSummaryModal({
  summary,
  onRefuelAndSail,
  onCloseAndLeaderboard,
  onCloseOnly,
}: TripSummaryModalProps) {
  const soldRows = SPECIES_ORDER.filter((sp) => (summary.bySpeciesKg[sp] ?? 0) > 0);
  const profitPositive = summary.netProfitVnd >= 0;

  return (
    <div
      className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          onCloseOnly();
        }
      }}
    >
      <div className="flex max-h-[85dvh] w-[92vw] max-w-md flex-col overflow-hidden rounded-2xl border border-emerald-400/40 bg-slate-950/95 text-slate-100 shadow-2xl">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-gradient-to-r from-emerald-950/65 to-sky-950/50 px-3.5 py-2.5 md:px-5 md:py-3">
          <div className="min-w-0">
            <div className="text-[9px] font-bold tracking-wider text-emerald-300 uppercase md:text-[10px]">
              ⚓ Cảng Cá Quỳnh Lập
            </div>
            <h2 className="truncate text-sm font-black text-white md:text-base">
              📋 Tổng Kết Chuyến Biển
            </h2>
          </div>
          <button
            type="button"
            onClick={onCloseOnly}
            aria-label="Đóng"
            className="shrink-0 cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/15 hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Summary Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5 text-xs md:p-4">
          {/* Headline KPI Row */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-teal-400/25 bg-teal-500/10 p-2.5 text-center">
              <div className="text-[10px] text-teal-200/80">Sản lượng đã bán</div>
              <div className="mt-0.5 font-mono text-base font-black text-white tabular-nums">
                {summary.totalSoldKg.toLocaleString('vi-VN')} kg
              </div>
            </div>
            <div className="rounded-xl border border-sky-400/25 bg-sky-500/10 p-2.5 text-center">
              <div className="text-[10px] text-sky-200/80">Độ tươi trung bình</div>
              <div
                className={`mt-0.5 font-mono text-base font-black tabular-nums ${
                  summary.avgFreshnessPct >= 85
                    ? 'text-emerald-300'
                    : summary.avgFreshnessPct >= 60
                      ? 'text-amber-300'
                      : 'text-rose-300'
                }`}
              >
                {summary.avgFreshnessPct}%
              </div>
            </div>
          </div>

          {/* Species Breakdown Chips */}
          {soldRows.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {soldRows.map((sp) => (
                <span
                  key={sp}
                  className="rounded-lg border border-white/10 bg-slate-900/85 px-2 py-1 text-[11px] text-slate-200"
                >
                  🐟 {SPECIES_LABELS[sp]}:{' '}
                  <strong className="font-mono text-white">
                    {summary.bySpeciesKg[sp].toLocaleString('vi-VN')} kg
                  </strong>
                </span>
              ))}
            </div>
          )}

          {/* Profit Breakdown Card */}
          <div className="space-y-1.5 rounded-xl border border-white/10 bg-slate-900/75 p-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Doanh thu bán cá</span>
              <span className="font-mono font-bold text-emerald-300 tabular-nums">
                +{formatVnd(summary.grossRevenueVnd)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-slate-400">↳ Thưởng/chênh lệch giá thị trường</span>
              <span
                className={`shrink-0 font-mono font-semibold tabular-nums ${
                  summary.marketDeltaVnd > 0
                    ? 'text-emerald-300'
                    : summary.marketDeltaVnd < 0
                      ? 'text-rose-300'
                      : 'text-slate-400'
                }`}
              >
                {summary.marketDeltaVnd > 0
                  ? `+${formatVnd(summary.marketDeltaVnd)}`
                  : formatVnd(summary.marketDeltaVnd)}
              </span>
            </div>
            {summary.goldenBonusVnd > 0 && (
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-amber-200">↳ ✨ Thưởng Cá Hoàng Kim (×1.8)</span>
                <span className="shrink-0 font-mono font-bold text-amber-300 tabular-nums">
                  +{formatVnd(summary.goldenBonusVnd)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">
                Phí bến bãi &amp; bảo dưỡng máy{' '}
                <span className="text-[10px] text-slate-400">
                  ({summary.portMaintenanceFeeRate > 0 ? '4%' : 'Miễn phí cấp 1'})
                </span>
              </span>
              <span
                className={`shrink-0 font-mono font-semibold tabular-nums ${
                  summary.portMaintenanceFeeVnd > 0 ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                {summary.portMaintenanceFeeVnd > 0
                  ? `-${formatVnd(summary.portMaintenanceFeeVnd)}`
                  : '0 đ'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Chi phí tiếp tế chuyến này (dầu/đá/sửa)</span>
              <span className="font-mono font-semibold text-rose-300 tabular-nums">
                {summary.supplyCostVnd > 0 ? `-${formatVnd(summary.supplyCostVnd)}` : '0 đ'}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-white/10 pt-2">
              <span className="font-bold text-white">Lãi ròng chuyến biển</span>
              <span
                className={`font-mono text-sm font-black tabular-nums ${
                  profitPositive ? 'text-amber-300' : 'text-rose-400'
                }`}
              >
                {profitPositive ? '+' : ''}
                {formatVnd(summary.netProfitVnd)}
              </span>
            </div>
          </div>

          {/* Newly Unlocked Species / Personal Records */}
          {(summary.newSpeciesNames.length > 0 || summary.newRecordLabels.length > 0) && (
            <div className="space-y-1.5 rounded-xl border border-amber-400/35 bg-amber-950/35 p-2.5">
              {summary.newSpeciesNames.length > 0 && (
                <div className="text-[11px] text-amber-200">
                  <span className="mr-1 rounded bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-black text-emerald-300">
                    MỚI!
                  </span>
                  Mở khóa Sổ tay: <strong>{summary.newSpeciesNames.join(', ')}</strong>
                </div>
              )}
              {summary.newRecordLabels.length > 0 && (
                <div className="text-[11px] text-amber-200">
                  <span className="mr-1 rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-black text-amber-300">
                    KỶ LỤC!
                  </span>
                  Mẻ lưới lớn nhất: <strong>{summary.newRecordLabels.join(' · ')}</strong>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Action Footer */}
        <div className="grid shrink-0 grid-cols-1 gap-2 border-t border-white/10 bg-slate-900/80 p-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={onRefuelAndSail}
            className="cursor-pointer rounded-xl border border-emerald-300/80 bg-emerald-500/90 px-3 py-2 text-xs font-black text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400"
          >
            ⛽ Tiếp dầu &amp; Ra khơi tiếp
          </button>
          <button
            type="button"
            onClick={onCloseAndLeaderboard}
            className="cursor-pointer rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 hover:text-white"
          >
            🏆 Đóng / Xem bảng xếp hạng
          </button>
        </div>
      </div>
    </div>
  );
}
