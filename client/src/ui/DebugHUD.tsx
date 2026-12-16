import { useEffect, useState } from 'react';
import type {
  EngineMetrics,
  EnvironmentState,
  GraphicsQuality,
  MultiplayerDiagnostics,
  WeatherStateId,
} from '../types/environment';

interface DebugHUDProps {
  metrics: EngineMetrics;
  environment: EnvironmentState;
  multiplayerDiag: MultiplayerDiagnostics;
  showBuoyancyDebug: boolean;
  isCompactScreen?: boolean;
  onTimeOfDayChange: (hours: number) => void;
  onTimePausedChange: (paused: boolean) => void;
  onWaveIntensityChange: (intensity: number) => void;
  onWeatherChange: (weather: WeatherStateId) => void;
  onTriggerLightning: () => void;
  onGraphicsQualityChange: (quality: GraphicsQuality) => void;
  onShowBuoyancyDebugChange: (visible: boolean) => void;
  onAddDebugMoney: () => void;
  onDrainDebugFuel: () => void;
  onSaveNow: () => void;
  onResetProgress: () => void;
}

const WEATHER_PRESET_BUTTONS: { id: WeatherStateId; label: string }[] = [
  { id: 'CALM', label: 'Êm' },
  { id: 'BREEZY', label: 'Gió vừa' },
  { id: 'RAIN', label: 'Mưa' },
  { id: 'STORM', label: 'Bão' },
];

const TIME_PRESETS = [
  { label: 'Sáng 07:00', hours: 7.0 },
  { label: 'Trưa 12:00', hours: 12.0 },
  { label: 'Hoàng hôn', hours: 17.75 },
  { label: 'Đêm 22:30', hours: 22.5 },
] as const;

function formatClock(hours: number): string {
  const normalized = ((hours % 24) + 24) % 24;
  const h = Math.floor(normalized);
  const m = Math.floor((normalized - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getTimePhaseLabel(hours: number): string {
  const h = ((hours % 24) + 24) % 24;
  if (h >= 5.0 && h < 7.2) return 'Bình minh';
  if (h >= 7.2 && h < 16.5) return 'Ban ngày';
  if (h >= 16.5 && h < 18.8) return 'Hoàng hôn';
  return 'Biển đêm';
}

function getSeaStateLabel(intensity: number): string {
  if (intensity < 0.55) return 'Biển êm';
  if (intensity < 1.15) return 'Sóng vừa';
  if (intensity < 1.65) return 'Sóng lớn';
  return 'Biển động';
}

function formatSigned(value: number, decimals: number): string {
  const fixed = Math.abs(value).toFixed(decimals);
  return `${value >= 0 ? '+' : '-'}${fixed}`;
}

export function DebugHUD({
  metrics,
  environment,
  multiplayerDiag,
  showBuoyancyDebug,
  isCompactScreen = false,
  onTimeOfDayChange,
  onTimePausedChange,
  onWaveIntensityChange,
  onWeatherChange,
  onTriggerLightning,
  onGraphicsQualityChange,
  onShowBuoyancyDebugChange,
  onAddDebugMoney,
  onDrainDebugFuel,
  onSaveNow,
  onResetProgress,
}: DebugHUDProps) {
  const [collapsed, setCollapsed] = useState(isCompactScreen);
  const [confirmReset, setConfirmReset] = useState(false);

  // Auto-collapse DebugHUD on compact mobile screens so it never crowds the Compass or Center
  useEffect(() => {
    if (isCompactScreen) {
      setCollapsed(true);
    }
  }, [isCompactScreen]);

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 3800);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  const fpsColor =
    metrics.fps >= 50
      ? 'text-emerald-400'
      : metrics.fps >= 30
        ? 'text-amber-400'
        : 'text-rose-400';

  const liveTime = metrics.timeOfDay;
  const { heave, pitchDeg, rollDeg } = metrics.buoyancy;

  return (
    <div
      className={`pointer-events-none fixed left-2 z-20 sm:left-4 ${
        isCompactScreen ? 'top-11' : 'top-14'
      }`}
    >
      {isCompactScreen && collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="pointer-events-auto cursor-pointer rounded-lg border border-amber-400/40 bg-slate-950/80 px-2 py-1 text-[10px] font-bold text-amber-200 shadow-lg backdrop-blur-md hover:bg-slate-900"
        >
          🛠️ Dev
        </button>
      ) : (
      <aside className="pointer-events-auto max-h-[74vh] w-72 overflow-y-auto rounded-xl border border-amber-400/25 bg-slate-950/80 text-slate-100 shadow-2xl backdrop-blur-md sm:w-76">
        {/* Header: Always-visible FPS + Clock + Collapse toggle */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex items-baseline gap-1 font-mono">
              <span className={`text-sm font-bold tabular-nums ${fpsColor}`}>
                {metrics.fps}
              </span>
              <span className="text-[10px] tracking-wider text-slate-400 uppercase">
                FPS
              </span>
            </div>
            <span className="h-3.5 w-px bg-white/15" />
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-mono font-semibold text-sky-300 tabular-nums">
                {formatClock(liveTime)}
              </span>
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-200">
                {getTimePhaseLabel(liveTime)}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="cursor-pointer rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-white/15 hover:text-white"
            aria-expanded={!collapsed}
          >
            {collapsed ? 'Mở' : 'Thu gọn'}
          </button>
        </div>

        {/* Realtime WebSocket Diagnostics Line (DEV-only) */}
        <div className="border-t border-white/10 bg-slate-900/75 px-3 py-1 font-mono text-[10px] text-slate-300 tabular-nums">
          WS:{' '}
          <span
            className={`font-bold ${
              multiplayerDiag.wsState === 'OPEN'
                ? 'text-emerald-400'
                : multiplayerDiag.wsState === 'CLOSED'
                  ? 'text-slate-400'
                  : 'text-amber-300'
            }`}
          >
            {multiplayerDiag.wsState}
          </span>{' '}
          | TX: <span className="text-sky-300">{multiplayerDiag.txCount}</span> | RX:{' '}
          <span className="text-emerald-300">{multiplayerDiag.rxCount}</span> | Tàu khác:{' '}
          <span className="text-cyan-300">{multiplayerDiag.remoteBoats}</span> | Seq:{' '}
          <span className="text-amber-300">#{multiplayerDiag.lastSeq}</span>
        </div>

        {/* Collapsible Environment & Buoyancy Diagnostics */}
        {!collapsed && (
          <div className="space-y-3 border-t border-white/10 px-3.5 py-3">
            {/* Time of Day Slider + Pause/Resume Cycle */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="time-of-day-slider" className="font-medium text-slate-200">
                  Giờ trong ngày
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-sky-300 tabular-nums">
                    {formatClock(liveTime)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onTimePausedChange(!environment.timePaused)}
                    className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-semibold transition ${
                      environment.timePaused
                        ? 'border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                        : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    {environment.timePaused ? 'Đang dừng' : 'Tạm dừng'}
                  </button>
                </div>
              </div>
              <input
                id="time-of-day-slider"
                type="range"
                min={0}
                max={24}
                step={0.05}
                value={liveTime}
                onChange={(e) => onTimeOfDayChange(parseFloat(e.target.value))}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-sky-400"
              />
              <div className="grid grid-cols-4 gap-1 pt-0.5">
                {TIME_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onTimeOfDayChange(preset.hours)}
                    className="cursor-pointer rounded border border-white/10 bg-white/5 py-1 text-[10px] font-medium text-slate-300 transition hover:border-sky-400/50 hover:bg-sky-500/20 hover:text-white"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Dev Quick Weather Selector + Instant Lightning Test */}
            <div className="space-y-1.5 border-t border-white/10 pt-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200">Thời tiết (Dev)</span>
                <button
                  type="button"
                  onClick={onTriggerLightning}
                  className="cursor-pointer rounded border border-sky-300/60 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-100 transition hover:bg-sky-400/35"
                >
                  ⚡ Gọi sét (Test)
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {WEATHER_PRESET_BUTTONS.map((w) => {
                  const isActive = metrics.weather.target === w.id;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => onWeatherChange(w.id)}
                      className={`cursor-pointer rounded border py-1 text-[10px] font-semibold transition ${
                        isActive
                          ? w.id === 'STORM'
                            ? 'border-rose-400/80 bg-rose-500/25 text-rose-100'
                            : 'border-sky-400/75 bg-sky-500/25 text-sky-100'
                          : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/15 hover:text-white'
                      }`}
                    >
                      {w.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Wave Intensity Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="wave-intensity-slider" className="font-medium text-slate-200">
                  Độ mạnh sóng
                </label>
                <span className="font-mono text-teal-300 tabular-nums">
                  {environment.waveIntensity.toFixed(2)}× · {getSeaStateLabel(environment.waveIntensity)}
                </span>
              </div>
              <input
                id="wave-intensity-slider"
                type="range"
                min={0.2}
                max={2.0}
                step={0.05}
                value={environment.waveIntensity}
                onChange={(e) => onWaveIntensityChange(parseFloat(e.target.value))}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-teal-400"
              />
            </div>

            {/* Graphics Quality Preset (Pixel Ratio 1.0 vs 1.5 for iGPU tuning) */}
            <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-xs">
              <span className="font-medium text-slate-200">Đồ họa</span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => onGraphicsQualityChange('smooth')}
                  className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                    environment.graphicsQuality === 'smooth'
                      ? 'border-emerald-400/70 bg-emerald-500/25 text-emerald-200'
                      : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  Mượt (1.0×)
                </button>
                <button
                  type="button"
                  onClick={() => onGraphicsQualityChange('high')}
                  className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                    environment.graphicsQuality === 'high'
                      ? 'border-sky-400/70 bg-sky-500/25 text-sky-200'
                      : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  Cao (1.5×)
                </button>
              </div>
            </div>

            {/* Buoyancy & Collision Debug Toggle + Readout */}
            <div className="space-y-2 border-t border-white/10 pt-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label
                  htmlFor="buoyancy-debug-toggle"
                  className="flex cursor-pointer items-center gap-2 text-slate-200"
                >
                  <input
                    id="buoyancy-debug-toggle"
                    type="checkbox"
                    checked={showBuoyancyDebug}
                    onChange={(e) => onShowBuoyancyDebugChange(e.target.checked)}
                    className="h-3.5 w-3.5 cursor-pointer rounded border-white/20 bg-slate-800 accent-sky-400"
                  />
                  <span>Hiện điểm nổi (Debug)</span>
                </label>
                {showBuoyancyDebug && (
                  <span className="text-[10px] text-slate-400">
                    <span className="text-blue-400">●</span> Ngập ·{' '}
                    <span className="text-emerald-400">●</span> Nổi
                  </span>
                )}
              </div>

              <div className="rounded-lg border border-white/10 bg-slate-900/75 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 tabular-nums">
                <div className="flex items-center justify-between">
                  <span>
                    Heave <strong className="text-sky-300">{formatSigned(heave, 2)}m</strong>
                  </span>
                  <span className="text-white/20">|</span>
                  <span>
                    Pitch <strong className="text-amber-300">{formatSigned(pitchDeg, 1)}°</strong>
                  </span>
                  <span className="text-white/20">|</span>
                  <span>
                    Roll <strong className="text-teal-300">{formatSigned(rollDeg, 1)}°</strong>
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-1.5 border-t border-white/10 pt-2 text-[10px] text-slate-400">
              <div className="flex items-center justify-between gap-1.5">
                <span>{metrics.frameTimeMs.toFixed(1)} ms</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={onDrainDebugFuel}
                    className="cursor-pointer rounded border border-rose-400/45 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 transition hover:bg-rose-500/30"
                  >
                    Xả cạn dầu
                  </button>
                  <button
                    type="button"
                    onClick={onAddDebugMoney}
                    className="cursor-pointer rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 transition hover:bg-amber-500/30"
                  >
                    +5tr đ
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={onSaveNow}
                  className="cursor-pointer rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 transition hover:bg-sky-500/30"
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
                  className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                    confirmReset
                      ? 'border-rose-400 bg-rose-600/80 text-white'
                      : 'border-white/15 bg-white/5 text-slate-300 hover:border-rose-400/50 hover:text-rose-200'
                  }`}
                >
                  {confirmReset ? 'Xác nhận xóa?' : 'Chơi lại từ đầu'}
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>
      )}
    </div>
  );
}
