import * as THREE from 'three';
import type { RemotePlayerState } from '../../network/MultiplayerClient';
import type {
  NearbySosTarget,
  NearbyTradeCandidate,
  PurseSeinePhase,
  SonarRemoteBoatBlip,
} from '../../types/environment';
import { SosFlareVisual } from '../effects/SosFlareVisual';
import { createBoatVisualRig, type BoatVisualRig } from '../entities/BoatModel';
import type { SkyLightingState } from '../environment/SkySystem';
import type { BoatControllerState } from '../physics/BoatController';
import {
  createRemoteSarTugVisual,
  type RemoteSarTugVisual,
} from '../systems/RescueSystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

const REMOTE_BOW_ATTACH_LOCAL = new THREE.Vector3(0, 1.85, -7.45);

const MAX_REMOTE_NET_VERTS = 40;
const NAMEPLATE_VISIBLE_DIST = 260;

// 2-circle hull collision geometry along vessel heading yaw (+3.8m Bow, -3.8m Stern, R = 2.4m -> 12.4m x 4.8m)
const HULL_COLLIDER_OFFSET = 3.8;
const HULL_COLLIDER_RADIUS = 2.4;
const MIN_HULL_PAIR_DIST = HULL_COLLIDER_RADIUS * 2; // 4.8m
const HULL_BROADPHASE_DIST_SQ = 16.5 * 16.5;
const MAX_FRAME_DEPENETRATION = 2.0;

export interface RemoteBoatCollisionResult {
  hadCollision: boolean;
  deltaX: number;
  deltaZ: number;
  newForwardSpeed: number;
  newLateralSpeed: number;
  deltaYawVel: number;
  impactRollVel: number;
  impactPitchVel: number;
  relativeImpactSpeed: number;
}

const WARM_LAMP_COLOR = new THREE.Color(0xffefbe);
const COOL_LAMP_COLOR = new THREE.Color(0xdcf5ff);

interface RemoteBoatEntry {
  playerId: number;
  displayName: string;
  boatCode: string;
  rig: BoatVisualRig;

  // Interpolated pose
  currX: number;
  currZ: number;
  currYaw: number;
  targetX: number;
  targetZ: number;
  targetYaw: number;

  speed: number;
  throttle: number;
  rudder: number;
  lightOn: boolean;
  lightPower: number;
  lightsLevel: number;
  radarLevel: number;
  netState: PurseSeinePhase;
  netPoints: [number, number][];
  speaking: boolean;
  sosActive: boolean;
  sosReason: string;
  sosFlare: SosFlareVisual;
  towingActive: boolean;
  towVisual: RemoteSarTugVisual | null;

  // Visual overlays (strictly ZERO PointLights, ZERO shadow casters!)
  nameplateSprite: THREE.Sprite;
  nameplateCanvas: HTMLCanvasElement;
  nameplateTex: THREE.CanvasTexture;
  nameplateMat: THREE.SpriteMaterial;
  rackHalos: THREE.Sprite[];
  rackHaloMat: THREE.SpriteMaterial;
  waterGlowDisc: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  waterGlowMat: THREE.MeshBasicMaterial;

  // Lightweight remote purse-seine ring (hidden at 0 cost when IDLE)
  netLineGeo: THREE.BufferGeometry;
  netLinePosAttr: THREE.BufferAttribute;
  netLineMat: THREE.LineBasicMaterial;
  netLine: THREE.Line;
  netPointsGeo: THREE.BufferGeometry;
  netPointsPosAttr: THREE.BufferAttribute;
  netPointsMat: THREE.PointsMaterial;
  netFloatDots: THREE.Points;
}

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function createRadialGlowTexture(innerRgba: string, midRgba: string, size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, innerRgba);
    grad.addColorStop(0.32, midRgba);
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawNameplateCanvas(
  canvas: HTMLCanvasElement,
  boatCode: string,
  displayName: string,
  speaking: boolean,
): void {
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);

  const padX = 10;
  const padY = 10;
  const w = width - padX * 2;
  const h = height - padY * 2;
  const r = 14;
  ctx.beginPath();
  ctx.moveTo(padX + r, padY);
  ctx.lineTo(padX + w - r, padY);
  ctx.quadraticCurveTo(padX + w, padY, padX + w, padY + r);
  ctx.lineTo(padX + w, padY + h - r);
  ctx.quadraticCurveTo(padX + w, padY + h, padX + w - r, padY + h);
  ctx.lineTo(padX + r, padY + h);
  ctx.quadraticCurveTo(padX, padY + h, padX, padY + h - r);
  ctx.lineTo(padX, padY + r);
  ctx.quadraticCurveTo(padX, padY, padX + r, padY);
  ctx.closePath();

  ctx.fillStyle = speaking ? 'rgba(6, 48, 44, 0.88)' : 'rgba(7, 18, 36, 0.78)';
  ctx.fill();
  ctx.lineWidth = speaking ? 2.8 : 2;
  ctx.strokeStyle = speaking ? 'rgba(52, 211, 153, 0.95)' : 'rgba(56, 189, 248, 0.65)';
  ctx.stroke();

  const cleanName = displayName.length > 14 ? `${displayName.slice(0, 13)}…` : displayName;
  const prefix = speaking ? '🔊 ' : '';
  const label = `${prefix}[${boatCode}] · ${cleanName}`;
  ctx.font = 'bold 19px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = speaking ? '#a7f3d0' : '#e0f2fe';
  ctx.fillText(label, width * 0.5, height * 0.5 + 1);
}

function createNameplateTexture(
  boatCode: string,
  displayName: string,
  speaking: boolean,
): { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = 340;
  canvas.height = 64;
  drawNameplateCanvas(canvas, boatCode, displayName, speaking);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return { canvas, tex };
}

/**
 * Renders & interpolates remote online captains' fishing vessels (Step 6B).
 * Strictly enforces GPU performance budget:
 *   - ZERO PointLights / SpotLights added for remote vessels
 *   - castShadow = false on all remote meshes
 *   - Single lightweight AdditiveBlending turquoise glow disc on ocean surface when night lights ON
 *   - Smooth 60 FPS pose interpolation + shared Gerstner wave pitch/roll/heave
 */
export class RemoteBoatsManager {
  private readonly scene: THREE.Scene;
  /** Keyed strictly by String(playerId) to eliminate any number-vs-string JSON mismatch */
  private readonly boats = new Map<string, RemoteBoatEntry>();

  // Shared GPU assets across all remote boats
  private readonly sharedLampHaloTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowGeo: THREE.PlaneGeometry;
  private readonly tempLampColor = new THREE.Color();
  private readonly scratchBowWorld = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.sharedLampHaloTex = createRadialGlowTexture(
      'rgba(255, 252, 230, 0.92)',
      'rgba(180, 236, 255, 0.34)',
      128,
    );
    this.sharedWaterGlowTex = createRadialGlowTexture(
      'rgba(92, 242, 224, 0.55)',
      'rgba(32, 186, 198, 0.22)',
      256,
    );
    this.sharedWaterGlowGeo = new THREE.PlaneGeometry(1, 1);
    this.sharedWaterGlowGeo.rotateX(-Math.PI * 0.5);
  }

  public getRemoteCount(): number {
    return this.boats.size;
  }

  /**
   * Authoritative forced reconciliation from a 10 Hz server WORLD_SNAPSHOT.
   * Single source of truth: immediately spawns missing remote vessels (independent of PLAYER_JOIN)
   * and disposes any vessel no longer present in the snapshot.
   */
  public applySnapshot(
    players: RemotePlayerState[],
    localPlayerId: number | string | null = null,
  ): void {
    const localIdStr =
      localPlayerId !== null && localPlayerId !== undefined ? String(localPlayerId) : null;
    const seenIds = new Set<string>();

    for (const p of players) {
      const idKey = String(p.playerId);
      if (localIdStr !== null && idKey === localIdStr) {
        continue;
      }

      seenIds.add(idKey);
      let entry = this.boats.get(idKey);
      if (!entry) {
        entry = this.createRemoteBoat(p);
        this.boats.set(idKey, entry);
      } else {
        // Snap if far teleport (> 60m, e.g. rescue fast-forward or reset), else smooth interpolate
        const distSq = (p.x - entry.currX) ** 2 + (p.z - entry.currZ) ** 2;
        if (distSq > 60 * 60) {
          entry.currX = p.x;
          entry.currZ = p.z;
          entry.currYaw = p.yaw;
        }
        entry.targetX = p.x;
        entry.targetZ = p.z;
        entry.targetYaw = p.yaw;
        entry.speed = p.speed;
        entry.throttle = p.throttle;
        entry.rudder = p.rudder;
        entry.lightOn = p.lightOn;
        entry.lightsLevel = p.lightsLevel;
        entry.radarLevel = p.radarLevel;
        entry.netState = p.netState;
        entry.netPoints = p.netPoints;
        entry.sosActive = Boolean(p.sosActive);
        entry.sosReason = p.sosReason || '';
        entry.sosFlare.setActive(entry.sosActive);
        entry.towingActive = Boolean(p.towingActive);
        this.syncRemoteTowVisual(entry);

        if (entry.boatCode !== p.boatCode) {
          entry.boatCode = p.boatCode;
          entry.rig.setRegistrationNumber(p.boatCode);
          drawNameplateCanvas(entry.nameplateCanvas, entry.boatCode, entry.displayName, entry.speaking);
          entry.nameplateTex.needsUpdate = true;
        }
        if (entry.speaking !== p.speaking) {
          entry.speaking = p.speaking;
          drawNameplateCanvas(entry.nameplateCanvas, entry.boatCode, entry.displayName, entry.speaking);
          entry.nameplateTex.needsUpdate = true;
        }
      }
    }

    // Dispose any boat that is no longer present in the server snapshot
    for (const idKey of Array.from(this.boats.keys())) {
      if (!seenIds.has(idKey)) {
        this.removePlayer(idKey);
      }
    }
  }

  /** Immediately updates the glowing sound-wave icon on a remote vessel's nameplate. */
  public setPlayerSpeaking(playerId: number | string, speaking: boolean): void {
    const entry = this.boats.get(String(playerId));
    if (!entry || entry.speaking === speaking) return;
    entry.speaking = speaking;
    drawNameplateCanvas(entry.nameplateCanvas, entry.boatCode, entry.displayName, speaking);
    entry.nameplateTex.needsUpdate = true;
  }

  /** Returns the nearest remote online vessel within `maxDistanceMeters` (40m) for Alongside Trading. */
  public findNearestTradeCandidate(
    localX: number,
    localZ: number,
    maxDistanceMeters = 40,
  ): NearbyTradeCandidate | null {
    let best: NearbyTradeCandidate | null = null;
    for (const entry of this.boats.values()) {
      const dist = Math.hypot(entry.currX - localX, entry.currZ - localZ);
      if (dist <= maxDistanceMeters && (!best || dist < best.distanceMeters)) {
        best = {
          playerId: entry.playerId,
          boatCode: entry.boatCode,
          displayName: entry.displayName,
          distanceMeters: dist,
        };
      }
    }
    return best;
  }

  /** Returns the nearest online remote vessel within `maxDistanceMeters` (45m) currently broadcasting SOS. */
  public findNearestSosTarget(
    localX: number,
    localZ: number,
    maxDistanceMeters = 45,
  ): NearbySosTarget | null {
    let best: NearbySosTarget | null = null;
    for (const entry of this.boats.values()) {
      if (!entry.sosActive) continue;
      const dist = Math.hypot(entry.currX - localX, entry.currZ - localZ);
      if (dist <= maxDistanceMeters && (!best || dist < best.distanceMeters)) {
        best = {
          playerId: entry.playerId,
          boatCode: entry.boatCode,
          displayName: entry.displayName,
          reason: entry.sosReason || 'Khẩn cấp',
          distanceMeters: dist,
        };
      }
    }
    return best;
  }

  /** Immediately clears SOS flare state on a specific remote vessel upon sos_resolved / sos_cancelled. */
  public clearRemoteSos(playerId: number | string): void {
    const entry = this.boats.get(String(playerId));
    if (!entry) return;
    entry.sosActive = false;
    entry.sosReason = '';
    entry.sosFlare.setActive(false);
  }

  /** Immediately toggles the remote SAR-37 tugboat & 3D tow cable on a specific remote vessel. */
  public setRemoteTowingActive(playerId: number | string, active: boolean): void {
    const entry = this.boats.get(String(playerId));
    if (!entry) return;
    entry.towingActive = active;
    this.syncRemoteTowVisual(entry);
  }

  private syncRemoteTowVisual(entry: RemoteBoatEntry): void {
    if (entry.towingActive) {
      if (!entry.towVisual) {
        entry.towVisual = createRemoteSarTugVisual(this.scene);
      }
      entry.towVisual.setVisible(true);
    } else if (entry.towVisual) {
      entry.towVisual.dispose();
      entry.towVisual = null;
    }
  }

  public removePlayer(playerId: number | string): void {
    const idKey = String(playerId);
    const entry = this.boats.get(idKey);
    if (!entry) return;
    this.boats.delete(idKey);
    this.disposeEntry(entry);
  }

  public clearAll(): void {
    for (const entry of this.boats.values()) {
      this.disposeEntry(entry);
    }
    this.boats.clear();
  }

  /**
   * Advances 60 FPS interpolation, Gerstner wave riding, light halos, ocean glow disc,
   * nameplates, and remote purse-seine net lines.
   */
  public update(
    dt: number,
    elapsedSeconds: number,
    waveIntensity: number,
    camera: THREE.Camera,
    lighting: SkyLightingState,
  ): void {
    if (this.boats.size === 0) return;

    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    const lerpAlpha = 1 - Math.exp(-9.5 * clampedDt);
    const nightFactor = lighting.nightFactor;

    for (const entry of this.boats.values()) {
      // 1. Smooth horizontal & heading interpolation
      entry.currX += (entry.targetX - entry.currX) * lerpAlpha;
      entry.currZ += (entry.targetZ - entry.currZ) * lerpAlpha;
      const yawDiff = wrapAngleRad(entry.targetYaw - entry.currYaw);
      entry.currYaw = wrapAngleRad(entry.currYaw + yawDiff * lerpAlpha);

      // 2. Gerstner wave height + bow/stern pitch + port/starboard roll
      const cosY = Math.cos(entry.currYaw);
      const sinY = Math.sin(entry.currYaw);
      const centerWave = getWaveHeightAndNormal(entry.currX, entry.currZ, elapsedSeconds, waveIntensity);
      // Sample bow (-Z local) and starboard (+X local) 4.5m / 1.9m out for natural pitch & roll
      const bowX = entry.currX - sinY * 5.2;
      const bowZ = entry.currZ - cosY * 5.2;
      const sternX = entry.currX + sinY * 5.2;
      const sternZ = entry.currZ + cosY * 5.2;
      const stbdX = entry.currX + cosY * 1.9;
      const stbdZ = entry.currZ - sinY * 1.9;
      const portX = entry.currX - cosY * 1.9;
      const portZ = entry.currZ + sinY * 1.9;

      const bowH = getWaveHeightAndNormal(bowX, bowZ, elapsedSeconds, waveIntensity).height;
      const sternH = getWaveHeightAndNormal(sternX, sternZ, elapsedSeconds, waveIntensity).height;
      const stbdH = getWaveHeightAndNormal(stbdX, stbdZ, elapsedSeconds, waveIntensity).height;
      const portH = getWaveHeightAndNormal(portX, portZ, elapsedSeconds, waveIntensity).height;

      const avgHeight = (centerWave.height * 0.5 + (bowH + sternH) * 0.25) - 0.04;
      const pitch = THREE.MathUtils.clamp(Math.atan2(bowH - sternH, 10.4) * 0.88, -0.32, 0.32);
      const roll = THREE.MathUtils.clamp(Math.atan2(stbdH - portH, 3.8) * 0.78, -0.38, 0.38);

      entry.rig.root.position.set(entry.currX, avgHeight, entry.currZ);
      entry.rig.root.rotation.order = 'YXZ';
      entry.rig.root.rotation.set(pitch, entry.currYaw, roll);

      // 3. Secondary animations: flag, radar spinner (level >= 2), propeller, rudder, coiled net
      if (entry.rig.mounts.radarSpinner) {
        entry.rig.mounts.radarSpinner.visible = entry.radarLevel >= 2;
      }
      const propSpin = (entry.speed * 1.6 + entry.throttle * 7.5) * clampedDt;
      entry.rig.mounts.propeller.rotation.z += propSpin;
      entry.rig.mounts.rudder.rotation.y = -entry.rudder * 0.52;

      const netDeployed = entry.netState !== 'IDLE';
      const targetNetScale = netDeployed ? 0.25 : 1.0;
      for (const mesh of entry.rig.mounts.coiledNetMeshes) {
        mesh.scale.setScalar(targetNetScale);
      }

      entry.rig.update(clampedDt, elapsedSeconds, lighting);

      // 4. Remote Fishing Lights (emissive bulbs + 2 compact rack halo sprites + 1 water glow disc; 0 PointLights!)
      const targetPower = entry.lightOn ? 1.0 : 0.0;
      entry.lightPower += (targetPower - entry.lightPower) * Math.min(1, clampedDt * 3.5);
      const pwr = entry.lightPower;

      const coolBlend = entry.lightsLevel >= 4 ? 0.85 : entry.lightsLevel === 3 ? 0.55 : 0.15;
      this.tempLampColor.copy(WARM_LAMP_COLOR).lerp(COOL_LAMP_COLOR, coolBlend);

      const emissiveIntensity = pwr > 0.02 ? (2.2 + entry.lightsLevel * 0.55) * pwr : 0.0;
      for (const bulb of entry.rig.mounts.lightEmissiveMeshes) {
        bulb.material.emissive.copy(this.tempLampColor);
        bulb.material.emissiveIntensity = emissiveIntensity;
      }

      // Warm cabin interior glow at night
      if (entry.rig.mounts.cabinGlassMesh) {
        entry.rig.mounts.cabinGlassMesh.material.emissive.setHex(0xffb454);
        entry.rig.mounts.cabinGlassMesh.material.emissiveIntensity = nightFactor * 0.42;
      }

      const showHalos = pwr > 0.03;
      entry.rackHaloMat.color.copy(this.tempLampColor);
      entry.rackHaloMat.opacity = pwr * (0.42 + nightFactor * 0.42);
      for (const halo of entry.rackHalos) {
        halo.visible = showHalos;
      }

      // Lightweight underwater turquoise light pool disc on ocean surface (visible at dusk/night)
      const discOpacity = pwr * (0.14 + nightFactor * 0.62);
      if (discOpacity > 0.03) {
        const discDiameter = 34 + (entry.lightsLevel - 1) * 9;
        entry.waterGlowDisc.visible = true;
        entry.waterGlowDisc.position.set(entry.currX, centerWave.height + 0.12, entry.currZ);
        entry.waterGlowDisc.scale.set(discDiameter, 1, discDiameter);
        entry.waterGlowMat.opacity = discOpacity;
      } else {
        entry.waterGlowDisc.visible = false;
      }

      // 5. Floating Nameplate visibility (auto-hide beyond 260m), 3D Red SOS Flare & Remote SAR-37 Tow Tug
      if (entry.sosActive) {
        entry.sosFlare.update(elapsedSeconds, entry.currX, entry.currZ, centerWave.height);
      }
      if (entry.towingActive && entry.towVisual) {
        entry.rig.root.updateMatrixWorld(true);
        this.scratchBowWorld
          .copy(REMOTE_BOW_ATTACH_LOCAL)
          .applyMatrix4(entry.rig.root.matrixWorld);
        entry.towVisual.update(
          elapsedSeconds,
          entry.currX,
          entry.currZ,
          entry.currYaw,
          this.scratchBowWorld,
          waveIntensity,
          nightFactor,
        );
      }
      const camDx = camera.position.x - entry.currX;
      const camDz = camera.position.z - entry.currZ;
      const camDist = Math.hypot(camDx, camDz);
      entry.nameplateSprite.visible = camDist <= NAMEPLATE_VISIBLE_DIST;
      if (entry.nameplateSprite.visible) {
        // Gentle distance scale so nameplate stays readable from 20m to 220m
        const scaleMult = THREE.MathUtils.clamp(camDist / 38, 0.85, 2.4);
        entry.nameplateSprite.scale.set(5.4 * scaleMult, 1.08 * scaleMult, 1);
      }

      // 6. Lightweight Remote Purse-Seine Net line + float dots when deploying/closing/hauling
      if (entry.netState !== 'IDLE' && entry.netPoints.length >= 2) {
        const lineArr = entry.netLinePosAttr.array as Float32Array;
        const ptsArr = entry.netPointsPosAttr.array as Float32Array;
        const n = Math.min(entry.netPoints.length, MAX_REMOTE_NET_VERTS - 1);
        for (let i = 0; i < n; i++) {
          const [nx, nz] = entry.netPoints[i];
          const ny = getWaveHeightAndNormal(nx, nz, elapsedSeconds, waveIntensity).height + 0.16;
          lineArr[i * 3] = nx;
          lineArr[i * 3 + 1] = ny;
          lineArr[i * 3 + 2] = nz;
          ptsArr[i * 3] = nx;
          ptsArr[i * 3 + 1] = ny + 0.08;
          ptsArr[i * 3 + 2] = nz;
        }
        let drawVerts = n;
        if (entry.netState === 'CLOSING' || entry.netState === 'HAULING') {
          // Close the loop back to head buoy
          lineArr[n * 3] = lineArr[0];
          lineArr[n * 3 + 1] = lineArr[1];
          lineArr[n * 3 + 2] = lineArr[2];
          drawVerts = n + 1;
        }
        entry.netLinePosAttr.needsUpdate = true;
        entry.netPointsPosAttr.needsUpdate = true;
        entry.netLineGeo.setDrawRange(0, drawVerts);
        entry.netPointsGeo.setDrawRange(0, n);
        entry.netLine.visible = true;
        entry.netFloatDots.visible = true;
      } else {
        entry.netLine.visible = false;
        entry.netFloatDots.visible = false;
      }
    }
  }

  /**
   * Resolves realistic 2-circle hull-vs-hull collision (Bow +3.8m & Stern -3.8m, R = 2.4m)
   * between the local vessel and all online remote vessels:
   * - Direct position depenetration along collision normal (prevents passing through hulls)
   * - Cancels inward normal relative velocity while preserving parallel tangential sliding
   *   so two vessels can glide smoothly alongside to press [K] and trade
   * - Produces subtle roll/yaw impulse & closing speed for wooden hull thud SFX
   */
  public resolveBoatCollision(boat: BoatControllerState): RemoteBoatCollisionResult {
    const result: RemoteBoatCollisionResult = {
      hadCollision: false,
      deltaX: 0,
      deltaZ: 0,
      newForwardSpeed: boat.forwardSpeed,
      newLateralSpeed: boat.lateralSpeed,
      deltaYawVel: 0,
      impactRollVel: 0,
      impactPitchVel: 0,
      relativeImpactSpeed: 0,
    };

    if (this.boats.size === 0) return result;

    const sinY = Math.sin(boat.yaw);
    const cosY = Math.cos(boat.yaw);
    // Bow unit vector (-Z local) & Starboard unit vector (+X local)
    const forwardX = -sinY;
    const forwardZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    let curX = boat.x;
    let curZ = boat.z;
    let vx = forwardX * boat.forwardSpeed + rightX * boat.lateralSpeed;
    let vz = forwardZ * boat.forwardSpeed + rightZ * boat.lateralSpeed;

    const localOffsets = [
      { along: HULL_COLLIDER_OFFSET, ox: forwardX * HULL_COLLIDER_OFFSET, oz: forwardZ * HULL_COLLIDER_OFFSET },
      { along: -HULL_COLLIDER_OFFSET, ox: -forwardX * HULL_COLLIDER_OFFSET, oz: -forwardZ * HULL_COLLIDER_OFFSET },
    ];
    const minDistSq = MIN_HULL_PAIR_DIST * MIN_HULL_PAIR_DIST;

    for (const entry of this.boats.values()) {
      const centerDx = curX - entry.currX;
      const centerDz = curZ - entry.currZ;
      if (centerDx * centerDx + centerDz * centerDz > HULL_BROADPHASE_DIST_SQ) {
        continue;
      }

      const rFwdX = -Math.sin(entry.currYaw);
      const rFwdZ = -Math.cos(entry.currYaw);
      const rVx = rFwdX * entry.speed;
      const rVz = rFwdZ * entry.speed;

      const remoteCircles = [
        { cx: entry.currX + rFwdX * HULL_COLLIDER_OFFSET, cz: entry.currZ + rFwdZ * HULL_COLLIDER_OFFSET },
        { cx: entry.currX - rFwdX * HULL_COLLIDER_OFFSET, cz: entry.currZ - rFwdZ * HULL_COLLIDER_OFFSET },
      ];

      for (let li = 0; li < 2; li++) {
        const lOff = localOffsets[li];
        for (let ri = 0; ri < 2; ri++) {
          const rCircle = remoteCircles[ri];
          const dx = curX + lOff.ox - rCircle.cx;
          const dz = curZ + lOff.oz - rCircle.cz;
          const distSq = dx * dx + dz * dz;
          if (distSq >= minDistSq) continue;

          result.hadCollision = true;
          const dist = Math.sqrt(distSq);
          let nx: number;
          let nz: number;
          if (dist > 1e-4) {
            nx = dx / dist;
            nz = dz / dist;
          } else {
            const fallbackAngle = ((entry.playerId * 2.39996) % (Math.PI * 2)) + 0.4;
            nx = Math.cos(fallbackAngle);
            nz = Math.sin(fallbackAngle);
          }

          // 1. Direct position depenetration along outward collision normal
          const penetration = MIN_HULL_PAIR_DIST - dist;
          curX += nx * penetration;
          curZ += nz * penetration;

          // 2. Velocity response: cancel inward normal velocity, keep smooth parallel sliding
          const relVx = vx - rVx;
          const relVz = vz - rVz;
          const vn = relVx * nx + relVz * nz;

          const normalRight = nx * rightX + nz * rightZ;
          const normalForward = nx * forwardX + nz * forwardZ;

          if (vn < 0) {
            const closingSpeed = -vn;
            if (closingSpeed > result.relativeImpactSpeed) {
              result.relativeImpactSpeed = closingSpeed;
            }

            // Nearly inelastic wooden-hull + tire-fender contact (0.06 restitution)
            const normalImpulse = -1.06 * vn;
            vx += nx * normalImpulse;
            vz += nz * normalImpulse;

            // Very light tangential friction preserves smooth alongside gliding for [K] Trade
            const tx = -nz;
            const tz = nx;
            const vt = relVx * tx + relVz * tz;
            const tangentDamp = Math.min(0.14, 0.045 + closingSpeed * 0.02);
            vx -= tx * vt * tangentDamp;
            vz -= tz * vt * tangentDamp;

            // Gentle roll/pitch shudder & bow/stern yaw deflection
            const localZ = -lOff.along;
            result.deltaYawVel += (localZ / HULL_COLLIDER_OFFSET) * normalRight * Math.min(closingSpeed * 0.075, 0.22);
            result.impactRollVel += normalRight * Math.min(closingSpeed * 0.14 + 0.035, 0.28);
            result.impactPitchVel += normalForward * Math.min(closingSpeed * 0.055, 0.12);
          } else if (penetration > 0.06) {
            // Subtle hull lean when gently resting against another vessel's fenders
            result.impactRollVel += normalRight * Math.min(penetration * 0.06, 0.05);
          }
        }
      }
    }

    if (result.hadCollision) {
      let totalDx = curX - boat.x;
      let totalDz = curZ - boat.z;
      const totalLen = Math.hypot(totalDx, totalDz);
      if (totalLen > MAX_FRAME_DEPENETRATION) {
        const scale = MAX_FRAME_DEPENETRATION / totalLen;
        totalDx *= scale;
        totalDz *= scale;
      }

      result.deltaX = totalDx;
      result.deltaZ = totalDz;
      result.newForwardSpeed = vx * forwardX + vz * forwardZ;
      result.newLateralSpeed = vx * rightX + vz * rightZ;
    }

    return result;
  }

  /** Returns Heading-Up Sonar blips for all remote vessels within Sonar range. */
  public getSonarBlips(
    localX: number,
    localZ: number,
    localYaw: number,
    rangeMeters: number,
  ): SonarRemoteBoatBlip[] {
    if (this.boats.size === 0) return [];
    const blips: SonarRemoteBoatBlip[] = [];
    const cosY = Math.cos(localYaw);
    const sinY = Math.sin(localYaw);
    const rangeSq = rangeMeters * rangeMeters;

    for (const entry of this.boats.values()) {
      const dx = entry.currX - localX;
      const dz = entry.currZ - localZ;
      const distSq = dx * dx + dz * dz;
      // Always include vessels with active SOS even beyond radar range so SonarHUD pins a red rim arrow!
      if (distSq > rangeSq && !entry.sosActive) continue;

      // Boat Heading-Up projection: local +X (right) = (cosY, -sinY), local -Z (forward) = (-sinY, -cosY)
      const relRight = dx * cosY - dz * sinY;
      const relForward = -dx * sinY - dz * cosY;
      const relYaw = wrapAngleRad(entry.currYaw - localYaw);

      blips.push({
        playerId: entry.playerId,
        boatCode: entry.boatCode,
        relRight,
        relForward,
        relYaw,
        lightOn: entry.lightOn,
        sosActive: entry.sosActive,
        sosReason: entry.sosReason,
        towingActive: entry.towingActive,
        distanceMeters: Math.sqrt(distSq),
      });
    }
    return blips;
  }

  private createRemoteBoat(p: RemotePlayerState): RemoteBoatEntry {
    const rig = createBoatVisualRig({ registrationNumber: p.boatCode });

    // Strictly disable shadow casting & receiving on remote vessels to protect 60 FPS budget
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    rig.root.position.set(p.x, 0, p.z);
    rig.root.rotation.order = 'YXZ';
    rig.root.rotation.y = p.yaw;
    if (rig.mounts.radarSpinner) {
      rig.mounts.radarSpinner.visible = p.radarLevel >= 2;
    }
    this.scene.add(rig.root);

    // Floating Nameplate above cabin roof (redraws in-place with glowing sound-wave badge when talking)
    const { canvas: nameplateCanvas, tex: nameplateTex } = createNameplateTexture(
      p.boatCode,
      p.displayName,
      p.speaking,
    );
    const nameplateMat = new THREE.SpriteMaterial({
      map: nameplateTex,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    const nameplateSprite = new THREE.Sprite(nameplateMat);
    nameplateSprite.position.set(0, 5.15, 1.9);
    nameplateSprite.scale.set(5.4, 1.08, 1);
    nameplateSprite.renderOrder = 5;
    rig.root.add(nameplateSprite);

    // 2 lightweight lamp-rack halo sprites (1 port, 1 starboard) — ZERO PointLights!
    const rackHaloMat = new THREE.SpriteMaterial({
      map: this.sharedLampHaloTex,
      color: 0xffefbe,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rackHalos: THREE.Sprite[] = [];
    for (const sideX of [-2.45, 2.45]) {
      const sp = new THREE.Sprite(rackHaloMat);
      sp.position.set(sideX, 3.05, 0.2);
      sp.scale.set(4.8, 2.6, 1);
      sp.visible = false;
      rig.root.add(sp);
      rackHalos.push(sp);
    }

    // 1 lightweight AdditiveBlending ocean surface turquoise light pool disc
    const waterGlowMat = new THREE.MeshBasicMaterial({
      map: this.sharedWaterGlowTex,
      color: 0x5ff7e4,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const waterGlowDisc = new THREE.Mesh(this.sharedWaterGlowGeo, waterGlowMat);
    waterGlowDisc.visible = false;
    waterGlowDisc.renderOrder = 2;
    this.scene.add(waterGlowDisc);

    // Lightweight remote purse-seine net line + cork float dots (pre-allocated, 0 GC)
    const netLineGeo = new THREE.BufferGeometry();
    const netLinePosAttr = new THREE.BufferAttribute(new Float32Array(MAX_REMOTE_NET_VERTS * 3), 3);
    netLinePosAttr.setUsage(THREE.DynamicDrawUsage);
    netLineGeo.setAttribute('position', netLinePosAttr);
    netLineGeo.setDrawRange(0, 0);
    const netLineMat = new THREE.LineBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.9,
    });
    const netLine = new THREE.Line(netLineGeo, netLineMat);
    netLine.frustumCulled = false;
    netLine.visible = false;
    this.scene.add(netLine);

    const netPointsGeo = new THREE.BufferGeometry();
    const netPointsPosAttr = new THREE.BufferAttribute(new Float32Array(MAX_REMOTE_NET_VERTS * 3), 3);
    netPointsPosAttr.setUsage(THREE.DynamicDrawUsage);
    netPointsGeo.setAttribute('position', netPointsPosAttr);
    netPointsGeo.setDrawRange(0, 0);
    const netPointsMat = new THREE.PointsMaterial({
      color: 0xfde047,
      size: 0.65,
      sizeAttenuation: true,
    });
    const netFloatDots = new THREE.Points(netPointsGeo, netPointsMat);
    netFloatDots.frustumCulled = false;
    netFloatDots.visible = false;
    this.scene.add(netFloatDots);

    return {
      playerId: p.playerId,
      displayName: p.displayName,
      boatCode: p.boatCode,
      rig,
      currX: p.x,
      currZ: p.z,
      currYaw: p.yaw,
      targetX: p.x,
      targetZ: p.z,
      targetYaw: p.yaw,
      speed: p.speed,
      throttle: p.throttle,
      rudder: p.rudder,
      lightOn: p.lightOn,
      lightPower: p.lightOn ? 1 : 0,
      lightsLevel: p.lightsLevel,
      radarLevel: p.radarLevel,
      netState: p.netState,
      netPoints: p.netPoints,
      speaking: p.speaking,
      sosActive: Boolean(p.sosActive),
      sosReason: p.sosReason || '',
      sosFlare: (() => {
        const f = new SosFlareVisual(this.scene);
        f.setActive(Boolean(p.sosActive));
        return f;
      })(),
      towingActive: Boolean(p.towingActive),
      towVisual: p.towingActive ? createRemoteSarTugVisual(this.scene) : null,
      nameplateSprite,
      nameplateCanvas,
      nameplateTex,
      nameplateMat,
      rackHalos,
      rackHaloMat,
      waterGlowDisc,
      waterGlowMat,
      netLineGeo,
      netLinePosAttr,
      netLineMat,
      netLine,
      netPointsGeo,
      netPointsPosAttr,
      netPointsMat,
      netFloatDots,
    };
  }

  private disposeEntry(entry: RemoteBoatEntry): void {
    this.scene.remove(entry.rig.root);
    this.scene.remove(entry.waterGlowDisc);
    this.scene.remove(entry.netLine);
    this.scene.remove(entry.netFloatDots);

    entry.rig.dispose();
    entry.sosFlare.dispose();
    if (entry.towVisual) {
      entry.towVisual.dispose();
      entry.towVisual = null;
    }
    entry.nameplateTex.dispose();
    entry.nameplateMat.dispose();
    entry.rackHaloMat.dispose();
    entry.waterGlowMat.dispose();
    entry.netLineGeo.dispose();
    entry.netLineMat.dispose();
    entry.netPointsGeo.dispose();
    entry.netPointsMat.dispose();
  }

  public dispose(): void {
    this.clearAll();
    this.sharedLampHaloTex.dispose();
    this.sharedWaterGlowTex.dispose();
    this.sharedWaterGlowGeo.dispose();
  }
}
