import type { GerstnerWaveConfig, WaveSample } from '../../types/environment';

export const GRAVITY = 9.80665;
export const TWO_PI = Math.PI * 2;
export const MAX_Q_PER_WAVE = 0.22;
export const STEEPNESS_GAIN = 2.2;
export const GERSTNER_WAVE_COUNT = 4;

/** Sheltered harbor basin wave-calming zone (synchronized 100% with OceanSystem.ts Vertex Shader) */
export const HARBOR_CALM_CENTER_X = -12.0;
export const HARBOR_CALM_CENTER_Z = 124.0;
export const HARBOR_CALM_INNER_R = 46.0;
export const HARBOR_CALM_OUTER_R = 96.0;
export const HARBOR_CALM_MIN_FACTOR = 0.28;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Returns local wave amplitude multiplier in [0.28, 1.0].
 * Dampens swells smoothly inside the breakwater-sheltered Lạch Quèn harbor basin.
 */
export function getHarborCalmFactor(x: number, z: number): number {
  const d = Math.hypot(x - HARBOR_CALM_CENTER_X, z - HARBOR_CALM_CENTER_Z);
  const t = smoothstep(HARBOR_CALM_INNER_R, HARBOR_CALM_OUTER_R, d);
  return HARBOR_CALM_MIN_FACTOR + (1.0 - HARBOR_CALM_MIN_FACTOR) * t;
}

function normalizeDir(x: number, z: number): { directionX: number; directionZ: number } {
  const len = Math.hypot(x, z) || 1;
  return { directionX: x / len, directionZ: z / len };
}

/**
 * 4-layer Gerstner ocean wave spectrum tuned for the 2000m / 256-segment grid (cellSize = 7.8125m).
 * All wavelengths stay above Nyquist (> 2.2 * cellSize) to prevent vertex aliasing, while
 * smaller capillary ripples are handled by the 2 scrolling detail normal layers in OceanSystem.
 */
export const GERSTNER_WAVES: readonly GerstnerWaveConfig[] = [
  {
    // Primary long offshore swell (Northeast monsoon swell)
    ...normalizeDir(0.86, 0.51),
    wavelength: 74.0,
    steepness: 0.72,
    amplitude: 0.74,
    speedScale: 1.0,
  },
  {
    // Secondary cross swell
    ...normalizeDir(0.42, -0.91),
    wavelength: 44.0,
    steepness: 0.64,
    amplitude: 0.44,
    speedScale: 1.05,
  },
  {
    // Medium wind wave
    ...normalizeDir(0.95, -0.31),
    wavelength: 27.0,
    steepness: 0.58,
    amplitude: 0.24,
    speedScale: 1.12,
  },
  {
    // Shorter surface chop (18.0m / 7.8125m = 2.30x cellSize)
    ...normalizeDir(-0.55, 0.84),
    wavelength: 18.0,
    steepness: 0.5,
    amplitude: 0.14,
    speedScale: 1.16,
  },
];

interface EvaluatedGerstner {
  dx: number;
  dy: number;
  dz: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  crestFactor: number;
}

/**
 * Computes only the horizontal Gerstner displacement (dx, dz) at undisturbed grid coordinates (gx, gz).
 * Used inside the 3-step fixed-point inversion loop to avoid redundant derivative math.
 */
function evaluateHorizontalDisplacement(
  gx: number,
  gz: number,
  time: number,
  intensity: number,
): { dx: number; dz: number } {
  let dx = 0;
  let dz = 0;

  for (let i = 0; i < GERSTNER_WAVES.length; i++) {
    const w = GERSTNER_WAVES[i];
    const k = TWO_PI / w.wavelength;
    const omega = Math.sqrt(GRAVITY * k) * w.speedScale;
    const amp = w.amplitude * intensity;

    const q = Math.min(w.steepness * k * amp * STEEPNESS_GAIN, MAX_Q_PER_WAVE);
    const horizontalAmp = q / k;

    const phase = k * (w.directionX * gx + w.directionZ * gz) - omega * time;
    const cosP = Math.cos(phase);

    dx += w.directionX * horizontalAmp * cosP;
    dz += w.directionZ * horizontalAmp * cosP;
  }

  return { dx, dz };
}

/**
 * Evaluates full Gerstner displacement and analytical normal directly at undisturbed coordinates (gx, gz).
 * Mirrors the exact GLSL vertex shader math in `OceanSystem.ts`.
 */
export function evaluateGerstnerAtGrid(
  gx: number,
  gz: number,
  time: number,
  waveIntensity = 1.0,
): EvaluatedGerstner {
  const intensity = Math.max(0.0, waveIntensity);

  let dx = 0;
  let dy = 0;
  let dz = 0;

  // Partial derivatives dP/dx (tangent) and dP/dz (binormal)
  let tx = 1;
  let ty = 0;
  let tz = 0;

  let bx = 0;
  let by = 0;
  let bz = 1;

  let jacobianCompression = 0;

  for (let i = 0; i < GERSTNER_WAVES.length; i++) {
    const w = GERSTNER_WAVES[i];
    const k = TWO_PI / w.wavelength;
    const omega = Math.sqrt(GRAVITY * k) * w.speedScale;
    const amp = w.amplitude * intensity;

    // Clamped dimensionless steepness q = k * H ensures sum(q_i) <= 0.88 < 1.0 (no loops)
    const q = Math.min(w.steepness * k * amp * STEEPNESS_GAIN, MAX_Q_PER_WAVE);
    const horizontalAmp = q / k;

    const phase = k * (w.directionX * gx + w.directionZ * gz) - omega * time;
    const cosP = Math.cos(phase);
    const sinP = Math.sin(phase);

    dx += w.directionX * horizontalAmp * cosP;
    dy += amp * sinP;
    dz += w.directionZ * horizontalAmp * cosP;

    const ka = k * amp;
    const dxx = w.directionX * w.directionX;
    const dzz = w.directionZ * w.directionZ;
    const dxz = w.directionX * w.directionZ;

    // dP/dx
    tx -= dxx * q * sinP;
    ty += w.directionX * ka * cosP;
    tz -= dxz * q * sinP;

    // dP/dz
    bx -= dxz * q * sinP;
    by += w.directionZ * ka * cosP;
    bz -= dzz * q * sinP;

    jacobianCompression += q * sinP;
  }

  // Right-handed Y-up normal: normalize(binormal x tangent)
  let nx = by * tz - bz * ty;
  let ny = bz * tx - bx * tz;
  let nz = bx * ty - by * tx;

  const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
  nx *= invLen;
  ny *= invLen;
  nz *= invLen;

  const crestFactor = Math.max(0, Math.min(1, (jacobianCompression - 0.18) / 0.55));

  return { dx, dy, dz, normalX: nx, normalY: ny, normalZ: nz, crestFactor };
}

/**
 * Returns exact wave elevation and unit surface normal at world coordinates (worldX, worldZ).
 * Performs 3 fixed-point iterations to invert Gerstner horizontal displacement (dx, dz):
 *   estX = worldX, estZ = worldZ
 *   3x: (dx, dz) = disp(estX, estZ); estX = worldX - dx; estZ = worldZ - dz
 * before sampling final Y and normal at (estX, estZ), preventing phase drift vs GPU ocean.
 */
export function getWaveHeightAndNormal(
  worldX: number,
  worldZ: number,
  time: number,
  waveIntensity = 1.0,
): WaveSample {
  const intensity = Math.max(0.0, waveIntensity) * getHarborCalmFactor(worldX, worldZ);
  let estX = worldX;
  let estZ = worldZ;

  for (let iter = 0; iter < 3; iter++) {
    const { dx, dz } = evaluateHorizontalDisplacement(estX, estZ, time, intensity);
    estX = worldX - dx;
    estZ = worldZ - dz;
  }

  const finalSample = evaluateGerstnerAtGrid(estX, estZ, time, intensity);
  return {
    height: finalSample.dy,
    displacementX: finalSample.dx,
    displacementZ: finalSample.dz,
    normalX: finalSample.normalX,
    normalY: finalSample.normalY,
    normalZ: finalSample.normalZ,
    crestFactor: finalSample.crestFactor,
  };
}
