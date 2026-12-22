import * as THREE from 'three';
import type { WeatherStateId, WeatherTelemetry } from '../../types/environment';
import type { SkyLightingState } from './SkySystem';

interface WeatherPreset {
  label: string;
  waveIntensity: number;
  overcast: number;
  fogMult: number;
  rainDensity: number;
  windX: number;
  windZ: number;
  /** Gentle lateral wind drift applied to boat in open ocean (m/s^2 equivalent) */
  boatDriftX: number;
  boatDriftZ: number;
}

export const WEATHER_PRESETS: Record<WeatherStateId, WeatherPreset> = {
  CALM: {
    label: 'Biển êm',
    waveIntensity: 0.55,
    overcast: 0.0,
    fogMult: 0.85,
    rainDensity: 0.0,
    windX: 0.9,
    windZ: 0.5,
    boatDriftX: 0.0,
    boatDriftZ: 0.0,
  },
  BREEZY: {
    label: 'Gió vừa',
    waveIntensity: 1.0,
    overcast: 0.12,
    fogMult: 1.0,
    rainDensity: 0.0,
    windX: 2.2,
    windZ: 1.4,
    boatDriftX: 0.0,
    boatDriftZ: 0.0,
  },
  RAIN: {
    label: 'Mưa rào',
    waveIntensity: 1.35,
    overcast: 0.68,
    fogMult: 1.85,
    rainDensity: 0.55,
    windX: 5.5,
    windZ: 3.4,
    boatDriftX: 0.16,
    boatDriftZ: 0.1,
  },
  STORM: {
    label: 'Giông bão',
    waveIntensity: 1.8,
    overcast: 0.94,
    fogMult: 2.65,
    rainDensity: 1.0,
    windX: 11.2,
    windZ: 6.8,
    boatDriftX: 0.52,
    boatDriftZ: 0.32,
  },
};

const NATURAL_TRANSITION_SEC = 17.0;
const DEV_PRESET_TRANSITION_SEC = 3.2;
const STORM_FORECAST_LEAD_SEC = 45.0;

// 1-Draw-Call 3D Rain Volume (620 desktop / 350 mobile slanted streaks wrapping around camera)
const DESKTOP_RAIN_COUNT = 620;
const MOBILE_RAIN_COUNT = 350;
const RAIN_BOX_W = 40;
const RAIN_BOX_H = 22;
const RAIN_BOX_D = 40;
const RAIN_FALL_SPEED = 24.0;

// 1-Draw-Call 3D Branching Lightning Bolt (up to 84 segments: triple-strand thick core + jagged forks)
const MAX_BOLT_SEGMENTS = 84;

export interface LightningStrikeEvent {
  /** Strike strength [0.6..1.0] (Close strikes >= 0.85 trigger camera shake + whip crack) */
  intensity: number;
  /** Acoustic arrival delay in seconds (0.08..0.30s close, 0.35..0.65s mid) */
  delaySec: number;
  isClose: boolean;
}

export interface WeatherStepOutput {
  waveIntensity: number;
  overcast: number;
  fogMult: number;
  rainDensity: number;
  lightningFlash: number;
  windDriftX: number;
  windDriftZ: number;
  isRainOrStorm: boolean;
}

export interface WeatherCallbacks {
  onWeatherAlert?: (severity: 'info' | 'warning' | 'danger', message: string) => void;
  onLightningStrike?: (strike: LightningStrikeEvent) => void;
}

function wrapMod(val: number, span: number): number {
  const m = val % span;
  return m < 0 ? m + span : m;
}

/**
 * Dynamic Offshore Weather System (Step 5A):
 *   - 4 smoothly interpolated weather states: CALM -> BREEZY -> RAIN -> STORM
 *   - Automatic 3–5 minute cycle with 45-second Tropical Storm Forecast warning
 *   - Procedural double-flash lightning modulated directly onto SkySystem (zero extra lights!)
 *   - Strictly 1 Draw Call 3D slanted rain LineSegments (hidden at 0 cost when dry)
 */
export class WeatherSystem {
  private readonly scene: THREE.Scene;
  private readonly callbacks: WeatherCallbacks;

  private currentState: WeatherStateId = 'BREEZY';
  private targetState: WeatherStateId = 'BREEZY';
  private pendingStormAfterForecast = false;
  private stormWarningSeconds = 0;
  private externalControl = false;
  private serverWarnNotified = false;

  private cycleTimer = 0;
  private nextCycleInterval = 210; // ~3.5 real minutes before first natural shift

  // Smooth interpolation state
  private transitionElapsed = NATURAL_TRANSITION_SEC;
  private transitionDuration = NATURAL_TRANSITION_SEC;
  private fromWave = WEATHER_PRESETS.BREEZY.waveIntensity;
  private fromOvercast = WEATHER_PRESETS.BREEZY.overcast;
  private fromFogMult = WEATHER_PRESETS.BREEZY.fogMult;
  private fromRain = WEATHER_PRESETS.BREEZY.rainDensity;
  private fromWindX = WEATHER_PRESETS.BREEZY.windX;
  private fromWindZ = WEATHER_PRESETS.BREEZY.windZ;
  private fromDriftX = WEATHER_PRESETS.BREEZY.boatDriftX;
  private fromDriftZ = WEATHER_PRESETS.BREEZY.boatDriftZ;

  // Live evaluated values
  private liveWave = WEATHER_PRESETS.BREEZY.waveIntensity;
  private liveOvercast = WEATHER_PRESETS.BREEZY.overcast;
  private liveFogMult = WEATHER_PRESETS.BREEZY.fogMult;
  private liveRain = WEATHER_PRESETS.BREEZY.rainDensity;
  private liveWindX = WEATHER_PRESETS.BREEZY.windX;
  private liveWindZ = WEATHER_PRESETS.BREEZY.windZ;
  private liveDriftX = WEATHER_PRESETS.BREEZY.boatDriftX;
  private liveDriftZ = WEATHER_PRESETS.BREEZY.boatDriftZ;

  // Lightning double-pulse oscillator + 1-Draw-Call 3D Branching Bolt (active during STORM)
  private lightningCooldown = 2.4;
  private lightningTimer = -1;
  private lightningFlash = 0;
  private activeStrikeIntensity = 0.85;
  private readonly boltGeo: THREE.BufferGeometry;
  private readonly boltPosAttr: THREE.BufferAttribute;
  private readonly boltMat: THREE.LineBasicMaterial;
  private readonly boltLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly camFwdScratch = new THREE.Vector3();

  // 1-Draw-Call 3D Rain LineSegments
  private readonly maxRainDrops: number;
  private readonly rainGeo: THREE.BufferGeometry;
  private readonly rainPosAttr: THREE.BufferAttribute;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly dropBaseX: Float32Array;
  private readonly dropBaseY: Float32Array;
  private readonly dropBaseZ: Float32Array;
  private readonly dropSpeedMul: Float32Array;
  private rainTimeAccum = 0;
  private readonly rainColorScratch = new THREE.Color();
  private readonly rainDayColor = new THREE.Color(0xcbd9e6);
  private readonly rainNightColor = new THREE.Color(0x526b84);
  private readonly rainFlashColor = new THREE.Color(0xf8fbff);

  private readonly output: WeatherStepOutput = {
    waveIntensity: 1.0,
    overcast: 0.12,
    fogMult: 1.0,
    rainDensity: 0,
    lightningFlash: 0,
    windDriftX: 0,
    windDriftZ: 0,
    isRainOrStorm: false,
  };

  constructor(scene: THREE.Scene, callbacks: WeatherCallbacks = {}, isMobile = false) {
    this.scene = scene;
    this.callbacks = callbacks;
    this.maxRainDrops = isMobile ? MOBILE_RAIN_COUNT : DESKTOP_RAIN_COUNT;

    this.dropBaseX = new Float32Array(this.maxRainDrops);
    this.dropBaseY = new Float32Array(this.maxRainDrops);
    this.dropBaseZ = new Float32Array(this.maxRainDrops);
    this.dropSpeedMul = new Float32Array(this.maxRainDrops);

    let seed = 40507;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let i = 0; i < this.maxRainDrops; i++) {
      this.dropBaseX[i] = rand() * RAIN_BOX_W;
      this.dropBaseY[i] = rand() * RAIN_BOX_H;
      this.dropBaseZ[i] = rand() * RAIN_BOX_D;
      this.dropSpeedMul[i] = 0.84 + rand() * 0.34;
    }

    const positions = new Float32Array(this.maxRainDrops * 2 * 3);
    this.rainGeo = new THREE.BufferGeometry();
    this.rainPosAttr = new THREE.BufferAttribute(positions, 3);
    this.rainPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.rainGeo.setAttribute('position', this.rainPosAttr);
    this.rainGeo.setDrawRange(0, 0);

    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xaec2d6,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    this.rainLines = new THREE.LineSegments(this.rainGeo, this.rainMat);
    this.rainLines.name = 'weather_rain_streaks';
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.rainLines.renderOrder = 5;
    this.scene.add(this.rainLines);

    // 1-Draw-Call 3D Branching Lightning Bolt (pre-allocated 48 segments)
    const boltPositions = new Float32Array(MAX_BOLT_SEGMENTS * 2 * 3);
    this.boltGeo = new THREE.BufferGeometry();
    this.boltPosAttr = new THREE.BufferAttribute(boltPositions, 3);
    this.boltPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.boltGeo.setAttribute('position', this.boltPosAttr);
    this.boltGeo.setDrawRange(0, 0);

    this.boltMat = new THREE.LineBasicMaterial({
      color: 0xe8f5ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.boltLines = new THREE.LineSegments(this.boltGeo, this.boltMat);
    this.boltLines.name = 'weather_lightning_bolt_3d';
    this.boltLines.frustumCulled = false;
    this.boltLines.visible = false;
    this.boltLines.renderOrder = 6;
    this.scene.add(this.boltLines);
  }

  /** Generates a jagged branching 3D lightning bolt in front of the camera down to the ocean. */
  private generateLightningBolt3D(camera: THREE.Camera, distance: number): void {
    camera.getWorldDirection(this.camFwdScratch);
    const baseYaw = Math.atan2(this.camFwdScratch.x, this.camFwdScratch.z);
    // Keep strike visibly within ±56 deg of camera view cone so player sees the sky tear open!
    const angle = baseYaw + (Math.random() - 0.5) * 1.95;

    const strikeX = camera.position.x + Math.sin(angle) * distance;
    const strikeZ = camera.position.z + Math.cos(angle) * distance;
    const topY = 124 + Math.random() * 24;
    const botY = -2.0;

    const posArr = this.boltPosAttr.array as Float32Array;
    let segIdx = 0;

    const pushSegment = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
    ) => {
      if (segIdx >= MAX_BOLT_SEGMENTS) return;
      const o = segIdx * 6;
      posArr[o] = x0;
      posArr[o + 1] = y0;
      posArr[o + 2] = z0;
      posArr[o + 3] = x1;
      posArr[o + 4] = y1;
      posArr[o + 5] = z1;
      segIdx++;
    };

    // Main jagged trunk (16 segments rendered as triple-strand core so it looks thick & glowing on phones!)
    const trunkSteps = 16;
    let prevX = strikeX + (Math.random() - 0.5) * 26;
    let prevY = topY;
    let prevZ = strikeZ + (Math.random() - 0.5) * 26;

    const sideOffX = Math.cos(angle) * 0.65;
    const sideOffZ = -Math.sin(angle) * 0.65;

    const trunkPoints: [number, number, number][] = [[prevX, prevY, prevZ]];
    for (let i = 1; i <= trunkSteps; i++) {
      const t = i / trunkSteps;
      const jitter = Math.sin(t * Math.PI) * (9.5 + distance * 0.045);
      const nx = THREE.MathUtils.lerp(trunkPoints[0][0], strikeX, t) + (Math.random() - 0.5) * jitter;
      const ny = THREE.MathUtils.lerp(topY, botY, t);
      const nz = THREE.MathUtils.lerp(trunkPoints[0][2], strikeZ, t) + (Math.random() - 0.5) * jitter;
      pushSegment(prevX, prevY, prevZ, nx, ny, nz);
      pushSegment(prevX + sideOffX, prevY, prevZ + sideOffZ, nx + sideOffX, ny, nz + sideOffZ);
      pushSegment(prevX - sideOffX, prevY, prevZ - sideOffZ, nx - sideOffX, ny, nz - sideOffZ);
      trunkPoints.push([nx, ny, nz]);
      prevX = nx;
      prevY = ny;
      prevZ = nz;
    }

    // 4 jagged side fork branches peeling off mid-sky
    const branchCount = 4;
    for (let b = 0; b < branchCount; b++) {
      const startNode = trunkPoints[3 + b * 2 + Math.floor(Math.random() * 2)];
      if (!startNode) continue;
      let bx = startNode[0];
      let by = startNode[1];
      let bz = startNode[2];
      const bAng = Math.random() * Math.PI * 2;
      const bSteps = 4 + (b % 2);
      for (let s = 0; s < bSteps; s++) {
        const stepOut = 5.5 + Math.random() * 6.5;
        const nx = bx + Math.cos(bAng) * stepOut + (Math.random() - 0.5) * 5.0;
        const ny = by - (8.5 + Math.random() * 7.0);
        const nz = bz + Math.sin(bAng) * stepOut + (Math.random() - 0.5) * 5.0;
        pushSegment(bx, by, bz, nx, ny, nz);
        bx = nx;
        by = ny;
        bz = nz;
      }
    }

    this.boltPosAttr.needsUpdate = true;
    this.boltGeo.setDrawRange(0, segIdx * 2);
    this.boltLines.visible = true;
  }

  /** Immediately triggers a dramatic close lightning bolt + thunder (used by Dev [⚡ Gọi sét] test button). */
  public triggerImmediateCloseStrike(camera: THREE.Camera): void {
    const strikeDist = 100 + Math.random() * 45;
    const intensity = 0.96;
    const delaySec = 0.14;
    this.activeStrikeIntensity = intensity;
    this.lightningTimer = 0;
    this.generateLightningBolt3D(camera, strikeDist);
    this.callbacks.onLightningStrike?.({ intensity, delaySec, isClose: true });
  }

  public getCurrentState(): WeatherStateId {
    return this.currentState;
  }

  public getTargetState(): WeatherStateId {
    return this.targetState;
  }

  /** Transitions to a specific weather state (used by Dev quick-test buttons or Save restore). */
  public setWeather(state: WeatherStateId, immediate = false): void {
    this.pendingStormAfterForecast = false;
    this.stormWarningSeconds = 0;
    this.cycleTimer = 0;
    this.nextCycleInterval = 190 + Math.random() * 110;

    if (immediate) {
      const p = WEATHER_PRESETS[state];
      this.currentState = state;
      this.targetState = state;
      this.transitionDuration = NATURAL_TRANSITION_SEC;
      this.transitionElapsed = NATURAL_TRANSITION_SEC;
      this.liveWave = p.waveIntensity;
      this.liveOvercast = p.overcast;
      this.liveFogMult = p.fogMult;
      this.liveRain = p.rainDensity;
      this.liveWindX = p.windX;
      this.liveWindZ = p.windZ;
      this.liveDriftX = p.boatDriftX;
      this.liveDriftZ = p.boatDriftZ;
      return;
    }

    if (state === 'STORM') {
      // Ensure the very first lightning + thunder arrives quickly once storm builds up
      this.lightningCooldown = Math.min(this.lightningCooldown, 2.2);
    }

    this.beginTransitionTo(state, DEV_PRESET_TRANSITION_SEC);
  }

  private beginTransitionTo(next: WeatherStateId, durationSec: number): void {
    this.fromWave = this.liveWave;
    this.fromOvercast = this.liveOvercast;
    this.fromFogMult = this.liveFogMult;
    this.fromRain = this.liveRain;
    this.fromWindX = this.liveWindX;
    this.fromWindZ = this.liveWindZ;
    this.fromDriftX = this.liveDriftX;
    this.fromDriftZ = this.liveDriftZ;

    this.targetState = next;
    this.transitionDuration = Math.max(0.5, durationSec);
    this.transitionElapsed = 0;
  }

  private pickNextNaturalWeather(tensionFactor = 0): WeatherStateId {
    // Weighted toward CALM & BREEZY near shore; far offshore or heavy fish hold nudges wind/rain tension up
    const t = THREE.MathUtils.clamp(tensionFactor, 0, 1);
    const roll = Math.random();
    const calmCutoff = Math.max(0.16, 0.32 - t * 0.14);
    const breezyCutoff = Math.max(0.46, 0.68 - t * 0.16);
    const rainCutoff = Math.max(0.76, 0.86 - t * 0.04);

    let candidate: WeatherStateId;
    if (roll < calmCutoff) candidate = 'CALM';
    else if (roll < breezyCutoff) candidate = 'BREEZY';
    else if (roll < rainCutoff) candidate = 'RAIN';
    else candidate = 'STORM';

    if (candidate === this.targetState) {
      candidate = this.targetState === 'BREEZY' ? (t > 0.45 ? 'RAIN' : 'CALM') : 'BREEZY';
    }
    return candidate;
  }

  /** Toggles Server-authoritative weather sync (disables local random cycle while Online). */
  public setExternalControl(enabled: boolean): void {
    this.externalControl = enabled;
    if (!enabled) {
      this.serverWarnNotified = false;
    }
  }

  /** Smoothly applies authoritative weather & 45s storm forecast countdown from Multiplayer Server. */
  public syncFromServer(weather: WeatherStateId, stormWarningSeconds: number): void {
    if (stormWarningSeconds > 0.5) {
      this.pendingStormAfterForecast = true;
      this.stormWarningSeconds = stormWarningSeconds;
      if (!this.serverWarnNotified) {
        this.serverWarnNotified = true;
        this.callbacks.onWeatherAlert?.(
          'warning',
          `⚠️ Đài khí tượng chung: Áp thấp nhiệt đới đang vào — Dự kiến có GIÔNG BÃO sau ${Math.round(stormWarningSeconds)}s!`,
        );
      }
    } else {
      this.pendingStormAfterForecast = false;
      this.stormWarningSeconds = 0;
      this.serverWarnNotified = false;
    }

    if (weather !== this.targetState) {
      if (weather === 'STORM') {
        this.lightningCooldown = Math.min(this.lightningCooldown, 2.2);
        this.callbacks.onWeatherAlert?.(
          'danger',
          '⛈️ Giông bão đã đổ bộ ngư trường! Sóng lớn & gió giật mạnh — Giảm ga hoặc vào Cảng cá Quỳnh Lập trú bão!',
        );
      } else if (weather === 'RAIN') {
        this.callbacks.onWeatherAlert?.(
          'info',
          '🌧️ Mây đen kéo tới — Biển bắt đầu có mưa rào (cá ngừ xuất hiện nhiều hơn!).',
        );
      } else if (this.targetState === 'STORM' || this.targetState === 'RAIN') {
        this.callbacks.onWeatherAlert?.(
          'info',
          `🌤️ Thời tiết đang chuyển dịu dần sang ${WEATHER_PRESETS[weather].label}.`,
        );
      }
      this.beginTransitionTo(weather, NATURAL_TRANSITION_SEC);
    }
  }

  public update(
    dt: number,
    camera: THREE.Camera,
    lighting: SkyLightingState,
    tensionFactor = 0,
  ): WeatherStepOutput {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    const safeTension = THREE.MathUtils.clamp(tensionFactor, 0, 1);

    if (this.externalControl) {
      // Smooth local countdown between 10 Hz server snapshots
      if (this.pendingStormAfterForecast && this.stormWarningSeconds > 0) {
        this.stormWarningSeconds = Math.max(0, this.stormWarningSeconds - clampedDt);
      }
    } else if (this.pendingStormAfterForecast) {
      // 1. Storm Forecast Lead-in Countdown (45s warning before STORM begins)
      this.stormWarningSeconds = Math.max(0, this.stormWarningSeconds - clampedDt);
      if (this.stormWarningSeconds <= 0) {
        this.pendingStormAfterForecast = false;
        this.beginTransitionTo('STORM', NATURAL_TRANSITION_SEC);
        this.callbacks.onWeatherAlert?.(
          'danger',
          '⛈️ Giông bão đã đổ bộ! Sóng lớn & gió giật mạnh — Giảm ga hoặc vào Cảng cá Quỳnh Lập trú bão!',
        );
      }
    } else {
      // 2. Natural 3–5 minute weather cycle progression (slightly brisker far offshore / full hold)
      this.cycleTimer += clampedDt * (1 + safeTension * 0.35);
      if (this.cycleTimer >= this.nextCycleInterval) {
        this.cycleTimer = 0;
        this.nextCycleInterval = 185 + Math.random() * 115;
        const next = this.pickNextNaturalWeather(safeTension);
        if (next === 'STORM' && this.currentState !== 'STORM') {
          this.pendingStormAfterForecast = true;
          this.stormWarningSeconds = STORM_FORECAST_LEAD_SEC;
          this.callbacks.onWeatherAlert?.(
            'warning',
            '⚠️ Đài khí tượng: Áp thấp nhiệt đới đang vào — Dự kiến có GIÔNG BÃO sau 45s!',
          );
        } else {
          this.beginTransitionTo(next, NATURAL_TRANSITION_SEC);
          if (next === 'RAIN') {
            this.callbacks.onWeatherAlert?.(
              'info',
              '🌧️ Mây đen kéo tới — Biển bắt đầu có mưa rào (cá ngừ xuất hiện nhiều hơn!).',
            );
          } else if (this.currentState === 'STORM' || this.currentState === 'RAIN') {
            this.callbacks.onWeatherAlert?.(
              'info',
              `🌤️ Thời tiết đang chuyển dịu dần sang ${WEATHER_PRESETS[next].label}.`,
            );
          }
        }
      }
    }

    // 3. Smooth Cubic Interpolation between weather states
    if (this.transitionElapsed < this.transitionDuration) {
      this.transitionElapsed = Math.min(this.transitionDuration, this.transitionElapsed + clampedDt);
      const rawT = this.transitionElapsed / this.transitionDuration;
      const t = rawT * rawT * (3 - 2 * rawT);
      const dst = WEATHER_PRESETS[this.targetState];

      this.liveWave = THREE.MathUtils.lerp(this.fromWave, dst.waveIntensity, t);
      this.liveOvercast = THREE.MathUtils.lerp(this.fromOvercast, dst.overcast, t);
      this.liveFogMult = THREE.MathUtils.lerp(this.fromFogMult, dst.fogMult, t);
      this.liveRain = THREE.MathUtils.lerp(this.fromRain, dst.rainDensity, t);
      this.liveWindX = THREE.MathUtils.lerp(this.fromWindX, dst.windX, t);
      this.liveWindZ = THREE.MathUtils.lerp(this.fromWindZ, dst.windZ, t);
      this.liveDriftX = THREE.MathUtils.lerp(this.fromDriftX, dst.boatDriftX, t);
      this.liveDriftZ = THREE.MathUtils.lerp(this.fromDriftZ, dst.boatDriftZ, t);

      if (rawT >= 0.55) {
        this.currentState = this.targetState;
      }
    } else {
      this.currentState = this.targetState;
    }

    // 4. Procedural Lightning Multi-Strobe + 3D Branching Bolt (animates for both STORM & Dev test strike)
    this.lightningFlash = 0;
    if (this.lightningTimer >= 0) {
      this.lightningTimer += clampedDt;
      const lt = this.lightningTimer;
      let pulse = 0;
      if (this.activeStrikeIntensity >= 0.85) {
        // Dramatic 3-pulse close-strike strobe over 0.38s (silhouettes the boat starkly against lit storm ocean!)
        if (lt < 0.045) pulse = lt / 0.045;
        else if (lt < 0.085) pulse = 0.25;
        else if (lt < 0.145) pulse = 1.0;
        else if (lt < 0.19) pulse = 0.2;
        else if (lt < 0.255) pulse = 0.88;
        else if (lt < 0.42) pulse = Math.max(0, 0.88 * (1 - (lt - 0.255) / 0.165));
        else {
          this.lightningTimer = -1;
          this.boltLines.visible = false;
          this.lightningCooldown = 4.6 + Math.random() * 6.2;
        }
      } else {
        // Mid-distance double flash
        if (lt < 0.045) pulse = lt / 0.045;
        else if (lt < 0.1) pulse = 0.22;
        else if (lt < 0.165) pulse = 0.95;
        else if (lt < 0.34) pulse = Math.max(0, 0.95 * (1 - (lt - 0.165) / 0.175));
        else {
          this.lightningTimer = -1;
          this.boltLines.visible = false;
          this.lightningCooldown = 4.6 + Math.random() * 6.2;
        }
      }
      this.lightningFlash = pulse * this.activeStrikeIntensity;
      if (this.boltLines.visible) {
        const boltAlpha = lt < 0.32 ? Math.min(1, pulse * 1.25) : 0;
        this.boltMat.opacity = boltAlpha;
        if (boltAlpha <= 0.01) this.boltLines.visible = false;
      }
    } else if (this.liveRain > 0.72) {
      this.lightningCooldown -= clampedDt;
      if (this.lightningCooldown <= 0) {
        // 60% Close Strike (0.08–0.30s delay, 90–155m) | 40% Mid Strike (0.35–0.65s delay, 160–260m)
        const isClose = Math.random() < 0.6;
        const strikeDist = isClose ? 90 + Math.random() * 65 : 160 + Math.random() * 100;
        const intensity = isClose ? 0.86 + Math.random() * 0.14 : 0.6 + Math.random() * 0.22;
        const delaySec = isClose ? 0.08 + Math.random() * 0.22 : 0.35 + Math.random() * 0.3;

        this.activeStrikeIntensity = intensity;
        this.lightningTimer = 0;
        this.generateLightningBolt3D(camera, strikeDist);
        this.callbacks.onLightningStrike?.({ intensity, delaySec, isClose });
      }
    } else {
      this.lightningCooldown = Math.min(this.lightningCooldown, 2.0);
    }

    // 5. Update 1-Draw-Call 3D Slanted Rain Streaks (hidden completely when dry -> 0 cost)
    if (this.liveRain > 0.015) {
      this.rainLines.visible = true;
      this.rainTimeAccum += clampedDt;
      const activeDrops = Math.min(
        this.maxRainDrops,
        Math.max(40, Math.round(this.maxRainDrops * this.liveRain)),
      );
      const posArr = this.rainPosAttr.array as Float32Array;

      const camX = camera.position.x;
      const camY = camera.position.y;
      const camZ = camera.position.z;
      const originX = camX - RAIN_BOX_W * 0.5;
      const originY = camY - RAIN_BOX_H * 0.35;
      const originZ = camZ - RAIN_BOX_D * 0.5;

      const streakScale = 0.042 + 0.02 * this.liveRain;
      const windX = this.liveWindX;
      const windZ = this.liveWindZ;

      for (let i = 0; i < activeDrops; i++) {
        const spd = this.dropSpeedMul[i];
        const fallDist = this.rainTimeAccum * RAIN_FALL_SPEED * spd;
        const driftX = this.rainTimeAccum * windX * 0.45 * spd;
        const driftZ = this.rainTimeAccum * windZ * 0.45 * spd;

        const wx = originX + wrapMod(this.dropBaseX[i] + driftX - originX, RAIN_BOX_W);
        const wy = originY + wrapMod(this.dropBaseY[i] - fallDist - originY, RAIN_BOX_H);
        const wz = originZ + wrapMod(this.dropBaseZ[i] + driftZ - originZ, RAIN_BOX_D);

        const idx = i * 6;
        posArr[idx] = wx;
        posArr[idx + 1] = wy;
        posArr[idx + 2] = wz;

        posArr[idx + 3] = wx - windX * streakScale;
        posArr[idx + 4] = wy + RAIN_FALL_SPEED * streakScale * spd;
        posArr[idx + 5] = wz - windZ * streakScale;
      }

      this.rainPosAttr.needsUpdate = true;
      this.rainGeo.setDrawRange(0, activeDrops * 2);

      this.rainColorScratch
        .copy(this.rainNightColor)
        .lerp(this.rainDayColor, lighting.dayFactor)
        .lerp(this.rainFlashColor, this.lightningFlash * 0.85);
      this.rainMat.color.copy(this.rainColorScratch);
      this.rainMat.opacity =
        THREE.MathUtils.clamp(this.liveRain * 0.42 + this.lightningFlash * 0.25, 0, 0.72);
    } else {
      this.rainLines.visible = false;
    }

    this.output.waveIntensity = this.liveWave;
    this.output.overcast = this.liveOvercast;
    this.output.fogMult = this.liveFogMult;
    this.output.rainDensity = this.liveRain;
    this.output.lightningFlash = this.lightningFlash;
    this.output.windDriftX = this.liveDriftX;
    this.output.windDriftZ = this.liveDriftZ;
    this.output.isRainOrStorm = this.liveRain > 0.25;
    return this.output;
  }

  public getTelemetry(): WeatherTelemetry {
    return {
      current: this.currentState,
      target: this.targetState,
      label: WEATHER_PRESETS[this.currentState].label,
      waveIntensity: this.liveWave,
      overcast: this.liveOvercast,
      rainDensity: this.liveRain,
      stormWarningSeconds: Math.ceil(this.stormWarningSeconds),
    };
  }

  public dispose(): void {
    this.scene.remove(this.rainLines);
    this.rainGeo.dispose();
    this.rainMat.dispose();

    this.scene.remove(this.boltLines);
    this.boltGeo.dispose();
    this.boltMat.dispose();
  }
}
