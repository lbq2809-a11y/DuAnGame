import { ALMANAC_SPECIES_META } from '../engine/systems/ProgressionSystem';
import type { FishAlmanacData, FishSpeciesId } from '../types/environment';

interface FishAlmanacModalProps {
  almanac: FishAlmanacData;
  onClose: () => void;
}

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

const SPECIES_ICONS: Record<FishSpeciesId, string> = {
  ca_com: '🐟',
  ca_nuc: '🐠',
  ca_trich: '🐡',
  ca_ngu: '🦈',
};

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

export function FishAlmanacModal({ almanac, onClose }: FishAlmanacModalProps) {
  const discoveredCount = SPECIES_ORDER.filter((sp) => almanac[sp]?.discovered).length;

  return (
    <div
      className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex max-h-[85dvh] w-[92vw] max-w-md flex-col overflow-hidden rounded-2xl border border-teal-400/35 bg-slate-950/94 text-slate-100 shadow-2xl md:max-w-lg">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-gradient-to-r from-teal-950/60 to-sky-950/50 px-3 py-2.5 md:px-5 md:py-3">
          <div className="min-w-0">
            <div className="text-[9px] font-bold tracking-wider text-teal-300 uppercase md:text-[10px]">
              Bộ Sưu Tập Ngư Trường · {discoveredCount}/{SPECIES_ORDER.length} Loài
            </div>
            <h2 className="truncate text-sm font-black text-white md:text-base">
              📖 Sổ Tay Các Loài Cá
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="shrink-0 cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/15 hover:text-white"
          >
            ✕ <span className="hidden sm:inline">Đóng</span>
          </button>
        </div>

        {/* Progress Strip */}
        <div className="shrink-0 border-b border-white/10 bg-slate-900/65 px-3 py-2 md:px-5">
          <div className="mb-1 flex items-center justify-between text-[10px] text-slate-300">
            <span>Tiến độ khám phá ngư trường Lạch Quèn</span>
            <span className="font-mono font-bold text-teal-300 tabular-nums">
              {Math.round((discoveredCount / SPECIES_ORDER.length) * 100)}%
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div
              style={{ width: `${(discoveredCount / SPECIES_ORDER.length) * 100}%` }}
              className="h-full rounded-full bg-gradient-to-r from-teal-400 to-emerald-400 transition-[width]"
            />
          </div>
        </div>

        {/* Scrollable Species Grid */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3 md:p-4">
          {SPECIES_ORDER.map((sp) => {
            const meta = ALMANAC_SPECIES_META[sp];
            const entry = almanac[sp];
            const unlocked = Boolean(entry?.discovered);

            return (
              <div
                key={sp}
                className={`rounded-xl border p-3 transition ${
                  unlocked
                    ? 'border-teal-400/30 bg-slate-900/80'
                    : 'border-white/10 bg-slate-900/45 opacity-75'
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-xl ${
                        unlocked
                          ? 'border-teal-400/40 bg-teal-500/15'
                          : 'border-white/10 bg-slate-800/80 grayscale blur-[2px]'
                      }`}
                    >
                      {SPECIES_ICONS[sp]}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`truncate text-sm font-bold ${
                            unlocked ? 'text-white' : 'select-none text-slate-400 blur-[3px]'
                          }`}
                        >
                          {unlocked ? meta.name : 'Loài cá bí ẩn'}
                        </span>
                        {unlocked ? (
                          <span className="rounded border border-emerald-400/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                            ĐÃ BẮT
                          </span>
                        ) : (
                          <span className="rounded border border-slate-500/40 bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-slate-400">
                            ??? CHƯA BẮT
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{meta.habitatHint}</div>
                    </div>
                  </div>

                  {unlocked && (
                    <div className="shrink-0 text-right">
                      <div className="text-[9px] text-slate-400 uppercase">Giá TB</div>
                      <div className="font-mono text-xs font-bold text-amber-300 tabular-nums">
                        {formatVnd(meta.avgPriceVnd)}/kg
                      </div>
                    </div>
                  )}
                </div>

                {unlocked ? (
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2 text-center text-[10px]">
                    <div className="rounded-lg bg-slate-950/70 px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">🏆 Kỷ lục mẻ</div>
                      <div className="font-mono text-xs font-bold text-amber-300 tabular-nums">
                        {entry.bestHaulKg.toLocaleString('vi-VN')} kg
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">⚖️ Con lớn nhất</div>
                      <div className="font-mono text-xs font-bold text-sky-300 tabular-nums">
                        {entry.recordSpecimenKg.toFixed(2)} kg
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">📦 Tổng đã bắt</div>
                      <div className="font-mono text-xs font-bold text-emerald-300 tabular-nums">
                        {entry.totalCaughtKg.toLocaleString('vi-VN')} kg
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 border-t border-white/5 pt-1.5 text-[10px] italic text-slate-500">
                    Đánh bắt loài cá này bằng lưới vây để mở khóa thông số giá &amp; kỷ lục kg.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
