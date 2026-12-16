import type { VoiceSpeakerInfo } from '../types/environment';
import type { RemotePlayerState, VoiceSignalEvent } from './MultiplayerClient';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/** Supports up to 10 captains total (local + 9 remote P2P audio peers) */
const MAX_REMOTE_VOICE_PEERS = 9;
/** Cap simultaneous audible voices to the 3 closest speaking captains so VHF never turns chaotic */
const MAX_SIMULTANEOUS_SPEAKERS = 3;

export interface VoiceDiagnostics {
  iceState: string;
  rxCount: number;
  peerCount: number;
}

interface VoicePeerEntry {
  playerId: number;
  boatCode: string;
  displayName: string;
  pc: RTCPeerConnection;
  makingOffer: boolean;
  pendingRenegotiation: boolean;
  remoteDescSet: boolean;
  pendingIce: RTCIceCandidateInit[];
  remoteStream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  distanceMeters: number;
  speaking: boolean;
}

export interface VoicePlaybackSettings {
  muted: boolean;
  masterVolume: number;
  voiceVolume: number;
  voiceSpeakerMuted: boolean;
}

export interface VoiceChatCallbacks {
  getAudioTarget: () => { ctx: AudioContext; inputNode: AudioNode } | null;
  sendSignal: (
    type: 'VOICE_OFFER' | 'VOICE_ANSWER' | 'VOICE_ICE',
    targetPlayerId: number,
    payload: unknown,
  ) => void;
  sendSpeaking: (speaking: boolean) => void;
  onLocalSpeakingChange?: (speaking: boolean) => void;
  onActiveSpeakersChange?: (speakers: VoiceSpeakerInfo[]) => void;
  onDiagnosticsChange?: (diag: VoiceDiagnostics) => void;
  onWarning?: (message: string) => void;
}

function ensureIosPlayAndRecordSession(): void {
  try {
    if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session && session.type !== 'play-and-record') {
        session.type = 'play-and-record';
      }
    }
  } catch {
    // Ignore unsupported audioSession API
  }
}

/**
 * WebRTC P2P Maritime VHF Voice Chat Engine (iOS WebKit, Android & Desktop resilient):
 * - Forces navigator.audioSession.type = 'play-and-record' so iOS allows BOTH playback & mic capture
 * - Always establishes RTCPeerConnection with receive-only audio transceiver even if mic fails/ungranted
 * - Mounts remote <audio playsinline autoplay> directly into document.body (hidden) with autoplay retry queue
 * - Deterministic string-ID initiator (String(myId) < String(peerId)) + polite peer glare rollback
 * - Emits live WebRTC diagnostics (iceConnectionState & received audio stream count)
 */
export class VoiceChatClient {
  private readonly callbacks: VoiceChatCallbacks;
  private readonly peers = new Map<number, VoicePeerEntry>();
  private readonly pendingPlayEls = new Set<HTMLAudioElement>();

  private localPlayerId: number | null = null;
  private localStream: MediaStream | null = null;
  private localTrack: MediaStreamTrack | null = null;
  private micRequesting = false;
  private lastMicWarningAtMs = 0;
  private pttHeld = false;
  private localTransmitting = false;
  private continuousMode = false;
  private disposed = false;

  private lastDiagKey = '';

  private playbackSettings: VoicePlaybackSettings = {
    muted: false,
    masterVolume: 0.78,
    voiceVolume: 0.9,
    voiceSpeakerMuted: false,
  };

  constructor(callbacks: VoiceChatCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined') {
      window.addEventListener('touchend', this.handleRetryQueuedPlayback, {
        passive: true,
        capture: true,
      });
      window.addEventListener('click', this.handleRetryQueuedPlayback, {
        passive: true,
        capture: true,
      });
    }
  }

  public setLocalPlayerId(playerId: number | null): void {
    this.localPlayerId = playerId;
    if (playerId === null) {
      this.disconnectAllPeers();
      this.setTransmittingState(false);
    }
  }

  public setPlaybackSettings(settings: VoicePlaybackSettings): void {
    this.playbackSettings = { ...settings };
    this.recomputeSpatialMixAndSpeakers();
  }

  public setContinuousMode(enabled: boolean): void {
    this.continuousMode = enabled;
    if (enabled) {
      void this.ensureMicAndSetTransmit(true);
    } else if (!this.pttHeld) {
      this.setTransmittingState(false);
    }
  }

  public isTransmitting(): boolean {
    return this.localTransmitting;
  }

  /** Push-to-Talk handler (PC [V] hold or Mobile VHF button hold). */
  public setPushToTalkPressed(pressed: boolean): void {
    if (this.disposed || this.localPlayerId === null) return;
    if (this.continuousMode) {
      if (pressed) {
        if (this.localTransmitting) {
          this.setTransmittingState(false);
        } else {
          void this.ensureMicAndSetTransmit(true);
        }
      }
      return;
    }

    this.pttHeld = pressed;
    if (pressed) {
      void this.ensureMicAndSetTransmit(true);
    } else {
      this.setTransmittingState(false);
    }
  }

  /** Reconciles P2P audio connections & spatial distance gains against live ocean players. */
  public syncRemotePlayers(
    players: RemotePlayerState[],
    localX: number,
    localZ: number,
  ): void {
    if (this.disposed || this.localPlayerId === null) return;

    const sorted = players
      .filter((p) => p.playerId !== this.localPlayerId)
      .map((p) => ({
        player: p,
        dist: Math.hypot(p.x - localX, p.z - localZ),
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_REMOTE_VOICE_PEERS);

    const activeIds = new Set<number>();

    for (const item of sorted) {
      const p = item.player;
      activeIds.add(p.playerId);
      let entry = this.peers.get(p.playerId);
      if (!entry) {
        entry = this.createPeer(p.playerId, p.boatCode, p.displayName);
      }
      entry.distanceMeters = item.dist;
      entry.boatCode = p.boatCode;
      entry.displayName = p.displayName;
      entry.speaking = p.speaking;

      if (entry.remoteStream && !entry.audioEl) {
        this.attachRemoteStreamToDomAudio(entry);
      }
    }

    for (const id of Array.from(this.peers.keys())) {
      if (!activeIds.has(id)) {
        this.removePeer(id);
      }
    }

    this.recomputeSpatialMixAndSpeakers();
    this.emitDiagnostics();
  }

  public setPeerSpeaking(
    playerId: number,
    boatCode: string,
    displayName: string,
    speaking: boolean,
  ): void {
    const entry = this.peers.get(playerId);
    if (entry) {
      entry.speaking = speaking;
      entry.boatCode = boatCode;
      entry.displayName = displayName;
      if (speaking && entry.audioEl) {
        this.tryPlayAudioElement(entry.audioEl);
      }
      this.recomputeSpatialMixAndSpeakers();
    }
  }

  public async handleSignal(event: VoiceSignalEvent): Promise<void> {
    if (this.disposed || this.localPlayerId === null) return;
    if (event.fromPlayerId === this.localPlayerId) return;

    let entry = this.peers.get(event.fromPlayerId);
    if (!entry) {
      if (this.peers.size >= MAX_REMOTE_VOICE_PEERS) return;
      entry = this.createPeer(event.fromPlayerId, event.boatCode, event.displayName);
    }

    const pc = entry.pc;
    try {
      if (event.type === 'VOICE_OFFER') {
        const desc = event.payload as RTCSessionDescriptionInit;
        if (!desc || !desc.sdp) return;

        // Deterministic Perfect Negotiation glare rule matching string-ID initiator:
        // Initiator is String(myId) < String(peerId); Polite peer is String(myId) > String(peerId)
        const polite = String(this.localPlayerId) > String(event.fromPlayerId);
        const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
        if (offerCollision && !polite) {
          return;
        }

        if (offerCollision && pc.signalingState === 'have-local-offer') {
          try {
            await pc.setLocalDescription({ type: 'rollback' });
          } catch {
            // Safari fallback: proceed directly to setRemoteDescription
          }
        }

        await pc.setRemoteDescription(new RTCSessionDescription(desc));
        entry.remoteDescSet = true;
        await this.flushPendingIce(entry);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (pc.localDescription) {
          this.callbacks.sendSignal('VOICE_ANSWER', event.fromPlayerId, pc.localDescription.toJSON());
        }
        if (entry.audioEl) {
          this.tryPlayAudioElement(entry.audioEl);
        }
        this.emitDiagnostics();
      } else if (event.type === 'VOICE_ANSWER') {
        const desc = event.payload as RTCSessionDescriptionInit;
        if (!desc || !desc.sdp) return;
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(desc));
          entry.remoteDescSet = true;
          await this.flushPendingIce(entry);
          if (entry.audioEl) {
            this.tryPlayAudioElement(entry.audioEl);
          }
          this.emitDiagnostics();
        }
      } else if (event.type === 'VOICE_ICE') {
        const candidate = event.payload as RTCIceCandidateInit;
        if (!candidate || !candidate.candidate) return;
        if (entry.remoteDescSet && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          entry.pendingIce.push(candidate);
        }
      }
    } catch {
      // Ignore transient WebRTC negotiation races gracefully
    }
  }

  public removePeer(playerId: number): void {
    const entry = this.peers.get(playerId);
    if (!entry) return;
    this.peers.delete(playerId);
    this.teardownPeer(entry);
    this.recomputeSpatialMixAndSpeakers();
    this.emitDiagnostics();
  }

  public disconnectAllPeers(): void {
    for (const entry of this.peers.values()) {
      this.teardownPeer(entry);
    }
    this.peers.clear();
    this.pendingPlayEls.clear();
    this.callbacks.onActiveSpeakersChange?.([]);
    this.emitDiagnostics();
  }

  public dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('touchend', this.handleRetryQueuedPlayback, true);
      window.removeEventListener('click', this.handleRetryQueuedPlayback, true);
    }
    this.setTransmittingState(false);
    this.disconnectAllPeers();
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
      this.localTrack = null;
    }
  }

  private readonly handleRetryQueuedPlayback = (): void => {
    if (this.disposed || this.pendingPlayEls.size === 0) return;
    ensureIosPlayAndRecordSession();
    for (const el of Array.from(this.pendingPlayEls)) {
      if (!el.isConnected || !el.srcObject) {
        this.pendingPlayEls.delete(el);
        continue;
      }
      const p = el.play();
      if (p && typeof p.then === 'function') {
        void p
          .then(() => {
            this.pendingPlayEls.delete(el);
          })
          .catch(() => {
            // Keep queued for next user tap
          });
      } else {
        this.pendingPlayEls.delete(el);
      }
    }
  };

  private emitMicWarning(message: string): void {
    const now = Date.now();
    if (now - this.lastMicWarningAtMs < 2500) return;
    this.lastMicWarningAtMs = now;
    this.callbacks.onWarning?.(message);
  }

  private emitDiagnostics(): void {
    if (this.disposed) return;
    const peerCount = this.peers.size;
    let rxCount = 0;
    let hasConnected = false;
    let hasChecking = false;
    let hasFailed = false;
    let hasDisconnected = false;
    let fallbackState = 'idle';

    for (const entry of this.peers.values()) {
      const ice = entry.pc.iceConnectionState;
      if (fallbackState === 'idle') fallbackState = ice;
      if (ice === 'connected' || ice === 'completed') hasConnected = true;
      else if (ice === 'checking') hasChecking = true;
      else if (ice === 'failed') hasFailed = true;
      else if (ice === 'disconnected') hasDisconnected = true;

      if (entry.remoteStream) {
        const liveAudio = entry.remoteStream
          .getAudioTracks()
          .some((t) => t.readyState === 'live');
        if (liveAudio) rxCount += 1;
      }
    }

    const iceState =
      peerCount === 0
        ? 'idle'
        : hasConnected
          ? 'connected'
          : hasChecking
            ? 'checking'
            : hasFailed
              ? 'failed'
              : hasDisconnected
                ? 'disconnected'
                : fallbackState;

    const key = `${iceState}|${rxCount}|${peerCount}`;
    if (key === this.lastDiagKey) return;
    this.lastDiagKey = key;
    this.callbacks.onDiagnosticsChange?.({ iceState, rxCount, peerCount });
  }

  private async ensureMicAndSetTransmit(wantTransmit: boolean): Promise<void> {
    if (this.disposed) return;

    // Re-acquire if a previous local mic track ended unexpectedly (never stop an active track!)
    if (this.localTrack && this.localTrack.readyState === 'ended') {
      this.localTrack = null;
      this.localStream = null;
    }

    if (!this.localTrack) {
      if (this.micRequesting) return;

      // Case 1: Insecure HTTP context or restricted in-app browser (Zalo / Messenger / Facebook WebView)
      if (
        typeof window === 'undefined' ||
        !window.isSecureContext ||
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        this.emitMicWarning(
          'Trình duyệt chặn Micro vì trang chưa chạy HTTPS hoặc đang mở trong app Zalo/Messenger. Hãy mở link https:// bằng Chrome/Safari.',
        );
        return;
      }

      // CRITICAL for iOS WebKit: switch audioSession to 'play-and-record' RIGHT BEFORE getUserMedia!
      ensureIosPlayAndRecordSession();

      this.micRequesting = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        if (this.disposed) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        const track = stream.getAudioTracks()[0] ?? null;
        if (!track) {
          this.emitMicWarning('Không tìm thấy thiết bị Micro khả dụng trên máy này.');
          return;
        }

        // Keep track live and enabled based on current hold/continuous state (never .stop() while live!)
        const shouldTransmitNow = this.continuousMode || this.pttHeld || wantTransmit;
        track.enabled = shouldTransmitNow;
        this.localStream = stream;
        this.localTrack = track;

        // Upgrade all existing receive-only peer connections to sendrecv & renegotiate
        for (const entry of this.peers.values()) {
          void this.attachLocalTrackAndNegotiate(entry);
        }

        this.setTransmittingState(shouldTransmitNow);
        return;
      } catch (err: unknown) {
        const errObj = err as { name?: string; message?: string } | null;
        const errName = errObj?.name || 'UnknownError';
        const errMsg = errObj?.message || String(err ?? '');

        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          this.emitMicWarning(
            'Bạn chưa cấp quyền Micro cho trình duyệt (kiểm tra Cài đặt máy -> Chrome/Safari -> bật Micrô).',
          );
        } else {
          this.emitMicWarning(
            `Không thể bật Micro (${errName}${errMsg ? `: ${errMsg}` : ''}). Bạn vẫn nghe được loa tàu khác.`,
          );
        }
        // Keep all RTCPeerConnections alive in recvonly mode so the player keeps hearing others!
        return;
      } finally {
        this.micRequesting = false;
      }
    }

    this.setTransmittingState(wantTransmit);
  }

  private setTransmittingState(active: boolean): void {
    const hasLiveTrack =
      this.localTrack !== null && this.localTrack.readyState !== 'ended';
    const effective = active && hasLiveTrack && this.localPlayerId !== null;
    if (this.localTrack && this.localTrack.readyState !== 'ended') {
      this.localTrack.enabled = effective;
    }
    if (effective !== this.localTransmitting) {
      this.localTransmitting = effective;
      this.callbacks.sendSpeaking(effective);
      this.callbacks.onLocalSpeakingChange?.(effective);
    }
  }

  private createPeer(playerId: number, boatCode: string, displayName: string): VoicePeerEntry {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    const entry: VoicePeerEntry = {
      playerId,
      boatCode,
      displayName,
      pc,
      makingOffer: false,
      pendingRenegotiation: false,
      remoteDescSet: false,
      pendingIce: [],
      remoteStream: null,
      audioEl: null,
      distanceMeters: 200,
      speaking: false,
    };
    this.peers.set(playerId, entry);

    // Always add audio transceiver so receive-only listening works even when local mic is unavailable/denied
    if (this.localTrack && this.localTrack.readyState !== 'ended' && this.localStream) {
      pc.addTrack(this.localTrack, this.localStream);
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    pc.onicecandidate = (ev) => {
      if (this.disposed || !ev.candidate) return;
      this.callbacks.sendSignal('VOICE_ICE', playerId, ev.candidate.toJSON());
    };

    pc.ontrack = (ev) => {
      if (this.disposed) return;
      // Handle both stream-bundled tracks and bare tracks (when event.streams is empty)
      const stream = ev.streams?.[0] ?? new MediaStream([ev.track]);
      entry.remoteStream = stream;
      this.attachRemoteStreamToDomAudio(entry);
      ev.track.onunmute = () => {
        if (!this.disposed && entry.audioEl) {
          this.tryPlayAudioElement(entry.audioEl);
        }
        this.emitDiagnostics();
      };
      ev.track.onended = () => {
        this.emitDiagnostics();
      };
      this.recomputeSpatialMixAndSpeakers();
      this.emitDiagnostics();
    };

    pc.oniceconnectionstatechange = () => {
      if (this.disposed) return;
      const state = pc.iceConnectionState;
      if ((state === 'connected' || state === 'completed') && entry.audioEl) {
        this.tryPlayAudioElement(entry.audioEl);
      } else if (state === 'failed') {
        try {
          pc.restartIce();
        } catch {
          // Ignore
        }
      }
      this.emitDiagnostics();
    };

    pc.onsignalingstatechange = () => {
      if (!this.disposed && pc.signalingState === 'stable' && entry.pendingRenegotiation) {
        entry.pendingRenegotiation = false;
        void this.initiateOffer(entry);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        try {
          pc.restartIce();
        } catch {
          // Ignore
        }
      }
      this.emitDiagnostics();
    };

    // Single deterministic initiator using string comparison (myId < peerId) prevents Offer glare
    if (this.localPlayerId !== null && String(this.localPlayerId) < String(playerId)) {
      void this.initiateOffer(entry);
    }

    this.emitDiagnostics();
    return entry;
  }

  private async attachLocalTrackAndNegotiate(entry: VoicePeerEntry): Promise<void> {
    if (this.disposed || !this.localTrack || !this.localStream) return;
    const pc = entry.pc;

    try {
      const transceivers = pc.getTransceivers();
      const audioTrans = transceivers.find(
        (t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio',
      );
      if (audioTrans) {
        audioTrans.direction = 'sendrecv';
        await audioTrans.sender.replaceTrack(this.localTrack);
        const senderWithStreams = audioTrans.sender as RTCRtpSender & {
          setStreams?: (...streams: MediaStream[]) => void;
        };
        if (typeof senderWithStreams.setStreams === 'function') {
          senderWithStreams.setStreams(this.localStream);
        }
      } else {
        pc.addTrack(this.localTrack, this.localStream);
      }
    } catch {
      try {
        pc.addTrack(this.localTrack, this.localStream);
      } catch {
        // Track already attached
      }
    }

    if (pc.signalingState === 'stable') {
      await this.initiateOffer(entry);
    } else {
      entry.pendingRenegotiation = true;
    }
  }

  private async initiateOffer(entry: VoicePeerEntry): Promise<void> {
    if (this.disposed || entry.makingOffer) return;
    const pc = entry.pc;
    try {
      entry.makingOffer = true;
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      if (pc.signalingState !== 'stable') {
        entry.pendingRenegotiation = true;
        return;
      }
      await pc.setLocalDescription(offer);
      if (pc.localDescription) {
        this.callbacks.sendSignal('VOICE_OFFER', entry.playerId, pc.localDescription.toJSON());
      }
    } catch {
      // Ignore negotiation races gracefully
    } finally {
      entry.makingOffer = false;
    }
  }

  private async flushPendingIce(entry: VoicePeerEntry): Promise<void> {
    if (entry.pendingIce.length === 0 || !entry.pc.remoteDescription) return;
    const list = entry.pendingIce.splice(0, entry.pendingIce.length);
    for (const c of list) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // Ignore stale candidates
      }
    }
  }

  /**
   * Mounts a hidden <audio playsinline autoplay> directly into document.body for iOS WebKit compatibility.
   * Queues playback for automatic retry on next touchend/click if Autoplay is initially blocked.
   */
  private attachRemoteStreamToDomAudio(entry: VoicePeerEntry): void {
    if (!entry.remoteStream || typeof document === 'undefined') return;

    ensureIosPlayAndRecordSession();

    let el = entry.audioEl;
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.muted = false;
      el.volume = 1.0;
      (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      el.setAttribute('playsinline', 'true');
      el.setAttribute('webkit-playsinline', 'true');
      el.style.display = 'none';
      document.body.appendChild(el);
      entry.audioEl = el;
    }

    if (el.srcObject !== entry.remoteStream) {
      el.srcObject = entry.remoteStream;
    }
    this.tryPlayAudioElement(el);
  }

  private tryPlayAudioElement(el: HTMLAudioElement): void {
    try {
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            this.pendingPlayEls.delete(el);
          })
          .catch(() => {
            // Blocked by iOS/browser Autoplay policy — retry automatically on next touchend/click
            this.pendingPlayEls.add(el);
          });
      }
    } catch {
      this.pendingPlayEls.add(el);
    }
  }

  /**
   * Computes distance attenuation (100% <= 300m -> 25% > 1200m) and enforces
   * the max-3-simultaneous-speakers rule (closest 3 talking captains prioritized).
   */
  private recomputeSpatialMixAndSpeakers(): void {
    const speakingPeers: VoicePeerEntry[] = [];
    for (const entry of this.peers.values()) {
      if (entry.speaking) {
        speakingPeers.push(entry);
      }
    }
    speakingPeers.sort((a, b) => a.distanceMeters - b.distanceMeters);

    const allowedSpeakerIds = new Set<number>();
    const activeUiSpeakers: VoiceSpeakerInfo[] = [];
    for (let i = 0; i < speakingPeers.length; i++) {
      const sp = speakingPeers[i];
      if (i < MAX_SIMULTANEOUS_SPEAKERS) {
        allowedSpeakerIds.add(sp.playerId);
      }
      activeUiSpeakers.push({
        playerId: sp.playerId,
        boatCode: sp.boatCode,
        displayName: sp.displayName,
      });
    }

    const globallyMuted = this.playbackSettings.muted || this.playbackSettings.voiceSpeakerMuted;
    const baseVol = Math.max(
      0,
      Math.min(1, this.playbackSettings.masterVolume * this.playbackSettings.voiceVolume),
    );

    for (const entry of this.peers.values()) {
      const el = entry.audioEl;
      if (!el) continue;

      // 100% within 300m, smooth ramp to 25% at >= 1200m
      let distGain = 1.0;
      if (entry.distanceMeters > 300) {
        const t = Math.min(1, (entry.distanceMeters - 300) / 900);
        distGain = 1.0 - t * 0.75;
      }

      const audible = !globallyMuted && (!entry.speaking || allowedSpeakerIds.has(entry.playerId));
      el.muted = !audible;
      try {
        el.volume = audible ? Math.max(0, Math.min(1, baseVol * distGain)) : 0;
      } catch {
        // iOS Safari treats HTMLMediaElement.volume as read-only (1.0); el.muted still gates cleanly
      }
    }

    this.callbacks.onActiveSpeakersChange?.(activeUiSpeakers);
  }

  private teardownPeer(entry: VoicePeerEntry): void {
    if (entry.audioEl) {
      this.pendingPlayEls.delete(entry.audioEl);
      try {
        entry.audioEl.pause();
        entry.audioEl.srcObject = null;
        if (entry.audioEl.parentNode) {
          entry.audioEl.parentNode.removeChild(entry.audioEl);
        }
      } catch {
        // Ignore DOM cleanup errors
      }
      entry.audioEl = null;
    }
    try {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.oniceconnectionstatechange = null;
      entry.pc.onsignalingstatechange = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // Ignore
    }
  }
}
