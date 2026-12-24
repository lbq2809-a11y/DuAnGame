import { useEffect, useState } from 'react';
import type { PlayerProfile } from '../network/ApiClient';
import type {
  AudioSettings,
  GraphicsQuality,
  SaveStatusTelemetry,
  TouchControlMode,
} from '../types/environment';
import { PwaInstallControl } from './PwaInstallControl';

export type CloudSyncState = 'offline' | 'syncing' | 'synced' | 'error';

interface SettingsModalProps {
  graphicsQuality: GraphicsQuality;
  showFps: boolean;
  showKeyHints: boolean;
  touchControlMode: TouchControlMode;
  audioSettings: AudioSettings;
  saveStatus: SaveStatusTelemetry;
  authPlayer: PlayerProfile | null;
  serverOnline: boolean;
  cloudSyncState: CloudSyncState;
  onOpenAuthModal: () => void;
  onLogout: () => void;
  onGraphicsQualityChange: (quality: GraphicsQuality) => void;
  onShowFpsChange: (show: boolean) => void;
  onShowKeyHintsChange: (show: boolean) => void;
  onTouchControlModeChange: (mode: TouchControlMode) => void;
  onAudioSettingsChange: (partial: Partial<AudioSettings>) => void;
  onTestAudio: () => void;
  onSaveNow: () => void;
  onResetProgress: () => void;
  onClose: () => void;
}

function formatSavedTime(iso: string | null): string {
  if (!iso) return 'Chưa có bản lưu';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Đã lưu gần đây';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function SettingsModal({
  graphicsQuality,
  showFps,
  showKeyHints,
  touchControlMode,
  audioSettings,
  saveStatus,
  authPlayer,
  serverOnline,
  cloudSyncState,
  onOpenAuthModal,
  onLogout,
  onGraphicsQualityChange,
  onShowFpsChange,
  onShowKeyHintsChange,
  onTouchControlModeChange,
  onAudioSettingsChange,
  onTestAudio,
  onSaveNow,
  onResetProgress,
  onClose,
}: SettingsModalProps) {
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  return (
    <div
      className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex max-h-[85dvh] w-[92vw] max-w-md flex-col overflow-hidden rounded-2xl border border-sky-400/30 bg-slate-950/94 text-slate-100 shadow-2xl">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-sky-950/40 px-3 py-2.5 md:px-5 md:py-3.5">
          <div className="min-w-0">
            <div className="text-[9px] font-semibold tracking-wider text-sky-300 uppercase md:text-[10px]">
              Ngư Dân Biển Đông
            </div>
            <h2 className="truncate text-sm font-bold text-white md:text-base">⚙️ Cài đặt trò chơi</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="shrink-0 cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/15 hover:text-white"
          >
            ✕ <span className="hidden sm:inline">Đóng [Esc]</span>
          </button>
        </div>

        {/* Body (smoothly scrollable on portrait & landscape phones) */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs md:space-y-4 md:p-5">
          {/* 0. Cloud Captain Account Card */}
          <div className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-950/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sky-200">☁️ Tài khoản Thuyền trưởng</span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  authPlayer
                    ? cloudSyncState === 'error'
                      ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                      : 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                    : serverOnline
                      ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                      : 'border-slate-500/40 bg-slate-800/70 text-slate-300'
                }`}
              >
                {authPlayer
                  ? cloudSyncState === 'syncing'
                    ? '⏳ Đang lưu Cloud...'
                    : cloudSyncState === 'error'
                      ? '⚠ Chờ đồng bộ lại'
                      : '🟢 Đã đồng bộ Cloud'
                  : serverOnline
                    ? '⚪ Chế độ Offline (Máy chủ sẵn sàng)'
                    : '⚪ Chế độ Offline'}
              </span>
            </div>

            {authPlayer ? (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-white">
                    {authPlayer.displayName}{' '}
                    <span className="ml-1 rounded bg-sky-500/25 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-200">
                      {authPlayer.boatCode}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400">@{authPlayer.username}</div>
                </div>
                <button
                  type="button"
                  onClick={onLogout}
                  className="shrink-0 cursor-pointer rounded-lg border border-rose-400/45 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/30 hover:text-white"
                >
                  Đăng xuất
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="text-[10px] text-slate-300">
                  Đăng nhập để đồng bộ tiến độ &amp; số hiệu tàu lên máy chủ Cloud.
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAuthModal();
                  }}
                  className="shrink-0 cursor-pointer rounded-lg border border-sky-400/60 bg-sky-500/20 px-3 py-1.5 text-[11px] font-bold text-sky-100 transition hover:bg-sky-500/35"
                >
                  Đăng nhập / Đăng ký
                </button>
              </div>
            )}
          </div>

          {/* 0b. Mobile/Desktop PWA Install Control (auto-hides in standalone mode) */}
          <PwaInstallControl variant="full" />

          {/* 1. Graphics Quality */}
          <div className="space-y-2">
            <div className="font-semibold text-slate-200">Chất lượng đồ họa</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onGraphicsQualityChange('smooth')}
                className={`cursor-pointer rounded-xl border px-3 py-2 text-left transition ${
                  graphicsQuality === 'smooth'
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                    : 'border-white/10 bg-slate-900/60 text-slate-300 hover:border-white/25'
                }`}
              >
                <div className="font-bold">Mượt (1.0×)</div>
                <div className="text-[10px] text-slate-400">Ưu tiên ổn định 55–60 FPS</div>
              </button>
              <button
                type="button"
                onClick={() => onGraphicsQualityChange('high')}
                className={`cursor-pointer rounded-xl border px-3 py-2 text-left transition ${
                  graphicsQuality === 'high'
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                    : 'border-white/10 bg-slate-900/60 text-slate-300 hover:border-white/25'
                }`}
              >
                <div className="font-bold">Cao (1.5×)</div>
                <div className="text-[10px] text-slate-400">Hình ảnh sắc nét hơn</div>
              </button>
            </div>
          </div>

          {/* 2. HUD Toggles */}
          <div className="space-y-2 rounded-xl border border-white/10 bg-slate-900/60 p-3">
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <div>
                <div className="font-medium text-slate-200">Hiển thị FPS</div>
                <div className="text-[10px] text-slate-400">
                  Hiện chỉ số tốc độ khung hình gọn ở góc trên trái
                </div>
              </div>
              <input
                type="checkbox"
                checked={showFps}
                onChange={(e) => onShowFpsChange(e.target.checked)}
                className="h-4 w-4 cursor-pointer rounded accent-emerald-400"
              />
            </label>

            <div className="h-px bg-white/10" />

            <label className="flex cursor-pointer items-center justify-between gap-2">
              <div>
                <div className="font-medium text-slate-200">Hiển thị gợi ý phím</div>
                <div className="text-[10px] text-slate-400">
                  Hiện thanh phím tắt điều khiển ở góc dưới trái
                </div>
              </div>
              <input
                type="checkbox"
                checked={showKeyHints}
                onChange={(e) => onShowKeyHintsChange(e.target.checked)}
                className="h-4 w-4 cursor-pointer rounded accent-sky-400"
              />
            </label>

            <div className="h-px bg-white/10" />

            {/* Touch Controls Mode: Auto / Always On / Off (lets PC users preview mobile UI) */}
            <div className="space-y-1.5">
              <div className="font-medium text-slate-200">Điều khiển cảm ứng (Mobile)</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'auto', label: 'Tự động' },
                    { id: 'on', label: 'Luôn bật' },
                    { id: 'off', label: 'Tắt' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onTouchControlModeChange(opt.id)}
                    className={`cursor-pointer rounded-lg border py-1.5 text-[11px] font-semibold transition ${
                      touchControlMode === opt.id
                        ? 'border-sky-400/75 bg-sky-500/25 text-sky-100'
                        : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 3. Maritime Web Audio Volume Controls */}
          <div className="space-y-2.5 rounded-xl border border-white/10 bg-slate-900/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-200">🔊 Âm lượng hàng hải</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onTestAudio}
                  className="cursor-pointer rounded-md border border-sky-400/55 bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold text-sky-200 transition hover:bg-sky-500/30"
                >
                  🔔 Thử âm thanh
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (audioSettings.muted) {
                      onTestAudio();
                    } else {
                      onAudioSettingsChange({ muted: true });
                    }
                  }}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                    audioSettings.muted
                      ? 'border-rose-400/70 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                      : 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  }`}
                >
                  {audioSettings.muted ? '🔇 Đang tắt [M]' : '🔊 Đang bật [M]'}
                </button>
              </div>
            </div>

            <div className={`space-y-2 ${audioSettings.muted ? 'opacity-50' : ''}`}>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Âm lượng tổng</span>
                  <span className="font-mono text-sky-300 tabular-nums">
                    {Math.round(audioSettings.masterVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={audioSettings.masterVolume}
                  onChange={(e) =>
                    onAudioSettingsChange({ masterVolume: parseFloat(e.target.value), muted: false })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-sky-400"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Máy tàu &amp; Biển (Diesel, Sóng, Mưa)</span>
                  <span className="font-mono text-teal-300 tabular-nums">
                    {Math.round(audioSettings.engineAmbientVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={audioSettings.engineAmbientVolume}
                  onChange={(e) =>
                    onAudioSettingsChange({
                      engineAmbientVolume: parseFloat(e.target.value),
                      muted: false,
                    })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-teal-400"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Hiệu ứng (Còi, Sấm, Va chạm, UI)</span>
                  <span className="font-mono text-amber-300 tabular-nums">
                    {Math.round(audioSettings.sfxVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={audioSettings.sfxVolume}
                  onChange={(e) =>
                    onAudioSettingsChange({ sfxVolume: parseFloat(e.target.value), muted: false })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-amber-400"
                />
              </div>

              <div className="space-y-1 border-t border-white/10 pt-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-emerald-200">🎙️ Âm lượng thoại VHF (WebRTC)</span>
                  <span className="font-mono text-emerald-300 tabular-nums">
                    {Math.round(audioSettings.voiceVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={audioSettings.voiceVolume}
                  onChange={(e) =>
                    onAudioSettingsChange({
                      voiceVolume: parseFloat(e.target.value),
                      voiceSpeakerMuted: false,
                      muted: false,
                    })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-emerald-400"
                />
                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1 text-[11px] text-slate-300">
                  <span>Mở Mic liên tục (thay vì nhấn giữ [V])</span>
                  <input
                    type="checkbox"
                    checked={audioSettings.voiceContinuousMode}
                    onChange={(e) =>
                      onAudioSettingsChange({ voiceContinuousMode: e.target.checked })
                    }
                    className="h-3.5 w-3.5 cursor-pointer rounded accent-emerald-400"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* 4. Save & Reset Management */}
          <div className="space-y-2 rounded-xl border border-white/10 bg-slate-900/60 p-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">Quản lý dữ liệu hành trình</span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                Lưu gần nhất: {formatSavedTime(saveStatus.savedAtIso)}
              </span>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onSaveNow}
                className="flex-1 cursor-pointer rounded-lg border border-sky-400/50 bg-sky-500/20 py-2 font-semibold text-sky-100 transition hover:bg-sky-500/35"
              >
                💾 Lưu tiến độ ngay
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmReset) {
                    setConfirmReset(false);
                    onResetProgress();
                    onClose();
                  } else {
                    setConfirmReset(true);
                  }
                }}
                className={`flex-1 cursor-pointer rounded-lg border py-2 font-semibold transition ${
                  confirmReset
                    ? 'border-rose-400 bg-rose-600/85 text-white hover:bg-rose-500'
                    : 'border-white/15 bg-white/5 text-slate-300 hover:border-rose-400/50 hover:text-rose-200'
                }`}
              >
                {confirmReset ? 'Xác nhận xóa dữ liệu?' : 'Chơi lại từ đầu'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
