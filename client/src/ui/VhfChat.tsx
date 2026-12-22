import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { VhfChatMessage } from '../types/environment';

interface VhfChatProps {
  messages: VhfChatMessage[];
  myPlayerId: number | null;
  isOnline: boolean;
  isOpen: boolean;
  unreadCount: number;
  sonarVisible: boolean;
  touchControlsActive: boolean;
  isCompactScreen: boolean;
  onToggleOpen: (open: boolean) => void;
  onSendMessage: (text: string) => void;
  onOpenAuth: () => void;
}

const RECENT_FADE_MS = 8_000;

function formatMsgTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Compact Glassmorphism VHF Channel 16 Community Text Chat:
 * - Collapsed by default into a compact corner button below Sonar (icon-only pill on mobile)
 * - Opens as a clean safe-area modal/drawer on mobile (`w-[92vw] max-w-md max-h-[85dvh] flex flex-col`)
 *   and docked right-side panel on desktop
 * - Locks all ship keys while open (`Enter` sends, `Esc` closes)
 */
export function VhfChat({
  messages,
  myPlayerId,
  isOnline,
  isOpen,
  unreadCount,
  sonarVisible,
  touchControlsActive,
  isCompactScreen,
  onToggleOpen,
  onSendMessage,
  onOpenAuth,
}: VhfChatProps) {
  const [draft, setDraft] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Tick every 1s while collapsed so recent toast lines fade smoothly after 8 seconds
  useEffect(() => {
    if (isOpen) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  // Auto-focus input & scroll to latest message after the opening KeyT event finishes
  useEffect(() => {
    if (!isOpen) return;
    const rafId = window.requestAnimationFrame(() => {
      if (isOnline) {
        inputRef.current?.focus();
      }
      if (listRef.current) {
        listRef.current.scrollTop = listRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isOpen, isOnline]);

  useEffect(() => {
    if (isOpen && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length, isOpen]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!isOnline) return;
    const cleaned = draft.trim();
    if (!cleaned) return;
    const now = Date.now();
    if (now < cooldownUntil) return;
    onSendMessage(cleaned.slice(0, 160));
    setDraft('');
    setCooldownUntil(now + 1500);
  };

  // Show fading 2-3 line preview on Desktop (for both Online & live Offline NPC fisherman radio!)
  const recentCollapsed = !isCompactScreen
    ? messages.filter((m) => nowMs - m.timestamp < RECENT_FADE_MS).slice(-3)
    : [];

  const isSonarCompact = isCompactScreen || touchControlsActive;
  const collapsedTop = !sonarVisible
    ? 'calc(2.65rem + var(--safe-top))'
    : isSonarCompact
      ? 'calc(12.6rem + var(--safe-top))'
      : 'calc(18.6rem + var(--safe-top))';

  return (
    <>
      {/* Collapsed Corner Chip (compact icon pill on Mobile; labeled + fading preview on Desktop) */}
      {!isOpen && (
        <div
          style={{
            top: collapsedTop,
            right: 'calc(0.5rem + var(--safe-right))',
          }}
          className="pointer-events-none fixed z-30 flex flex-col items-end gap-1 select-none"
        >
          <button
            type="button"
            onClick={() => onToggleOpen(true)}
            title={
              isOnline
                ? 'Mở Chat Bộ đàm VHF Kênh 16 (Phím T)'
                : 'Chat Bộ đàm VHF (Đăng nhập Online để nhắn tin — Phím T)'
            }
            className={`pointer-events-auto relative flex cursor-pointer items-center gap-1 rounded-xl border font-semibold shadow-lg backdrop-blur-md transition ${
              isCompactScreen ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-[11px]'
            } ${
              isOnline
                ? 'border-teal-400/45 bg-slate-950/78 text-teal-100 hover:border-teal-300/80 hover:bg-slate-900/92'
                : 'border-white/15 bg-slate-950/70 text-slate-300 hover:border-teal-400/45 hover:text-teal-100'
            }`}
          >
            <span>📻</span>
            {!isCompactScreen && <span>Chat VHF</span>}
            {!isCompactScreen && !touchControlsActive && (
              <span className="font-mono text-[10px] text-slate-400">[T]</span>
            )}
            {unreadCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-400 px-1 font-mono text-[9px] font-black text-slate-950">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {recentCollapsed.length > 0 && (
            <div className="flex max-w-[260px] flex-col items-end space-y-0.5 sm:max-w-[310px]">
              {recentCollapsed.map((m) => {
                const age = nowMs - m.timestamp;
                const fading = age > RECENT_FADE_MS - 2000;
                return (
                  <div
                    key={m.id}
                    className={`rounded-lg border border-white/10 bg-slate-950/72 px-2 py-0.5 text-right text-[10px] leading-snug shadow backdrop-blur-sm transition-opacity duration-700 ${
                      fading ? 'opacity-35' : 'opacity-95'
                    } ${m.system ? 'text-amber-200' : 'text-slate-100'}`}
                  >
                    {m.system ? (
                      <span>{m.text}</span>
                    ) : (
                      <>
                        <span className="font-mono font-bold text-sky-300">[{m.boatCode}]</span>{' '}
                        <span className="text-slate-300">{m.displayName}:</span>{' '}
                        <span>{m.text}</span>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Expanded VHF Channel 16 Panel (safe-area drawer modal on mobile, docked right on desktop) */}
      {isOpen && (
        <div
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.code === 'Escape') {
              e.preventDefault();
              onToggleOpen(false);
            }
          }}
          style={
            isCompactScreen
              ? undefined
              : {
                  bottom: 'calc(13.25rem + var(--safe-bottom))',
                  right: 'calc(1rem + var(--safe-right))',
                }
          }
          className={
            isCompactScreen
              ? 'safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs'
              : 'pointer-events-auto fixed z-40 w-80'
          }
        >
          <div
            className={`flex flex-col overflow-hidden rounded-2xl border border-teal-400/45 bg-slate-950/95 text-slate-100 shadow-2xl backdrop-blur-md ${
              isCompactScreen ? 'h-[78dvh] max-h-[85dvh] w-[92vw] max-w-md' : 'h-64 w-full'
            }`}
          >
            {/* Sticky Header */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-teal-950/50 px-3 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-xs font-bold text-teal-200">
                  📻 Bộ đàm VHF Kênh 16
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                    isOnline
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-slate-700/70 text-slate-300'
                  }`}
                >
                  {isOnline ? 'Online' : 'Offline'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onToggleOpen(false)}
                aria-label="Đóng chat"
                className="shrink-0 cursor-pointer rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-slate-200 hover:bg-white/15 hover:text-white"
              >
                ✕ <span className="hidden sm:inline">Đóng [Esc]</span>
              </button>
            </div>

            {/* Scrollable Messages (shows live NPC radio chatter in Offline mode as well!) */}
            <div
              ref={listRef}
              className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5 text-[11px]"
            >
              {messages.length === 0 ? (
                <div className="py-8 text-center text-[11px] text-slate-500">
                  {isOnline
                    ? 'Kênh VHF 16 đang yên tĩnh. Hãy gửi lời chào các thuyền trưởng khác!'
                    : 'Đang lắng nghe liên lạc bộ đàm từ các tàu ngư dân NPC ngoài khơi...'}
                </div>
              ) : (
                messages.map((m) => {
                  const isMine = myPlayerId !== null && m.playerId === myPlayerId && !m.system;
                  const isNpc = m.playerId < 0;
                  return (
                    <div
                      key={m.id}
                      className={`rounded-lg px-2 py-1 leading-snug ${
                        m.system
                          ? 'border border-amber-400/20 bg-amber-950/30 text-amber-200'
                          : isMine
                            ? 'border border-sky-400/25 bg-sky-950/40 text-slate-100'
                            : isNpc
                              ? 'border border-amber-400/25 bg-amber-950/20 text-slate-100'
                              : 'border border-white/5 bg-slate-900/60 text-slate-200'
                      }`}
                    >
                      {m.system ? (
                        <div className="flex items-start justify-between gap-1.5">
                          <span>{m.text}</span>
                          <span className="shrink-0 font-mono text-[9px] text-amber-400/70">
                            {formatMsgTime(m.timestamp)}
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <span className="truncate">
                              <span
                                className={`font-mono font-bold ${
                                  isNpc ? 'text-amber-300' : 'text-sky-300'
                                }`}
                              >
                                [{m.boatCode}]
                              </span>{' '}
                              <span className="font-semibold text-slate-200">{m.displayName}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[9px] text-slate-500">
                              {formatMsgTime(m.timestamp)}
                            </span>
                          </div>
                          <div className="mt-0.5 break-words text-slate-100">{m.text}</div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {!isOnline ? (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-slate-900/80 px-2.5 py-2 text-[10px]">
                <span className="text-amber-200/90">Đăng nhập Online để nhắn tin VHF</span>
                <button
                  type="button"
                  onClick={() => {
                    onToggleOpen(false);
                    onOpenAuth();
                  }}
                  className="shrink-0 cursor-pointer rounded-lg border border-sky-300/60 bg-sky-500/85 px-2.5 py-1 text-[10px] font-bold text-slate-950 hover:bg-sky-400"
                >
                  ☁️ Online
                </button>
              </div>
            ) : (
              <>
                {/* Sticky Input Form */}
                <form
                  onSubmit={handleSubmit}
                  className="flex shrink-0 items-center gap-1.5 border-t border-white/10 bg-slate-900/85 p-2"
                >
                  <input
                    ref={inputRef}
                    type="text"
                    maxLength={160}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Nhắn tin qua VHF 16... (Enter gửi)"
                    className="min-w-0 flex-1 rounded-lg border border-white/15 bg-slate-950/90 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-teal-400"
                  />
                  <button
                    type="submit"
                    disabled={draft.trim().length === 0}
                    className="shrink-0 cursor-pointer rounded-lg border border-teal-300/70 bg-teal-500/85 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Gửi
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
