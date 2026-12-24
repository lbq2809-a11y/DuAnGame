import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RescueMode, RescuePhase, RescueTelemetry } from '../../types/environment';
import { PORT_DOCKING_ZONE } from '../environment/PortSystem';
import type { SkyLightingState } from '../environment/SkySystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';
import { RESCUE_FEE_VND, SEA_REFUEL_FEE_VND } from './EconomyResourceSystem';

const SAR_APPROACH_SPEED_MS = 7.4; // Brisk ~14.4 knots response speed during approach/departure
const SAR_TOW_SPEED_MS = 3.95; // Steady ~7.7 knots towing speed over live waves
const SAR_FINAL_BERTH_SPEED_MS = 2.3;
const SAR_SPAWN_DISTANCE = 108;
const SAR_DEPART_DISTANCE = 135;

const REFUEL_DURATION_SEC = 4.0;
const HOOKING_DURATION_SEC = 1.6;
const FAST_FORWARD_UNLOCK_SEC = 6.0;
const TOW_LINE_LENGTH_METERS = 18.5;

// Catenary 3D Tow Rope mesh parameters (12 segments × 6 radial sides = 144 tris, 1 draw call)
const ROPE_SEGMENTS = 12;
const ROPE_RADIAL_SIDES = 6;
const ROPE_RADIUS = 0.055;

// Local mount points on SAR-37 (~13m tug: bow = -Z, stern = +Z)
const SAR_STERN_BITT_LOCAL = new THREE.Vector3(0, 1.5, 5.4);
const SAR_BEACON_LOCAL = new THREE.Vector3(0, 4.65, -0.6);

/**
 * Reusable Towable Target interface so Stage 5 Multiplayer vessels can share
 * the exact same attachTowTarget() / detachTow() cable physics & visuals.
 */
export interface TowableVesselTarget {
  getPosition: () => { x: number; z: number; yaw: number };
  getBowAttachWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  applyTowMotion: (x: number, z: number, yaw: number, forwardSpeed: number) => void;
}

export interface RescueCallbacks {
  onSeaRefuelComplete: () => void;
  onTowComplete: (wasHullFailure: boolean) => void;
}

interface Waypoint2D {
  x: number;
  z: number;
}

function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function prepForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  if (!nonIdx.getAttribute('normal')) nonIdx.computeVertexNormals();
  if (!nonIdx.getAttribute('uv')) {
    const count = nonIdx.getAttribute('position').count;
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const key of Object.keys(nonIdx.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      nonIdx.deleteAttribute(key);
    }
  }
  return nonIdx;
}

function mergePrepared(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('RescueSystem: failed to merge geometries');
  return merged;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(x, y, z);
  return prepForMerge(g);
}

function makeCyl(
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(x, y, z);
  return prepForMerge(g);
}

/** Creates bold maritime rescue side livery texture with diagonal SAR stripes & "SAR-37" lettering. */
function createSarSideLiveryTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Deep Vietnamese Maritime SAR Orange hull coat
    ctx.fillStyle = '#d9480f';
    ctx.fillRect(0, 0, w, h);

    // Subtle weathered panel seam & lower dark boot-topping waterline
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, h - 22, w, 22);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, h - 28, w, 6);

    // Classic diagonal SAR rescue chevron stripes near forward quarter
    ctx.save();
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(95, 0);
    ctx.lineTo(138, 0);
    ctx.lineTo(106, h - 28);
    ctx.lineTo(63, h - 28);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath();
    ctx.moveTo(146, 0);
    ctx.lineTo(168, 0);
    ctx.lineTo(136, h - 28);
    ctx.lineTo(114, h - 28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Bold "SAR-37" hull lettering
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 62px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = 4;
    ctx.strokeText('SAR-37', 330, 56);
    ctx.fillText('SAR-37', 330, 56);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Creates an orange rotating beacon halo sprite texture visible from afar at night. */
function createOrangeBeaconHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, 'rgba(255, 245, 210, 1.0)');
    g.addColorStop(0.18, 'rgba(255, 152, 32, 0.92)');
    g.addColorStop(0.48, 'rgba(249, 115, 22, 0.35)');
    g.addColorStop(1.0, 'rgba(234, 88, 12, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Checks whether a 2D sea point is safely clear of Lạch Quèn land, piers, and breakwaters. */
function isSafeOpenWater(x: number, z: number): boolean {
  // Quay apron & southern coastal headland
  if (z > 132) return false;
  // Main Pier bounding box + safety buffer (actual pier: x in [9.6, 18.4], z in [97.8, 144.2])
  if (x > 2 && x < 28 && z > 86 && z < 152) return false;
  // West Breakwater bounding box + safety buffer (actual: x in [-50, -39], z in [96, 152])
  if (x > -58 && x < -31 && z > 84 && z < 156) return false;
  // Headland circles + buffer
  if (Math.hypot(x - 12, z - 205) < 76) return false;
  if (Math.hypot(x - 58, z - 185) < 46) return false;
  return true;
}

/**
 * 3D Maritime Rescue & Towing System — Vessel "SAR-37" (< 2,800 tris, 7 draw calls):
 *   - Mode A (REFUEL_AT_SEA): approaches alongside player beam, pumps emergency diesel in 4s, departs
 *   - Mode B (TOW_TO_PORT): aligns ahead of player bow, hooks 3D catenary tow rope, tows smoothly over
 *     live Gerstner waves along a collision-free route into Lạch Quèn berth (with optional Fast-Forward after 6s)
 *   - Exposes reusable attachTowTarget() / detachTow() API ready for Stage 5 Multiplayer towing.
 */
export class RescueSystem {
  private readonly scene: THREE.Scene;
  private readonly callbacks: RescueCallbacks;

  private readonly sarRoot: THREE.Group;
  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];
  private readonly ownedTexs: THREE.Texture[] = [];

  // SAR-37 beacon & searchlight visuals
  private readonly beaconHaloSprite: THREE.Sprite;
  private readonly beaconHaloMat: THREE.SpriteMaterial;
  private readonly beaconEmissiveMat: THREE.MeshStandardMaterial;
  private readonly searchlightMat: THREE.MeshBasicMaterial;
  private readonly searchlightMesh: THREE.Mesh;

  // Dynamic 12-segment 3D catenary tow cable (1 draw call, zero per-frame allocation)
  private readonly ropeGeo: THREE.BufferGeometry;
  private readonly ropePosAttr: THREE.BufferAttribute;
  private readonly ropeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

  // Simulation state
  private mode: RescueMode = 'NONE';
  private phase: RescuePhase = 'IDLE';
  private wasHullFailureTow = false;

  private sarX = 0;
  private sarZ = 0;
  private sarYaw = 0;
  private sarSpeed = 0;

  private phaseTimer = 0;
  private towElapsedSeconds = 0;
  private distanceMeters = 0;
  private refuelTargetOffsetX = 10.5;
  private refuelTargetOffsetZ = 0;
  private currentSagMeters = 2.2;

  private waypoints: Waypoint2D[] = [];
  private waypointIndex = 0;
  private attachedTarget: TowableVesselTarget | null = null;

  // Scratch vectors (zero GC in loop)
  private readonly scratchSternPos = new THREE.Vector3();
  private readonly scratchBowPos = new THREE.Vector3();
  private readonly scratchTan = new THREE.Vector3();
  private readonly scratchSide = new THREE.Vector3();
  private readonly scratchUp = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly fallbackSide = new THREE.Vector3(1, 0, 0);
  private readonly ropeCenters: THREE.Vector3[] = Array.from(
    { length: ROPE_SEGMENTS + 1 },
    () => new THREE.Vector3(),
  );

  constructor(scene: THREE.Scene, callbacks: RescueCallbacks) {
    this.scene = scene;
    this.callbacks = callbacks;

    this.sarRoot = new THREE.Group();
    this.sarRoot.name = 'sar_37_rescue_vessel';
    this.sarRoot.rotation.order = 'YXZ';
    this.sarRoot.visible = false;
    this.scene.add(this.sarRoot);

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.ownedGeos.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.ownedMats.push(m);
      return m;
    };
    const trackTex = <T extends THREE.Texture>(t: T): T => {
      this.ownedTexs.push(t);
      return t;
    };

    // -------------------------------------------------------------------------
    // 1. SAR-37 Rescue Orange Hull (~13m long, ~3.8m wide) + Un-mirrored "SAR-37" Side Plates
    // -------------------------------------------------------------------------
    const hullParts: THREE.BufferGeometry[] = [
      // Main mid/aft hull block (y: -0.95..+1.05, z: -2.5..+6.1)
      makeBox(3.75, 2.0, 8.6, 0, 0.05, 1.8),
      // Tapered sturdy tug bow wedge (z: -6.5..-2.4)
      makeCyl(0.45, 2.15, 4.4, 6, 0, 0.25, -4.5, -Math.PI / 2, Math.PI / 6, 0),
      // Raised bow forecastle bulwark for breaking heavy offshore waves
      makeBox(3.45, 0.52, 3.6, 0, 1.3, -2.5),
      // Port & Starboard working deck side bulwarks
      makeBox(0.24, 0.55, 8.0, -1.78, 1.28, 2.0),
      makeBox(0.24, 0.55, 8.0, 1.78, 1.28, 2.0),
      makeBox(3.75, 0.55, 0.24, 0, 1.28, 5.95),
    ];
    const hullGeo = trackGeo(mergePrepared(hullParts));
    const hullMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9480f, // Vietnamese SAR Rescue Orange
        roughness: 0.52,
        metalness: 0.14,
        envMapIntensity: 0.72,
      }),
    );
    const hullMesh = new THREE.Mesh(hullGeo, hullMat);
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    this.sarRoot.add(hullMesh);

    // Side Livery Plates ("SAR-37" + white/blue rescue chevron readable left-to-right on BOTH sides)
    const sideTex = trackTex(createSarSideLiveryTexture());
    const stbdPlate = new THREE.PlaneGeometry(7.2, 1.32);
    stbdPlate.rotateY(Math.PI / 2); // Faces +X (starboard)
    stbdPlate.translate(1.91, 0.52, 1.4);

    const portPlate = new THREE.PlaneGeometry(7.2, 1.32);
    portPlate.rotateY(-Math.PI / 2); // Faces -X (port)
    portPlate.translate(-1.91, 0.52, 1.4);

    const liveryGeo = trackGeo(mergePrepared([prepForMerge(stbdPlate), prepForMerge(portPlate)]));
    const liveryMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: sideTex,
        roughness: 0.48,
        metalness: 0.12,
        envMapIntensity: 0.72,
      }),
    );
    const liveryMesh = new THREE.Mesh(liveryGeo, liveryMat);
    this.sarRoot.add(liveryMesh);

    // -------------------------------------------------------------------------
    // 2. White Rescue Superstructure Cabin, Mast & Radar Bar (1 draw call)
    // -------------------------------------------------------------------------
    const whiteParts: THREE.BufferGeometry[] = [
      // Lower deckhouse
      makeBox(2.85, 1.55, 4.1, 0, 1.82, -0.7),
      // Upper bridge wheelhouse with classic forward-leaning glare roof
      makeBox(2.6, 1.15, 3.1, 0, 3.05, -0.85),
      makeBox(2.95, 0.14, 3.85, 0, 3.68, -0.95),
      // Roof radar arch & mast
      makeCyl(0.06, 0.09, 1.55, 6, 0, 4.45, -0.25),
      makeBox(1.25, 0.08, 0.14, 0, 4.95, -0.25), // Radar scanner bar
      // Rescue orange-white cabin trim stripe
      makeBox(2.92, 0.16, 4.18, 0, 2.38, -0.7),
    ];
    const whiteGeo = trackGeo(mergePrepared(whiteParts));
    const whiteMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeff3f8,
        roughness: 0.45,
        metalness: 0.1,
        envMapIntensity: 0.75,
      }),
    );
    const whiteMesh = new THREE.Mesh(whiteGeo, whiteMat);
    whiteMesh.castShadow = true;
    whiteMesh.receiveShadow = true;
    this.sarRoot.add(whiteMesh);

    // -------------------------------------------------------------------------
    // 3. Dark Steel Hardware, Bridge Windows, Tire Fenders & Heavy Towing Bitt (1 draw call)
    // -------------------------------------------------------------------------
    const darkParts: THREE.BufferGeometry[] = [
      // Non-slip dark grey aft working deck
      makeBox(3.45, 0.12, 5.2, 0, 1.05, 3.3),
      // Tinted bridge windows (front & sides)
      makeBox(2.35, 0.62, 0.08, 0, 3.12, -2.41),
      makeBox(0.08, 0.58, 2.2, 1.31, 3.12, -0.85),
      makeBox(0.08, 0.58, 2.2, -1.31, 3.12, -0.85),
      // Twin tug exhaust stacks behind cabin
      makeCyl(0.14, 0.16, 2.1, 7, -0.85, 2.8, 1.45),
      makeCyl(0.14, 0.16, 2.1, 7, 0.85, 2.8, 1.45),
      // Heavy steel H-shaped stern towing bitt + tow winch drum
      makeCyl(0.16, 0.18, 0.9, 7, -0.42, 1.45, 5.15),
      makeCyl(0.16, 0.18, 0.9, 7, 0.42, 1.45, 5.15),
      makeBox(1.25, 0.18, 0.22, 0, 1.65, 5.15),
      makeCyl(0.32, 0.32, 1.0, 8, 0, 1.38, 3.85, 0, 0, Math.PI / 2),
      // Heavy bow rubber push-knee fender
      makeBox(1.1, 1.45, 0.55, 0, 0.55, -6.55),
    ];
    // 8 black rubber tire fenders along both sides of SAR-37
    for (const tz of [-1.2, 1.0, 3.2, 5.0]) {
      const tL = new THREE.TorusGeometry(0.32, 0.12, 6, 10);
      tL.rotateY(Math.PI / 2);
      tL.translate(-1.95, 0.72, tz);
      darkParts.push(prepForMerge(tL));

      const tR = new THREE.TorusGeometry(0.32, 0.12, 6, 10);
      tR.rotateY(Math.PI / 2);
      tR.translate(1.95, 0.72, tz);
      darkParts.push(prepForMerge(tR));
    }

    const darkGeo = trackGeo(mergePrepared(darkParts));
    const darkMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e242d,
        roughness: 0.68,
        metalness: 0.35,
        envMapIntensity: 0.65,
      }),
    );
    const darkMesh = new THREE.Mesh(darkGeo, darkMat);
    darkMesh.castShadow = true;
    this.sarRoot.add(darkMesh);

    // -------------------------------------------------------------------------
    // 4. Roof Rotating Orange Warning Beacon + Bow Headlight Lenses + Halo Sprite
    // -------------------------------------------------------------------------
    const beaconParts: THREE.BufferGeometry[] = [
      makeCyl(0.18, 0.2, 0.34, 8, SAR_BEACON_LOCAL.x, SAR_BEACON_LOCAL.y - 0.12, SAR_BEACON_LOCAL.z),
      // Twin forward searchlight lenses on cabin brow
      makeBox(0.32, 0.18, 0.12, -0.82, 3.52, -2.55),
      makeBox(0.32, 0.18, 0.12, 0.82, 3.52, -2.55),
    ];
    const beaconGeo = trackGeo(mergePrepared(beaconParts));
    this.beaconEmissiveMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff922b,
        emissive: 0xff6b00,
        emissiveIntensity: 3.5,
        roughness: 0.2,
      }),
    );
    const beaconMesh = new THREE.Mesh(beaconGeo, this.beaconEmissiveMat);
    this.sarRoot.add(beaconMesh);

    const haloTex = trackTex(createOrangeBeaconHaloTexture());
    this.beaconHaloMat = trackMat(
      new THREE.SpriteMaterial({
        map: haloTex,
        color: 0xff8c1a,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    this.beaconHaloSprite = new THREE.Sprite(this.beaconHaloMat);
    this.beaconHaloSprite.position.copy(SAR_BEACON_LOCAL);
    this.beaconHaloSprite.scale.set(4.5, 4.5, 1);
    this.beaconHaloSprite.renderOrder = 5;
    this.sarRoot.add(this.beaconHaloSprite);

    // Subtle bow searchlight cone for dramatic night rescue approach
    const slGeo = trackGeo(new THREE.CylinderGeometry(0.3, 3.2, 24, 12, 1, true));
    slGeo.rotateX(Math.PI / 2);
    slGeo.translate(0, 2.3, -14.5);
    this.searchlightMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfff0c2,
        transparent: true,
        opacity: 0.11,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.searchlightMesh = new THREE.Mesh(slGeo, this.searchlightMat);
    this.searchlightMesh.renderOrder = 4;
    this.sarRoot.add(this.searchlightMesh);

    // -------------------------------------------------------------------------
    // 5. Dynamic 12-Segment 3D Catenary Tow Rope (BufferGeometry Tube, 1 draw call)
    // -------------------------------------------------------------------------
    const ringCount = ROPE_SEGMENTS + 1;
    const vertCount = ringCount * ROPE_RADIAL_SIDES;
    const ropePositions = new Float32Array(vertCount * 3);
    const ropeIndices: number[] = [];

    for (let seg = 0; seg < ROPE_SEGMENTS; seg++) {
      const r0 = seg * ROPE_RADIAL_SIDES;
      const r1 = (seg + 1) * ROPE_RADIAL_SIDES;
      for (let side = 0; side < ROPE_RADIAL_SIDES; side++) {
        const nextSide = (side + 1) % ROPE_RADIAL_SIDES;
        const a = r0 + side;
        const b = r0 + nextSide;
        const c = r1 + side;
        const d = r1 + nextSide;
        ropeIndices.push(a, c, b, b, c, d);
      }
    }

    this.ropeGeo = trackGeo(new THREE.BufferGeometry());
    this.ropePosAttr = new THREE.BufferAttribute(ropePositions, 3);
    this.ropePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.ropeGeo.setAttribute('position', this.ropePosAttr);
    this.ropeGeo.setIndex(ropeIndices);

    const ropeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9b36c, // Heavy braided maritime polypropylene/manila towing hawser
        emissive: 0x3b2c10,
        emissiveIntensity: 0.35,
        roughness: 0.85,
        metalness: 0.05,
      }),
    );
    this.ropeMesh = new THREE.Mesh(this.ropeGeo, ropeMat);
    this.ropeMesh.name = 'sar_37_tow_rope';
    this.ropeMesh.frustumCulled = false;
    this.ropeMesh.visible = false;
    this.scene.add(this.ropeMesh);
  }

  /** Reusable multiplayer-ready hook API: attaches any towable vessel target behind SAR-37. */
  public attachTowTarget(target: TowableVesselTarget): void {
    this.attachedTarget = target;
    this.ropeMesh.visible = true;
  }

  /** Cleanly detaches tow cable & hides 3D catenary hawser. */
  public detachTow(): void {
    this.attachedTarget = null;
    this.ropeMesh.visible = false;
  }

  public isActive(): boolean {
    return this.phase !== 'IDLE';
  }

  public isControllingPlayer(): boolean {
    return (
      this.phase === 'REFUELING' ||
      this.phase === 'HOOKING' ||
      this.phase === 'TOWING' ||
      (this.phase === 'APPROACHING' && this.mode === 'TOW_TO_PORT')
    );
  }

  /** Dispatches SAR-37 for Mode A: Emergency At-Sea Diesel Refueling. */
  public startRefuelAtSea(playerTarget: TowableVesselTarget): boolean {
    if (this.phase !== 'IDLE') return false;
    const p = playerTarget.getPosition();

    this.mode = 'REFUEL_AT_SEA';
    this.phase = 'APPROACHING';
    this.wasHullFailureTow = false;
    this.phaseTimer = 0;
    this.towElapsedSeconds = 0;
    this.attachedTarget = playerTarget;
    this.ropeMesh.visible = false;

    // Pick safe starboard or port parallel station ~10m alongside player beam
    const rightX = Math.cos(p.yaw);
    const rightZ = -Math.sin(p.yaw);
    const stbdX = p.x + rightX * 10.5;
    const stbdZ = p.z + rightZ * 10.5;
    if (isSafeOpenWater(stbdX, stbdZ)) {
      this.refuelTargetOffsetX = rightX * 10.5;
      this.refuelTargetOffsetZ = rightZ * 10.5;
    } else {
      this.refuelTargetOffsetX = -rightX * 10.5;
      this.refuelTargetOffsetZ = -rightZ * 10.5;
    }

    this.spawnSarAtSafeSeaPoint(p.x, p.z);
    return true;
  }

  /** Dispatches SAR-37 for Mode B: Real 3D Catenary Towing back to Cảng cá Lạch Quèn. */
  public startTowToPort(playerTarget: TowableVesselTarget, isHullFailure = false): boolean {
    if (this.phase !== 'IDLE') return false;
    const p = playerTarget.getPosition();

    this.mode = 'TOW_TO_PORT';
    this.phase = 'APPROACHING';
    this.wasHullFailureTow = isHullFailure;
    this.phaseTimer = 0;
    this.towElapsedSeconds = 0;
    this.attachedTarget = playerTarget;
    this.ropeMesh.visible = false;
    this.currentSagMeters = 2.4;

    this.waypoints = this.buildSafePortWaypoints(p.x, p.z);
    this.waypointIndex = 0;

    this.spawnSarAtSafeSeaPoint(p.x, p.z);
    return true;
  }

  /** Optional Fast-Forward after 6s of towing: glides smoothly into final Lạch Quèn berth approach. */
  public fastForwardTow(): boolean {
    if (
      this.mode !== 'TOW_TO_PORT' ||
      this.phase !== 'TOWING' ||
      this.towElapsedSeconds < FAST_FORWARD_UNLOCK_SEC ||
      !this.attachedTarget
    ) {
      return false;
    }

    // Place both vessels aligned straight down the sheltered channel right before berth (smooth 4.5s finish!)
    this.sarX = PORT_DOCKING_ZONE.centerX;
    this.sarZ = 115.0;
    this.sarYaw = Math.PI; // Facing South (+Z) into berth
    this.sarSpeed = SAR_FINAL_BERTH_SPEED_MS;

    this.attachedTarget.applyTowMotion(
      PORT_DOCKING_ZONE.centerX,
      96.5,
      Math.PI,
      SAR_FINAL_BERTH_SPEED_MS,
    );

    this.waypoints = [{ x: PORT_DOCKING_ZONE.centerX, z: 132.0 }];
    this.waypointIndex = 0;
    return true;
  }

  private spawnSarAtSafeSeaPoint(playerX: number, playerZ: number): void {
    // Prefer spawning toward the harbor direction so SAR-37 looks like it sailed out from Lạch Quèn
    const toPortAngle = Math.atan2(PORT_DOCKING_ZONE.centerX - playerX, PORT_DOCKING_ZONE.centerZ - playerZ);
    const candidateOffsets = [0, 0.55, -0.55, 1.15, -1.15, Math.PI, Math.PI * 0.5, -Math.PI * 0.5];

    let spawnX = playerX;
    let spawnZ = playerZ - SAR_SPAWN_DISTANCE;

    for (const off of candidateOffsets) {
      const ang = toPortAngle + off;
      const cx = playerX + Math.sin(ang) * SAR_SPAWN_DISTANCE;
      const cz = playerZ + Math.cos(ang) * SAR_SPAWN_DISTANCE;
      if (isSafeOpenWater(cx, cz)) {
        spawnX = cx;
        spawnZ = cz;
        break;
      }
    }

    this.sarX = spawnX;
    this.sarZ = spawnZ;
    // Bow is -Z => yaw pointing from SAR toward player: atan2(-(px - sx), -(pz - sz))
    this.sarYaw = Math.atan2(-(playerX - spawnX), -(playerZ - spawnZ));
    this.sarSpeed = SAR_APPROACH_SPEED_MS * 0.65;
    this.sarRoot.visible = true;
  }

  private buildSafePortWaypoints(playerX: number, playerZ: number): Waypoint2D[] {
    const berthStop: Waypoint2D = { x: PORT_DOCKING_ZONE.centerX, z: 132.0 };
    const preBerth: Waypoint2D = { x: PORT_DOCKING_ZONE.centerX, z: 92.0 };
    const harborGate: Waypoint2D = { x: PORT_DOCKING_ZONE.centerX, z: 54.0 };

    // Already inside the safe harbor channel north of the berth
    if (playerX >= -28 && playerX <= 8 && playerZ >= 72 && playerZ <= 126) {
      return [berthStop];
    }

    const pts: Waypoint2D[] = [];
    // If south/east of pier or west of breakwater, pull north into clear offshore water first
    if (playerZ > 64 && (playerX > 8 || playerX < -28)) {
      pts.push({ x: playerX, z: 42.0 });
    }
    if (playerZ < 76) {
      pts.push(harborGate);
    }
    pts.push(preBerth, berthStop);
    return pts;
  }

  private beginDeparture(fromHarbor: boolean): void {
    this.phase = 'DEPARTING';
    this.phaseTimer = 0;
    this.detachTow();

    if (fromHarbor) {
      // Turn cleanly west of player berth then sail north out of harbor channel (zero pier clipping!)
      this.waypoints = [
        { x: -17.0, z: 112.0 },
        { x: -19.0, z: 52.0 },
        { x: -24.0, z: -120.0 },
      ];
    } else {
      // Turn smoothly away into open sea
      const awayX = this.sarX - Math.sin(this.sarYaw + 0.7) * 180;
      const awayZ = this.sarZ - Math.cos(this.sarYaw + 0.7) * 180;
      this.waypoints = [{ x: awayX, z: awayZ }];
    }
    this.waypointIndex = 0;
  }

  private steerSarToward(targetX: number, targetZ: number, desiredSpeed: number, dt: number): number {
    const dx = targetX - this.sarX;
    const dz = targetZ - this.sarZ;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.25) {
      const targetYaw = Math.atan2(-dx, -dz);
      const yawDiff = wrapAngleRad(targetYaw - this.sarYaw);
      const maxTurn = 1.25 * dt;
      this.sarYaw = wrapAngleRad(this.sarYaw + THREE.MathUtils.clamp(yawDiff, -maxTurn, maxTurn));
    }

    const speedLerp = 1 - Math.exp(-2.2 * dt);
    this.sarSpeed += (desiredSpeed - this.sarSpeed) * speedLerp;

    const fwdX = -Math.sin(this.sarYaw);
    const fwdZ = -Math.cos(this.sarYaw);
    this.sarX += fwdX * this.sarSpeed * dt;
    this.sarZ += fwdZ * this.sarSpeed * dt;
    return dist;
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    waveIntensity: number,
    lighting: SkyLightingState,
    playerTarget: TowableVesselTarget,
  ): void {
    if (this.phase === 'IDLE') return;

    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    const p = playerTarget.getPosition();

    // -------------------------------------------------------------------------
    // State Machine
    // -------------------------------------------------------------------------
    if (this.phase === 'APPROACHING') {
      if (this.mode === 'REFUEL_AT_SEA') {
        const goalX = p.x + this.refuelTargetOffsetX;
        const goalZ = p.z + this.refuelTargetOffsetZ;
        const dist = Math.hypot(goalX - this.sarX, goalZ - this.sarZ);
        this.distanceMeters = Math.hypot(p.x - this.sarX, p.z - this.sarZ);

        const desiredSpeed = dist < 24 ? THREE.MathUtils.lerp(1.4, SAR_APPROACH_SPEED_MS, dist / 24) : SAR_APPROACH_SPEED_MS;
        this.steerSarToward(goalX, goalZ, desiredSpeed, clampedDt);

        if (dist < 3.4) {
          this.phase = 'REFUELING';
          this.phaseTimer = 0;
        }
      } else if (this.mode === 'TOW_TO_PORT') {
        // Position SAR-37 ~18m ahead of the player boat along the direction toward the first waypoint
        const firstWp = this.waypoints[0] ?? { x: PORT_DOCKING_ZONE.centerX, z: 132.0 };
        let dirX = firstWp.x - p.x;
        let dirZ = firstWp.z - p.z;
        const dirLen = Math.hypot(dirX, dirZ);
        if (dirLen > 0.1) {
          dirX /= dirLen;
          dirZ /= dirLen;
        } else {
          dirX = 0;
          dirZ = 1;
        }

        const goalX = p.x + dirX * 18.0;
        const goalZ = p.z + dirZ * 18.0;
        const dist = Math.hypot(goalX - this.sarX, goalZ - this.sarZ);
        this.distanceMeters = Math.hypot(p.x - this.sarX, p.z - this.sarZ);

        const desiredSpeed = dist < 24 ? THREE.MathUtils.lerp(1.5, SAR_APPROACH_SPEED_MS, dist / 24) : SAR_APPROACH_SPEED_MS;
        this.steerSarToward(goalX, goalZ, desiredSpeed, clampedDt);

        if (dist < 4.5) {
          this.phase = 'HOOKING';
          this.phaseTimer = 0;
          this.attachTowTarget(playerTarget);
          this.currentSagMeters = 2.4;
        }
      }
    } else if (this.phase === 'REFUELING') {
      // Match player heading & drift smoothly to a standstill alongside player
      this.sarSpeed *= Math.exp(-3.2 * clampedDt);
      const yawDiff = wrapAngleRad(p.yaw - this.sarYaw);
      this.sarYaw = wrapAngleRad(this.sarYaw + yawDiff * (1 - Math.exp(-2.8 * clampedDt)));
      this.distanceMeters = Math.hypot(p.x - this.sarX, p.z - this.sarZ);

      this.phaseTimer += clampedDt;
      if (this.phaseTimer >= REFUEL_DURATION_SEC) {
        this.callbacks.onSeaRefuelComplete();
        this.beginDeparture(false);
      }
    } else if (this.phase === 'HOOKING') {
      // Align SAR-37 cleanly toward the harbor waypoint while deckhands secure the towing hawser
      this.sarSpeed *= Math.exp(-3.5 * clampedDt);
      const wp = this.waypoints[this.waypointIndex] ?? { x: PORT_DOCKING_ZONE.centerX, z: 132.0 };
      const targetYaw = Math.atan2(-(wp.x - this.sarX), -(wp.z - this.sarZ));
      this.sarYaw = wrapAngleRad(
        this.sarYaw + wrapAngleRad(targetYaw - this.sarYaw) * (1 - Math.exp(-3.0 * clampedDt)),
      );
      this.currentSagMeters = THREE.MathUtils.lerp(this.currentSagMeters, 2.2, 1 - Math.exp(-4 * clampedDt));

      this.phaseTimer += clampedDt;
      if (this.phaseTimer >= HOOKING_DURATION_SEC) {
        this.phase = 'TOWING';
        this.phaseTimer = 0;
        this.towElapsedSeconds = 0;
      }
    } else if (this.phase === 'TOWING') {
      this.towElapsedSeconds += clampedDt;
      const wp = this.waypoints[this.waypointIndex];
      const isFinalLeg = this.waypointIndex >= this.waypoints.length - 1;
      const distToWp = Math.hypot(wp.x - this.sarX, wp.z - this.sarZ);
      const desiredSpeed =
        isFinalLeg && distToWp < 26
          ? THREE.MathUtils.lerp(1.4, SAR_TOW_SPEED_MS, distToWp / 26)
          : SAR_TOW_SPEED_MS;

      this.steerSarToward(wp.x, wp.z, desiredSpeed, clampedDt);

      // Pull taut catenary sag smoothly as SAR-37 builds tow-line tension
      const targetSag = THREE.MathUtils.lerp(1.9, 0.36, THREE.MathUtils.clamp(this.sarSpeed / SAR_TOW_SPEED_MS, 0, 1));
      this.currentSagMeters += (targetSag - this.currentSagMeters) * (1 - Math.exp(-3.5 * clampedDt));

      // Apply live wave-riding tow tension to attached player boat
      if (this.attachedTarget) {
        const sarSternX = this.sarX + Math.sin(this.sarYaw) * 5.4;
        const sarSternZ = this.sarZ + Math.cos(this.sarYaw) * 5.4;
        const cur = this.attachedTarget.getPosition();
        const toSternX = sarSternX - cur.x;
        const toSternZ = sarSternZ - cur.z;
        const cableDist = Math.hypot(toSternX, toSternZ);

        // Player bow turns naturally toward the towing hawser direction
        const desiredBowYaw = Math.atan2(-toSternX, -toSternZ);
        const nextYaw = wrapAngleRad(
          cur.yaw + wrapAngleRad(desiredBowYaw - cur.yaw) * (1 - Math.exp(-2.8 * clampedDt)),
        );

        let nextX = cur.x;
        let nextZ = cur.z;
        let towForwardSpeed = 0;
        if (cableDist > TOW_LINE_LENGTH_METERS && cableDist > 0.1) {
          const pullDist = Math.min(cableDist - TOW_LINE_LENGTH_METERS, (this.sarSpeed + 1.4) * clampedDt);
          const nx = toSternX / cableDist;
          const nz = toSternZ / cableDist;
          nextX += nx * pullDist;
          nextZ += nz * pullDist;
          towForwardSpeed = clampedDt > 1e-4 ? pullDist / clampedDt : this.sarSpeed;
        }
        this.attachedTarget.applyTowMotion(nextX, nextZ, nextYaw, towForwardSpeed);
      }

      const pNow = playerTarget.getPosition();
      this.distanceMeters = Math.hypot(
        PORT_DOCKING_ZONE.centerX - pNow.x,
        PORT_DOCKING_ZONE.centerZ - pNow.z,
      );

      // Advance waypoints or finish upon entering Lạch Quèn docking zone
      if (!isFinalLeg && distToWp < 12.0) {
        this.waypointIndex += 1;
      } else if (isFinalLeg && (distToWp < 4.0 || this.distanceMeters < 8.5)) {
        const hullFail = this.wasHullFailureTow;
        this.callbacks.onTowComplete(hullFail);
        this.beginDeparture(true);
      }
    } else if (this.phase === 'DEPARTING') {
      this.phaseTimer += clampedDt;
      const wp = this.waypoints[this.waypointIndex];
      if (wp) {
        const distWp = this.steerSarToward(wp.x, wp.z, SAR_APPROACH_SPEED_MS, clampedDt);
        if (distWp < 12.0 && this.waypointIndex < this.waypoints.length - 1) {
          this.waypointIndex += 1;
        }
      }
      const distFromPlayer = Math.hypot(this.sarX - p.x, this.sarZ - p.z);
      this.distanceMeters = distFromPlayer;
      if (distFromPlayer >= SAR_DEPART_DISTANCE || this.phaseTimer > 24.0) {
        this.resetToIdle();
        return;
      }
    }

    // -------------------------------------------------------------------------
    // Update SAR-37 3D Wave Heave, Pitch & Roll (rides real Gerstner waves!)
    // -------------------------------------------------------------------------
    const waveCenter = getWaveHeightAndNormal(this.sarX, this.sarZ, elapsedSeconds, waveIntensity);
    const fwdX = -Math.sin(this.sarYaw);
    const fwdZ = -Math.cos(this.sarYaw);
    const rightX = Math.cos(this.sarYaw);
    const rightZ = -Math.sin(this.sarYaw);

    const bowH = getWaveHeightAndNormal(
      this.sarX + fwdX * 5.0,
      this.sarZ + fwdZ * 5.0,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const sternH = getWaveHeightAndNormal(
      this.sarX - fwdX * 5.0,
      this.sarZ - fwdZ * 5.0,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const stbdH = getWaveHeightAndNormal(
      this.sarX + rightX * 1.8,
      this.sarZ + rightZ * 1.8,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const portH = getWaveHeightAndNormal(
      this.sarX - rightX * 1.8,
      this.sarZ - rightZ * 1.8,
      elapsedSeconds,
      waveIntensity,
    ).height;

    const pitch = THREE.MathUtils.clamp(Math.atan2(bowH - sternH, 10.0) * 0.78, -0.26, 0.26);
    const roll = THREE.MathUtils.clamp(Math.atan2(stbdH - portH, 3.6) * 0.72, -0.32, 0.32);

    this.sarRoot.position.set(this.sarX, waveCenter.height - 0.12, this.sarZ);
    this.sarRoot.rotation.set(pitch, this.sarYaw, roll);
    this.sarRoot.updateMatrixWorld(true);

    // Rotating amber SAR warning beacon flash + night bow searchlight cone
    const strobe = 0.52 + 0.48 * Math.pow(Math.max(0, Math.sin(elapsedSeconds * 7.8)), 2);
    const nightBoost = lighting.nightFactor;
    this.beaconEmissiveMat.emissiveIntensity = (2.4 + 3.2 * strobe) * (0.7 + 0.55 * nightBoost);
    const haloScale = THREE.MathUtils.lerp(2.8, 6.2, nightBoost) * (0.78 + 0.42 * strobe);
    this.beaconHaloSprite.scale.set(haloScale, haloScale, 1);
    this.beaconHaloMat.opacity = (0.55 + 0.45 * strobe) * THREE.MathUtils.lerp(0.65, 1.0, nightBoost);

    this.searchlightMesh.visible = nightBoost > 0.15;
    this.searchlightMat.opacity = nightBoost * 0.13;

    // Update Dynamic 3D Catenary Tow Rope Mesh (also re-synced after boat buoyancy in GameEngine)
    this.syncTowRopeVisual(elapsedSeconds, waveIntensity);
  }

  /** Re-syncs the 3D catenary tow cable right after player BuoyancySystem updates matrixWorld (0-frame lag). */
  public syncTowRopeVisual(elapsedSeconds: number, waveIntensity: number): void {
    if (!this.ropeMesh.visible || !this.attachedTarget) return;
    this.scratchSternPos.copy(SAR_STERN_BITT_LOCAL).applyMatrix4(this.sarRoot.matrixWorld);
    this.attachedTarget.getBowAttachWorldPosition(this.scratchBowPos);
    this.updateCatenaryRopeGeometry(
      this.scratchSternPos,
      this.scratchBowPos,
      this.currentSagMeters,
      elapsedSeconds,
      waveIntensity,
    );
  }

  private updateCatenaryRopeGeometry(
    start: THREE.Vector3,
    end: THREE.Vector3,
    sagMeters: number,
    elapsedSeconds: number,
    waveIntensity: number,
  ): void {
    // 1. Evaluate 13 parabolic catenary centerline points with wave-clearance clamp
    for (let i = 0; i <= ROPE_SEGMENTS; i++) {
      const t = i / ROPE_SEGMENTS;
      const c = this.ropeCenters[i];
      c.lerpVectors(start, end, t);
      const sag = 4 * t * (1 - t) * sagMeters;
      c.y -= sag;

      // Prevent slack cable from plunging far beneath the ocean surface
      if (i > 0 && i < ROPE_SEGMENTS) {
        const wy = getWaveHeightAndNormal(c.x, c.z, elapsedSeconds, waveIntensity).height;
        if (c.y < wy - 0.15) {
          c.y = wy - 0.15;
        }
      }
    }

    // 2. Extrude 6-sided cylindrical cross-section around each centerline ring
    const posArr = this.ropePosAttr.array as Float32Array;
    for (let i = 0; i <= ROPE_SEGMENTS; i++) {
      const pPrev = this.ropeCenters[Math.max(0, i - 1)];
      const pNext = this.ropeCenters[Math.min(ROPE_SEGMENTS, i + 1)];
      this.scratchTan.subVectors(pNext, pPrev);
      if (this.scratchTan.lengthSq() < 1e-6) {
        this.scratchTan.set(0, 0, 1);
      } else {
        this.scratchTan.normalize();
      }

      this.scratchSide.crossVectors(this.scratchTan, this.worldUp);
      if (this.scratchSide.lengthSq() < 1e-4) {
        this.scratchSide.crossVectors(this.scratchTan, this.fallbackSide);
      }
      this.scratchSide.normalize();
      this.scratchUp.crossVectors(this.scratchSide, this.scratchTan).normalize();

      const center = this.ropeCenters[i];
      for (let s = 0; s < ROPE_RADIAL_SIDES; s++) {
        const ang = (s / ROPE_RADIAL_SIDES) * Math.PI * 2;
        const cosA = Math.cos(ang) * ROPE_RADIUS;
        const sinA = Math.sin(ang) * ROPE_RADIUS;
        const vIdx = (i * ROPE_RADIAL_SIDES + s) * 3;
        posArr[vIdx] = center.x + this.scratchSide.x * cosA + this.scratchUp.x * sinA;
        posArr[vIdx + 1] = center.y + this.scratchSide.y * cosA + this.scratchUp.y * sinA;
        posArr[vIdx + 2] = center.z + this.scratchSide.z * cosA + this.scratchUp.z * sinA;
      }
    }

    this.ropePosAttr.needsUpdate = true;
    this.ropeGeo.computeVertexNormals();
  }

  /** Cancels any active rescue cleanly (used on New Game reset). */
  public cancelForReset(): void {
    this.resetToIdle();
  }

  private resetToIdle(): void {
    this.mode = 'NONE';
    this.phase = 'IDLE';
    this.wasHullFailureTow = false;
    this.phaseTimer = 0;
    this.towElapsedSeconds = 0;
    this.distanceMeters = 0;
    this.waypoints.length = 0;
    this.waypointIndex = 0;
    this.detachTow();
    this.sarRoot.visible = false;
  }

  public getTelemetry(): RescueTelemetry {
    let actionProgress = 0;
    let statusMessage = '';

    if (this.phase === 'APPROACHING') {
      const taskLabel = this.mode === 'REFUEL_AT_SEA' ? 'tiếp dầu' : 'lai dắt';
      statusMessage = `Tàu SAR-37 đang chạy ra ${taskLabel} (cách ${Math.round(this.distanceMeters)}m)...`;
    } else if (this.phase === 'REFUELING') {
      actionProgress = THREE.MathUtils.clamp(this.phaseTimer / REFUEL_DURATION_SEC, 0, 1);
      statusMessage = `Đang bơm dầu khẩn cấp... ${Math.round(actionProgress * 100)}%`;
    } else if (this.phase === 'HOOKING') {
      actionProgress = THREE.MathUtils.clamp(this.phaseTimer / HOOKING_DURATION_SEC, 0, 1);
      statusMessage = 'Đang móc cáp lai dắt vào mũi tàu...';
    } else if (this.phase === 'TOWING') {
      statusMessage = `Đang lai dắt về Cảng cá Quỳnh Lập (còn ${Math.round(this.distanceMeters)}m)`;
    } else if (this.phase === 'DEPARTING') {
      statusMessage = 'SAR-37 đã hoàn thành cứu hộ và đang rời đi.';
    }

    const canFastForward =
      this.mode === 'TOW_TO_PORT' &&
      this.phase === 'TOWING' &&
      this.towElapsedSeconds >= FAST_FORWARD_UNLOCK_SEC &&
      this.distanceMeters > 38;

    return {
      active: this.phase !== 'IDLE',
      mode: this.mode,
      phase: this.phase,
      distanceMeters: this.distanceMeters,
      actionProgress,
      towElapsedSeconds: this.towElapsedSeconds,
      canFastForward,
      statusMessage,
      refuelFeeVnd: SEA_REFUEL_FEE_VND,
      towFeeVnd: RESCUE_FEE_VND,
    };
  }

  public dispose(): void {
    this.detachTow();
    this.scene.remove(this.sarRoot);
    this.scene.remove(this.ropeMesh);
    for (const g of this.ownedGeos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    for (const t of this.ownedTexs) t.dispose();
    this.ownedGeos.length = 0;
    this.ownedMats.length = 0;
    this.ownedTexs.length = 0;
  }
}

// =============================================================================
// Shared Zero-PointLight Remote SAR-37 Tugboat + 3D Tow Rope Visual
// Reuses cached static geometries & textures across all towed remote vessels.
// =============================================================================

export interface RemoteSarTugVisual {
  setVisible: (visible: boolean) => void;
  update: (
    elapsedSeconds: number,
    towedX: number,
    towedZ: number,
    towedYaw: number,
    towedBowWorldPos: THREE.Vector3,
    waveIntensity: number,
    nightFactor: number,
  ) => void;
  dispose: () => void;
}

interface SharedRemoteSarAssets {
  hullGeo: THREE.BufferGeometry;
  hullMat: THREE.MeshStandardMaterial;
  liveryGeo: THREE.BufferGeometry;
  liveryMat: THREE.MeshStandardMaterial;
  whiteGeo: THREE.BufferGeometry;
  whiteMat: THREE.MeshStandardMaterial;
  darkGeo: THREE.BufferGeometry;
  darkMat: THREE.MeshStandardMaterial;
  beaconGeo: THREE.BufferGeometry;
  haloTex: THREE.CanvasTexture;
  ropeIndices: number[];
}

let cachedRemoteSarAssets: SharedRemoteSarAssets | null = null;

function getSharedRemoteSarAssets(): SharedRemoteSarAssets {
  if (cachedRemoteSarAssets) return cachedRemoteSarAssets;

  const hullParts: THREE.BufferGeometry[] = [
    makeBox(3.75, 2.0, 8.6, 0, 0.05, 1.8),
    makeCyl(0.45, 2.15, 4.4, 6, 0, 0.25, -4.5, -Math.PI / 2, Math.PI / 6, 0),
    makeBox(3.45, 0.52, 3.6, 0, 1.3, -2.5),
    makeBox(0.24, 0.55, 8.0, -1.78, 1.28, 2.0),
    makeBox(0.24, 0.55, 8.0, 1.78, 1.28, 2.0),
    makeBox(3.75, 0.55, 0.24, 0, 1.28, 5.95),
  ];
  const hullGeo = mergePrepared(hullParts);
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xd9480f,
    roughness: 0.52,
    metalness: 0.14,
    envMapIntensity: 0.72,
  });

  const sideTex = createSarSideLiveryTexture();
  const stbdPlate = new THREE.PlaneGeometry(7.2, 1.32);
  stbdPlate.rotateY(Math.PI / 2);
  stbdPlate.translate(1.91, 0.52, 1.4);
  const portPlate = new THREE.PlaneGeometry(7.2, 1.32);
  portPlate.rotateY(-Math.PI / 2);
  portPlate.translate(-1.91, 0.52, 1.4);
  const liveryGeo = mergePrepared([prepForMerge(stbdPlate), prepForMerge(portPlate)]);
  const liveryMat = new THREE.MeshStandardMaterial({
    map: sideTex,
    roughness: 0.48,
    metalness: 0.12,
    envMapIntensity: 0.72,
  });

  const whiteGeo = mergePrepared([
    makeBox(2.85, 1.55, 4.1, 0, 1.82, -0.7),
    makeBox(2.6, 1.15, 3.1, 0, 3.05, -0.85),
    makeBox(2.95, 0.14, 3.85, 0, 3.68, -0.95),
    makeCyl(0.06, 0.09, 1.55, 6, 0, 4.45, -0.25),
    makeBox(1.25, 0.08, 0.14, 0, 4.95, -0.25),
    makeBox(2.92, 0.16, 4.18, 0, 2.38, -0.7),
  ]);
  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xeff3f8,
    roughness: 0.45,
    metalness: 0.1,
    envMapIntensity: 0.75,
  });

  const darkParts: THREE.BufferGeometry[] = [
    makeBox(3.45, 0.12, 5.2, 0, 1.05, 3.3),
    makeBox(2.35, 0.62, 0.08, 0, 3.12, -2.41),
    makeBox(0.08, 0.58, 2.2, 1.31, 3.12, -0.85),
    makeBox(0.08, 0.58, 2.2, -1.31, 3.12, -0.85),
    makeCyl(0.14, 0.16, 2.1, 7, -0.85, 2.8, 1.45),
    makeCyl(0.14, 0.16, 2.1, 7, 0.85, 2.8, 1.45),
    makeCyl(0.16, 0.18, 0.9, 7, -0.42, 1.45, 5.15),
    makeCyl(0.16, 0.18, 0.9, 7, 0.42, 1.45, 5.15),
    makeBox(1.25, 0.18, 0.22, 0, 1.65, 5.15),
    makeCyl(0.32, 0.32, 1.0, 8, 0, 1.38, 3.85, 0, 0, Math.PI / 2),
    makeBox(1.1, 1.45, 0.55, 0, 0.55, -6.55),
  ];
  for (const tz of [-1.2, 1.0, 3.2, 5.0]) {
    const tL = new THREE.TorusGeometry(0.32, 0.12, 6, 10);
    tL.rotateY(Math.PI / 2);
    tL.translate(-1.95, 0.72, tz);
    darkParts.push(prepForMerge(tL));

    const tR = new THREE.TorusGeometry(0.32, 0.12, 6, 10);
    tR.rotateY(Math.PI / 2);
    tR.translate(1.95, 0.72, tz);
    darkParts.push(prepForMerge(tR));
  }
  const darkGeo = mergePrepared(darkParts);
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x1e242d,
    roughness: 0.68,
    metalness: 0.35,
    envMapIntensity: 0.65,
  });

  const beaconGeo = mergePrepared([
    makeCyl(0.18, 0.2, 0.34, 8, SAR_BEACON_LOCAL.x, SAR_BEACON_LOCAL.y - 0.12, SAR_BEACON_LOCAL.z),
    makeBox(0.32, 0.18, 0.12, -0.82, 3.52, -2.55),
    makeBox(0.32, 0.18, 0.12, 0.82, 3.52, -2.55),
  ]);

  const haloTex = createOrangeBeaconHaloTexture();

  const ropeIndices: number[] = [];
  for (let seg = 0; seg < ROPE_SEGMENTS; seg++) {
    const r0 = seg * ROPE_RADIAL_SIDES;
    const r1 = (seg + 1) * ROPE_RADIAL_SIDES;
    for (let side = 0; side < ROPE_RADIAL_SIDES; side++) {
      const nextSide = (side + 1) % ROPE_RADIAL_SIDES;
      const a = r0 + side;
      const b = r0 + nextSide;
      const c = r1 + side;
      const d = r1 + nextSide;
      ropeIndices.push(a, c, b, b, c, d);
    }
  }

  cachedRemoteSarAssets = {
    hullGeo,
    hullMat,
    liveryGeo,
    liveryMat,
    whiteGeo,
    whiteMat,
    darkGeo,
    darkMat,
    beaconGeo,
    haloTex,
    ropeIndices,
  };
  return cachedRemoteSarAssets;
}

const REMOTE_SAR_LEAD_DISTANCE = 16.5;

export function createRemoteSarTugVisual(scene: THREE.Scene): RemoteSarTugVisual {
  const assets = getSharedRemoteSarAssets();

  const sarRoot = new THREE.Group();
  sarRoot.name = 'remote_sar_37_tug';
  sarRoot.rotation.order = 'YXZ';
  sarRoot.visible = true;

  const hullMesh = new THREE.Mesh(assets.hullGeo, assets.hullMat);
  const liveryMesh = new THREE.Mesh(assets.liveryGeo, assets.liveryMat);
  const whiteMesh = new THREE.Mesh(assets.whiteGeo, assets.whiteMat);
  const darkMesh = new THREE.Mesh(assets.darkGeo, assets.darkMat);
  for (const m of [hullMesh, liveryMesh, whiteMesh, darkMesh]) {
    m.castShadow = false;
    m.receiveShadow = false;
    sarRoot.add(m);
  }

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff702b,
    emissive: 0xff4500,
    emissiveIntensity: 3.5,
    roughness: 0.2,
  });
  const beaconMesh = new THREE.Mesh(assets.beaconGeo, beaconMat);
  beaconMesh.castShadow = false;
  beaconMesh.receiveShadow = false;
  sarRoot.add(beaconMesh);

  const haloMat = new THREE.SpriteMaterial({
    map: assets.haloTex,
    color: 0xff5514,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const haloSprite = new THREE.Sprite(haloMat);
  haloSprite.position.copy(SAR_BEACON_LOCAL);
  haloSprite.scale.set(4.5, 4.5, 1);
  haloSprite.renderOrder = 5;
  sarRoot.add(haloSprite);

  scene.add(sarRoot);

  // Per-instance dynamic 12-segment catenary tow rope (1 draw call, zero shadows)
  const ropePositions = new Float32Array((ROPE_SEGMENTS + 1) * ROPE_RADIAL_SIDES * 3);
  const ropeGeo = new THREE.BufferGeometry();
  const ropePosAttr = new THREE.BufferAttribute(ropePositions, 3);
  ropePosAttr.setUsage(THREE.DynamicDrawUsage);
  ropeGeo.setAttribute('position', ropePosAttr);
  ropeGeo.setIndex(assets.ropeIndices);

  const ropeMat = new THREE.MeshStandardMaterial({
    color: 0xd9b36c,
    emissive: 0x3b2c10,
    emissiveIntensity: 0.35,
    roughness: 0.85,
    metalness: 0.05,
  });
  const ropeMesh = new THREE.Mesh(ropeGeo, ropeMat);
  ropeMesh.name = 'remote_sar_37_tow_rope';
  ropeMesh.frustumCulled = false;
  ropeMesh.castShadow = false;
  ropeMesh.receiveShadow = false;
  scene.add(ropeMesh);

  // Local scratch vectors so multiple remote tugs never allocate per frame
  const sternPos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const fallbackSide = new THREE.Vector3(1, 0, 0);
  const centers: THREE.Vector3[] = Array.from(
    { length: ROPE_SEGMENTS + 1 },
    () => new THREE.Vector3(),
  );

  const setVisible = (visible: boolean): void => {
    sarRoot.visible = visible;
    ropeMesh.visible = visible;
  };

  const update = (
    elapsedSeconds: number,
    towedX: number,
    towedZ: number,
    towedYaw: number,
    towedBowWorldPos: THREE.Vector3,
    waveIntensity: number,
    nightFactor: number,
  ): void => {
    if (!sarRoot.visible) return;

    const sinY = Math.sin(towedYaw);
    const cosY = Math.cos(towedYaw);
    const tugX = towedX - sinY * REMOTE_SAR_LEAD_DISTANCE;
    const tugZ = towedZ - cosY * REMOTE_SAR_LEAD_DISTANCE;

    const bowH = getWaveHeightAndNormal(
      tugX - sinY * 4.5,
      tugZ - cosY * 4.5,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const sternH = getWaveHeightAndNormal(
      tugX + sinY * 4.5,
      tugZ + cosY * 4.5,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const stbdH = getWaveHeightAndNormal(
      tugX + cosY * 1.8,
      tugZ - sinY * 1.8,
      elapsedSeconds,
      waveIntensity,
    ).height;
    const portH = getWaveHeightAndNormal(
      tugX - cosY * 1.8,
      tugZ + sinY * 1.8,
      elapsedSeconds,
      waveIntensity,
    ).height;

    const avgY = (bowH + sternH) * 0.5 - 0.08;
    const pitch = THREE.MathUtils.clamp(Math.atan2(bowH - sternH, 9.0) * 0.78, -0.26, 0.26);
    const roll = THREE.MathUtils.clamp(Math.atan2(stbdH - portH, 3.6) * 0.72, -0.3, 0.3);

    sarRoot.position.set(tugX, avgY, tugZ);
    sarRoot.rotation.set(pitch, towedYaw, roll);
    sarRoot.updateMatrixWorld(true);

    // Flashing orange-red warning beacon (pure emissive + additive halo sprite, 0 PointLight)
    const strobe = 0.5 + 0.5 * Math.sin(elapsedSeconds * 8.2);
    const pulse = strobe * strobe;
    beaconMat.emissiveIntensity = 1.8 + pulse * 4.4;
    haloMat.opacity = 0.48 + pulse * (0.42 + nightFactor * 0.1);
    const haloScale = 3.2 + pulse * 2.8;
    haloSprite.scale.set(haloScale, haloScale, 1);

    // Update 12-segment 3D catenary tow rope from SAR-37 stern bitt to remote boat bow
    sternPos.copy(SAR_STERN_BITT_LOCAL).applyMatrix4(sarRoot.matrixWorld);
    const sag = 1.45 + 0.2 * Math.sin(elapsedSeconds * 2.2);

    for (let i = 0; i <= ROPE_SEGMENTS; i++) {
      const t = i / ROPE_SEGMENTS;
      const c = centers[i];
      c.lerpVectors(sternPos, towedBowWorldPos, t);
      c.y -= 4.0 * sag * t * (1 - t);
      if (t > 0.1 && t < 0.9) {
        const wy = getWaveHeightAndNormal(c.x, c.z, elapsedSeconds, waveIntensity).height;
        if (c.y < wy - 0.12) {
          c.y = wy - 0.12;
        }
      }
    }

    const posArr = ropePosAttr.array as Float32Array;
    for (let i = 0; i <= ROPE_SEGMENTS; i++) {
      const pPrev = centers[Math.max(0, i - 1)];
      const pNext = centers[Math.min(ROPE_SEGMENTS, i + 1)];
      tan.subVectors(pNext, pPrev);
      if (tan.lengthSq() < 1e-6) {
        tan.set(0, 0, 1);
      } else {
        tan.normalize();
      }
      side.crossVectors(tan, worldUp);
      if (side.lengthSq() < 1e-4) {
        side.crossVectors(tan, fallbackSide);
      }
      side.normalize();
      up.crossVectors(side, tan).normalize();

      const center = centers[i];
      for (let s = 0; s < ROPE_RADIAL_SIDES; s++) {
        const ang = (s / ROPE_RADIAL_SIDES) * Math.PI * 2;
        const cosA = Math.cos(ang) * ROPE_RADIUS;
        const sinA = Math.sin(ang) * ROPE_RADIUS;
        const vIdx = (i * ROPE_RADIAL_SIDES + s) * 3;
        posArr[vIdx] = center.x + side.x * cosA + up.x * sinA;
        posArr[vIdx + 1] = center.y + side.y * cosA + up.y * sinA;
        posArr[vIdx + 2] = center.z + side.z * cosA + up.z * sinA;
      }
    }
    ropePosAttr.needsUpdate = true;
    ropeGeo.computeVertexNormals();
  };

  const dispose = (): void => {
    scene.remove(sarRoot);
    scene.remove(ropeMesh);
    beaconMat.dispose();
    haloMat.dispose();
    ropeGeo.dispose();
    ropeMat.dispose();
  };

  return { setVisible, update, dispose };
}
