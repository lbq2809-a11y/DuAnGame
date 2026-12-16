import type {
  FishSpeciesId,
  TradeOfferPayload,
  TradeSessionState,
} from '../types/environment';

interface TradeModalProps {
  session: TradeSessionState;
  myPlayerId: number;
  errorMessage: string | null;
  onUpdateOffer: (tradeId: string, offer: TradeOfferPayload) => void;
  onSetConfirm: (tradeId: string, ready: boolean) => void;
  onCancel: () => void;
}

const SPECIES_LIST: { id: FishSpeciesId; label: string }[] = [
  { id: 'ca_com', label: 'Cá cơm' },
  { id: 'ca_nuc', label: 'Cá nục' },
  { id: 'ca_trich', label: 'Cá trích' },
  { id: 'ca_ngu', label: 'Cá ngừ con' },
];

function offersEqual(a: TradeOfferPayload, b: TradeOfferPayload): boolean {
  if (a.money !== b.money) return false;
  if (Math.abs(a.fuel - b.fuel) > 0.05) return false;
  if (Math.abs(a.ice - b.ice) > 0.05) return false;
  for (const sp of SPECIES_LIST) {
    if ((a.cargo[sp.id] ?? 0) !== (b.cargo[sp.id] ?? 0)) return false;
  }
  return true;
}

/**
 * Pure event-driven Alongside Trade Modal (NO useEffect sending TRADE_UPDATE_OFFER!):
 * - Sends TRADE_UPDATE_OFFER strictly from direct user onChange/onClick actions when values actually change.
 * - Locks offer inputs while local captain has confirmed (`myReady === true`).
 * - Separates `✅ Chốt giao dịch` (always sends `ready: true`) from `✏️ Bỏ chốt` (`ready: false`)
 *   so clicking confirm never accidentally toggles back to unready.
 */
export function TradeModal({
  session,
  myPlayerId,
  errorMessage,
  onUpdateOffer,
  onSetConfirm,
  onCancel,
}: TradeModalProps) {
  const amPlayerA = session.playerAId === myPlayerId;
  const myBoatCode = amPlayerA ? session.boatCodeA : session.boatCodeB;
  const myDisplayName = amPlayerA ? session.displayNameA : session.displayNameB;
  const partnerBoatCode = amPlayerA ? session.boatCodeB : session.boatCodeA;
  const partnerDisplayName = amPlayerA ? session.displayNameB : session.displayNameA;

  const myOffer = amPlayerA ? session.offerA : session.offerB;
  const partnerOffer = amPlayerA ? session.offerB : session.offerA;
  const myLimits = amPlayerA ? session.limitsA : session.limitsB;
  const partnerLimits = amPlayerA ? session.limitsB : session.limitsA;
  const myReady = amPlayerA ? session.readyA : session.readyB;
  const partnerReady = amPlayerA ? session.readyB : session.readyA;

  const partnerFreeFuel = Math.max(0, Math.round(partnerLimits.maxFuel - partnerLimits.fuel));
  const partnerFreeIce = Math.max(0, Math.round(partnerLimits.maxIce - partnerLimits.ice));
  const partnerFreeCargo = Math.max(0, partnerLimits.maxCargoKg - partnerLimits.usedCargoKg);

  const inputsDisabled = session.committing || myReady;

  const patchOffer = (partial: Partial<TradeOfferPayload>) => {
    if (inputsDisabled) return;
    const nextOffer: TradeOfferPayload = {
      money:
        partial.money !== undefined
          ? Math.max(0, Math.min(myLimits.money, Math.round(partial.money)))
          : myOffer.money,
      fuel:
        partial.fuel !== undefined
          ? Math.max(0, Math.min(Math.floor(myLimits.fuel), Math.round(partial.fuel)))
          : myOffer.fuel,
      ice:
        partial.ice !== undefined
          ? Math.max(0, Math.min(Math.floor(myLimits.ice), Math.round(partial.ice)))
          : myOffer.ice,
      cargo: partial.cargo ?? { ...myOffer.cargo },
    };
    if (offersEqual(nextOffer, myOffer)) return;
    onUpdateOffer(session.tradeId, nextOffer);
  };

  const patchSpecies = (sp: FishSpeciesId, nextKg: number) => {
    if (inputsDisabled) return;
    const maxKg = myLimits.cargo[sp] ?? 0;
    const clamped = Math.max(0, Math.min(maxKg, Math.round(nextKg)));
    patchOffer({
      cargo: {
        ...myOffer.cargo,
        [sp]: clamped,
      },
    });
  };

  return (
    <div
      className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex max-h-[85dvh] w-[92vw] max-w-2xl flex-col overflow-hidden rounded-2xl border border-teal-400/40 bg-slate-950/95 text-slate-100 shadow-2xl">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-gradient-to-r from-teal-950/75 to-sky-950/60 px-3 py-2 md:px-5 md:py-2.5">
          <div className="min-w-0">
            <div className="text-[9px] font-bold tracking-wider text-teal-300 uppercase md:text-[10px]">
              Trao Đổi Áp Mạn Ngoài Khơi
            </div>
            <h2 className="truncate text-xs font-black text-white md:text-base">
              🤝 {myBoatCode} ↔ {partnerBoatCode}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={session.committing}
            className="shrink-0 cursor-pointer rounded-lg border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 disabled:opacity-50"
          >
            ✕ <span className="hidden sm:inline">Hủy</span>
          </button>
        </div>

        {/* Scrollable 2-Column Body */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5 text-xs md:space-y-3 md:p-4">
          {errorMessage && (
            <div className="rounded-xl border border-rose-400/75 bg-rose-950/85 px-3 py-2 text-xs font-semibold text-rose-100 shadow-lg">
              ⚠️ {errorMessage}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* LEFT COLUMN: MY OFFER */}
            <div className="space-y-2.5 rounded-xl border border-sky-400/30 bg-slate-900/75 p-3">
              <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold text-sky-300 uppercase">Tàu của bạn</div>
                  <div className="truncate font-bold text-white">
                    {myBoatCode} · <span className="font-normal text-slate-300">{myDisplayName}</span>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                    myReady
                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-600 bg-slate-800 text-slate-300'
                  }`}
                >
                  {myReady ? '✅ Đã chốt' : '⏳ Đang chọn'}
                </span>
              </div>

              {/* Money */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Tiền (VNĐ)</span>
                  <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                    Có: {myLimits.money.toLocaleString('vi-VN')} đ
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    max={myLimits.money}
                    step={100_000}
                    value={myOffer.money}
                    disabled={inputsDisabled}
                    onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
                    onChange={(e) => patchOffer({ money: Number(e.target.value) || 0 })}
                    className="w-full rounded-lg border border-white/15 bg-slate-950/85 px-2 py-1 font-mono text-xs text-amber-200 outline-none focus:border-sky-400 disabled:opacity-55"
                  />
                  <button
                    type="button"
                    disabled={inputsDisabled}
                    onClick={() => patchOffer({ money: myOffer.money + 500_000 })}
                    className="shrink-0 cursor-pointer rounded-md border border-amber-400/40 bg-amber-500/15 px-1.5 py-1 text-[10px] font-bold text-amber-200 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    +500k
                  </button>
                  <button
                    type="button"
                    disabled={inputsDisabled}
                    onClick={() => patchOffer({ money: 0 })}
                    className="shrink-0 cursor-pointer rounded-md border border-white/10 bg-white/5 px-1.5 py-1 text-[10px] text-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    0
                  </button>
                </div>
              </div>

              {/* Fuel & Ice */}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-sky-200">⛽ Dầu (L)</span>
                    <span className="font-mono text-slate-400">{Math.floor(myLimits.fuel)}L</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={Math.floor(myLimits.fuel)}
                      step={10}
                      value={myOffer.fuel}
                      disabled={inputsDisabled}
                      onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
                      onChange={(e) => patchOffer({ fuel: Number(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-white/15 bg-slate-950/85 px-2 py-1 font-mono text-xs text-sky-200 outline-none focus:border-sky-400 disabled:opacity-55"
                    />
                    <button
                      type="button"
                      disabled={inputsDisabled}
                      onClick={() => patchOffer({ fuel: myOffer.fuel + 30 })}
                      className="shrink-0 cursor-pointer rounded-md border border-sky-400/40 bg-sky-500/15 px-1.5 py-1 text-[10px] font-bold text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      +30
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-cyan-200">🧊 Đá (kg)</span>
                    <span className="font-mono text-slate-400">{Math.floor(myLimits.ice)}kg</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={Math.floor(myLimits.ice)}
                      step={25}
                      value={myOffer.ice}
                      disabled={inputsDisabled}
                      onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
                      onChange={(e) => patchOffer({ ice: Number(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-white/15 bg-slate-950/85 px-2 py-1 font-mono text-xs text-cyan-200 outline-none focus:border-cyan-400 disabled:opacity-55"
                    />
                    <button
                      type="button"
                      disabled={inputsDisabled}
                      onClick={() => patchOffer({ ice: myOffer.ice + 50 })}
                      className="shrink-0 cursor-pointer rounded-md border border-cyan-400/40 bg-cyan-500/15 px-1.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      +50
                    </button>
                  </div>
                </div>
              </div>

              {/* Cargo Fish by Species */}
              <div className="space-y-1 border-t border-white/10 pt-2">
                <div className="text-[10px] font-semibold text-teal-300">🐟 Cá trong hầm (kg)</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SPECIES_LIST.map((sp) => {
                    const haveKg = myLimits.cargo[sp.id] ?? 0;
                    const offeredKg = myOffer.cargo[sp.id] ?? 0;
                    return (
                      <div
                        key={sp.id}
                        className="rounded-lg border border-white/10 bg-slate-950/60 p-1.5"
                      >
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-slate-300">{sp.label}</span>
                          <span className="font-mono text-slate-400">{haveKg}kg</span>
                        </div>
                        <div className="mt-1 flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            max={haveKg}
                            step={20}
                            value={offeredKg}
                            disabled={haveKg <= 0 || inputsDisabled}
                            onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
                            onChange={(e) => patchSpecies(sp.id, Number(e.target.value) || 0)}
                            className="w-full rounded border border-white/10 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-teal-200 outline-none disabled:opacity-40"
                          />
                          {haveKg > 0 && (
                            <button
                              type="button"
                              disabled={inputsDisabled}
                              onClick={() => patchSpecies(sp.id, haveKg)}
                              className="shrink-0 cursor-pointer rounded bg-teal-500/20 px-1 py-0.5 text-[9px] font-bold text-teal-200 hover:bg-teal-500/35 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Hết
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: PARTNER OFFER & FREE CAPACITY */}
            <div className="flex flex-col justify-between space-y-2.5 rounded-xl border border-teal-400/30 bg-slate-900/65 p-3">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-teal-300 uppercase">Tàu đối tác</div>
                    <div className="truncate font-bold text-white">
                      {partnerBoatCode} ·{' '}
                      <span className="font-normal text-slate-300">{partnerDisplayName}</span>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      partnerReady
                        ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                        : 'border-slate-600 bg-slate-800 text-slate-300'
                    }`}
                  >
                    {partnerReady ? '✅ Đã chốt' : '⏳ Đang chọn'}
                  </span>
                </div>

                {/* Partner Free Capacity Indicator */}
                <div className="rounded-lg border border-white/10 bg-slate-950/65 px-2.5 py-1.5 text-[10px] text-slate-300">
                  <div className="mb-0.5 font-semibold text-slate-400">
                    Chỗ trống trên tàu {partnerBoatCode}:
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono tabular-nums">
                    <span className="text-sky-300">Dầu +{partnerFreeFuel}L</span>
                    <span className="text-cyan-300">Đá +{partnerFreeIce}kg</span>
                    <span className="text-teal-300">Cá +{partnerFreeCargo}kg</span>
                  </div>
                </div>

                {/* Partner Offered Items */}
                <div className="space-y-1.5 rounded-lg border border-white/10 bg-slate-950/50 p-2.5">
                  <div className="text-[10px] font-semibold text-slate-400 uppercase">
                    Đối tác sẽ chuyển cho bạn:
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">💰 Tiền mặt</span>
                    <span className="font-mono font-bold text-amber-300 tabular-nums">
                      {partnerOffer.money.toLocaleString('vi-VN')} đ
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">⛽ Dầu Diesel</span>
                    <span className="font-mono font-bold text-sky-300 tabular-nums">
                      {partnerOffer.fuel} L
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">🧊 Đá lạnh</span>
                    <span className="font-mono font-bold text-cyan-300 tabular-nums">
                      {partnerOffer.ice} kg
                    </span>
                  </div>
                  <div className="border-t border-white/10 pt-1.5">
                    {SPECIES_LIST.every((sp) => (partnerOffer.cargo[sp.id] ?? 0) <= 0) ? (
                      <div className="text-[11px] text-slate-500 italic">Chưa đặt cá trao đổi</div>
                    ) : (
                      <div className="space-y-0.5">
                        {SPECIES_LIST.filter((sp) => (partnerOffer.cargo[sp.id] ?? 0) > 0).map(
                          (sp) => (
                            <div key={sp.id} className="flex items-center justify-between text-[11px]">
                              <span className="text-teal-200">🐟 {sp.label}</span>
                              <span className="font-mono font-bold text-white tabular-nums">
                                +{partnerOffer.cargo[sp.id]} kg
                              </span>
                            </div>
                          ),
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="text-[10px] text-slate-400">
                🔒 Chống gian lận: Khi muốn chỉnh sửa sau khi chốt, bấm <span className="font-semibold text-slate-200">Sửa đề nghị</span>; mọi thay đổi thực sự sẽ đặt lại trạng thái chốt của 2 bên.
              </div>
            </div>
          </div>
        </div>

        {/* Sticky Footer Action Buttons */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-t border-white/10 bg-slate-950/90 px-3 py-2 md:gap-2 md:px-5 md:py-2.5">
          <div className="text-[11px] text-slate-400">
            {session.committing
              ? '⏳ Đang ghi giao dịch nguyên tử lên máy chủ...'
              : myReady && !partnerReady
                ? `Bạn đã chốt — đang chờ tàu ${partnerBoatCode} bấm Chốt...`
                : !myReady && partnerReady
                  ? `Tàu ${partnerBoatCode} đã sẵn sàng — bấm Chốt để hoàn tất!`
                  : 'Cả 2 bên cùng bấm Chốt để trao đổi ngay lập tức.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={session.committing}
              onClick={onCancel}
              className="cursor-pointer rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/15 hover:text-white disabled:opacity-50"
            >
              Hủy
            </button>

            {myReady ? (
              <>
                <button
                  type="button"
                  disabled={session.committing}
                  onClick={() => onSetConfirm(session.tradeId, false)}
                  className="cursor-pointer rounded-xl border border-amber-400/60 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ✏️ Sửa đề nghị
                </button>
                <button
                  type="button"
                  disabled={true}
                  className="cursor-default rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-4 py-2 text-xs font-black text-emerald-200 opacity-90"
                >
                  {session.committing ? '⏳ Đang xử lý...' : '✅ Đã chốt (Chờ đối tác)'}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={session.committing}
                onClick={() => onSetConfirm(session.tradeId, true)}
                className="cursor-pointer rounded-xl border border-emerald-300/80 bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-2 text-xs font-black text-slate-950 shadow-lg transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {session.committing ? '⏳ Đang xử lý...' : '✅ Chốt giao dịch'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
