import * as THREE from 'three';
import type { AudioSettings, PurseSeinePhase } from '../../types/environment';

const AUDIO_SETTINGS_KEY = 'ngudan_lachquen_audio_v1';

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  muted: false,
  masterVolume: 0.78,
  engineAmbientVolume: 0.76,
  sfxVolume: 0.85,
  voiceVolume: 0.9,
  voiceSpeakerMuted: false,
  voiceContinuousMode: false,
};

export interface AudioFrameInput {
  dt: number;
  throttle: number;
  enginePower: number;
  speedMs: number;
  fuelOut: boolean;
  isDocked: boolean;
  waveIntensity: number;
  rainDensity: number;
  /** 0.28 inside sheltered Lạch Quèn harbor -> 1.0 open ocean */
  harborExposure: number;
  purseSeinePhase: PurseSeinePhase;
  trappedKg: number;
  sonarVisible: boolean;
  nearestSchoolDist: number | null;
}

/** Loads persisted audio preferences safely from localStorage. */
export function loadAudioSettings(): AudioSettings {
  try {
    const raw = localStorage.getItem(AUDIO_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    return {
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_AUDIO_SETTINGS.muted,
      masterVolume:
        typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
          ? THREE.MathUtils.clamp(parsed.masterVolume, 0, 1)
          : DEFAULT_AUDIO_SETTINGS.masterVolume,
      engineAmbientVolume:
        typeof parsed.engineAmbientVolume === 'number' &&
        Number.isFinite(parsed.engineAmbientVolume)
          ? THREE.MathUtils.clamp(parsed.engineAmbientVolume, 0, 1)
          : DEFAULT_AUDIO_SETTINGS.engineAmbientVolume,
      sfxVolume:
        typeof parsed.sfxVolume === 'number' && Number.isFinite(parsed.sfxVolume)
          ? THREE.MathUtils.clamp(parsed.sfxVolume, 0, 1)
          : DEFAULT_AUDIO_SETTINGS.sfxVolume,
      voiceVolume:
        typeof parsed.voiceVolume === 'number' && Number.isFinite(parsed.voiceVolume)
          ? THREE.MathUtils.clamp(parsed.voiceVolume, 0, 1)
          : DEFAULT_AUDIO_SETTINGS.voiceVolume,
      voiceSpeakerMuted:
        typeof parsed.voiceSpeakerMuted === 'boolean'
          ? parsed.voiceSpeakerMuted
          : DEFAULT_AUDIO_SETTINGS.voiceSpeakerMuted,
      voiceContinuousMode:
        typeof parsed.voiceContinuousMode === 'boolean'
          ? parsed.voiceContinuousMode
          : DEFAULT_AUDIO_SETTINGS.voiceContinuousMode,
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function saveAudioSettings(settings: AudioSettings): void {
  try {
    localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

/**
 * Generates a 4-second seamlessly cross-faded procedural noise buffer (zero loop clicks).
 * color = 'brown' (deep ocean/diesel/thunder), 'pink' (wind/spray/rain), 'white' (rain patter/VHF).
 */
function createSeamlessNoiseBuffer(
  ctx: AudioContext,
  durationSec: number,
  color: 'brown' | 'pink' | 'white',
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const crossfadeSamples = Math.floor(sampleRate * 0.25);
  const totalGen = length + crossfadeSamples;

  const raw = new Float32Array(totalGen);
  let lastBrown = 0;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;

  for (let i = 0; i < totalGen; i++) {
    const white = Math.random() * 2 - 1;
    if (color === 'brown') {
      lastBrown = (lastBrown + 0.024 * white) / 1.024;
      raw[i] = lastBrown * 3.4;
    } else if (color === 'pink') {
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    } else {
      raw[i] = white * 0.65;
    }
  }

  // Overlap-add equal-power crossfade at the loop seam so looping is 100% click-free
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const out = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    out[i] = raw[i];
  }
  for (let i = 0; i < crossfadeSamples; i++) {
    const t = i / crossfadeSamples;
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    out[i] = out[i] * fadeIn + raw[length + i] * fadeOut;
  }
  return buffer;
}

/** Synthesizes a warm stereo open-sea impulse response (used at 1.65s for Horn/Sonar & 3.5s for Storm Thunder). */
function createSeaReverbImpulse(ctx: AudioContext, durationSec = 1.65, darkDecay = 2.6): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * durationSec);
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, darkDecay);
      const white = Math.random() * 2 - 1;
      // Low-pass damp the reflections so ocean air & storm clouds feel vast and warm
      lp += (white - lp) * (0.22 - 0.17 * t);
      data[i] = lp * env * 0.52;
    }
  }
  return buf;
}

const OPTIONAL_THUNDER_SAMPLE_URLS = [
  '/audio/thunder_1.mp3',
  '/audio/thunder_2.mp3',
  '/audio/thunder_3.mp3',
] as const;

// Minimal valid 1-sample silent PCM WAV data URI to force iOS WebKit audio session into playback mode
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function setIosAudioSessionPlayAndRecord(): void {
  try {
    if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session && session.type !== 'play-and-record') {
        session.type = 'play-and-record';
      }
    }
  } catch {
    // Ignore unsupported or restricted audioSession environments
  }
}

/**
 * Pure Web Audio API Maritime Sound Engine (Step 5B):
 *   - Autoplay-safe lazy initialization on first user gesture + smooth tab-blur attenuation
 *   - 3-bus architecture (EngineGain, AmbientGain, SfxGain) -> MasterGain -> Soft Limiter
 *   - 4 warm deeply-filtered continuous loops (zero per-frame AudioNode allocations):
 *       1. Slow-RPM Wooden Fishing Boat Diesel ("phình phịch" LFO-pulsed combustion + hull wash)
 *       2. Breathing Open-Ocean Swell & Rigging Wind (attenuated in sheltered harbor)
 *       3. Dual-layer Rain Sheet & Cabin Roof Patter
 *       4. Hydraulic Purse-Seine Winch + Churning Fish Boil
 *   - 8 realistic maritime SFX: Dual-tone Air Horn (H hold), Rolling Thunder, Wood/Buoy Impacts,
 *     Metal-Halide Lamp Breaker, Net Splash/Catch, VHF Squelch, Port Commerce & Subtle Sonar Ping.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private disposed = false;
  private tabHidden = document.hidden;
  private settings: AudioSettings;
  private silentHtmlAudio: HTMLAudioElement | null = null;
  private iosMediaUnlocked = false;
  private needsGestureResume = true;

  // Bus nodes
  private masterGain: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private voiceBus: GainNode | null = null;
  private voiceInputFilter: BiquadFilterNode | null = null;
  private voiceSelfDuckFactor = 1.0;
  private thunderSaturator: WaveShaperNode | null = null;
  private thunderReverbNode: ConvolverNode | null = null;
  private thunderReverbGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private ambientDuckFactor = 1.0;
  private ambientDuckTimer = 0;

  // Shared seamless noise buffers + optional real thunder MP3 samples
  private brownBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;
  private whiteBuf: AudioBuffer | null = null;
  private readonly customThunderBuffers: AudioBuffer[] = [];

  // Continuous Layer 1: Marine Diesel Engine + Hull Bow Water Wash
  private dieselOsc1: OscillatorNode | null = null;
  private dieselOsc2: OscillatorNode | null = null;
  private dieselChugLfo: OscillatorNode | null = null;
  private dieselChugDepth: GainNode | null = null;
  private dieselFilter: BiquadFilterNode | null = null;
  private dieselExhaustFilter: BiquadFilterNode | null = null;
  private dieselExhaustGain: GainNode | null = null;
  private dieselMasterGain: GainNode | null = null;
  private hullWashFilter: BiquadFilterNode | null = null;
  private hullWashGain: GainNode | null = null;

  // Continuous Layer 2: Ocean Swell & Offshore Wind
  private waveFilter: BiquadFilterNode | null = null;
  private waveGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  // Continuous Layer 3: Two-layer Rain
  private rainSheetGain: GainNode | null = null;
  private rainPatterGain: GainNode | null = null;

  // Continuous Layer 4: Hydraulic Purse-Seine Winch & Boiling Catch
  private winchOsc: OscillatorNode | null = null;
  private winchGain: GainNode | null = null;
  private boilGain: GainNode | null = null;

  // Persistent Interactive Air Horn (hold H or HUD button -> smooth attack/release)
  private hornOscA: OscillatorNode | null = null;
  private hornOscB: OscillatorNode | null = null;
  private hornOscSub: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;
  private hornAirGain: GainNode | null = null;
  private hornActive = false;

  // Cooldowns & timers (prevent overlapping spam)
  private solidImpactCooldown = 0;
  private buoyImpactCooldown = 0;
  private boatBumpCooldown = 0;
  private sonarPingCooldown = 1.5;
  private vhfCooldown = 0;
  private pendingThunderTimers: number[] = [];

  constructor(initialSettings?: Partial<AudioSettings>) {
    this.settings = {
      ...loadAudioSettings(),
      ...initialSettings,
    };

    setIosAudioSessionPlayAndRecord();
    this.prepareSilentHtmlAudio();

    // iOS Safari & Chrome (WKWebView) strictly require synchronous unlock inside touchend / click
    // Use capture=true so buttons calling stopPropagation() still unlock audio on first tap
    window.addEventListener('touchend', this.handleUnlockGesture, { passive: true, capture: true });
    window.addEventListener('click', this.handleUnlockGesture, { passive: true, capture: true });
    window.addEventListener('keydown', this.handleUnlockGesture, { passive: true, capture: true });
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private prepareSilentHtmlAudio(): void {
    if (typeof document === 'undefined' || this.silentHtmlAudio) return;
    try {
      const audio = document.createElement('audio');
      audio.src = SILENT_WAV_DATA_URI;
      audio.preload = 'auto';
      audio.setAttribute('playsinline', '');
      audio.setAttribute('webkit-playsinline', '');
      audio.volume = 0.01;
      this.silentHtmlAudio = audio;
    } catch {
      this.silentHtmlAudio = null;
    }
  }

  private readonly handleUnlockGesture = (): void => {
    if (this.disposed) return;
    if (this.ctx && this.ctx.state === 'running' && this.iosMediaUnlocked && !this.needsGestureResume) {
      return;
    }
    this.unlockFromUserGesture();
  };

  private readonly handleVisibilityChange = (): void => {
    this.tabHidden = document.hidden;
    this.syncBusVolumes();
    if (this.ctx) {
      if (this.tabHidden) {
        this.needsGestureResume = true;
        if (this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => {});
        }
      } else {
        // Attempt immediate resume on return; also keep needsGestureResume=true so next tap resumes on iOS
        this.needsGestureResume = true;
        if (this.ctx.state !== 'running') {
          void this.ctx
            .resume()
            .then(() => {
              if (this.ctx && this.ctx.state === 'running') {
                this.needsGestureResume = false;
                this.syncBusVolumes();
              }
            })
            .catch(() => {});
        } else {
          this.needsGestureResume = false;
        }
      }
    }
  };

  private initAudioGraph(): void {
    if (this.ctx || this.disposed) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Pre-generate seamless 4s noise buffers & ocean reverb impulse ONCE
    this.brownBuf = createSeamlessNoiseBuffer(ctx, 4.0, 'brown');
    this.pinkBuf = createSeamlessNoiseBuffer(ctx, 4.0, 'pink');
    this.whiteBuf = createSeamlessNoiseBuffer(ctx, 3.0, 'white');

    // Soft Master Limiter to guarantee rich dynamics with zero digital clipping
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 14;
    limiter.ratio.value = 4.5;
    limiter.attack.value = 0.006;
    limiter.release.value = 0.22;
    limiter.connect(ctx.destination);

    // Master & 3 Sub-Buses
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value =
      this.settings.muted || this.tabHidden ? 0 : this.settings.masterVolume;
    this.masterGain.connect(limiter);

    this.engineBus = ctx.createGain();
    this.engineBus.connect(this.masterGain);

    this.ambientBus = ctx.createGain();
    this.ambientBus.connect(this.masterGain);

    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.masterGain);

    // Dedicated Maritime VHF Voice Bus (Step 6D):
    //   Remote Peer Streams -> Highpass (300 Hz) -> Lowpass (3200 Hz) -> Voice Compressor -> VoiceBus -> MasterGain
    this.voiceBus = ctx.createGain();
    this.voiceBus.connect(this.masterGain);

    const voiceComp = ctx.createDynamicsCompressor();
    voiceComp.threshold.value = -16;
    voiceComp.knee.value = 12;
    voiceComp.ratio.value = 4.5;
    voiceComp.attack.value = 0.005;
    voiceComp.release.value = 0.14;
    voiceComp.connect(this.voiceBus);

    const voiceLowpass = ctx.createBiquadFilter();
    voiceLowpass.type = 'lowpass';
    voiceLowpass.frequency.value = 3200;
    voiceLowpass.Q.value = 0.85;
    voiceLowpass.connect(voiceComp);

    this.voiceInputFilter = ctx.createBiquadFilter();
    this.voiceInputFilter.type = 'highpass';
    this.voiceInputFilter.frequency.value = 300;
    this.voiceInputFilter.Q.value = 0.85;
    this.voiceInputFilter.connect(voiceLowpass);

    // Warm soft-clipping saturator exclusively for terrifying thunder weight without harsh clipping
    this.thunderSaturator = ctx.createWaveShaper();
    const curveLen = 1024;
    const curve = new Float32Array(curveLen);
    const drive = 2.4;
    for (let i = 0; i < curveLen; i++) {
      const x = (i * 2) / curveLen - 1;
      curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
    }
    this.thunderSaturator.curve = curve;
    this.thunderSaturator.oversample = '2x';
    this.thunderSaturator.connect(this.sfxBus);

    // Dedicated 3.5-second Storm-Cloud-to-Ocean Convolver Reverb for rolling thunder echoes
    this.thunderReverbNode = ctx.createConvolver();
    this.thunderReverbNode.buffer = createSeaReverbImpulse(ctx, 3.5, 2.15);
    this.thunderReverbGain = ctx.createGain();
    this.thunderReverbGain.gain.value = 0.72;
    this.thunderReverbNode.connect(this.thunderReverbGain);
    this.thunderReverbGain.connect(this.sfxBus);
    this.thunderSaturator.connect(this.thunderReverbNode);

    // Shared 1.65s Open-Sea Reverb Send (used lightly by Horn & Sonar)
    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = createSeaReverbImpulse(ctx, 1.65, 2.6);
    this.reverbSendGain = ctx.createGain();
    this.reverbSendGain.gain.value = 0.34;
    this.reverbNode.connect(this.reverbSendGain);
    this.reverbSendGain.connect(this.sfxBus);

    // Silently check for optional real thunder recordings (/audio/thunder_1..3.mp3)
    void this.tryLoadOptionalThunderSamples(ctx);

    // Build the 4 continuous soundscape loops + persistent interactive Air Horn
    this.setupDieselAndHullWash(ctx);
    this.setupOceanAndWind(ctx);
    this.setupRainLayers(ctx);
    this.setupWinchAndBoil(ctx);
    this.setupMarineAirHorn(ctx);

    this.syncBusVolumes();
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
    }
  }

  private createLoopSource(ctx: AudioContext, buffer: AudioBuffer): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.start(0, Math.random() * Math.max(0.5, buffer.duration - 0.5));
    return src;
  }

  /** Layer 1: Warm slow-RPM Vietnamese wooden boat diesel engine ("phình phịch") + hull water wash. */
  private setupDieselAndHullWash(ctx: AudioContext): void {
    if (!this.engineBus || !this.brownBuf || !this.pinkBuf) return;

    this.dieselMasterGain = ctx.createGain();
    this.dieselMasterGain.gain.value = 0;
    this.dieselMasterGain.connect(this.engineBus);

    // Warm wooden-hull cabinet resonance around 95 Hz
    const woodBodyPeak = ctx.createBiquadFilter();
    woodBodyPeak.type = 'peaking';
    woodBodyPeak.frequency.value = 92;
    woodBodyPeak.Q.value = 1.6;
    woodBodyPeak.gain.value = 5.5;
    woodBodyPeak.connect(this.dieselMasterGain);

    // Deep lowpass removing any synthetic buzz
    this.dieselFilter = ctx.createBiquadFilter();
    this.dieselFilter.type = 'lowpass';
    this.dieselFilter.frequency.value = 145;
    this.dieselFilter.Q.value = 1.35;
    this.dieselFilter.connect(woodBodyPeak);

    // Combustion chug amplitude modulator (creates authentic rhythmic diesel strokes)
    const chugAmp = ctx.createGain();
    chugAmp.gain.value = 0.68;
    chugAmp.connect(this.dieselFilter);

    this.dieselChugLfo = ctx.createOscillator();
    this.dieselChugLfo.type = 'sine';
    this.dieselChugLfo.frequency.value = 6.8;
    this.dieselChugDepth = ctx.createGain();
    this.dieselChugDepth.gain.value = 0.34;
    this.dieselChugLfo.connect(this.dieselChugDepth);
    this.dieselChugDepth.connect(chugAmp.gain);
    this.dieselChugLfo.start();

    // Fundamental cylinder throb (triangle 30..66 Hz) + warm 2nd harmonic (sawtooth 60..132 Hz)
    this.dieselOsc1 = ctx.createOscillator();
    this.dieselOsc1.type = 'triangle';
    this.dieselOsc1.frequency.value = 32;
    const osc1Gain = ctx.createGain();
    osc1Gain.gain.value = 0.68;
    this.dieselOsc1.connect(osc1Gain);
    osc1Gain.connect(chugAmp);
    this.dieselOsc1.start();

    this.dieselOsc2 = ctx.createOscillator();
    this.dieselOsc2.type = 'sawtooth';
    this.dieselOsc2.frequency.value = 64;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.24;
    this.dieselOsc2.connect(osc2Gain);
    osc2Gain.connect(chugAmp);
    this.dieselOsc2.start();

    // Exhaust rumble & mechanical intake breathing (brown noise filtered)
    const exhaustSrc = this.createLoopSource(ctx, this.brownBuf);
    this.dieselExhaustFilter = ctx.createBiquadFilter();
    this.dieselExhaustFilter.type = 'bandpass';
    this.dieselExhaustFilter.frequency.value = 165;
    this.dieselExhaustFilter.Q.value = 0.85;
    this.dieselExhaustGain = ctx.createGain();
    this.dieselExhaustGain.gain.value = 0.28;
    exhaustSrc.connect(this.dieselExhaustFilter);
    this.dieselExhaustFilter.connect(this.dieselExhaustGain);
    this.dieselExhaustGain.connect(this.dieselMasterGain);

    // Bow-wave hull water wash (pink noise rushing past wooden planks proportional to boat speed)
    const washSrc = this.createLoopSource(ctx, this.pinkBuf);
    this.hullWashFilter = ctx.createBiquadFilter();
    this.hullWashFilter.type = 'lowpass';
    this.hullWashFilter.frequency.value = 360;
    this.hullWashFilter.Q.value = 0.7;
    this.hullWashGain = ctx.createGain();
    this.hullWashGain.gain.value = 0;
    washSrc.connect(this.hullWashFilter);
    this.hullWashFilter.connect(this.hullWashGain);
    this.hullWashGain.connect(this.engineBus);
  }

  /** Layer 2: Breathing ocean swell (slow-LFO lowpass brown noise) + offshore rigging wind. */
  private setupOceanAndWind(ctx: AudioContext): void {
    if (!this.ambientBus || !this.brownBuf || !this.pinkBuf) return;

    // Deep ocean swell & surf breathing on a ~7.2s wave period
    const waveSrc = this.createLoopSource(ctx, this.brownBuf);
    this.waveFilter = ctx.createBiquadFilter();
    this.waveFilter.type = 'lowpass';
    this.waveFilter.frequency.value = 210;
    this.waveFilter.Q.value = 0.9;

    const swellLfo = ctx.createOscillator();
    swellLfo.type = 'sine';
    swellLfo.frequency.value = 0.14;
    const swellLfoDepth = ctx.createGain();
    swellLfoDepth.gain.value = 72;
    swellLfo.connect(swellLfoDepth);
    swellLfoDepth.connect(this.waveFilter.frequency);
    swellLfo.start();

    this.waveGain = ctx.createGain();
    this.waveGain.gain.value = 0.22;
    waveSrc.connect(this.waveFilter);
    this.waveFilter.connect(this.waveGain);
    this.waveGain.connect(this.ambientBus);

    // Offshore wind sweeping across rigging cables
    const windSrc = this.createLoopSource(ctx, this.pinkBuf);
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 360;
    this.windFilter.Q.value = 2.1;

    const windLfo = ctx.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.value = 0.21;
    const windLfoDepth = ctx.createGain();
    windLfoDepth.gain.value = 85;
    windLfo.connect(windLfoDepth);
    windLfoDepth.connect(this.windFilter.frequency);
    windLfo.start();

    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.04;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.ambientBus);
  }

  /** Layer 3: Gentle warm background rain (35–45% volume, 1200–1600 Hz LowPass — never masks thunder/diesel). */
  private setupRainLayers(ctx: AudioContext): void {
    if (!this.ambientBus || !this.pinkBuf) return;

    // Warm, soft rain sheet over water (LowPass 1350 Hz)
    const sheetSrc = this.createLoopSource(ctx, this.pinkBuf);
    const sheetFilter = ctx.createBiquadFilter();
    sheetFilter.type = 'lowpass';
    sheetFilter.frequency.value = 1350;
    sheetFilter.Q.value = 0.6;
    this.rainSheetGain = ctx.createGain();
    this.rainSheetGain.gain.value = 0;
    sheetSrc.connect(sheetFilter);
    sheetFilter.connect(this.rainSheetGain);
    this.rainSheetGain.connect(this.ambientBus);

    // Subtle raindrop texture on wooden cabin roof (warmly capped at 1650 Hz — zero harsh hiss)
    const patterSrc = this.createLoopSource(ctx, this.pinkBuf);
    const patterBP = ctx.createBiquadFilter();
    patterBP.type = 'bandpass';
    patterBP.frequency.value = 1550;
    patterBP.Q.value = 0.85;
    const patterLP = ctx.createBiquadFilter();
    patterLP.type = 'lowpass';
    patterLP.frequency.value = 1850;
    this.rainPatterGain = ctx.createGain();
    this.rainPatterGain.gain.value = 0;
    patterSrc.connect(patterBP);
    patterBP.connect(patterLP);
    patterLP.connect(this.rainPatterGain);
    this.rainPatterGain.connect(this.ambientBus);
  }

  /** Layer 4: Hydraulic purse-seine winch rumble + churning catch water boil. */
  private setupWinchAndBoil(ctx: AudioContext): void {
    if (!this.engineBus || !this.pinkBuf) return;

    this.winchOsc = ctx.createOscillator();
    this.winchOsc.type = 'sawtooth';
    this.winchOsc.frequency.value = 78;
    const winchFilter = ctx.createBiquadFilter();
    winchFilter.type = 'lowpass';
    winchFilter.frequency.value = 260;
    winchFilter.Q.value = 2.2;

    const winchPulse = ctx.createGain();
    winchPulse.gain.value = 0.72;
    const winchLfo = ctx.createOscillator();
    winchLfo.type = 'sine';
    winchLfo.frequency.value = 4.6;
    const winchLfoDepth = ctx.createGain();
    winchLfoDepth.gain.value = 0.25;
    winchLfo.connect(winchLfoDepth);
    winchLfoDepth.connect(winchPulse.gain);
    winchLfo.start();

    this.winchGain = ctx.createGain();
    this.winchGain.gain.value = 0;
    this.winchOsc.connect(winchFilter);
    winchFilter.connect(winchPulse);
    winchPulse.connect(this.winchGain);
    this.winchGain.connect(this.engineBus);
    this.winchOsc.start();

    const boilSrc = this.createLoopSource(ctx, this.pinkBuf);
    const boilFilter = ctx.createBiquadFilter();
    boilFilter.type = 'bandpass';
    boilFilter.frequency.value = 880;
    boilFilter.Q.value = 0.9;
    this.boilGain = ctx.createGain();
    this.boilGain.gain.value = 0;
    boilSrc.connect(boilFilter);
    boilFilter.connect(this.boilGain);
    this.boilGain.connect(this.engineBus);
  }

  /** Persistent Dual-Tone Marine Air Horn (127 Hz + 160 Hz warm brass timbre + sea reverb). */
  private setupMarineAirHorn(ctx: AudioContext): void {
    if (!this.sfxBus || !this.pinkBuf) return;

    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;

    // Warm brass horn resonance filter (removes harsh upper partials)
    const hornLP = ctx.createBiquadFilter();
    hornLP.type = 'lowpass';
    hornLP.frequency.value = 560;
    hornLP.Q.value = 2.0;

    const hornFormant = ctx.createBiquadFilter();
    hornFormant.type = 'peaking';
    hornFormant.frequency.value = 275;
    hornFormant.Q.value = 2.4;
    hornFormant.gain.value = 6.0;

    hornLP.connect(hornFormant);
    hornFormant.connect(this.hornGain);
    this.hornGain.connect(this.sfxBus);
    if (this.reverbNode) {
      this.hornGain.connect(this.reverbNode);
    }

    // Two slightly detuned maritime horn trumpets + warm sub octave
    this.hornOscA = ctx.createOscillator();
    this.hornOscA.type = 'sawtooth';
    this.hornOscA.frequency.value = 127.5;
    const gA = ctx.createGain();
    gA.gain.value = 0.45;
    this.hornOscA.connect(gA);
    gA.connect(hornLP);
    this.hornOscA.start();

    this.hornOscB = ctx.createOscillator();
    this.hornOscB.type = 'sawtooth';
    this.hornOscB.frequency.value = 160.8;
    const gB = ctx.createGain();
    gB.gain.value = 0.36;
    this.hornOscB.connect(gB);
    gB.connect(hornLP);
    this.hornOscB.start();

    this.hornOscSub = ctx.createOscillator();
    this.hornOscSub.type = 'triangle';
    this.hornOscSub.frequency.value = 63.8;
    const gSub = ctx.createGain();
    gSub.gain.value = 0.28;
    this.hornOscSub.connect(gSub);
    gSub.connect(hornLP);
    this.hornOscSub.start();

    // Subtle compressed-air hiss inside horn bell
    const airSrc = this.createLoopSource(ctx, this.pinkBuf);
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 950;
    airFilter.Q.value = 1.4;
    this.hornAirGain = ctx.createGain();
    this.hornAirGain.gain.value = 0;
    airSrc.connect(airFilter);
    airFilter.connect(this.hornAirGain);
    this.hornAirGain.connect(this.sfxBus);
  }

  /**
   * Synchronous iOS WebKit (Safari & Chrome WKWebView) audio unlock:
   * - Forces navigator.audioSession.type = 'play-and-record' when supported (allows BOTH playback & mic capture!)
   * - Creates/resumes AudioContext synchronously whenever state !== 'running' (handles 'suspended' & 'interrupted')
   * - Plays a 1-sample silent AudioBuffer AND a silent <audio playsinline> base64 WAV to activate iOS media output
   */
  public unlockFromUserGesture(): void {
    if (this.disposed) return;

    setIosAudioSessionPlayAndRecord();

    if (!this.ctx) {
      this.initAudioGraph();
    }

    const ctx = this.ctx;
    if (!ctx) return;

    // 1. Synchronous resume whenever state is 'suspended' OR iOS 'interrupted'
    if (ctx.state !== 'running') {
      try {
        const resumePromise = ctx.resume();
        if (resumePromise && typeof resumePromise.then === 'function') {
          void resumePromise
            .then(() => {
              if (!this.disposed && this.ctx && this.ctx.state === 'running') {
                this.needsGestureResume = false;
                this.syncBusVolumes();
              }
            })
            .catch(() => {});
        }
      } catch {
        // Ignore transient resume errors
      }
    } else {
      this.needsGestureResume = false;
    }

    // 2. First-touch silent WebAudio buffer + <audio playsinline> base64 WAV to wake iOS hardware audio
    if (!this.iosMediaUnlocked || ctx.state !== 'running') {
      try {
        const silentBuf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // Ignore
      }

      if (!this.silentHtmlAudio) {
        this.prepareSilentHtmlAudio();
      }
      if (this.silentHtmlAudio) {
        try {
          this.silentHtmlAudio.currentTime = 0;
          const playPromise = this.silentHtmlAudio.play();
          if (playPromise && typeof playPromise.then === 'function') {
            void playPromise
              .then(() => {
                this.iosMediaUnlocked = true;
              })
              .catch(() => {
                // Retry on next tap if iOS rejected this gesture
              });
          } else {
            this.iosMediaUnlocked = true;
          }
        } catch {
          // Retry on next tap
        }
      } else {
        this.iosMediaUnlocked = true;
      }
    }

    this.syncBusVolumes();
  }

  /**
   * Immediately unlocks AudioContext, ensures audible unmuted gain, and plays a crisp
   * 600 Hz 0.15s Web Audio test beep to verify speaker output on iOS/Android/PC.
   */
  public playTestBeep(): AudioSettings {
    if (this.disposed) return this.getSettings();

    // Ensure unmuted and non-zero volume so test beep is unmistakably audible
    const nextMaster =
      this.settings.masterVolume < 0.15 ? DEFAULT_AUDIO_SETTINGS.masterVolume : this.settings.masterVolume;
    const nextSfx =
      this.settings.sfxVolume < 0.2 ? DEFAULT_AUDIO_SETTINGS.sfxVolume : this.settings.sfxVolume;
    if (this.settings.muted || nextMaster !== this.settings.masterVolume || nextSfx !== this.settings.sfxVolume) {
      this.settings = {
        ...this.settings,
        muted: false,
        masterVolume: nextMaster,
        sfxVolume: nextSfx,
      };
      saveAudioSettings(this.settings);
    }

    this.unlockFromUserGesture();

    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.sfxBus) return this.getSettings();

    const now = ctx.currentTime;
    // Snap master & sfx gain immediately so the 0.15s beep isn't swallowed by a slow ramp
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.settings.masterVolume, now);
    this.sfxBus.gain.cancelScheduledValues(now);
    this.sfxBus.gain.setValueAtTime(this.settings.sfxVolume, now);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(600, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.32, now + 0.012);
    env.gain.setValueAtTime(0.3, now + 0.115);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(env);
    env.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.16);

    return this.getSettings();
  }

  public getSettings(): AudioSettings {
    return { ...this.settings };
  }

  public updateSettings(partial: Partial<AudioSettings>): AudioSettings {
    this.settings = {
      ...this.settings,
      ...partial,
      masterVolume:
        partial.masterVolume !== undefined
          ? THREE.MathUtils.clamp(partial.masterVolume, 0, 1)
          : this.settings.masterVolume,
      engineAmbientVolume:
        partial.engineAmbientVolume !== undefined
          ? THREE.MathUtils.clamp(partial.engineAmbientVolume, 0, 1)
          : this.settings.engineAmbientVolume,
      sfxVolume:
        partial.sfxVolume !== undefined
          ? THREE.MathUtils.clamp(partial.sfxVolume, 0, 1)
          : this.settings.sfxVolume,
    };
    saveAudioSettings(this.settings);
    if (!this.settings.muted) {
      this.unlockFromUserGesture();
    } else {
      this.syncBusVolumes();
    }
    return { ...this.settings };
  }

  public toggleMute(): AudioSettings {
    return this.updateSettings({ muted: !this.settings.muted });
  }

  private syncBusVolumes(timeConstant = 0.06): void {
    if (!this.ctx || !this.masterGain || !this.engineBus || !this.ambientBus || !this.sfxBus) {
      return;
    }
    const now = this.ctx.currentTime;
    const targetMaster = this.settings.muted || this.tabHidden ? 0 : this.settings.masterVolume;
    this.masterGain.gain.setTargetAtTime(targetMaster, now, 0.06);
    this.engineBus.gain.setTargetAtTime(
      this.settings.engineAmbientVolume * this.voiceSelfDuckFactor,
      now,
      timeConstant,
    );
    this.ambientBus.gain.setTargetAtTime(
      this.settings.engineAmbientVolume * this.ambientDuckFactor * this.voiceSelfDuckFactor,
      now,
      Math.max(timeConstant, 0.07),
    );
    this.sfxBus.gain.setTargetAtTime(this.settings.sfxVolume, now, 0.06);
    if (this.voiceBus) {
      const targetVoice = this.settings.voiceSpeakerMuted ? 0 : this.settings.voiceVolume;
      this.voiceBus.gain.setTargetAtTime(targetVoice, now, 0.05);
    }
  }

  /**
   * Returns the shared AudioContext & VHF Voice filter input (300..3200 Hz + Compressor -> MasterGain)
   * so VoiceChatClient can connect up to 9 remote WebRTC audio streams cleanly.
   */
  public getVoiceAudioTarget(): { ctx: AudioContext; inputNode: AudioNode } | null {
    if (this.disposed) return null;
    if (!this.ctx) {
      this.initAudioGraph();
    }
    if (this.ctx && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.ctx || !this.voiceInputFilter) return null;
    return { ctx: this.ctx, inputNode: this.voiceInputFilter };
  }

  /**
   * Self-Ducking for VHF Mic Push-to-Talk:
   * Lowers Engine & Ambient buses to 20% while talking so game audio never bleeds into the mic,
   * and smoothly recovers back to 100% over ~0.25s upon release.
   */
  public setVoiceTransmitting(transmitting: boolean): void {
    const next = transmitting ? 0.2 : 1.0;
    if (next === this.voiceSelfDuckFactor) return;
    this.voiceSelfDuckFactor = next;
    // 0.045s fast duck down, 0.085s timeConstant (~0.25s smooth recovery)
    this.syncBusVolumes(transmitting ? 0.045 : 0.085);
  }

  /** Plays a subtle maritime VHF key-up / roger-beep cue when starting or ending transmission. */
  public playVhfVoiceCue(kind: 'start' | 'end'): void {
    if (this.disposed) return;
    if (!this.ctx) this.initAudioGraph();
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const g = ctx.createGain();

    if (kind === 'start') {
      osc.frequency.setValueAtTime(1040, now);
      osc.frequency.exponentialRampToValueAtTime(1260, now + 0.045);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.085, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.06);
    } else {
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.06);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.075, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.08);
    }
  }

  /** Smoothly modulates all 4 continuous loops every frame (zero node allocation!). */
  public update(input: AudioFrameInput): void {
    if (this.solidImpactCooldown > 0) this.solidImpactCooldown -= input.dt;
    if (this.buoyImpactCooldown > 0) this.buoyImpactCooldown -= input.dt;
    if (this.boatBumpCooldown > 0) this.boatBumpCooldown -= input.dt;
    if (this.sonarPingCooldown > 0) this.sonarPingCooldown -= input.dt;
    if (this.vhfCooldown > 0) this.vhfCooldown -= input.dt;

    // Smooth recovery from close-thunder ambient rain/wind ducking (1.2s)
    if (this.ambientDuckTimer > 0) {
      this.ambientDuckTimer = Math.max(0, this.ambientDuckTimer - input.dt);
      const nextDuck = this.ambientDuckTimer > 0 ? 0.64 : 1.0;
      if (nextDuck !== this.ambientDuckFactor) {
        this.ambientDuckFactor = nextDuck;
        this.syncBusVolumes();
      }
    }

    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // 1. Marine Diesel Engine + Hull Bow Water Wash
    const engineRunning = !input.fuelOut && !input.isDocked;
    const load = THREE.MathUtils.clamp(
      Math.max(Math.abs(input.enginePower), Math.abs(input.throttle) * 0.72),
      0,
      1,
    );
    const speedNorm = THREE.MathUtils.clamp(Math.abs(input.speedMs) / 7.5, 0, 1.25);

    if (
      this.dieselMasterGain &&
      this.dieselOsc1 &&
      this.dieselOsc2 &&
      this.dieselChugLfo &&
      this.dieselChugDepth &&
      this.dieselFilter &&
      this.dieselExhaustFilter &&
      this.dieselExhaustGain
    ) {
      const targetGain = engineRunning ? 0.13 + load * 0.22 : 0;
      const baseFreq = 31 + load * 34 + speedNorm * 5;
      const chugHz = 6.6 + load * 10.8;
      const lpCutoff = 135 + load * 265 + speedNorm * 45;

      this.dieselMasterGain.gain.setTargetAtTime(targetGain, now, 0.14);
      this.dieselOsc1.frequency.setTargetAtTime(baseFreq, now, 0.15);
      this.dieselOsc2.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.15);
      this.dieselChugLfo.frequency.setTargetAtTime(chugHz, now, 0.15);
      this.dieselChugDepth.gain.setTargetAtTime(0.36 - load * 0.12, now, 0.15);
      this.dieselFilter.frequency.setTargetAtTime(lpCutoff, now, 0.14);
      this.dieselExhaustFilter.frequency.setTargetAtTime(155 + load * 310, now, 0.15);
      this.dieselExhaustGain.gain.setTargetAtTime(0.24 + load * 0.34, now, 0.15);
    }

    if (this.hullWashGain && this.hullWashFilter) {
      const washTarget = input.isDocked ? 0 : Math.pow(Math.min(speedNorm, 1.15), 1.35) * 0.18;
      this.hullWashGain.gain.setTargetAtTime(washTarget, now, 0.12);
      this.hullWashFilter.frequency.setTargetAtTime(280 + speedNorm * 620, now, 0.12);
    }

    // 2. Ocean Swell & Offshore Wind (quieter inside sheltered Lạch Quèn harbor!)
    const exposure = THREE.MathUtils.clamp(input.harborExposure, 0.25, 1.0);
    const waveNorm = THREE.MathUtils.clamp((input.waveIntensity - 0.2) / 1.8, 0, 1);

    if (this.waveGain && this.waveFilter && this.windGain && this.windFilter) {
      const swellGain = (0.1 + waveNorm * 0.32) * (0.35 + 0.65 * exposure);
      const swellCutoff = 145 + waveNorm * 290 * exposure;
      this.waveGain.gain.setTargetAtTime(swellGain, now, 0.22);
      this.waveFilter.frequency.setTargetAtTime(swellCutoff, now, 0.25);

      const windFactor = THREE.MathUtils.clamp(waveNorm * 0.65 + input.rainDensity * 0.5, 0, 1);
      const windGainVal = Math.max(0.015, Math.pow(windFactor, 1.45) * 0.22 * exposure);
      this.windGain.gain.setTargetAtTime(windGainVal, now, 0.25);
      this.windFilter.frequency.setTargetAtTime(280 + windFactor * 460, now, 0.25);
    }

    // 3. Soft Background Tropical Rain (~38% of previous volume so thunder & diesel stay crisp)
    if (this.rainSheetGain && this.rainPatterGain) {
      const r = THREE.MathUtils.clamp(input.rainDensity, 0, 1);
      this.rainSheetGain.gain.setTargetAtTime(r * 0.088, now, 0.25);
      this.rainPatterGain.gain.setTargetAtTime(Math.pow(r, 1.15) * 0.032, now, 0.25);
    }

    // 4. Purse-Seine Hydraulic Winch & Thrashing Fish Boil
    if (this.winchGain && this.boilGain && this.winchOsc) {
      const isHauling =
        input.purseSeinePhase === 'CLOSING' || input.purseSeinePhase === 'HAULING';
      const hasCatch = input.trappedKg > 0;
      this.winchGain.gain.setTargetAtTime(isHauling ? 0.11 : 0, now, 0.14);
      this.winchOsc.frequency.setTargetAtTime(
        input.purseSeinePhase === 'HAULING' ? 88 : 66,
        now,
        0.16,
      );
      const boilTarget =
        isHauling && hasCatch ? Math.min(0.24, 0.08 + (input.trappedKg / 450) * 0.16) : 0;
      this.boilGain.gain.setTargetAtTime(boilTarget, now, 0.18);
    }

    // 5. Subtle Sonar Ping when Sonar is open and a fish school is nearby (< 90m)
    if (
      !input.isDocked &&
      input.sonarVisible &&
      input.nearestSchoolDist !== null &&
      input.nearestSchoolDist < 90 &&
      this.sonarPingCooldown <= 0
    ) {
      this.sonarPingCooldown = 2.8 + (input.nearestSchoolDist / 90) * 1.4;
      this.playSonarPing(1 - input.nearestSchoolDist / 95);
    }
  }

  // ===========================================================================
  // Interactive & One-Shot Maritime SFX
  // ===========================================================================

  /** Hold-to-sound dual-tone offshore air horn (key H or HUD button). */
  public setHornActive(active: boolean): void {
    if (this.hornActive === active) return;
    this.hornActive = active;
    if (active) {
      this.unlockFromUserGesture();
    }
    if (!this.ctx || !this.hornGain || !this.hornAirGain || !this.hornOscA || !this.hornOscB) {
      return;
    }
    const now = this.ctx.currentTime;
    if (active) {
      // Realistic air-pressure pitch settle up into horn note
      this.hornOscA.frequency.cancelScheduledValues(now);
      this.hornOscB.frequency.cancelScheduledValues(now);
      this.hornOscA.frequency.setValueAtTime(123.5, now);
      this.hornOscA.frequency.exponentialRampToValueAtTime(127.5, now + 0.08);
      this.hornOscB.frequency.setValueAtTime(156.0, now);
      this.hornOscB.frequency.exponentialRampToValueAtTime(160.8, now + 0.08);

      this.hornGain.gain.cancelScheduledValues(now);
      this.hornGain.gain.setTargetAtTime(0.32, now, 0.045);
      this.hornAirGain.gain.setTargetAtTime(0.055, now, 0.04);
    } else {
      // Smooth brass bleed-off pitch drop as air valve closes
      this.hornOscA.frequency.setTargetAtTime(124.0, now, 0.14);
      this.hornOscB.frequency.setTargetAtTime(156.5, now, 0.14);
      this.hornGain.gain.cancelScheduledValues(now);
      this.hornGain.gain.setTargetAtTime(0, now, 0.095);
      this.hornAirGain.gain.setTargetAtTime(0, now, 0.05);
    }
  }

  /**
   * Plays a distance-attenuated two-tone air horn from another online fishing vessel (< 280m).
   * Higher frequencies attenuate with distance for realistic maritime open-water acoustics.
   */
  public playRemoteHorn(distanceMeters: number): void {
    if (this.disposed || distanceMeters > 280) return;
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const normDist = THREE.MathUtils.clamp(distanceMeters / 280, 0, 1);
    const vol = Math.pow(1 - normDist, 1.55) * 0.34;
    if (vol < 0.008) return;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(vol, now + 0.06);
    env.gain.setValueAtTime(vol * 0.92, now + 0.62);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.96);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    // Distant maritime horns sound warmer & darker as air absorbs highs
    lp.frequency.setValueAtTime(THREE.MathUtils.lerp(660, 290, normDist), now);
    lp.Q.value = 1.25;

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(123.5, now);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(155.8, now);

    oscA.connect(lp);
    oscB.connect(lp);
    lp.connect(env);
    env.connect(this.sfxBus);
    if (this.reverbNode) {
      env.connect(this.reverbNode);
    }

    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + 1.0);
    oscB.stop(now + 1.0);
  }

  /**
   * Silently attempts to load optional real thunder audio files (/audio/thunder_1..3.mp3).
   * Fails gracefully with zero console errors when files aren't present, falling back to procedural synth.
   */
  private async tryLoadOptionalThunderSamples(ctx: AudioContext): Promise<void> {
    for (const url of OPTIONAL_THUNDER_SAMPLE_URLS) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const ct = res.headers.get('content-type') ?? '';
        // Skip Vite SPA HTML fallback when file does not exist in public/audio/
        if (ct.includes('text/html')) continue;
        const arrayBuf = await res.arrayBuffer();
        if (this.disposed || arrayBuf.byteLength < 1024) continue;
        const decoded = await ctx.decodeAudioData(arrayBuf);
        if (!this.disposed && decoded.duration > 0.4) {
          this.customThunderBuffers.push(decoded);
        }
      } catch {
        // Gracefully ignore missing/undecodable optional files
      }
    }
  }

  /**
   * Schedules dramatic ocean storm thunder (Hybrid: plays real /audio/thunder_*.mp3 if loaded,
   * otherwise uses the 4.5–6.0s 3-layer Web Audio storm synthesizer with 3.5s Convolver Reverb).
   */
  public triggerLightningThunder(
    intensity = 0.85,
    delaySec = 0.25,
    onThunderBoom?: () => void,
  ): void {
    if (this.disposed) return;
    if (!this.ctx) {
      this.initAudioGraph();
    }
    const delayMs = Math.max(40, Math.round(delaySec * 1000));
    const clampedIntensity = THREE.MathUtils.clamp(intensity, 0.55, 1.0);
    const timerId = window.setTimeout(() => {
      this.pendingThunderTimers = this.pendingThunderTimers.filter((id) => id !== timerId);
      onThunderBoom?.();
      this.playStormThunder(clampedIntensity);
    }, delayMs);
    this.pendingThunderTimers.push(timerId);
  }

  private playStormThunder(intensity: number): void {
    if (
      !this.ctx ||
      !this.thunderSaturator ||
      !this.thunderReverbNode ||
      !this.brownBuf ||
      !this.pinkBuf ||
      this.ctx.state !== 'running'
    ) {
      return;
    }
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Duck rain/wind ambient to 60% for 1.35s so thunder booms cleanly out of the storm
    if (intensity >= 0.75) {
      this.ambientDuckFactor = 0.6;
      this.ambientDuckTimer = 1.35;
      this.syncBusVolumes();
    }

    // Priority 1 (Hybrid): Play real recorded thunder MP3 if user dropped files in /public/audio/
    if (this.customThunderBuffers.length > 0 && this.sfxBus) {
      const sample =
        this.customThunderBuffers[Math.floor(Math.random() * this.customThunderBuffers.length)];
      const src = ctx.createBufferSource();
      src.buffer = sample;
      src.playbackRate.value = 0.88 + Math.random() * 0.24;
      const g = ctx.createGain();
      g.gain.value = 0.72 + intensity * 0.52;
      src.connect(g);
      g.connect(this.sfxBus);
      g.connect(this.thunderReverbNode);
      src.start(now);
      return;
    }

    const dst = this.thunderSaturator;
    const wetDst = this.thunderReverbNode;

    // -------------------------------------------------------------------------
    // LAYER 1: Initial Thunder Boom ("ĐOÀNG / ẦM!", 0.0 -> 0.95s, sustained 0.25s body!)
    // Dense brown+pink noise in 160–650 Hz (massive punch on BOTH iPhone & laptop speakers; zero "click")
    // -------------------------------------------------------------------------
    const boomBrown = ctx.createBufferSource();
    boomBrown.buffer = this.brownBuf;
    const boomPink = ctx.createBufferSource();
    boomPink.buffer = this.pinkBuf;

    const boomHP = ctx.createBiquadFilter();
    boomHP.type = 'highpass';
    boomHP.frequency.value = 115;

    const boomLP = ctx.createBiquadFilter();
    boomLP.type = 'lowpass';
    boomLP.frequency.setValueAtTime(640 * (0.85 + 0.2 * intensity), now);
    boomLP.frequency.exponentialRampToValueAtTime(170, now + 0.92);
    boomLP.Q.value = 1.1;

    const boomBodyBoost = ctx.createBiquadFilter();
    boomBodyBoost.type = 'peaking';
    boomBodyBoost.frequency.value = 260;
    boomBodyBoost.Q.value = 1.0;
    boomBodyBoost.gain.value = 6.5;

    const boomGain = ctx.createGain();
    const boomPeak = 1.35 * intensity;
    boomGain.gain.setValueAtTime(0.001, now);
    boomGain.gain.linearRampToValueAtTime(boomPeak, now + 0.016); // Fast 16ms impact attack
    boomGain.gain.setValueAtTime(boomPeak * 0.92, now + 0.27); // Full 0.25s thick sustain (no short click!)
    boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.98);

    const pinkBoomMix = ctx.createGain();
    pinkBoomMix.gain.value = 0.65;

    boomBrown.connect(boomHP);
    boomPink.connect(pinkBoomMix);
    pinkBoomMix.connect(boomHP);
    boomHP.connect(boomLP);
    boomLP.connect(boomBodyBoost);
    boomBodyBoost.connect(boomGain);
    boomGain.connect(dst);

    const boomOff = Math.random() * 2.0;
    boomBrown.start(now, boomOff, 1.05);
    boomPink.start(now, boomOff, 1.05);

    // -------------------------------------------------------------------------
    // LAYER 2: Crackling Sky Rip (0.05s -> 1.45s, 6–7 overlapping dense swells into 3.5s Reverb)
    // Continuous tearing-sky thunder texture (no isolated thin clicks!)
    // -------------------------------------------------------------------------
    const ripPower = THREE.MathUtils.clamp((intensity - 0.45) * 1.8, 0.25, 1.0);
    const ripCount = intensity >= 0.82 ? 7 : 5;
    for (let i = 0; i < ripCount; i++) {
      const t0 = now + 0.04 + i * (0.12 + Math.random() * 0.055);
      const segDur = 0.22 + Math.random() * 0.14;
      const src = ctx.createBufferSource();
      src.buffer = this.pinkBuf;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520 + Math.random() * 780, t0);
      bp.frequency.exponentialRampToValueAtTime(340, t0 + segDur);
      bp.Q.value = 0.75;

      const g = ctx.createGain();
      const envScale = (1 - i / (ripCount + 1.5)) * 0.62 * ripPower;
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(envScale, t0 + 0.035);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + segDur);

      src.connect(bp);
      bp.connect(g);
      g.connect(dst);
      g.connect(wetDst);
      src.start(t0, Math.random() * 2.5, segDur + 0.04);
    }

    // -------------------------------------------------------------------------
    // LAYER 3: Heavy Multi-Wave Rolling Echoes (0.35s -> 5.6s, 3 staggered swelling waves!)
    // -------------------------------------------------------------------------
    const waveSpecs: { start: number; dur: number; peak: number; fStart: number; fEnd: number }[] = [
      { start: 0.35, dur: 2.6, peak: 1.05 * intensity, fStart: 320, fEnd: 105 },
      { start: 1.2, dur: 2.9, peak: 0.88 * intensity, fStart: 270, fEnd: 95 },
      { start: 2.3, dur: 3.1, peak: 0.66 * intensity, fStart: 220, fEnd: 85 },
    ];

    for (const w of waveSpecs) {
      const t0 = now + w.start;
      const bSrc = ctx.createBufferSource();
      bSrc.buffer = this.brownBuf;
      const pSrc = ctx.createBufferSource();
      pSrc.buffer = this.pinkBuf;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(w.fStart, t0);
      lp.frequency.exponentialRampToValueAtTime(w.fEnd, t0 + w.dur);
      lp.Q.value = 1.15;

      const pMix = ctx.createGain();
      pMix.gain.value = 0.42;

      // Distinct rolling swell envelope: rise -> crest -> dip -> secondary swell -> long fade
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(w.peak, t0 + w.dur * 0.22);
      g.gain.linearRampToValueAtTime(w.peak * 0.45, t0 + w.dur * 0.52);
      g.gain.linearRampToValueAtTime(w.peak * 0.76, t0 + w.dur * 0.7);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + w.dur);

      bSrc.connect(lp);
      pSrc.connect(pMix);
      pMix.connect(lp);
      lp.connect(g);
      g.connect(dst);

      const off = Math.random() * 1.2;
      bSrc.start(t0, off, w.dur + 0.06);
      pSrc.start(t0, off, w.dur + 0.06);
    }
  }

  /** Deep hollow wooden hull thud when hitting a solid pier or coastal rock (0.35s cooldown). */
  public playSolidHullImpact(impactSpeedMs: number): void {
    if (
      this.solidImpactCooldown > 0 ||
      !this.ctx ||
      !this.sfxBus ||
      !this.brownBuf ||
      this.ctx.state !== 'running'
    ) {
      return;
    }
    this.solidImpactCooldown = 0.36;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const strength = THREE.MathUtils.clamp(impactSpeedMs / 5.5, 0.22, 1.0);

    // Low hollow wooden knock pitch drop
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(102 + strength * 28, now);
    thudOsc.frequency.exponentialRampToValueAtTime(34, now + 0.24);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.52 * strength, now + 0.012);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    thudOsc.connect(thudGain);
    thudGain.connect(this.sfxBus);
    thudOsc.start(now);
    thudOsc.stop(now + 0.3);

    // Timber creak & scrape transient
    const wood = ctx.createBufferSource();
    wood.buffer = this.brownBuf;
    const woodFilter = ctx.createBiquadFilter();
    woodFilter.type = 'bandpass';
    woodFilter.frequency.value = 230;
    woodFilter.Q.value = 1.8;
    const woodGain = ctx.createGain();
    woodGain.gain.setValueAtTime(0.38 * strength, now);
    woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    wood.connect(woodFilter);
    woodFilter.connect(woodGain);
    woodGain.connect(this.sfxBus);
    wood.start(now, Math.random() * 2.5, 0.24);
  }

  /** Deep wooden hull & rubber fender thud when colliding with another player vessel (0.5s cooldown). */
  public playBoatToBoatImpact(relativeSpeedMs: number): void {
    if (
      relativeSpeedMs < 0.85 ||
      this.boatBumpCooldown > 0 ||
      !this.ctx ||
      !this.sfxBus ||
      !this.brownBuf ||
      this.ctx.state !== 'running'
    ) {
      return;
    }
    this.boatBumpCooldown = 0.5;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const strength = THREE.MathUtils.clamp((relativeSpeedMs - 0.5) / 4.5, 0.22, 0.92);

    // Warm hollow timber hull knock (slightly lower & softer than concrete pier hit)
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(92 + strength * 22, now);
    thudOsc.frequency.exponentialRampToValueAtTime(32, now + 0.22);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.46 * strength, now + 0.014);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    thudOsc.connect(thudGain);
    thudGain.connect(this.sfxBus);
    thudOsc.start(now);
    thudOsc.stop(now + 0.28);

    // Muffled wood/tire-fender rub transient
    const wood = ctx.createBufferSource();
    wood.buffer = this.brownBuf;
    const woodFilter = ctx.createBiquadFilter();
    woodFilter.type = 'bandpass';
    woodFilter.frequency.value = 185;
    woodFilter.Q.value = 1.5;
    const woodGain = ctx.createGain();
    woodGain.gain.setValueAtTime(0.32 * strength, now);
    woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    wood.connect(woodFilter);
    woodFilter.connect(woodGain);
    woodGain.connect(this.sfxBus);
    wood.start(now, Math.random() * 2.5, 0.22);
  }

  /** Lighter hollow plastic/steel buoy bump sound (0.35s cooldown). */
  public playBuoyBump(closingSpeedMs: number): void {
    if (this.buoyImpactCooldown > 0 || !this.ctx || !this.sfxBus || this.ctx.state !== 'running') {
      return;
    }
    this.buoyImpactCooldown = 0.36;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const strength = THREE.MathUtils.clamp(closingSpeedMs / 5.0, 0.2, 0.85);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(265, now);
    osc.frequency.exponentialRampToValueAtTime(128, now + 0.16);

    const ring = ctx.createOscillator();
    ring.type = 'sine';
    ring.frequency.setValueAtTime(495, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24 * strength, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    osc.connect(g);
    ring.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    ring.start(now);
    osc.stop(now + 0.2);
    ring.stop(now + 0.2);
  }

  /** Heavy electrical breaker CLACK + metal-halide ballast warm-up strike when turning lights ON/OFF. */
  public playFishingLightSwitch(turningOn: boolean): void {
    if (!this.ctx || !this.sfxBus || !this.whiteBuf || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 1. Tactile marine breaker switch *TÁCH*
    const click = ctx.createBufferSource();
    click.buffer = this.whiteBuf;
    const clickFilter = ctx.createBiquadFilter();
    clickFilter.type = 'bandpass';
    clickFilter.frequency.value = turningOn ? 1850 : 1250;
    clickFilter.Q.value = 2.0;
    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.32, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    click.connect(clickFilter);
    clickFilter.connect(clickGain);
    clickGain.connect(this.sfxBus);
    click.start(now, Math.random() * 1.5, 0.04);

    // Low mechanical switch body thump
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(160, now);
    thump.frequency.exponentialRampToValueAtTime(65, now + 0.045);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.22, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    thump.connect(thumpGain);
    thumpGain.connect(this.sfxBus);
    thump.start(now);
    thump.stop(now + 0.055);

    // 2. When turning ON: authentic 1.1s high-pressure metal-halide ballast warm-up hum + arc strike
    if (turningOn) {
      const hum = ctx.createOscillator();
      hum.type = 'triangle';
      hum.frequency.setValueAtTime(100, now + 0.03);
      hum.frequency.linearRampToValueAtTime(118, now + 1.0);
      const humFilter = ctx.createBiquadFilter();
      humFilter.type = 'lowpass';
      humFilter.frequency.value = 320;
      const humGain = ctx.createGain();
      humGain.gain.setValueAtTime(0.001, now + 0.03);
      humGain.gain.linearRampToValueAtTime(0.11, now + 0.14);
      humGain.gain.exponentialRampToValueAtTime(0.001, now + 1.15);
      hum.connect(humFilter);
      humFilter.connect(humGain);
      humGain.connect(this.sfxBus);
      hum.start(now + 0.03);
      hum.stop(now + 1.2);

      const strike = ctx.createBufferSource();
      strike.buffer = this.whiteBuf;
      const strikeFilter = ctx.createBiquadFilter();
      strikeFilter.type = 'bandpass';
      strikeFilter.frequency.value = 3400;
      strikeFilter.Q.value = 3.5;
      const strikeGain = ctx.createGain();
      strikeGain.gain.setValueAtTime(0.001, now + 0.05);
      strikeGain.gain.linearRampToValueAtTime(0.07, now + 0.09);
      strikeGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      strike.connect(strikeFilter);
      strikeFilter.connect(strikeGain);
      strikeGain.connect(this.sfxBus);
      strike.start(now + 0.05, Math.random() * 1.5, 0.35);
    }
  }

  /** Splash sound when dropping head buoy or cinching purse-seine ring. */
  public playNetSplash(kind: 'deploy' | 'close'): void {
    if (!this.ctx || !this.sfxBus || !this.pinkBuf || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = kind === 'deploy' ? 0.52 : 0.72;

    const splash = ctx.createBufferSource();
    splash.buffer = this.pinkBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(kind === 'deploy' ? 920 : 620, now);
    lp.frequency.exponentialRampToValueAtTime(240, now + dur);
    lp.Q.value = 0.9;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(kind === 'deploy' ? 0.34 : 0.28, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    splash.connect(lp);
    lp.connect(g);
    g.connect(this.sfxBus);
    splash.start(now, Math.random() * 2.0, dur + 0.05);

    if (kind === 'deploy') {
      // Heavy buoy water *TÕM* plop
      const plop = ctx.createOscillator();
      plop.type = 'sine';
      plop.frequency.setValueAtTime(175, now);
      plop.frequency.exponentialRampToValueAtTime(68, now + 0.18);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(0.26, now);
      pg.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      plop.connect(pg);
      pg.connect(this.sfxBus);
      plop.start(now);
      plop.stop(now + 0.22);
    }
  }

  /** Pleasant warm nautical bell chime on haul completion. */
  public playHaulComplete(hadFish: boolean): void {
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;
    if (hadFish) {
      this.playSoftBellNotes([523.25, 659.25, 783.99], 0.095, 0.14);
    } else {
      this.playSoftBellNotes([293.66, 246.94], 0.11, 0.09);
    }
  }

  /** Authentic marine VHF radio squelch static burst ("kshhh-tạch") for SAR-37 messages. */
  public playVhfSquelch(): void {
    if (
      this.vhfCooldown > 0 ||
      !this.ctx ||
      !this.sfxBus ||
      !this.whiteBuf ||
      this.ctx.state !== 'running'
    ) {
      return;
    }
    this.vhfCooldown = 0.6;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const stat = ctx.createBufferSource();
    stat.buffer = this.whiteBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2150;
    bp.Q.value = 3.2;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.015);
    g.gain.setValueAtTime(0.15, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    stat.connect(bp);
    bp.connect(g);
    g.connect(this.sfxBus);
    stat.start(now, Math.random() * 1.8, 0.22);

    // Short classic VHF roger-beep pip
    const pip = ctx.createOscillator();
    pip.type = 'sine';
    pip.frequency.value = 1120;
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.001, now + 0.12);
    pg.gain.linearRampToValueAtTime(0.06, now + 0.13);
    pg.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    pip.connect(pg);
    pg.connect(this.sfxBus);
    pip.start(now + 0.12);
    pip.stop(now + 0.22);
  }

  /** Clean, tactile Port Market / Supply / Repair / Upgrade feedback SFX. */
  public playPortAction(kind: 'sell' | 'fuel' | 'ice' | 'repair' | 'upgrade'): void {
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    if (kind === 'sell') {
      this.playSoftBellNotes([587.33, 739.99, 880.0], 0.075, 0.13);
    } else if (kind === 'upgrade') {
      // Crisp mechanical shipyard ratchet double-clank followed by celebratory rising bell fanfare
      if (this.whiteBuf) {
        for (let i = 0; i < 2; i++) {
          const t = now + i * 0.085;
          const clank = ctx.createBufferSource();
          clank.buffer = this.whiteBuf;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1750 + i * 520;
          bp.Q.value = 3.2;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.001, t);
          g.gain.linearRampToValueAtTime(0.24, t + 0.008);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
          clank.connect(bp);
          bp.connect(g);
          g.connect(this.sfxBus);
          clank.start(t, Math.random() * 1.2, 0.07);
        }
      }
      const notes = [392.0, 523.25, 659.25, 783.99];
      notes.forEach((f, idx) => {
        const t = now + 0.14 + idx * 0.075;
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = f;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.17, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
        osc.connect(g);
        g.connect(this.sfxBus!);
        osc.start(t);
        osc.stop(t + 0.38);
      });
    } else if (kind === 'fuel' && this.pinkBuf) {
      // Smooth liquid diesel gurgle fill
      const src = ctx.createBufferSource();
      src.buffer = this.pinkBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(320, now);
      bp.frequency.exponentialRampToValueAtTime(760, now + 0.36);
      bp.Q.value = 3.0;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.22, now + 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.sfxBus);
      src.start(now, Math.random() * 2.0, 0.45);
    } else if (kind === 'ice' && this.whiteBuf) {
      // Crisp crushed-ice shovel clatter
      for (let i = 0; i < 3; i++) {
        const t = now + i * 0.065;
        const src = ctx.createBufferSource();
        src.buffer = this.whiteBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.frequency.value = 2600 + i * 450;
        hp.Q.value = 2.5;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.14, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
        src.connect(hp);
        hp.connect(g);
        g.connect(this.sfxBus);
        src.start(t, Math.random() * 1.5, 0.07);
      }
    } else if (kind === 'repair') {
      // Two warm timber-mallet repair taps
      for (let i = 0; i < 2; i++) {
        const t = now + i * 0.14;
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(210 - i * 18, t);
        osc.frequency.exponentialRampToValueAtTime(82, t + 0.09);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.24, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
        osc.connect(g);
        g.connect(this.sfxBus);
        osc.start(t);
        osc.stop(t + 0.11);
      }
    }
  }

  /** Ultra-soft, subtle marine Sonar ping when a nearby school (< 90m) is scanned. */
  private playSonarPing(proximity01: number): void {
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const gainLevel = 0.032 + THREE.MathUtils.clamp(proximity01, 0, 1) * 0.032;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1280, now);
    osc.frequency.exponentialRampToValueAtTime(1255, now + 0.24);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0005, now);
    g.gain.linearRampToValueAtTime(gainLevel, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0005, now + 0.26);

    osc.connect(g);
    g.connect(this.sfxBus);
    if (this.reverbNode) g.connect(this.reverbNode);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  private playSoftBellNotes(freqs: number[], stepSec: number, peakGain: number): void {
    if (!this.ctx || !this.sfxBus) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    freqs.forEach((f, idx) => {
      const t = now + idx * stepSec;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(peakGain, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(g);
      g.connect(this.sfxBus!);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('touchend', this.handleUnlockGesture, true);
    window.removeEventListener('click', this.handleUnlockGesture, true);
    window.removeEventListener('keydown', this.handleUnlockGesture, true);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    if (this.silentHtmlAudio) {
      try {
        this.silentHtmlAudio.pause();
        this.silentHtmlAudio.src = '';
      } catch {
        // Ignore cleanup errors
      }
      this.silentHtmlAudio = null;
    }

    for (const id of this.pendingThunderTimers) {
      window.clearTimeout(id);
    }
    this.pendingThunderTimers.length = 0;

    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
