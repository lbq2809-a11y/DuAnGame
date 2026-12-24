import * as THREE from 'three';
import type {
  FishSpeciesId,
  SonarBuoyBlip,
  SonarGoldenBlip,
  SonarSchoolBlip,
  SonarSnapshot,
  UpgradeLevel,
} from '../../types/environment';
import { SeagullFlockVisual } from '../effects/SeagullFlockVisual';
import { PORT_DOCKING_ZONE, PORT_EXCLUSION_ZONE } from '../environment/PortSystem';
import type { SkyLightingState } from '../environment/SkySystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

export interface FishSpeciesSpec {
  id: FishSpeciesId;
  name: string;
  /** Approximate market price tier for Stage 3 economy */
  valueTier: number;
  /** Average catch weight in kg per unit of school count */
  kgPerCount: number;
  minCount: number;
  maxCount: number;
  baseRadius: number;
  cruiseSpeed: number;
  bodyScale: number;
  colorHex: number;
}

export const FISH_SPECIES: Record<FishSpeciesId, FishSpeciesSpec> = {
  ca_com: {
    id: 'ca_com',
    name: 'Cá cơm',
    valueTier: 1,
    kgPerCount: 1.45,
    minCount: 160,
    maxCount: 280,
    baseRadius: 11.5,
    cruiseSpeed: 1.35,
    bodyScale: 0.62,
    colorHex: 0xf0f8ff, // Bright silvery anchovy (~1.4x larger & brighter)
  },
  ca_nuc: {
    id: 'ca_nuc',
    name: 'Cá nục',
    valueTier: 2,
    kgPerCount: 1.9,
    minCount: 110,
    maxCount: 195,
    baseRadius: 13.0,
    cruiseSpeed: 1.75,
    bodyScale: 0.8,
    colorHex: 0xc2e4ff, // Bright metallic silver-blue mackerel scad
  },
  ca_trich: {
    id: 'ca_trich',
    name: 'Cá trích',
    valueTier: 2,
    kgPerCount: 1.65,
    minCount: 120,
    maxCount: 210,
    baseRadius: 12.0,
    cruiseSpeed: 1.9,
    bodyScale: 0.72,
    colorHex: 0xd9fafa, // Iridescent bright cyan-silver herring
  },
  ca_ngu: {
    id: 'ca_ngu',
    name: 'Cá ngừ con',
    valueTier: 4,
    kgPerCount: 4.4,
    minCount: 45,
    maxCount: 90,
    baseRadius: 10.0,
    cruiseSpeed: 2.35,
    bodyScale: 1.08,
    colorHex: 0x99ccff, // Sleek cobalt-silver pelagic bonito / baby tuna
  },
};

const SPECIES_WEIGHTED_POOL: readonly FishSpeciesId[] = [
  'ca_com',
  'ca_com',
  'ca_com',
  'ca_nuc',
  'ca_nuc',
  'ca_nuc',
  'ca_trich',
  'ca_trich',
  'ca_ngu',
];

export interface FishSchool {
  id: string;
  species: FishSpeciesSpec;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Depth below local wave surface in meters (negative = underwater, e.g. -6.0m -> -0.8m) */
  depth: number;
  targetDepth: number;
  /** Effective horizontal radius of the school (tightens when gathered under lights) */
  radius: number;
  count: number;
  /** Gathering progress [0..1] under night fishing lights */
  attractionLevel: number;
  /** Remaining spook timer in seconds when frightened by fast engine noise */
  spookTimer: number;
  wanderAngle: number;
  wanderChangeTimer: number;
  orbitDir: 1 | -1;
  /** Highlighted near-channel starter school for quick first-2-minutes catch */
  isStarterTarget?: boolean;
  /** Deep offshore high-value pelagic school unlocked exclusively by Radar Sonar Lv 5 */
  isDeepOffshore?: boolean;
  /** Timed Golden Fish School event (1.8x sale value, 3D circling seagulls, high trophy record rate) */
  isGoldenSchool?: boolean;
  goldenRemainingSec?: number;
}

export interface GoldenSchoolSpawnEvent {
  speciesId: FishSpeciesId;
  speciesName: string;
  x: number;
  z: number;
  bearingLabel: string;
  distanceFromPort: number;
  durationSec: number;
}

export interface FishSystemUpdateInput {
  dt: number;
  elapsedSeconds: number;
  timeOfDayHours: number;
  waveIntensity: number;
  boatX: number;
  boatZ: number;
  boatYaw: number;
  boatSpeedKnots: number;
  boatThrottle: number;
  lightPos: THREE.Vector3;
  lightPower: number;
  lightAttractionRadius: number;
  /** Gathering speed multiplier from High-Pressure Light upgrades (1.0 -> 1.8) */
  lightGatherSpeedMult?: number;
  /** Current Radar Sonar tier (1..5): Lv 5 tracks & activates deep offshore schools */
  sonarLevel?: UpgradeLevel;
  /** Fixed Floating Light Buoy (Phao Đèn Giữ Cá) holding fish in place while boat circles */
  lightBuoy: { active: boolean; x: number; z: number } | null;
  /** Whether the boat is currently deploying a purse-seine net */
  isDeployingNet: boolean;
  /** Shrinking haul ring info so trapped fish visibly boil and thrash inside the net during HAULING */
  haulRing: { active: boolean; cx: number; cz: number; radius: number; trappedKg: number } | null;
  /** Risk-reward weather flag: RAIN/STORM masks engine sound & raises high-value tuna spawns */
  isRainOrStorm?: boolean;
  lighting: SkyLightingState;
}

export interface FishPolygonCatchResult {
  totalCount: number;
  totalKg: number;
  bySpecies: Record<FishSpeciesId, number>;
  bySpeciesKg: Record<FishSpeciesId, number>;
  goldenBySpeciesKg: Record<FishSpeciesId, number>;
  goldenTotalKg: number;
  schoolIds: string[];
}

const SCHOOL_COUNT = 9;
const DEEP_OFFSHORE_SCHOOL_COUNT = 3;
const DEEP_OFFSHORE_MIN_PORT_DIST = 250;
const GOLDEN_FIRST_SPAWN_MIN_SEC = 55;
const GOLDEN_FIRST_SPAWN_MAX_SEC = 80;
const GOLDEN_RESPAWN_MIN_SEC = 180; // 3 minutes
const GOLDEN_RESPAWN_MAX_SEC = 240; // 4 minutes
const GOLDEN_DURATION_SEC = 150; // 2.5 minutes
const RESPAWN_DISTANCE = 600;
const VISIBLE_FISH_RANGE = 140;
const MAX_FISH_INSTANCES = 320;
const SURFACE_RIPPLE_COUNT = 135;
const SONAR_MAX_RANGE = 200;

const LIGHT_PULL_RANGE = 85;
const LIGHT_BUOY_HOLD_RANGE = 65;
const NORMAL_SPOOK_RANGE = 35;
const NORMAL_SPOOK_SPEED_KNOTS = 7.5; // 1/3 & 2/3 cruise (~4-6.5kt) no longer spooks fish; only FULL speed
const DEPLOY_RAM_RANGE = 12;
const DEPLOY_RAM_SPEED_KNOTS = 8.0;
const LIGHT_GATHER_MAX_SPEED_KNOTS = 3.2;

/**
 * Extended smooth night-fishing light window: 17:30 dusk through 06:30 early dawn.
 * Gently feathers at edges (17:00-18:00 and 05:45-06:45) so dawn never abruptly scares fish away.
 */
function computeFishingLightTimeFactor(timeOfDayHours: number): number {
  const h = ((timeOfDayHours % 24) + 24) % 24;
  if (h >= 18.0 || h <= 5.75) return 1.0;
  if (h >= 17.0 && h < 18.0) {
    return THREE.MathUtils.smoothstep(h, 17.0, 18.0);
  }
  if (h > 5.75 && h <= 6.75) {
    return 1.0 - THREE.MathUtils.smoothstep(h, 5.75, 6.75);
  }
  return 0.0;
}

const RIPPLE_VERTEX = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;
  attribute float aPhase;

  uniform float uPixelRatio;
  varying float vAlpha;
  varying float vPhase;

  void main() {
    vAlpha = aAlpha;
    vPhase = aPhase;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * 290.0 * uPixelRatio) / dist, 3.0, 44.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const RIPPLE_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uRippleColor;
  varying float vAlpha;
  varying float vPhase;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r = length(p);
    if (r > 0.5) discard;

    // Animated expanding dual concentric water rings + brief initial splash burst (not static dots)
    float ring1R = 0.08 + vPhase * 0.39;
    float ring2R = max(0.04, ring1R - 0.14);
    float ring1 = exp(-pow((r - ring1R) / 0.036, 2.0)) * (1.0 - vPhase * 0.72);
    float ring2 = exp(-pow((r - ring2R) / 0.032, 2.0)) * smoothstep(0.12, 0.35, vPhase) * (1.0 - vPhase) * 0.65;
    float splashSpark = exp(-pow(r / 0.085, 2.0)) * pow(max(0.0, 1.0 - vPhase * 2.6), 2.0) * 1.1;

    float alpha = clamp((ring1 + ring2 + splashSpark) * vAlpha, 0.0, 0.92);
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(uRippleColor, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Builds a lightweight 16-triangle streamlined fish mesh facing local -Z. */
function createSleekFishGeometry(): THREE.BufferGeometry {
  // Tapered diamond-spindle body + forked tail fin
  const verts = new Float32Array([
    // Nose (0)
    0.0, 0.0, -0.58,
    // Dorsal mid-front (1)
    0.0, 0.14, -0.1,
    // Belly mid-front (2)
    0.0, -0.11, -0.1,
    // Right flank (3)
    0.1, 0.01, -0.08,
    // Left flank (4)
    -0.1, 0.01, -0.08,
    // Tail peduncle narrow waist (5)
    0.0, 0.0, 0.36,
    // Tail upper fork tip (6)
    0.0, 0.17, 0.62,
    // Tail lower fork tip (7)
    0.0, -0.16, 0.62,
    // Tail center notch (8)
    0.0, 0.0, 0.48,
  ]);

  const indices = [
    // Front nose pyramid (4 tris)
    0, 3, 1,
    0, 1, 4,
    0, 4, 2,
    0, 2, 3,
    // Rear tapered body to peduncle (4 tris)
    1, 3, 5,
    4, 1, 5,
    2, 4, 5,
    3, 2, 5,
    // Forked vertical tail fin (double-sided 4 tris)
    5, 6, 8,
    5, 8, 6,
    5, 8, 7,
    5, 7, 8,
  ];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Standard 2D ray-casting point-in-polygon test on XZ plane (used by Step 3C purse-seine netting). */
function pointInPolygonXZ(
  px: number,
  pz: number,
  polygon: readonly { x: number; z: number }[],
): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const zi = polygon[i].z;
    const xj = polygon[j].x;
    const zj = polygon[j].z;

    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const PIER_CENTER_X = 14.0;
const PIER_CENTER_Z = 121.0;
const PIER_EXCLUSION_RADIUS = 115.0; // Strictly keeps fish schools >= 115m away from Lạch Quèn pier

function isInsidePortExclusion(x: number, z: number): boolean {
  if (Math.hypot(x - PIER_CENTER_X, z - PIER_CENTER_Z) < PIER_EXCLUSION_RADIUS) {
    return true;
  }
  if (
    z > PORT_EXCLUSION_ZONE.minZ &&
    x > PORT_EXCLUSION_ZONE.minX &&
    x < PORT_EXCLUSION_ZONE.maxX
  ) {
    return true;
  }
  const d = Math.hypot(x - PORT_EXCLUSION_ZONE.centerX, z - PORT_EXCLUSION_ZONE.centerZ);
  return d < PORT_EXCLUSION_ZONE.minSpawnDistance;
}

function clampSpawnOutsidePort(x: number, z: number): { x: number; z: number } {
  if (!isInsidePortExclusion(x, z)) return { x, z };
  // Push safely northward out into open offshore fishing grounds (-Z)
  return { x, z: Math.min(-65, -Math.abs(z) - 45) };
}

/**
 * AI Fish School & 3D Visualization System (strictly 2 draw calls total):
 *   1. 1 InstancedMesh (up to 320 sleek silvery swimming fish for schools within 140m).
 *   2. 1 Points mesh (135 surface "cá nổi tăm" dimples over shallow/surfacing schools).
 * Exposes clean query APIs (`getSchools`, `getNearestSchoolInfo`, `getFishInPolygon`) for Step 3C.
 */
export class FishSystem {
  private readonly scene: THREE.Scene;
  private readonly schools: FishSchool[] = [];
  private schoolSeq = 0;

  // Draw Call 1: 320 InstancedMesh fish
  private readonly fishGeo: THREE.BufferGeometry;
  private readonly fishMat: THREE.MeshStandardMaterial;
  private readonly fishInstancedMesh: THREE.InstancedMesh;

  // Draw Call 2: 135 Surface surfacing dimples / "cá nổi tăm"
  private readonly rippleGeo: THREE.BufferGeometry;
  private readonly rippleMat: THREE.ShaderMaterial;
  private readonly ripplePoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly ripplePosAttr: THREE.BufferAttribute;
  private readonly rippleAlphaAttr: THREE.BufferAttribute;
  private readonly rippleSizeAttr: THREE.BufferAttribute;
  private readonly ripplePhaseAttr: THREE.BufferAttribute;

  // Scratch math objects (zero per-frame GC allocations)
  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly dummyScale = new THREE.Vector3();
  private readonly scratchColor = new THREE.Color();
  private readonly whiteTarget = new THREE.Color(0xeef8ff);

  // Per-slot deterministic random seeds for organic schooling offsets
  private readonly slotSeeds: Float32Array;
  private engineSpookWarningActive = false;

  // Golden Fish School timed event + 1-InstancedMesh 3D Seagull Flock
  private readonly seagullFlock: SeagullFlockVisual;
  private goldenSpawnTimer =
    GOLDEN_FIRST_SPAWN_MIN_SEC +
    Math.random() * (GOLDEN_FIRST_SPAWN_MAX_SEC - GOLDEN_FIRST_SPAWN_MIN_SEC);
  private onGoldenSchoolSpawned?: (info: GoldenSchoolSpawnEvent) => void;
  private onGoldenSchoolExpired?: () => void;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Precompute deterministic per-fish-instance seeds
    this.slotSeeds = new Float32Array(MAX_FISH_INSTANCES * 4);
    let s = 314159;
    const rand = (): number => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0xffffffff;
    };
    for (let i = 0; i < this.slotSeeds.length; i++) {
      this.slotSeeds[i] = rand();
    }

    // Spawn 9 initial normal schools + 3 deep offshore high-value schools (revealed at Sonar Lv 5)
    for (let i = 0; i < SCHOOL_COUNT; i++) {
      const nearBias = i < 2;
      const dist = nearBias ? 68 + i * 38 : 140 + Math.random() * 290;
      const angle = nearBias
        ? -Math.PI * 0.5 + (i === 0 ? -0.45 : 0.55)
        : (i / SCHOOL_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      this.schools.push(this.createSchoolAt(x, z));
    }
    for (let d = 0; d < DEEP_OFFSHORE_SCHOOL_COUNT; d++) {
      this.schools.push(this.createDeepOffshoreSchool(0, 0, -Math.PI * 0.5 + (d - 1) * 0.55));
    }
    this.ensureStarterSchoolNearChannel();

    // --- Draw Call 1: InstancedMesh Fish ---
    this.fishGeo = createSleekFishGeometry();
    this.fishMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.72,
      envMapIntensity: 0.9,
      emissive: 0x163847,
      emissiveIntensity: 0.35,
    });
    this.fishInstancedMesh = new THREE.InstancedMesh(
      this.fishGeo,
      this.fishMat,
      MAX_FISH_INSTANCES,
    );
    this.fishInstancedMesh.name = 'fish_schools_instanced';
    this.fishInstancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.fishInstancedMesh.frustumCulled = false;
    this.fishInstancedMesh.count = 0;
    this.scene.add(this.fishInstancedMesh);

    // Initialize instanceColor buffer so setColorAt never reallocates mid-flight
    for (let i = 0; i < MAX_FISH_INSTANCES; i++) {
      this.fishInstancedMesh.setColorAt(i, this.whiteTarget);
    }

    // --- Draw Call 2: Surface Ripples ("cá nổi tăm") ---
    const rPos = new Float32Array(SURFACE_RIPPLE_COUNT * 3);
    const rAlpha = new Float32Array(SURFACE_RIPPLE_COUNT);
    const rSize = new Float32Array(SURFACE_RIPPLE_COUNT).fill(0.95);
    const rPhase = new Float32Array(SURFACE_RIPPLE_COUNT);

    this.rippleGeo = new THREE.BufferGeometry();
    this.ripplePosAttr = new THREE.BufferAttribute(rPos, 3);
    this.ripplePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.rippleAlphaAttr = new THREE.BufferAttribute(rAlpha, 1);
    this.rippleAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.rippleSizeAttr = new THREE.BufferAttribute(rSize, 1);
    this.rippleSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.ripplePhaseAttr = new THREE.BufferAttribute(rPhase, 1);
    this.ripplePhaseAttr.setUsage(THREE.DynamicDrawUsage);

    this.rippleGeo.setAttribute('position', this.ripplePosAttr);
    this.rippleGeo.setAttribute('aAlpha', this.rippleAlphaAttr);
    this.rippleGeo.setAttribute('aSize', this.rippleSizeAttr);
    this.rippleGeo.setAttribute('aPhase', this.ripplePhaseAttr);

    this.rippleMat = new THREE.ShaderMaterial({
      vertexShader: RIPPLE_VERTEX,
      fragmentShader: RIPPLE_FRAGMENT,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
        uRippleColor: { value: new THREE.Color(0xcff0f5) },
      },
      transparent: true,
      depthWrite: false,
    });

    this.ripplePoints = new THREE.Points(this.rippleGeo, this.rippleMat);
    this.ripplePoints.name = 'fish_surface_ripples';
    this.ripplePoints.frustumCulled = false;
    this.ripplePoints.renderOrder = 3;
    this.scene.add(this.ripplePoints);

    // --- 3D Seagull Flock (strictly 1 InstancedMesh, 0 PointLights, castShadow = false) ---
    this.seagullFlock = new SeagullFlockVisual(this.scene);
  }

  public setGoldenEventCallbacks(callbacks: {
    onSpawned?: (info: GoldenSchoolSpawnEvent) => void;
    onExpired?: () => void;
  }): void {
    this.onGoldenSchoolSpawned = callbacks.onSpawned;
    this.onGoldenSchoolExpired = callbacks.onExpired;
  }

  private getActiveGoldenSchool(): FishSchool | null {
    for (let i = 0; i < this.schools.length; i++) {
      if (this.schools[i].isGoldenSchool) return this.schools[i];
    }
    return null;
  }

  private removeActiveGoldenSchool(expiredNaturally: boolean): void {
    for (let i = this.schools.length - 1; i >= 0; i--) {
      if (this.schools[i].isGoldenSchool) {
        this.schools.splice(i, 1);
      }
    }
    this.seagullFlock.setActive(false);
    this.goldenSpawnTimer =
      GOLDEN_RESPAWN_MIN_SEC + Math.random() * (GOLDEN_RESPAWN_MAX_SEC - GOLDEN_RESPAWN_MIN_SEC);
    if (expiredNaturally) {
      this.onGoldenSchoolExpired?.();
    }
  }

  private spawnGoldenSchool(boatX: number, boatZ: number, isWindyOrStorm: boolean): void {
    if (this.getActiveGoldenSchool()) return;

    // Place in offshore waters (or slightly farther out in windy/stormy areas for risk-reward)
    const angle = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.45;
    const dist = (isWindyOrStorm ? 195 : 225) + Math.random() * 145;
    let rawX = boatX * 0.45 + Math.cos(angle) * dist;
    let rawZ = Math.min(-145, Math.min(boatZ, 0) + Math.sin(angle) * dist);
    const portDist = Math.hypot(
      rawX - PORT_DOCKING_ZONE.centerX,
      rawZ - PORT_DOCKING_ZONE.centerZ,
    );
    if (portDist < 220 || isInsidePortExclusion(rawX, rawZ)) {
      rawX = (Math.random() - 0.5) * 260;
      rawZ = -205 - Math.random() * 140;
    }
    const safePos = clampSpawnOutsidePort(rawX, rawZ);

    // Rare high-value pelagic species (72% Cá ngừ con, 28% Cá nục)
    const spId: FishSpeciesId = Math.random() < 0.72 ? 'ca_ngu' : 'ca_nuc';
    const species = FISH_SPECIES[spId];
    const count = spId === 'ca_ngu' ? Math.round(74 + Math.random() * 40) : Math.round(160 + Math.random() * 65);
    const wanderAngle = Math.random() * Math.PI * 2;

    const golden: FishSchool = {
      id: `golden_school_${++this.schoolSeq}`,
      species,
      x: safePos.x,
      z: safePos.z,
      vx: Math.cos(wanderAngle) * species.cruiseSpeed * 0.72,
      vz: Math.sin(wanderAngle) * species.cruiseSpeed * 0.72,
      depth: -1.85,
      targetDepth: -1.65,
      radius: species.baseRadius * 1.15,
      count,
      attractionLevel: 0.42,
      spookTimer: 0,
      wanderAngle,
      wanderChangeTimer: 6 + Math.random() * 5,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      isStarterTarget: false,
      isDeepOffshore: false,
      isGoldenSchool: true,
      goldenRemainingSec: GOLDEN_DURATION_SEC,
    };

    this.schools.push(golden);
    this.seagullFlock.setActive(true);

    const dxP = safePos.x - PORT_DOCKING_ZONE.centerX;
    const dzP = safePos.z - PORT_DOCKING_ZONE.centerZ;
    const distanceFromPort = Math.round(Math.hypot(dxP, dzP));
    let bearingLabel = 'Bắc ngoài khơi';
    if (dxP > 75 && dzP < -60) bearingLabel = 'Đông Bắc ngoài khơi';
    else if (dxP < -75 && dzP < -60) bearingLabel = 'Tây Bắc ngoài khơi';
    else if (dxP > 85) bearingLabel = 'hướng Đông ngoài khơi';
    else if (dxP < -85) bearingLabel = 'hướng Tây ngoài khơi';

    this.onGoldenSchoolSpawned?.({
      speciesId: spId,
      speciesName: species.name,
      x: safePos.x,
      z: safePos.z,
      bearingLabel,
      distanceFromPort,
      durationSec: GOLDEN_DURATION_SEC,
    });
  }

  private createSchoolAt(rawX: number, rawZ: number, boostHighValue = false): FishSchool {
    const safePos = clampSpawnOutsidePort(rawX, rawZ);
    const x = safePos.x;
    const z = safePos.z;
    // During RAIN/STORM, reward daring offshore fishermen with higher Cá ngừ con (tuna) odds!
    const speciesId: FishSpeciesId =
      boostHighValue && Math.random() < 0.34
        ? 'ca_ngu'
        : SPECIES_WEIGHTED_POOL[Math.floor(Math.random() * SPECIES_WEIGHTED_POOL.length)];
    const species = FISH_SPECIES[speciesId];
    const count = Math.round(
      species.minCount + Math.random() * (species.maxCount - species.minCount),
    );
    const wanderAngle = Math.random() * Math.PI * 2;
    const baseDepth = -(2.4 + Math.random() * 4.2); // -2.4m to -6.6m

    return {
      id: `school_${++this.schoolSeq}`,
      species,
      x,
      z,
      vx: Math.cos(wanderAngle) * species.cruiseSpeed,
      vz: Math.sin(wanderAngle) * species.cruiseSpeed,
      depth: baseDepth,
      targetDepth: baseDepth,
      radius: species.baseRadius,
      count,
      attractionLevel: 0,
      spookTimer: 0,
      wanderAngle,
      wanderChangeTimer: 4 + Math.random() * 6,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      isStarterTarget: false,
      isDeepOffshore: false,
    };
  }

  /**
   * Creates a rich deep-water offshore high-value school (Cá ngừ con) patrolling far from harbor.
   * Only detected by Radar Sonar Lv 5 and rises to netting depth once tracked with night lights.
   */
  private createDeepOffshoreSchool(refX: number, refZ: number, preferredAngle?: number): FishSchool {
    const angle = preferredAngle ?? -Math.PI * 0.5 + (Math.random() - 0.5) * 1.45;
    const dist = 250 + Math.random() * 210;
    let rawX = refX + Math.cos(angle) * dist;
    let rawZ = Math.min(-155, refZ + Math.sin(angle) * dist);
    const portDist = Math.hypot(
      rawX - PORT_DOCKING_ZONE.centerX,
      rawZ - PORT_DOCKING_ZONE.centerZ,
    );
    if (portDist < DEEP_OFFSHORE_MIN_PORT_DIST || isInsidePortExclusion(rawX, rawZ)) {
      rawZ = -210 - Math.random() * 170;
      rawX = (Math.random() - 0.5) * 320;
    }
    const safePos = clampSpawnOutsidePort(rawX, rawZ);
    const species = FISH_SPECIES.ca_ngu;
    const count = Math.round(78 + Math.random() * 52); // Rich 78..130 pelagic tuna school
    const wanderAngle = Math.random() * Math.PI * 2;
    const deepBase = -(10.2 + Math.random() * 2.8); // -10.2m..-13.0m deep pelagic layer

    return {
      id: `deep_school_${++this.schoolSeq}`,
      species,
      x: safePos.x,
      z: safePos.z,
      vx: Math.cos(wanderAngle) * species.cruiseSpeed * 0.9,
      vz: Math.sin(wanderAngle) * species.cruiseSpeed * 0.9,
      depth: deepBase,
      targetDepth: deepBase,
      radius: species.baseRadius * 1.12,
      count,
      attractionLevel: 0,
      spookTimer: 0,
      wanderAngle,
      wanderChangeTimer: 5 + Math.random() * 7,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      isStarterTarget: false,
      isDeepOffshore: true,
    };
  }

  /**
   * Guarantees at least 1 abundant, shallow easy-to-catch school (Cá cơm / Cá nục) sits right
   * outside Lạch Quèn channel (155m–240m from Port Docking Zone) with a gentle Sonar pulse so
   * new players or empty-hold departures always land their first catch within 2 minutes.
   */
  public ensureStarterSchoolNearChannel(): void {
    let existingIdx = -1;
    let bestPortDist = Infinity;

    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      if (sc.isDeepOffshore || sc.isGoldenSchool) continue;
      sc.isStarterTarget = false;
      const isEasySpecies = sc.species.id === 'ca_com' || sc.species.id === 'ca_nuc';
      if (!isEasySpecies || sc.count < 95) continue;
      const distFromPort = Math.hypot(
        sc.x - PORT_DOCKING_ZONE.centerX,
        sc.z - PORT_DOCKING_ZONE.centerZ,
      );
      if (distFromPort >= 150 && distFromPort <= 250 && !isInsidePortExclusion(sc.x, sc.z)) {
        if (distFromPort < bestPortDist) {
          bestPortDist = distFromPort;
          existingIdx = i;
        }
      }
    }

    if (existingIdx >= 0) {
      const target = this.schools[existingIdx];
      target.isStarterTarget = true;
      target.depth = Math.max(target.depth, -1.7);
      target.targetDepth = -1.5;
      target.attractionLevel = Math.max(target.attractionLevel, 0.28);
      return;
    }

    // Replace the farthest normal school from channel exit with a rich shallow starter school
    let replaceIdx = 0;
    let maxDist = -1;
    for (let i = 0; i < this.schools.length; i++) {
      if (this.schools[i].isDeepOffshore || this.schools[i].isGoldenSchool) continue;
      const d = Math.hypot(
        this.schools[i].x - PORT_DOCKING_ZONE.centerX,
        this.schools[i].z - PORT_DOCKING_ZONE.centerZ,
      );
      if (d > maxDist) {
        maxDist = d;
        replaceIdx = i;
      }
    }

    const chosenId: FishSpeciesId = Math.random() < 0.55 ? 'ca_com' : 'ca_nuc';
    const species = FISH_SPECIES[chosenId];
    const x = (Math.random() - 0.5) * 72; // [-36..+36] right along channel fairway
    const z = -(55 + Math.random() * 58); // [-55..-113] -> ~173m..232m north of Port Docking Zone
    const safePos = clampSpawnOutsidePort(x, z);
    const wanderAngle = Math.random() * Math.PI * 2;

    this.schools[replaceIdx] = {
      id: `school_${++this.schoolSeq}`,
      species,
      x: safePos.x,
      z: safePos.z,
      vx: Math.cos(wanderAngle) * species.cruiseSpeed * 0.65,
      vz: Math.sin(wanderAngle) * species.cruiseSpeed * 0.65,
      depth: -1.65,
      targetDepth: -1.5,
      radius: species.baseRadius * 0.92,
      count: Math.round(species.maxCount * 0.88),
      attractionLevel: 0.3,
      spookTimer: 0,
      wanderAngle,
      wanderChangeTimer: 7,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      isStarterTarget: true,
    };
  }

  /** Clears the pulsing starter beacon once the captain already has fish in the hold. */
  public clearStarterTargetHighlight(): void {
    for (let i = 0; i < this.schools.length; i++) {
      this.schools[i].isStarterTarget = false;
    }
  }

  /** Picks a real live fish school to report over NPC VHF radio chatter. */
  public getRandomActiveSchoolReport(): {
    speciesName: string;
    bearingLabel: string;
    distanceFromPort: number;
    x: number;
    z: number;
  } | null {
    const surfaceSchools = this.schools.filter((s) => !s.isDeepOffshore);
    if (surfaceSchools.length === 0) return null;
    const candidates = surfaceSchools.filter((s) => s.count >= 60);
    const list = candidates.length > 0 ? candidates : surfaceSchools;
    const sc = list[Math.floor(Math.random() * list.length)];
    const dx = sc.x - PORT_DOCKING_ZONE.centerX;
    const dz = sc.z - PORT_DOCKING_ZONE.centerZ;
    const dist = Math.round(Math.hypot(dx, dz));

    // -Z is North, +X is East
    let bearingLabel = 'Bắc cửa lạch';
    if (dx > 65 && dz < -50) bearingLabel = 'Đông Bắc ngoài khơi';
    else if (dx < -65 && dz < -50) bearingLabel = 'Tây Bắc ngoài khơi';
    else if (dx > 75) bearingLabel = 'hướng Đông cửa lạch';
    else if (dx < -75) bearingLabel = 'hướng Tây cửa lạch';

    return {
      speciesName: sc.species.name,
      bearingLabel,
      distanceFromPort: dist,
      x: sc.x,
      z: sc.z,
    };
  }

  /** Finds the closest active live fish school relative to `(fromX, fromZ)` for accurate VHF replies. */
  public getNearestActiveSchoolReport(
    fromX: number,
    fromZ: number,
  ): {
    speciesName: string;
    distanceMeters: number;
    directionLabel: string;
    x: number;
    z: number;
  } | null {
    const surfaceSchools = this.schools.filter((s) => !s.isDeepOffshore);
    if (surfaceSchools.length === 0) return null;
    const candidates = surfaceSchools.filter((s) => s.count >= 45);
    const list = candidates.length > 0 ? candidates : surfaceSchools;

    let best = list[0];
    let bestDistSq = Infinity;
    for (let i = 0; i < list.length; i++) {
      const sc = list[i];
      const dx = sc.x - fromX;
      const dz = sc.z - fromZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = sc;
      }
    }

    const dx = best.x - fromX;
    const dz = best.z - fromZ;
    const distanceMeters = Math.round(Math.hypot(dx, dz));
    const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
    const dirs = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
    const directionLabel = dirs[Math.round(deg / 45) % 8];

    return {
      speciesName: best.species.name,
      distanceMeters,
      directionLabel,
      x: best.x,
      z: best.z,
    };
  }

  public onResize(pixelRatio: number): void {
    this.rippleMat.uniforms.uPixelRatio.value = Math.min(pixelRatio, 1.5);
  }

  public update(input: FishSystemUpdateInput): void {
    const dt = Math.min(Math.max(input.dt, 0), 0.05);
    const {
      elapsedSeconds,
      timeOfDayHours,
      waveIntensity,
      boatX,
      boatZ,
      boatYaw,
      boatSpeedKnots,
      boatThrottle,
      lightPos,
      lightPower,
      lightAttractionRadius,
      lightGatherSpeedMult = 1.0,
      sonarLevel = 1,
      lightBuoy,
      isDeployingNet,
      haulRing,
      isRainOrStorm = false,
      lighting,
    } = input;

    const deepOffshoreUnlocked = sonarLevel >= 5;

    const absKnots = Math.abs(boatSpeedKnots);
    // Rain & storm noise masks diesel engine rumble -> fish tolerate closer/faster boats!
    const effectiveSpookRange = isRainOrStorm ? 21 : NORMAL_SPOOK_RANGE;
    const effectiveSpookSpeed = isRainOrStorm ? 9.2 : NORMAL_SPOOK_SPEED_KNOTS;
    const isBoatFullThrottleLoud =
      absKnots > effectiveSpookSpeed || (!isRainOrStorm && Math.abs(boatThrottle) >= 0.95);
    const isBoatRammingSpeed = absKnots > DEPLOY_RAM_SPEED_KNOTS;

    // Extended twilight-to-dawn light effectiveness (17:30 -> 06:30 smooth feather)
    const lightTimeFactor = computeFishingLightTimeFactor(timeOfDayHours);
    const canAttractToBoatLight =
      lightTimeFactor > 0.12 && lightPower > 0.45 && absKnots < LIGHT_GATHER_MAX_SPEED_KNOTS;
    const hasActiveLightBuoy = Boolean(lightBuoy && lightBuoy.active);

    const boatFwdX = -Math.sin(boatYaw);
    const boatFwdZ = -Math.cos(boatYaw);

    this.engineSpookWarningActive = false;

    // -------------------------------------------------------------------------
    // 0. Golden Fish School Event Lifecycle (3–4 min interval, 2.5 min active duration)
    // -------------------------------------------------------------------------
    const activeGolden = this.getActiveGoldenSchool();
    if (activeGolden) {
      activeGolden.goldenRemainingSec = Math.max(0, (activeGolden.goldenRemainingSec ?? 0) - dt);
      if (activeGolden.goldenRemainingSec <= 0) {
        this.removeActiveGoldenSchool(true);
      }
    } else {
      this.goldenSpawnTimer -= dt;
      if (this.goldenSpawnTimer <= 0) {
        this.spawnGoldenSchool(boatX, boatZ, isRainOrStorm || waveIntensity >= 1.25);
      }
    }

    // -------------------------------------------------------------------------
    // 1. Update Fish School AI (Floating Light Buoy Hold, Spook Rules, Boat Light Gather, Wander)
    // -------------------------------------------------------------------------
    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      const dxBoat = sc.x - boatX;
      const dzBoat = sc.z - boatZ;
      const distToBoat = Math.hypot(dxBoat, dzBoat);

      if (distToBoat > RESPAWN_DISTANCE && !sc.isGoldenSchool) {
        const aheadAngle = Math.atan2(boatFwdZ, boatFwdX) + (Math.random() - 0.5) * 1.45;
        if (sc.isDeepOffshore) {
          this.schools[i] = this.createDeepOffshoreSchool(boatX, boatZ, aheadAngle);
        } else {
          const spawnDist = 220 + Math.random() * 230;
          this.schools[i] = this.createSchoolAt(
            boatX + Math.cos(aheadAngle) * spawnDist,
            boatZ + Math.sin(aheadAngle) * spawnDist,
            isRainOrStorm,
          );
        }
        continue;
      }

      if (sc.spookTimer > 0) {
        sc.spookTimer = Math.max(0, sc.spookTimer - dt);
      }

      // Deep offshore schools stay undisturbed in deep waters unless Radar Sonar Lv 5 is installed
      const canInteractWithSchool = !sc.isDeepOffshore || deepOffshoreUnlocked;
      const distToLightBuoy =
        canInteractWithSchool && hasActiveLightBuoy && lightBuoy
          ? Math.hypot(sc.x - lightBuoy.x, sc.z - lightBuoy.z)
          : Infinity;
      const heldByLightBuoy =
        canInteractWithSchool && hasActiveLightBuoy && distToLightBuoy < LIGHT_BUOY_HOLD_RANGE;

      // A. Spook rules:
      // - While deploying net around the Floating Light Buoy: fish are hypnotized & DO NOT spook
      //   when circling outside (> 12m), unless boat rams directly through center at > 8 knots.
      // - Normal cruising: only spook at > 7.5 knots (HẾT GA) within 35m (1/3 & 2/3 cruise is safe!).
      if (canInteractWithSchool && isDeployingNet && heldByLightBuoy) {
        if (distToBoat < DEPLOY_RAM_RANGE && isBoatRammingSpeed) {
          sc.spookTimer = 4.0;
          this.engineSpookWarningActive = true;
        }
      } else if (canInteractWithSchool && distToBoat < effectiveSpookRange && isBoatFullThrottleLoud) {
        sc.spookTimer = 4.5;
        this.engineSpookWarningActive = true;
      }

      let desiredVx = 0;
      let desiredVz = 0;

      if (sc.spookTimer > 0) {
        // Flee away from loud hull and dive deeper
        const invD = 1 / Math.max(distToBoat, 0.5);
        const fleeSpeed = sc.species.cruiseSpeed * 2.05;
        desiredVx = dxBoat * invD * fleeSpeed;
        desiredVz = dzBoat * invD * fleeSpeed;
        sc.targetDepth = sc.isDeepOffshore ? -12.5 : -7.2;
        sc.attractionLevel = Math.max(0, sc.attractionLevel - dt * 0.28);
      } else if (heldByLightBuoy && lightBuoy) {
        // B1. FLOATING LIGHT BUOY HOLD: keep fish circling tightly right around the stationary buoy!
        const toBuoyX = lightBuoy.x - sc.x;
        const toBuoyZ = lightBuoy.z - sc.z;
        const invB = 1 / Math.max(distToLightBuoy, 0.4);
        const radialX = toBuoyX * invB;
        const radialZ = toBuoyZ * invB;
        const tangX = -radialZ * sc.orbitDir;
        const tangZ = radialX * sc.orbitDir;

        const holdRadius = 4.5;
        const radialPull = THREE.MathUtils.clamp((distToLightBuoy - holdRadius) / 9.0, -0.5, 1.0);
        const holdSpeed = sc.species.cruiseSpeed * 1.1;

        desiredVx = (radialX * radialPull * 1.05 + tangX * 0.72) * holdSpeed;
        desiredVz = (radialZ * radialPull * 1.05 + tangZ * 0.72) * holdSpeed;

        // Sustain high attraction & keep school boiling right near the surface while player circles!
        const buoyGatherRate =
          (0.055 + 0.045 * Math.max(0.45, lightTimeFactor)) * lightGatherSpeedMult;
        sc.attractionLevel = Math.min(1.0, Math.max(sc.attractionLevel, 0.55) + buoyGatherRate * dt);
        sc.targetDepth = THREE.MathUtils.lerp(-1.4, -0.62, sc.attractionLevel);
      } else if (
        canInteractWithSchool &&
        canAttractToBoatLight &&
        distToBoat < Math.max(LIGHT_PULL_RANGE, lightAttractionRadius)
      ) {
        // B2. Boat Night Fishing-Light Gathering (stationary / slow boat draws nearby fish into light cone)
        const pullRange = Math.max(LIGHT_PULL_RANGE, lightAttractionRadius);
        const toLightX = lightPos.x - sc.x;
        const toLightZ = lightPos.z - sc.z;
        const distToLight = Math.hypot(toLightX, toLightZ);
        const preferredOrbitR = 11.5;

        const invL = 1 / Math.max(distToLight, 0.5);
        const radialX = toLightX * invL;
        const radialZ = toLightZ * invL;
        const tangX = -radialZ * sc.orbitDir;
        const tangZ = radialX * sc.orbitDir;

        const radialPull = THREE.MathUtils.clamp((distToLight - preferredOrbitR) / 14.0, -0.8, 1.0);
        const gatherSpeed =
          sc.species.cruiseSpeed * (1.15 + 0.35 * lightPower) * (0.85 + 0.15 * lightGatherSpeedMult);

        desiredVx = (radialX * radialPull * 0.95 + tangX * 0.85) * gatherSpeed;
        desiredVz = (radialZ * radialPull * 0.95 + tangZ * 0.85) * gatherSpeed;

        const proximityFactor = 1.0 - THREE.MathUtils.smoothstep(distToLight, 14, pullRange);
        const gatherRate =
          (0.048 + 0.055 * proximityFactor) * lightPower * lightTimeFactor * lightGatherSpeedMult;
        sc.attractionLevel = Math.min(1.0, sc.attractionLevel + gatherRate * dt);

        sc.targetDepth = THREE.MathUtils.lerp(-5.0, -0.72, Math.pow(sc.attractionLevel, 0.78));
      } else {
        // C. Natural meandering open-sea cruising (gradual calm decay, never an abrupt dawn cliff)
        sc.wanderChangeTimer -= dt;
        if (sc.wanderChangeTimer <= 0) {
          sc.wanderAngle += (Math.random() - 0.5) * 1.1;
          sc.wanderChangeTimer = 4.5 + Math.random() * 6.5;
        }
        desiredVx = Math.cos(sc.wanderAngle) * sc.species.cruiseSpeed;
        desiredVz = Math.sin(sc.wanderAngle) * sc.species.cruiseSpeed;

        sc.attractionLevel = Math.max(0, sc.attractionLevel - dt * 0.035);
        const naturalDepth = sc.isDeepOffshore ? -11.2 : -2.2 - sc.species.valueTier * 0.6;
        sc.targetDepth = THREE.MathUtils.lerp(naturalDepth, -1.0, sc.attractionLevel);
      }

      const steerLerp = 1 - Math.exp(-1.9 * dt);
      sc.vx += (desiredVx - sc.vx) * steerLerp;
      sc.vz += (desiredVz - sc.vz) * steerLerp;
      sc.x += sc.vx * dt;
      sc.z += sc.vz * dt;

      // Keep deep offshore schools strictly in deep offshore waters (>= 240m north of harbor)
      if (sc.isDeepOffshore) {
        const dPort = Math.hypot(
          sc.x - PORT_DOCKING_ZONE.centerX,
          sc.z - PORT_DOCKING_ZONE.centerZ,
        );
        if (dPort < DEEP_OFFSHORE_MIN_PORT_DIST || sc.z > -120) {
          sc.z -= 2.4 * dt;
          sc.vz = Math.min(sc.vz, -0.8);
          sc.wanderAngle = -Math.PI * 0.5 + (Math.random() - 0.5) * 0.9;
        }
      }

      // Gently steer wandering schools back offshore if they ever approach within 115m of Lạch Quèn pier
      if (isInsidePortExclusion(sc.x, sc.z)) {
        const outX = sc.x - PIER_CENTER_X;
        const outZ = sc.z - PIER_CENTER_Z;
        const outDist = Math.max(1, Math.hypot(outX, outZ));
        sc.x += (outX / outDist) * 2.5 * dt;
        sc.z += Math.min(-0.6, outZ / outDist) * 2.5 * dt;
        sc.wanderAngle = -Math.PI * 0.5 + (Math.random() - 0.5) * 0.8;
      }

      // Hard safety boundary: prevent schools from ever swimming into the port harbor or island rocks
      if (isInsidePortExclusion(sc.x, sc.z)) {
        const dxP = sc.x - PORT_EXCLUSION_ZONE.centerX;
        const dzP = sc.z - PORT_EXCLUSION_ZONE.centerZ;
        const distP = Math.hypot(dxP, dzP) || 1;
        sc.x += (dxP / distP) * 2.5 * dt;
        sc.z = Math.min(sc.z - 3.2 * dt, PORT_EXCLUSION_ZONE.minZ - 2);
        sc.vz = -Math.abs(sc.vz) - 0.8;
        sc.wanderAngle = -Math.PI * 0.5 + (Math.random() - 0.5) * 0.8;
      }

      sc.depth += (sc.targetDepth - sc.depth) * (1 - Math.exp(-0.95 * dt));

      const targetRadius = THREE.MathUtils.lerp(
        sc.species.baseRadius,
        sc.species.baseRadius * 0.48,
        sc.attractionLevel,
      );
      sc.radius += (targetRadius - sc.radius) * (1 - Math.exp(-1.2 * dt));
    }

    // -------------------------------------------------------------------------
    // 2. Render Nearby Fish Schools + Active Thrashing Haul Fish + 3D Seagulls Above Golden School
    // -------------------------------------------------------------------------
    const goldenNow = this.getActiveGoldenSchool();
    if (goldenNow) {
      this.seagullFlock.setActive(true);
      this.seagullFlock.update(elapsedSeconds, goldenNow.x, goldenNow.z, lighting);
    } else {
      this.seagullFlock.setActive(false);
    }

    this.updateVisualInstances(
      elapsedSeconds,
      waveIntensity,
      boatX,
      boatZ,
      lightPower,
      hasActiveLightBuoy,
      haulRing,
      lighting,
    );
  }

  private updateVisualInstances(
    elapsedSeconds: number,
    waveIntensity: number,
    boatX: number,
    boatZ: number,
    lightPower: number,
    hasActiveLightBuoy: boolean,
    haulRing: { active: boolean; cx: number; cz: number; radius: number; trappedKg: number } | null,
    lighting: SkyLightingState,
  ): void {
    const nearby: { school: FishSchool; dist: number }[] = [];
    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      const dist = Math.hypot(sc.x - boatX, sc.z - boatZ);
      if (dist < VISIBLE_FISH_RANGE) {
        nearby.push({ school: sc, dist });
      }
    }
    nearby.sort((a, b) => a.dist - b.dist);

    // Bright reflective silvery sheen visible day & night (boosted under boat/buoy lights)
    const activeGlow = Math.max(lightPower, hasActiveLightBuoy ? 0.9 : 0);
    this.fishMat.emissiveIntensity =
      0.28 + lighting.dayFactor * 0.25 + activeGlow * lighting.nightFactor * 0.92;

    let fishIdx = 0;
    let rippleIdx = 0;

    const rPos = this.ripplePosAttr.array as Float32Array;
    const rAlpha = this.rippleAlphaAttr.array as Float32Array;
    const rSize = this.rippleSizeAttr.array as Float32Array;
    const rPhase = this.ripplePhaseAttr.array as Float32Array;

    this.scratchColor
      .copy(lighting.skyHorizonColor)
      .lerp(this.whiteTarget, 0.72)
      .multiplyScalar(THREE.MathUtils.lerp(0.45 + activeGlow * 0.55, 0.95, lighting.dayFactor));
    (this.rippleMat.uniforms.uRippleColor.value as THREE.Color).copy(this.scratchColor);

    // A. During HAULING with trapped catch: render a dense thrashing knot of fish pulled inside the net ring!
    if (haulRing && haulRing.active && haulRing.trappedKg > 0) {
      const haulQuota = Math.min(92, Math.max(36, Math.round(haulRing.trappedKg * 0.28)));
      const ringR = Math.max(1.1, haulRing.radius * 0.78);
      this.scratchColor.setHex(0xe8f6ff);

      for (let h = 0; h < haulQuota && fishIdx < MAX_FISH_INSTANCES; h++) {
        const s0 = this.slotSeeds[fishIdx * 4];
        const s1 = this.slotSeeds[fishIdx * 4 + 1];
        const s2 = this.slotSeeds[fishIdx * 4 + 2];
        const s3 = this.slotSeeds[fishIdx * 4 + 3];

        const r = ringR * Math.sqrt(s0);
        const theta = s2 * Math.PI * 2 + elapsedSeconds * (2.6 + 2.4 * s1) * (h % 2 === 0 ? 1 : -1);
        const fx = haulRing.cx + Math.cos(theta) * r;
        const fz = haulRing.cz + Math.sin(theta) * r;
        const localWaveY = getWaveHeightAndNormal(fx, fz, elapsedSeconds, waveIntensity).height;

        // Energetic panicked leaping & thrashing right on the water surface!
        const jumpPhase = (elapsedSeconds * (1.8 + 1.2 * s1) + s2 * 9.0) % 1.0;
        const jumpArc = jumpPhase < 0.5 ? Math.sin((jumpPhase / 0.5) * Math.PI) : 0;
        const fy = localWaveY - 0.03 + jumpArc * (0.22 + 0.16 * s3);

        const swimYaw = theta + Math.PI * 0.5 + Math.sin(elapsedSeconds * 18 + h) * 0.45;
        const pitchArc = jumpPhase < 0.5 ? Math.cos((jumpPhase / 0.5) * Math.PI) * 0.65 : 0;
        const rollFlop = Math.sin(elapsedSeconds * 16 + h * 1.9) * 0.85;

        this.dummyPos.set(fx, fy, fz);
        this.dummyEuler.set(pitchArc, swimYaw, rollFlop, 'YXZ');
        this.dummyQuat.setFromEuler(this.dummyEuler);
        const scFactor = 0.72 + 0.36 * s3;
        this.dummyScale.set(scFactor, scFactor, scFactor);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

        this.fishInstancedMesh.setMatrixAt(fishIdx, this.dummyMatrix);
        this.fishInstancedMesh.setColorAt(fishIdx, this.scratchColor);
        fishIdx++;
      }
    }

    // B. Normal & light-gathered swimming schools
    for (let n = 0; n < nearby.length; n++) {
      const sc = nearby[n].school;
      const dist = nearby[n].dist;

      const proximityShare = 1.0 - THREE.MathUtils.smoothstep(dist, 20, VISIBLE_FISH_RANGE);
      const quota = Math.min(
        Math.round(30 + proximityShare * 76),
        MAX_FISH_INSTANCES - fishIdx,
      );

      const centerWaveY = getWaveHeightAndNormal(sc.x, sc.z, elapsedSeconds, waveIntensity).height;
      this.scratchColor.setHex(sc.isGoldenSchool ? 0xffe066 : sc.species.colorHex);

      for (let f = 0; f < quota && fishIdx < MAX_FISH_INSTANCES; f++) {
        const s0 = this.slotSeeds[fishIdx * 4];
        const s1 = this.slotSeeds[fishIdx * 4 + 1];
        const s2 = this.slotSeeds[fishIdx * 4 + 2];
        const s3 = this.slotSeeds[fishIdx * 4 + 3];

        const orbitR = sc.radius * (0.18 + 0.82 * Math.sqrt(s0));
        const angularSpeed =
          (0.48 + 0.42 * s1 + 0.5 * sc.attractionLevel) * sc.orbitDir * (1.15 - 0.35 * s0);
        const theta = s2 * Math.PI * 2 + elapsedSeconds * angularSpeed;

        const fx = sc.x + Math.cos(theta) * orbitR;
        const fz = sc.z + Math.sin(theta) * orbitR;

        // Visible bright silver-backed fish boiling at waveHeight - 0.05 .. +0.15 when gathered/shallow
        const surfaceZone = sc.attractionLevel > 0.42 || sc.depth > -2.3;
        const isSurfaceSkimmer = surfaceZone && (f % 4 !== 0 || sc.attractionLevel > 0.7);

        let fy: number;
        let pitchArc = 0;

        if (isSurfaceSkimmer) {
          const localWaveY = getWaveHeightAndNormal(fx, fz, elapsedSeconds, waveIntensity).height;
          const hopCycle = (elapsedSeconds * (1.05 + 0.6 * s1) + s2 * 7.3) % 1.0;
          const hopArc = hopCycle < 0.38 ? Math.sin((hopCycle / 0.38) * Math.PI) : 0;
          const baseSkinY = THREE.MathUtils.lerp(-0.05, 0.04, sc.attractionLevel);
          fy = localWaveY + baseSkinY + hopArc * (0.11 + 0.09 * sc.attractionLevel);
          pitchArc = hopCycle < 0.38 ? Math.cos((hopCycle / 0.38) * Math.PI) * 0.45 : 0;
        } else {
          const depthOffset = (s3 - 0.5) * THREE.MathUtils.lerp(2.2, 0.75, sc.attractionLevel);
          fy = Math.min(
            centerWaveY - 0.16,
            centerWaveY + sc.depth + depthOffset + Math.sin(elapsedSeconds * 2.4 + s2 * 12) * 0.14,
          );
        }

        const tangentAngle = theta + (sc.orbitDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        const swimYaw = Math.atan2(-Math.cos(tangentAngle), -Math.sin(tangentAngle));
        const tailWag = Math.sin(elapsedSeconds * (9.5 + 3.5 * s1) + fishIdx * 1.7) * 0.24;
        const rollGlint =
          Math.sin(elapsedSeconds * (4.5 + 2.5 * sc.attractionLevel) + fishIdx * 2.3) *
          (isSurfaceSkimmer ? 0.58 : 0.25);

        this.dummyPos.set(fx, fy, fz);
        this.dummyEuler.set(pitchArc, swimYaw + tailWag, rollGlint, 'YXZ');
        this.dummyQuat.setFromEuler(this.dummyEuler);
        const scFactor = sc.species.bodyScale * (0.88 + 0.36 * s3) * (isSurfaceSkimmer ? 1.12 : 1.0);
        this.dummyScale.set(scFactor, scFactor, scFactor);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

        this.fishInstancedMesh.setMatrixAt(fishIdx, this.dummyMatrix);
        this.fishInstancedMesh.setColorAt(fishIdx, this.scratchColor);
        fishIdx++;
      }

      // Animated expanding concentric surface ripples ("tăm cá" & splashes)
      const surfaceActivity = Math.max(
        THREE.MathUtils.smoothstep(sc.depth, -3.5, -0.9),
        sc.attractionLevel * 0.95,
      );
      if (surfaceActivity > 0.04 && rippleIdx < SURFACE_RIPPLE_COUNT) {
        const rippleQuota = Math.min(
          Math.round(10 + surfaceActivity * 30),
          SURFACE_RIPPLE_COUNT - rippleIdx,
        );

        for (let r = 0; r < rippleQuota && rippleIdx < SURFACE_RIPPLE_COUNT; r++) {
          const speed = 0.68 + (r % 5) * 0.12;
          const phase = (elapsedSeconds * speed + r * 0.37) % 1.0;
          const cycleIndex = Math.floor(elapsedSeconds * speed + r * 0.37);
          const seedAngle = (r * 2.39996 + cycleIndex * 1.73) % (Math.PI * 2);
          const seedDist = sc.radius * 0.95 * Math.sqrt((r * 0.6180339 + cycleIndex * 0.31) % 1);
          const rx = sc.x + Math.cos(seedAngle) * seedDist;
          const rz = sc.z + Math.sin(seedAngle) * seedDist;
          const ry = getWaveHeightAndNormal(rx, rz, elapsedSeconds, waveIntensity).height + 0.08;

          rPos[rippleIdx * 3] = rx;
          rPos[rippleIdx * 3 + 1] = ry;
          rPos[rippleIdx * 3 + 2] = rz;
          rAlpha[rippleIdx] = surfaceActivity * (0.62 + 0.34 * sc.attractionLevel);
          rSize[rippleIdx] = 0.92 + surfaceActivity * 0.72;
          rPhase[rippleIdx] = phase;
          rippleIdx++;
        }
      }
    }

    this.fishInstancedMesh.count = fishIdx;
    this.fishInstancedMesh.instanceMatrix.needsUpdate = true;
    if (this.fishInstancedMesh.instanceColor) {
      this.fishInstancedMesh.instanceColor.needsUpdate = true;
    }

    for (let i = rippleIdx; i < SURFACE_RIPPLE_COUNT; i++) {
      rAlpha[i] = 0;
    }
    this.ripplePosAttr.needsUpdate = true;
    this.rippleAlphaAttr.needsUpdate = true;
    this.rippleSizeAttr.needsUpdate = true;
    this.ripplePhaseAttr.needsUpdate = true;
  }

  public getSchools(): readonly FishSchool[] {
    return this.schools;
  }

  public getNearestSchoolInfo(
    boatX: number,
    boatZ: number,
    maxRange = SONAR_MAX_RANGE,
    sonarLevel: UpgradeLevel = 1,
  ): SonarSnapshot['nearestSchool'] {
    const canDetectDeep = sonarLevel >= 5;
    let best: FishSchool | null = null;
    let bestDist = maxRange;

    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      if (sc.isDeepOffshore && !canDetectDeep) continue;
      const d = Math.hypot(sc.x - boatX, sc.z - boatZ);
      if (d < bestDist) {
        bestDist = d;
        best = sc;
      }
    }

    if (!best) return null;
    const label = best.isGoldenSchool
      ? `✨ ${best.species.name} (Hoàng Kim)`
      : best.isDeepOffshore
        ? `${best.species.name} (Tầng sâu)`
        : best.species.name;
    return {
      speciesName: label,
      distance: bestDist,
      depth: best.depth,
      attractionLevel: best.attractionLevel,
      count: best.count,
      spooked: best.spookTimer > 0,
      isHighValue: best.species.valueTier >= 3 || Boolean(best.isGoldenSchool),
      isDeepOffshore: Boolean(best.isDeepOffshore),
      isGoldenSchool: Boolean(best.isGoldenSchool),
    };
  }

  /**
   * Evaluates 20 stratified sample points per school against a closed 2D purse-seine polygon.
   * Incorporates Hydraulic Net yield bonus (+14%/lv), rough-wave fish slippage protection (Lv 3+),
   * and Golden Fish School (1.8x sale bonus) tracking.
   */
  public getFishInPolygon(
    polygonXZ: readonly { x: number; z: number }[],
    deductFromSchools = false,
    boatX = 0,
    boatZ = 0,
    catchRetentionBonus = 0,
    sonarLevel: UpgradeLevel = 1,
    catchYieldMult = 1.0,
    waveIntensity = 1.0,
    waveSlippageProtection = 0,
  ): FishPolygonCatchResult {
    const bySpecies: Record<FishSpeciesId, number> = {
      ca_com: 0,
      ca_nuc: 0,
      ca_trich: 0,
      ca_ngu: 0,
    };
    const bySpeciesKg: Record<FishSpeciesId, number> = {
      ca_com: 0,
      ca_nuc: 0,
      ca_trich: 0,
      ca_ngu: 0,
    };
    const goldenBySpeciesKg: Record<FishSpeciesId, number> = {
      ca_com: 0,
      ca_nuc: 0,
      ca_trich: 0,
      ca_ngu: 0,
    };
    const schoolIds: string[] = [];
    let totalCount = 0;
    let totalKg = 0;
    let goldenTotalKg = 0;

    if (polygonXZ.length < 3) {
      return { totalCount, totalKg, bySpecies, bySpeciesKg, goldenBySpeciesKg, goldenTotalKg, schoolIds };
    }

    // Rough-sea fish slippage (up to -28% in storm waves at Lv1; cut dramatically by Hydraulic Net Lv3+)
    const roughWaveFactor = THREE.MathUtils.clamp((waveIntensity - 1.15) / 0.85, 0, 1);
    const waveSlippageLoss = roughWaveFactor * 0.28 * (1 - THREE.MathUtils.clamp(waveSlippageProtection, 0, 0.95));
    const netEfficiencyMult = Math.max(0.65, catchYieldMult * (1 - waveSlippageLoss));

    const canTrackDeep = sonarLevel >= 5;
    // 20-point stratified footprint per school: 1 center + 6 inner ring (0.42r) + 13 outer ring (0.82r)
    const sampleCount = 20;
    let goldenDepleted = false;

    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      if (sc.isDeepOffshore && !canTrackDeep) continue;
      let hits = 0;

      if (pointInPolygonXZ(sc.x, sc.z, polygonXZ)) hits++;

      const rInner = sc.radius * 0.42;
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        if (pointInPolygonXZ(sc.x + Math.cos(a) * rInner, sc.z + Math.sin(a) * rInner, polygonXZ)) {
          hits++;
        }
      }

      const rOuter = sc.radius * 0.82;
      for (let k = 0; k < 13; k++) {
        const a = (k / 13) * Math.PI * 2 + 0.25;
        if (pointInPolygonXZ(sc.x + Math.cos(a) * rOuter, sc.z + Math.sin(a) * rOuter, polygonXZ)) {
          hits++;
        }
      }

      if (hits > 0) {
        const areaFraction = hits / sampleCount;
        // Daytime ungathered fish still yield 35-55% if properly encircled;
        // night light-gathered shallow schools yield 82-95%!
        const shallowFactor = THREE.MathUtils.clamp((sc.depth + 6.5) / 5.4, 0, 1);
        const gatherReadiness = Math.max(sc.attractionLevel, shallowFactor * 0.82);
        const captureEfficiency = Math.min(
          0.98,
          THREE.MathUtils.lerp(0.38, 0.94, gatherReadiness) + catchRetentionBonus,
        );

        const caughtCount = Math.min(sc.count, Math.round(sc.count * areaFraction * captureEfficiency));
        if (caughtCount > 0) {
          const caughtKg = Math.max(1, Math.round(caughtCount * sc.species.kgPerCount * netEfficiencyMult));
          bySpecies[sc.species.id] += caughtCount;
          bySpeciesKg[sc.species.id] += caughtKg;
          if (sc.isGoldenSchool) {
            goldenBySpeciesKg[sc.species.id] += caughtKg;
            goldenTotalKg += caughtKg;
          }
          totalCount += caughtCount;
          totalKg += caughtKg;
          schoolIds.push(sc.id);

          if (deductFromSchools) {
            sc.count -= caughtCount;
            if (sc.isGoldenSchool) {
              if (sc.count < 28) {
                goldenDepleted = true;
              } else {
                sc.spookTimer = 5.0;
                sc.attractionLevel = 0.25;
                sc.targetDepth = -3.8;
              }
            } else if (sc.count < 25) {
              // Depleted school disperses & respawns fresh further out on the sea
              if (sc.isDeepOffshore) {
                this.schools[i] = this.createDeepOffshoreSchool(boatX, boatZ);
              } else {
                const respawnAng = Math.random() * Math.PI * 2;
                const respawnDist = 180 + Math.random() * 240;
                this.schools[i] = this.createSchoolAt(
                  boatX + Math.cos(respawnAng) * respawnDist,
                  boatZ + Math.sin(respawnAng) * respawnDist,
                );
              }
            } else {
              // Surviving fish spook and scatter deep away from the net
              sc.spookTimer = 8.0;
              sc.attractionLevel = 0;
              sc.targetDepth = sc.isDeepOffshore ? -12.0 : -7.5;
            }
          }
        }
      }
    }

    if (goldenDepleted) {
      this.removeActiveGoldenSchool(false);
    }

    return {
      totalCount,
      totalKg,
      bySpecies,
      bySpeciesKg,
      goldenBySpeciesKg,
      goldenTotalKg,
      schoolIds,
    };
  }

  public getNearestSchoolWorldPosition(
    boatX: number,
    boatZ: number,
    maxRange = 55,
    sonarLevel: UpgradeLevel = 1,
  ): { x: number; z: number } | null {
    const canDetectDeep = sonarLevel >= 5;
    let best: FishSchool | null = null;
    let bestDist = maxRange;
    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      if (sc.isDeepOffshore && !canDetectDeep) continue;
      const d = Math.hypot(sc.x - boatX, sc.z - boatZ);
      if (d < bestDist) {
        bestDist = d;
        best = sc;
      }
    }
    return best ? { x: best.x, z: best.z } : null;
  }

  /** Builds a Heading-Up Sonar snapshot relative to the boat for the 2D Radar HUD. */
  public getSonarSnapshot(
    boatX: number,
    boatZ: number,
    boatYaw: number,
    buoys: readonly { x: number; z: number; isStarboardGreen: boolean }[],
    lightPower: number,
    lightRadius: number,
    netWorldPoints: readonly { x: number; z: number }[] = [],
    netClosed = false,
    netCanClose = false,
    lightBuoyWorld: { active: boolean; x: number; z: number } | null = null,
    sonarRange = SONAR_MAX_RANGE,
    sonarLevel: UpgradeLevel = 1,
  ): SonarSnapshot {
    const activeRange = Math.max(100, sonarRange);
    const highValueHighlightUnlocked = sonarLevel >= 3;
    const deepOffshoreDetectUnlocked = sonarLevel >= 5;
    const fwdX = -Math.sin(boatYaw);
    const fwdZ = -Math.cos(boatYaw);
    const rightX = Math.cos(boatYaw);
    const rightZ = -Math.sin(boatYaw);

    const schoolBlips: SonarSchoolBlip[] = [];
    for (let i = 0; i < this.schools.length; i++) {
      const sc = this.schools[i];
      if (sc.isDeepOffshore && !deepOffshoreDetectUnlocked) continue;
      const dx = sc.x - boatX;
      const dz = sc.z - boatZ;
      const dist = Math.hypot(dx, dz);
      if (dist > activeRange + sc.radius) continue;

      const relRight = dx * rightX + dz * rightZ;
      const relForward = dx * fwdX + dz * fwdZ;

      const shallowScore = THREE.MathUtils.clamp((sc.depth + 6.8) / 5.8, 0, 1);
      const countScore = THREE.MathUtils.clamp((sc.count - 40) / 210, 0, 1);
      const densityScore = THREE.MathUtils.clamp(
        shallowScore * 0.5 + countScore * 0.25 + sc.attractionLevel * 0.45,
        0.1,
        1.0,
      );

      schoolBlips.push({
        id: sc.id,
        speciesId: sc.species.id,
        speciesName: sc.isGoldenSchool
          ? `✨ ${sc.species.name} (Hoàng Kim)`
          : sc.isDeepOffshore
            ? `${sc.species.name} (Tầng sâu)`
            : sc.species.name,
        relRight,
        relForward,
        distance: dist,
        radius: sc.radius,
        depth: sc.depth,
        count: sc.count,
        attractionLevel: sc.attractionLevel,
        densityScore,
        spooked: sc.spookTimer > 0,
        isStarterTarget: Boolean(sc.isStarterTarget),
        isHighValue: sc.species.valueTier >= 3 || Boolean(sc.isDeepOffshore) || Boolean(sc.isGoldenSchool),
        isDeepOffshore: Boolean(sc.isDeepOffshore),
        isGoldenSchool: Boolean(sc.isGoldenSchool),
      });
    }

    const buoyBlips: SonarBuoyBlip[] = [];
    for (let i = 0; i < buoys.length; i++) {
      const b = buoys[i];
      const dx = b.x - boatX;
      const dz = b.z - boatZ;
      if (dx * dx + dz * dz > activeRange * activeRange) continue;
      buoyBlips.push({
        relRight: dx * rightX + dz * rightZ,
        relForward: dx * fwdX + dz * fwdZ,
        isStarboardGreen: b.isStarboardGreen,
      });
    }

    const netPoints = netWorldPoints.map((pt) => {
      const dx = pt.x - boatX;
      const dz = pt.z - boatZ;
      return {
        relRight: dx * rightX + dz * rightZ,
        relForward: dx * fwdX + dz * fwdZ,
      };
    });

    const lightBuoyBlip =
      lightBuoyWorld && lightBuoyWorld.active
        ? {
            relRight: (lightBuoyWorld.x - boatX) * rightX + (lightBuoyWorld.z - boatZ) * rightZ,
            relForward: (lightBuoyWorld.x - boatX) * fwdX + (lightBuoyWorld.z - boatZ) * fwdZ,
          }
        : null;

    const portDx = PORT_DOCKING_ZONE.centerX - boatX;
    const portDz = PORT_DOCKING_ZONE.centerZ - boatZ;
    const portBlip = {
      relRight: portDx * rightX + portDz * rightZ,
      relForward: portDx * fwdX + portDz * fwdZ,
      distance: Math.hypot(portDx, portDz),
    };

    const activeGolden = this.getActiveGoldenSchool();
    let goldenSchool: SonarGoldenBlip | null = null;
    if (activeGolden) {
      const gdx = activeGolden.x - boatX;
      const gdz = activeGolden.z - boatZ;
      goldenSchool = {
        relRight: gdx * rightX + gdz * rightZ,
        relForward: gdx * fwdX + gdz * fwdZ,
        distance: Math.hypot(gdx, gdz),
        remainingSeconds: Math.max(0, Math.ceil(activeGolden.goldenRemainingSec ?? 0)),
        speciesName: activeGolden.species.name,
      };
    }

    return {
      rangeMeters: activeRange,
      schools: schoolBlips,
      buoys: buoyBlips,
      lightActive: lightPower > 0.2,
      lightRadius,
      netPoints,
      netClosed,
      netCanClose,
      lightBuoy: lightBuoyBlip,
      portBlip,
      goldenSchool,
      remoteBoats: [],
      nearestSchool: this.getNearestSchoolInfo(boatX, boatZ, activeRange, sonarLevel),
      engineWarning: this.engineSpookWarningActive,
      sonarLevel,
      highValueHighlightUnlocked,
      deepOffshoreDetectUnlocked,
    };
  }

  public dispose(): void {
    this.seagullFlock.dispose();

    this.scene.remove(this.fishInstancedMesh);
    this.fishGeo.dispose();
    this.fishMat.dispose();

    this.scene.remove(this.ripplePoints);
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
  }
}
