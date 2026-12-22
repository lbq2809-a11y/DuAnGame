import { useRef, useState } from 'react';
import type {
  BoatNavigationTelemetry,
  EconomyTelemetry,
  FishingLightTelemetry,
  NearbyTradeCandidate,
  PortTelemetry,
  PurseSeineTelemetry,
} from '../types/environment';

interface TouchControlsProps {
  navigation: BoatNavigationTelemetry;
  fishingLight: FishingLightTelemetry;
  purseSeine: PurseSeineTelemetry;
  port: PortTelemetry;
  economy: EconomyTelemetry;
  isOnlineMultiplayer: boolean;
  voiceTransmitting: boolean;
  voiceSpeakerMuted: boolean;
  nearbyTradeBoat: NearbyTradeCandidate | null;
  isPortraitMobile?: boolean;
  onSetThrottleLevel: (notchIndex: number) => void;
  onSetTouchRudder: (dir: -1 | 0 | 1) => void;
  onToggleFishingLights: () => void;
  onPurseSeineAction: () => void;
  onPurseSeineCancel: () => void;
  onToggleDock: () => void;
  onHornChange: (active: boolean) => void;
  onVoicePttChange: (active: boolean) => void;
  onToggleVoiceSpeaker: () => void;
  onTriggerTrade: () => void;
}

/** Ordered top -> bottom for ergonomic left-thumb Telegraph sliding */
const VERTICAL_TELEGRAPH = [
  { notchIndex: 4, value: 1.0, label: 'HẾT GA', activeClass: 'bg-rose-500/95 text-white border-rose-200 shadow-rose-500/40' },
  { notchIndex: 3, value: 0.66, label: '2/3', activeClass: 'bg-emerald-400/95 text-slate-950 border-emerald-100 shadow-emerald-500/35' },
  { notchIndex: 2, value: 0.33, label: '1/3', activeClass: 'bg-sky-400/95 text-slate-950 border-sky-100 shadow-sky-500/35' },
  { notchIndex: 1, value: 0.0, label: 'MO', activeClass: 'bg-slate-200/95 text-slate-950 border-white' },
  { notchIndex: 0, value: -0.4, label: 'LÙI', activeClass: 'bg-amber-400/95 text-slate-950 border-amber-100 shadow-amber-500/35' },
] as const;

/**
 * Ergonomic thumb-zone Touch Controls for Mobile & Tablet (plus PC preview via Settings):
 *   - Left Edge: Vertical 5-notch slide/tap Marine Engine Order Telegraph (LÙI..HẾT GA)
 *   - Right Bottom: Large Left/Right Rudder hold pads (with pointer capture -> zero sticking)
 *   - Right Arc above Rudder: Lights, Purse-Seine Net (+ Cancel when deploying), Air Horn & Dock CTA
 */
export function TouchControls({
  navigation,
  fishingLight,
  purseSeine,
  port,
  economy,
  isOnlineMultiplayer,
  voiceTransmitting,
  voiceSpeakerMuted,
  nearbyTradeBoat,
  isPortraitMobile = false,
  onSetThrottleLevel,
  onSetTouchRudder,
  onToggleFishingLights,
  onPurseSeineAction,
  onPurseSeineCancel,
  onToggleDock,
  onHornChange,
  onVoicePttChange,
  onToggleVoiceSpeaker,
  onTriggerTrade,
}: TouchControlsProps) {
  const telegraphRef = useRef<HTMLDivElement | null>(null);
  const [draggingTelegraph, setDraggingTelegraph] = useState(false);
  const [activeRudderBtn, setActiveRudderBtn] = useState<-1 | 0 | 1>(0);
  const [hornPressed, setHornPressed] = useState(false);

  // Determine nearest active notch for highlight
  let activeNotchIndex = 1;
  let minDiff = Infinity;
  for (const item of VERTICAL_TELEGRAPH) {
    const d = Math.abs(item.value - navigation.throttle);
    if (d < minDiff) {
      minDiff = d;
      activeNotchIndex = item.notchIndex;
    }
  }

  const pickTelegraphFromPointer = (clientY: number) => {
    const el = telegraphRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const rel = Math.max(0, Math.min(0.999, (clientY - rect.top) / Math.max(rect.height, 1)));
    const rowIdx = Math.floor(rel * VERTICAL_TELEGRAPH.length);
    const chosen = VERTICAL_TELEGRAPH[rowIdx];
    if (chosen) {
      onSetThrottleLevel(chosen.notchIndex);
    }
  };

  const startRudder = (dir: -1 | 1, e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without capture
    }
    setActiveRudderBtn(dir);
    onSetTouchRudder(dir);
  };

  const stopRudder = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setActiveRudderBtn(0);
    onSetTouchRudder(0);
  };

  const netDisabled =
    purseSeine.phase === 'CLOSING' ||
    purseSeine.phase === 'HAULING' ||
    (purseSeine.phase === 'DEPLOYING' && !purseSeine.canClose);

  const absKnots = Math.abs(navigation.speedKnots);
  const isAstern = navigation.speedKnots < -0.15;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 select-none">
      {/* LEFT EDGE: Compact Vertical 5-Notch Marine Telegraph (respects iPhone safe-area-inset-left) */}
      <div
        style={{ left: 'calc(0.5rem + var(--safe-left))' }}
        className={`fixed -translate-y-1/2 ${isPortraitMobile ? 'top-[54%]' : 'top-[46%]'}`}
      >
        <div
          ref={telegraphRef}
          onPointerDown={(e) => {
            e.stopPropagation();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic pointer
            }
            setDraggingTelegraph(true);
            pickTelegraphFromPointer(e.clientY);
          }}
          onPointerMove={(e) => {
            if (!draggingTelegraph) return;
            e.stopPropagation();
            pickTelegraphFromPointer(e.clientY);
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            setDraggingTelegraph(false);
          }}
          onPointerCancel={(e) => {
            e.stopPropagation();
            setDraggingTelegraph(false);
          }}
          style={{ touchAction: 'none' }}
          className="pointer-events-auto flex w-14 flex-col gap-0.5 rounded-xl border border-white/20 bg-slate-950/78 p-1 shadow-2xl backdrop-blur-md"
        >
          <div className="text-center font-mono text-[8px] font-bold tracking-tight text-sky-300 tabular-nums">
            {isAstern ? '-' : ''}
            {absKnots.toFixed(1)} kt
          </div>
          {VERTICAL_TELEGRAPH.map((step) => {
            const isActive = step.notchIndex === activeNotchIndex;
            return (
              <div
                key={step.label}
                className={`flex h-7 items-center justify-center rounded-lg border text-[9px] font-extrabold transition ${
                  isActive
                    ? `${step.activeClass} shadow-md`
                    : 'border-white/10 bg-white/5 text-slate-300'
                }`}
              >
                {step.label}
              </div>
            );
          })}
        </div>
      </div>

      {/* RIGHT BOTTOM: Ergonomic Action Arc + Large Left/Right Rudder Pads (respects iPhone safe-area) */}
      <div
        style={{
          right: 'calc(0.5rem + var(--safe-right))',
          bottom: 'calc(0.5rem + var(--safe-bottom))',
        }}
        className="fixed flex flex-col items-end gap-1.5"
      >
        {/* Prominent Docking & Alongside Trade Buttons when eligible */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          {isOnlineMultiplayer && nearbyTradeBoat && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onTriggerTrade}
              className="cursor-pointer rounded-2xl border-2 border-teal-300 bg-teal-600/90 px-3 py-1.5 text-[11px] font-extrabold text-white shadow-xl backdrop-blur-md active:scale-95"
            >
              🤝 Trao đổi ({nearbyTradeBoat.boatCode})
            </button>
          )}
          {port.canDock && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onToggleDock}
              className="animate-pulse cursor-pointer rounded-2xl border-2 border-sky-300 bg-sky-600/90 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xl shadow-sky-900/60 backdrop-blur-md active:scale-95"
            >
              ⚓ Cập Cảng cá Quỳnh Lập
            </button>
          )}
        </div>

        {/* Action Button Cluster (Arc above Rudder) */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          {/* Online VHF Voice Mic Hold + Speaker Mute */}
          {isOnlineMultiplayer && (
            <>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onToggleVoiceSpeaker}
                title="Bật/Tắt Loa bộ đàm thoại"
                className={`flex h-10 w-10 cursor-pointer flex-col items-center justify-center rounded-full border text-[9px] font-bold shadow-lg backdrop-blur-md active:scale-95 ${
                  voiceSpeakerMuted
                    ? 'border-rose-400/70 bg-rose-950/85 text-rose-200'
                    : 'border-emerald-400/40 bg-slate-950/75 text-emerald-200'
                }`}
              >
                <span className="text-xs leading-none">{voiceSpeakerMuted ? '🔇' : '🔊'}</span>
                <span>Thoại</span>
              </button>

              <button
                type="button"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  onVoicePttChange(true);
                }}
                onMouseUp={(e) => {
                  e.stopPropagation();
                  onVoicePttChange(false);
                }}
                onMouseLeave={(e) => {
                  e.stopPropagation();
                  onVoicePttChange(false);
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  onVoicePttChange(true);
                }}
                onTouchEnd={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  onVoicePttChange(false);
                }}
                onTouchCancel={(e) => {
                  e.stopPropagation();
                  onVoicePttChange(false);
                }}
                style={{ touchAction: 'none' }}
                className={`flex h-12 w-12 cursor-pointer flex-col items-center justify-center rounded-full border text-[9px] font-extrabold shadow-lg backdrop-blur-md transition ${
                  voiceTransmitting
                    ? 'scale-95 animate-pulse border-emerald-200 bg-emerald-400/95 text-slate-950 shadow-emerald-500/45'
                    : 'border-emerald-400/45 bg-slate-950/78 text-emerald-200'
                }`}
              >
                <span className="text-sm leading-none">🎙️</span>
                <span>VHF</span>
              </button>
            </>
          )}
          {/* Cancel Net (only shown while deploying) */}
          {purseSeine.phase === 'DEPLOYING' && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onPurseSeineCancel}
              className="flex h-12 w-12 cursor-pointer flex-col items-center justify-center rounded-full border border-rose-400/70 bg-rose-950/85 text-[10px] font-bold text-rose-200 shadow-lg backdrop-blur-md active:scale-95"
            >
              <span>✕</span>
              <span>Hủy</span>
            </button>
          )}

          {/* Air Horn Hold Button */}
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore
              }
              setHornPressed(true);
              onHornChange(true);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              setHornPressed(false);
              onHornChange(false);
            }}
            onPointerCancel={(e) => {
              e.stopPropagation();
              setHornPressed(false);
              onHornChange(false);
            }}
            style={{ touchAction: 'none' }}
            className={`flex h-12 w-12 cursor-pointer flex-col items-center justify-center rounded-full border text-[10px] font-bold shadow-lg backdrop-blur-md transition ${
              hornPressed
                ? 'scale-95 border-amber-200 bg-amber-400/90 text-slate-950'
                : 'border-white/20 bg-slate-950/75 text-amber-200'
            }`}
          >
            <span className="text-sm leading-none">📢</span>
            <span>Còi</span>
          </button>

          {/* High-Pressure Fishing Lights Toggle */}
          <button
            type="button"
            disabled={economy.fuelOut && !fishingLight.isOn}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onToggleFishingLights}
            className={`flex h-12 w-12 flex-col items-center justify-center rounded-full border text-[10px] font-bold shadow-lg backdrop-blur-md transition active:scale-95 ${
              economy.fuelOut && !fishingLight.isOn
                ? 'cursor-not-allowed border-white/10 bg-slate-950/50 text-slate-500'
                : fishingLight.isOn
                  ? 'cursor-pointer border-amber-300 bg-amber-400/90 text-slate-950 shadow-amber-500/35'
                  : 'cursor-pointer border-white/20 bg-slate-950/75 text-slate-100'
            }`}
          >
            <span className="text-sm leading-none">💡</span>
            <span>Đèn</span>
          </button>

          {/* Purse-Seine Net Deploy / Close CTA */}
          <button
            type="button"
            disabled={netDisabled}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onPurseSeineAction}
            className={`flex h-13 w-14 flex-col items-center justify-center rounded-2xl border text-[10px] font-extrabold shadow-xl backdrop-blur-md transition active:scale-95 ${
              purseSeine.phase === 'DEPLOYING' && purseSeine.canClose
                ? 'animate-pulse cursor-pointer border-emerald-200 bg-emerald-500/95 text-slate-950 shadow-emerald-500/40'
                : netDisabled
                  ? 'cursor-not-allowed border-white/10 bg-slate-950/55 text-slate-500'
                  : 'cursor-pointer border-amber-400/70 bg-amber-500/25 text-amber-100'
            }`}
          >
            <span className="text-base leading-none">🕸️</span>
            <span>
              {purseSeine.phase === 'DEPLOYING' && purseSeine.canClose
                ? 'Khép!'
                : purseSeine.phase === 'HAULING' || purseSeine.phase === 'CLOSING'
                  ? 'Kéo...'
                  : 'Lưới'}
            </span>
          </button>
        </div>

        {/* Large Left / Right Steering Rudder Pads */}
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onPointerDown={(e) => startRudder(-1, e)}
            onPointerUp={stopRudder}
            onPointerCancel={stopRudder}
            style={{ touchAction: 'none' }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 font-bold shadow-2xl backdrop-blur-md transition ${
              isPortraitMobile ? 'h-12 w-14' : 'h-14 w-16'
            } ${
              activeRudderBtn === -1
                ? 'scale-95 border-rose-300 bg-rose-500/80 text-white'
                : 'border-white/20 bg-slate-950/78 text-slate-100'
            }`}
          >
            <span className="text-base leading-none sm:text-lg">◀</span>
            <span className="text-[9px] tracking-wider uppercase">TRÁI</span>
          </button>

          <button
            type="button"
            onPointerDown={(e) => startRudder(1, e)}
            onPointerUp={stopRudder}
            onPointerCancel={stopRudder}
            style={{ touchAction: 'none' }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 font-bold shadow-2xl backdrop-blur-md transition ${
              isPortraitMobile ? 'h-12 w-14' : 'h-14 w-16'
            } ${
              activeRudderBtn === 1
                ? 'scale-95 border-emerald-300 bg-emerald-500/80 text-slate-950'
                : 'border-white/20 bg-slate-950/78 text-slate-100'
            }`}
          >
            <span className="text-base leading-none sm:text-lg">▶</span>
            <span className="text-[9px] tracking-wider uppercase">PHẢI</span>
          </button>
        </div>
      </div>
    </div>
  );
}
