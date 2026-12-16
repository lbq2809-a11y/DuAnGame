import { useState, type FormEvent } from 'react';
import {
  getApiBaseUrl,
  loginAccount,
  registerAccount,
  type AuthPayload,
} from '../network/ApiClient';

interface AuthModalProps {
  serverOnline: boolean;
  checkingServer: boolean;
  canClose?: boolean;
  onRefreshHealth: () => void;
  onAuthSuccess: (payload: AuthPayload, isNewRegistration: boolean) => void;
  onPlayOffline: () => void;
  onClose?: () => void;
}

export function AuthModal({
  serverOnline,
  checkingServer,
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
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-2 backdrop-blur-sm sm:p-4"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex max-h-[94vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-sky-400/35 bg-slate-950/92 text-slate-100 shadow-2xl backdrop-blur-md">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-gradient-to-r from-sky-950/75 to-slate-900/70 px-4 py-3 sm:px-5">
          <div>
            <div className="text-[10px] font-bold tracking-[0.18em] text-sky-300 uppercase">
              Ngư Dân Lạch Quèn 3D
            </div>
            <h2 className="text-base font-black text-white">☁️ Tài Khoản Thuyền Trưởng</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRefreshHealth}
              disabled={checkingServer}
              title={`Máy chủ: ${getApiBaseUrl()} — Bấm để kiểm tra lại`}
              className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                checkingServer
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                  : serverOnline
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-slate-500/40 bg-slate-800/70 text-slate-300 hover:bg-slate-700/70'
              }`}
            >
              {checkingServer
                ? '⏳ Đang dò...'
                : serverOnline
                  ? '🟢 Máy chủ trực tuyến'
                  : '⚪ Chế độ Offline'}
            </button>
            {canClose && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-slate-300 hover:bg-white/15 hover:text-white"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs sm:p-5">
          {/* Login / Register Tab Switch */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-slate-900/70 p-1">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setErrorMsg(null);
              }}
              className={`cursor-pointer rounded-lg py-1.5 font-bold transition ${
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
              className={`cursor-pointer rounded-lg py-1.5 font-bold transition ${
                tab === 'register'
                  ? 'bg-emerald-500/25 text-emerald-200 shadow-inner'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Đăng ký mới
            </button>
          </div>

          {!serverOnline && !checkingServer && (
            <div className="rounded-xl border border-amber-400/35 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-200">
              Máy chủ Cloud chưa bật (<span className="font-mono text-[10px]">{getApiBaseUrl()}</span>). Bạn có thể bấm{' '}
              <strong>Chơi Offline</strong> ngay bên dưới — tiến độ vẫn tự động lưu trên máy!
            </div>
          )}

          {/* Auth Form */}
          <form onSubmit={handleSubmit} className="space-y-2.5">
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
                className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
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
                className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
              />
            </div>

            {tab === 'register' && (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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
                      className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-400"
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
                      className="w-full rounded-xl border border-white/15 bg-slate-900/85 px-3 py-2 font-mono text-xs text-white uppercase placeholder-slate-500 outline-none focus:border-emerald-400"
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
              className={`w-full cursor-pointer rounded-xl border py-2.5 text-xs font-black tracking-wide transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 ${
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

          {/* Divider + Offline Play Button */}
          <div className="flex items-center gap-2 py-0.5 text-[10px] text-slate-500">
            <div className="h-px flex-1 bg-white/10" />
            <span>HOẶC</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          <button
            type="button"
            onClick={onPlayOffline}
            className="w-full cursor-pointer rounded-xl border border-white/15 bg-white/5 py-2.5 text-xs font-bold text-slate-200 transition hover:border-sky-400/45 hover:bg-white/10 hover:text-white"
          >
            ⚓ Chơi Offline (Lưu trên trình duyệt)
          </button>
        </div>
      </div>
    </div>
  );
}
