import { useCallback, useEffect, useState } from 'react';
import { fetchLeaderboard } from '../network/ApiClient';
import type { LeaderboardResponse } from '../types/environment';

interface LeaderboardModalProps {
  authToken: string | null;
  myPlayerId: number | null;
  onClose: () => void;
}

function getRankMedal(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `#${rank}`;
}

export function LeaderboardModal({ authToken, myPlayerId, onClose }: LeaderboardModalProps) {
  const [tab, setTab] = useState<'money' | 'catch'>('money');
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadData = useCallback(
    async (by: 'money' | 'catch') => {
      setLoading(true);
      setErrorMsg(null);
      const res = await fetchLeaderboard(by, 10, authToken);
      if (res.ok) {
        setData(res.data);
      } else {
        setErrorMsg(res.error);
      }
      setLoading(false);
    },
    [authToken],
  );

  useEffect(() => {
    void loadData(tab);
  }, [tab, loadData]);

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
      <div className="flex max-h-[85dvh] w-[92vw] max-w-md flex-col overflow-hidden rounded-2xl border border-amber-400/35 bg-slate-950/94 text-slate-100 shadow-2xl md:max-w-lg">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-gradient-to-r from-amber-950/55 to-sky-950/45 px-3 py-2.5 md:px-5 md:py-3">
          <div className="min-w-0">
            <div className="text-[9px] font-bold tracking-wider text-amber-300 uppercase md:text-[10px]">
              Ngư Trường Lạch Quèn
            </div>
            <h2 className="truncate text-sm font-black text-white md:text-base">
              🏆 Bảng Xếp Hạng Ngư Dân
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadData(tab)}
              disabled={loading}
              aria-label="Làm mới"
              className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/15 hover:text-white disabled:opacity-50"
            >
              ↻ <span className="hidden sm:inline">Làm mới</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/15 hover:text-white"
            >
              ✕ <span className="hidden sm:inline">Đóng [B]</span>
            </button>
          </div>
        </div>

        {/* Tab Selector */}
        <div className="shrink-0 border-b border-white/10 bg-slate-900/60 px-3 py-1.5 md:px-5 md:py-2">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-slate-950/75 p-1">
            <button
              type="button"
              onClick={() => setTab('money')}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-bold transition md:text-xs ${
                tab === 'money'
                  ? 'bg-amber-500/25 text-amber-200 shadow-inner'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              💰 Đại gia (VNĐ)
            </button>
            <button
              type="button"
              onClick={() => setTab('catch')}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-bold transition md:text-xs ${
                tab === 'catch'
                  ? 'bg-teal-500/25 text-teal-200 shadow-inner'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              🐟 Vua đánh bắt (kg)
            </button>
          </div>
        </div>

        {/* Scrollable Top 10 List */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-xs md:p-4">
          {loading ? (
            <div className="py-10 text-center text-slate-400">Đang tải Bảng xếp hạng...</div>
          ) : errorMsg ? (
            <div className="rounded-xl border border-rose-400/45 bg-rose-950/50 p-3 text-center text-rose-200">
              ⚠ {errorMsg}
            </div>
          ) : !data || data.top.length === 0 ? (
            <div className="py-10 text-center text-slate-400">
              Chưa có dữ liệu ngư dân trực tuyến. Hãy đăng nhập và ra khơi để ghi danh!
            </div>
          ) : (
            <div className="space-y-1.5">
              {data.top.map((entry) => {
                const isMe = myPlayerId !== null && entry.playerId === myPlayerId;
                return (
                  <div
                    key={entry.playerId}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition ${
                      isMe
                        ? 'border-sky-300/75 bg-sky-500/20 shadow-md shadow-sky-950/50'
                        : entry.rank <= 3
                          ? 'border-amber-400/25 bg-slate-900/80'
                          : 'border-white/10 bg-slate-900/55'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`w-7 shrink-0 text-center font-mono text-sm font-black ${
                          entry.rank === 1
                            ? 'text-amber-300'
                            : entry.rank === 2
                              ? 'text-slate-200'
                              : entry.rank === 3
                                ? 'text-orange-300'
                                : 'text-slate-400'
                        }`}
                      >
                        {getRankMedal(entry.rank)}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-bold text-white">
                            {entry.displayName}
                          </span>
                          <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                            {entry.boatCode}
                          </span>
                          {isMe && (
                            <span className="shrink-0 rounded bg-emerald-500/25 px-1.5 py-0.5 text-[9px] font-bold text-emerald-200">
                              Bạn
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums">
                          {tab === 'money'
                            ? `Sản lượng: ${Math.round(entry.totalFishCaughtKg).toLocaleString('vi-VN')} kg`
                            : `Tài sản: ${entry.money.toLocaleString('vi-VN')} đ`}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right font-mono font-black tabular-nums">
                      {tab === 'money' ? (
                        <span className="text-amber-300">
                          {entry.money.toLocaleString('vi-VN')} đ
                        </span>
                      ) : (
                        <span className="text-teal-300">
                          {Math.round(entry.totalFishCaughtKg).toLocaleString('vi-VN')} kg
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Personal Rank */}
        <div className="shrink-0 border-t border-white/10 bg-slate-900/90 px-4 py-2.5 text-xs sm:px-5">
          {data?.me ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">
                Hạng của bạn:{' '}
                <strong className="font-mono text-sky-300">
                  {data.me.rank > 0 ? `#${data.me.rank}` : 'Chưa xếp hạng'}
                </strong>{' '}
                · <span className="font-mono text-white">{data.me.boatCode}</span>
              </span>
              <span className="font-mono font-bold text-amber-300 tabular-nums">
                {tab === 'money'
                  ? `${data.me.money.toLocaleString('vi-VN')} đ`
                  : `${Math.round(data.me.totalFishCaughtKg).toLocaleString('vi-VN')} kg`}
              </span>
            </div>
          ) : (
            <div className="text-center text-[11px] text-slate-400">
              Đăng nhập tài khoản Cloud để ghi tên lên Bảng xếp hạng Lạch Quèn!
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
