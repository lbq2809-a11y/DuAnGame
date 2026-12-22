import * as THREE from 'three';
import type {
  SonarRemoteBoatBlip,
  VhfChatMessage,
  WeatherStateId,
} from '../../types/environment';
import { createBoatVisualRig, type BoatVisualRig } from './BoatModel';
import type { FishSystem } from './FishSystem';
import type { SkyLightingState } from '../environment/SkySystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

const MAX_TOTAL_VESSELS = 4;
const NPC_NET_RING_VERTS = 25;
const NAMEPLATE_VISIBLE_DIST = 250;

const WARM_LAMP_COLOR = new THREE.Color(0xffefbe);
const COOL_LAMP_COLOR = new THREE.Color(0xdcf5ff);

type NpcPhase = 'SAILING_TO_GROUNDS' | 'FISHING_LIGHT_NET' | 'RETURNING_TO_PORT' | 'HARBOR_PAUSE';

interface NpcProfile {
  id: number;
  boatCode: string;
  displayName: string;
  initialPhase: NpcPhase;
  spawnX: number;
  spawnZ: number;
  spawnYaw: number;
  grounds: readonly { x: number; z: number }[];
  harborHoldX: number;
  harborHoldZ: number;
}

const NPC_PROFILES: readonly NpcProfile[] = [
  {
    id: -101,
    boatCode: 'NA-90214-TS',
    displayName: 'Bác Năm',
    initialPhase: 'SAILING_TO_GROUNDS',
    spawnX: -54,
    spawnZ: -38,
    spawnYaw: 0.35,
    grounds: [
      { x: -135, z: -155 },
      { x: -175, z: -230 },
      { x: -92, z: -265 },
    ],
    harborHoldX: -28,
    harborHoldZ: 74,
  },
  {
    id: -102,
    boatCode: 'NA-91582-TS',
    displayName: 'Anh Tư',
    initialPhase: 'FISHING_LIGHT_NET',
    spawnX: 118,
    spawnZ: -148,
    spawnYaw: -0.6,
    grounds: [
      { x: 122, z: -152 },
      { x: 176, z: -215 },
      { x: 85, z: -255 },
    ],
    harborHoldX: -18,
    harborHoldZ: 68,
  },
  {
    id: -103,
    boatCode: 'NA-93607-TS',
    displayName: 'Chú Bảy',
    initialPhase: 'RETURNING_TO_PORT',
    spawnX: -24,
    spawnZ: -210,
    spawnYaw: Math.PI,
    grounds: [
      { x: -22, z: -245 },
      { x: 46, z: -305 },
      { x: -105, z: -310 },
    ],
    harborHoldX: -36,
    harborHoldZ: 64,
  },
];

interface NpcBoatEntry {
  profile: NpcProfile;
  rig: BoatVisualRig;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  phase: NpcPhase;
  phaseTimer: number;
  groundIdx: number;
  targetX: number;
  targetZ: number;
  orbitAngle: number;
  orbitDir: 1 | -1;
  lightOn: boolean;
  lightPower: number;
  netVisible: boolean;

  // Lightweight visual overlays (0 PointLights, castShadow = false)
  nameplateSprite: THREE.Sprite;
  nameplateTex: THREE.CanvasTexture;
  nameplateMat: THREE.SpriteMaterial;
  rackHalos: THREE.Sprite[];
  rackHaloMat: THREE.SpriteMaterial;
  waterGlowDisc: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  waterGlowMat: THREE.MeshBasicMaterial;
  netLineGeo: THREE.BufferGeometry;
  netLinePosAttr: THREE.BufferAttribute;
  netLineMat: THREE.LineBasicMaterial;
  netLine: THREE.Line;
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

function createNpcNameplateTexture(boatCode: string, displayName: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 340;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const padX = 10;
    const padY = 10;
    const w = canvas.width - padX * 2;
    const h = canvas.height - padY * 2;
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

    ctx.fillStyle = 'rgba(26, 18, 6, 0.78)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
    ctx.stroke();

    ctx.font = 'bold 19px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fef3c7';
    ctx.fillText(`[${boatCode}] · ${displayName}`, canvas.width * 0.5, canvas.height * 0.5 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

export interface NpcFleetUpdateInput {
  dt: number;
  elapsedSeconds: number;
  waveIntensity: number;
  camera: THREE.Camera;
  lighting: SkyLightingState;
  playerX: number;
  playerZ: number;
  weatherState: WeatherStateId;
  stormWarningSeconds: number;
  fishSystem: FishSystem;
}

/**
 * Autonomous NPC Vietnamese Fishing Fleet System.
 * Keeps the sea lively (up to 4 total vessels including the local player & real online peers),
 * dynamically yielding slots 1-for-1 whenever real players connect.
 * Strictly zero PointLights and castShadow = false to maintain 55-60 FPS on mobile & integrated GPUs.
 */
export class NpcFleetSystem {
  private readonly scene: THREE.Scene;
  private readonly entries: NpcBoatEntry[] = [];
  private readonly sharedLampHaloTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowGeo: THREE.PlaneGeometry;
  private readonly tempLampColor = new THREE.Color();

  private radioTimerSec = 58; // First ambient fisherman radio message after ~1 minute
  private radioSeq = 0;
  private onNpcVhfMessage?: (msg: VhfChatMessage) => void;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.sharedLampHaloTex = createRadialGlowTexture(
      'rgba(255, 252, 230, 0.9)',
      'rgba(250, 210, 120, 0.32)',
      128,
    );
    this.sharedWaterGlowTex = createRadialGlowTexture(
      'rgba(92, 242, 224, 0.5)',
      'rgba(32, 186, 198, 0.2)',
      256,
    );
    this.sharedWaterGlowGeo = new THREE.PlaneGeometry(1, 1);
    this.sharedWaterGlowGeo.rotateX(-Math.PI * 0.5);

    // Default to 3 NPCs (total 4 vessels with the local player) until online peers join
    this.syncTargetNpcCount(0);
  }

  public setOnNpcVhfMessage(cb: (msg: VhfChatMessage) => void): void {
    this.onNpcVhfMessage = cb;
  }

  public getNpcCount(): number {
    return this.entries.length;
  }

  /**
   * Adjusts active NPC fleet count so total vessels on sea = max(onlinePlayers, 4):
   *   0 remote peers (solo/Offline) -> 3 NPCs
   *   1 remote peer  (2 real)       -> 2 NPCs
   *   2 remote peers (3 real)       -> 1 NPC
   *   3+ remote peers (4+ real)     -> 0 NPCs
   */
  public syncTargetNpcCount(onlineRemoteCount: number): void {
    const totalRealPlayers = 1 + Math.max(0, onlineRemoteCount);
    const desiredNpcCount = Math.min(
      NPC_PROFILES.length,
      Math.max(0, MAX_TOTAL_VESSELS - totalRealPlayers),
    );

    while (this.entries.length > desiredNpcCount) {
      const removed = this.entries.pop();
      if (removed) this.disposeEntry(removed);
    }

    while (this.entries.length < desiredNpcCount) {
      const profile = NPC_PROFILES[this.entries.length];
      this.entries.push(this.createNpcBoat(profile));
    }
  }

  public update(input: NpcFleetUpdateInput): void {
    if (this.entries.length === 0) return;

    const dt = Math.min(Math.max(input.dt, 0), 0.05);
    const {
      elapsedSeconds,
      waveIntensity,
      camera,
      lighting,
      playerX,
      playerZ,
      weatherState,
      stormWarningSeconds,
      fishSystem,
    } = input;

    const nightFactor = lighting.nightFactor;

    for (let i = 0; i < this.entries.length; i++) {
      const npc = this.entries[i];
      npc.phaseTimer += dt;

      // 1. State machine: Sailing Out -> Night Light & Purse-Seine Simulation -> Return to Port -> Pause
      const ground = npc.profile.grounds[npc.groundIdx];
      let desiredSpeed = 3.6;
      let goalX = npc.targetX;
      let goalZ = npc.targetZ;

      if (npc.phase === 'SAILING_TO_GROUNDS') {
        goalX = ground.x;
        goalZ = ground.z;
        desiredSpeed = 4.2;
        npc.lightOn = nightFactor > 0.55;
        npc.netVisible = false;

        if (Math.hypot(goalX - npc.x, goalZ - npc.z) < 22) {
          npc.phase = 'FISHING_LIGHT_NET';
          npc.phaseTimer = 0;
          npc.orbitAngle = Math.atan2(npc.z - ground.z, npc.x - ground.x);
          npc.orbitDir = Math.random() < 0.5 ? 1 : -1;
        }
      } else if (npc.phase === 'FISHING_LIGHT_NET') {
        const fishingDuration = 58 + (i % 3) * 14;
        const orbitRadius = 22;
        npc.orbitAngle += npc.orbitDir * 0.11 * dt;
        goalX = ground.x + Math.cos(npc.orbitAngle) * orbitRadius;
        goalZ = ground.z + Math.sin(npc.orbitAngle) * orbitRadius;
        desiredSpeed = 1.9;
        npc.lightOn = nightFactor > 0.22 || npc.phaseTimer < fishingDuration * 0.7;
        npc.netVisible = npc.phaseTimer > 8 && npc.phaseTimer < fishingDuration - 6;

        if (npc.phaseTimer >= fishingDuration) {
          npc.phase = 'RETURNING_TO_PORT';
          npc.phaseTimer = 0;
          npc.netVisible = false;
        }
      } else if (npc.phase === 'RETURNING_TO_PORT') {
        // Sail back cleanly to sheltered channel entrance near Lạch Quèn without hitting pier
        goalX = npc.profile.harborHoldX;
        goalZ = npc.profile.harborHoldZ;
        desiredSpeed = 4.1;
        npc.lightOn = nightFactor > 0.5;
        npc.netVisible = false;

        if (Math.hypot(goalX - npc.x, goalZ - npc.z) < 16) {
          npc.phase = 'HARBOR_PAUSE';
          npc.phaseTimer = 0;
        }
      } else {
        // HARBOR_PAUSE: brief unloading pause outside Lạch Quèn channel before heading out again
        desiredSpeed = 0.0;
        npc.lightOn = false;
        npc.netVisible = false;
        if (npc.phaseTimer >= 16 + i * 5) {
          npc.groundIdx = (npc.groundIdx + 1) % npc.profile.grounds.length;
          npc.targetX = npc.profile.grounds[npc.groundIdx].x;
          npc.targetZ = npc.profile.grounds[npc.groundIdx].z;
          npc.phase = 'SAILING_TO_GROUNDS';
          npc.phaseTimer = 0;
        }
      }

      // 2. Smooth steering + gentle collision avoidance from player boat & sibling NPCs
      let steerX = goalX - npc.x;
      let steerZ = goalZ - npc.z;
      const goalDist = Math.hypot(steerX, steerZ);
      if (goalDist > 0.1) {
        steerX /= goalDist;
        steerZ /= goalDist;
      }

      // Repel away from player boat if within 30m
      const dxP = npc.x - playerX;
      const dzP = npc.z - playerZ;
      const distP = Math.hypot(dxP, dzP);
      if (distP > 0.1 && distP < 30) {
        const weight = ((30 - distP) / 30) * 1.9;
        steerX += (dxP / distP) * weight;
        steerZ += (dzP / distP) * weight;
      }

      // Repel away from sibling NPCs
      for (let j = 0; j < this.entries.length; j++) {
        if (i === j) continue;
        const other = this.entries[j];
        const dxO = npc.x - other.x;
        const dzO = npc.z - other.z;
        const distO = Math.hypot(dxO, dzO);
        if (distO > 0.1 && distO < 26) {
          const weight = ((26 - distO) / 26) * 1.6;
          steerX += (dxO / distO) * weight;
          steerZ += (dzO / distO) * weight;
        }
      }

      // Keep clear of Main Pier & Landmass east/south of harbor channel
      if (npc.z > 82 && npc.x > -14) {
        steerX -= 2.0;
        steerZ -= 1.2;
      }

      if (desiredSpeed > 0.1 && (Math.abs(steerX) > 0.01 || Math.abs(steerZ) > 0.01)) {
        // Local boat forward is -Z -> forward = (-sin(yaw), -cos(yaw))
        const desiredYaw = Math.atan2(-steerX, -steerZ);
        const yawErr = wrapAngleRad(desiredYaw - npc.yaw);
        const maxTurn = 0.58 * dt;
        npc.yaw = wrapAngleRad(npc.yaw + THREE.MathUtils.clamp(yawErr, -maxTurn, maxTurn));
      }

      npc.speed += (desiredSpeed - npc.speed) * (1 - Math.exp(-1.8 * dt));
      const fwdX = -Math.sin(npc.yaw);
      const fwdZ = -Math.cos(npc.yaw);
      npc.x += fwdX * npc.speed * dt;
      npc.z += fwdZ * npc.speed * dt;

      // 3. Wave riding (heave, pitch, roll)
      const cosY = Math.cos(npc.yaw);
      const sinY = Math.sin(npc.yaw);
      const centerWave = getWaveHeightAndNormal(npc.x, npc.z, elapsedSeconds, waveIntensity);
      const bowWave = getWaveHeightAndNormal(
        npc.x - sinY * 4.5,
        npc.z - cosY * 4.5,
        elapsedSeconds,
        waveIntensity,
      );
      const stbdWave = getWaveHeightAndNormal(
        npc.x + cosY * 1.9,
        npc.z - sinY * 1.9,
        elapsedSeconds,
        waveIntensity,
      );

      const pitch = THREE.MathUtils.clamp(Math.atan2(bowWave.height - centerWave.height, 4.5) * 0.72, -0.26, 0.26);
      const roll = THREE.MathUtils.clamp(Math.atan2(centerWave.height - stbdWave.height, 1.9) * 0.65, -0.3, 0.3);

      npc.rig.root.position.set(npc.x, centerWave.height - 0.08, npc.z);
      npc.rig.root.rotation.set(pitch, npc.yaw, roll);
      npc.rig.update(dt, elapsedSeconds, lighting);

      // 4. Night Fishing Lamps & Ocean Glow Disc (ZERO PointLights!)
      const targetPower = npc.lightOn ? 1 : 0;
      npc.lightPower += (targetPower - npc.lightPower) * (1 - Math.exp(-3.5 * dt));

      const emissiveIntensity = npc.lightPower * 3.0;
      this.tempLampColor.copy(WARM_LAMP_COLOR).lerp(COOL_LAMP_COLOR, 0.3);
      for (const mesh of npc.rig.mounts.lightEmissiveMeshes) {
        const mat = mesh.material;
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.emissive.copy(this.tempLampColor);
          mat.emissiveIntensity = emissiveIntensity;
        }
      }

      const showHalos = npc.lightPower > 0.05;
      npc.rackHaloMat.opacity = npc.lightPower * (0.35 + 0.55 * nightFactor);
      for (const sp of npc.rackHalos) {
        sp.visible = showHalos;
      }

      const waterGlowAlpha = npc.lightPower * nightFactor * 0.68;
      if (waterGlowAlpha > 0.02) {
        npc.waterGlowDisc.visible = true;
        npc.waterGlowDisc.position.set(npc.x, centerWave.height + 0.12, npc.z);
        npc.waterGlowDisc.scale.set(42, 1, 42);
        npc.waterGlowMat.opacity = waterGlowAlpha;
      } else {
        npc.waterGlowDisc.visible = false;
      }

      // 5. Simulated compact purse-seine ring during FISHING_LIGHT_NET
      if (npc.netVisible) {
        const posArr = npc.netLinePosAttr.array as Float32Array;
        const ringR = 16.5;
        for (let k = 0; k < NPC_NET_RING_VERTS; k++) {
          const ang = (k / (NPC_NET_RING_VERTS - 1)) * Math.PI * 2;
          const rx = ground.x + Math.cos(ang) * ringR;
          const rz = ground.z + Math.sin(ang) * ringR;
          const ry = getWaveHeightAndNormal(rx, rz, elapsedSeconds, waveIntensity).height + 0.14;
          posArr[k * 3] = rx;
          posArr[k * 3 + 1] = ry;
          posArr[k * 3 + 2] = rz;
        }
        npc.netLinePosAttr.needsUpdate = true;
        npc.netLineGeo.setDrawRange(0, NPC_NET_RING_VERTS);
        npc.netLine.visible = true;
      } else {
        npc.netLine.visible = false;
      }

      // 6. Nameplate distance visibility fade
      const camDist = camera.position.distanceTo(npc.rig.root.position);
      npc.nameplateSprite.visible = camDist <= NAMEPLATE_VISIBLE_DIST;
      if (npc.nameplateSprite.visible) {
        const scaleFactor = THREE.MathUtils.clamp(camDist / 58, 0.82, 2.2);
        npc.nameplateSprite.scale.set(5.2 * scaleFactor, 1.04 * scaleFactor, 1);
      }
    }

    // 7. Ambient NPC VHF Radio Messages every 2–3 minutes
    this.radioTimerSec -= dt;
    if (this.radioTimerSec <= 0) {
      this.radioTimerSec = 128 + Math.random() * 52; // 2m08s .. 3m00s
      this.emitAmbientNpcVhfMessage(weatherState, stormWarningSeconds, fishSystem);
    }
  }

  private emitAmbientNpcVhfMessage(
    weatherState: WeatherStateId,
    stormWarningSeconds: number,
    fishSystem: FishSystem,
  ): void {
    if (!this.onNpcVhfMessage || this.entries.length === 0) return;

    const speaker = this.entries[Math.floor(Math.random() * this.entries.length)];
    let text: string;

    if (weatherState === 'STORM' || stormWarningSeconds > 0) {
      const stormLines = [
        'Gió giật mạnh lắm rồi bà con ơi, tranh thủ thu lưới chạy về cửa Lạch Quèn cho an toàn!',
        'Ngoài khơi sóng bắt đầu dựng đầu bạc, anh em kiểm tra dầu với độ bền tàu nhé!',
        'Mây đen kéo kín phía Bắc rồi, tàu tôi đang quay mũi về cảng Lạch Quèn đây!',
      ];
      text = stormLines[this.radioSeq % stormLines.length];
    } else if (weatherState === 'RAIN') {
      const rainLines = [
        'Trời mưa rào nhưng cá ngừ con hay dạn tiếng máy lắm, ai còn dầu thì đánh nhanh một mẻ!',
        'Mưa mù tầm nhìn hơi hẹp, anh em chạy giữ khoảng cách nhau trên Sonar nhé!',
      ];
      text = rainLines[this.radioSeq % rainLines.length];
    } else {
      const report = fishSystem.getRandomActiveSchoolReport();
      if (report) {
        const templates = [
          `Báo anh em: mới dò thấy đàn ${report.speciesName} dày ở ${report.bearingLabel}, cách cảng khoảng ${report.distanceFromPort}m!`,
          `Ngoài ${report.bearingLabel} tầm ${report.distanceFromPort}m thấy ${report.speciesName} nổi tăm nhiều, bà con ra đánh đi!`,
          `Tàu tôi vừa quét Sonar có luồng ${report.speciesName} ở ${report.bearingLabel} (~${report.distanceFromPort}m từ cảng Lạch Quèn).`,
        ];
        text = templates[this.radioSeq % templates.length];
      } else {
        text = 'Biển hôm nay êm quá bà con ơi, chúc các tàu ra khơi trúng đậm mẻ cá nhé!';
      }
    }

    this.radioSeq++;
    this.onNpcVhfMessage({
      id: `npc_vhf_${Date.now()}_${this.radioSeq}`,
      playerId: speaker.profile.id,
      displayName: `${speaker.profile.displayName} (NPC)`,
      boatCode: speaker.profile.boatCode,
      text,
      timestamp: Date.now(),
      system: false,
    });
  }

  /** Returns Heading-Up Sonar blips marked `isNpc: true` for distinct golden-amber rendering. */
  public getSonarBlips(
    localX: number,
    localZ: number,
    localYaw: number,
    rangeMeters: number,
  ): SonarRemoteBoatBlip[] {
    if (this.entries.length === 0) return [];
    const blips: SonarRemoteBoatBlip[] = [];
    const cosY = Math.cos(localYaw);
    const sinY = Math.sin(localYaw);
    const rangeSq = rangeMeters * rangeMeters;

    for (let i = 0; i < this.entries.length; i++) {
      const npc = this.entries[i];
      const dx = npc.x - localX;
      const dz = npc.z - localZ;
      if (dx * dx + dz * dz > rangeSq) continue;

      const relRight = dx * cosY - dz * sinY;
      const relForward = -dx * sinY - dz * cosY;
      const relYaw = wrapAngleRad(npc.yaw - localYaw);

      blips.push({
        playerId: npc.profile.id,
        boatCode: npc.profile.boatCode,
        relRight,
        relForward,
        relYaw,
        lightOn: npc.lightOn,
        isNpc: true,
      });
    }
    return blips;
  }

  private createNpcBoat(profile: NpcProfile): NpcBoatEntry {
    const rig = createBoatVisualRig({ registrationNumber: profile.boatCode });
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    rig.root.position.set(profile.spawnX, 0, profile.spawnZ);
    rig.root.rotation.order = 'YXZ';
    rig.root.rotation.y = profile.spawnYaw;
    this.scene.add(rig.root);

    const nameplateTex = createNpcNameplateTexture(profile.boatCode, profile.displayName);
    const nameplateMat = new THREE.SpriteMaterial({
      map: nameplateTex,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    const nameplateSprite = new THREE.Sprite(nameplateMat);
    nameplateSprite.position.set(0, 5.15, 1.9);
    nameplateSprite.scale.set(5.2, 1.04, 1);
    nameplateSprite.renderOrder = 5;
    rig.root.add(nameplateSprite);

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
      sp.scale.set(4.5, 2.4, 1);
      sp.visible = false;
      rig.root.add(sp);
      rackHalos.push(sp);
    }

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

    const netLineGeo = new THREE.BufferGeometry();
    const netLinePosAttr = new THREE.BufferAttribute(new Float32Array(NPC_NET_RING_VERTS * 3), 3);
    netLinePosAttr.setUsage(THREE.DynamicDrawUsage);
    netLineGeo.setAttribute('position', netLinePosAttr);
    netLineGeo.setDrawRange(0, 0);
    const netLineMat = new THREE.LineBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.85,
    });
    const netLine = new THREE.Line(netLineGeo, netLineMat);
    netLine.frustumCulled = false;
    netLine.visible = false;
    this.scene.add(netLine);

    return {
      profile,
      rig,
      x: profile.spawnX,
      z: profile.spawnZ,
      yaw: profile.spawnYaw,
      speed: 3.2,
      phase: profile.initialPhase,
      phaseTimer: 0,
      groundIdx: 0,
      targetX: profile.grounds[0].x,
      targetZ: profile.grounds[0].z,
      orbitAngle: 0,
      orbitDir: 1,
      lightOn: false,
      lightPower: 0,
      netVisible: false,
      nameplateSprite,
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
    };
  }

  private disposeEntry(entry: NpcBoatEntry): void {
    this.scene.remove(entry.rig.root);
    this.scene.remove(entry.waterGlowDisc);
    this.scene.remove(entry.netLine);

    entry.rig.dispose();
    entry.nameplateTex.dispose();
    entry.nameplateMat.dispose();
    entry.rackHaloMat.dispose();
    entry.waterGlowMat.dispose();
    entry.netLineGeo.dispose();
    entry.netLineMat.dispose();
  }

  public dispose(): void {
    while (this.entries.length > 0) {
      const removed = this.entries.pop();
      if (removed) this.disposeEntry(removed);
    }
    this.sharedLampHaloTex.dispose();
    this.sharedWaterGlowTex.dispose();
    this.sharedWaterGlowGeo.dispose();
  }
}
