import type { VoiceSpeakerInfo } from '../types/environment';
import type { RemotePlayerState, VhfAudioPacket } from './MultiplayerClient';

const MAX_VHF_RECORD_MS = 10_000;
const MIN_VHF_RECORD_MS = 220;
const MIN_VHF_BLOB_BYTES = 350;

// Minimal valid 1-sample silent WAV to permanently unlock our reusable iOS <audio playsinline> element on first tap
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export interface VoicePlaybackSettings {
  muted: boolean;
  masterVolume: number;
  voiceVolume: number;
  voiceSpeakerMuted: boolean;
}

export interface LocalVoiceIdentity {
  playerId: number;
  boatCode: string;
  displayName: string;
}

export interface VoiceChatCallbacks {
  sendVhfAudio: (packet: {
    senderId: number;
    senderName: string;
    mimeType: string;
    audioBase64: string;
  }) => void;
  sendSpeaking: (speaking: boolean) => void;
  onLocalSpeakingChange?: (speaking: boolean) => void;
  onRemotePlaybackSpeakingChange?: (playerId: number, speaking: boolean) => void;
  onActiveSpeakersChange?: (speakers: VoiceSpeakerInfo[]) => void;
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

function isIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Picks the best MediaRecorder MIME type supported by the current browser:
 * - Prioritizes `audio/mp4` on iOS Safari/Chrome (and Chrome 126+ when supported for seamless cross-device playback)
 * - Falls back cleanly to `audio/webm;codecs=opus` / `audio/webm` on Chrome/Windows/Android
 */
function pickBestRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = isIosWebKit()
    ? [
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
        'audio/aac',
        'audio/webm;codecs=opus',
        'audio/webm',
      ]
    : [
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
      ];

  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore probe error
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/mp4' });
}

/**
 * WebSocket Walkie-Talkie VHF Voice Engine (100% NAT/Firewall/iPhone-proof):
 * - Zero RTCPeerConnection / STUN / ICE dependencies (eliminates `VHF: disconnected`)
 * - Hold-to-record up to 10s using MediaRecorder -> Base64 -> WebSocket `vhf_audio` broadcast
 * - Sequential radio playback queue using a permanently unlocked DOM `<audio playsinline>` element
 *   so iOS Safari, iOS Chrome, Android Chrome & Desktop all play received voice clips cleanly
 */
export class VoiceChatClient {
  private readonly callbacks: VoiceChatCallbacks;
  private readonly peerDistances = new Map<number, number>();
  private readonly playbackQueue: VhfAudioPacket[] = [];

  private localIdentity: LocalVoiceIdentity | null = null;
  private micStream: MediaStream | null = null;
  private micRequesting = false;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private recordStartedAtMs = 0;
  private maxRecordTimer: number | null = null;

  private pttHeld = false;
  private continuousMode = false;
  private localRecording = false;
  private lastMicWarningAtMs = 0;
  private disposed = false;

  // Reusable DOM-mounted <audio playsinline> element (unlocked on first touchend/click for iOS)
  private playerAudioEl: HTMLAudioElement | null = null;
  private playerUnlocked = false;
  private playingClip: VhfAudioPacket | null = null;
  private currentClipUrl: string | null = null;
  private clipSafetyTimer: number | null = null;
  private waitingForUserTapToPlay = false;

  private playbackSettings: VoicePlaybackSettings = {
    muted: false,
    masterVolume: 0.78,
    voiceVolume: 0.9,
    voiceSpeakerMuted: false,
  };

  constructor(callbacks: VoiceChatCallbacks) {
    this.callbacks = callbacks;
    this.ensureDomAudioPlayer();
    if (typeof window !== 'undefined') {
      window.addEventListener('touchend', this.handleUserUnlockTap, {
        passive: true,
        capture: true,
      });
      window.addEventListener('click', this.handleUserUnlockTap, {
        passive: true,
        capture: true,
      });
    }
  }

  public setLocalIdentity(identity: LocalVoiceIdentity | null): void {
    this.localIdentity = identity;
    if (!identity) {
      this.stopRecording(false);
      this.clearPlaybackQueue();
    }
  }

  public setPlaybackSettings(settings: VoicePlaybackSettings): void {
    this.playbackSettings = { ...settings };
    this.applyVolumeToPlayer();
  }

  public setContinuousMode(enabled: boolean): void {
    this.continuousMode = enabled;
    if (!enabled && !this.pttHeld && this.localRecording) {
      this.stopRecording(true);
    }
  }

  public isTransmitting(): boolean {
    return this.localRecording;
  }

  /** Push-to-Talk handler (Mouse down/up, Touch start/end, or PC [V] hold). */
  public setPushToTalkPressed(pressed: boolean): void {
    if (this.disposed || !this.localIdentity) return;

    if (this.continuousMode) {
      if (pressed) {
        if (this.localRecording) {
          this.stopRecording(true);
        } else {
          void this.startRecording();
        }
      }
      return;
    }

    this.pttHeld = pressed;
    if (pressed) {
      void this.startRecording();
    } else if (this.localRecording) {
      this.stopRecording(true);
    }
  }

  /** Updates cached distances to online boats for subtle distance attenuation (no P2P sockets). */
  public syncRemotePlayers(
    players: RemotePlayerState[],
    localX: number,
    localZ: number,
  ): void {
    this.peerDistances.clear();
    for (const p of players) {
      this.peerDistances.set(p.playerId, Math.hypot(p.x - localX, p.z - localZ));
    }
    this.applyVolumeToPlayer();
  }

  /** Receives a broadcast Walkie-Talkie `vhf_audio` clip from WebSocket and queues it for playback. */
  public handleIncomingVhfAudio(packet: VhfAudioPacket): void {
    if (this.disposed) return;
    if (this.localIdentity && packet.senderId === this.localIdentity.playerId) return;
    if (!packet.audioBase64) return;

    // Keep queue bounded so stale clips don't pile up if user was tabbed away
    if (this.playbackQueue.length >= 6) {
      this.playbackQueue.shift();
    }
    this.playbackQueue.push(packet);

    if (!this.playingClip) {
      this.playNextQueuedClip();
    }
  }

  public clearPlaybackQueue(): void {
    this.playbackQueue.length = 0;
    this.finishCurrentClip(false);
  }

  public dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('touchend', this.handleUserUnlockTap, true);
      window.removeEventListener('click', this.handleUserUnlockTap, true);
    }
    this.stopRecording(false);
    this.clearPlaybackQueue();

    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        t.stop();
      }
      this.micStream = null;
    }

    if (this.playerAudioEl) {
      try {
        this.playerAudioEl.pause();
        this.playerAudioEl.removeAttribute('src');
        if (this.playerAudioEl.parentNode) {
          this.playerAudioEl.parentNode.removeChild(this.playerAudioEl);
        }
      } catch {
        // Ignore cleanup errors
      }
      this.playerAudioEl = null;
    }
  }

  // ===========================================================================
  // Walkie-Talkie Recording (MediaRecorder -> Base64 -> WebSocket `vhf_audio`)
  // ===========================================================================

  private async startRecording(): Promise<void> {
    if (this.disposed || this.localRecording || this.micRequesting || !this.localIdentity) {
      return;
    }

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

    if (typeof MediaRecorder === 'undefined') {
      this.emitMicWarning('Trình duyệt này chưa hỗ trợ ghi âm bộ đàm (MediaRecorder).');
      return;
    }

    ensureIosPlayAndRecordSession();

    // Reuse existing live mic stream so repeated PTT presses start instantaneously
    const hasLiveStream =
      this.micStream !== null &&
      this.micStream.getAudioTracks().some((t) => t.readyState === 'live');

    if (!hasLiveStream) {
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
        this.micStream = stream;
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
            `Không thể bật Micro (${errName}${errMsg ? `: ${errMsg}` : ''}). Bạn vẫn nghe được bộ đàm từ tàu khác.`,
          );
        }
        return;
      } finally {
        this.micRequesting = false;
      }
    }

    // If user already released PTT while awaiting permission dialog, don't start recording
    if (!this.continuousMode && !this.pttHeld) {
      return;
    }

    const stream = this.micStream;
    if (!stream) return;

    for (const t of stream.getAudioTracks()) {
      t.enabled = true;
    }

    const chosenMime = pickBestRecorderMimeType();
    let rec: MediaRecorder;
    try {
      const options: MediaRecorderOptions = {};
      if (chosenMime) options.mimeType = chosenMime;
      options.audioBitsPerSecond = 32_000;
      rec = new MediaRecorder(stream, options);
    } catch {
      try {
        rec = new MediaRecorder(stream);
      } catch (err: unknown) {
        const errObj = err as { name?: string; message?: string } | null;
        this.emitMicWarning(
          `Không thể khởi tạo ghi âm bộ đàm (${errObj?.name ?? 'Error'}: ${errObj?.message ?? ''}).`,
        );
        return;
      }
    }

    this.recordedChunks = [];
    this.recordStartedAtMs = Date.now();
    this.recorder = rec;
    this.localRecording = true;

    rec.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data);
      }
    };

    try {
      rec.start();
    } catch {
      this.localRecording = false;
      this.recorder = null;
      return;
    }

    this.callbacks.sendSpeaking(true);
    this.callbacks.onLocalSpeakingChange?.(true);

    // Hard 10-second cap per Walkie-Talkie transmission (auto-stop and send)
    if (this.maxRecordTimer !== null) {
      window.clearTimeout(this.maxRecordTimer);
    }
    this.maxRecordTimer = window.setTimeout(() => {
      this.maxRecordTimer = null;
      if (this.localRecording) {
        this.stopRecording(true);
      }
    }, MAX_VHF_RECORD_MS);
  }

  private stopRecording(shouldSend: boolean): void {
    if (this.maxRecordTimer !== null) {
      window.clearTimeout(this.maxRecordTimer);
      this.maxRecordTimer = null;
    }

    const rec = this.recorder;
    const wasRecording = this.localRecording;
    this.recorder = null;
    this.localRecording = false;

    if (wasRecording) {
      this.callbacks.sendSpeaking(false);
      this.callbacks.onLocalSpeakingChange?.(false);
    }

    if (!rec) return;

    const elapsedMs = Date.now() - this.recordStartedAtMs;
    const identity = this.localIdentity;

    rec.onstop = () => {
      const chunks = this.recordedChunks.splice(0, this.recordedChunks.length);
      if (!shouldSend || this.disposed || !identity) return;
      if (elapsedMs < MIN_VHF_RECORD_MS || chunks.length === 0) return;

      const mimeType = rec.mimeType || chunks[0]?.type || (isIosWebKit() ? 'audio/mp4' : 'audio/webm');
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < MIN_VHF_BLOB_BYTES) return;

      void blobToBase64(blob)
        .then((audioBase64) => {
          if (this.disposed || !audioBase64) return;
          this.callbacks.sendVhfAudio({
            senderId: identity.playerId,
            senderName: `${identity.boatCode} · ${identity.displayName}`,
            mimeType,
            audioBase64,
          });
        })
        .catch(() => {
          // Ignore encoding errors cleanly
        });
    };

    try {
      if (rec.state !== 'inactive') {
        rec.stop();
      }
    } catch {
      // Recorder already stopped
    }
  }

  // ===========================================================================
  // Walkie-Talkie Playback (DOM <audio playsinline> permanently unlocked on iOS)
  // ===========================================================================

  private ensureDomAudioPlayer(): HTMLAudioElement | null {
    if (typeof document === 'undefined') return null;
    if (this.playerAudioEl && this.playerAudioEl.isConnected) {
      return this.playerAudioEl;
    }
    const el = document.createElement('audio');
    el.autoplay = true;
    el.muted = false;
    el.preload = 'auto';
    (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    el.setAttribute('playsinline', 'true');
    el.setAttribute('webkit-playsinline', 'true');
    el.style.display = 'none';
    document.body.appendChild(el);
    this.playerAudioEl = el;
    return el;
  }

  private readonly handleUserUnlockTap = (): void => {
    if (this.disposed) return;
    const el = this.ensureDomAudioPlayer();
    if (!el) return;

    ensureIosPlayAndRecordSession();

    // If a received clip was waiting for user tap due to Autoplay policy, play it immediately!
    if (this.waitingForUserTapToPlay && this.playingClip) {
      this.waitingForUserTapToPlay = false;
      this.applyVolumeToPlayer();
      const p = el.play();
      if (p && typeof p.then === 'function') {
        void p
          .then(() => {
            this.playerUnlocked = true;
          })
          .catch(() => {
            this.waitingForUserTapToPlay = true;
          });
      }
      return;
    }

    // One-time silent WAV unlock on first tap so future programmatic el.play() calls pass iOS WebKit
    if (!this.playerUnlocked && !this.playingClip) {
      try {
        el.src = SILENT_WAV_DATA_URI;
        el.volume = 0.01;
        const p = el.play();
        if (p && typeof p.then === 'function') {
          void p
            .then(() => {
              this.playerUnlocked = true;
              el.pause();
            })
            .catch(() => {
              // Retry on next tap
            });
        } else {
          this.playerUnlocked = true;
        }
      } catch {
        // Ignore
      }
    }
  };

  private playNextQueuedClip(): void {
    if (this.disposed) return;
    const next = this.playbackQueue.shift();
    if (!next) {
      this.playingClip = null;
      this.callbacks.onActiveSpeakersChange?.([]);
      return;
    }

    const el = this.ensureDomAudioPlayer();
    if (!el) return;

    this.playingClip = next;
    this.waitingForUserTapToPlay = false;

    this.callbacks.onRemotePlaybackSpeakingChange?.(next.senderId, true);
    this.callbacks.onActiveSpeakersChange?.([
      {
        playerId: next.senderId,
        boatCode: next.boatCode || next.senderName,
        displayName: next.displayName || next.senderName,
      },
    ]);

    // If locally muted, skip audio playback cleanly after brief indicator
    const globallyMuted = this.playbackSettings.muted || this.playbackSettings.voiceSpeakerMuted;
    if (globallyMuted) {
      this.clipSafetyTimer = window.setTimeout(() => {
        this.finishCurrentClip(true);
      }, 1500);
      return;
    }

    let blob: Blob;
    try {
      blob = base64ToBlob(next.audioBase64, next.mimeType);
    } catch {
      this.finishCurrentClip(true);
      return;
    }

    const url = URL.createObjectURL(blob);
    this.currentClipUrl = url;

    ensureIosPlayAndRecordSession();
    el.onended = () => this.finishCurrentClip(true);
    el.onerror = () => this.finishCurrentClip(true);
    el.src = url;
    this.applyVolumeToPlayer();

    // Safety cap (14s) so a stalled codec never freezes the playback queue
    if (this.clipSafetyTimer !== null) {
      window.clearTimeout(this.clipSafetyTimer);
    }
    this.clipSafetyTimer = window.setTimeout(() => {
      this.finishCurrentClip(true);
    }, 14_000);

    try {
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            this.playerUnlocked = true;
          })
          .catch(() => {
            // Autoplay blocked before first tap -> retry automatically on next touchend/click
            this.waitingForUserTapToPlay = true;
          });
      }
    } catch {
      this.waitingForUserTapToPlay = true;
    }
  }

  private finishCurrentClip(advanceQueue: boolean): void {
    if (this.clipSafetyTimer !== null) {
      window.clearTimeout(this.clipSafetyTimer);
      this.clipSafetyTimer = null;
    }
    const prev = this.playingClip;
    this.playingClip = null;
    this.waitingForUserTapToPlay = false;

    if (this.playerAudioEl) {
      this.playerAudioEl.onended = null;
      this.playerAudioEl.onerror = null;
      try {
        this.playerAudioEl.pause();
      } catch {
        // Ignore
      }
    }
    if (this.currentClipUrl) {
      URL.revokeObjectURL(this.currentClipUrl);
      this.currentClipUrl = null;
    }
    if (prev) {
      this.callbacks.onRemotePlaybackSpeakingChange?.(prev.senderId, false);
    }

    if (advanceQueue && !this.disposed && this.playbackQueue.length > 0) {
      this.playNextQueuedClip();
    } else {
      this.callbacks.onActiveSpeakersChange?.([]);
    }
  }

  private applyVolumeToPlayer(): void {
    const el = this.playerAudioEl;
    if (!el || !this.playingClip) return;

    const globallyMuted = this.playbackSettings.muted || this.playbackSettings.voiceSpeakerMuted;
    const baseVol = Math.max(
      0,
      Math.min(1, this.playbackSettings.masterVolume * this.playbackSettings.voiceVolume),
    );

    const dist = this.peerDistances.get(this.playingClip.senderId) ?? 150;
    let distGain = 1.0;
    if (dist > 300) {
      const t = Math.min(1, (dist - 300) / 900);
      distGain = 1.0 - t * 0.75;
    }

    el.muted = globallyMuted;
    try {
      el.volume = globallyMuted ? 0 : Math.max(0, Math.min(1, baseVol * distGain));
    } catch {
      // iOS Safari treats HTMLMediaElement.volume as read-only (1.0); el.muted still gates cleanly
    }
  }

  private emitMicWarning(message: string): void {
    const now = Date.now();
    if (now - this.lastMicWarningAtMs < 2500) return;
    this.lastMicWarningAtMs = now;
    this.callbacks.onWarning?.(message);
  }
}
