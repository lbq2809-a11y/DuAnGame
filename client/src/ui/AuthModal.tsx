import { useState, type FormEvent } from 'react';
import {
  getApiBaseUrl,
  loginAccount,
  registerAccount,
  type AuthPayload,
  type ServerWakeStatus,
} from '../network/ApiClient';
import { PwaInstallControl } from './PwaInstallControl';

interface AuthModalProps {
  serverWakeStatus: ServerWakeStatus;
  wakeElapsedSec: number;
  canClose?: boolean;
  onRefreshHealth: () => void;
  onAuthSuccess: (payload: AuthPayload, isNewRegistration: boolean) => void;
  onPlayOffline: () => void;
  onClose?: () => void;
}

export function AuthModal({
  serverWakeStatus,
  wakeElapsedSec,
  canClose = false,
  onRefreshHealth,
  onAuthSuccess,
  onPlayOffline,
  onClose,
}: AuthModalProps) {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [boatCode, setBoatCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const serverOnline = serverWakeStatus === 'online';
  const wakingServer = serverWakeStatus === 'waking';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    const trimmedUser = username.trim();
    if (trimmedUser.length < 3) {
      setErrorMsg('Tên đăng nhập phải có ít nhất 3 ký tự.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('Mật khẩu phải có ít nhất 6 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      if (tab === 'login') {
        const res = await loginAccount({ username: trimmedUser, password });
        if (!res.ok) {
          setErrorMsg(res.error);
          if (res.networkError) onRefreshHealth();
          return;
        }
        onAuthSuccess(res.data, false);
      } else {
        const res = await registerAccount({
          username: trimmedUser,
          password,
          displayName: displayName.trim() || undefined,
          boatCode: boatCode.trim() || undefined,
        });
        if (!res.ok) {
          setErrorMsg(res.error);
          if (res.networkError) onRefreshHealth();
          return;
        }
        onAuthSuccess(res.data, true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex max-h-[85dvh] w-[92vw] max-w-md flex-col overflow-hidden rounded-2xl border border-sky-400/35 bg-slate-950/94 text-slate-100 shadow-2xl backdrop-blur-md">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-gradient-to-r from-sky-950/75 to-slate-900/70 px-3 py-2.5 md:px-5 md:py-3">
          <div className="min-w-0">
            <div className="text-[9px] font-bold tracking-[0.16em] text-sky-300 uppercase md:text-[10px]">
              Ngư Dân Quỳnh Lập 3D
            </div>
            <h2 className="truncate text-sm font-black text-white md:text-base">
              ☁️ Tài Khoản Thuyền Trưởng
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onRefreshHealth}
              disabled={wakingServer}
              title={`Máy chủ: ${getApiBaseUrl()} — Bấm để kiểm tra lại`}
              className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                wakingServer
                  ? 'border-sky-400/50 bg-sky-500/15 text-sky-200'
                  : serverOnline
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-slate-500/40 bg-slate-800/70 text-slate-300 hover:bg-slate-700/70'
              }`}
            >
              {wakingServer ? (
                <>
                  <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-sky-300 border-t-transparent" />
                  <span className="font-mono tabular-nums">{wakeElapsedSec}s</span>
                </>
              ) : serverOnline ? (
                '🟢 Trực tuyến'
              ) : (
                '⚪ Offline'
              )}
            </button>
            {canClose && onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng"
                className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs font-bold text-slate-200 hover:bg-white/15 hover:text-white"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3 text-xs md:space-y-3 md:p-5">
          {/* Login / Register Tab Switch */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-slate-900/70 p-1">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setErrorMsg(null);
              }}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-bold transition md:text-xs ${
                tab === 'login'
                  ? 'bg-sky-500/25 text-sky-200 shadow-inner'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Đăng nhập
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('register');
                setErrorMsg(null);
              }}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-bold transition md:text-xs ${
                tab === 'register'
                  ? 'bg-emerald-500/25 text-emerald-200 shadow-inner'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Đăng ký mới
            </button>
          </div>

          {/* Cloud Cold-Start Waking Status Banner (auto-retries every 4s up to 60s) */}
          {wakingServer && (
            <div className="flex items-start gap-2.5 rounded-xl border border-sky-400/40 bg-sky-950/45 px-3 py-2 text-[11px] text-sky-100">
              <span className="mt-0.5 inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-sky-300 border-t-transparent" />
              <div className="min-w-0 leading-snug">
                <div className="font-semibold text-sky-200">
                  Đang đánh thức máy chủ Cloud (có thể mất 30-50s)...
                </div>
                <div className="mt-0.5 text-[10px] text-sky-300/80 tabular-nums">
                  Tự động thử kết nối lại mỗi 4 giây ({wakeElapsedSec}s / 60s). Bạn có thể đợi hoặc bấm Chơi Offline ngay.
                </div>
              </div>
            </div>
          )}

          {/* Offline Banner — shown ONLY after full 60s wake-up timeout */}
          {serverWakeStatus === 'offline' && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-950/40 px-3 py-2 text-[11px] leading-snug text-amber-200">
              Máy chủ Cloud chưa phản hồi sau 60 giây (<span className="break-all font-mono text-[10px]">{getApiBaseUrl()}</span>). Bạn có thể bấm{' '}
              <strong>Kết nối lại ngay</strong> hoặc <strong>Chơi Offline</strong> bên dưới!
            </div>
          )}

          {/* Auth Form */}
          <form onSubmit={handleSubmit} className="space-y-2 md:space-y-2.5">
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold text-slate-300">
                Tên đăng nhập <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                autoComplete="username"
                placeholder="vd: captain_quynh"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                maxLength={24}
                className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400 md:py-2"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-semibold text-slate-300">
                Mật khẩu <span className="text-rose-400">*</span>
              </label>
              <input
                type="password"
                autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                placeholder="Ít nhất 6 ký tự"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                maxLength={64}
                className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400 md:py-2"
              />
            </div>

            {tab === 'register' && (
              <>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-300">
                      Tên thuyền trưởng
                    </label>
                    <input
                      type="text"
                      placeholder="VD: Thuyền trưởng Hùng"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      maxLength={36}
                      className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-400 md:py-2"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-300">
                      Số hiệu tàu (tùy chọn)
                    </label>
                    <input
                      type="text"
                      placeholder="NA-90268-TS (tự sinh)"
                      value={boatCode}
                      onChange={(e) => setBoatCode(e.target.value.toUpperCase())}
                      maxLength={16}
                      className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-1.5 font-mono text-xs text-white uppercase placeholder-slate-500 outline-none focus:border-emerald-400 md:py-2"
                    />
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-400/25 bg-emerald-950/30 px-2.5 py-1.5 text-[10px] text-emerald-200/90">
                  🚢 Tài khoản Cloud mới khởi đầu độc lập (Tàu Cấp 1 · 3.000.000 đ), tách biệt hoàn toàn với bản lưu Offline.
                </div>
              </>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-400/50 bg-rose-950/60 px-3 py-2 text-[11px] font-medium text-rose-200">
                ⚠ {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className={`w-full cursor-pointer rounded-xl border py-2 text-xs font-black tracking-wide transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 md:py-2.5 ${
                tab === 'login'
                  ? 'border-sky-300/70 bg-gradient-to-r from-sky-500 to-cyan-500 text-slate-950 shadow-lg shadow-sky-950/50 hover:brightness-110'
                  : 'border-emerald-300/70 bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 shadow-lg shadow-emerald-950/50 hover:brightness-110'
              }`}
            >
              {submitting
                ? 'Đang kết nối máy chủ...'
                : tab === 'login'
                  ? '☁️ ĐĂNG NHẬP & ĐỒNG BỘ CLOUD'
                  : '🚢 TẠO TÀI KHOẢN & RA KHƠI'}
            </button>
          </form>

          {/* Divider */}
          <div className="flex items-center gap-2 py-0.5 text-[10px] text-slate-500">
            <div className="h-px flex-1 bg-white/10" />
            <span>HOẶC</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          {/* Bottom Actions: Reconnect Now + Play Offline */}
          <div className={`grid gap-2 ${!serverOnline ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {!serverOnline && (
              <button
                type="button"
                onClick={onRefreshHealth}
                disabled={wakingServer}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-sky-400/50 bg-sky-500/15 px-2.5 py-2 text-[11px] font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-55 md:py-2.5 md:text-xs"
              >
                {wakingServer ? (
                  <>
                    <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-sky-300 border-t-transparent" />
                    <span>Đang thử...</span>
                  </>
                ) : (
                  '🔄 Kết nối lại ngay'
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onPlayOffline}
              className="cursor-pointer rounded-xl border border-white/15 bg-white/5 px-2.5 py-2 text-[11px] font-bold text-slate-200 transition hover:border-sky-400/45 hover:bg-white/10 hover:text-white md:py-2.5 md:text-xs"
            >
              ⚓ Chơi Offline
            </button>
          </div>

          {/* Standalone Mobile PWA Install Button (auto-hides once installed) */}
          <PwaInstallControl variant="compact" />
        </div>
      </div>
    </div>
  );
}
