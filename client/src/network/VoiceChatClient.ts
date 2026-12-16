import type { VoiceSpeakerInfo } from '../types/environment';
import type { RemotePlayerState, VoiceSignalEvent } from './MultiplayerClient';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** Supports up to 10 captains total (local + 9 remote P2P audio peers) */
const MAX_REMOTE_VOICE_PEERS = 9;
/** Cap simultaneous audible voices to the 3 closest speaking captains so VHF never turns chaotic */
const MAX_SIMULTANEOUS_SPEAKERS = 3;

interface VoicePeerEntry {
  playerId: number;
  boatCode: string;
  displayName: string;
  pc: RTCPeerConnection;
  makingOffer: boolean;
  remoteDescSet: boolean;
  pendingIce: RTCIceCandidateInit[];
  remoteStream: MediaStream | null;
  hiddenAudioEl: HTMLAudioElement | null;
  sourceNode: MediaStreamAudioSourceNode | null;
  gainNode: GainNode | null;
  distanceMeters: number;
  speaking: boolean;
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
  onWarning?: (message: string) => void;
}

/**
 * WebRTC P2P Maritime VHF Voice Chat Engine (Step 6D):
 * - Hardware echoCancellation + noiseSuppression + autoGainControl
 * - Lazy mic permission (requested ONLY when pressing [V] / VHF mic button)
 * - Receive-only listening works even without mic permission or on HTTP LAN
 * - Distance attenuation (100% <= 300m -> smooth ramp -> 25% > 1200m)
 * - Max 3 simultaneous audible speakers (closest 3 speaking vessels prioritized)
 * - Routed into AudioSystem's VHF bandpass (300..3200 Hz) + DynamicsCompressor -> MasterGain
 */
export class VoiceChatClient {
  private readonly callbacks: VoiceChatCallbacks;
  private readonly peers = new Map<number, VoicePeerEntry>();

  private localPlayerId: number | null = null;
  private localStream: MediaStream | null = null;
  private localTrack: MediaStreamTrack | null = null;
  private micRequesting = false;
  private micPermissionErrorNotified = false;
  private localTransmitting = false;
  private continuousMode = false;
  private disposed = false;

  constructor(callbacks: VoiceChatCallbacks) {
    this.callbacks = callbacks;
  }

  public setLocalPlayerId(playerId: number | null): void {
    this.localPlayerId = playerId;
    if (playerId === null) {
      this.disconnectAllPeers();
      this.setTransmittingState(false);
    }
  }

  public setContinuousMode(enabled: boolean): void {
    this.continuousMode = enabled;
    if (enabled) {
      void this.ensureMicAndSetTransmit(true);
    } else {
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
      // In continuous mode, tapping toggles open mic cleanly
      if (pressed) {
        if (this.localTransmitting) {
          this.setTransmittingState(false);
        } else {
          void this.ensureMicAndSetTransmit(true);
        }
      }
      return;
    }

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

    // Sort by distance so if > 10 players ever join, the 9 nearest vessels keep P2P VHF voice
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

      // Lazy-attach audio graph once AudioContext is unlocked
      if (entry.remoteStream && !entry.sourceNode) {
        this.attachRemoteStreamToAudioBus(entry);
      }
    }

    for (const id of Array.from(this.peers.keys())) {
      if (!activeIds.has(id)) {
        this.removePeer(id);
      }
    }

    this.recomputeSpatialMixAndSpeakers();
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

        // Glare resolution: polite peer has larger playerId
        const polite = this.localPlayerId > event.fromPlayerId;
        const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
        if (offerCollision && !polite) {
          return;
        }

        await pc.setRemoteDescription(new RTCSessionDescription(desc));
        entry.remoteDescSet = true;
        await this.flushPendingIce(entry);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (pc.localDescription) {
          this.callbacks.sendSignal('VOICE_ANSWER', event.fromPlayerId, pc.localDescription.toJSON());
        }
      } else if (event.type === 'VOICE_ANSWER') {
        const desc = event.payload as RTCSessionDescriptionInit;
        if (!desc || !desc.sdp) return;
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(desc));
          entry.remoteDescSet = true;
          await this.flushPendingIce(entry);
        }
      } else if (event.type === 'VOICE_ICE') {
        const candidate = event.payload as RTCIceCandidateInit;
        if (!candidate || !candidate.candidate) return;
        if (entry.remoteDescSet) {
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
  }

  public disconnectAllPeers(): void {
    for (const entry of this.peers.values()) {
      this.teardownPeer(entry);
    }
    this.peers.clear();
    this.callbacks.onActiveSpeakersChange?.([]);
  }

  public dispose(): void {
    this.disposed = true;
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

  private async ensureMicAndSetTransmit(wantTransmit: boolean): Promise<void> {
    if (this.disposed) return;

    if (!this.localTrack) {
      if (this.micRequesting) return;
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (!this.micPermissionErrorNotified) {
          this.micPermissionErrorNotified = true;
          this.callbacks.onWarning?.(
            'Cần kết nối HTTPS và cấp quyền Micro để dùng bộ đàm thoại (bạn vẫn nghe được loa tàu khác).',
          );
        }
        return;
      }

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
        if (!track) return;

        track.enabled = false;
        this.localStream = stream;
        this.localTrack = track;
        this.micPermissionErrorNotified = false;

        // Attach mic track to all existing peer connections & renegotiate
        for (const entry of this.peers.values()) {
          this.attachLocalTrackAndNegotiate(entry);
        }
      } catch {
        if (!this.micPermissionErrorNotified) {
          this.micPermissionErrorNotified = true;
          this.callbacks.onWarning?.(
            'Cần kết nối HTTPS và cấp quyền Micro để dùng bộ đàm thoại (bạn vẫn nghe được loa tàu khác).',
          );
        }
        return;
      } finally {
        this.micRequesting = false;
      }
    }

    this.setTransmittingState(wantTransmit);
  }

  private setTransmittingState(active: boolean): void {
    const effective = active && this.localTrack !== null && this.localPlayerId !== null;
    if (this.localTrack) {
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
      remoteDescSet: false,
      pendingIce: [],
      remoteStream: null,
      hiddenAudioEl: null,
      sourceNode: null,
      gainNode: null,
      distanceMeters: 200,
      speaking: false,
    };
    this.peers.set(playerId, entry);

    // Ensure receive-only audio works even before user grants local mic permission
    if (this.localTrack && this.localStream) {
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
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      entry.remoteStream = stream;
      this.attachRemoteStreamToAudioBus(entry);
      this.recomputeSpatialMixAndSpeakers();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        try {
          pc.restartIce();
        } catch {
          // Ignore
        }
      }
    };

    // Deterministic initiator (smaller playerId initiates) prevents WebRTC glare
    if (this.localPlayerId !== null && this.localPlayerId < playerId) {
      void this.initiateOffer(entry);
    }

    return entry;
  }

  private attachLocalTrackAndNegotiate(entry: VoicePeerEntry): void {
    if (!this.localTrack || !this.localStream) return;
    const pc = entry.pc;
    const senders = pc.getSenders();
    const audioSender = senders.find((s) => s.track?.kind === 'audio');
    if (audioSender) {
      void audioSender.replaceTrack(this.localTrack).catch(() => {});
      return;
    }

    const transceivers = pc.getTransceivers();
    const audioTrans = transceivers.find((t) => t.receiver.track?.kind === 'audio');
    if (audioTrans) {
      audioTrans.direction = 'sendrecv';
      void audioTrans.sender.replaceTrack(this.localTrack).catch(() => {});
    } else {
      pc.addTrack(this.localTrack, this.localStream);
    }
    void this.initiateOffer(entry);
  }

  private async initiateOffer(entry: VoicePeerEntry): Promise<void> {
    if (this.disposed || entry.makingOffer) return;
    const pc = entry.pc;
    try {
      entry.makingOffer = true;
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      if (pc.localDescription) {
        this.callbacks.sendSignal('VOICE_OFFER', entry.playerId, pc.localDescription.toJSON());
      }
    } catch {
      // Ignore negotiation races
    } finally {
      entry.makingOffer = false;
    }
  }

  private async flushPendingIce(entry: VoicePeerEntry): Promise<void> {
    if (entry.pendingIce.length === 0) return;
    const list = entry.pendingIce.splice(0, entry.pendingIce.length);
    for (const c of list) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // Ignore stale candidates
      }
    }
  }

  private attachRemoteStreamToAudioBus(entry: VoicePeerEntry): void {
    if (!entry.remoteStream || entry.sourceNode) return;
    const target = this.callbacks.getAudioTarget();
    if (!target) return;

    try {
      // Chromium requires a muted HTMLAudioElement bound to the remote MediaStream so WebAudio receives frames
      if (!entry.hiddenAudioEl) {
        const el = document.createElement('audio');
        el.srcObject = entry.remoteStream;
        el.muted = true;
        el.autoplay = true;
        void el.play().catch(() => {});
        entry.hiddenAudioEl = el;
      }

      const source = target.ctx.createMediaStreamSource(entry.remoteStream);
      const gain = target.ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(target.inputNode);
      entry.sourceNode = source;
      entry.gainNode = gain;
    } catch {
      // AudioContext might still be locked until first pointerdown; will auto-attach on next sync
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

    const target = this.callbacks.getAudioTarget();
    const now = target?.ctx.currentTime ?? 0;

    for (const entry of this.peers.values()) {
      if (!entry.gainNode) continue;
      // 100% within 300m, smooth ramp to 25% at >= 1200m
      let distGain = 1.0;
      if (entry.distanceMeters > 300) {
        const t = Math.min(1, (entry.distanceMeters - 300) / 900);
        distGain = 1.0 - t * 0.75;
      }

      // Mute 4th+ speaking captain cleanly to prevent 10-boat VHF noise chaos
      const audible = !entry.speaking || allowedSpeakerIds.has(entry.playerId);
      const finalGain = audible ? distGain : 0.0;
      entry.gainNode.gain.setTargetAtTime(finalGain, now, 0.08);
    }

    this.callbacks.onActiveSpeakersChange?.(activeUiSpeakers);
  }

  private teardownPeer(entry: VoicePeerEntry): void {
    try {
      entry.sourceNode?.disconnect();
    } catch {
      // Ignore
    }
    try {
      entry.gainNode?.disconnect();
    } catch {
      // Ignore
    }
    if (entry.hiddenAudioEl) {
      entry.hiddenAudioEl.srcObject = null;
      entry.hiddenAudioEl = null;
    }
    try {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // Ignore
    }
  }
}
