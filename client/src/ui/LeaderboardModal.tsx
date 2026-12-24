import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchLeaderboard } from '../network/ApiClient';
import type { LeaderboardEntry, LeaderboardResponse, ShipTier } from '../types/environment';

interface LocalPlayerLeaderboardInfo {
  displayName: string;
  boatCode: string;
  money: number;
  totalFishCaughtKg: number;
  shipTier: ShipTier;
  isOnline: boolean;
}

interface LeaderboardModalProps {
  authToken: string | null;
  myPlayerId: number | null;
  npcEntries: LeaderboardEntry[];
  localPlayer: LocalPlayerLeaderboardInfo;
  onlinePlayerIds: number[];
  onClose: () => void;
}

function getRankMedal(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `#${rank}`;
}

export function LeaderboardModal({
  authToken,
  myPlayerId,
  npcEntries,
  localPlayer,
  onlinePlayerIds,
  onClose,
}: LeaderboardModalProps) {
  const [tab, setTab] = useState<'money' | 'catch'>('money');
  const [remoteData, setRemoteData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(Boolean(authToken));
  const [offlineNote, setOfflineNote] = useState<string | null>(null);

  const loadData = useCallback(
    async (by: 'money' | 'catch') => {
      if (!authToken) {
        setRemoteData(null);
        setOfflineNote('Chế độ Offline · Thi đua cùng 8 thuyền trưởng địa phương Quỳnh Lập');
        setLoading(false);
        return;
      }

      setLoading(true);
      setOfflineNote(null);
      const res = await fetchLeaderboard(by, 20, authToken);
      if (res.ok) {
        setRemoteData(res.data);
      } else {
        setRemoteData(null);
        setOfflineNote('Tạm hiển thị BXH địa phương (không tải được dữ liệu Cloud)');
      }
      setLoading(false);
    },
    [authToken],
  );

  useEffect(() => {
    void loadData(tab);
  }, [tab, loadData]);

  // Client-side merge: Real players + Local Player + 8 live Nghệ An NPC Captains (never stored in server DB)
  const { rankedTop, myRanked } = useMemo(() => {
    const onlineSet = new Set<number>(onlinePlayerIds);
    const effectiveMyId = myPlayerId ?? 0;
    const byId = new Map<number, LeaderboardEntry>();

    // 1. Add real players returned from server
    if (remoteData?.top) {
      for (const p of remoteData.top) {
        byId.set(p.playerId, {
          ...p,
          isNpc: false,
          isOnline: onlineSet.has(p.playerId) || (myPlayerId !== null && p.playerId === myPlayerId),
        });
      }
    }

    // 2. Ensure the current local player is always present with live up-to-date values
    const existingMe = byId.get(effectiveMyId);
    byId.set(effectiveMyId, {
      rank: 0,
      playerId: effectiveMyId,
      displayName: existingMe?.displayName ?? localPlayer.displayName,
      boatCode: existingMe?.boatCode ?? localPlayer.boatCode,
      money: Math.max(existingMe?.money ?? 0, Math.round(localPlayer.money)),
      totalFishCaughtKg: Math.max(
        existingMe?.totalFishCaughtKg ?? 0,
        Math.round(localPlayer.totalFishCaughtKg),
      ),
      shipTier: existingMe?.shipTier === 2 || localPlayer.shipTier === 2 ? 2 : 1,
      isNpc: false,
      isOnline: localPlayer.isOnline,
    });

    // 3. Merge all 8 live Nghệ An NPC captains
    for (const npc of npcEntries) {
      byId.set(npc.playerId, {
        ...npc,
        isNpc: true,
        isOnline: false,
      });
    }

    const sorted = Array.from(byId.values()).sort((a, b) => {
      if (tab === 'money') {
        if (b.money !== a.money) return b.money - a.money;
        return b.totalFishCaughtKg - a.totalFishCaughtKg;
      }
      if (b.totalFishCaughtKg !== a.totalFishCaughtKg) {
        return b.totalFishCaughtKg - a.totalFishCaughtKg;
      }
      return b.money - a.money;
    });

    const ranked = sorted.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
    const me = ranked.find((e) => e.playerId === effectiveMyId) ?? null;
    return {
      rankedTop: ranked.slice(0, 15),
      myRanked: me,
    };
  }, [remoteData, npcEntries, localPlayer, myPlayerId, onlinePlayerIds, tab]);

  const effectiveMyId = myPlayerId ?? 0;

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
              Ngư Trường Quỳnh Lập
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

        {/* Tab Selector & Legend */}
        <div className="shrink-0 space-y-1.5 border-b border-white/10 bg-slate-900/60 px-3 py-1.5 md:px-5 md:py-2">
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

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                Trực tuyến
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="text-amber-300">⚓</span>
                Tàu địa phương Quỳnh Lập
              </span>
            </div>
            {offlineNote && <span className="truncate text-sky-300/85">{offlineNote}</span>}
          </div>
        </div>

        {/* Scrollable Ranked List */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-xs md:p-4">
          {loading ? (
            <div className="py-10 text-center text-slate-400">Đang tải Bảng xếp hạng...</div>
          ) : (
            <div className="space-y-1.5">
              {rankedTop.map((entry) => {
                const isMe = entry.playerId === effectiveMyId && !entry.isNpc;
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
                        <div className="flex flex-wrap items-center gap-1.5">
                          {entry.isOnline && !entry.isNpc && (
                            <span
                              title="Thuyền trưởng đang trực tuyến ngoài khơi"
                              className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                            />
                          )}
                          {entry.isNpc && (
                            <span
                              title="Tàu cá địa phương Quỳnh Lập"
                              className="shrink-0 text-[10px] text-amber-300/85"
                            >
                              ⚓
                            </span>
                          )}
                          <span className="truncate font-bold text-white">
                            {entry.displayName}
                          </span>
                          {entry.shipTier === 2 && (
                            <span
                              title="Tàu Vỏ Thép Quỳnh Lập (Đời 2)"
                              className="shrink-0 rounded border border-amber-300/60 bg-amber-400/20 px-1.5 py-0.5 text-[9px] font-black text-amber-200"
                            >
                              ⭐ Vỏ Thép
                            </span>
                          )}
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              entry.isNpc
                                ? 'bg-amber-500/15 text-amber-200/90'
                                : 'bg-sky-500/20 text-sky-300'
                            }`}
                          >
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
          {myRanked ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">
                Hạng của bạn:{' '}
                <strong className="font-mono text-sky-300">#{myRanked.rank}</strong> ·{' '}
                <span className="font-mono text-white">{myRanked.boatCode}</span>
              </span>
              <span className="font-mono font-bold text-amber-300 tabular-nums">
                {tab === 'money'
                  ? `${myRanked.money.toLocaleString('vi-VN')} đ`
                  : `${Math.round(myRanked.totalFishCaughtKg).toLocaleString('vi-VN')} kg`}
              </span>
            </div>
          ) : (
            <div className="text-center text-[11px] text-slate-400">
              Ra khơi đánh cá để ghi tên lên Bảng xếp hạng Quỳnh Lập!
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
