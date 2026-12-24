import { useEffect, useState } from 'react';
import type {
  BoatNavigationTelemetry,
  CatchSummaryEvent,
  DailyOrdersState,
  EconomyTelemetry,
  FishingLightTelemetry,
  FishSpeciesId,
  GameAlertEvent,
  LocalSosTelemetry,
  MultiplayerStatusTelemetry,
  NearbySosTarget,
  NearbyTradeCandidate,
  PlayerCareerStats,
  PortTelemetry,
  PurseSeineTelemetry,
  RescueTelemetry,
  SaveStatusTelemetry,
  SonarSnapshot,
  SteelShipStatus,
  TradeInviteEvent,
  UpgradeCardSnapshot,
  UpgradeCategoryId,
  VoiceSpeakerInfo,
  WeatherStateId,
  WeatherTelemetry,
} from '../types/environment';
import { PortOverlay } from './PortOverlay';
import { SonarHUD } from './SonarHUD';
import { TouchControls } from './TouchControls';

interface MaritimeHUDProps {
  timeOfDay: number;
  navigation: BoatNavigationTelemetry;
  fishingLight: FishingLightTelemetry;
  sonar: SonarSnapshot;
  purseSeine: PurseSeineTelemetry;
  port: PortTelemetry;
  economy: EconomyTelemetry;
  rescue: RescueTelemetry;
  weather: WeatherTelemetry;
  upgrades: UpgradeCardSnapshot[];
  steelShip: SteelShipStatus;
  stats: PlayerCareerStats;
  dailyOrders: DailyOrdersState;
  npcBoatCount: number;
  saveStatus: SaveStatusTelemetry;
  cloudSynced: boolean;
  multiplayer: MultiplayerStatusTelemetry;
  voiceTransmitting: boolean;
  voiceStatusMsg: string | null;
  voiceSpeakerMuted: boolean;
  voiceContinuousMode: boolean;
  activeVoiceSpeakers: VoiceSpeakerInfo[];
  nearbyTradeBoat: NearbyTradeCandidate | null;
  localSos: LocalSosTelemetry;
  nearbySosTarget: NearbySosTarget | null;
  incomingTradeInvite: TradeInviteEvent | null;
  pendingTradeTargetCode: string | null;
  sonarVisible: boolean;
  showKeyHints: boolean;
  touchControlsActive: boolean;
  isCompactScreen: boolean;
  isPortraitMobile: boolean;
  onToggleKeyHints: () => void;
  onToggleCamera: () => void;
  onToggleFishingLights: () => void;
  onToggleSonar: () => void;
  onPurseSeineAction: () => void;
  onPurseSeineCancel: () => void;
  onToggleDock: () => void;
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
  onRequestSeaRefuel: () => void;
  onRequestTowToPort: () => void;
  onFastForwardTow: () => void;
  onStartSos: (reason?: string) => void;
  onCancelSos: () => void;
  onAssistSos: (targetId: number) => void;
  onHornChange: (active: boolean) => void;
  onSetThrottleLevel: (notchIndex: number) => void;
  onSetTouchRudder: (dir: -1 | 0 | 1) => void;
  onVoicePttChange: (active: boolean) => void;
  onToggleVoiceSpeaker: () => void;
  onTriggerTrade: () => void;
  onAcceptTradeInvite: (tradeId: string) => void;
  onDeclineTradeInvite: (tradeId: string) => void;
  onCancelPendingTrade: () => void;
}

const CARDINAL_POINTS = [
  { deg: 0, label: 'B' },
  { deg: 45, label: 'ĐB' },
  { deg: 90, label: 'Đ' },
  { deg: 135, label: 'ĐN' },
  { deg: 180, label: 'N' },
  { deg: 225, label: 'TN' },
  { deg: 270, label: 'T' },
  { deg: 315, label: 'TB' },
] as const;

const TELEGRAPH_STEPS = [
  { value: -0.4, label: 'LÙI', activeClass: 'bg-amber-500/90 text-slate-950 border-amber-300' },
  { value: 0.0, label: 'MO', activeClass: 'bg-slate-300/90 text-slate-950 border-white' },
  { value: 0.33, label: '1/3', activeClass: 'bg-sky-400/90 text-slate-950 border-sky-200' },
  { value: 0.66, label: '2/3', activeClass: 'bg-emerald-400/90 text-slate-950 border-emerald-200' },
  { value: 1.0, label: 'HẾT GA', activeClass: 'bg-rose-500/90 text-white border-rose-300' },
] as const;

const SPECIES_LABELS: Record<FishSpeciesId, string> = {
  ca_com: 'Cá cơm',
  ca_nuc: 'Cá nục',
  ca_trich: 'Cá trích',
  ca_ngu: 'Cá ngừ con',
};

const SPECIES_ORDER: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

function getCardinalLabel(headingDeg: number): string {
  const idx = Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return CARDINAL_POINTS[idx].label;
}

function shortestSignedDegDiff(targetDeg: number, currentDeg: number): number {
  let diff = ((targetDeg - currentDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

function formatClock(hours: number): string {
  const normalized = ((hours % 24) + 24) % 24;
  const h = Math.floor(normalized);
  const m = Math.floor((normalized - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatMmSs(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getClockBadge(hours: number): { label: string; isNight: boolean } {
  const h = ((hours % 24) + 24) % 24;
  if (h >= 5.2 && h < 7.0) return { label: 'BÌNH MINH', isNight: false };
  if (h >= 7.0 && h < 16.5) return { label: 'NGÀY', isNight: false };
  if (h >= 16.5 && h < 18.6) return { label: 'HOÀNG HÔN', isNight: false };
  return { label: 'ĐÊM', isNight: true };
}

function getWeatherBadge(state: WeatherStateId): { icon: string; label: string; className: string } {
  switch (state) {
    case 'CALM':
      return {
        icon: '☀️',
        label: 'Biển êm',
        className: 'border-amber-400/30 bg-amber-500/10 text-amber-200',
      };
    case 'BREEZY':
      return {
        icon: '⛅',
        label: 'Gió vừa',
        className: 'border-sky-400/25 bg-sky-500/10 text-sky-200',
      };
    case 'RAIN':
      return {
        icon: '🌧️',
        label: 'Mưa rào',
        className: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
      };
    case 'STORM':
      return {
        icon: '⛈️',
        label: 'Giông bão',
        className: 'animate-pulse border-rose-400/60 bg-rose-500/20 text-rose-200',
      };
  }
}

export function MaritimeHUD({
  timeOfDay,
  navigation,
  fishingLight,
  sonar,
  purseSeine,
  port,
  economy,
  rescue,
  weather,
  upgrades,
  steelShip,
  stats,
  dailyOrders,
  npcBoatCount,
  saveStatus,
  cloudSynced,
  multiplayer,
  voiceTransmitting,
  voiceStatusMsg,
  voiceSpeakerMuted,
  voiceContinuousMode,
  activeVoiceSpeakers,
  nearbyTradeBoat,
  localSos,
  nearbySosTarget,
  incomingTradeInvite,
  pendingTradeTargetCode,
  sonarVisible,
  showKeyHints,
  touchControlsActive,
  isCompactScreen,
  isPortraitMobile,
  onToggleKeyHints,
  onToggleCamera,
  onToggleFishingLights,
  onToggleSonar,
  onPurseSeineAction,
  onPurseSeineCancel,
  onToggleDock,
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
  onRequestSeaRefuel,
  onRequestTowToPort,
  onFastForwardTow,
  onStartSos,
  onCancelSos,
  onAssistSos,
  onHornChange,
  onSetThrottleLevel,
  onSetTouchRudder,
  onVoicePttChange,
  onToggleVoiceSpeaker,
  onTriggerTrade,
  onAcceptTradeInvite,
  onDeclineTradeInvite,
  onCancelPendingTrade,
}: MaritimeHUDProps) {
  const [showHoldDetails, setShowHoldDetails] = useState(false);
  const [showOrdersPopover, setShowOrdersPopover] = useState(false);
  const [vhfOpen, setVhfOpen] = useState(false);
  const [showSavedBadge, setShowSavedBadge] = useState(false);
  const [activeToast, setActiveToast] = useState<CatchSummaryEvent | null>(null);
  const [activeAlert, setActiveAlert] = useState<GameAlertEvent | null>(null);

  // Show faint 2-second "Đã lưu ✓" badge whenever auto-save or manual save triggers
  const saveSeq = saveStatus.saveSeq;
  useEffect(() => {
    if (saveSeq === 0) return;
    setShowSavedBadge(true);
    const timer = window.setTimeout(() => setShowSavedBadge(false), 2100);
    return () => window.clearTimeout(timer);
  }, [saveSeq]);

  // Auto-close manual VHF menu once a rescue dispatch starts, SOS fires, or player docks
  useEffect(() => {
    if (rescue.active || localSos.active || port.isDocked) {
      setVhfOpen(false);
    }
  }, [rescue.active, localSos.active, port.isDocked]);

  // Trigger a 5-second celebratory catch toast whenever a new haul completes
  const lastCatchId = purseSeine.lastCatch?.id ?? 0;
  useEffect(() => {
    if (!purseSeine.lastCatch || lastCatchId === 0) return;
    setActiveToast(purseSeine.lastCatch);
    const timer = window.setTimeout(() => {
      setActiveToast((curr) => (curr?.id === lastCatchId ? null : curr));
    }, 5200);
    return () => window.clearTimeout(timer);
  }, [lastCatchId, purseSeine.lastCatch]);

  // Trigger a 5-second system alert toast (low fuel, out of ice, pier impact, 06:00 market refresh, sales)
  const lastAlertId = economy.lastAlert?.id ?? 0;
  useEffect(() => {
    if (!economy.lastAlert || lastAlertId === 0) return;
    setActiveAlert(economy.lastAlert);
    const timer = window.setTimeout(() => {
      setActiveAlert((curr) => (curr?.id === lastAlertId ? null : curr));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [lastAlertId, economy.lastAlert]);

  const headingRounded = Math.round(navigation.headingDeg) % 360;
  const headingStr = String(headingRounded).padStart(3, '0');
  const cardinal = getCardinalLabel(navigation.headingDeg);
  const clockBadge = getClockBadge(timeOfDay);
  const weatherBadge = getWeatherBadge(weather.current);

  const compassTicks: { deg: number; offsetPct: number; label: string | null; isMajor: boolean }[] =
    [];
  for (let deg = 0; deg < 360; deg += 15) {
    const diff = shortestSignedDegDiff(deg, navigation.headingDeg);
    if (Math.abs(diff) <= 65) {
      const cardinalMatch = CARDINAL_POINTS.find((c) => c.deg === deg);
      compassTicks.push({
        deg,
        offsetPct: 50 + (diff / 65) * 48,
        label: cardinalMatch ? cardinalMatch.label : null,
        isMajor: deg % 45 === 0,
      });
    }
  }

  let activeNotchIdx = 1;
  let bestDist = Infinity;
  TELEGRAPH_STEPS.forEach((step, idx) => {
    const d = Math.abs(step.value - navigation.throttle);
    if (d < bestDist) {
      bestDist = d;
      activeNotchIdx = idx;
    }
  });

  const absKnots = Math.abs(navigation.speedKnots);
  const isAstern = navigation.speedKnots < -0.15;

  const rudderPct = Math.abs(navigation.rudder) * 48;
  const rudderLeftPct = navigation.rudder >= 0 ? 50 : 50 - rudderPct;
  const rudderDeg = Math.round(navigation.rudder * 32);

  const deployedPct = Math.min(
    100,
    Math.round((purseSeine.deployedMeters / purseSeine.maxMeters) * 100),
  );
  const haulPct = Math.min(100, Math.round(purseSeine.haulProgress * 100));
  const holdPct = Math.min(
    100,
    Math.round((purseSeine.hold.usedKg / purseSeine.hold.capacityKg) * 100),
  );

  const fuelPct = Math.min(100, Math.round((economy.fuelLiters / economy.maxFuelLiters) * 100));
  const icePct = Math.min(100, Math.round((economy.iceKg / economy.maxIceKg) * 100));
  const hullPct = Math.min(100, Math.round(economy.hullPct));
  const freshnessPct = Math.round(economy.freshnessPct);
  const completedOrdersCount = dailyOrders.orders.filter((o) => o.completed).length;
  const claimableOrdersCount = dailyOrders.orders.filter((o) => o.completed && !o.claimed).length;
  const totalVesselsOnSea =
    multiplayer.status === 'connected'
      ? multiplayer.onlineCount + npcBoatCount
      : 1 + npcBoatCount;
  const freshnessColor =
    freshnessPct >= 85
      ? 'text-emerald-300'
      : freshnessPct >= 60
        ? 'text-amber-300'
        : 'text-rose-400';

  const alertStyleClass =
    activeAlert?.severity === 'danger'
      ? 'border-rose-400/75 bg-rose-950/90 text-rose-100'
      : activeAlert?.severity === 'warning'
        ? 'border-amber-400/65 bg-amber-950/90 text-amber-100'
        : activeAlert?.severity === 'success'
          ? 'border-emerald-400/65 bg-emerald-950/90 text-emerald-100'
          : 'border-sky-400/60 bg-slate-950/88 text-sky-100';

  const toastSpeciesParts = activeToast
    ? SPECIES_ORDER.filter((sp) => activeToast.bySpeciesKg[sp] > 0).map(
        (sp) => `+${activeToast.bySpeciesKg[sp].toLocaleString('vi-VN')} kg ${SPECIES_LABELS[sp]}`,
      )
    : [];

  // Port anchor icon position along the sliding ±65 deg Compass strip
  const portBearingDiff = shortestSignedDegDiff(port.bearingDeg, navigation.headingDeg);
  const portOnCompassPct =
    Math.abs(portBearingDiff) <= 65 ? 50 + (portBearingDiff / 65) * 48 : null;
  const portDistanceLabel =
    port.distanceMeters >= 1000
      ? `${(port.distanceMeters / 1000).toFixed(1)}km`
      : `${Math.round(port.distanceMeters)}m`;

  return (
    <div className="pointer-events-none fixed inset-0 z-10 select-none">
      {/* TOP-CENTER: Maritime Compass Strip + In-Game Clock + Weather Pill (drops cleanly below toolbar on narrow portrait) */}
      <div
        style={{
          top: isPortraitMobile
            ? 'calc(3.05rem + var(--safe-top))'
            : 'calc(0.5rem + var(--safe-top))',
        }}
        className="fixed left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 sm:gap-2"
      >
        <div
          className={`rounded-xl border border-white/15 bg-slate-950/68 text-slate-100 shadow-xl backdrop-blur-md ${
            isCompactScreen ? 'w-[min(92vw,16.5rem)] px-2 py-1' : 'w-[27.5rem] px-3 py-2'
          }`}
        >
          <div className="flex items-center justify-between gap-1 pb-0.5">
            <div className="flex items-center gap-1">
              <span
                className={`font-mono font-bold tracking-wider text-sky-300 tabular-nums ${
                  isCompactScreen ? 'text-xs' : 'text-sm'
                }`}
              >
                {headingStr}°
              </span>
              <span className="rounded bg-white/10 px-1 py-0.5 text-[10px] font-semibold text-amber-300">
                {cardinal}
              </span>
              <span
                className="rounded border border-sky-400/25 bg-sky-500/10 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-300 tabular-nums"
                title={`Hướng về ${port.portName}: ${Math.round(port.bearingDeg)}°`}
              >
                ⚓{portDistanceLabel}
              </span>
              <span
                className={`rounded border px-1 py-0.5 text-[9px] font-semibold tabular-nums ${
                  multiplayer.status === 'connected'
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                    : multiplayer.status === 'connecting' || multiplayer.status === 'reconnecting'
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                      : 'border-slate-500/35 bg-slate-800/60 text-slate-400'
                }`}
                title={
                  multiplayer.status === 'connected'
                    ? `Đang kết nối Multiplayer (${multiplayer.onlineCount} thuyền trưởng Online + ${npcBoatCount} tàu NPC)`
                    : multiplayer.status === 'reconnecting'
                      ? 'Mất kết nối tạm thời — đang tự kết nối lại'
                      : `Chế độ Offline (${totalVesselsOnSea} tàu trên biển cùng đội NPC)`
                }
              >
                {multiplayer.status === 'connected'
                  ? isCompactScreen
                    ? `🟢${totalVesselsOnSea}`
                    : `🟢 ${totalVesselsOnSea} tàu ngoài khơi`
                  : multiplayer.status === 'connecting' || multiplayer.status === 'reconnecting'
                    ? isCompactScreen
                      ? '🟡…'
                      : '🟡 Đang nối...'
                    : isCompactScreen
                      ? `⛵${totalVesselsOnSea}`
                      : `⛵ ${totalVesselsOnSea} tàu (Offline)`}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <span
                className={`rounded-md border px-1 py-0.5 text-[9px] font-semibold ${weatherBadge.className}`}
                title={weatherBadge.label}
              >
                {weatherBadge.icon}
                {!isCompactScreen && ` ${weatherBadge.label}`}
              </span>

              <div className="flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px]">
                {!isCompactScreen &&
                  (clockBadge.isNight ? (
                    <svg
                      className="h-3.5 w-3.5 text-sky-300"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
                    </svg>
                  ) : (
                    <svg
                      className="h-3.5 w-3.5 text-amber-300"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="4" fill="currentColor" />
                      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
                    </svg>
                  ))}
                <span className="font-mono font-bold text-slate-100 tabular-nums">
                  {formatClock(timeOfDay)}
                </span>
              </div>
            </div>
          </div>

          <div
            className={`relative overflow-hidden border-t border-white/10 ${
              isCompactScreen ? 'h-4' : 'h-6'
            }`}
          >
            <div className="absolute top-0 left-1/2 z-10 h-2 w-0.5 -translate-x-1/2 bg-amber-400" />
            {portOnCompassPct !== null && (
              <div
                style={{ left: `${portOnCompassPct}%` }}
                className="absolute top-0 z-10 -translate-x-1/2 text-[11px] leading-none text-sky-300 drop-shadow"
              >
                ⚓
              </div>
            )}
            {compassTicks.map((tick) => (
              <div
                key={tick.deg}
                style={{ left: `${tick.offsetPct}%` }}
                className="absolute top-0 flex -translate-x-1/2 flex-col items-center"
              >
                <div
                  className={
                    tick.isMajor ? 'h-2 w-px bg-slate-200/80' : 'h-1.5 w-px bg-slate-500/70'
                  }
                />
                {tick.label ? (
                  <span
                    className={`mt-0.5 text-[10px] font-bold ${
                      tick.label === 'B' ? 'text-rose-400' : 'text-slate-200'
                    }`}
                  >
                    {tick.label}
                  </span>
                ) : (
                  <span className="mt-0.5 font-mono text-[8px] text-slate-500">
                    {String(tick.deg).padStart(3, '0')}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Compact 2-Phase Fish Market Surge Badge (stacks cleanly under Compass; never overlaps Sonar on mobile) */}
        {economy.marketEvent.phase === 'ANNOUNCED' && (
          <div className="max-w-[min(92vw,26rem)] truncate rounded-full border border-amber-400/65 bg-amber-950/88 px-2.5 py-0.5 text-center text-[10px] font-bold text-amber-200 shadow-lg backdrop-blur-md">
            📢 {isCompactScreen ? 'Sắp gom mạnh' : '1p nữa gom mạnh'}{' '}
            <span className="text-white">{economy.marketEvent.surgeSpeciesName}</span> (+
            {economy.marketEvent.surgeBonusPct}%) ·{' '}
            <span className="font-mono text-amber-300 tabular-nums">
              {formatMmSs(economy.marketEvent.remainingSeconds)}
            </span>
          </div>
        )}
        {economy.marketEvent.phase === 'SURGE' && (
          <div className="max-w-[min(92vw,27rem)] truncate rounded-full border border-emerald-400/65 bg-emerald-950/90 px-2.5 py-0.5 text-center text-[10px] font-bold text-emerald-200 shadow-lg backdrop-blur-md">
            🔥 Sốt giá:{' '}
            <span className="text-amber-300">
              {economy.marketEvent.surgeSpeciesName} +{economy.marketEvent.surgeBonusPct}%
            </span>
            {!isCompactScreen && economy.marketEvent.glutSpeciesName && (
              <span className="text-rose-300">
                {' '}
                · {economy.marketEvent.glutSpeciesName} -{economy.marketEvent.glutDiscountPct}%
              </span>
            )}{' '}
            ·{' '}
            <span className="font-mono text-white tabular-nums">
              {formatMmSs(economy.marketEvent.remainingSeconds)}
            </span>
          </div>
        )}

        {/* Active VHF Walkie-Talkie Status & Live Broadcast Indicators */}
        {multiplayer.status === 'connected' && (
          <div className="flex flex-wrap items-center justify-center gap-1">
            <span className="rounded-full border border-emerald-400/50 bg-emerald-950/85 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-200 shadow backdrop-blur-md">
              VHF: Sẵn sàng
            </span>
            {voiceTransmitting && (
              <span className="animate-pulse rounded-full border border-emerald-300/75 bg-emerald-950/90 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200 shadow-lg backdrop-blur-md">
                🎙 Đang thu âm...
              </span>
            )}
            {!voiceTransmitting && voiceStatusMsg && (
              <span className="rounded-full border border-sky-300/70 bg-sky-950/90 px-2.5 py-0.5 text-[10px] font-bold text-sky-100 shadow-lg backdrop-blur-md">
                {voiceStatusMsg}
              </span>
            )}
            {activeVoiceSpeakers.slice(0, 3).map((sp) => (
              <span
                key={sp.playerId}
                className="animate-pulse rounded-full border border-teal-300/70 bg-teal-950/88 px-2.5 py-0.5 text-[10px] font-bold text-teal-100 shadow-lg backdrop-blur-md"
              >
                📻 [{sp.boatCode}] đang phát bộ đàm...
              </span>
            ))}
          </div>
        )}

        {/* Incoming Tropical Storm Forecast Banner (45s countdown warning) */}
        {weather.stormWarningSeconds > 0 && (
          <div className="animate-pulse rounded-xl border border-amber-400/75 bg-amber-950/90 px-4 py-1.5 text-center text-xs font-bold text-amber-200 shadow-2xl backdrop-blur-md">
            ⚠️ Đài khí tượng: Dự kiến GIÔNG BÃO đổ bộ sau{' '}
            <span className="font-mono text-white tabular-nums">
              {weather.stormWarningSeconds}s
            </span>{' '}
            — Về cảng trú bão hoặc chuẩn bị đón sóng!
          </div>
        )}

        {/* 5-second Catch Summary Toast after each haul */}
        {activeToast && (
          <div
            className={`max-w-md rounded-xl border px-4 py-2.5 text-center shadow-2xl backdrop-blur-md transition ${
              activeToast.wasEmpty
                ? 'border-amber-400/45 bg-slate-950/85 text-amber-200'
                : 'border-emerald-400/55 bg-slate-950/88 text-emerald-100'
            }`}
          >
            {activeToast.wasEmpty ? (
              <div className="text-xs font-medium">
                Mẻ lưới trống — Hãy bật đèn [L] gom cá dày hơn trước khi vây!
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-sm font-bold text-emerald-300">
                  🎉 Thu hoạch mẻ lưới: +{activeToast.totalKg.toLocaleString('vi-VN')} kg!
                </div>
                {toastSpeciesParts.length > 0 && (
                  <div className="text-[11px] text-slate-200">
                    {toastSpeciesParts.join(' · ')}
                  </div>
                )}
                {activeToast.goldenKg && activeToast.goldenKg > 0 && (
                  <div className="inline-block rounded-full border border-amber-300/80 bg-amber-500/25 px-2.5 py-0.5 text-[10px] font-black text-amber-200">
                    ✨ Luồng Cá Hoàng Kim: +{activeToast.goldenKg.toLocaleString('vi-VN')} kg (Bán ×1.8 giá!)
                  </div>
                )}
                {activeToast.highlights && activeToast.highlights.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-1 pt-0.5">
                    {activeToast.highlights.map((hl) => (
                      <span
                        key={`${hl.speciesId}_${hl.isNewSpecies ? 'new' : 'rec'}`}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-black tracking-wide ${
                          hl.isNewSpecies
                            ? 'border-emerald-300/80 bg-emerald-500/25 text-emerald-200'
                            : 'border-amber-300/85 bg-amber-500/25 text-amber-200'
                        }`}
                      >
                        {hl.isNewSpecies ? '✨ MỚI!' : '🏆 KỶ LỤC!'} {hl.speciesName} (
                        {hl.haulKg.toLocaleString('vi-VN')} kg)
                      </span>
                    ))}
                  </div>
                )}
                {activeToast.holdFullClipped && (
                  <div className="text-[10px] font-semibold text-amber-300">
                    Hầm cá đã đầy ({purseSeine.hold.capacityKg.toLocaleString('vi-VN')} kg)!
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Elevated System Alert Toast (z-40 so sale/resupply confirmations remain crisp above PortOverlay) */}
      {activeAlert && (
        <div
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
            port.isDocked ? 'top-5' : 'top-24'
          }`}
        >
          <div
            className={`max-w-lg rounded-xl border px-4 py-2 text-center text-xs font-semibold shadow-2xl backdrop-blur-md transition ${alertStyleClass}`}
          >
            {activeAlert.message}
          </div>
        </div>
      )}

      {/* TOP-RIGHT: Heading-Up 2D Marine Sonar Radar (auto-compacts on small screens / touch) */}
      <SonarHUD
        sonar={sonar}
        visible={sonarVisible}
        compact={isCompactScreen || touchControlsActive}
        onToggleVisible={onToggleSonar}
      />

      {/* BOTTOM-CENTER: Emergency Rescue + Docking Prompt + Purse-Seine Control Bar */}
      <div
        style={{ bottom: 'calc(0.5rem + var(--safe-bottom))' }}
        className="fixed left-1/2 -translate-x-1/2"
      >
        <div className="pointer-events-auto flex flex-col items-center gap-1.5">
          {/* Live VHF Channel 16 Rescue Progress & Optional Fast-Forward Bar */}
          {rescue.active && (
            <div className="w-[min(92vw,24rem)] rounded-xl border border-orange-400/70 bg-slate-950/90 px-3 py-2 text-slate-100 shadow-2xl backdrop-blur-md sm:px-4 sm:py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-orange-300">
                  <span className="h-2.5 w-2.5 animate-ping rounded-full bg-orange-400" />
                  <span>📻 VHF Kênh 16</span>
                </div>
                {rescue.canFastForward && (
                  <button
                    type="button"
                    onClick={onFastForwardTow}
                    className="cursor-pointer rounded-md border border-emerald-300/80 bg-emerald-500/85 px-2.5 py-0.5 text-[11px] font-bold text-slate-950 shadow transition hover:bg-emerald-400"
                  >
                    ⏩ Tua nhanh vào bến
                  </button>
                )}
              </div>
              <div className="mt-1 text-xs font-medium text-slate-100">{rescue.statusMessage}</div>
              {(rescue.phase === 'REFUELING' || rescue.phase === 'HOOKING') && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${Math.round(rescue.actionProgress * 100)}%` }}
                    className="h-full rounded-full bg-gradient-to-r from-orange-400 to-amber-300 transition-[width] duration-100"
                  />
                </div>
              )}
            </div>
          )}

          {/* Active Local SOS Distress Flare Status Bar (2 clear actions: Cancel SOS or Call Quỳnh Lập Tow) */}
          {!port.isDocked && !rescue.active && localSos.active && (
            <div className="w-[min(92vw,25rem)] rounded-2xl border-2 border-rose-400/85 bg-rose-950/92 px-3 py-2.5 text-slate-100 shadow-2xl backdrop-blur-md">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-black text-rose-200">
                  <span className="h-2.5 w-2.5 animate-ping rounded-full bg-rose-400" />
                  <span>🆘 ĐANG PHÁT SOS ({localSos.reason})</span>
                </div>
                <span className="font-mono text-[10px] text-rose-300/90 tabular-nums">
                  {Math.floor(localSos.elapsedSeconds)}s
                </span>
              </div>
              <div className="mt-1 text-[11px] text-rose-100/95">
                {localSos.npcRescuerName ? (
                  <>
                    🚤 Tàu <strong className="font-mono">{localSos.npcRescuerBoatCode}</strong> (
                    {localSos.npcRescuerName}) đang chạy qua tiếp dầu (còn{' '}
                    <strong className="font-mono">{localSos.npcRescuerDistMeters}m</strong>)...
                  </>
                ) : (
                  'Pháo sáng đỏ đã bắn lên trời — Đang chờ tàu quanh đây hoặc đội tàu Quỳnh Lập ứng cứu...'
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={onCancelSos}
                  className="cursor-pointer rounded-lg border border-white/20 bg-slate-900/85 px-2.5 py-1.5 text-[11px] font-bold text-slate-100 transition hover:bg-slate-800"
                >
                  ❌ Hủy SOS
                </button>
                <button
                  type="button"
                  onClick={onRequestTowToPort}
                  className="flex-1 cursor-pointer rounded-lg border border-amber-300/75 bg-amber-500/85 px-2.5 py-1.5 text-[11px] font-black text-slate-950 shadow transition hover:bg-amber-400"
                >
                  ⚓ Gọi tàu cứu hộ Cảng cá Quỳnh Lập ({rescue.towFeeVnd.toLocaleString('vi-VN')} đ)
                </button>
              </div>
            </div>
          )}

          {/* Nearby Distressed Online Vessel Rescue Action (clickable on BOTH Desktop & Mobile!) */}
          {!port.isDocked && !rescue.active && nearbySosTarget && (
            <button
              type="button"
              onClick={() => onAssistSos(nearbySosTarget.playerId)}
              className="pointer-events-auto animate-bounce cursor-pointer rounded-2xl border-2 border-emerald-300/90 bg-gradient-to-r from-rose-600 to-emerald-600 px-4 py-2 text-xs font-black text-white shadow-2xl transition hover:brightness-110 active:scale-95"
            >
              🚑 Cứu hộ <span className="font-mono">{nearbySosTarget.boatCode}</span> (+500.000đ) ·{' '}
              {Math.round(nearbySosTarget.distanceMeters)}m
            </button>
          )}

          {/* VHF Channel 16 Dispatch Card (auto-opens when out of Diesel, or toggled manually via VHF 16) */}
          {!port.isDocked && !rescue.active && !localSos.active && (economy.fuelOut || vhfOpen) && (
            <div className="max-h-[70dvh] w-[min(92vw,24rem)] overflow-y-auto rounded-2xl border border-orange-400/65 bg-slate-950/94 p-3 text-slate-100 shadow-2xl backdrop-blur-md sm:p-3.5">
              <div className="mb-2 flex items-center justify-between border-b border-white/10 pb-2">
                <div>
                  <div className="text-xs font-bold text-orange-300">
                    📻 Bộ đàm VHF Kênh 16 — Cứu hộ Hàng hải
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {economy.fuelOut
                      ? 'Bình dầu Diesel đã cạn (0 L) — Bắn pháo sáng SOS hoặc gọi tàu SAR-37'
                      : 'Kênh khẩn cấp · Phát SOS cầu cứu tàu gần nhất hoặc gọi tàu Cảng cá Quỳnh Lập'}
                  </div>
                </div>
                {!economy.fuelOut && (
                  <button
                    type="button"
                    onClick={() => setVhfOpen(false)}
                    className="cursor-pointer rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-white/15"
                  >
                    Đóng
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {/* Primary SOS Distress Flare Signal (Other online players + Quỳnh Lập NPC boats rescue!) */}
                <button
                  type="button"
                  onClick={() => onStartSos()}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-2 border-rose-400/80 bg-rose-600/25 px-3 py-2 text-left transition hover:border-rose-300 hover:bg-rose-600/40"
                >
                  <div>
                    <div className="text-xs font-black text-rose-200">
                      🆘 Phát tín hiệu Cứu hộ (SOS)
                    </div>
                    <div className="text-[10px] text-rose-100/90">
                      Bắn pháo sáng đỏ 3D &amp; phát SOS cho tàu quanh đây / tàu Quỳnh Lập tới cứu!
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-rose-300/60 bg-rose-950/85 px-2 py-1 font-mono text-[10px] font-black text-emerald-300">
                    Miễn phí
                  </span>
                </button>

                {/* Mode A: Refuel at Sea */}
                <button
                  type="button"
                  disabled={
                    economy.hullPct <= 0 || economy.fuelLiters >= economy.maxFuelLiters - 1
                  }
                  onClick={onRequestSeaRefuel}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                    economy.hullPct > 0 && economy.fuelLiters < economy.maxFuelLiters - 1
                      ? 'cursor-pointer border-sky-400/55 bg-sky-500/15 hover:border-sky-300 hover:bg-sky-500/25'
                      : 'cursor-not-allowed border-white/10 bg-white/5 opacity-50'
                  }`}
                >
                  <div>
                    <div className="text-xs font-bold text-sky-200">
                      ⛽ Gọi tàu tiếp dầu SAR-37 tại chỗ
                    </div>
                    <div className="text-[10px] text-slate-300">
                      {economy.moneyVnd >= rescue.refuelFeeVnd
                        ? 'SAR-37 áp mạn bơm 80 L dầu ngay giữa biển'
                        : 'Không đủ 600k — Vẫn hỗ trợ bơm 50 L theo số dư'}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-sky-300/40 bg-slate-900/80 px-2 py-1 font-mono text-[11px] font-bold text-amber-300 tabular-nums">
                    {rescue.refuelFeeVnd.toLocaleString('vi-VN')} đ
                  </span>
                </button>

                {/* Mode B: Tow to Port */}
                <button
                  type="button"
                  onClick={onRequestTowToPort}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-orange-400/60 bg-orange-500/15 px-3 py-2 text-left transition hover:border-orange-300 hover:bg-orange-500/25"
                >
                  <div>
                    <div className="text-xs font-bold text-orange-200">
                      ⚓ Gọi tàu cứu hộ Cảng cá Quỳnh Lập
                    </div>
                    <div className="text-[10px] text-slate-300">
                      Móc cáp 3D kéo tàu về bến Cảng cá Quỳnh Lập (+40 L dầu dự phòng)
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-orange-300/40 bg-slate-900/80 px-2 py-1 font-mono text-[11px] font-bold text-amber-300 tabular-nums">
                    {rescue.towFeeVnd.toLocaleString('vi-VN')} đ
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Hull Damage Speed-Limit Warning Banner */}
          {!port.isDocked && !rescue.active && economy.hullDamagedSlowdown && !economy.fuelOut && (
            <div className="rounded-lg border border-rose-400/65 bg-rose-950/88 px-3 py-1 text-[11px] font-semibold text-rose-200 shadow-lg backdrop-blur-md">
              ⚠ Vỏ tàu hư hại ({hullPct}%) — Tốc độ giới hạn 75%, hãy về cảng sửa tàu!
            </div>
          )}

          {/* Incoming Alongside Trade Invite Popover */}
          {incomingTradeInvite && !port.isDocked && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-teal-300/80 bg-slate-950/92 px-3.5 py-2 text-xs text-slate-100 shadow-2xl backdrop-blur-md">
              <span className="font-semibold text-teal-200">
                🤝 Tàu <span className="font-mono text-white">{incomingTradeInvite.boatCode}</span>{' '}
                ({incomingTradeInvite.displayName}) muốn trao đổi áp mạn
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onAcceptTradeInvite(incomingTradeInvite.tradeId)}
                  className="cursor-pointer rounded-lg border border-emerald-300/80 bg-emerald-500/85 px-2.5 py-1 text-[11px] font-bold text-slate-950 transition hover:bg-emerald-400"
                >
                  Chấp nhận
                </button>
                <button
                  type="button"
                  onClick={() => onDeclineTradeInvite(incomingTradeInvite.tradeId)}
                  className="cursor-pointer rounded-lg border border-rose-400/50 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/35"
                >
                  Từ chối
                </button>
              </div>
            </div>
          )}

          {/* Pending Sent Trade Invite Banner */}
          {pendingTradeTargetCode && !incomingTradeInvite && !port.isDocked && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-sky-400/50 bg-slate-950/88 px-3 py-1.5 text-[11px] text-sky-200 shadow-xl backdrop-blur-md">
              <span>
                ⏳ Đang chờ tàu <strong className="font-mono">{pendingTradeTargetCode}</strong> chấp
                nhận trao đổi...
              </span>
              <button
                type="button"
                onClick={onCancelPendingTrade}
                className="cursor-pointer rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-200 hover:bg-rose-500/35"
              >
                Hủy
              </button>
            </div>
          )}

          {/* Nearby Online Vessel Alongside Trade Prompt (Desktop; Mobile shows button in TouchControls) */}
          {!touchControlsActive &&
            multiplayer.status === 'connected' &&
            nearbyTradeBoat &&
            !incomingTradeInvite &&
            !pendingTradeTargetCode &&
            !port.isDocked && (
              <button
                type="button"
                onClick={onTriggerTrade}
                className="pointer-events-auto cursor-pointer rounded-xl border border-teal-300/80 bg-teal-950/90 px-4 py-1.5 text-xs font-bold text-teal-100 shadow-xl backdrop-blur-md transition hover:bg-teal-800/90"
              >
                🤝 Gần tàu <span className="font-mono">{nearbyTradeBoat.boatCode}</span> (
                {Math.round(nearbyTradeBoat.distanceMeters)}m) — Bấm [K] để mời trao đổi áp mạn
              </button>
            )}

          {/* Docking Prompt (Desktop bar; TouchControls shows its own thumb Dock button on mobile) */}
          {!touchControlsActive && !port.isDocked && port.canDock && (
            <button
              type="button"
              onClick={onToggleDock}
              className="cursor-pointer rounded-xl border border-sky-300/80 bg-sky-950/90 px-4 py-1.5 text-xs font-bold text-sky-100 shadow-xl backdrop-blur-md transition hover:bg-sky-800/90"
            >
              ⚓ Đã vào bến {port.portName} — Bấm [E] để cập cảng
            </button>
          )}
          {!port.isDocked && port.inDockingZone && !port.canDock && (
            <div className="rounded-lg border border-amber-400/50 bg-slate-950/85 px-3 py-1 text-[11px] font-medium text-amber-200 shadow backdrop-blur-md">
              Đã vào vùng neo đậu — Giảm tốc dưới 2.5 knots để cập cảng
            </div>
          )}

          {/* Dynamic Prompt Banner when ready to close or running low on net */}
          {purseSeine.phase === 'DEPLOYING' && purseSeine.canClose && (
            <div className="animate-pulse rounded-lg border border-emerald-400/80 bg-emerald-950/90 px-3.5 py-1.5 text-xs font-bold text-emerald-200 shadow-xl backdrop-blur-md">
              {touchControlsActive
                ? 'Đủ tầm khép vòng — Bấm nút [Khép!] bên phải!'
                : purseSeine.distanceToHeadBuoy <= 14
                  ? 'Rất gần phao đầu — Bấm [F] để chốt khép vòng & kéo cá ngay!'
                  : 'Đủ tầm khép vòng — Bấm [F] để khép vòng & kéo lưới!'}
            </div>
          )}
          {purseSeine.phase === 'DEPLOYING' && purseSeine.lowNetWarning && (
            <div className="rounded-lg border border-amber-400/70 bg-amber-950/85 px-3 py-1 text-xs font-semibold text-amber-200 shadow-lg backdrop-blur-md">
              Sắp hết lưới ({Math.round(purseSeine.deployedMeters)}m/{purseSeine.maxMeters}m) — Quay về phao đầu!
            </div>
          )}

          {/* Hide redundant IDLE Deploy button when TouchControls already provides the big thumb Net button */}
          {(!touchControlsActive || purseSeine.phase !== 'IDLE') && (
            <div className="rounded-xl border border-white/15 bg-slate-950/75 px-3.5 py-2.5 text-slate-100 shadow-2xl backdrop-blur-md">
            {purseSeine.phase === 'IDLE' && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onPurseSeineAction}
                  className="cursor-pointer rounded-lg border border-amber-400/50 bg-amber-500/20 px-4 py-1.5 text-xs font-bold text-amber-200 shadow transition hover:bg-amber-500/35 hover:text-white"
                >
                  Thả lưới vây <span className="font-mono text-[11px] opacity-80">[F]</span>
                </button>
              </div>
            )}

            {purseSeine.phase === 'DEPLOYING' && (
              <div className="w-[min(86vw,20rem)] space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                  <span className="font-semibold text-amber-300">
                    Đã thả: {Math.round(purseSeine.deployedMeters)}m / {purseSeine.maxMeters}m
                  </span>
                  <span className="text-white/25">·</span>
                  <span
                    className={`font-mono font-semibold ${
                      purseSeine.canClose ? 'text-emerald-300' : 'text-slate-300'
                    }`}
                  >
                    Cách phao đầu: {Math.round(purseSeine.distanceToHeadBuoy)}m
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${deployedPct}%` }}
                    className={`h-full rounded-full transition-[width] duration-150 ${
                      purseSeine.canClose
                        ? 'bg-emerald-400'
                        : purseSeine.lowNetWarning
                          ? 'bg-rose-400'
                          : 'bg-amber-400'
                    }`}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={onPurseSeineAction}
                    disabled={!purseSeine.canClose}
                    className={`flex-1 rounded-md border px-2.5 py-1 text-[11px] font-bold transition ${
                      purseSeine.canClose
                        ? 'cursor-pointer border-emerald-300 bg-emerald-500/85 text-slate-950 shadow-md shadow-emerald-500/30 hover:bg-emerald-400'
                        : 'cursor-not-allowed border-white/10 bg-white/5 text-slate-500'
                    }`}
                  >
                    [F] Khép vòng &amp; Kéo lưới!
                  </button>
                  <button
                    type="button"
                    onClick={onPurseSeineCancel}
                    className="cursor-pointer rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/30"
                  >
                    Hủy [G]
                  </button>
                </div>
              </div>
            )}

            {(purseSeine.phase === 'CLOSING' || purseSeine.phase === 'HAULING') && (
              <div className="w-[min(86vw,18rem)] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-sky-300">
                    {purseSeine.phase === 'CLOSING'
                      ? 'Đang rút chì khép đáy lưới...'
                      : `Đang kéo tời... ${haulPct}%`}
                  </span>
                  {purseSeine.trappedKg > 0 && (
                    <span className="font-mono text-[11px] font-bold text-emerald-300">
                      ~{purseSeine.trappedKg} kg
                    </span>
                  )}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    style={{ width: `${haulPct}%` }}
                    className="h-full rounded-full bg-gradient-to-r from-sky-400 via-teal-400 to-emerald-400 transition-[width] duration-100"
                  />
                </div>
              </div>
            )}
            </div>
          )}
        </div>
      </div>

      {/* BOTTOM-LEFT: Survival Resources Strip, Fish Hold, Action Pills & Desktop Key Hints */}
      <div
        style={{
          bottom: 'calc(0.5rem + var(--safe-bottom))',
          left: 'calc(0.5rem + var(--safe-left))',
        }}
        className={`fixed flex flex-col items-start gap-1 sm:gap-2 ${
          isPortraitMobile ? 'max-w-[50vw]' : 'max-w-[46vw] sm:max-w-none'
        }`}
      >
        {/* Low Fuel / Low Ice Return-to-Port Visual Alert Strip (< 25%) */}
        {!port.isDocked && !rescue.active && !economy.fuelOut && fuelPct < 25 && (
          <div className="pointer-events-none animate-pulse rounded-lg border border-amber-400/75 bg-amber-950/90 px-2.5 py-1 text-[10px] font-bold text-amber-200 shadow-lg backdrop-blur-md">
            ⚠️ Cẩn thận: Dầu sắp cạn ({fuelPct}%), nên quay về cảng!
          </div>
        )}
        {!port.isDocked &&
          !rescue.active &&
          !economy.fuelOut &&
          fuelPct >= 25 &&
          purseSeine.hold.usedKg > 0 &&
          icePct < 25 && (
            <div className="pointer-events-none animate-pulse rounded-lg border border-cyan-400/70 bg-cyan-950/90 px-2.5 py-1 text-[10px] font-bold text-cyan-200 shadow-lg backdrop-blur-md">
              🧊 Đá lạnh sắp hết ({icePct}%), nên về cảng bán cá sớm!
            </div>
          )}

        {/* Compact Glassmorphism Survival Resources Bar (Money, Diesel, Ice, Hull) */}
        <div
          className={`pointer-events-auto rounded-xl border border-white/15 bg-slate-950/75 text-slate-200 shadow-xl backdrop-blur-md ${
            isPortraitMobile
              ? 'w-[46vw] max-w-44 px-2 py-1 text-[9px]'
              : touchControlsActive || isCompactScreen
                ? 'w-52 px-2 py-1 text-[10px]'
                : 'w-80 px-3 py-2 text-[11px]'
          }`}
        >
          <div className="mb-1.5 flex items-center justify-between border-b border-white/10 pb-1">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
                Vốn &amp; Sinh tồn
              </span>
              {showSavedBadge && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                    cloudSynced
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  {cloudSynced ? '☁️ Đã lưu Cloud' : 'Đã lưu ✓'}
                </span>
              )}
            </div>
            <span className="font-mono text-xs font-bold text-amber-300 tabular-nums">
              {economy.moneyVnd.toLocaleString('vi-VN')} đ
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {/* Fuel Bar */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-300">Dầu</span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    fuelPct < 10
                      ? 'animate-pulse text-rose-400'
                      : fuelPct < 25
                        ? 'text-amber-300'
                        : 'text-sky-300'
                  }`}
                >
                  {fuelPct}%
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  style={{ width: `${fuelPct}%` }}
                  className={`h-full rounded-full transition-[width] ${
                    fuelPct < 10
                      ? 'animate-pulse bg-rose-500'
                      : fuelPct < 25
                        ? 'bg-amber-400'
                        : 'bg-sky-400'
                  }`}
                />
              </div>
            </div>

            {/* Ice Bar */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-300">Đá lạnh</span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    icePct <= 0
                      ? 'text-rose-400'
                      : icePct < 20
                        ? 'text-amber-300'
                        : 'text-cyan-300'
                  }`}
                >
                  {icePct}%
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  style={{ width: `${icePct}%` }}
                  className={`h-full rounded-full transition-[width] ${
                    icePct <= 0
                      ? 'bg-rose-500'
                      : icePct < 20
                        ? 'bg-amber-400'
                        : 'bg-cyan-400'
                  }`}
                />
              </div>
            </div>

            {/* Hull Bar */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-300">Thân tàu</span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    hullPct < 35
                      ? 'animate-pulse text-rose-400'
                      : hullPct < 70
                        ? 'text-amber-300'
                        : 'text-emerald-300'
                  }`}
                >
                  {hullPct}%
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  style={{ width: `${hullPct}%` }}
                  className={`h-full rounded-full transition-[width] ${
                    hullPct < 35
                      ? 'bg-rose-500'
                      : hullPct < 70
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Expandable Daily Orders Popover */}
        {showOrdersPopover && dailyOrders.orders.length > 0 && (
          <div className="pointer-events-auto w-64 space-y-2 rounded-xl border border-amber-400/40 bg-slate-950/92 p-2.5 text-xs text-slate-200 shadow-2xl backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-white/10 pb-1">
              <span className="font-bold text-amber-300">📋 Đơn hàng hằng ngày</span>
              <button
                type="button"
                onClick={() => setShowOrdersPopover(false)}
                className="cursor-pointer rounded px-1 text-[10px] text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            {dailyOrders.orders.map((ord) => {
              const pct = Math.min(100, Math.round((ord.progress / Math.max(1, ord.target)) * 100));
              return (
                <div key={ord.id} className="space-y-1 rounded-lg border border-white/10 bg-slate-900/75 p-2 text-[10px]">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-white">{ord.title}</span>
                    <span className="shrink-0 font-mono font-bold text-amber-300">
                      +{(ord.rewardVnd / 1000).toLocaleString('vi-VN')}k
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[9px] text-slate-400">
                    <span>
                      {ord.progress}/{ord.target}
                      {ord.kind === 'deliver_species' || ord.kind === 'total_sell_kg'
                        ? ' kg'
                        : ' chuyến'}
                    </span>
                    <span>{ord.claimed ? '✓ Đã nhận' : ord.completed ? 'Sẵn sàng nhận!' : `${pct}%`}</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-slate-800">
                    <div
                      style={{ width: `${pct}%` }}
                      className={`h-full rounded-full ${ord.completed ? 'bg-amber-400' : 'bg-sky-400'}`}
                    />
                  </div>
                  {ord.completed && !ord.claimed && (
                    <button
                      type="button"
                      onClick={() => onClaimDailyOrder(ord.id)}
                      className="mt-1 w-full cursor-pointer rounded bg-amber-400 py-1 text-[10px] font-black text-slate-950 hover:bg-amber-300"
                    >
                      🎁 Nhận thưởng
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Expandable Fish Hold Breakdown Popover */}
        {showHoldDetails && (
          <div className="pointer-events-auto w-60 rounded-xl border border-white/15 bg-slate-950/85 p-3 text-xs text-slate-200 shadow-2xl backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between border-b border-white/10 pb-1">
              <span className="font-semibold text-teal-300">Hầm cá trên tàu</span>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums">{holdPct}%</span>
            </div>
            <div className="space-y-1">
              {SPECIES_ORDER.map((sp) => (
                <div key={sp} className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">{SPECIES_LABELS[sp]}</span>
                  <span className="font-mono font-semibold text-slate-100 tabular-nums">
                    {purseSeine.hold.bySpeciesKg[sp].toLocaleString('vi-VN')} kg
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
          {/* Fish Hold Compact Pill + Freshness Indicator when carrying fish */}
          <button
            type="button"
            onClick={() => setShowHoldDetails((prev) => !prev)}
            onMouseEnter={() => setShowHoldDetails(true)}
            onMouseLeave={() => setShowHoldDetails(false)}
            className={`cursor-pointer rounded-lg border border-teal-400/35 bg-slate-950/75 font-semibold text-teal-200 shadow-lg backdrop-blur-md transition hover:border-teal-300/60 hover:bg-slate-900/90 ${
              isCompactScreen ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
            }`}
          >
            {isCompactScreen ? 'Cá:' : 'Hầm cá:'}{' '}
            <span className="font-mono text-white tabular-nums">
              {purseSeine.hold.usedKg.toLocaleString('vi-VN')}
              {!isCompactScreen && ` / ${purseSeine.hold.capacityKg.toLocaleString('vi-VN')}`} kg
            </span>
            {purseSeine.hold.usedKg > 0 && (
              <span className={`ml-1 font-mono text-[9px] ${freshnessColor}`}>
                · {freshnessPct}%
              </span>
            )}
          </button>

          {/* Compact Daily Orders Badge */}
          {dailyOrders.orders.length > 0 && (
            <button
              type="button"
              onClick={() => setShowOrdersPopover((prev) => !prev)}
              className={`cursor-pointer rounded-lg border font-semibold shadow-lg backdrop-blur-md transition ${
                isCompactScreen ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
              } ${
                claimableOrdersCount > 0
                  ? 'animate-pulse border-amber-300/80 bg-amber-500/25 text-amber-100'
                  : 'border-white/15 bg-slate-950/75 text-amber-200 hover:border-amber-400/50'
              }`}
              title="Đơn hàng hằng ngày tại Cảng cá Quỳnh Lập"
            >
              📋{isCompactScreen ? '' : ' Đơn:'} {completedOrdersCount}/{dailyOrders.orders.length}
              {claimableOrdersCount > 0 && ' 🎁'}
            </button>
          )}

          {!touchControlsActive && (
            <>
              <button
                type="button"
                onClick={onToggleFishingLights}
                disabled={economy.fuelOut && !fishingLight.isOn}
                title={economy.fuelOut ? 'Hết dầu Diesel — không thể bật đèn đánh cá' : undefined}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold shadow-lg backdrop-blur-md transition ${
                  economy.fuelOut && !fishingLight.isOn
                    ? 'cursor-not-allowed border-white/10 bg-slate-950/50 text-slate-500'
                    : fishingLight.isOn
                      ? 'cursor-pointer border-amber-300/70 bg-amber-400/25 text-amber-100 shadow-amber-500/20 hover:bg-amber-400/35'
                      : 'cursor-pointer border-white/15 bg-slate-950/70 text-slate-200 hover:border-amber-300/40 hover:bg-slate-900/90 hover:text-white'
                }`}
              >
                ĐÈN:{' '}
                <span className={fishingLight.isOn ? 'text-amber-300' : 'text-slate-400'}>
                  {fishingLight.isOn ? 'BẬT' : 'TẮT'}
                </span>{' '}
                <span className="font-mono text-[10px] opacity-75">[L]</span>
              </button>

              <button
                type="button"
                disabled={port.isDocked}
                onPointerDown={() => onHornChange(true)}
                onPointerUp={() => onHornChange(false)}
                onPointerLeave={() => onHornChange(false)}
                onPointerCancel={() => onHornChange(false)}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold shadow-lg backdrop-blur-md transition ${
                  port.isDocked
                    ? 'cursor-not-allowed border-white/10 bg-slate-950/50 text-slate-500'
                    : 'cursor-pointer border-white/15 bg-slate-950/70 text-amber-200 hover:border-amber-300/60 hover:bg-amber-500/20 active:bg-amber-500/35'
                }`}
              >
                📢 Còi <span className="font-mono text-[10px] opacity-75">[H]</span>
              </button>

              {multiplayer.status === 'connected' && (
                <>
                  <button
                    type="button"
                    onClick={onToggleVoiceSpeaker}
                    title="Bật/Tắt Loa bộ đàm thoại VHF"
                    className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-semibold shadow-lg backdrop-blur-md transition ${
                      voiceSpeakerMuted
                        ? 'border-rose-400/60 bg-rose-950/80 text-rose-200 hover:bg-rose-900/80'
                        : 'border-emerald-400/35 bg-slate-950/70 text-emerald-200 hover:border-emerald-300/60 hover:bg-slate-900/90'
                    }`}
                  >
                    {voiceSpeakerMuted ? '🔇' : '🔊'} Thoại
                  </button>

                  <button
                    type="button"
                    onMouseDown={() => onVoicePttChange(true)}
                    onMouseUp={() => onVoicePttChange(false)}
                    onMouseLeave={() => {
                      if (!voiceContinuousMode) onVoicePttChange(false);
                    }}
                    onTouchStart={(e) => {
                      e.preventDefault();
                      onVoicePttChange(true);
                    }}
                    onTouchEnd={(e) => {
                      e.preventDefault();
                      onVoicePttChange(false);
                    }}
                    onTouchCancel={() => onVoicePttChange(false)}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-[11px] font-bold shadow-lg backdrop-blur-md transition ${
                      voiceTransmitting
                        ? 'animate-pulse border-emerald-200 bg-emerald-400/90 text-slate-950 shadow-emerald-500/35'
                        : 'border-emerald-400/40 bg-slate-950/70 text-emerald-200 hover:border-emerald-300/70 hover:bg-emerald-500/20'
                    }`}
                  >
                    🎙️ {voiceContinuousMode ? 'Mic' : 'Nói'}{' '}
                    <span className="font-mono text-[10px] opacity-80">[V]</span>
                  </button>
                </>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => setVhfOpen((prev) => !prev)}
            disabled={port.isDocked || rescue.active}
            className={`rounded-lg border font-semibold shadow-lg backdrop-blur-md transition ${
              isCompactScreen ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
            } ${
              port.isDocked || rescue.active
                ? 'cursor-not-allowed border-white/10 bg-slate-950/50 text-slate-500'
                : localSos.active
                  ? 'animate-pulse cursor-pointer border-rose-400 bg-rose-600/35 text-rose-100'
                  : vhfOpen || economy.fuelOut
                    ? 'cursor-pointer border-orange-400/75 bg-orange-500/25 text-orange-100'
                    : 'cursor-pointer border-white/15 bg-slate-950/70 text-orange-200 hover:border-orange-400/50 hover:bg-slate-900/90'
            }`}
          >
            {localSos.active ? '🆘 SOS' : isCompactScreen ? '🆘VHF' : '🆘 SOS / VHF'}
          </button>

          <button
            type="button"
            onClick={onToggleCamera}
            className={`cursor-pointer rounded-lg border border-white/15 bg-slate-950/70 font-medium text-slate-200 shadow-lg backdrop-blur-md transition hover:border-sky-400/50 hover:bg-slate-900/90 hover:text-white ${
              isCompactScreen ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
            }`}
          >
            Cam:{' '}
            <span className="font-semibold text-sky-300">
              {navigation.cameraMode === 'chase' ? 'Bám' : 'Tự do'}
            </span>
            {!touchControlsActive && <span className="ml-1 text-slate-400">[C]</span>}
          </button>

          {!touchControlsActive && (
            <button
              type="button"
              onClick={onToggleKeyHints}
              className="cursor-pointer rounded-lg border border-white/15 bg-slate-950/70 px-2 py-1.5 text-[11px] font-medium text-slate-300 shadow-lg backdrop-blur-md transition hover:bg-slate-900/90 hover:text-white"
            >
              {showKeyHints ? 'Ẩn phím' : 'Phím'}
            </button>
          )}
        </div>

        {!touchControlsActive && showKeyHints && (
          <div className="rounded-xl border border-white/15 bg-slate-950/65 px-3 py-2 text-[11px] text-slate-300 shadow-xl backdrop-blur-md">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-sky-300">
                  W/S
                </kbd>{' '}
                Ga
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-sky-300">
                  A/D
                </kbd>{' '}
                Lái
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-amber-300">
                  X
                </kbd>{' '}
                Mo
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-amber-200">
                  L
                </kbd>{' '}
                Đèn cá
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-emerald-300">
                  R
                </kbd>{' '}
                Sonar
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-orange-300">
                  F
                </kbd>{' '}
                Lưới
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-rose-300">
                  G
                </kbd>{' '}
                Hủy lưới
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-sky-200">
                  E
                </kbd>{' '}
                Cập cảng
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-amber-200">
                  H
                </kbd>{' '}
                Còi tàu
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-emerald-300">
                  V
                </kbd>{' '}
                Nói VHF
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-teal-300">
                  K
                </kbd>{' '}
                Trao đổi
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-teal-200">
                  T
                </kbd>{' '}
                Chat VHF
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-amber-300">
                  B
                </kbd>{' '}
                Xếp hạng
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-slate-200">
                  M
                </kbd>{' '}
                Âm thanh
              </span>
              <span className="text-white/20">·</span>
              <span>
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px] text-teal-300">
                  C
                </kbd>{' '}
                Camera
              </span>
            </div>
          </div>
        )}
      </div>

      {/* BOTTOM-RIGHT: Desktop Speedometer/Telegraph/Rudder (hidden when TouchControls active) */}
      {!touchControlsActive && (
        <div className="fixed right-4 bottom-4">
        <div className="w-76 space-y-2.5 rounded-xl border border-white/15 bg-slate-950/70 p-3.5 text-slate-100 shadow-2xl backdrop-blur-md">
          <div className="flex items-end justify-between">
            <div>
              <div className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
                Tốc độ tàu
              </div>
              <div className="flex items-baseline gap-1.5 font-mono">
                <span
                  className={`text-2xl font-bold tabular-nums ${
                    isAstern ? 'text-amber-300' : 'text-sky-300'
                  }`}
                >
                  {isAstern ? '-' : ''}
                  {absKnots.toFixed(1)}
                </span>
                <span className="text-xs font-medium text-slate-300">knots</span>
              </div>
            </div>
            <div className="text-right font-mono text-[11px] text-slate-400 tabular-nums">
              {navigation.speedMs.toFixed(1)} m/s
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Tay ga (Telegraph)</span>
              <span className="font-mono font-semibold text-slate-200">
                {TELEGRAPH_STEPS[activeNotchIdx].label}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {TELEGRAPH_STEPS.map((step, idx) => {
                const isActive = idx === activeNotchIdx;
                return (
                  <div
                    key={step.label}
                    className={`rounded border px-1 py-1 text-center text-[10px] font-bold transition ${
                      isActive
                        ? step.activeClass
                        : 'border-white/10 bg-white/5 text-slate-400'
                    }`}
                  >
                    {step.label}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Bánh lái</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {rudderDeg === 0
                  ? 'GIỮA'
                  : rudderDeg < 0
                    ? `TRÁI ${Math.abs(rudderDeg)}°`
                    : `PHẢI ${rudderDeg}°`}
              </span>
            </div>
            <div className="relative h-2 overflow-hidden rounded-full bg-slate-800/90">
              <div className="absolute top-0 left-1/2 z-10 h-full w-0.5 -translate-x-1/2 bg-white/40" />
              <div
                style={{
                  left: `${rudderLeftPct}%`,
                  width: `${rudderPct}%`,
                }}
                className={`absolute top-0 h-full rounded-full transition-[left,width] duration-75 ${
                  navigation.rudder < 0 ? 'bg-rose-400' : 'bg-emerald-400'
                }`}
              />
            </div>
            <div className="flex justify-between text-[9px] text-slate-500">
              <span>TRÁI</span>
              <span>GIỮA</span>
              <span>PHẢI</span>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* ERGONOMIC MOBILE / TABLET TOUCH CONTROLS (shown automatically on touch or via Settings) */}
      {touchControlsActive && !port.isDocked && (
        <TouchControls
          navigation={navigation}
          fishingLight={fishingLight}
          purseSeine={purseSeine}
          port={port}
          economy={economy}
          isOnlineMultiplayer={multiplayer.status === 'connected'}
          voiceTransmitting={voiceTransmitting}
          voiceSpeakerMuted={voiceSpeakerMuted}
          nearbyTradeBoat={nearbyTradeBoat}
          isPortraitMobile={isPortraitMobile}
          onSetThrottleLevel={onSetThrottleLevel}
          onSetTouchRudder={onSetTouchRudder}
          onToggleFishingLights={onToggleFishingLights}
          onPurseSeineAction={onPurseSeineAction}
          onPurseSeineCancel={onPurseSeineCancel}
          onToggleDock={onToggleDock}
          onHornChange={onHornChange}
          onVoicePttChange={onVoicePttChange}
          onToggleVoiceSpeaker={onToggleVoiceSpeaker}
          onTriggerTrade={onTriggerTrade}
        />
      )}

      {/* PORT OVERLAY MODAL (Opened via [E] inside Docking Zone) */}
      {port.isDocked && (
        <PortOverlay
          portName={port.portName}
          hold={purseSeine.hold}
          economy={economy}
          upgrades={upgrades}
          steelShip={steelShip}
          stats={stats}
          dailyOrders={dailyOrders}
          onUndock={onToggleDock}
          onSellSpecies={onSellSpecies}
          onSellAllFish={onSellAllFish}
          onBuyFuel={onBuyFuel}
          onBuyIce={onBuyIce}
          onRepairHull={onRepairHull}
          onPurchaseUpgrade={onPurchaseUpgrade}
          onPurchaseSteelShip={onPurchaseSteelShip}
          onClaimDailyOrder={onClaimDailyOrder}
          onOpenAlmanac={onOpenAlmanac}
          onSaveNow={onSaveNow}
          onResetProgress={onResetProgress}
        />
      )}
    </div>
  );
}
