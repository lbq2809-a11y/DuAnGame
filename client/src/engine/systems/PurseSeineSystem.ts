import * as THREE from 'three';
import type {
  CatchRecordHighlight,
  CatchSummaryEvent,
  FishHoldState,
  FishSpeciesId,
  PurseSeinePhase,
  PurseSeineTelemetry,
  UpgradeLevel,
} from '../../types/environment';
import type { BoatVisualRig } from '../entities/BoatModel';
import type { FishPolygonCatchResult, FishSystem } from '../entities/FishSystem';
import type { SkyLightingState } from '../environment/SkySystem';
import type { BoatController } from '../physics/BoatController';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

const NODE_SPACING_METERS = 3.5;
const DEFAULT_MAX_NET_METERS = 240;
const ABSOLUTE_MAX_NET_METERS = 480; // Pre-allocated ceiling for Lv4 Net Upgrade (zero runtime reallocation!)
const MIN_CLOSE_METERS = 45;
const CLOSE_DISTANCE_METERS = 24; // Generous 24m close radius suited to a 16m wooden fishing boat
const MAX_NET_NODES = Math.ceil(ABSOLUTE_MAX_NET_METERS / NODE_SPACING_METERS) + 6; // 144 nodes max

const LIGHT_BUOY_MAX_DURATION_SEC = 50;
const CLOSING_DURATION_SEC = 0.9;
const DEFAULT_HAULING_DURATION_SEC = 5.5;
const FISH_HOLD_CAPACITY_KG = 2000;
const BOIL_PARTICLE_COUNT = 96;

interface NetNode {
  x: number;
  z: number;
  startX: number;
  startZ: number;
  waveY: number;
}

interface BoilParticle {
  active: boolean;
  age: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
}

const BOIL_VERTEX = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;

  uniform float uPixelRatio;
  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * 260.0 * uPixelRatio) / dist, 2.5, 48.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BOIL_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uBoilColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r = length(p);
    if (r > 0.5) discard;

    float soft = pow(1.0 - smoothstep(0.06, 0.5, r), 1.45);
    gl_FragColor = vec4(uBoilColor, soft * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Generates a semi-transparent woven dark-marine diamond mesh texture for the hanging net curtain. */
function createNetCurtainTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Translucent dark-teal underwater net veil
    ctx.fillStyle = 'rgba(12, 42, 40, 0.42)';
    ctx.fillRect(0, 0, size, size);

    // Bold diamond twine lattice lines
    ctx.strokeStyle = 'rgba(58, 128, 112, 0.92)';
    ctx.lineWidth = 2.2;
    const step = 16;
    for (let i = -size; i < size * 2; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + size, size);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(i + size, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
    }

    // Thick top headline rope & bottom weighted leadline trim
    ctx.fillStyle = 'rgba(218, 175, 45, 0.95)';
    ctx.fillRect(0, 0, size, 6);
    ctx.fillStyle = 'rgba(42, 54, 62, 0.95)';
    ctx.fillRect(0, size - 7, size, 7);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft glowing turquoise-gold radial texture for the Floating Light Buoy halo & water ring. */
function createLightBuoyGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, 'rgba(245, 255, 248, 1.0)');
    g.addColorStop(0.22, 'rgba(130, 248, 224, 0.78)');
    g.addColorStop(0.55, 'rgba(56, 212, 198, 0.28)');
    g.addColorStop(1.0, 'rgba(20, 140, 150, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Complete Purse-Seine Fishing Loop System (strictly 3 draw calls total):
 *   - State machine: IDLE -> DEPLOYING -> CLOSING -> HAULING -> IDLE
 *   - Draw Call 1: InstancedMesh headline float chain + oversized blinking orange head buoy
 *   - Draw Call 2: Dynamic hanging net curtain BufferGeometry draped along live Gerstner waves
 *   - Draw Call 3: Thrashing boiling catch foam particles inside the shrinking ring during HAULING
 *   - Manages the boat's 2,000 kg Fish Hold & emits catch summary events for MaritimeHUD.
 */
export class PurseSeineSystem {
  private readonly scene: THREE.Scene;
  private readonly boat: BoatVisualRig;
  private readonly boatController: BoatController;
  private readonly fishSystem: FishSystem;

  private phase: PurseSeinePhase = 'IDLE';
  private readonly nodes: NetNode[] = [];
  private maxNetMeters = DEFAULT_MAX_NET_METERS;
  private haulDurationSec = DEFAULT_HAULING_DURATION_SEC;
  private catchYieldMult = 1.0;
  private catchRetentionBonus = 0;
  private waveSlippageProtection = 0;
  private lastWaveIntensity = 1.0;
  private sonarLevel: UpgradeLevel = 1;
  private deployedMeters = 0;
  private distanceToHeadBuoy = 0;
  private canClose = false;
  private lowNetWarning = false;
  private phaseTimer = 0;
  private haulProgress = 0;

  private pendingCatch: FishPolygonCatchResult | null = null;
  private catchSeq = 0;
  private lastCatch: CatchSummaryEvent | null = null;

  private readonly hold: FishHoldState = {
    usedKg: 0,
    capacityKg: FISH_HOLD_CAPACITY_KG,
    bySpeciesKg: { ca_com: 0, ca_nuc: 0, ca_trich: 0, ca_ngu: 0 },
    goldenBySpeciesKg: { ca_com: 0, ca_nuc: 0, ca_trich: 0, ca_ngu: 0 },
  };
  private onCatchAdded?: (
    addedKg: number,
    previousUsedKg: number,
    newUsedKg: number,
    holdFullClipped: boolean,
    addedBySpeciesKg: Record<FishSpeciesId, number>,
    addedGoldenBySpeciesKg: Record<FishSpeciesId, number>,
  ) => CatchRecordHighlight[] | void;

  // Draw Call 1: InstancedMesh floats (index 0 = blinking orange head buoy, 1..N = yellow floats)
  private readonly floatGeo: THREE.SphereGeometry;
  private readonly floatMat: THREE.MeshStandardMaterial;
  private readonly floatMesh: THREE.InstancedMesh;

  // Draw Call 2: Dynamic Net Curtain BufferGeometry
  private readonly curtainGeo: THREE.BufferGeometry;
  private readonly curtainTex: THREE.CanvasTexture;
  private readonly curtainMat: THREE.MeshBasicMaterial;
  private readonly curtainMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly curtainPosAttr: THREE.BufferAttribute;
  private readonly curtainUvAttr: THREE.BufferAttribute;

  // Draw Call 3: Thrashing Fish Boiling Foam (Points)
  private readonly boilParticles: BoilParticle[] = [];
  private boilSpawnAccum = 0;
  private readonly boilGeo: THREE.BufferGeometry;
  private readonly boilMat: THREE.ShaderMaterial;
  private readonly boilPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly boilPosAttr: THREE.BufferAttribute;
  private readonly boilAlphaAttr: THREE.BufferAttribute;
  private readonly boilSizeAttr: THREE.BufferAttribute;

  // Floating Light Buoy (Phao Đèn Giữ Cá) holding fish in place while boat circles
  private lightBuoyActive = false;
  private lightBuoyX = 0;
  private lightBuoyZ = 0;
  private lightBuoyAge = 0;
  private readonly lightBuoyGroup: THREE.Group;
  private readonly lightBuoyGlowTex: THREE.CanvasTexture;
  private readonly lightBuoyFloatGeo: THREE.CylinderGeometry;
  private readonly lightBuoyFloatMat: THREE.MeshStandardMaterial;
  private readonly lightBuoyBulbGeo: THREE.SphereGeometry;
  private readonly lightBuoyBulbMat: THREE.MeshBasicMaterial;
  private readonly lightBuoyHaloMat: THREE.SpriteMaterial;
  private readonly lightBuoyWaterDiscGeo: THREE.CircleGeometry;
  private readonly lightBuoyWaterDiscMat: THREE.MeshBasicMaterial;

  // Live shrinking haul ring state exposed to FishSystem for thrashing catch animation
  private readonly haulRingState = {
    active: false,
    cx: 0,
    cz: 0,
    radius: 5,
    trappedKg: 0,
  };
  private readonly lightBuoyStateOut = { active: false, x: 0, z: 0 };

  // Scratch vectors/matrices (zero per-frame GC)
  private readonly sternWorldPos = new THREE.Vector3();
  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly colorYellowFloat = new THREE.Color(0xfacc15);
  private readonly colorHeadBright = new THREE.Color(0xff4d12);
  private readonly colorHeadDim = new THREE.Color(0x9a200a);
  private readonly scratchColor = new THREE.Color();
  private readonly whiteFoam = new THREE.Color(0xf2faff);

  constructor(
    scene: THREE.Scene,
    boat: BoatVisualRig,
    boatController: BoatController,
    fishSystem: FishSystem,
  ) {
    this.scene = scene;
    this.boat = boat;
    this.boatController = boatController;
    this.fishSystem = fishSystem;

    // --- Draw Call 1: InstancedMesh Float Chain ---
    this.floatGeo = new THREE.SphereGeometry(0.18, 8, 6);
    this.floatGeo.scale(1.2, 0.85, 1.2);
    this.floatMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x5c3a04,
      emissiveIntensity: 0.75,
      roughness: 0.35,
      metalness: 0.05,
    });
    this.floatMesh = new THREE.InstancedMesh(this.floatGeo, this.floatMat, MAX_NET_NODES + 2);
    this.floatMesh.name = 'purse_seine_floats';
    this.floatMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.floatMesh.frustumCulled = false;
    this.floatMesh.count = 0;
    for (let i = 0; i < MAX_NET_NODES + 2; i++) {
      this.floatMesh.setColorAt(i, this.colorYellowFloat);
    }
    this.scene.add(this.floatMesh);

    // --- Draw Call 2: Dynamic Hanging Net Curtain ---
    const maxCols = MAX_NET_NODES + 2; // Extra vertex to close loop seamlessly
    const curtainVerts = maxCols * 2;
    const cPos = new Float32Array(curtainVerts * 3);
    const cUv = new Float32Array(curtainVerts * 2);
    const cIdx = new Uint16Array((maxCols - 1) * 6);
    for (let i = 0; i < maxCols - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = (i + 1) * 2;
      const d = c + 1;
      cIdx[i * 6] = a;
      cIdx[i * 6 + 1] = b;
      cIdx[i * 6 + 2] = c;
      cIdx[i * 6 + 3] = b;
      cIdx[i * 6 + 4] = d;
      cIdx[i * 6 + 5] = c;
    }

    this.curtainGeo = new THREE.BufferGeometry();
    this.curtainPosAttr = new THREE.BufferAttribute(cPos, 3);
    this.curtainPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.curtainUvAttr = new THREE.BufferAttribute(cUv, 2);
    this.curtainUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.curtainGeo.setAttribute('position', this.curtainPosAttr);
    this.curtainGeo.setAttribute('uv', this.curtainUvAttr);
    this.curtainGeo.setIndex(new THREE.BufferAttribute(cIdx, 1));
    this.curtainGeo.setDrawRange(0, 0);

    this.curtainTex = createNetCurtainTexture();
    this.curtainMat = new THREE.MeshBasicMaterial({
      map: this.curtainTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.curtainMesh = new THREE.Mesh(this.curtainGeo, this.curtainMat);
    this.curtainMesh.name = 'purse_seine_net_curtain';
    this.curtainMesh.frustumCulled = false;
    this.curtainMesh.renderOrder = 2;
    this.scene.add(this.curtainMesh);

    // --- Draw Call 3: Thrashing Catch Boiling Foam ---
    const bPos = new Float32Array(BOIL_PARTICLE_COUNT * 3);
    const bAlpha = new Float32Array(BOIL_PARTICLE_COUNT);
    const bSize = new Float32Array(BOIL_PARTICLE_COUNT).fill(0.8);
    for (let i = 0; i < BOIL_PARTICLE_COUNT; i++) {
      this.boilParticles.push({
        active: false,
        age: 0,
        maxAge: 0.8,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        size: 0.8,
      });
      bPos[i * 3 + 1] = -50;
    }

    this.boilGeo = new THREE.BufferGeometry();
    this.boilPosAttr = new THREE.BufferAttribute(bPos, 3);
    this.boilPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.boilAlphaAttr = new THREE.BufferAttribute(bAlpha, 1);
    this.boilAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.boilSizeAttr = new THREE.BufferAttribute(bSize, 1);
    this.boilSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.boilGeo.setAttribute('position', this.boilPosAttr);
    this.boilGeo.setAttribute('aAlpha', this.boilAlphaAttr);
    this.boilGeo.setAttribute('aSize', this.boilSizeAttr);

    this.boilMat = new THREE.ShaderMaterial({
      vertexShader: BOIL_VERTEX,
      fragmentShader: BOIL_FRAGMENT,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
        uBoilColor: { value: new THREE.Color(0xeef8fc) },
      },
      transparent: true,
      depthWrite: false,
    });
    this.boilPoints = new THREE.Points(this.boilGeo, this.boilMat);
    this.boilPoints.name = 'purse_seine_catch_boil';
    this.boilPoints.frustumCulled = false;
    this.boilPoints.renderOrder = 4;
    this.scene.add(this.boilPoints);

    // --- Floating Light Buoy (Phao Đèn Giữ Cá) ---
    this.lightBuoyGroup = new THREE.Group();
    this.lightBuoyGroup.name = 'floating_light_buoy';
    this.lightBuoyGroup.visible = false;

    this.lightBuoyFloatGeo = new THREE.CylinderGeometry(0.45, 0.52, 0.34, 10);
    this.lightBuoyFloatMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.45,
      metalness: 0.15,
    });
    const floatBody = new THREE.Mesh(this.lightBuoyFloatGeo, this.lightBuoyFloatMat);
    floatBody.position.y = 0.08;
    this.lightBuoyGroup.add(floatBody);

    this.lightBuoyBulbGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.lightBuoyBulbMat = new THREE.MeshBasicMaterial({ color: 0xb8fff0 });
    const bulbMesh = new THREE.Mesh(this.lightBuoyBulbGeo, this.lightBuoyBulbMat);
    bulbMesh.position.y = 0.95;
    this.lightBuoyGroup.add(bulbMesh);

    this.lightBuoyGlowTex = createLightBuoyGlowTexture();
    this.lightBuoyHaloMat = new THREE.SpriteMaterial({
      map: this.lightBuoyGlowTex,
      color: 0xaefcf0,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloSprite = new THREE.Sprite(this.lightBuoyHaloMat);
    haloSprite.position.y = 0.95;
    haloSprite.scale.set(2.4, 2.4, 1);
    haloSprite.renderOrder = 4;
    this.lightBuoyGroup.add(haloSprite);

    this.lightBuoyWaterDiscGeo = new THREE.CircleGeometry(6.8, 22);
    this.lightBuoyWaterDiscGeo.rotateX(-Math.PI / 2);
    this.lightBuoyWaterDiscMat = new THREE.MeshBasicMaterial({
      map: this.lightBuoyGlowTex,
      color: 0x5ef2d8,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const waterDisc = new THREE.Mesh(this.lightBuoyWaterDiscGeo, this.lightBuoyWaterDiscMat);
    waterDisc.position.y = 0.09;
    waterDisc.renderOrder = 2;
    this.lightBuoyGroup.add(waterDisc);

    this.scene.add(this.lightBuoyGroup);
  }

  public onResize(pixelRatio: number): void {
    this.boilMat.uniforms.uPixelRatio.value = Math.min(pixelRatio, 1.5);
  }

  /** Primary [F] action: Deploy head-buoy (+ Floating Light Buoy) from IDLE, or Close & Haul when ready. */
  public triggerAction(boatLightPower = 0): 'deployed' | 'closed' | 'none' {
    if (this.phase === 'IDLE') {
      this.startDeployment(boatLightPower);
      return 'deployed';
    } else if (this.phase === 'DEPLOYING' && this.canClose) {
      this.closeAndStartHauling();
      return 'closed';
    }
    return 'none';
  }

  /** Emergency [G] action: Abort and retrieve deployed net + Floating Light Buoy back to IDLE. */
  public cancelDeployment(): void {
    if (this.phase !== 'DEPLOYING') return;
    this.resetToIdle();
  }

  private startDeployment(boatLightPower: number): void {
    this.boat.mounts.netStern.getWorldPosition(this.sternWorldPos);
    this.nodes.length = 0;
    this.nodes.push({
      x: this.sternWorldPos.x,
      z: this.sternWorldPos.z,
      startX: this.sternWorldPos.x,
      startZ: this.sternWorldPos.z,
      waveY: 0,
    });

    // Deploy Floating Light Buoy (Phao Đèn Giữ Cá) if lights are ON or a fish school is nearby (< 55m)
    const bx = this.boatController.state.x;
    const bz = this.boatController.state.z;
    const nearestPos = this.fishSystem.getNearestSchoolWorldPosition(bx, bz, 55, this.sonarLevel);

    if (nearestPos || boatLightPower > 0.2) {
      if (nearestPos) {
        this.lightBuoyX = nearestPos.x;
        this.lightBuoyZ = nearestPos.z;
      } else {
        // Place ~15m off the boat's starboard beam so the player can cleanly circle right around it
        const yaw = this.boatController.state.yaw;
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        this.lightBuoyX = bx + rightX * 15;
        this.lightBuoyZ = bz + rightZ * 15;
      }
      this.lightBuoyActive = true;
      this.lightBuoyAge = 0;
      this.lightBuoyGroup.visible = true;
    } else {
      this.lightBuoyActive = false;
      this.lightBuoyGroup.visible = false;
    }

    this.deployedMeters = 0;
    this.distanceToHeadBuoy = 0;
    this.canClose = false;
    this.lowNetWarning = false;
    this.phaseTimer = 0;
    this.haulProgress = 0;
    this.pendingCatch = null;
    this.phase = 'DEPLOYING';
  }

  private closeAndStartHauling(): void {
    if (this.nodes.length < 4) return;

    // Auto-shift boat engine to Neutral (Mo) to safely work the hydraulic purse winch
    this.boatController.setNeutral();

    // Snapshot every node's starting coordinate for smooth radial shrinking during HAULING
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].startX = this.nodes[i].x;
      this.nodes[i].startZ = this.nodes[i].z;
    }

    // Evaluate 20-point stratified polygon capture right at ring closure & deduct from FishSystem
    const bx = this.boatController.state.x;
    const bz = this.boatController.state.z;
    this.pendingCatch = this.fishSystem.getFishInPolygon(
      this.nodes,
      true,
      bx,
      bz,
      this.catchRetentionBonus,
      this.sonarLevel,
      this.catchYieldMult,
      this.lastWaveIntensity,
      this.waveSlippageProtection,
    );

    this.phase = 'CLOSING';
    this.phaseTimer = 0;
    this.haulProgress = 0;
    this.canClose = false;
    this.lowNetWarning = false;
  }

  public setOnCatchAdded(
    cb: (
      addedKg: number,
      previousUsedKg: number,
      newUsedKg: number,
      holdFullClipped: boolean,
      addedBySpeciesKg: Record<FishSpeciesId, number>,
      addedGoldenBySpeciesKg: Record<FishSpeciesId, number>,
    ) => CatchRecordHighlight[] | void,
  ): void {
    this.onCatchAdded = cb;
  }

  /** Applies Hydraulic Net/Winch, Fish Hold & Sonar upgrades dynamically without reallocating GPU buffers. */
  public applyUpgrades(
    maxNetMeters: number,
    haulDurationSec: number,
    catchRetentionBonus: number,
    holdCapacityKg: number,
    sonarLevel: UpgradeLevel = 1,
    catchYieldMult = 1.0,
    waveSlippageProtection = 0,
  ): void {
    this.maxNetMeters = Math.min(ABSOLUTE_MAX_NET_METERS, Math.max(120, maxNetMeters));
    this.haulDurationSec = Math.max(1.5, haulDurationSec);
    this.catchRetentionBonus = THREE.MathUtils.clamp(catchRetentionBonus, 0, 0.35);
    this.hold.capacityKg = Math.max(1000, holdCapacityKg);
    this.sonarLevel = sonarLevel;
    this.catchYieldMult = THREE.MathUtils.clamp(catchYieldMult, 0.8, 2.5);
    this.waveSlippageProtection = THREE.MathUtils.clamp(waveSlippageProtection, 0, 0.95);
    this.recomputeHoldTotal();
  }

  /** Restores saved cargo weights (including optional Golden School subset) from SaveSystem cleanly. */
  public restoreHoldState(
    bySpeciesKg: Record<FishSpeciesId, number>,
    goldenBySpeciesKg?: Record<FishSpeciesId, number>,
  ): void {
    const keys: FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];
    for (const sp of keys) {
      const total = Math.max(0, Math.round(bySpeciesKg[sp] ?? 0));
      const golden = Math.min(total, Math.max(0, Math.round(goldenBySpeciesKg?.[sp] ?? 0)));
      this.hold.bySpeciesKg[sp] = total;
      this.hold.goldenBySpeciesKg[sp] = golden;
    }
    this.recomputeHoldTotal();
    if (this.hold.usedKg > this.hold.capacityKg) {
      this.hold.usedKg = this.hold.capacityKg;
    }
    this.lastCatch = null;
  }

  public getHoldState(): FishHoldState {
    return this.hold;
  }

  /** Removes all kg of a single species from the Fish Hold and returns both total and golden subset. */
  public removeSpeciesFromHold(speciesId: FishSpeciesId): { soldKg: number; goldenKg: number } {
    const soldKg = this.hold.bySpeciesKg[speciesId];
    const goldenKg = Math.min(soldKg, this.hold.goldenBySpeciesKg[speciesId]);
    if (soldKg <= 0) return { soldKg: 0, goldenKg: 0 };
    this.hold.bySpeciesKg[speciesId] = 0;
    this.hold.goldenBySpeciesKg[speciesId] = 0;
    this.recomputeHoldTotal();
    return { soldKg, goldenKg };
  }

  /** Empties the entire Fish Hold and returns sold kg per species along with golden catch kg. */
  public clearHold(): {
    bySpeciesKg: Record<FishSpeciesId, number>;
    goldenBySpeciesKg: Record<FishSpeciesId, number>;
  } {
    const bySpeciesKg: Record<FishSpeciesId, number> = { ...this.hold.bySpeciesKg };
    const goldenBySpeciesKg: Record<FishSpeciesId, number> = { ...this.hold.goldenBySpeciesKg };
    this.hold.bySpeciesKg.ca_com = 0;
    this.hold.bySpeciesKg.ca_nuc = 0;
    this.hold.bySpeciesKg.ca_trich = 0;
    this.hold.bySpeciesKg.ca_ngu = 0;
    this.hold.goldenBySpeciesKg.ca_com = 0;
    this.hold.goldenBySpeciesKg.ca_nuc = 0;
    this.hold.goldenBySpeciesKg.ca_trich = 0;
    this.hold.goldenBySpeciesKg.ca_ngu = 0;
    this.hold.usedKg = 0;
    return { bySpeciesKg, goldenBySpeciesKg };
  }

  /** Deducts a fraction (e.g. 0.40) of all fish in hold during emergency hull failure tow. */
  public applyHoldLossFraction(fraction: number): number {
    const clamped = THREE.MathUtils.clamp(fraction, 0, 1);
    const speciesKeys: FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];
    let totalLost = 0;
    for (const sp of speciesKeys) {
      const current = this.hold.bySpeciesKg[sp];
      const lost = Math.round(current * clamped);
      const next = Math.max(0, current - lost);
      this.hold.bySpeciesKg[sp] = next;
      this.hold.goldenBySpeciesKg[sp] = Math.min(
        next,
        Math.round(this.hold.goldenBySpeciesKg[sp] * (1 - clamped)),
      );
      totalLost += lost;
    }
    this.recomputeHoldTotal();
    return totalLost;
  }

  private recomputeHoldTotal(): void {
    this.hold.usedKg =
      this.hold.bySpeciesKg.ca_com +
      this.hold.bySpeciesKg.ca_nuc +
      this.hold.bySpeciesKg.ca_trich +
      this.hold.bySpeciesKg.ca_ngu;
  }

  private completeHaul(): void {
    const result = this.pendingCatch;
    const rawKg = result ? result.totalKg : 0;
    const previousUsedKg = this.hold.usedKg;

    const addedBySpecies: Record<FishSpeciesId, number> = {
      ca_com: 0,
      ca_nuc: 0,
      ca_trich: 0,
      ca_ngu: 0,
    };
    const addedGoldenBySpecies: Record<FishSpeciesId, number> = {
      ca_com: 0,
      ca_nuc: 0,
      ca_trich: 0,
      ca_ngu: 0,
    };

    let addedTotalKg = 0;
    let addedGoldenKg = 0;
    let holdFullClipped = false;

    if (result && rawKg > 0) {
      const remainingSpace = Math.max(0, this.hold.capacityKg - this.hold.usedKg);
      if (rawKg > remainingSpace) {
        holdFullClipped = true;
      }
      const scale = rawKg > 0 ? Math.min(1, remainingSpace / rawKg) : 0;

      const speciesKeys: FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];
      for (const sp of speciesKeys) {
        const kg = Math.round(result.bySpeciesKg[sp] * scale);
        const gKg = Math.min(kg, Math.round((result.goldenBySpeciesKg[sp] ?? 0) * scale));
        addedBySpecies[sp] = kg;
        addedGoldenBySpecies[sp] = gKg;
        this.hold.bySpeciesKg[sp] += kg;
        this.hold.goldenBySpeciesKg[sp] = Math.min(
          this.hold.bySpeciesKg[sp],
          this.hold.goldenBySpeciesKg[sp] + gKg,
        );
        addedTotalKg += kg;
        addedGoldenKg += gKg;
      }
      this.recomputeHoldTotal();
      this.hold.usedKg = Math.min(this.hold.capacityKg, this.hold.usedKg);
    }

    const highlights =
      this.onCatchAdded?.(
        addedTotalKg,
        previousUsedKg,
        this.hold.usedKg,
        holdFullClipped,
        addedBySpecies,
        addedGoldenBySpecies,
      ) ?? undefined;

    this.lastCatch = {
      id: ++this.catchSeq,
      totalKg: addedTotalKg,
      bySpeciesKg: addedBySpecies,
      goldenKg: addedGoldenKg > 0 ? addedGoldenKg : undefined,
      wasEmpty: rawKg <= 0,
      holdFullClipped,
      highlights: highlights && highlights.length > 0 ? highlights : undefined,
    };

    // Juicy celebratory surface water & leaping-fish splash burst on successful haul (0 extra draw calls)
    if (addedTotalKg > 0) {
      const burstX = this.haulRingState.active ? this.haulRingState.cx : this.sternWorldPos.x;
      const burstZ = this.haulRingState.active ? this.haulRingState.cz : this.sternWorldPos.z;
      const burstY = this.sternWorldPos.y;
      this.triggerCatchSplashBurst(burstX, burstZ, burstY, addedTotalKg);
    }

    this.resetToIdle();
  }

  /** Spawns an energetic radial burst of water spray & thrashing foam particles in the existing pool. */
  private triggerCatchSplashBurst(cx: number, cz: number, approxY: number, caughtKg: number): void {
    const burstCount = Math.min(44, Math.max(22, Math.round(caughtKg * 0.08)));
    let spawned = 0;
    for (let i = 0; i < BOIL_PARTICLE_COUNT && spawned < burstCount; i++) {
      const slot = this.boilParticles[i];
      // Reuse inactive slots first, or overwrite older ones on big catches
      if (slot.active && slot.age < slot.maxAge * 0.45) continue;
      const ang = Math.random() * Math.PI * 2;
      const speed = 1.4 + Math.random() * 3.4;
      const r = Math.random() * 2.4;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = 0.65 + Math.random() * 0.55;
      slot.x = cx + Math.cos(ang) * r;
      slot.y = approxY + 0.15;
      slot.z = cz + Math.sin(ang) * r;
      slot.vx = Math.cos(ang) * speed;
      slot.vy = 2.8 + Math.random() * 3.6;
      slot.vz = Math.sin(ang) * speed;
      slot.size = 0.85 + Math.random() * 0.95;
      spawned++;
    }
  }

  private resetToIdle(): void {
    this.phase = 'IDLE';
    this.nodes.length = 0;
    this.deployedMeters = 0;
    this.distanceToHeadBuoy = 0;
    this.canClose = false;
    this.lowNetWarning = false;
    this.phaseTimer = 0;
    this.haulProgress = 0;
    this.pendingCatch = null;
    this.lightBuoyActive = false;
    this.lightBuoyAge = 0;
    this.lightBuoyGroup.visible = false;
    this.haulRingState.active = false;

    this.floatMesh.count = 0;
    this.curtainGeo.setDrawRange(0, 0);
    this.setCoiledDeckNetRatio(1.0);
  }

  private setCoiledDeckNetRatio(remainingRatio: number): void {
    const clamped = THREE.MathUtils.clamp(remainingRatio, 0.14, 1.0);
    const meshes = this.boat.mounts.coiledNetMeshes;
    for (let i = 0; i < meshes.length; i++) {
      meshes[i].scale.set(0.65 + 0.35 * clamped, clamped, 0.65 + 0.35 * clamped);
    }
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    waveIntensity: number,
    lighting: SkyLightingState,
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    this.lastWaveIntensity = waveIntensity;
    this.boat.mounts.netStern.getWorldPosition(this.sternWorldPos);

    // Sync boil foam tint with SkySystem lighting
    this.scratchColor
      .copy(lighting.skyHorizonColor)
      .lerp(this.whiteFoam, 0.65)
      .multiplyScalar(THREE.MathUtils.lerp(0.45, 0.96, lighting.dayFactor));
    (this.boilMat.uniforms.uBoilColor.value as THREE.Color).copy(this.scratchColor);

    if (this.phase === 'DEPLOYING') {
      const last = this.nodes[this.nodes.length - 1];
      const segDist = Math.hypot(this.sternWorldPos.x - last.x, this.sternWorldPos.z - last.z);

      if (
        segDist >= NODE_SPACING_METERS &&
        this.deployedMeters < this.maxNetMeters &&
        this.nodes.length < MAX_NET_NODES
      ) {
        const nextMeters = Math.min(this.maxNetMeters, this.deployedMeters + segDist);
        this.deployedMeters = nextMeters;
        this.nodes.push({
          x: this.sternWorldPos.x,
          z: this.sternWorldPos.z,
          startX: this.sternWorldPos.x,
          startZ: this.sternWorldPos.z,
          waveY: 0,
        });
      }

      const head = this.nodes[0];
      this.distanceToHeadBuoy = Math.hypot(
        this.sternWorldPos.x - head.x,
        this.sternWorldPos.z - head.z,
      );
      const effectiveDeployed = this.deployedMeters + Math.min(segDist, NODE_SPACING_METERS);
      this.canClose =
        effectiveDeployed >= MIN_CLOSE_METERS && this.distanceToHeadBuoy <= CLOSE_DISTANCE_METERS;
      const lowNetThreshold = this.maxNetMeters * 0.85;
      this.lowNetWarning = effectiveDeployed >= lowNetThreshold && !this.canClose;

      this.setCoiledDeckNetRatio(1.0 - effectiveDeployed / this.maxNetMeters);
    } else if (this.phase === 'CLOSING') {
      this.phaseTimer += clampedDt;
      this.haulProgress = this.phaseTimer / (CLOSING_DURATION_SEC + this.haulDurationSec);
      if (this.phaseTimer >= CLOSING_DURATION_SEC) {
        this.phase = 'HAULING';
        this.phaseTimer = 0;
      }
    } else if (this.phase === 'HAULING') {
      this.phaseTimer += clampedDt;
      const haulT = THREE.MathUtils.clamp(this.phaseTimer / this.haulDurationSec, 0, 1);
      const easedT = haulT * haulT * (3 - 2 * haulT);
      this.haulProgress =
        (CLOSING_DURATION_SEC + this.phaseTimer) / (CLOSING_DURATION_SEC + this.haulDurationSec);

      // Smoothly cinch all float ring nodes inward toward the hauling stern
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        n.x = THREE.MathUtils.lerp(n.startX, this.sternWorldPos.x, easedT * 0.92);
        n.z = THREE.MathUtils.lerp(n.startZ, this.sternWorldPos.z, easedT * 0.92);
      }

      this.setCoiledDeckNetRatio(0.18 + 0.82 * easedT);

      if (haulT >= 1) {
        this.completeHaul();
      }
    }

    // Update Floating Light Buoy lifetime (max 50s while deploying) & wave bobbing
    if (this.lightBuoyActive) {
      if (this.phase === 'DEPLOYING') {
        this.lightBuoyAge += clampedDt;
        if (this.lightBuoyAge >= LIGHT_BUOY_MAX_DURATION_SEC) {
          this.lightBuoyActive = false;
          this.lightBuoyGroup.visible = false;
        }
      }
      if (this.lightBuoyActive) {
        const buoyWaveY = getWaveHeightAndNormal(
          this.lightBuoyX,
          this.lightBuoyZ,
          elapsedSeconds,
          waveIntensity,
        ).height;
        this.lightBuoyGroup.position.set(this.lightBuoyX, buoyWaveY, this.lightBuoyZ);
        const pulse = 0.85 + 0.15 * Math.sin(elapsedSeconds * 5.2);
        this.lightBuoyHaloMat.opacity = pulse * THREE.MathUtils.lerp(0.95, 0.55, lighting.dayFactor);
        this.lightBuoyWaterDiscMat.opacity =
          pulse * THREE.MathUtils.lerp(0.58, 0.2, lighting.dayFactor);
      }
    }

    // Update 3D net visuals (Floats InstancedMesh + Net Curtain + Catch Boil Foam)
    this.updateNetGeometry(elapsedSeconds, waveIntensity, lighting);
    this.updateBoilParticles(clampedDt, elapsedSeconds, waveIntensity);
  }

  private updateNetGeometry(
    elapsedSeconds: number,
    waveIntensity: number,
    lighting: SkyLightingState,
  ): void {
    if (this.phase === 'IDLE' || this.nodes.length === 0) {
      this.floatMesh.count = 0;
      this.curtainGeo.setDrawRange(0, 0);
      return;
    }

    const isClosed = this.phase === 'CLOSING' || this.phase === 'HAULING';
    const baseCount = this.nodes.length;
    // Append a live anchor vertex at stern during DEPLOYING, or wrap back to node[0] when closed
    const totalCols = baseCount + 1;

    // Bright blinking orange/red beacon pulse for the head buoy (instance 0)
    const blinkOn = Math.sin(elapsedSeconds * 7.5) > -0.1;
    const headColor = blinkOn ? this.colorHeadBright : this.colorHeadDim;

    // Boost float emissive visibility cleanly at night so player can spot their ring easily
    this.floatMat.emissiveIntensity = THREE.MathUtils.lerp(1.4, 0.35, lighting.dayFactor);

    const cPos = this.curtainPosAttr.array as Float32Array;
    const cUv = this.curtainUvAttr.array as Float32Array;

    // Net curtain hangs 2.6m deep while open, pursing shallower as the winch hauls it up
    const curtainDepth =
      this.phase === 'HAULING'
        ? THREE.MathUtils.lerp(2.6, 0.45, this.haulProgress)
        : 2.6;

    let runningU = 0;
    let prevX = this.nodes[0].x;
    let prevZ = this.nodes[0].z;

    for (let i = 0; i < totalCols; i++) {
      let x: number;
      let z: number;

      if (i < baseCount) {
        x = this.nodes[i].x;
        z = this.nodes[i].z;
      } else if (isClosed) {
        x = this.nodes[0].x;
        z = this.nodes[0].z;
      } else {
        x = this.sternWorldPos.x;
        z = this.sternWorldPos.z;
      }

      const waveY = getWaveHeightAndNormal(x, z, elapsedSeconds, waveIntensity).height;
      if (i < baseCount) {
        this.nodes[i].waveY = waveY;
      }

      if (i > 0) {
        runningU += Math.hypot(x - prevX, z - prevZ) * 0.45;
      }
      prevX = x;
      prevZ = z;

      // Update float InstancedMesh (exclude closing wrap duplicate)
      if (i < baseCount) {
        const isHead = i === 0;
        const scale = isHead ? 3.4 : 1.0;
        this.dummyPos.set(x, waveY + (isHead ? 0.28 : 0.08), z);
        this.dummyQuat.identity();
        this.dummyScale.set(scale, isHead ? 3.8 : 0.95, scale);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.floatMesh.setMatrixAt(i, this.dummyMatrix);
        this.floatMesh.setColorAt(i, isHead ? headColor : this.colorYellowFloat);
      }

      // Top vertex along wave headline, bottom vertex hanging down underwater
      const topIdx = i * 2;
      const botIdx = topIdx + 1;

      cPos[topIdx * 3] = x;
      cPos[topIdx * 3 + 1] = waveY + 0.06;
      cPos[topIdx * 3 + 2] = z;

      cPos[botIdx * 3] = x;
      cPos[botIdx * 3 + 1] = waveY - curtainDepth;
      cPos[botIdx * 3 + 2] = z;

      cUv[topIdx * 2] = runningU;
      cUv[topIdx * 2 + 1] = 1;
      cUv[botIdx * 2] = runningU;
      cUv[botIdx * 2 + 1] = 0;
    }

    this.floatMesh.count = baseCount;
    this.floatMesh.instanceMatrix.needsUpdate = true;
    if (this.floatMesh.instanceColor) {
      this.floatMesh.instanceColor.needsUpdate = true;
    }

    this.curtainPosAttr.needsUpdate = true;
    this.curtainUvAttr.needsUpdate = true;
    this.curtainGeo.setDrawRange(0, Math.max(0, (totalCols - 1) * 6));
  }

  private updateBoilParticles(dt: number, elapsedSeconds: number, waveIntensity: number): void {
    const trappedKg = this.pendingCatch?.totalKg ?? 0;
    const isBoiling =
      (this.phase === 'CLOSING' || this.phase === 'HAULING') &&
      trappedKg > 0 &&
      this.nodes.length >= 3;

    if (isBoiling) {
      // Compute live shrinking centroid & radius of the closed purse-seine ring
      let cx = 0;
      let cz = 0;
      for (let i = 0; i < this.nodes.length; i++) {
        cx += this.nodes[i].x;
        cz += this.nodes[i].z;
      }
      cx /= this.nodes.length;
      cz /= this.nodes.length;

      let avgRadius = 0;
      for (let i = 0; i < this.nodes.length; i++) {
        avgRadius += Math.hypot(this.nodes[i].x - cx, this.nodes[i].z - cz);
      }
      avgRadius = Math.max(1.8, (avgRadius / this.nodes.length) * 0.72);

      // Expose shrinking haul centroid so FishSystem renders trapped fish thrashing inside!
      this.haulRingState.active = true;
      this.haulRingState.cx = cx;
      this.haulRingState.cz = cz;
      this.haulRingState.radius = avgRadius;
      this.haulRingState.trappedKg = trappedKg;

      const catchIntensity = THREE.MathUtils.clamp(trappedKg / 260, 0.35, 1.4);
      this.boilSpawnAccum += 62 * catchIntensity * dt;

      while (this.boilSpawnAccum >= 1) {
        this.boilSpawnAccum -= 1;
        this.spawnBoilParticle(cx, cz, avgRadius, elapsedSeconds, waveIntensity);
      }
    } else {
      this.haulRingState.active = false;
    }

    const posArr = this.boilPosAttr.array as Float32Array;
    const alphaArr = this.boilAlphaAttr.array as Float32Array;
    const sizeArr = this.boilSizeAttr.array as Float32Array;

    for (let i = 0; i < BOIL_PARTICLE_COUNT; i++) {
      const p = this.boilParticles[i];
      if (!p.active) {
        alphaArr[i] = 0;
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        alphaArr[i] = 0;
        continue;
      }

      p.vy -= 7.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const t = p.age / p.maxAge;
      posArr[i * 3] = p.x;
      posArr[i * 3 + 1] = p.y;
      posArr[i * 3 + 2] = p.z;
      alphaArr[i] = Math.sin(t * Math.PI) * 0.78;
      sizeArr[i] = p.size * (0.85 + t * 1.15);
    }

    this.boilPosAttr.needsUpdate = true;
    this.boilAlphaAttr.needsUpdate = true;
    this.boilSizeAttr.needsUpdate = true;
  }

  private spawnBoilParticle(
    cx: number,
    cz: number,
    radius: number,
    time: number,
    waveIntensity: number,
  ): void {
    let slot: BoilParticle | null = null;
    for (let i = 0; i < BOIL_PARTICLE_COUNT; i++) {
      if (!this.boilParticles[i].active) {
        slot = this.boilParticles[i];
        break;
      }
    }
    if (!slot) return;

    const ang = Math.random() * Math.PI * 2;
    const dist = Math.sqrt(Math.random()) * radius;
    const x = cx + Math.cos(ang) * dist;
    const z = cz + Math.sin(ang) * dist;
    const waveY = getWaveHeightAndNormal(x, z, time, waveIntensity).height;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.48 + Math.random() * 0.42;
    slot.x = x;
    slot.y = waveY + 0.08;
    slot.z = z;
    slot.vx = (Math.random() - 0.5) * 2.4;
    slot.vy = 1.4 + Math.random() * 2.4;
    slot.vz = (Math.random() - 0.5) * 2.4;
    slot.size = 0.55 + Math.random() * 0.75;
  }

  public getNetWorldPoints(): readonly { x: number; z: number }[] {
    return this.nodes;
  }

  public isDeploying(): boolean {
    return this.phase === 'DEPLOYING';
  }

  public isNetClosed(): boolean {
    return this.phase === 'CLOSING' || this.phase === 'HAULING';
  }

  public canCloseNet(): boolean {
    return this.canClose;
  }

  public getLightBuoyState(): { active: boolean; x: number; z: number } | null {
    if (!this.lightBuoyActive) return null;
    this.lightBuoyStateOut.active = true;
    this.lightBuoyStateOut.x = this.lightBuoyX;
    this.lightBuoyStateOut.z = this.lightBuoyZ;
    return this.lightBuoyStateOut;
  }

  public getHaulRingState(): {
    active: boolean;
    cx: number;
    cz: number;
    radius: number;
    trappedKg: number;
  } | null {
    return this.haulRingState.active ? this.haulRingState : null;
  }

  public getTelemetry(): PurseSeineTelemetry {
    return {
      phase: this.phase,
      deployedMeters: this.deployedMeters,
      maxMeters: this.maxNetMeters,
      distanceToHeadBuoy: this.distanceToHeadBuoy,
      canClose: this.canClose,
      lowNetWarning: this.lowNetWarning,
      haulProgress: this.haulProgress,
      trappedKg: this.pendingCatch?.totalKg ?? 0,
      hold: {
        usedKg: this.hold.usedKg,
        capacityKg: this.hold.capacityKg,
        bySpeciesKg: { ...this.hold.bySpeciesKg },
        goldenBySpeciesKg: { ...this.hold.goldenBySpeciesKg },
      },
      lastCatch: this.lastCatch,
    };
  }

  public dispose(): void {
    this.scene.remove(this.floatMesh);
    this.floatGeo.dispose();
    this.floatMat.dispose();

    this.scene.remove(this.curtainMesh);
    this.curtainGeo.dispose();
    this.curtainMat.dispose();
    this.curtainTex.dispose();

    this.scene.remove(this.boilPoints);
    this.boilGeo.dispose();
    this.boilMat.dispose();

    this.scene.remove(this.lightBuoyGroup);
    this.lightBuoyFloatGeo.dispose();
    this.lightBuoyFloatMat.dispose();
    this.lightBuoyBulbGeo.dispose();
    this.lightBuoyBulbMat.dispose();
    this.lightBuoyHaloMat.dispose();
    this.lightBuoyWaterDiscGeo.dispose();
    this.lightBuoyWaterDiscMat.dispose();
    this.lightBuoyGlowTex.dispose();
  }
}
