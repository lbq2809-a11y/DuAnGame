import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Module-level store so `beforeinstallprompt` captured at boot remains available in both AuthModal & SettingsModal
let cachedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersBound = false;
const promptSubscribers = new Set<() => void>();

function notifySubscribers(): void {
  promptSubscribers.forEach((cb) => cb());
}

function ensurePwaListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    cachedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifySubscribers();
  });

  window.addEventListener('appinstalled', () => {
    cachedDeferredPrompt = null;
    notifySubscribers();
  });
}

// Capture `beforeinstallprompt` as early as possible on app boot (even before modals mount)
if (typeof window !== 'undefined') {
  ensurePwaListeners();
}

function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const mediaStandalone = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
  const iosStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return mediaStandalone || iosStandalone;
}

function detectIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isClassicIos = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isClassicIos || isIpadOs;
}

interface PwaInstallControlProps {
  /** Compact inline pill style (for AuthModal header/footer) or full-width button style (for SettingsModal) */
  variant?: 'compact' | 'full';
}

/**
 * Smart Mobile/Desktop PWA Install Control ("📲 Cài App"):
 *  - Automatically hides when already running in standalone installed App mode
 *  - Android / Chrome / Edge: triggers the native OS `beforeinstallprompt` dialog
 *  - iOS / Safari (or fallback): shows a crisp 2-step "Add to Home Screen" guide popup
 */
export function PwaInstallControl({ variant = 'compact' }: PwaInstallControlProps) {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandaloneMode());
  const [hasNativePrompt, setHasNativePrompt] = useState<boolean>(
    () => cachedDeferredPrompt !== null,
  );
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    ensurePwaListeners();
    const sync = () => {
      setIsStandalone(detectStandaloneMode());
      setHasNativePrompt(cachedDeferredPrompt !== null);
    };
    promptSubscribers.add(sync);
    sync();

    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onMqChange = () => setIsStandalone(detectStandaloneMode());
    mq?.addEventListener?.('change', onMqChange);

    return () => {
      promptSubscribers.delete(sync);
      mq?.removeEventListener?.('change', onMqChange);
    };
  }, []);

  const handleInstallClick = useCallback(async () => {
    if (cachedDeferredPrompt) {
      const evt = cachedDeferredPrompt;
      try {
        await evt.prompt();
        const choice = await evt.userChoice;
        if (choice.outcome === 'accepted') {
          cachedDeferredPrompt = null;
          setIsStandalone(true);
          notifySubscribers();
        }
      } catch {
        setGuideOpen(true);
      }
      return;
    }
    setGuideOpen(true);
  }, []);

  // Automatically hide once installed / running as standalone App
  if (isStandalone) return null;

  const isIos = detectIosDevice();

  return (
    <>
      {variant === 'full' ? (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-teal-400/45 bg-teal-500/15 px-3 py-2.5 text-left transition hover:border-teal-300/75 hover:bg-teal-500/25"
        >
          <div className="min-w-0">
            <div className="text-xs font-bold text-teal-100">📲 Cài App Toàn Màn Hình</div>
            <div className="text-[10px] text-teal-200/80">
              {hasNativePrompt
                ? 'Cài nhanh lên màn hình chính (Android/Chrome)'
                : isIos
                  ? 'Hướng dẫn thêm vào Màn hình chính iPhone/Safari'
                  : 'Chơi toàn màn hình mượt như ứng dụng gốc'}
            </div>
          </div>
          <span className="shrink-0 rounded-lg border border-teal-300/60 bg-teal-400/20 px-2.5 py-1 text-[11px] font-black text-teal-100">
            📲 Cài App
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-teal-400/45 bg-teal-500/15 px-3 py-2 text-[11px] font-bold text-teal-200 transition hover:border-teal-300/70 hover:bg-teal-500/25 hover:text-white md:text-xs"
        >
          <span>📲 Cài App toàn màn hình (iOS / Android)</span>
        </button>
      )}

      {guideOpen && (
        <div
          className="safe-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 backdrop-blur-sm"
          onClick={() => setGuideOpen(false)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.code === 'Escape') setGuideOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85dvh] w-[92vw] max-w-sm flex-col overflow-hidden rounded-2xl border border-teal-400/45 bg-slate-950/95 text-slate-100 shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-teal-950/45 px-4 py-3">
              <div className="flex items-center gap-2">
                <img
                  src="/icons/icon-192.png"
                  alt="Quỳnh Lập 3D"
                  className="h-8 w-8 rounded-lg border border-white/15"
                />
                <div>
                  <div className="text-[10px] font-bold tracking-wider text-teal-300 uppercase">
                    Cài Đặt Ứng Dụng
                  </div>
                  <h3 className="text-sm font-black text-white">Quỳnh Lập 3D Toàn Màn Hình</h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Đóng"
                className="cursor-pointer rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs font-bold text-slate-300 hover:bg-white/15 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs leading-relaxed">
              {isIos ? (
                <div className="space-y-2.5 rounded-xl border border-sky-400/30 bg-sky-950/30 p-3 text-slate-100">
                  <div className="text-[11px] font-bold text-sky-300">
                    🍎 Hướng dẫn cài trên iPhone / Safari (2 bước):
                  </div>
                  <p>
                    <strong>1.</strong> Bấm nút <strong>Chia sẻ</strong> (ô vuông mũi tên lên{' '}
                    <span className="inline-block rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-sky-200">
                      ⎋↑
                    </span>
                    ) ở thanh dưới cùng Safari.
                  </p>
                  <p>
                    <strong>2.</strong> Chọn <strong>&ldquo;Thêm vào MH chính&rdquo;</strong> (Add
                    to Home Screen) → Mở biểu tượng <strong>Quỳnh Lập 3D</strong> ngoài màn hình
                    chính để chơi toàn màn hình.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-xl border border-teal-400/30 bg-teal-950/30 p-3 text-slate-100">
                  <div className="text-[11px] font-bold text-teal-300">
                    📱 Cài App trên Android / Chrome / iPhone:
                  </div>
                  <p>
                    • <strong>Android (Chrome/Edge):</strong> Bấm nút menu{' '}
                    <strong className="font-mono">⋮</strong> góc trên phải → chọn{' '}
                    <strong>&ldquo;Cài đặt ứng dụng&rdquo;</strong> hoặc{' '}
                    <strong>&ldquo;Thêm vào màn hình chính&rdquo;</strong>.
                  </p>
                  <p>
                    • <strong>iPhone (Safari):</strong> 1. Bấm nút <strong>Chia sẻ</strong> (ô vuông
                    mũi tên lên) ở thanh dưới cùng Safari → 2. Chọn{' '}
                    <strong>&ldquo;Thêm vào MH chính&rdquo;</strong> (Add to Home Screen) → Mở biểu
                    tượng <strong>Quỳnh Lập 3D</strong> ngoài màn hình chính để chơi toàn màn hình.
                  </p>
                </div>
              )}

              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="w-full cursor-pointer rounded-xl border border-teal-300/75 bg-teal-500/85 py-2 text-xs font-black text-slate-950 transition hover:bg-teal-400"
              >
                ✓ Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
