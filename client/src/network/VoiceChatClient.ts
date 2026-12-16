import type { VoiceSpeakerInfo } from '../types/environment';
import type { RemotePlayerState, VhfAudioPacket } from './MultiplayerClient';

const TARGET_SAMPLE_RATE = 8000;
const MAX_VHF_RECORD_MS = 9_000;
const MIN_VHF_RECORD_MS = 300;
const VHF_PLAYBACK_GAIN_BOOST = 1.5;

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
  /** Reuses the already-unlocked shared AudioContext from AudioSystem.ts */
  getAudioContext: () => AudioContext | null;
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
  /** Brief 2-second status feedback pill (e.g. `📡 Đã gửi bộ đàm (64 KB)`) */
  onStatusFeedback?: (message: string | null) => void;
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
 * Downsamples Float32 PCM chunks from `inputSampleRate` (e.g. 44100/48000 Hz) to `targetSampleRate` (8000 Hz)
 * using box-averaging (anti-aliasing) and encodes a standard 44-byte RIFF/WAVE 16-bit mono PCM buffer.
 */
function encodePcmChunksToWavBytes(
  chunks: Float32Array[],
  totalInputSamples: number,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Uint8Array {
  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.floor(totalInputSamples / ratio));

  // Merge captured chunks into one contiguous Float32 buffer
  const merged = new Float32Array(totalInputSamples);
  let writePos = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], writePos);
    writePos += chunks[i].length;
  }

  // Box-average downsample to 8000 Hz mono & track peak for subtle speech normalization
  const downsampled = new Float32Array(outLength);
  let peak = 0.001;
  for (let i = 0; i < outLength; i++) {
    const startIdx = Math.floor(i * ratio);
    const endIdx = Math.min(totalInputSamples, Math.max(startIdx + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = startIdx; j < endIdx; j++) {
      sum += merged[j];
    }
    const avg = sum / (endIdx - startIdx);
    downsampled[i] = avg;
    const abs = Math.abs(avg);
    if (abs > peak) peak = abs;
  }

  // Gentle auto-gain for quiet laptop/phone mics (capped at 3.0x to avoid boosting background hiss)
  const normGain = peak < 0.72 ? Math.min(3.0, 0.78 / peak) : 1.0;

  const pcmByteLength = outLength * 2;
  const wavBuffer = new ArrayBuffer(44 + pcmByteLength);
  const view = new DataView(wavBuffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + pcmByteLength, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk (PCM = 1, Mono = 1, 8000 Hz, 16-bit)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, pcmByteLength, true);

  let offset = 44;
  for (let i = 0; i < outLength; i++) {
    const sample = Math.max(-1, Math.min(1, downsampled[i] * normGain));
    const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(wavBuffer);
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(slice)));
  }
  return window.btoa(parts.join(''));
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/** Promise wrapper compatible with both modern browsers and callback-only iOS WebKit decodeAudioData */
function decodeAudioBufferCompat(ctx: AudioContext, arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    try {
      const maybePromise = ctx.decodeAudioData(
        arrayBuffer,
        (decoded) => resolve(decoded),
        (err) => reject(err ?? new Error('decodeAudioData failed')),
      );
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Universal PCM 16-bit 8kHz Mono WAV Walkie-Talkie Engine over WebSocket:
 * - Captures raw PCM directly from MediaStream via AudioContext + ScriptProcessorNode
 * - Downsamples to 8000 Hz mono & packs standard 44-byte `audio/wav` (~16 KB/sec) — 100% decodable on
 *   Windows Chrome, macOS Safari, Android Chrome, and iOS Safari/Chrome
 * - Decodes & plays incoming `vhf_audio` purely via shared Web Audio API (`decodeAudioData` ->
 *   `AudioBufferSourceNode` -> `GainNode(1.5)` -> `ctx.destination`) with zero `<audio>` autoplay blocks!
 */
export class VoiceChatClient {
  private readonly callbacks: VoiceChatCallbacks;
  private readonly peerDistances = new Map<number, number>();
  private readonly playbackQueue: VhfAudioPacket[] = [];

  private localIdentity: LocalVoiceIdentity | null = null;
  private fallbackCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micRequesting = false;

  // Live PCM capture graph nodes
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureProcessor: ScriptProcessorNode | null = null;
  private captureSilentSink: GainNode | null = null;
  private pcmChunks: Float32Array[] = [];
  private totalCapturedSamples = 0;
  private captureSampleRate = 48000;
  private recordStartedAtMs = 0;
  private maxRecordTimer: number | null = null;

  private pttHeld = false;
  private continuousMode = false;
  private localRecording = false;
  private lastMicWarningAtMs = 0;
  private statusClearTimer: number | null = null;
  private disposed = false;

  // Web Audio playback state (no <audio> element!)
  private playingClip: VhfAudioPacket | null = null;
  private activeSourceNode: AudioBufferSourceNode | null = null;
  private activeGainNode: GainNode | null = null;
  private clipSafetyTimer: number | null = null;
  private waitingClipForResume: { packet: VhfAudioPacket; buffer: AudioBuffer } | null = null;

  private playbackSettings: VoicePlaybackSettings = {
    muted: false,
    masterVolume: 0.78,
    voiceVolume: 0.9,
    voiceSpeakerMuted: false,
  };

  constructor(callbacks: VoiceChatCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined') {
      window.addEventListener('touchend', this.handleUserResumeGesture, {
        passive: true,
        capture: true,
      });
      window.addEventListener('click', this.handleUserResumeGesture, {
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
    this.updateActivePlaybackGain();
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

  /** Updates cached distances to online boats for subtle distance attenuation. */
  public syncRemotePlayers(
    players: RemotePlayerState[],
    localX: number,
    localZ: number,
  ): void {
    this.peerDistances.clear();
    for (const p of players) {
      this.peerDistances.set(p.playerId, Math.hypot(p.x - localX, p.z - localZ));
    }
    this.updateActivePlaybackGain();
  }

  /** Receives a broadcast `vhf_audio` WAV clip from WebSocket and queues it for Web Audio playback. */
  public handleIncomingVhfAudio(packet: VhfAudioPacket): void {
    if (this.disposed) return;
    if (this.localIdentity && packet.senderId === this.localIdentity.playerId) return;
    if (!packet.audioBase64) return;

    if (this.playbackQueue.length >= 6) {
      this.playbackQueue.shift();
    }
    this.playbackQueue.push(packet);

    if (!this.playingClip && !this.waitingClipForResume) {
      void this.playNextQueuedClip();
    }
  }

  public clearPlaybackQueue(): void {
    this.playbackQueue.length = 0;
    this.waitingClipForResume = null;
    this.finishCurrentClip(false);
  }

  public dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('touchend', this.handleUserResumeGesture, true);
      window.removeEventListener('click', this.handleUserResumeGesture, true);
    }
    if (this.statusClearTimer !== null) {
      window.clearTimeout(this.statusClearTimer);
      this.statusClearTimer = null;
    }
    this.stopRecording(false);
    this.clearPlaybackQueue();

    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        t.stop();
      }
      this.micStream = null;
    }
    if (this.fallbackCtx) {
      void this.fallbackCtx.close().catch(() => {});
      this.fallbackCtx = null;
    }
  }

  // ===========================================================================
  // Shared Unlocked AudioContext Access
  // ===========================================================================

  private getOrCreateAudioContext(): AudioContext | null {
    const shared = this.callbacks.getAudioContext();
    if (shared) return shared;
    if (this.fallbackCtx) return this.fallbackCtx;
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    this.fallbackCtx = new AudioCtx();
    return this.fallbackCtx;
  }

  private readonly handleUserResumeGesture = (): void => {
    if (this.disposed) return;
    ensureIosPlayAndRecordSession();
    const ctx = this.getOrCreateAudioContext();
    if (!ctx) return;

    if (ctx.state !== 'running') {
      try {
        void ctx
          .resume()
          .then(() => {
            if (!this.disposed && this.waitingClipForResume) {
              const pending = this.waitingClipForResume;
              this.waitingClipForResume = null;
              this.startDecodedBufferPlayback(ctx, pending.packet, pending.buffer);
            }
          })
          .catch(() => {});
      } catch {
        // Ignore
      }
    } else if (this.waitingClipForResume) {
      const pending = this.waitingClipForResume;
      this.waitingClipForResume = null;
      this.startDecodedBufferPlayback(ctx, pending.packet, pending.buffer);
    }
  };

  // ===========================================================================
  // 1. Direct PCM -> 8kHz 16-bit Mono WAV Recording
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
      this.emitWarning(
        'Trình duyệt chặn Micro vì trang chưa chạy HTTPS hoặc đang mở trong app Zalo/Messenger. Hãy mở link https:// bằng Chrome/Safari.',
      );
      return;
    }

    ensureIosPlayAndRecordSession();

    const ctx = this.getOrCreateAudioContext();
    if (!ctx) {
      this.emitWarning('Trình duyệt không hỗ trợ Web Audio API để thu âm bộ đàm.');
      return;
    }
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        // Continue; user gesture may still unlock during getUserMedia
      }
    }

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
          this.emitWarning(
            'Bạn chưa cấp quyền Micro cho trình duyệt (kiểm tra Cài đặt máy -> Chrome/Safari -> bật Micrô).',
          );
        } else {
          this.emitWarning(
            `Không thể bật Micro (${errName}${errMsg ? `: ${errMsg}` : ''}). Bạn vẫn nghe được bộ đàm từ tàu khác.`,
          );
        }
        return;
      } finally {
        this.micRequesting = false;
      }
    }

    // If user released Push-to-Talk while waiting for permission prompt, abort cleanly
    if (!this.continuousMode && !this.pttHeld) {
      return;
    }

    const stream = this.micStream;
    if (!stream) return;

    for (const t of stream.getAudioTracks()) {
      t.enabled = true;
    }

    try {
      if (ctx.state !== 'running') {
        void ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      // Zero-gain sink keeps ScriptProcessor active without feeding mic back into speaker
      const silentSink = ctx.createGain();
      silentSink.gain.value = 0;

      this.pcmChunks = [];
      this.totalCapturedSamples = 0;
      this.captureSampleRate = ctx.sampleRate || 48000;
      this.recordStartedAtMs = Date.now();

      processor.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (!this.localRecording || this.disposed) return;
        const input = ev.inputBuffer.getChannelData(0);
        if (input && input.length > 0) {
          this.pcmChunks.push(new Float32Array(input));
          this.totalCapturedSamples += input.length;
        }
      };

      source.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(ctx.destination);

      this.captureSource = source;
      this.captureProcessor = processor;
      this.captureSilentSink = silentSink;
      this.localRecording = true;
    } catch (err: unknown) {
      const errObj = err as { name?: string; message?: string } | null;
      this.emitWarning(
        `Không thể thu âm PCM (${errObj?.name ?? 'Error'}: ${errObj?.message ?? ''}).`,
      );
      this.teardownCaptureGraph();
      return;
    }

    this.callbacks.sendSpeaking(true);
    this.callbacks.onLocalSpeakingChange?.(true);

    // Hard 9-second cap per Walkie-Talkie transmission (auto-stop and send)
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

    const wasRecording = this.localRecording;
    this.localRecording = false;
    this.teardownCaptureGraph();

    if (wasRecording) {
      this.callbacks.sendSpeaking(false);
      this.callbacks.onLocalSpeakingChange?.(false);
    }

    const chunks = this.pcmChunks.splice(0, this.pcmChunks.length);
    const sampleCount = this.totalCapturedSamples;
    const sampleRate = this.captureSampleRate;
    const elapsedMs = Date.now() - this.recordStartedAtMs;
    this.totalCapturedSamples = 0;

    if (!shouldSend || !wasRecording || this.disposed || !this.localIdentity) {
      return;
    }

    // Ignore accidental short clicks (< 0.3 seconds)
    const capturedDurationMs = (sampleCount / Math.max(1, sampleRate)) * 1000;
    if (elapsedMs < MIN_VHF_RECORD_MS || capturedDurationMs < MIN_VHF_RECORD_MS || sampleCount === 0) {
      return;
    }

    try {
      const wavBytes = encodePcmChunksToWavBytes(chunks, sampleCount, sampleRate, TARGET_SAMPLE_RATE);
      const audioBase64 = uint8ToBase64(wavBytes);
      if (!audioBase64) return;

      this.callbacks.sendVhfAudio({
        senderId: this.localIdentity.playerId,
        senderName: `${this.localIdentity.boatCode} · ${this.localIdentity.displayName}`,
        mimeType: 'audio/wav',
        audioBase64,
      });

      const kb = Math.max(1, Math.round(wavBytes.byteLength / 1024));
      this.showTransientStatus(`📡 Đã gửi bộ đàm (${kb} KB)`, 2000);
    } catch (err: unknown) {
      const errObj = err as { name?: string; message?: string } | null;
      this.emitWarning(
        `Lỗi nén âm thanh WAV (${errObj?.name ?? 'Error'}: ${errObj?.message ?? ''}).`,
      );
    }
  }

  private teardownCaptureGraph(): void {
    if (this.captureProcessor) {
      this.captureProcessor.onaudioprocess = null;
      try {
        this.captureProcessor.disconnect();
      } catch {
        // Ignore
      }
      this.captureProcessor = null;
    }
    if (this.captureSource) {
      try {
        this.captureSource.disconnect();
      } catch {
        // Ignore
      }
      this.captureSource = null;
    }
    if (this.captureSilentSink) {
      try {
        this.captureSilentSink.disconnect();
      } catch {
        // Ignore
      }
      this.captureSilentSink = null;
    }
  }

  // ===========================================================================
  // 2. Web Audio API Playback (`decodeAudioData` -> AudioBufferSourceNode -> Gain(1.5) -> destination)
  // ===========================================================================

  private async playNextQueuedClip(): Promise<void> {
    if (this.disposed) return;
    const next = this.playbackQueue.shift();
    if (!next) {
      this.playingClip = null;
      this.callbacks.onActiveSpeakersChange?.([]);
      return;
    }

    this.playingClip = next;

    // If locally muted, briefly display speaker badge and move on cleanly
    const globallyMuted = this.playbackSettings.muted || this.playbackSettings.voiceSpeakerMuted;
    if (globallyMuted) {
      this.callbacks.onRemotePlaybackSpeakingChange?.(next.senderId, true);
      this.callbacks.onActiveSpeakersChange?.([
        {
          playerId: next.senderId,
          boatCode: next.boatCode || next.senderName,
          displayName: next.displayName || next.senderName,
        },
      ]);
      this.clipSafetyTimer = window.setTimeout(() => {
        this.finishCurrentClip(true);
      }, 1500);
      return;
    }

    const ctx = this.getOrCreateAudioContext();
    if (!ctx) {
      this.emitWarning('⚠ Không thể phát bộ đàm: Thiếu AudioContext trên trình duyệt.');
      this.finishCurrentClip(true);
      return;
    }

    ensureIosPlayAndRecordSession();

    let decodedBuffer: AudioBuffer;
    try {
      const arrayBuf = base64ToArrayBuffer(next.audioBase64);
      decodedBuffer = await decodeAudioBufferCompat(ctx, arrayBuf);
    } catch (err: unknown) {
      const errObj = err as { name?: string; message?: string } | null;
      this.emitWarning(
        `⚠ Lỗi giải mã bộ đàm từ ${next.boatCode} (${errObj?.name ?? 'DecodeError'}: ${errObj?.message ?? 'Định dạng không hỗ trợ'}).`,
      );
      this.finishCurrentClip(true);
      return;
    }

    if (this.disposed || this.playingClip !== next) {
      return;
    }

    // Resume AudioContext if suspended/interrupted before starting AudioBufferSourceNode
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        // May require a direct user touch on iOS before first gesture
      }
    }

    if (this.disposed || this.playingClip !== next) {
      return;
    }

    if (ctx.state !== 'running') {
      this.waitingClipForResume = { packet: next, buffer: decodedBuffer };
      this.emitWarning('⚠ Chạm màn hình để mở loa nghe bộ đàm VHF vừa nhận.');
      return;
    }

    this.startDecodedBufferPlayback(ctx, next, decodedBuffer);
  }

  private startDecodedBufferPlayback(
    ctx: AudioContext,
    packet: VhfAudioPacket,
    audioBuffer: AudioBuffer,
  ): void {
    if (this.disposed) return;

    this.callbacks.onRemotePlaybackSpeakingChange?.(packet.senderId, true);
    this.callbacks.onActiveSpeakersChange?.([
      {
        playerId: packet.senderId,
        boatCode: packet.boatCode || packet.senderName,
        displayName: packet.displayName || packet.senderName,
      },
    ]);

    try {
      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(this.computePlaybackGain(packet.senderId), ctx.currentTime);

      src.connect(gainNode);
      gainNode.connect(ctx.destination);

      this.activeSourceNode = src;
      this.activeGainNode = gainNode;

      src.onended = () => {
        if (this.activeSourceNode === src) {
          this.finishCurrentClip(true);
        }
      };

      src.start(0);

      // Safety fallback timeout slightly longer than decoded clip duration
      if (this.clipSafetyTimer !== null) {
        window.clearTimeout(this.clipSafetyTimer);
      }
      const timeoutMs = Math.max(2000, Math.ceil((audioBuffer.duration + 1.5) * 1000));
      this.clipSafetyTimer = window.setTimeout(() => {
        if (this.activeSourceNode === src) {
          this.finishCurrentClip(true);
        }
      }, timeoutMs);
    } catch (err: unknown) {
      const errObj = err as { name?: string; message?: string } | null;
      this.emitWarning(
        `⚠ Lỗi phát bộ đàm VHF (${errObj?.name ?? 'PlayError'}: ${errObj?.message ?? ''}).`,
      );
      this.finishCurrentClip(true);
    }
  }

  private finishCurrentClip(advanceQueue: boolean): void {
    if (this.clipSafetyTimer !== null) {
      window.clearTimeout(this.clipSafetyTimer);
      this.clipSafetyTimer = null;
    }

    const prev = this.playingClip;
    this.playingClip = null;

    if (this.activeSourceNode) {
      this.activeSourceNode.onended = null;
      try {
        this.activeSourceNode.stop();
      } catch {
        // Already stopped
      }
      try {
        this.activeSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeSourceNode = null;
    }
    if (this.activeGainNode) {
      try {
        this.activeGainNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeGainNode = null;
    }

    if (prev) {
      this.callbacks.onRemotePlaybackSpeakingChange?.(prev.senderId, false);
    }

    if (advanceQueue && !this.disposed && this.playbackQueue.length > 0) {
      void this.playNextQueuedClip();
    } else {
      this.callbacks.onActiveSpeakersChange?.([]);
    }
  }

  private computePlaybackGain(senderId: number): number {
    const globallyMuted = this.playbackSettings.muted || this.playbackSettings.voiceSpeakerMuted;
    if (globallyMuted) return 0;

    const dist = this.peerDistances.get(senderId) ?? 150;
    let distGain = 1.0;
    if (dist > 300) {
      const t = Math.min(1, (dist - 300) / 900);
      distGain = 1.0 - t * 0.75;
    }

    const userScale = Math.max(
      0.25,
      Math.min(1.0, this.playbackSettings.masterVolume * this.playbackSettings.voiceVolume),
    );
    return VHF_PLAYBACK_GAIN_BOOST * userScale * distGain;
  }

  private updateActivePlaybackGain(): void {
    if (!this.activeGainNode || !this.playingClip) return;
    const ctx = this.getOrCreateAudioContext();
    if (!ctx) return;
    const nextGain = this.computePlaybackGain(this.playingClip.senderId);
    this.activeGainNode.gain.setTargetAtTime(nextGain, ctx.currentTime, 0.04);
  }

  private showTransientStatus(message: string, durationMs: number): void {
    if (this.statusClearTimer !== null) {
      window.clearTimeout(this.statusClearTimer);
    }
    this.callbacks.onStatusFeedback?.(message);
    this.statusClearTimer = window.setTimeout(() => {
      this.statusClearTimer = null;
      this.callbacks.onStatusFeedback?.(null);
    }, durationMs);
  }

  private emitWarning(message: string): void {
    const now = Date.now();
    if (now - this.lastMicWarningAtMs < 2000) return;
    this.lastMicWarningAtMs = now;
    this.callbacks.onWarning?.(message);
  }
}
