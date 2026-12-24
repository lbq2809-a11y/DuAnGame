import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SkyLightingState } from '../environment/SkySystem';

/**
 * Tier 2 Offshore Steel Purse-Seine Trawler dimensions (~20.5m x 5.2m vs 16m x 4.2m wooden boat).
 * Local axes match BoatModel.ts: Bow = -Z (-10.25m), Stern = +Z (+10.25m), +X = Starboard, +Y = Up.
 */
export const STEEL_TRAWLER_DIMENSIONS = {
  length: 20.5,
  beam: 5.2,
  maskScaleX: 1.24,
  maskScaleY: 1.12,
  maskScaleZ: 1.28,
} as const;

export interface SteelTrawlerVisualHandle {
  group: THREE.Group;
  lightEmissiveMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
  cabinGlassMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
  coiledNetMeshes: THREE.Object3D[];
  radarSpinner: THREE.Object3D | null;
  update: (dt: number, time: number, lighting?: SkyLightingState) => void;
  setRegistrationNumber: (registrationNumber: string) => void;
  dispose: () => void;
}

export interface SteelTrawlerBuilderOptions {
  registrationNumber?: string;
  /**
   * Future drop-in hook for a pre-loaded `.glb` / `.gltf` 3D steel vessel asset.
   * When provided, replaces the procedural meshes while keeping the exact same handle contract.
   */
  externalGlbModel?: THREE.Object3D;
}

interface SteelHullSection {
  z: number;
  halfBeam: number;
  keelY: number;
  deckY: number;
  gunwaleY: number;
  bowFactor: number;
}

function sampleSteelHullSection(t: number): SteelHullSection {
  const z = -10.25 + 20.5 * t;

  let halfBeam: number;
  if (t < 0.44) {
    const u = t / 0.44;
    halfBeam = 0.05 + 2.55 * Math.pow(Math.sin(u * Math.PI * 0.5), 0.72);
  } else {
    const u = (t - 0.44) / 0.56;
    halfBeam = 2.6 - 0.34 * Math.pow(u, 1.75);
  }

  let keelY = -1.62;
  if (t < 0.16) {
    const u = 1 - t / 0.16;
    keelY = -1.62 + 1.32 * Math.pow(u, 2.0);
  } else if (t > 0.74) {
    const u = (t - 0.74) / 0.26;
    keelY = -1.62 + 0.48 * u * u;
  }

  // Proud flared steel forecastle bow + strong working aft bulwark
  const bowSheer = Math.pow(Math.max(0, 1 - t / 0.48), 2.15) * 1.18;
  const sternRise = Math.pow(Math.max(0, (t - 0.68) / 0.32), 1.8) * 0.22;
  const gunwaleY = 1.78 + bowSheer + sternRise;
  const deckY = gunwaleY - (0.72 + bowSheer * 0.28);
  const bowFactor = Math.max(0, 1 - t * 2.5);

  return { z, halfBeam, keelY, deckY, gunwaleY, bowFactor };
}

function sampleSteelSectionPoint(sec: SteelHullSection, s: number): { x: number; y: number } {
  const y = THREE.MathUtils.lerp(sec.keelY, sec.gunwaleY, Math.pow(s, 0.94));
  let widthFactor: number;
  if (s < 0.28) {
    const u = s / 0.28;
    widthFactor = 0.04 + 0.72 * Math.pow(u, 0.68);
  } else if (s < 0.65) {
    const u = (s - 0.28) / 0.37;
    widthFactor = 0.76 + 0.22 * Math.sin(u * Math.PI * 0.5);
  } else {
    const u = (s - 0.65) / 0.35;
    widthFactor = 0.98 + (0.02 + 0.09 * sec.bowFactor) * u;
  }
  return { x: sec.halfBeam * widthFactor, y };
}

function prepGeo(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  if (!nonIdx.getAttribute('normal')) nonIdx.computeVertexNormals();
  if (!nonIdx.getAttribute('uv')) {
    const count = nonIdx.getAttribute('position').count;
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (nonIdx.getAttribute('color')) nonIdx.deleteAttribute('color');
  return nonIdx;
}

function mergeList(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('SteelTrawlerModel: failed to merge geometries');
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
  return prepGeo(g);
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
  return prepGeo(g);
}

function buildSteelHullGeometry(): THREE.BufferGeometry {
  const zSteps = 28;
  const sSteps = 10;
  const sections: SteelHullSection[] = [];
  for (let i = 0; i <= zSteps; i++) {
    sections.push(sampleSteelHullSection(i / zSteps));
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const yMin = -1.72;
  const yMax = 3.05;

  const pushSide = (sideSign: 1 | -1) => {
    const baseIdx = positions.length / 3;
    for (let i = 0; i <= zSteps; i++) {
      const sec = sections[i];
      const u = i / zSteps;
      for (let j = 0; j <= sSteps; j++) {
        const pt = sampleSteelSectionPoint(sec, j / sSteps);
        positions.push(pt.x * sideSign, pt.y, sec.z);
        uvs.push(u, THREE.MathUtils.clamp((pt.y - yMin) / (yMax - yMin), 0, 1));
      }
    }
    const stride = sSteps + 1;
    for (let i = 0; i < zSteps; i++) {
      for (let j = 0; j < sSteps; j++) {
        const a = baseIdx + i * stride + j;
        const b = a + 1;
        const c = baseIdx + (i + 1) * stride + j;
        const d = c + 1;
        if (sideSign > 0) {
          indices.push(a, c, b, b, c, d);
        } else {
          indices.push(a, b, c, b, d, c);
        }
      }
    }
  };

  pushSide(1);
  pushSide(-1);

  // Broad steel transom stern closure
  const sternSec = sections[zSteps];
  const sternBase = positions.length / 3;
  for (let j = 0; j <= sSteps; j++) {
    const pt = sampleSteelSectionPoint(sternSec, j / sSteps);
    const v = THREE.MathUtils.clamp((pt.y - yMin) / (yMax - yMin), 0, 1);
    positions.push(-pt.x, pt.y, sternSec.z);
    uvs.push(1.0, v);
    positions.push(pt.x, pt.y, sternSec.z);
    uvs.push(1.0, v);
  }
  for (let j = 0; j < sSteps; j++) {
    const a = sternBase + j * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildSteelDeckGeometry(): THREE.BufferGeometry {
  const zSteps = 22;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= zSteps; i++) {
    const t = i / zSteps;
    const sec = sampleSteelHullSection(t);
    const w = sec.halfBeam * 0.96;
    positions.push(-w, sec.deckY, sec.z);
    uvs.push(0, t * 5);
    positions.push(w, sec.deckY, sec.z);
    uvs.push(1, t * 5);
  }
  for (let i = 0; i < zSteps; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Paints welded navy-blue offshore steel hull plates, brick-red bow/antifouling, white stripe & registration code. */
function paintSteelHullCanvas(canvas: HTMLCanvasElement, registrationNumber: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const yMin = -1.72;
  const yMax = 3.05;
  const yToPy = (yWorld: number): number => h * (1 - (yWorld - yMin) / (yMax - yMin));

  // 1. Upper topsides: deep maritime navy-blue steel (#11365e)
  ctx.fillStyle = '#11365e';
  ctx.fillRect(0, 0, w, h);

  // Subtle welded steel plate grid seams
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.lineWidth = 1.5;
  for (let gx = 0; gx < w; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
    ctx.stroke();
  }
  for (let gy = 0; gy < h; gy += 38) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  // 2. Brick-red lower hull & bold brick-red bow prow accent
  const wlPy = yToPy(0.18);
  ctx.fillStyle = '#a83125';
  ctx.fillRect(0, wlPy, w, h - wlPy);

  // Brick-red raised bow shear stripe on forward 24%
  ctx.fillStyle = '#b43528';
  ctx.beginPath();
  ctx.moveTo(0, yToPy(2.95));
  ctx.lineTo(w * 0.26, yToPy(1.92));
  ctx.lineTo(w * 0.22, wlPy);
  ctx.lineTo(0, wlPy);
  ctx.closePath();
  ctx.fill();

  // 3. Crisp white maritime waterline & upper sheer stripes
  ctx.fillStyle = '#eef4f8';
  ctx.fillRect(0, wlPy - 12, w, 14);
  ctx.fillStyle = '#dce8f2';
  ctx.fillRect(0, yToPy(1.75), w, 10);

  // Subtle salt-spray patina near waterline
  const saltGrad = ctx.createLinearGradient(0, wlPy - 28, 0, wlPy + 18);
  saltGrad.addColorStop(0, 'rgba(220, 238, 245, 0.0)');
  saltGrad.addColorStop(0.5, 'rgba(220, 238, 245, 0.16)');
  saltGrad.addColorStop(1, 'rgba(25, 45, 55, 0.12)');
  ctx.fillStyle = saltGrad;
  ctx.fillRect(0, wlPy - 28, w, 46);

  // 4. Bold white offshore registration code (e.g. NA-90268-TS) + "QUỲNH LẬP" badge on navy flank
  const regX = w * 0.29;
  const regY = yToPy(1.18);
  ctx.save();
  ctx.font = '900 44px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = 'rgba(5, 16, 30, 0.65)';
  ctx.fillText(registrationNumber, regX + 2, regY + 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(registrationNumber, regX, regY);

  ctx.font = '700 20px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#facc15';
  ctx.fillText('TÀU VỎ THÉP · QUỲNH LẬP', regX, regY + 28);
  ctx.restore();
}

function createVietnamFlagTex(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#da251d';
    ctx.fillRect(0, 0, 192, 128);
    ctx.fillStyle = '#ffff00';
    ctx.beginPath();
    const cx = 96;
    const cy = 64;
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 36 : 14;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      if (i === 0) ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      else ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Modular builder for the Tier 2 Offshore Steel Purse-Seine Trawler ("Tàu Vỏ Thép Quỳnh Lập"):
 *   - 20.5m x 5.2m welded navy-steel & brick-red hull, 2-deck white/navy wheelhouse, safety railings,
 *     high emissive floodlight gantry, heavy aft hydraulic purse-seine winch & oversized coiled net.
 *   - Mobile GPU safe: strictly 0 PointLights, castShadow = false, receiveShadow = false (~9 draw calls).
 *   - Cleanly isolated for trivial future `.glb` drop-in via `options.externalGlbModel`.
 */
export function buildSteelTrawlerVisualGroup(
  options: SteelTrawlerBuilderOptions = {},
): SteelTrawlerVisualHandle {
  const group = new THREE.Group();
  group.name = 'steel_offshore_trawler_tier2';

  const ownedGeos: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const ownedTexs: THREE.Texture[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMats.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    ownedTexs.push(t);
    return t;
  };

  const lightEmissiveMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  const coiledNetMeshes: THREE.Object3D[] = [];
  let cabinGlassMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  let radarSpinner: THREE.Object3D | null = null;
  let flagGeo: THREE.PlaneGeometry | null = null;
  let flagBasePositions: Float32Array | null = null;
  let hullCanvas: HTMLCanvasElement | null = null;
  let hullTexture: THREE.CanvasTexture | null = null;

  if (options.externalGlbModel) {
    options.externalGlbModel.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    group.add(options.externalGlbModel);
  } else {
    const regCode = options.registrationNumber ?? 'NA-90268-TS';

    // Shared mobile-optimized PBR materials (0 PointLights, castShadow = false)
    hullCanvas = document.createElement('canvas');
    hullCanvas.width = 1024;
    hullCanvas.height = 384;
    paintSteelHullCanvas(hullCanvas, regCode);
    hullTexture = trackTex(new THREE.CanvasTexture(hullCanvas));
    hullTexture.colorSpace = THREE.SRGBColorSpace;
    hullTexture.anisotropy = 4;

    const hullMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: hullTexture,
        roughness: 0.42,
        metalness: 0.36,
        envMapIntensity: 0.85,
        side: THREE.DoubleSide,
      }),
    );

    const deckMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b4d5e,
        roughness: 0.78,
        metalness: 0.25,
        envMapIntensity: 0.65,
      }),
    );

    const whiteSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeaf0f5,
        roughness: 0.46,
        metalness: 0.24,
        envMapIntensity: 0.82,
      }),
    );

    const navyTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x10355c,
        roughness: 0.42,
        metalness: 0.38,
        envMapIntensity: 0.85,
      }),
    );

    const redAccentMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb23426,
        roughness: 0.5,
        metalness: 0.28,
        envMapIntensity: 0.78,
      }),
    );

    const darkMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x26313c,
        roughness: 0.52,
        metalness: 0.68,
        envMapIntensity: 0.85,
      }),
    );

    const makeMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, name: string): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.name = name;
      m.castShadow = false;
      m.receiveShadow = false;
      return m;
    };

    // 1. Welded Steel Hull & Non-Slip Working Deck (2 draw calls)
    group.add(makeMesh(trackGeo(buildSteelHullGeometry()), hullMat, 'steel_hull'));
    group.add(makeMesh(trackGeo(buildSteelDeckGeometry()), deckMat, 'steel_deck'));

    const deckYMid = sampleSteelHullSection(0.45).deckY;
    const deckYAft = sampleSteelHullSection(0.8).deckY;

    // 2. White Steel 2-Story Superstructure + Safety Railings + High Floodlight Gantry Poles (1 draw call!)
    const whiteParts: THREE.BufferGeometry[] = [
      // Deck 1 Main Deckhouse (spacious crew quarters + cold room entry)
      makeBox(3.45, 2.05, 5.1, 0, deckYMid + 1.02, 1.45),
      // Deck 2 Elevated Panoramic Bridge (2nd story!)
      makeBox(2.92, 1.78, 3.65, 0, deckYMid + 2.94, 0.95),
      // Forward bridge wings (port & starboard observation bridges)
      makeBox(4.3, 0.78, 1.05, 0, deckYMid + 2.45, -0.32),
      // Upper bridge roof canopy overhang
      makeBox(3.38, 0.16, 4.15, 0, deckYMid + 3.88, 0.85),
      // Bow anchor windlass housing & forecastle step
      makeBox(2.2, 0.52, 2.1, 0, sampleSteelHullSection(0.14).deckY + 0.26, -7.4),
      // Elevated white radar/antenna mast on 2nd-story roof
      makeCyl(0.08, 0.14, 3.1, 8, 0, deckYMid + 5.42, 1.65),
      makeBox(2.4, 0.08, 0.08, 0, deckYMid + 6.1, 1.65),
    ];

    // Safety Railings ("lan can") around foredeck, upper deck walkway, and bow
    for (const signX of [-1, 1]) {
      // Main bulwark white pipe railing from bow to midships
      for (let i = 0; i < 6; i++) {
        const t = 0.08 + i * 0.095;
        const sec = sampleSteelHullSection(t);
        const rx = sec.halfBeam * 0.96 * signX;
        whiteParts.push(makeCyl(0.035, 0.035, 0.62, 6, rx, sec.gunwaleY + 0.31, sec.z));
      }
      // Horizontal top rail bar along forward bow sides
      whiteParts.push(makeBox(0.07, 0.07, 6.2, 2.22 * signX, 2.48, -5.2, 0.09, -0.14 * signX, 0));
      // Upper 2nd-deck catwalk safety rails
      whiteParts.push(makeBox(0.06, 0.06, 3.6, 1.82 * signX, deckYMid + 2.86, 1.75));
      for (let p = 0; p < 4; p++) {
        whiteParts.push(makeCyl(0.03, 0.03, 0.82, 6, 1.82 * signX, deckYMid + 2.45, 0.2 + p * 1.1));
      }
      // High Floodlight Gantry steel support booms flanking the 2nd-story bridge
      whiteParts.push(makeCyl(0.065, 0.085, 2.55, 7, 1.95 * signX, deckYMid + 3.95, -0.45, 0, 0, -0.18 * signX));
      whiteParts.push(makeBox(0.1, 0.1, 4.9, 2.38 * signX, deckYMid + 4.95, -0.65));
      whiteParts.push(makeBox(1.15, 0.08, 0.08, 1.85 * signX, deckYMid + 4.95, -2.5));
      whiteParts.push(makeBox(1.15, 0.08, 0.08, 1.85 * signX, deckYMid + 4.95, 1.2));
    }
    // Aft bridge railing across 2nd deck
    whiteParts.push(makeBox(3.68, 0.06, 0.06, 0, deckYMid + 2.86, 3.55));
    // Foredeck fish-hold insulated hatch coamings (3 spacious offshore cold-hold hatches)
    for (const hz of [-5.1, -3.2, -1.35]) {
      const hDeckY = sampleSteelHullSection((hz + 10.25) / 20.5).deckY;
      whiteParts.push(makeBox(2.45, 0.36, 1.48, 0, hDeckY + 0.18, hz));
    }
    group.add(makeMesh(trackGeo(mergeList(whiteParts)), whiteSteelMat, 'steel_superstructure_rails'));

    // 3. Navy-Blue Trim: Bridge Roof Crown, Lower Cabin Skirt, Hatch Covers & Twin Funnels (1 draw call)
    const navyParts: THREE.BufferGeometry[] = [
      // Lower navy skirt wrapping Deck 1 base
      makeBox(3.52, 0.45, 5.18, 0, deckYMid + 0.23, 1.45),
      // Navy trim band between Deck 1 and Deck 2
      makeBox(3.54, 0.24, 5.2, 0, deckYMid + 2.02, 1.45),
      // Navy upper bridge crown visor
      makeBox(3.42, 0.2, 4.2, 0, deckYMid + 3.98, 0.85),
      // Navy steel hatch lids
      makeBox(2.55, 0.12, 1.56, 0, sampleSteelHullSection(0.25).deckY + 0.42, -5.1),
      makeBox(2.55, 0.12, 1.56, 0, sampleSteelHullSection(0.34).deckY + 0.42, -3.2),
      makeBox(2.55, 0.12, 1.56, 0, sampleSteelHullSection(0.43).deckY + 0.42, -1.35),
      // Twin offshore exhaust funnels aft of bridge
      makeCyl(0.24, 0.28, 2.2, 10, -0.78, deckYMid + 3.55, 3.35),
      makeCyl(0.24, 0.28, 2.2, 10, 0.78, deckYMid + 3.55, 3.35),
    ];
    group.add(makeMesh(trackGeo(mergeList(navyParts)), navyTrimMat, 'steel_navy_trim'));

    // 4. Brick-Red Accents: Funnel Stripes, Bow Cap & Safety Lifebuoys (1 draw call)
    const redParts: THREE.BufferGeometry[] = [
      makeCyl(0.26, 0.26, 0.34, 10, -0.78, deckYMid + 4.18, 3.35),
      makeCyl(0.26, 0.26, 0.34, 10, 0.78, deckYMid + 4.18, 3.35),
      // Heavy steel bow stem cap
      makeBox(0.32, 1.35, 0.55, 0, 2.28, -9.92, -0.25, 0, 0),
    ];
    for (const signX of [-1, 1]) {
      const buoy = new THREE.TorusGeometry(0.36, 0.095, 7, 12);
      buoy.rotateY(Math.PI / 2);
      buoy.translate(1.78 * signX, deckYMid + 1.25, 2.1);
      redParts.push(prepGeo(buoy));
    }
    group.add(makeMesh(trackGeo(mergeList(redParts)), redAccentMat, 'steel_red_accents'));

    // 5. Heavy Aft Hydraulic Purse-Seine Winch, Stern Net Roller, Bollards & Anchors (1 draw call)
    const metalParts: THREE.BufferGeometry[] = [
      // Heavy twin-drum hydraulic purse-seine winch on aft working deck
      makeBox(2.35, 0.92, 1.38, 0, deckYAft + 0.46, 5.25),
      makeCyl(0.42, 0.42, 1.75, 12, 0, deckYAft + 0.72, 5.25, 0, 0, Math.PI / 2),
      // Heavy stern steel net-hauling power roller & A-frame gantry arch
      makeCyl(0.22, 0.22, 3.85, 10, 0, deckYAft + 0.85, 9.55, 0, 0, Math.PI / 2),
      makeCyl(0.11, 0.13, 3.6, 8, -1.95, deckYAft + 1.85, 8.95, 0.14, 0, 0.12),
      makeCyl(0.11, 0.13, 3.6, 8, 1.95, deckYAft + 1.85, 8.95, 0.14, 0, -0.12),
      makeBox(3.5, 0.18, 0.22, 0, deckYAft + 3.55, 9.2),
      // Overhead hydraulic power block suspended under stern A-frame
      makeCyl(0.34, 0.34, 0.28, 10, 0, deckYAft + 3.05, 9.2, Math.PI / 2, 0, 0),
      // Exhaust stack dark caps
      makeCyl(0.19, 0.22, 0.35, 8, -0.78, deckYMid + 4.78, 3.35),
      makeCyl(0.19, 0.22, 0.35, 8, 0.78, deckYMid + 4.78, 3.35),
      // Bow heavy mooring bollards
      makeCyl(0.12, 0.14, 0.55, 8, -1.05, sampleSteelHullSection(0.12).deckY + 0.28, -8.1),
      makeCyl(0.12, 0.14, 0.55, 8, 1.05, sampleSteelHullSection(0.12).deckY + 0.28, -8.1),
    ];
    group.add(makeMesh(trackGeo(mergeList(metalParts)), darkMetalMat, 'steel_heavy_winch_machinery'));

    // 6. Panoramic Reflective Bridge Windows (Deck 1 portholes + Deck 2 panoramic bridge glass) (1 draw call)
    const glassParts: THREE.BufferGeometry[] = [
      // Deck 2 forward panoramic tilted bridge windshield
      makeBox(2.68, 0.82, 0.06, 0, deckYMid + 3.12, -0.89, 0.15, 0, 0),
      // Deck 2 port & starboard bridge side glass
      makeBox(0.06, 0.78, 2.45, -1.48, deckYMid + 3.12, 0.65),
      makeBox(0.06, 0.78, 2.45, 1.48, deckYMid + 3.12, 0.65),
      // Deck 2 aft net-monitoring lookout window
      makeBox(2.15, 0.72, 0.06, 0, deckYMid + 3.12, 2.79),
      // Deck 1 crew cabin side windows
      makeBox(0.06, 0.52, 2.2, -1.74, deckYMid + 1.28, 1.35),
      makeBox(0.06, 0.52, 2.2, 1.74, deckYMid + 1.28, 1.35),
    ];
    const glassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0b2236,
        roughness: 0.1,
        metalness: 0.28,
        emissive: 0x000000,
        emissiveIntensity: 0,
        envMapIntensity: 0.95,
      }),
    );
    const glassMesh = makeMesh(trackGeo(mergeList(glassParts)), glassMat, 'steel_bridge_glass') as THREE.Mesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    group.add(glassMesh);
    cabinGlassMesh = glassMesh;

    // 7. Oversized Aft Coiled Purse-Seine Net Mound (scales down during net deployment) (1 draw call)
    const netGeoRaw = new THREE.CylinderGeometry(1.55, 1.95, 1.15, 12);
    netGeoRaw.scale(1.05, 0.85, 1.25);
    const netGeo = trackGeo(netGeoRaw);
    const netMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e4a44,
        roughness: 0.92,
        metalness: 0.02,
      }),
    );
    const netMound = makeMesh(netGeo, netMat, 'steel_aft_coiled_net');
    netMound.position.set(0, deckYAft + 0.55, 7.35);
    group.add(netMound);
    coiledNetMeshes.push(netMound);

    // 8. High Emissive LED Floodlight Array (8 bulbs on elevated gantry — 0 PointLights!)
    const bulbGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.16, 0.42));
    const zOffsets = [-2.55, -1.25, 0.05, 1.35];
    let idx = 0;
    for (const signX of [-1, 1]) {
      for (const bz of zOffsets) {
        idx += 1;
        const bulbMat = trackMat(
          new THREE.MeshStandardMaterial({
            color: 0xf8fafc,
            emissive: 0xe6f8ff,
            emissiveIntensity: 0.25,
            roughness: 0.15,
            metalness: 0.1,
          }),
        );
        const bulbMesh = makeMesh(bulbGeo, bulbMat, `steel_floodlight_${idx}`) as THREE.Mesh<
          THREE.BufferGeometry,
          THREE.MeshStandardMaterial
        >;
        bulbMesh.position.set(2.42 * signX, deckYMid + 4.86, bz);
        group.add(bulbMesh);
        lightEmissiveMeshes.push(bulbMesh);
      }
    }

    // 9. Spinning Offshore Marine Radar Scanner on 2nd-Story Bridge Roof
    const radarGroup = new THREE.Group();
    radarGroup.name = 'steel_bridge_radar_spinner';
    radarGroup.position.set(0, deckYMid + 4.42, 0.25);
    radarGroup.visible = false;
    const radarGeo = trackGeo(
      mergeList([
        makeCyl(0.14, 0.18, 0.48, 8, 0, -0.18, 0),
        makeBox(1.55, 0.13, 0.2, 0, 0.12, 0),
      ]),
    );
    radarGroup.add(makeMesh(radarGeo, whiteSteelMat, 'steel_radar_bar'));
    group.add(radarGroup);
    radarSpinner = radarGroup;

    // 10. Fluttering Vietnamese National Flag on High Mast
    flagGeo = trackGeo(new THREE.PlaneGeometry(1.65, 1.08, 8, 4));
    flagGeo.translate(0.825, 0, 0);
    flagGeo.rotateY(-Math.PI / 2);
    flagBasePositions = new Float32Array(flagGeo.getAttribute('position').array as Float32Array);
    const flagMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: trackTex(createVietnamFlagTex()),
        roughness: 0.78,
        metalness: 0.0,
        side: THREE.DoubleSide,
      }),
    );
    const flagMesh = makeMesh(flagGeo, flagMat, 'steel_vietnam_flag');
    flagMesh.position.set(0, deckYMid + 6.55, 1.68);
    group.add(flagMesh);
  }

  const update = (dt: number, time: number, _lighting?: SkyLightingState): void => {
    if (radarSpinner && radarSpinner.visible) {
      radarSpinner.rotation.y += dt * 2.8;
    }
    if (!flagGeo || !flagBasePositions) return;
    const posAttr = flagGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const bx = flagBasePositions[i * 3];
      const by = flagBasePositions[i * 3 + 1];
      const bz = flagBasePositions[i * 3 + 2];
      const factor = Math.max(0, bz / 1.65);
      const waveX = Math.sin(bz * 4.4 - time * 5.8) * 0.13 * factor;
      const waveY = Math.cos(bz * 3.5 - time * 4.6) * 0.03 * factor;
      posAttr.setXYZ(i, bx + waveX, by + waveY, bz);
    }
    posAttr.needsUpdate = true;
  };

  const setRegistrationNumber = (registrationNumber: string): void => {
    if (!hullCanvas || !hullTexture) return;
    paintSteelHullCanvas(hullCanvas, registrationNumber);
    hullTexture.needsUpdate = true;
  };

  const dispose = (): void => {
    for (const g of ownedGeos) g.dispose();
    for (const m of ownedMats) m.dispose();
    for (const t of ownedTexs) t.dispose();
  };

  return {
    group,
    lightEmissiveMeshes,
    cabinGlassMesh,
    coiledNetMeshes,
    radarSpinner,
    update,
    setRegistrationNumber,
    dispose,
  };
}
