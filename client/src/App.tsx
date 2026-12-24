import { useCallback, useEffect, useRef, useState } from 'react';
import { GameEngine } from './engine/core/GameEngine';
import { loadAudioSettings } from './engine/systems/AudioSystem';
import {
  createDailyOrdersForDate,
  createDefaultAlmanac,
  getLocalDateKey,
} from './engine/systems/ProgressionSystem';
import type { PlayerSaveData } from './engine/systems/SaveSystem';
import {
  clearStoredAuthSession,
  economyClaimDailyOrder,
  economyRefill,
  economySellFish,
  economySettleRescue,
  economyUpgrade,
  fetchCloudSave,
  loadStoredAuthSession,
  logoutAccount,
  pushCloudSave,
  resetCloudSave,
  saveStoredAuthSession,
  waitForServerHealth,
  type AuthPayload,
  type ServerWakeStatus,
  type StoredAuthSession,
} from './network/ApiClient';
import { MultiplayerClient } from './network/MultiplayerClient';
import { VoiceChatClient } from './network/VoiceChatClient';
import type {
  AudioSettings,
  EngineMetrics,
  EnvironmentState,
  FishSpeciesId,
  GraphicsQuality,
  MultiplayerDiagnostics,
  MultiplayerStatusTelemetry,
  TouchControlMode,
  TradeInviteEvent,
  TradeOfferPayload,
  TradeSessionState,
  TripSummaryData,
  UpgradeCategoryId,
  VhfChatMessage,
  VoiceSpeakerInfo,
  WeatherStateId,
} from './types/environment';
import { AuthModal } from './ui/AuthModal';
import { DebugHUD } from './ui/DebugHUD';
import { FishAlmanacModal } from './ui/FishAlmanacModal';
import { LeaderboardModal } from './ui/LeaderboardModal';
import { MaritimeHUD } from './ui/MaritimeHUD';
import { SettingsModal, type CloudSyncState } from './ui/SettingsModal';
import { TradeModal } from './ui/TradeModal';
import { TripSummaryModal } from './ui/TripSummaryModal';
import { VhfChat } from './ui/VhfChat';

const TOUCH_MODE_STORAGE_KEY = 'ngudan_lachquen_touch_v1';

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return coarse || (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024);
}

function loadTouchControlMode(): TouchControlMode {
  try {
    const raw = localStorage.getItem(TOUCH_MODE_STORAGE_KEY);
    if (raw === 'auto' || raw === 'on' || raw === 'off') return raw;
  } catch {
    // Ignore restricted storage
  }
  return 'auto';
}

const INITIAL_ENVIRONMENT: EnvironmentState = {
  timeOfDay: 17.25, // 17:15 approaching sunset -> night fishing experience
  timePaused: false,
  waveIntensity: 1.0,
  graphicsQuality: 'smooth', // 1.0x pixelRatio default for 55-60 FPS on iGPU
};

const INITIAL_METRICS: EngineMetrics = {
  fps: 60,
  frameTimeMs: 16.7,
  timeOfDay: INITIAL_ENVIRONMENT.timeOfDay,
  buoyancy: { heave: 0, pitchDeg: 0, rollDeg: 0 },
  navigation: {
    speedKnots: 0,
    speedMs: 0,
    headingDeg: 0,
    throttle: 0,
    rudder: 0,
    cameraMode: 'chase',
  },
  fishingLight: {
    isOn: false,
    power: 0,
    effectiveRadius: 45,
  },
  sonar: {
    rangeMeters: 200,
    schools: [],
    buoys: [],
    lightActive: false,
    lightRadius: 45,
    netPoints: [],
    netClosed: false,
    netCanClose: false,
    lightBuoy: null,
    portBlip: { relRight: 0, relForward: -118, distance: 118 },
    goldenSchool: null,
    remoteBoats: [],
    nearestSchool: null,
    engineWarning: false,
    sonarLevel: 1,
    highValueHighlightUnlocked: false,
    deepOffshoreDetectUnlocked: false,
  },
  purseSeine: {
    phase: 'IDLE',
    deployedMeters: 0,
    maxMeters: 240,
    distanceToHeadBuoy: 0,
    canClose: false,
    lowNetWarning: false,
    haulProgress: 0,
    trappedKg: 0,
    hold: {
      usedKg: 0,
      capacityKg: 2000,
      bySpeciesKg: { ca_com: 0, ca_nuc: 0, ca_trich: 0, ca_ngu: 0 },
      goldenBySpeciesKg: { ca_com: 0, ca_nuc: 0, ca_trich: 0, ca_ngu: 0 },
    },
    lastCatch: null,
  },
  port: {
    portName: 'Cảng cá Quỳnh Lập',
    distanceMeters: 118,
    bearingDeg: 180,
    inDockingZone: false,
    canDock: false,
    isDocked: false,
  },
  economy: {
    moneyVnd: 3_000_000,
    fuelLiters: 300,
    maxFuelLiters: 300,
    fuelOut: false,
    iceKg: 400,
    maxIceKg: 400,
    freshnessPct: 100,
    freshnessPriceMultiplier: 1.05,
    hullPct: 100,
    hullMaxDurability: 100,
    hullDamagedSlowdown: false,
    marketQuotes: {
      ca_com: {
        speciesId: 'ca_com',
        basePriceVnd: 35_000,
        currentPriceVnd: 35_000,
        multiplier: 1,
        trend: 'stable',
      },
      ca_nuc: {
        speciesId: 'ca_nuc',
        basePriceVnd: 55_000,
        currentPriceVnd: 55_000,
        multiplier: 1,
        trend: 'stable',
      },
      ca_trich: {
        speciesId: 'ca_trich',
        basePriceVnd: 42_000,
        currentPriceVnd: 42_000,
        multiplier: 1,
        trend: 'stable',
      },
      ca_ngu: {
        speciesId: 'ca_ngu',
        basePriceVnd: 115_000,
        currentPriceVnd: 115_000,
        multiplier: 1,
        trend: 'stable',
      },
    },
    marketEvent: {
      phase: 'NORMAL',
      surgeSpeciesId: null,
      surgeSpeciesName: '',
      surgeBonusPct: 0,
      glutSpeciesId: null,
      glutSpeciesName: '',
      glutDiscountPct: 0,
      remainingSeconds: 28,
      eventSeq: 0,
    },
    fuelPricePerLiter: 22_000,
    icePricePerKg: 2_500,
    repairPricePerPct: 25_000,
    repairCostMultiplier: 1.0,
    portMaintenanceFeeRate: 0,
    totalCoreUpgradeLevel: 5,
    averageShipLevel: 1.0,
    rescueFeeVnd: 400_000,
    lastAlert: null,
  },
  rescue: {
    active: false,
    mode: 'NONE',
    phase: 'IDLE',
    distanceMeters: 0,
    actionProgress: 0,
    towElapsedSeconds: 0,
    canFastForward: false,
    statusMessage: '',
    refuelFeeVnd: 600_000,
    towFeeVnd: 400_000,
  },
  weather: {
    current: 'BREEZY',
    target: 'BREEZY',
    label: 'Gió vừa',
    waveIntensity: 1.0,
    overcast: 0.12,
    rainDensity: 0,
    stormWarningSeconds: 0,
  },
  upgrades: [],
  shipTier: 1,
  steelShip: {
    shipTier: 1,
    costVnd: 35_000_000,
    qualifiedCoreCount: 0,
    requiredCoreCount: 3,
    requiredMinLevel: 3,
    isEligible: false,
    isOwned: false,
  },
  stats: {
    totalFishCaughtKg: 0,
    totalMoneyEarnedVnd: 0,
    totalHauls: 0,
  },
  saveStatus: {
    saveSeq: 0,
    savedAtIso: null,
  },
  nearbyTradeBoat: null,
  localSos: {
    active: false,
    reason: '',
    elapsedSeconds: 0,
    npcRescuerName: null,
    npcRescuerBoatCode: null,
    npcRescuerDistMeters: null,
  },
  nearbySosTarget: null,
  almanac: createDefaultAlmanac(),
  dailyOrders: createDailyOrdersForDate(getLocalDateKey()),
  npcBoatCount: 8,
  npcLeaderboard: [],
};

/**
 * Deterministic leader election for synchronized Multiplayer NPC VHF banter:
 * Returns true if this client's `playerId` is lexicographically smallest among all online players
 * (or when playing Offline / solo). Only the elected leader runs ambient multi-turn banter scripts.
 */
function isElectedBanterHost(myPlayerId: number | null, remotePlayerIds: readonly number[]): boolean {
  if (myPlayerId === null) return true;
  const myKey = String(myPlayerId);
  for (let i = 0; i < remotePlayerIds.length; i++) {
    const rid = remotePlayerIds[i];
    if (rid === myPlayerId) continue;
    if (String(rid) < myKey) {
      return false;
    }
  }
  return true;
}

function getCompassDirectionVi(dx: number, dz: number): string {
  // -Z is North (0 deg), +X is East (90 deg), +Z is South (180 deg), -X is West (270 deg)
  const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  const dirs = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
  return dirs[Math.round(deg / 45) % 8];
}

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);

  const [environment, setEnvironment] = useState<EnvironmentState>(INITIAL_ENVIRONMENT);
  const [showBuoyancyDebug, setShowBuoyancyDebug] = useState<boolean>(false);
  // Collapse secondary Sonar panel by default on mobile so full sea view remains clear
  const [sonarVisible, setSonarVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return !detectTouchDevice() && window.innerWidth >= 768;
  });
  const [portraitHintDismissed, setPortraitHintDismissed] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [showFpsCounter, setShowFpsCounter] = useState<boolean>(true);
  const [showKeyHints, setShowKeyHints] = useState<boolean>(true);
  const [touchControlMode, setTouchControlMode] = useState<TouchControlMode>(() =>
    loadTouchControlMode(),
  );
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
    isTouch: detectTouchDevice(),
  }));
  // Mobile Welcome Splash unlocks AudioContext + triggers Android Fullscreen & Landscape lock
  const [mobileSplashOpen, setMobileSplashOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return detectTouchDevice() || window.innerWidth <= 900;
  });
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => loadAudioSettings());
  const [metrics, setMetrics] = useState<EngineMetrics>(INITIAL_METRICS);

  // Stage 5 (Step 6A): Cloud Auth & Throttled Cloud Save state
  const [authSession, setAuthSession] = useState<StoredAuthSession | null>(() =>
    loadStoredAuthSession(),
  );
  const authSessionRef = useRef<StoredAuthSession | null>(authSession);
  authSessionRef.current = authSession;

  const [serverWakeStatus, setServerWakeStatus] = useState<ServerWakeStatus>('waking');
  const [wakeElapsedSec, setWakeElapsedSec] = useState<number>(0);
  const serverOnline = serverWakeStatus === 'online';
  const healthAbortRef = useRef<AbortController | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(() => !loadStoredAuthSession());
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>(() =>
    loadStoredAuthSession() ? 'syncing' : 'offline',
  );
  const [multiplayer, setMultiplayer] = useState<MultiplayerStatusTelemetry>({
    status: 'offline',
    onlineCount: 0,
    remoteCount: 0,
  });
  const [multiplayerDiag, setMultiplayerDiag] = useState<MultiplayerDiagnostics>({
    wsState: 'CLOSED',
    txCount: 0,
    rxCount: 0,
    remoteBoats: 0,
    lastSeq: 0,
  });
  const [engineReady, setEngineReady] = useState<boolean>(false);

  // Step 6D: Walkie-Talkie VHF Audio (WebSocket) & Alongside Sea Trading states
  const [voiceTransmitting, setVoiceTransmitting] = useState<boolean>(false);
  const [voiceStatusMsg, setVoiceStatusMsg] = useState<string | null>(null);
  const [activeVoiceSpeakers, setActiveVoiceSpeakers] = useState<VoiceSpeakerInfo[]>([]);
  const [incomingTradeInvite, setIncomingTradeInvite] = useState<TradeInviteEvent | null>(null);
  const [pendingTradeInfo, setPendingTradeInfo] = useState<{
    tradeId: string;
    boatCode: string;
  } | null>(null);
  const [activeTradeSession, setActiveTradeSession] = useState<TradeSessionState | null>(null);
  const [tradeErrorMsg, setTradeErrorMsg] = useState<string | null>(null);
  const [tradeErrorToast, setTradeErrorToast] = useState<string | null>(null);
  const tradeToastTimerRef = useRef<number | null>(null);

  // Step 6C: VHF Channel 16 Community Text Chat & Redis Leaderboard
  const [leaderboardOpen, setLeaderboardOpen] = useState<boolean>(false);
  const [onlineRemotePlayerIds, setOnlineRemotePlayerIds] = useState<number[]>([]);
  const [almanacOpen, setAlmanacOpen] = useState<boolean>(false);
  const [tripSummary, setTripSummary] = useState<TripSummaryData | null>(null);
  const [chatOpen, setChatOpen] = useState<boolean>(false);
  const chatOpenRef = useRef<boolean>(false);
  chatOpenRef.current = chatOpen;
  const [chatMessages, setChatMessages] = useState<VhfChatMessage[]>([]);
  const [chatUnreadCount, setChatUnreadCount] = useState<number>(0);

  // Refs synced every render so GameEngine keyboard callbacks always see fresh UI modal states
  const blockingModalOpenRef = useRef<boolean>(false);
  blockingModalOpenRef.current =
    mobileSplashOpen ||
    authModalOpen ||
    settingsOpen ||
    leaderboardOpen ||
    almanacOpen ||
    Boolean(tripSummary) ||
    Boolean(activeTradeSession) ||
    metrics.port.isDocked;

  const multiplayerClientRef = useRef<MultiplayerClient | null>(null);
  const voiceChatRef = useRef<VoiceChatClient | null>(null);
  const lastCloudPushAtRef = useRef<number>(0);
  const pendingCloudSaveRef = useRef<PlayerSaveData | null>(null);
  const cloudThrottleTimerRef = useRef<number | null>(null);

  const refreshServerHealth = useCallback(async () => {
    // Cancel any in-flight wake-up polling loop before starting a fresh 60s retry cycle
    if (healthAbortRef.current) {
      healthAbortRef.current.abort();
    }
    const controller = new AbortController();
    healthAbortRef.current = controller;

    setServerWakeStatus('waking');
    setWakeElapsedSec(0);

    const res = await waitForServerHealth({
      retryIntervalMs: 4_000,
      maxDurationMs: 60_000,
      attemptTimeoutMs: 3_800,
      signal: controller.signal,
      onProgress: (p) => {
        setWakeElapsedSec(p.elapsedSec);
      },
    });

    if (res.aborted) return false;
    setServerWakeStatus(res.online ? 'online' : 'offline');
    return res.online;
  }, []);

  const flushCloudSave = useCallback(async (saveData: PlayerSaveData) => {
    const session = authSessionRef.current;
    if (!session) return;

    setCloudSyncState('syncing');
    const res = await pushCloudSave(session.token, saveData);
    if (res.ok) {
      setServerWakeStatus('online');
      setCloudSyncState('synced');
      return;
    }

    if (res.status === 401) {
      clearStoredAuthSession();
      authSessionRef.current = null;
      setAuthSession(null);
      setCloudSyncState('offline');
      engineRef.current?.restoreOfflineSaveOrDefault();
      engineRef.current?.notifySystemAlert(
        'warning',
        'Phiên đăng nhập Cloud đã hết hạn — đã chuyển về bản lưu Offline.',
      );
      return;
    }

    setCloudSyncState('error');
    if (res.networkError) {
      setServerWakeStatus('offline');
    }
  }, []);

  const scheduleCloudSave = useCallback(
    (saveData: PlayerSaveData, immediate = false) => {
      if (!authSessionRef.current) return;
      pendingCloudSaveRef.current = saveData;

      const now = Date.now();
      const elapsed = now - lastCloudPushAtRef.current;
      const MIN_CLOUD_SYNC_INTERVAL_MS = 5000;

      if (immediate || elapsed >= MIN_CLOUD_SYNC_INTERVAL_MS) {
        if (cloudThrottleTimerRef.current !== null) {
          window.clearTimeout(cloudThrottleTimerRef.current);
          cloudThrottleTimerRef.current = null;
        }
        const toSend = pendingCloudSaveRef.current;
        pendingCloudSaveRef.current = null;
        lastCloudPushAtRef.current = now;
        if (toSend) {
          void flushCloudSave(toSend);
        }
        return;
      }

      if (cloudThrottleTimerRef.current === null) {
        const waitMs = Math.max(250, MIN_CLOUD_SYNC_INTERVAL_MS - elapsed);
        cloudThrottleTimerRef.current = window.setTimeout(() => {
          cloudThrottleTimerRef.current = null;
          const latest = pendingCloudSaveRef.current;
          pendingCloudSaveRef.current = null;
          if (latest && authSessionRef.current) {
            lastCloudPushAtRef.current = Date.now();
            void flushCloudSave(latest);
          }
        }, waitMs);
      }
    },
    [flushCloudSave],
  );

  // Clean up cloud throttle & trade toast timers on unmount
  useEffect(() => {
    return () => {
      if (cloudThrottleTimerRef.current !== null) {
        window.clearTimeout(cloudThrottleTimerRef.current);
        cloudThrottleTimerRef.current = null;
      }
      if (tradeToastTimerRef.current !== null) {
        window.clearTimeout(tradeToastTimerRef.current);
        tradeToastTimerRef.current = null;
      }
      if (healthAbortRef.current) {
        healthAbortRef.current.abort();
        healthAbortRef.current = null;
      }
    };
  }, []);

  // Track responsive viewport & touch capability cleanly
  useEffect(() => {
    const onResize = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
        isTouch: detectTouchDevice(),
      });
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // Native responsive layout (NO forced CSS rotate(90deg) — works cleanly on iOS Safari, Android Chrome & in-app browsers)
  const isPortraitMobile =
    (viewport.isTouch || viewport.width < 768) && viewport.height > viewport.width;
  const touchControlsActive =
    touchControlMode === 'on' || (touchControlMode === 'auto' && viewport.isTouch);
  const isCompactScreen = viewport.width < 768 || viewport.height < 500;

  // Sync chat open state directly to BoatController to lock ALL ship keys while VHF Chat is open
  useEffect(() => {
    engineRef.current?.setChatInputLocked(chatOpen);
  }, [chatOpen]);

  // Auto-close VHF chat if player docks at Port or opens Trade Modal
  useEffect(() => {
    if (metrics.port.isDocked || activeTradeSession) {
      setChatOpen(false);
    }
  }, [metrics.port.isDocked, activeTradeSession]);

  // Global Esc shortcut: closes open modals/chat first, otherwise toggles Player Settings Modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.repeat) return;
      e.preventDefault();
      if (chatOpen) {
        setChatOpen(false);
        return;
      }
      if (tripSummary) {
        setTripSummary(null);
        return;
      }
      if (almanacOpen) {
        setAlmanacOpen(false);
        return;
      }
      if (leaderboardOpen) {
        setLeaderboardOpen(false);
        return;
      }
      if (authModalOpen) {
        setAuthModalOpen(false);
        return;
      }
      setSettingsOpen((prev) => !prev);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [almanacOpen, authModalOpen, chatOpen, leaderboardOpen, tripSummary]);

  const handleToggleSonar = useCallback(() => {
    setSonarVisible((prev) => {
      const next = !prev;
      engineRef.current?.setSonarVisible(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Boot in isolated 'cloud' mode if a saved session exists so Offline localStorage never leaks into RAM
    const stored = loadStoredAuthSession();
    const engine = new GameEngine({
      container,
      initialEnvironment: INITIAL_ENVIRONMENT,
      initialShowBuoyancyDebug: false,
      isMobile: detectTouchDevice(),
      initialStorageMode: stored ? 'cloud' : 'offline',
      onMetrics: setMetrics,
      onToggleSonar: handleToggleSonar,
      onAudioSettingsChange: setAudioSettings,
      onSaveData: (data, manual) => {
        scheduleCloudSave(data, manual);
      },
      onLocalHornChange: (active) => {
        multiplayerClientRef.current?.sendHorn(active);
      },
      onLocalImmediateSync: () => {
        multiplayerClientRef.current?.pushLocalStateNow();
      },
      onVoicePttChange: (active) => {
        voiceChatRef.current?.setPushToTalkPressed(active);
      },
      onTriggerTrade: () => {
        const eng = engineRef.current;
        const client = multiplayerClientRef.current;
        const session = authSessionRef.current;
        if (!eng || !client?.isConnected() || !session) return;
        const candidate = eng.getNearbyTradeCandidate();
        if (!candidate) return;
        // Flush latest Cloud save right before opening trade so DB holds exact live fuel/ice/fish
        void pushCloudSave(session.token, eng.getCurrentSaveSnapshot()).finally(() => {
          client.sendTradeInvite(candidate.playerId);
        });
      },
      onOpenChat: () => {
        if (blockingModalOpenRef.current) return;
        setChatOpen(true);
        setChatUnreadCount(0);
      },
      onToggleLeaderboard: () => {
        setLeaderboardOpen((prev) => !prev);
      },
      onOnlineRescueComplete: (mode, wasHullFailure) => {
        const eng = engineRef.current;
        const session = authSessionRef.current;
        if (!eng || !session) return;
        void (async () => {
          await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
          const res = await economySettleRescue(session.token, mode, wasHullFailure);
          if (res.ok && res.data.save) {
            eng.applyInPlaceEconomySave(res.data.save);
            setCloudSyncState('synced');
          }
        })();
      },
      onNpcVhfMessage: (msg) => {
        setChatMessages((prev) => [...prev.slice(-39), msg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
        engineRef.current?.playVhfChatSquelch();
        // When Online, relay this NPC message so every other online player sees the exact same line!
        const mpClient = multiplayerClientRef.current;
        if (mpClient?.isConnected()) {
          mpClient.sendNpcVhfChat(msg.boatCode, msg.displayName, msg.text);
        }
      },
      onLocalVhfAnnouncement: (msg) => {
        setChatMessages((prev) => [...prev.slice(-39), msg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
      },
      onTripSummary: (summary) => {
        setTripSummary(summary);
      },
      onLocalSosStart: (reason) => {
        multiplayerClientRef.current?.sendSosStart(reason);
      },
      onLocalSosCancel: () => {
        multiplayerClientRef.current?.sendSosCancel();
      },
      onLocalTowStateChange: (active) => {
        multiplayerClientRef.current?.sendTowState(active);
      },
    });
    engineRef.current = engine;
    engine.setSonarVisible(!detectTouchDevice() && window.innerWidth >= 768);
    setEngineReady(true);
    setAudioSettings(engine.getAudioSettings());

    if (stored) {
      engine.setBoatRegistrationNumber(stored.player.boatCode);
    }

    let cancelled = false;
    void (async () => {
      const online = await refreshServerHealth();
      if (cancelled) return;

      if (!stored) return;
      if (!online) {
        authSessionRef.current = null;
        setAuthSession(null);
        setCloudSyncState('offline');
        engine.restoreOfflineSaveOrDefault();
        engine.notifySystemAlert(
          'info',
          '⚪ Máy chủ Cloud đang tắt — tạm tải bản lưu Offline của máy.',
        );
        return;
      }

      const res = await fetchCloudSave(stored.token);
      if (cancelled) return;

      if (res.ok && res.data.save) {
        const refreshedSession: StoredAuthSession = {
          token: stored.token,
          player: res.data.player,
        };
        saveStoredAuthSession(refreshedSession);
        authSessionRef.current = refreshedSession;
        setAuthSession(refreshedSession);
        engine.applyCloudSaveData(res.data.save, res.data.player.boatCode);
        setCloudSyncState('synced');
        // Immediately push our loaded DB coordinates so peers see our exact position right after F5
        multiplayerClientRef.current?.pushLocalStateNow();
        engine.notifySystemAlert(
          'success',
          `☁️ Đã kết nối Thuyền trưởng ${res.data.player.displayName} (${res.data.player.boatCode})`,
        );
      } else if (!res.ok && res.status === 401) {
        clearStoredAuthSession();
        authSessionRef.current = null;
        setAuthSession(null);
        setCloudSyncState('offline');
        engine.restoreOfflineSaveOrDefault();
        setAuthModalOpen(true);
      } else {
        authSessionRef.current = null;
        setAuthSession(null);
        setCloudSyncState('offline');
        engine.restoreOfflineSaveOrDefault();
        engine.notifySystemAlert(
          'warning',
          '⚠ Không thể tải dữ liệu Cloud — tạm chuyển về bản lưu Offline.',
        );
      }
    })();

    return () => {
      cancelled = true;
      setEngineReady(false);
      engine.dispose();
      engineRef.current = null;
    };
  }, [handleToggleSonar, refreshServerHealth, scheduleCloudSave]);

  // Stage 5 (Step 6B.5 + 6D): Initialize WebSocket Multiplayer + WebRTC VHF Voice strictly AFTER GameEngine is mounted
  useEffect(() => {
    if (!engineReady) return;

    const client = new MultiplayerClient({
      getLocalState: () => engineRef.current?.getLocalMultiplayerState() ?? null,
      onStatusChange: (status, onlineCount) => {
        setMultiplayer((prev) => ({
          status,
          onlineCount,
          remoteCount: status === 'connected' ? prev.remoteCount : 0,
        }));
        if (status === 'connected') {
          setServerWakeStatus('online');
        } else {
          setOnlineRemotePlayerIds([]);
          engineRef.current?.setNpcBanterHostEnabled(true);
          voiceChatRef.current?.clearPlaybackQueue();
          setIncomingTradeInvite(null);
          setPendingTradeInfo(null);
          setActiveTradeSession(null);
          engineRef.current?.setExternalControlsLocked(false);
        }
        engineRef.current?.setMultiplayerActive(status === 'connected');
      },
      onWorldSnapshot: (snapshot) => {
        const myId = authSessionRef.current?.player.id ?? null;
        const eng = engineRef.current;
        eng?.applyMultiplayerSnapshot(snapshot, myId);
        if (eng && voiceChatRef.current) {
          const pos = eng.getBoatHorizontalPosition();
          voiceChatRef.current.syncRemotePlayers(snapshot.players, pos.x, pos.z);
        }
        setMultiplayer((prev) => ({
          status: prev.status === 'offline' ? 'connected' : prev.status,
          onlineCount: snapshot.onlineCount,
          remoteCount: snapshot.players.length,
        }));
        const remoteIds = snapshot.players.map((p) => p.playerId);
        setOnlineRemotePlayerIds(remoteIds);
        eng?.setNpcBanterHostEnabled(isElectedBanterHost(myId, remoteIds));
      },
      onPlayerJoin: (ev) => {
        engineRef.current?.notifySystemAlert(
          'info',
          `⚓ Tàu ${ev.boatCode} (${ev.displayName}) vừa ra khơi!`,
        );
      },
      onPlayerLeave: (ev) => {
        engineRef.current?.removeRemotePlayer(ev.playerId);
        engineRef.current?.notifySystemAlert('info', `⚓ Tàu ${ev.boatCode} đã rời ngư trường.`);
      },
      onPlayerHorn: (ev) => {
        if (ev.active) {
          engineRef.current?.playRemoteBoatHorn(ev.x, ev.z);
        }
      },
      onVhfAudio: (packet) => {
        voiceChatRef.current?.handleIncomingVhfAudio(packet);
      },
      onVoiceSpeaking: (ev) => {
        engineRef.current?.setRemotePlayerSpeaking(ev.playerId, ev.speaking);
      },
      onTradeInvite: (ev) => {
        setIncomingTradeInvite(ev);
        engineRef.current?.notifySystemAlert(
          'info',
          `🤝 Tàu ${ev.boatCode} (${ev.displayName}) mời trao đổi áp mạn!`,
        );
      },
      onTradeInviteSent: (ev) => {
        setPendingTradeInfo({ tradeId: ev.tradeId, boatCode: ev.boatCode });
        engineRef.current?.notifySystemAlert(
          'info',
          `⏳ Đã gửi lời mời trao đổi áp mạn tới tàu ${ev.boatCode}...`,
        );
      },
      onTradeState: (state) => {
        setIncomingTradeInvite(null);
        setPendingTradeInfo(null);
        setActiveTradeSession((prev) => {
          // Only clear error banner when entering a brand-new trade session (NEVER wipe a freshly arrived TRADE_ERROR!)
          if (!prev || prev.tradeId !== state.tradeId) {
            setTradeErrorMsg(null);
          }
          return state;
        });
        engineRef.current?.setExternalControlsLocked(true);
      },
      onTradeCompleted: (ev) => {
        setIncomingTradeInvite(null);
        setPendingTradeInfo(null);
        setActiveTradeSession(null);
        setTradeErrorMsg(null);
        setTradeErrorToast(null);
        const eng = engineRef.current;
        eng?.setExternalControlsLocked(false);
        if (ev.save && eng) {
          // Apply swapped balances & fish hold IN PLACE so vessel does NOT teleport away from partner!
          eng.applyInPlaceEconomySave(ev.save, 'sell');
          setCloudSyncState('synced');
        }
        eng?.notifySystemAlert(
          'success',
          `🤝 Trao đổi áp mạn với tàu ${ev.partnerBoatCode} thành công!`,
        );
      },
      onTradeCancelled: (ev) => {
        setIncomingTradeInvite(null);
        setPendingTradeInfo(null);
        setActiveTradeSession(null);
        setTradeErrorMsg(null);
        engineRef.current?.setExternalControlsLocked(false);
        engineRef.current?.notifySystemAlert('info', `🤝 ${ev.reason}`);
      },
      onTradeError: (msg) => {
        setTradeErrorMsg(msg);
        setTradeErrorToast(msg);
        if (tradeToastTimerRef.current !== null) {
          window.clearTimeout(tradeToastTimerRef.current);
        }
        tradeToastTimerRef.current = window.setTimeout(() => {
          tradeToastTimerRef.current = null;
          setTradeErrorToast(null);
        }, 5200);
        engineRef.current?.notifySystemAlert('warning', `⚠️ ${msg}`);
      },
      onChatHistory: (messages) => {
        setChatMessages(messages.slice(-40));
      },
      onChatMessage: (msg) => {
        // Strictly display real players' chat messages without triggering local NPC replies on other machines!
        setChatMessages((prev) => [...prev.slice(-39), msg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
        const myId = authSessionRef.current?.player.id ?? null;
        if (msg.system || myId === null || msg.playerId !== myId) {
          engineRef.current?.playVhfChatSquelch();
        }
      },
      onNpcVhfChat: (pkt) => {
        const relayedMsg: VhfChatMessage = {
          id: `remote_npc_vhf_${pkt.timestamp}_${Math.random().toString(36).slice(2, 6)}`,
          playerId: -999,
          displayName: pkt.displayName,
          boatCode: pkt.boatCode,
          text: pkt.message,
          timestamp: pkt.timestamp,
          system: false,
        };
        setChatMessages((prev) => [...prev.slice(-39), relayedMsg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
        engineRef.current?.playVhfChatSquelch();
      },
      onSosAlert: (pkt) => {
        const eng = engineRef.current;
        const pos = eng?.getBoatHorizontalPosition() ?? { x: 0, z: 0 };
        const dx = pkt.x - pos.x;
        const dz = pkt.z - pos.z;
        const dist = Math.round(Math.hypot(dx, dz));
        const dir = getCompassDirectionVi(dx, dz);
        const alertText = `🆘 [${pkt.boatCode}] phát tín hiệu CỨU HỘ (${pkt.reason}) — cách ${dist}m hướng ${dir}!`;

        const sosMsg: VhfChatMessage = {
          id: `sos_alert_${pkt.timestamp}_${pkt.senderId}`,
          playerId: 0,
          displayName: 'Cảnh báo SOS',
          boatCode: pkt.boatCode,
          text: alertText,
          timestamp: pkt.timestamp,
          system: true,
        };
        setChatMessages((prev) => [...prev.slice(-39), sosMsg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
        eng?.playVhfChatSquelch();
        eng?.notifySystemAlert('danger', alertText);
      },
      onSosResolved: (pkt) => {
        const eng = engineRef.current;
        const myId = authSessionRef.current?.player.id ?? null;
        eng?.clearRemoteSos(pkt.targetId);

        if (myId !== null && pkt.targetId === myId) {
          eng?.applyPlayerSosRescueReceived(pkt.rescuerBoatCode, pkt.rescuerName, pkt.save);
          setCloudSyncState('synced');
        } else if (myId !== null && pkt.rescuerId === myId) {
          eng?.applyPlayerSosRewardReceived(pkt.targetId, pkt.targetBoatCode, pkt.reward, pkt.save);
          setCloudSyncState('synced');
        }

        const resolvedMsg: VhfChatMessage = {
          id: `sos_resolved_${Date.now()}_${pkt.targetId}`,
          playerId: 0,
          displayName: 'Đài VHF 16',
          boatCode: 'VHF-16',
          text: `✅ [${pkt.rescuerBoatCode}] đã tiếp dầu ứng cứu thành công tàu [${pkt.targetBoatCode}]!`,
          timestamp: Date.now(),
          system: true,
        };
        setChatMessages((prev) => [...prev.slice(-39), resolvedMsg]);
        if (!chatOpenRef.current) {
          setChatUnreadCount((c) => Math.min(99, c + 1));
        }
      },
      onSosCancelled: (pkt) => {
        engineRef.current?.clearRemoteSos(pkt.playerId);
      },
      onTowState: (pkt) => {
        engineRef.current?.setRemoteTowingActive(pkt.playerId, pkt.active);
      },
      onSessionRejected: (code) => {
        engineRef.current?.setMultiplayerActive(false);
        voiceChatRef.current?.clearPlaybackQueue();
        if (code === 4002) {
          engineRef.current?.notifySystemAlert(
            'warning',
            '⚠ Tài khoản đang mở ở tab/thiết bị khác — đã tạm ngắt Multiplayer.',
          );
        } else {
          clearStoredAuthSession();
          authSessionRef.current = null;
          setAuthSession(null);
          setCloudSyncState('offline');
          engineRef.current?.restoreOfflineSaveOrDefault();
          setAuthModalOpen(true);
        }
      },
    });
    multiplayerClientRef.current = client;

    const voice = new VoiceChatClient({
      getAudioContext: () => engineRef.current?.getVoiceAudioTarget()?.ctx ?? null,
      sendVhfAudio: (packet) => client.sendVhfAudio(packet),
      sendSpeaking: (speaking) => client.sendVoiceSpeaking(speaking),
      onLocalSpeakingChange: (speaking) => {
        setVoiceTransmitting(speaking);
        engineRef.current?.setVoiceTransmitting(speaking);
      },
      onRemotePlaybackSpeakingChange: (playerId, speaking) => {
        engineRef.current?.setRemotePlayerSpeaking(playerId, speaking);
      },
      onActiveSpeakersChange: (speakers) => {
        setActiveVoiceSpeakers(speakers);
      },
      onStatusFeedback: (msg) => {
        setVoiceStatusMsg(msg);
      },
      onWarning: (msg) => {
        engineRef.current?.notifySystemAlert('warning', msg);
      },
    });
    voiceChatRef.current = voice;

    return () => {
      voice.dispose();
      voiceChatRef.current = null;
      client.disconnect();
      multiplayerClientRef.current = null;
    };
  }, [engineReady]);

  useEffect(() => {
    const client = multiplayerClientRef.current;
    const voice = voiceChatRef.current;
    if (!engineReady || !client) return;

    const token = authSession?.token ?? null;
    voice?.setLocalIdentity(
      authSession
        ? {
            playerId: authSession.player.id,
            boatCode: authSession.player.boatCode,
            displayName: authSession.player.displayName,
          }
        : null,
    );
    if (!token) {
      client.disconnect();
      engineRef.current?.setMultiplayerActive(false);
      return;
    }

    client.connect(token);
    return () => {
      client.disconnect();
      voice?.clearPlaybackQueue();
      engineRef.current?.setMultiplayerActive(false);
    };
  }, [
    engineReady,
    authSession?.token,
    authSession?.player.id,
    authSession?.player.boatCode,
    authSession?.player.displayName,
  ]);

  // Keep VoiceChatClient continuous-mic toggle & playback audio settings synced with Settings
  useEffect(() => {
    voiceChatRef.current?.setContinuousMode(audioSettings.voiceContinuousMode);
    voiceChatRef.current?.setPlaybackSettings({
      muted: audioSettings.muted,
      masterVolume: audioSettings.masterVolume,
      voiceVolume: audioSettings.voiceVolume,
      voiceSpeakerMuted: audioSettings.voiceSpeakerMuted,
    });
  }, [
    audioSettings.voiceContinuousMode,
    audioSettings.muted,
    audioSettings.masterVolume,
    audioSettings.voiceVolume,
    audioSettings.voiceSpeakerMuted,
  ]);

  // DEV-only live WebSocket TX/RX/Seq diagnostics sampler (5 Hz, stripped in production)
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const timer = window.setInterval(() => {
      const client = multiplayerClientRef.current;
      if (!client) {
        setMultiplayerDiag({
          wsState: 'CLOSED',
          txCount: 0,
          rxCount: 0,
          remoteBoats: 0,
          lastSeq: 0,
        });
        return;
      }
      setMultiplayerDiag(client.getDiagnostics());
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  const handleTimeOfDayChange = useCallback((hours: number) => {
    setEnvironment((prev) => ({ ...prev, timeOfDay: hours }));
    setMetrics((prev) => ({ ...prev, timeOfDay: hours }));
    engineRef.current?.setTimeOfDay(hours);
  }, []);

  const handleTimePausedChange = useCallback((paused: boolean) => {
    setEnvironment((prev) => ({ ...prev, timePaused: paused }));
    engineRef.current?.setTimePaused(paused);
  }, []);

  const handleWaveIntensityChange = useCallback((intensity: number) => {
    setEnvironment((prev) => ({ ...prev, waveIntensity: intensity }));
    engineRef.current?.setWaveIntensity(intensity);
  }, []);

  const handleWeatherChange = useCallback((weather: WeatherStateId) => {
    engineRef.current?.setWeather(weather);
  }, []);

  const handleTriggerLightning = useCallback(() => {
    engineRef.current?.triggerDebugLightning();
  }, []);

  const handleToggleKeyHints = useCallback(() => {
    setShowKeyHints((prev) => !prev);
  }, []);

  const handleGraphicsQualityChange = useCallback((graphicsQuality: GraphicsQuality) => {
    setEnvironment((prev) => ({ ...prev, graphicsQuality }));
    engineRef.current?.setGraphicsQuality(graphicsQuality);
  }, []);

  const handleShowBuoyancyDebugChange = useCallback((visible: boolean) => {
    setShowBuoyancyDebug(visible);
    engineRef.current?.setShowBuoyancyDebug(visible);
  }, []);

  const handleToggleCamera = useCallback(() => {
    engineRef.current?.toggleCameraMode();
  }, []);

  const handleToggleFishingLights = useCallback(() => {
    engineRef.current?.toggleFishingLights();
  }, []);

  const handlePurseSeineAction = useCallback(() => {
    engineRef.current?.triggerPurseSeineAction();
  }, []);

  const handlePurseSeineCancel = useCallback(() => {
    engineRef.current?.cancelPurseSeine();
  }, []);

  const handleToggleDock = useCallback(() => {
    engineRef.current?.toggleDock();
  }, []);

  // Authoritative Server Economy handlers when Online (with transparent Offline fallback)
  const handleSellSpecies = useCallback((speciesId: FishSpeciesId) => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.sellFishSpecies(speciesId);
      return;
    }
    void (async () => {
      const preSnap = eng.getCurrentSaveSnapshot();
      const soldKg = preSnap.cargo.bySpeciesKg[speciesId] ?? 0;
      const freshnessBefore = preSnap.cargo.freshnessPct;
      await pushCloudSave(session.token, preSnap);
      const res = await economySellFish(session.token, speciesId);
      if (res.ok && res.data.save) {
        eng.applyInPlaceEconomySave(res.data.save, 'sell');
        const soldMap: Record<FishSpeciesId, number> = {
          ca_com: 0,
          ca_nuc: 0,
          ca_trich: 0,
          ca_ngu: 0,
        };
        soldMap[speciesId] = Math.max(soldKg, res.data.soldKg);
        const remCargo = res.data.save.cargo.bySpeciesKg;
        const remainingKg = remCargo.ca_com + remCargo.ca_nuc + remCargo.ca_trich + remCargo.ca_ngu;
        const grossRev = res.data.grossRevenueVnd ?? res.data.deltaVnd;
        const maintFee = res.data.maintenanceFeeVnd ?? 0;
        const maintRate = res.data.maintenanceFeeRate ?? (maintFee > 0 ? 0.04 : 0);
        const marketDelta = res.data.marketDeltaVnd ?? 0;
        const goldenBonus = res.data.goldenBonusVnd ?? 0;
        eng.recordOnlineSale(
          soldMap,
          grossRev,
          freshnessBefore,
          remainingKg,
          false,
          maintFee,
          maintRate,
          marketDelta,
          goldenBonus,
        );
        void pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleSellAllFish = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.sellAllFish();
      return;
    }
    void (async () => {
      const preSnap = eng.getCurrentSaveSnapshot();
      const soldBefore = { ...preSnap.cargo.bySpeciesKg };
      const freshnessBefore = preSnap.cargo.freshnessPct;
      await pushCloudSave(session.token, preSnap);
      const res = await economySellFish(session.token);
      if (res.ok && res.data.save) {
        eng.applyInPlaceEconomySave(res.data.save, 'sell');
        const grossRev = res.data.grossRevenueVnd ?? res.data.deltaVnd;
        const maintFee = res.data.maintenanceFeeVnd ?? 0;
        const maintRate = res.data.maintenanceFeeRate ?? (maintFee > 0 ? 0.04 : 0);
        const marketDelta = res.data.marketDeltaVnd ?? 0;
        const goldenBonus = res.data.goldenBonusVnd ?? 0;
        eng.recordOnlineSale(
          soldBefore,
          grossRev,
          freshnessBefore,
          0,
          true,
          maintFee,
          maintRate,
          marketDelta,
          goldenBonus,
        );
        void pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleBuyFuel = useCallback((amount: number | 'full') => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.buyFuel(amount);
      return;
    }
    void (async () => {
      await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
      const res = await economyRefill(
        session.token,
        amount === 'full' ? { type: 'fuel', fillAll: true } : { type: 'fuel', amount },
      );
      if (res.ok && res.data.save) {
        eng.recordOnlineSupplyCost(Math.abs(res.data.deltaVnd));
        eng.applyInPlaceEconomySave(res.data.save, 'fuel');
        eng.notifySystemAlert('info', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleBuyIce = useCallback((amount: number | 'full') => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.buyIce(amount);
      return;
    }
    void (async () => {
      await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
      const res = await economyRefill(
        session.token,
        amount === 'full' ? { type: 'ice', fillAll: true } : { type: 'ice', amount },
      );
      if (res.ok && res.data.save) {
        eng.recordOnlineSupplyCost(Math.abs(res.data.deltaVnd));
        eng.applyInPlaceEconomySave(res.data.save, 'ice');
        eng.notifySystemAlert('info', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleRepairHull = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.repairHullFull();
      return;
    }
    void (async () => {
      await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
      const res = await economyRefill(session.token, { type: 'hull', fillAll: true });
      if (res.ok && res.data.save) {
        eng.recordOnlineSupplyCost(Math.abs(res.data.deltaVnd));
        eng.applyInPlaceEconomySave(res.data.save, 'repair');
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleClaimDailyOrder = useCallback((orderId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.claimDailyOrderOffline(orderId);
      return;
    }
    void (async () => {
      await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
      const res = await economyClaimDailyOrder(session.token, orderId);
      if (res.ok && res.data.save) {
        eng.applyInPlaceEconomySave(res.data.save, 'upgrade');
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleRefuelAndSailFromSummary = useCallback(() => {
    setTripSummary(null);
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.quickRefuelAndUndockOffline();
      return;
    }
    void (async () => {
      await pushCloudSave(session.token, eng.getCurrentSaveSnapshot());
      const res = await economyRefill(session.token, { type: 'fuel', fillAll: true });
      if (res.ok && res.data.save) {
        eng.recordOnlineSupplyCost(Math.abs(res.data.deltaVnd));
        eng.applyInPlaceEconomySave(res.data.save, 'fuel');
        setCloudSyncState('synced');
      }
      eng.toggleDock();
    })();
  }, []);

  const handlePurchaseUpgrade = useCallback((id: UpgradeCategoryId) => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.purchaseUpgrade(id);
      return;
    }
    void (async () => {
      const res = await economyUpgrade(session.token, id);
      if (res.ok && res.data.save) {
        eng.applyInPlaceEconomySave(res.data.save, 'upgrade');
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handlePurchaseSteelShip = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const session = authSessionRef.current;
    if (!session) {
      eng.purchaseSteelShip();
      return;
    }
    void (async () => {
      const res = await economyUpgrade(session.token, 'shipTier2');
      if (res.ok && res.data.save) {
        eng.applyInPlaceEconomySave(res.data.save, 'upgrade');
        eng.notifySystemAlert('success', res.data.message);
        setCloudSyncState('synced');
      } else if (!res.ok) {
        eng.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleSaveNow = useCallback(() => {
    engineRef.current?.saveProgressNow(true);
  }, []);

  const handleResetProgress = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const session = authSessionRef.current;
    if (!session) {
      engine.resetGameProgress();
      return;
    }
    if (cloudThrottleTimerRef.current !== null) {
      window.clearTimeout(cloudThrottleTimerRef.current);
      cloudThrottleTimerRef.current = null;
    }
    pendingCloudSaveRef.current = null;
    void (async () => {
      const res = await resetCloudSave(session.token);
      if (res.ok && res.data.save) {
        engine.applyCloudSaveData(res.data.save, session.player.boatCode);
        setCloudSyncState('synced');
        engine.notifySystemAlert(
          'info',
          '☁️ Đã đặt lại tàu Cloud về Cấp 1 (3.000.000 đ) trên máy chủ.',
        );
      } else if (!res.ok) {
        engine.notifySystemAlert('warning', res.error);
      }
    })();
  }, []);

  const handleToggleChat = useCallback((open: boolean) => {
    setChatOpen(open);
    if (open) setChatUnreadCount(0);
  }, []);

  const handleSendChat = useCallback((text: string) => {
    const client = multiplayerClientRef.current;
    if (client?.isConnected()) {
      client.sendChatMessage(text);
    } else {
      const session = authSessionRef.current;
      setChatMessages((prev) => [
        ...prev.slice(-39),
        {
          id: `local_vhf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          playerId: session?.player.id ?? 0,
          displayName: session?.player.displayName ?? 'Thuyền trưởng',
          boatCode: session?.player.boatCode ?? 'NA-90268-TS',
          text,
          timestamp: Date.now(),
          system: false,
        },
      ]);
    }
    engineRef.current?.notifyPlayerChatSent(text);
  }, []);

  const handleAuthSuccess = useCallback((payload: AuthPayload, isNewRegistration: boolean) => {
    // Cancel any leftover throttle timer before switching active account
    if (cloudThrottleTimerRef.current !== null) {
      window.clearTimeout(cloudThrottleTimerRef.current);
      cloudThrottleTimerRef.current = null;
    }
    pendingCloudSaveRef.current = null;

    const nextSession: StoredAuthSession = {
      token: payload.token,
      player: payload.player,
    };
    saveStoredAuthSession(nextSession);
    authSessionRef.current = nextSession;
    setAuthSession(nextSession);
    setServerWakeStatus('online');
    setAuthModalOpen(false);

    const engine = engineRef.current;
    if (!engine) return;

    // Strictly load 100% from Server-owned save — NEVER push Offline localStorage to Cloud
    if (payload.save) {
      engine.applyCloudSaveData(payload.save, payload.player.boatCode);
      setCloudSyncState('synced');
      engine.notifySystemAlert(
        'success',
        isNewRegistration
          ? `🚢 Tạo tài khoản thành công! Tàu ${payload.player.boatCode} khởi đầu Cấp 1 (3.000.000 đ) trên Cloud.`
          : `☁️ Chào mừng Thuyền trưởng ${payload.player.displayName} (${payload.player.boatCode}) — Đã tải dữ liệu Cloud!`,
      );
    } else {
      // Defensive fallback if talking to an older server without seeded save
      engine.setBoatRegistrationNumber(payload.player.boatCode);
      setCloudSyncState('error');
      engine.notifySystemAlert(
        'warning',
        '⚠ Máy chủ không trả về dữ liệu khởi tạo Cloud. Vui lòng khởi động lại Backend bản mới.',
      );
    }
  }, []);

  const handlePlayOffline = useCallback(() => {
    setAuthModalOpen(false);
    engineRef.current?.unlockAudio();
  }, []);

  const handleLogout = useCallback(() => {
    const current = authSessionRef.current;
    if (current) {
      void logoutAccount(current.token);
    }
    if (cloudThrottleTimerRef.current !== null) {
      window.clearTimeout(cloudThrottleTimerRef.current);
      cloudThrottleTimerRef.current = null;
    }
    pendingCloudSaveRef.current = null;
    clearStoredAuthSession();
    authSessionRef.current = null;
    setAuthSession(null);
    setCloudSyncState('offline');
    // Immediately unload the Cloud vessel from RAM and restore untouched Offline save (or Lv1 default)
    engineRef.current?.restoreOfflineSaveOrDefault();
    engineRef.current?.notifySystemAlert(
      'info',
      'Đã đăng xuất — Đã quay về bản lưu Offline của máy.',
    );
  }, []);

  const handleRequestSeaRefuel = useCallback(() => {
    engineRef.current?.requestSeaRefuelRescue();
  }, []);

  const handleRequestTowToPort = useCallback(() => {
    engineRef.current?.requestTowToPortRescue();
  }, []);

  const handleFastForwardTow = useCallback(() => {
    engineRef.current?.fastForwardRescueTow();
  }, []);

  const handleStartSos = useCallback((reason?: string) => {
    engineRef.current?.startLocalSos(reason);
  }, []);

  const handleCancelSos = useCallback(() => {
    engineRef.current?.cancelLocalSos(false);
  }, []);

  const handleAssistSos = useCallback((targetId: number) => {
    multiplayerClientRef.current?.sendSosAssist(targetId);
  }, []);

  const handleAudioSettingsChange = useCallback((partial: Partial<AudioSettings>) => {
    const next = engineRef.current?.updateAudioSettings(partial);
    if (next) setAudioSettings(next);
  }, []);

  const handleToggleMute = useCallback(() => {
    const next = engineRef.current?.toggleAudioMute();
    if (next) setAudioSettings(next);
  }, []);

  const handleTestAudio = useCallback(() => {
    const next = engineRef.current?.playAudioTestBeep();
    if (next) setAudioSettings(next);
  }, []);

  const handleHornChange = useCallback((active: boolean) => {
    engineRef.current?.setHornActive(active);
  }, []);

  const handleSetThrottleLevel = useCallback((notchIndex: number) => {
    engineRef.current?.setThrottleLevel(notchIndex);
  }, []);

  const handleSetTouchRudder = useCallback((dir: -1 | 0 | 1) => {
    engineRef.current?.setTouchRudder(dir);
  }, []);

  const handleVoicePttChange = useCallback((active: boolean) => {
    engineRef.current?.unlockAudio();
    voiceChatRef.current?.setPushToTalkPressed(active);
  }, []);

  const handleToggleVoiceSpeaker = useCallback(() => {
    const next = engineRef.current?.updateAudioSettings({
      voiceSpeakerMuted: !audioSettings.voiceSpeakerMuted,
    });
    if (next) setAudioSettings(next);
  }, [audioSettings.voiceSpeakerMuted]);

  const handleTriggerTrade = useCallback(() => {
    const eng = engineRef.current;
    const client = multiplayerClientRef.current;
    const session = authSessionRef.current;
    if (!eng || !client?.isConnected() || !session) return;
    const candidate = eng.getNearbyTradeCandidate();
    if (!candidate) return;
    void pushCloudSave(session.token, eng.getCurrentSaveSnapshot()).finally(() => {
      client.sendTradeInvite(candidate.playerId);
    });
  }, []);

  const handleAcceptTradeInvite = useCallback((tradeId: string) => {
    const eng = engineRef.current;
    const client = multiplayerClientRef.current;
    const session = authSessionRef.current;
    if (!eng || !client?.isConnected() || !session) return;
    setIncomingTradeInvite(null);
    void pushCloudSave(session.token, eng.getCurrentSaveSnapshot()).finally(() => {
      client.sendTradeAccept(tradeId);
    });
  }, []);

  const handleDeclineTradeInvite = useCallback((tradeId: string) => {
    setIncomingTradeInvite(null);
    multiplayerClientRef.current?.sendTradeDecline(tradeId);
  }, []);

  const handleCancelTrade = useCallback(() => {
    const tid = activeTradeSession?.tradeId ?? pendingTradeInfo?.tradeId ?? '';
    multiplayerClientRef.current?.sendTradeCancel(tid);
    setPendingTradeInfo(null);
    setActiveTradeSession(null);
    setTradeErrorMsg(null);
    engineRef.current?.setExternalControlsLocked(false);
  }, [activeTradeSession?.tradeId, pendingTradeInfo?.tradeId]);

  const handleTradeUpdateOffer = useCallback((tradeId: string, offer: TradeOfferPayload) => {
    setTradeErrorMsg(null);
    multiplayerClientRef.current?.sendTradeUpdateOffer(tradeId, offer);
  }, []);

  const handleTradeSetConfirm = useCallback((tradeId: string, ready: boolean) => {
    if (ready) {
      setTradeErrorMsg(null);
    }
    multiplayerClientRef.current?.sendTradeConfirm(tradeId, ready);
  }, []);

  const handleTouchControlModeChange = useCallback((mode: TouchControlMode) => {
    setTouchControlMode(mode);
    try {
      localStorage.setItem(TOUCH_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage error
    }
  }, []);

  const requestFullscreenIfSupported = useCallback(async () => {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // iOS Safari or restricted in-app browser — play cleanly in native viewport
    }
  }, []);

  const handleMobileStartSail = useCallback(() => {
    setMobileSplashOpen(false);
    engineRef.current?.unlockAudio();
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    engineRef.current?.unlockAudio();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await requestFullscreenIfSupported();
      }
    } catch {
      // Ignore unsupported browsers cleanly
    }
  }, [requestFullscreenIfSupported]);

  const handleAddDebugMoney = useCallback(() => {
    engineRef.current?.addDebugMoney();
  }, []);

  const handleDrainDebugFuel = useCallback(() => {
    engineRef.current?.drainDebugFuel();
  }, []);

  const fpsColor =
    metrics.fps >= 50
      ? 'text-emerald-400'
      : metrics.fps >= 30
        ? 'text-amber-400'
        : 'text-rose-400';

  return (
    <main
      id="game-viewport"
      className="relative h-[100dvh] w-screen overflow-hidden bg-slate-950"
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Non-blocking subtle Portrait orientation tip banner (all controls remain 100% interactive!) */}
      {isPortraitMobile && !portraitHintDismissed && !mobileSplashOpen && !authModalOpen && (
        <div
          style={{ top: 'calc(6.35rem + var(--safe-top))' }}
          className="pointer-events-none fixed left-1/2 z-20 -translate-x-1/2"
        >
          <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-sky-400/35 bg-slate-950/82 px-3 py-1 text-[10px] font-medium whitespace-nowrap text-sky-200 shadow-lg backdrop-blur-md">
            <span>📱 Xoay ngang màn hình để lái tàu rộng hơn</span>
            <button
              type="button"
              onClick={() => setPortraitHintDismissed(true)}
              aria-label="Ẩn gợi ý"
              className="cursor-pointer rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-slate-300 hover:bg-white/20 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Mobile Welcome Splash: unlocks AudioContext & optional fullscreen (safe-area responsive) */}
      {mobileSplashOpen && (
        <div className="safe-modal-backdrop pointer-events-auto fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/55 text-center backdrop-blur-[3px]">
          <div className="flex max-h-[85dvh] w-[92vw] max-w-sm flex-col space-y-3.5 overflow-y-auto rounded-3xl border border-sky-400/35 bg-slate-950/88 px-5 py-5 shadow-2xl backdrop-blur-md">
            <div className="space-y-1">
              <div className="text-[10px] font-bold tracking-[0.2em] text-sky-300 uppercase">
                Mô Phỏng Đánh Cá Lưới Vây 3D
              </div>
              <h1 className="text-xl font-black tracking-tight text-white sm:text-2xl">
                NGƯ DÂN QUỲNH LẬP 3D
              </h1>
            </div>
            <button
              type="button"
              onClick={handleMobileStartSail}
              className="w-full cursor-pointer rounded-2xl border-2 border-emerald-300/90 bg-gradient-to-r from-emerald-500 to-teal-500 px-5 py-2.5 text-sm font-black tracking-wide text-slate-950 shadow-xl shadow-emerald-900/50 transition hover:brightness-110 active:scale-95"
            >
              ⚓ RA KHƠI NGAY
            </button>
            <p className="text-[10px] text-slate-400">
              Bật âm thanh hàng hải · Hỗ trợ cả màn hình dọc &amp; ngang
            </p>
          </div>
        </div>
      )}

      {/* Always-available Official Player Settings + Quick Mute + Fullscreen + Compact FPS Pill */}
      <div
        style={{
          top: 'calc(0.5rem + var(--safe-top))',
          left: 'calc(0.5rem + var(--safe-left))',
        }}
        className="pointer-events-none fixed z-20 flex items-center gap-1 sm:gap-2"
      >
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="pointer-events-auto cursor-pointer rounded-xl border border-white/15 bg-slate-950/72 px-2 py-1 text-xs font-semibold text-slate-100 shadow-lg backdrop-blur-md transition hover:border-sky-400/60 hover:bg-slate-900/90 sm:px-3 sm:py-1.5"
        >
          ⚙️{!isCompactScreen && ' Cài đặt'}
          {!touchControlsActive && !isCompactScreen && (
            <span className="ml-1 font-mono text-[10px] text-slate-400">[Esc]</span>
          )}
        </button>

        <button
          type="button"
          onClick={handleToggleMute}
          title="Bật/Tắt âm thanh (Phím M)"
          className={`pointer-events-auto cursor-pointer rounded-xl border px-2 py-1 text-xs font-semibold shadow-lg backdrop-blur-md transition sm:px-2.5 sm:py-1.5 ${
            audioSettings.muted
              ? 'border-rose-400/60 bg-rose-950/80 text-rose-200 hover:bg-rose-900/80'
              : 'border-white/15 bg-slate-950/72 text-slate-100 hover:border-sky-400/60 hover:bg-slate-900/90'
          }`}
        >
          {audioSettings.muted ? '🔇' : '🔊'}
          {!touchControlsActive && !isCompactScreen && (
            <span className="ml-1 font-mono text-[10px] text-slate-400">[M]</span>
          )}
        </button>

        <button
          type="button"
          onClick={handleToggleFullscreen}
          title="Bật/Tắt Toàn màn hình"
          className="pointer-events-auto cursor-pointer rounded-xl border border-white/15 bg-slate-950/72 px-2 py-1 text-xs font-semibold text-slate-100 shadow-lg backdrop-blur-md transition hover:border-sky-400/60 hover:bg-slate-900/90 sm:px-2.5 sm:py-1.5"
        >
          ⛶
        </button>

        <button
          type="button"
          onClick={() => setLeaderboardOpen(true)}
          title="Bảng Xếp Hạng Ngư Dân (Phím B)"
          className="pointer-events-auto cursor-pointer rounded-xl border border-amber-400/35 bg-slate-950/72 px-2 py-1 text-xs font-semibold text-amber-200 shadow-lg backdrop-blur-md transition hover:border-amber-300/70 hover:bg-amber-950/60 sm:px-2.5 sm:py-1.5"
        >
          🏆{!isCompactScreen && ' Xếp hạng'}
          {!touchControlsActive && !isCompactScreen && (
            <span className="ml-1 font-mono text-[10px] text-slate-400">[B]</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setAlmanacOpen(true)}
          title="Sổ Tay Các Loài Cá"
          className="pointer-events-auto cursor-pointer rounded-xl border border-teal-400/35 bg-slate-950/72 px-2 py-1 text-xs font-semibold text-teal-200 shadow-lg backdrop-blur-md transition hover:border-teal-300/70 hover:bg-teal-950/60 sm:px-2.5 sm:py-1.5"
        >
          📖{!isCompactScreen && ' Sổ cá'}
        </button>

        {showFpsCounter && (
          <div className="rounded-xl border border-white/15 bg-slate-950/70 px-1.5 py-1 font-mono text-[11px] shadow-lg backdrop-blur-md sm:px-2.5 sm:py-1.5 sm:text-xs">
            <span className={`font-bold tabular-nums ${fpsColor}`}>{metrics.fps}</span>
            {!isCompactScreen && <span className="ml-1 text-[10px] text-slate-400">FPS</span>}
          </div>
        )}

        {authSession && !isCompactScreen && (
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title={`Thuyền trưởng ${authSession.player.displayName} (@${authSession.player.username})`}
            className="pointer-events-auto cursor-pointer rounded-xl border border-sky-400/35 bg-sky-950/65 px-2.5 py-1.5 text-[11px] font-semibold text-sky-100 shadow-lg backdrop-blur-md transition hover:border-sky-300/60 hover:bg-sky-900/75"
          >
            ☁️ <span className="font-mono font-bold text-sky-300">{authSession.player.boatCode}</span>
          </button>
        )}
      </div>

      {/* Developer Debug Panel — strictly gated to DEV builds (stripped in Production build) */}
      {import.meta.env.DEV && (
        <DebugHUD
          metrics={metrics}
          environment={environment}
          multiplayerDiag={multiplayerDiag}
          showBuoyancyDebug={showBuoyancyDebug}
          isCompactScreen={isCompactScreen}
          onTimeOfDayChange={handleTimeOfDayChange}
          onTimePausedChange={handleTimePausedChange}
          onWaveIntensityChange={handleWaveIntensityChange}
          onWeatherChange={handleWeatherChange}
          onTriggerLightning={handleTriggerLightning}
          onGraphicsQualityChange={handleGraphicsQualityChange}
          onShowBuoyancyDebugChange={handleShowBuoyancyDebugChange}
          onAddDebugMoney={handleAddDebugMoney}
          onDrainDebugFuel={handleDrainDebugFuel}
          onSaveNow={handleSaveNow}
          onResetProgress={handleResetProgress}
        />
      )}

      <MaritimeHUD
        timeOfDay={metrics.timeOfDay}
        navigation={metrics.navigation}
        fishingLight={metrics.fishingLight}
        sonar={metrics.sonar}
        purseSeine={metrics.purseSeine}
        port={metrics.port}
        economy={metrics.economy}
        rescue={metrics.rescue}
        weather={metrics.weather}
        upgrades={metrics.upgrades}
        steelShip={metrics.steelShip}
        stats={metrics.stats}
        dailyOrders={metrics.dailyOrders}
        npcBoatCount={metrics.npcBoatCount}
        saveStatus={metrics.saveStatus}
        cloudSynced={Boolean(authSession) && cloudSyncState !== 'error'}
        multiplayer={multiplayer}
        voiceTransmitting={voiceTransmitting}
        voiceStatusMsg={voiceStatusMsg}
        voiceSpeakerMuted={audioSettings.voiceSpeakerMuted}
        voiceContinuousMode={audioSettings.voiceContinuousMode}
        activeVoiceSpeakers={activeVoiceSpeakers}
        nearbyTradeBoat={metrics.nearbyTradeBoat}
        localSos={metrics.localSos}
        nearbySosTarget={metrics.nearbySosTarget}
        incomingTradeInvite={incomingTradeInvite}
        pendingTradeTargetCode={pendingTradeInfo?.boatCode ?? null}
        sonarVisible={sonarVisible}
        showKeyHints={showKeyHints}
        touchControlsActive={touchControlsActive}
        isCompactScreen={isCompactScreen}
        isPortraitMobile={isPortraitMobile}
        onToggleKeyHints={handleToggleKeyHints}
        onToggleCamera={handleToggleCamera}
        onToggleFishingLights={handleToggleFishingLights}
        onToggleSonar={handleToggleSonar}
        onPurseSeineAction={handlePurseSeineAction}
        onPurseSeineCancel={handlePurseSeineCancel}
        onToggleDock={handleToggleDock}
        onSellSpecies={handleSellSpecies}
        onSellAllFish={handleSellAllFish}
        onBuyFuel={handleBuyFuel}
        onBuyIce={handleBuyIce}
        onRepairHull={handleRepairHull}
        onPurchaseUpgrade={handlePurchaseUpgrade}
        onPurchaseSteelShip={handlePurchaseSteelShip}
        onClaimDailyOrder={handleClaimDailyOrder}
        onOpenAlmanac={() => setAlmanacOpen(true)}
        onSaveNow={handleSaveNow}
        onResetProgress={handleResetProgress}
        onRequestSeaRefuel={handleRequestSeaRefuel}
        onRequestTowToPort={handleRequestTowToPort}
        onFastForwardTow={handleFastForwardTow}
        onStartSos={handleStartSos}
        onCancelSos={handleCancelSos}
        onAssistSos={handleAssistSos}
        onHornChange={handleHornChange}
        onSetThrottleLevel={handleSetThrottleLevel}
        onSetTouchRudder={handleSetTouchRudder}
        onVoicePttChange={handleVoicePttChange}
        onToggleVoiceSpeaker={handleToggleVoiceSpeaker}
        onTriggerTrade={handleTriggerTrade}
        onAcceptTradeInvite={handleAcceptTradeInvite}
        onDeclineTradeInvite={handleDeclineTradeInvite}
        onCancelPendingTrade={handleCancelTrade}
      />

      {/* VHF Channel 16 Community Text Chat (z-30/z-40 top-right below Sonar, both Online & Offline) */}
      {!mobileSplashOpen && !metrics.port.isDocked && !activeTradeSession && (
        <VhfChat
          messages={chatMessages}
          myPlayerId={authSession?.player.id ?? null}
          isOnline={multiplayer.status === 'connected'}
          isOpen={chatOpen}
          unreadCount={chatUnreadCount}
          sonarVisible={sonarVisible}
          touchControlsActive={touchControlsActive}
          isCompactScreen={isCompactScreen}
          onToggleOpen={handleToggleChat}
          onSendMessage={handleSendChat}
          onOpenAuth={() => {
            if (serverWakeStatus === 'offline') {
              void refreshServerHealth();
            }
            setAuthModalOpen(true);
          }}
        />
      )}

      {leaderboardOpen && (
        <LeaderboardModal
          authToken={authSession?.token ?? null}
          myPlayerId={authSession?.player.id ?? null}
          npcEntries={metrics.npcLeaderboard}
          localPlayer={{
            displayName: authSession?.player.displayName ?? 'Thuyền trưởng (Bạn)',
            boatCode: authSession?.player.boatCode ?? 'NA-90268-TS',
            money: metrics.economy.moneyVnd,
            totalFishCaughtKg: metrics.stats.totalFishCaughtKg,
            shipTier: metrics.shipTier,
            isOnline: multiplayer.status === 'connected',
          }}
          onlinePlayerIds={onlineRemotePlayerIds}
          onClose={() => setLeaderboardOpen(false)}
        />
      )}

      {almanacOpen && (
        <FishAlmanacModal
          almanac={metrics.almanac}
          onClose={() => setAlmanacOpen(false)}
        />
      )}

      {tripSummary && (
        <TripSummaryModal
          summary={tripSummary}
          onRefuelAndSail={handleRefuelAndSailFromSummary}
          onCloseAndLeaderboard={() => {
            setTripSummary(null);
            setLeaderboardOpen(true);
          }}
          onCloseOnly={() => setTripSummary(null)}
        />
      )}

      {activeTradeSession && authSession && (
        <TradeModal
          session={activeTradeSession}
          myPlayerId={authSession.player.id}
          errorMessage={tradeErrorMsg}
          onUpdateOffer={handleTradeUpdateOffer}
          onSetConfirm={handleTradeSetConfirm}
          onCancel={handleCancelTrade}
        />
      )}

      {/* High-priority Trade Warning/Error Toast (z-[60] so it is ALWAYS visible above TradeModal) */}
      {tradeErrorToast && (
        <div className="pointer-events-none fixed top-4 left-1/2 z-[60] -translate-x-1/2 px-3">
          <div className="max-w-lg rounded-xl border border-rose-400/80 bg-rose-950/95 px-4 py-2 text-center text-xs font-bold text-rose-100 shadow-2xl backdrop-blur-md">
            ⚠️ {tradeErrorToast}
          </div>
        </div>
      )}

      {settingsOpen && (
        <SettingsModal
          graphicsQuality={environment.graphicsQuality}
          showFps={showFpsCounter}
          showKeyHints={showKeyHints}
          touchControlMode={touchControlMode}
          audioSettings={audioSettings}
          saveStatus={metrics.saveStatus}
          authPlayer={authSession?.player ?? null}
          serverOnline={serverOnline}
          cloudSyncState={cloudSyncState}
          onOpenAuthModal={() => {
            if (serverWakeStatus === 'offline') {
              void refreshServerHealth();
            }
            setAuthModalOpen(true);
          }}
          onLogout={handleLogout}
          onGraphicsQualityChange={handleGraphicsQualityChange}
          onShowFpsChange={setShowFpsCounter}
          onShowKeyHintsChange={setShowKeyHints}
          onTouchControlModeChange={handleTouchControlModeChange}
          onAudioSettingsChange={handleAudioSettingsChange}
          onTestAudio={handleTestAudio}
          onSaveNow={handleSaveNow}
          onResetProgress={handleResetProgress}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {!mobileSplashOpen && authModalOpen && (
        <AuthModal
          serverWakeStatus={serverWakeStatus}
          wakeElapsedSec={wakeElapsedSec}
          canClose={true}
          onRefreshHealth={() => void refreshServerHealth()}
          onAuthSuccess={handleAuthSuccess}
          onPlayOffline={handlePlayOffline}
          onClose={handlePlayOffline}
        />
      )}
    </main>
  );
}

export default App;
