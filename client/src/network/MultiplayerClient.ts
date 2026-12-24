import { sanitizePlayerSaveData, type PlayerSaveData } from '../engine/systems/SaveSystem';
import type {
  FishSpeciesId,
  MultiplayerConnectionStatus,
  MultiplayerDiagnostics,
  PurseSeinePhase,
  TradeInviteEvent,
  TradeLimitsPayload,
  TradeOfferPayload,
  TradeSessionState,
  VhfChatMessage,
  WeatherStateId,
} from '../types/environment';
import { getApiBaseUrl } from './ApiClient';

export interface RemotePlayerState {
  playerId: number;
  displayName: string;
  boatCode: string;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  throttle: number;
  rudder: number;
  lightOn: boolean;
  lightsLevel: number;
  radarLevel: number;
  netState: PurseSeinePhase;
  netPoints: [number, number][];
  hornActive: boolean;
  speaking: boolean;
  sosActive: boolean;
  sosReason: string;
  towingActive: boolean;
}

export interface VhfAudioPacket {
  senderId: number;
  senderName: string;
  boatCode: string;
  displayName: string;
  mimeType: string;
  audioBase64: string;
}

export interface NpcVhfChatPacket {
  boatCode: string;
  displayName: string;
  message: string;
  timestamp: number;
}

export interface SosAlertPacket {
  senderId: number;
  boatCode: string;
  displayName: string;
  x: number;
  z: number;
  reason: string;
  timestamp: number;
}

export interface SosResolvedPacket {
  targetId: number;
  targetBoatCode: string;
  rescuerId: number;
  rescuerBoatCode: string;
  rescuerName: string;
  reward: number;
  save: PlayerSaveData | null;
}

export interface SosCancelledPacket {
  playerId: number;
  boatCode: string;
}

export interface TowStatePacket {
  playerId: number;
  boatCode: string;
  active: boolean;
}

export interface VoiceSpeakingEvent {
  playerId: number;
  boatCode: string;
  displayName: string;
  speaking: boolean;
}

export interface TradeInviteSentEvent {
  tradeId: string;
  targetPlayerId: number;
  boatCode: string;
  displayName: string;
}

export interface TradeCompletedEvent {
  tradeId: string;
  partnerBoatCode: string;
  save: PlayerSaveData | null;
}

export interface TradeCancelledEvent {
  tradeId: string;
  reason: string;
}

export interface WorldSnapshotPacket {
  serverTimeMs: number;
  seq: number;
  onlineCount: number;
  timeOfDay: number;
  weather: WeatherStateId;
  weatherNext: WeatherStateId;
  stormWarningSeconds: number;
  players: RemotePlayerState[];
}

export interface PlayerJoinLeaveEvent {
  playerId: number;
  displayName: string;
  boatCode: string;
  onlineCount: number;
}

export interface PlayerHornEvent {
  playerId: number;
  boatCode: string;
  x: number;
  z: number;
  active: boolean;
}

export interface LocalVesselOutgoingState {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  throttle: number;
  rudder: number;
  lightOn: boolean;
  lightsLevel: number;
  radarLevel: number;
  netState: PurseSeinePhase;
  netPoints: [number, number][];
  towingActive?: boolean;
}

export interface MultiplayerClientCallbacks {
  /** Called by internal 10 Hz setInterval & immediately inside ws.onopen (decoupled from rAF) */
  getLocalState?: () => LocalVesselOutgoingState | null;
  onStatusChange?: (status: MultiplayerConnectionStatus, onlineCount: number) => void;
  onWorldSnapshot?: (snapshot: WorldSnapshotPacket) => void;
  onPlayerJoin?: (event: PlayerJoinLeaveEvent) => void;
  onPlayerLeave?: (event: PlayerJoinLeaveEvent) => void;
  onPlayerHorn?: (event: PlayerHornEvent) => void;
  onVhfAudio?: (event: VhfAudioPacket) => void;
  onVoiceSpeaking?: (event: VoiceSpeakingEvent) => void;
  onTradeInvite?: (event: TradeInviteEvent) => void;
  onTradeInviteSent?: (event: TradeInviteSentEvent) => void;
  onTradeState?: (state: TradeSessionState) => void;
  onTradeCompleted?: (event: TradeCompletedEvent) => void;
  onTradeCancelled?: (event: TradeCancelledEvent) => void;
  onTradeError?: (message: string) => void;
  onChatMessage?: (message: VhfChatMessage) => void;
  onChatHistory?: (messages: VhfChatMessage[]) => void;
  onNpcVhfChat?: (packet: NpcVhfChatPacket) => void;
  onSosAlert?: (packet: SosAlertPacket) => void;
  onSosResolved?: (packet: SosResolvedPacket) => void;
  onSosCancelled?: (packet: SosCancelledPacket) => void;
  onTowState?: (packet: TowStatePacket) => void;
  onSessionRejected?: (code: number, reason: string) => void;
}

const MAX_OUTGOING_NET_POINTS = 32;
const BACKOFF_SCHEDULE_MS = [2000, 3500, 5000, 7500, 10000] as const;

/**
 * Resolves WebSocket URL from ApiClient base URL:
 *   http://localhost:8080 -> ws://localhost:8080/ws/world?token=...
 *   https://host          -> wss://host/ws/world?token=...
 * Automatically enforces `wss://` whenever the page itself is loaded over `https://`
 * (preventing Mixed Content blocks on Vercel / Render Cloud deployments).
 */
function buildWebSocketUrl(token: string): string {
  const rawBase = getApiBaseUrl().trim().replace(/\/+$/, '');
  const isHttpsPage =
    typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isLocalHost = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(rawBase);

  let wsBase: string;
  if (/^wss?:\/\//i.test(rawBase)) {
    wsBase = isHttpsPage && !isLocalHost ? rawBase.replace(/^ws:\/\//i, 'wss://') : rawBase;
  } else if (/^https:\/\//i.test(rawBase)) {
    wsBase = rawBase.replace(/^https:\/\//i, 'wss://');
  } else if (/^http:\/\//i.test(rawBase)) {
    wsBase = rawBase.replace(/^http:\/\//i, isHttpsPage && !isLocalHost ? 'wss://' : 'ws://');
  } else {
    wsBase = `${isHttpsPage ? 'wss://' : 'ws://'}${rawBase}`;
  }

  return `${wsBase}/ws/world?token=${encodeURIComponent(token)}`;
}

function downsampleNetPoints(points: [number, number][]): [number, number][] {
  if (points.length <= MAX_OUTGOING_NET_POINTS) {
    return points.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
  }
  const out: [number, number][] = [];
  const step = (points.length - 1) / (MAX_OUTGOING_NET_POINTS - 1);
  for (let i = 0; i < MAX_OUTGOING_NET_POINTS; i++) {
    const pt = points[Math.min(points.length - 1, Math.round(i * step))];
    out.push([Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10]);
  }
  return out;
}

function parseWeather(raw: unknown): WeatherStateId {
  if (raw === 'CALM' || raw === 'BREEZY' || raw === 'RAIN' || raw === 'STORM') return raw;
  return 'BREEZY';
}

function parseNetState(raw: unknown): PurseSeinePhase {
  if (raw === 'IDLE' || raw === 'DEPLOYING' || raw === 'CLOSING' || raw === 'HAULING') return raw;
  return 'IDLE';
}

/**
 * Pure TypeScript WebSocket client for real-time multiplayer vessel sync (Step 6B).
 * Handles automatic exponential-backoff reconnect (2s..10s) without interrupting sailing.
 */
export class MultiplayerClient {
  private readonly callbacks: MultiplayerClientCallbacks;
  private activeWs: WebSocket | null = null;
  private activeInstanceId = 0;
  private activeToken: string | null = null;
  private shouldStayConnected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private stateSendTimer: number | null = null;
  private visibilityBound = false;
  private latestSnapshot: WorldSnapshotPacket | null = null;
  private status: MultiplayerConnectionStatus = 'offline';
  private onlineCount = 0;

  // Live diagnostics counters for Dev DebugHUD verification
  private txCount = 0;
  private rxCount = 0;
  private lastSeq = 0;
  private lastRemoteCount = 0;

  constructor(callbacks: MultiplayerClientCallbacks) {
    this.callbacks = callbacks;
  }

  public getStatus(): MultiplayerConnectionStatus {
    return this.status;
  }

  public getLatestSnapshot(): WorldSnapshotPacket | null {
    return this.latestSnapshot;
  }

  public getDiagnostics(): MultiplayerDiagnostics {
    let wsState: MultiplayerDiagnostics['wsState'] = 'CLOSED';
    if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
      wsState = 'OPEN';
    } else if (this.status === 'reconnecting') {
      wsState = 'RECONNECTING';
    } else if (
      this.status === 'connecting' ||
      (this.activeWs && this.activeWs.readyState === WebSocket.CONNECTING)
    ) {
      wsState = 'CONNECTING';
    }
    return {
      wsState,
      txCount: this.txCount,
      rxCount: this.rxCount,
      remoteBoats: this.lastRemoteCount,
      lastSeq: this.lastSeq,
    };
  }

  public isConnected(): boolean {
    return this.activeWs !== null && this.activeWs.readyState === WebSocket.OPEN;
  }

  public connect(token: string): void {
    if (!token) return;
    if (this.activeToken === token && this.shouldStayConnected && this.activeWs) {
      return;
    }
    this.disconnect();
    this.activeToken = token;
    this.shouldStayConnected = true;
    this.reconnectAttempt = 0;
    this.txCount = 0;
    this.rxCount = 0;
    this.lastSeq = 0;
    this.lastRemoteCount = 0;
    this.attachVisibilityHeartbeat();
    this.openSocket(false);
  }

  public disconnect(): void {
    this.shouldStayConnected = false;
    this.activeToken = null;
    this.activeInstanceId += 1;
    this.reconnectAttempt = 0;
    this.latestSnapshot = null;
    this.lastRemoteCount = 0;
    this.stopStateLoop();
    this.detachVisibilityHeartbeat();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeWs) {
      const s = this.activeWs;
      this.activeWs = null;
      s.onopen = null;
      s.onmessage = null;
      s.onerror = null;
      s.onclose = null;
      try {
        if (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING) {
          s.close(1000, 'Client disconnect');
        }
      } catch {
        // Ignore close errors
      }
    }
    this.onlineCount = 0;
    this.updateStatus('offline', 0);
  }

  /** Immediately pushes the latest vessel STATE (or PING heartbeat) over the open WebSocket. */
  public pushLocalStateNow(): void {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) return;
    const state = this.callbacks.getLocalState?.();
    if (state) {
      this.sendState(state);
    } else {
      this.sendPing();
    }
  }

  public sendPing(): void {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) return;
    try {
      this.activeWs.send('{"type":"PING"}');
      this.txCount += 1;
    } catch {
      // Ignore transient send failures
    }
  }

  private startStateLoop(): void {
    this.stopStateLoop();
    // Independent 10 Hz setInterval (decoupled from requestAnimationFrame) so background tabs stay alive
    this.stateSendTimer = window.setInterval(() => {
      this.pushLocalStateNow();
    }, 100);
  }

  private stopStateLoop(): void {
    if (this.stateSendTimer !== null) {
      window.clearInterval(this.stateSendTimer);
      this.stateSendTimer = null;
    }
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.isConnected()) {
      this.pushLocalStateNow();
    }
  };

  private attachVisibilityHeartbeat(): void {
    if (this.visibilityBound || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityBound = true;
  }

  private detachVisibilityHeartbeat(): void {
    if (!this.visibilityBound || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityBound = false;
  }

  public sendState(state: LocalVesselOutgoingState): void {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) return;
    const payload: Record<string, unknown> = {
      type: 'STATE',
      x: Math.round(state.x * 100) / 100,
      z: Math.round(state.z * 100) / 100,
      yaw: Math.round(state.yaw * 1000) / 1000,
      speed: Math.round(state.speed * 100) / 100,
      throttle: Math.round(state.throttle * 100) / 100,
      rudder: Math.round(state.rudder * 100) / 100,
      lightOn: state.lightOn,
      lightsLevel: state.lightsLevel,
      radarLevel: state.radarLevel,
      netState: state.netState,
      towingActive: Boolean(state.towingActive),
    };
    if (state.netState !== 'IDLE' && state.netPoints.length > 0) {
      payload.netPoints = downsampleNetPoints(state.netPoints);
    }
    try {
      this.activeWs.send(JSON.stringify(payload));
      this.txCount += 1;
    } catch {
      // Ignore transient send failures
    }
  }

  public sendHorn(active: boolean): void {
    this.sendRawJson({ type: 'HORN', active });
  }

  public sendVhfAudio(packet: {
    senderId: number;
    senderName: string;
    mimeType: string;
    audioBase64: string;
  }): void {
    this.sendRawJson({
      type: 'vhf_audio',
      senderId: packet.senderId,
      senderName: packet.senderName,
      mimeType: packet.mimeType,
      audioBase64: packet.audioBase64,
    });
  }

  public sendVoiceSpeaking(speaking: boolean): void {
    this.sendRawJson({ type: 'VOICE_SPEAKING', speaking });
  }

  public sendTradeInvite(targetPlayerId: number): void {
    this.sendRawJson({ type: 'TRADE_INVITE', targetPlayerId });
  }

  public sendTradeAccept(tradeId: string): void {
    this.sendRawJson({ type: 'TRADE_ACCEPT', tradeId });
  }

  public sendTradeDecline(tradeId: string): void {
    this.sendRawJson({ type: 'TRADE_DECLINE', tradeId });
  }

  public sendTradeUpdateOffer(tradeId: string, offer: TradeOfferPayload): void {
    this.sendRawJson({ type: 'TRADE_UPDATE_OFFER', tradeId, offer });
  }

  public sendTradeConfirm(tradeId: string, ready: boolean): void {
    this.sendRawJson({ type: 'TRADE_CONFIRM', tradeId, ready });
  }

  public sendTradeCancel(tradeId?: string): void {
    this.sendRawJson({ type: 'TRADE_CANCEL', tradeId: tradeId ?? '' });
  }

  public sendChatMessage(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.sendRawJson({ type: 'CHAT_SEND', text: trimmed.slice(0, 160) });
  }

  public sendNpcVhfChat(boatCode: string, displayName: string, message: string): void {
    const cleaned = message.trim();
    if (!cleaned) return;
    this.sendRawJson({
      type: 'npc_vhf_chat',
      boatCode: boatCode.trim().slice(0, 24),
      displayName: displayName.trim().slice(0, 48),
      message: cleaned.slice(0, 240),
    });
  }

  public sendSosStart(reason: string): void {
    this.sendRawJson({
      type: 'sos_start',
      reason: (reason.trim() || 'Khẩn cấp').slice(0, 40),
    });
  }

  public sendSosCancel(): void {
    this.sendRawJson({ type: 'sos_cancel' });
  }

  public sendSosAssist(targetId: number): void {
    this.sendRawJson({ type: 'sos_assist', targetId });
  }

  public sendTowState(active: boolean): void {
    this.sendRawJson({ type: 'tow_state', active });
  }

  private sendRawJson(payload: Record<string, unknown>): void {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) return;
    try {
      this.activeWs.send(JSON.stringify(payload));
      this.txCount += 1;
    } catch {
      // Ignore transient send failures
    }
  }

  private openSocket(isReconnect: boolean): void {
    if (!this.shouldStayConnected || !this.activeToken) return;
    this.updateStatus(isReconnect ? 'reconnecting' : 'connecting', this.onlineCount);

    const instanceId = ++this.activeInstanceId;
    let ws: WebSocket;
    try {
      ws = new WebSocket(buildWebSocketUrl(this.activeToken));
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.activeWs = ws;

    ws.onopen = () => {
      if (ws !== this.activeWs || instanceId !== this.activeInstanceId) return;
      this.reconnectAttempt = 0;
      this.onlineCount = Math.max(1, this.onlineCount);
      this.updateStatus('connected', this.onlineCount);
      // Immediately transmit our live coordinates on open & kick off independent 10 Hz loop
      this.pushLocalStateNow();
      this.startStateLoop();
    };

    ws.onmessage = (event: MessageEvent) => {
      if (ws !== this.activeWs || instanceId !== this.activeInstanceId) return;
      if (typeof event.data !== 'string') return;
      this.handleRawMessage(event.data);
    };

    ws.onerror = () => {
      if (ws !== this.activeWs || instanceId !== this.activeInstanceId) return;
      // onclose fires right after onerror and handles reconnect cleanly
    };

    ws.onclose = (event: CloseEvent) => {
      if (ws !== this.activeWs || instanceId !== this.activeInstanceId) return;
      this.activeWs = null;
      this.stopStateLoop();

      // 4001 = invalid/expired token, 4002 = replaced by another browser tab
      if (event.code === 4001 || event.code === 4002) {
        this.shouldStayConnected = false;
        this.activeToken = null;
        this.detachVisibilityHeartbeat();
        this.updateStatus('offline', 0);
        this.callbacks.onSessionRejected?.(event.code, event.reason || '');
        return;
      }

      if (this.shouldStayConnected) {
        this.scheduleReconnect();
      } else {
        this.updateStatus('offline', 0);
      }
    };
  }

  private scheduleReconnect(): void {
    if (!this.shouldStayConnected || !this.activeToken) return;
    if (this.reconnectTimer !== null) return;

    const delayMs =
      BACKOFF_SCHEDULE_MS[Math.min(this.reconnectAttempt, BACKOFF_SCHEDULE_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.updateStatus('reconnecting', 0);

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldStayConnected && this.activeToken) {
        this.openSocket(true);
      }
    }, delayMs);
  }

  private handleRawMessage(raw: string): void {
    let parsed: Record<string, unknown>;
    try {
      const obj: unknown = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return;
      parsed = obj as Record<string, unknown>;
    } catch {
      return;
    }

    const type = parsed.type;
    if (type === 'WORLD_SNAPSHOT') {
      const onlineCount = Math.max(1, Number(parsed.onlineCount) || 1);
      if (onlineCount !== this.onlineCount) {
        this.onlineCount = onlineCount;
        this.callbacks.onStatusChange?.(this.status, this.onlineCount);
      }
      const rawPlayers = Array.isArray(parsed.players) ? parsed.players : [];
      const players: RemotePlayerState[] = [];
      for (const item of rawPlayers) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Record<string, unknown>;
        const id = Number(p.playerId);
        if (!Number.isFinite(id)) continue;

        const netPoints: [number, number][] = [];
        if (Array.isArray(p.netPoints)) {
          for (const pair of p.netPoints) {
            if (Array.isArray(pair) && pair.length >= 2) {
              const px = Number(pair[0]);
              const pz = Number(pair[1]);
              if (Number.isFinite(px) && Number.isFinite(pz)) {
                netPoints.push([px, pz]);
              }
            }
          }
        }

        players.push({
          playerId: id,
          displayName: typeof p.displayName === 'string' ? p.displayName : 'Thuyền trưởng',
          boatCode: typeof p.boatCode === 'string' ? p.boatCode : 'NA-00000-TS',
          x: Number(p.x) || 0,
          z: Number(p.z) || 0,
          yaw: Number(p.yaw) || 0,
          speed: Number(p.speed) || 0,
          throttle: Number(p.throttle) || 0,
          rudder: Number(p.rudder) || 0,
          lightOn: Boolean(p.lightOn),
          lightsLevel: Math.min(4, Math.max(1, Number(p.lightsLevel) || 1)),
          radarLevel: Math.min(4, Math.max(1, Number(p.radarLevel) || 1)),
          netState: parseNetState(p.netState),
          netPoints,
          hornActive: Boolean(p.hornActive),
          speaking: Boolean(p.speaking),
          sosActive: Boolean(p.sosActive),
          sosReason: typeof p.sosReason === 'string' ? p.sosReason : '',
          towingActive: Boolean(p.towingActive),
        });
      }

      const seq = Math.max(0, Number(parsed.seq) || 0);
      const warnRaw = parsed.stormWarningSec ?? parsed.stormWarningSeconds;
      const snapshot: WorldSnapshotPacket = {
        serverTimeMs: Number(parsed.serverTimeMs) || Date.now(),
        seq,
        onlineCount,
        timeOfDay: Number(parsed.timeOfDay) || 17.25,
        weather: parseWeather(parsed.weather),
        weatherNext: parseWeather(parsed.weatherNext ?? parsed.weather),
        stormWarningSeconds: Math.max(0, Number(warnRaw) || 0),
        players,
      };
      this.rxCount += 1;
      this.lastSeq = seq;
      this.lastRemoteCount = players.length;
      this.latestSnapshot = snapshot;
      this.callbacks.onWorldSnapshot?.(snapshot);
    } else if (type === 'PLAYER_JOIN') {
      const onlineCount = Math.max(1, Number(parsed.onlineCount) || this.onlineCount + 1);
      this.onlineCount = onlineCount;
      this.callbacks.onStatusChange?.(this.status, onlineCount);
      this.callbacks.onPlayerJoin?.({
        playerId: Number(parsed.playerId) || 0,
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        onlineCount,
      });
    } else if (type === 'PLAYER_LEAVE') {
      const onlineCount = Math.max(1, Number(parsed.onlineCount) || Math.max(1, this.onlineCount - 1));
      this.onlineCount = onlineCount;
      this.callbacks.onStatusChange?.(this.status, onlineCount);
      this.callbacks.onPlayerLeave?.({
        playerId: Number(parsed.playerId) || 0,
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        onlineCount,
      });
    } else if (type === 'PLAYER_HORN') {
      this.callbacks.onPlayerHorn?.({
        playerId: Number(parsed.playerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        x: Number(parsed.x) || 0,
        z: Number(parsed.z) || 0,
        active: Boolean(parsed.active),
      });
    } else if (type === 'vhf_audio') {
      const audioBase64 = typeof parsed.audioBase64 === 'string' ? parsed.audioBase64 : '';
      if (audioBase64.length > 0) {
        const boatCode =
          typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS';
        const displayName =
          typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng';
        const senderName =
          typeof parsed.senderName === 'string' && parsed.senderName.trim().length > 0
            ? parsed.senderName.trim()
            : boatCode;
        this.callbacks.onVhfAudio?.({
          senderId: Number(parsed.senderId) || 0,
          senderName,
          boatCode,
          displayName,
          mimeType: typeof parsed.mimeType === 'string' ? parsed.mimeType : 'audio/webm',
          audioBase64,
        });
      }
    } else if (type === 'VOICE_SPEAKING') {
      this.callbacks.onVoiceSpeaking?.({
        playerId: Number(parsed.playerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
        speaking: Boolean(parsed.speaking),
      });
    } else if (type === 'TRADE_INVITE') {
      this.callbacks.onTradeInvite?.({
        tradeId: String(parsed.tradeId ?? ''),
        fromPlayerId: Number(parsed.fromPlayerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
      });
    } else if (type === 'TRADE_INVITE_SENT') {
      this.callbacks.onTradeInviteSent?.({
        tradeId: String(parsed.tradeId ?? ''),
        targetPlayerId: Number(parsed.targetPlayerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
      });
    } else if (type === 'TRADE_STATE') {
      const state = parseTradeState(parsed);
      if (state) this.callbacks.onTradeState?.(state);
    } else if (type === 'TRADE_COMPLETED') {
      this.callbacks.onTradeCompleted?.({
        tradeId: String(parsed.tradeId ?? ''),
        partnerBoatCode:
          typeof parsed.partnerBoatCode === 'string' ? parsed.partnerBoatCode : 'NA-00000-TS',
        save: parsed.save ? sanitizePlayerSaveData(parsed.save) : null,
      });
    } else if (type === 'TRADE_CANCELLED') {
      this.callbacks.onTradeCancelled?.({
        tradeId: String(parsed.tradeId ?? ''),
        reason: typeof parsed.reason === 'string' ? parsed.reason : 'Phiên trao đổi đã kết thúc.',
      });
    } else if (type === 'TRADE_ERROR') {
      this.callbacks.onTradeError?.(
        typeof parsed.message === 'string' ? parsed.message : 'Không thể thực hiện trao đổi.',
      );
    } else if (type === 'CHAT_MSG') {
      const msg = parseChatMessage(parsed);
      if (msg) this.callbacks.onChatMessage?.(msg);
    } else if (type === 'npc_vhf_chat') {
      const message = typeof parsed.message === 'string' ? parsed.message.trim() : '';
      if (message.length > 0) {
        const boatCode =
          typeof parsed.boatCode === 'string' && parsed.boatCode.trim().length > 0
            ? parsed.boatCode.trim()
            : 'NA-90214-TS';
        const displayName =
          typeof parsed.displayName === 'string' && parsed.displayName.trim().length > 0
            ? parsed.displayName.trim()
            : 'Ngư dân Quỳnh Lập';
        this.callbacks.onNpcVhfChat?.({
          boatCode,
          displayName,
          message,
          timestamp: Number(parsed.timestamp) || Date.now(),
        });
      }
    } else if (type === 'sos_alert') {
      this.callbacks.onSosAlert?.({
        senderId: Number(parsed.senderId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : 'Thuyền trưởng',
        x: Number(parsed.x) || 0,
        z: Number(parsed.z) || 0,
        reason: typeof parsed.reason === 'string' && parsed.reason.trim() ? parsed.reason : 'Khẩn cấp',
        timestamp: Number(parsed.timestamp) || Date.now(),
      });
    } else if (type === 'sos_resolved') {
      this.callbacks.onSosResolved?.({
        targetId: Number(parsed.targetId) || 0,
        targetBoatCode:
          typeof parsed.targetBoatCode === 'string' ? parsed.targetBoatCode : 'NA-00000-TS',
        rescuerId: Number(parsed.rescuerId) || 0,
        rescuerBoatCode:
          typeof parsed.rescuerBoatCode === 'string' ? parsed.rescuerBoatCode : 'NA-00000-TS',
        rescuerName:
          typeof parsed.rescuerName === 'string' ? parsed.rescuerName : 'Thuyền trưởng',
        reward: Number(parsed.reward) || 500_000,
        save: parsed.save ? sanitizePlayerSaveData(parsed.save) : null,
      });
    } else if (type === 'sos_cancelled') {
      this.callbacks.onSosCancelled?.({
        playerId: Number(parsed.playerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
      });
    } else if (type === 'tow_state') {
      this.callbacks.onTowState?.({
        playerId: Number(parsed.playerId) || 0,
        boatCode: typeof parsed.boatCode === 'string' ? parsed.boatCode : 'NA-00000-TS',
        active: Boolean(parsed.active),
      });
    } else if (type === 'CHAT_HISTORY') {
      const rawArr = Array.isArray(parsed.messages) ? parsed.messages : [];
      const history: VhfChatMessage[] = [];
      for (const item of rawArr) {
        if (item && typeof item === 'object') {
          const msg = parseChatMessage(item as Record<string, unknown>);
          if (msg) history.push(msg);
        }
      }
      this.callbacks.onChatHistory?.(history);
    }
  }

  private updateStatus(next: MultiplayerConnectionStatus, onlineCount: number): void {
    this.status = next;
    this.onlineCount = onlineCount;
    this.callbacks.onStatusChange?.(next, onlineCount);
  }
}

const TRADE_SPECIES_KEYS: readonly FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];

function parseCargoMap(raw: unknown): Record<FishSpeciesId, number> {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as Record<FishSpeciesId, number>;
  for (const sp of TRADE_SPECIES_KEYS) {
    out[sp] = Math.max(0, Math.round(Number(obj[sp]) || 0));
  }
  return out;
}

function parseOffer(raw: unknown): TradeOfferPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    money: Math.max(0, Math.round(Number(obj.money) || 0)),
    fuel: Math.max(0, Number(obj.fuel) || 0),
    ice: Math.max(0, Number(obj.ice) || 0),
    cargo: parseCargoMap(obj.cargo),
  };
}

function parseLimits(raw: unknown): TradeLimitsPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    money: Math.max(0, Math.round(Number(obj.money) || 0)),
    fuel: Math.max(0, Number(obj.fuel) || 0),
    maxFuel: Math.max(300, Number(obj.maxFuel) || 300),
    ice: Math.max(0, Number(obj.ice) || 0),
    maxIce: Math.max(400, Number(obj.maxIce) || 400),
    usedCargoKg: Math.max(0, Math.round(Number(obj.usedCargoKg) || 0)),
    maxCargoKg: Math.max(2000, Math.round(Number(obj.maxCargoKg) || 2000)),
    cargo: parseCargoMap(obj.cargo),
  };
}

function parseChatMessage(obj: Record<string, unknown>): VhfChatMessage | null {
  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  if (!text) return null;
  return {
    id: String(obj.id ?? `${Date.now()}-${Math.random()}`),
    playerId: Number(obj.playerId) || 0,
    displayName: typeof obj.displayName === 'string' ? obj.displayName : 'Thuyền trưởng',
    boatCode: typeof obj.boatCode === 'string' ? obj.boatCode : 'VHF-16',
    text,
    timestamp: Number(obj.timestamp) || Date.now(),
    system: Boolean(obj.system),
  };
}

function parseTradeState(parsed: Record<string, unknown>): TradeSessionState | null {
  const tradeId = typeof parsed.tradeId === 'string' ? parsed.tradeId : '';
  if (!tradeId) return null;
  return {
    tradeId,
    playerAId: Number(parsed.playerAId) || 0,
    boatCodeA: typeof parsed.boatCodeA === 'string' ? parsed.boatCodeA : 'NA-00000-TS',
    displayNameA: typeof parsed.displayNameA === 'string' ? parsed.displayNameA : 'Thuyền trưởng',
    playerBId: Number(parsed.playerBId) || 0,
    boatCodeB: typeof parsed.boatCodeB === 'string' ? parsed.boatCodeB : 'NA-00000-TS',
    displayNameB: typeof parsed.displayNameB === 'string' ? parsed.displayNameB : 'Thuyền trưởng',
    readyA: Boolean(parsed.readyA),
    readyB: Boolean(parsed.readyB),
    committing: Boolean(parsed.committing),
    offerA: parseOffer(parsed.offerA),
    offerB: parseOffer(parsed.offerB),
    limitsA: parseLimits(parsed.limitsA),
    limitsB: parseLimits(parsed.limitsB),
  };
}
