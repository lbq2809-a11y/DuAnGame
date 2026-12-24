import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ShipTier } from '../../types/environment';
import type { SkyLightingState } from '../environment/SkySystem';
import {
  buildSteelTrawlerVisualGroup,
  type SteelTrawlerVisualHandle,
} from './SteelTrawlerModel';

/**
 * Standard Vietnamese offshore purse-seine wooden fishing boat dimensions (1 unit = 1m).
 * Local coordinate convention:
 *   Bow = -Z (~ -8.0m), Stern = +Z (~ +8.0m)
 *   Starboard = +X (~ +2.1m), Port = -X (~ -2.1m)
 *   Waterline = y = 0 (heavy laden draft ~ -1.45m; red antifouling sits almost fully submerged)
 */
export const BOAT_DIMENSIONS = {
  length: 16.0,
  beam: 4.2,
  freeboard: 1.5,
  draft: 1.45,
} as const;

export interface BoatBuoyancyMounts {
  bow: THREE.Object3D;
  stern: THREE.Object3D;
  port: THREE.Object3D;
  starboard: THREE.Object3D;
  bowPort: THREE.Object3D;
  bowStarboard: THREE.Object3D;
  sternPort: THREE.Object3D;
  sternStarboard: THREE.Object3D;
}

export interface BoatMounts {
  buoyancyPoints: BoatBuoyancyMounts;
  /** Underwater stern propeller pivot (spins around local Z; also anchor for wake ribbon) */
  propeller: THREE.Object3D;
  /** Underwater stern rudder blade pivot (rotates around local Y with steering input) */
  rudder: THREE.Object3D;
  /** Aft stern purse-seine net deployment anchor */
  netStern: THREE.Object3D;
  /** Wheelhouse interior anchor for automatic warm night cabin lighting */
  cabinInterior: THREE.Object3D;
  /** High-pressure fishing lamp bulb meshes ready for Stage 2 night lighting toggle */
  lightEmissiveMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
  /** Wheelhouse glass mesh (subtly tinted warm amber at night from interior cabin lamp) */
  cabinGlassMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
  /** Aft deck coiled net & cork float meshes (scaled down smoothly while purse-seine net is deployed) */
  coiledNetMeshes: THREE.Object3D[];
  /** Spinning marine radar bar on cabin roof (unlocked at Sonar/Fuel Upgrade Level 2+) */
  radarSpinner: THREE.Object3D | null;
}

export interface BoatVisualRig {
  root: THREE.Group;
  mounts: BoatMounts;
  update: (dt: number, time: number, lighting?: SkyLightingState) => void;
  /** Repaints the Vietnamese vessel registration code (e.g. NA-90268-TS) on both hull sides. */
  setRegistrationNumber: (registrationNumber: string) => void;
  /** Seamlessly swaps 3D hull & mounts between Tier 1 Wooden Boat and Tier 2 Steel Offshore Trawler. */
  setShipTier: (tier: ShipTier) => void;
  getShipTier: () => ShipTier;
  dispose: () => void;
}

export interface BoatVisualRigOptions {
  /**
   * Optional pre-loaded GLB/GLTF mesh hierarchy (e.g. from Blender in future stages).
   * When provided, replaces the procedural visual mesh while keeping `root` and `mounts` intact.
   */
  externalModel?: THREE.Object3D;
  registrationNumber?: string;
}

interface HullSection {
  z: number;
  halfBeam: number;
  keelY: number;
  deckY: number;
  gunwaleY: number;
  bowFactor: number;
}

// Hull sunk ~0.35m deeper so the heavy wooden hull rides realistically in the sea
const DRAFT_SINK_OFFSET = -0.35;
const HULL_UV_Y_MIN = -1.62;
const HULL_UV_Y_MAX = 2.48;
// Placed strictly from midship to stern so the bow eye & registration NA-90268-TS stay 100% clear
const TIRE_FENDER_STATIONS = [0.46, 0.58, 0.7, 0.82] as const;

/** Smooth analytic cross-section profile along t in [0 (bow -Z), 1 (stern +Z)]. */
function sampleHullSection(t: number): HullSection {
  const z = -8.0 + 16.0 * t;

  let halfBeam: number;
  if (t < 0.48) {
    const u = t / 0.48;
    halfBeam = 0.03 + 2.07 * Math.pow(Math.sin(u * Math.PI * 0.5), 0.78);
  } else {
    const u = (t - 0.48) / 0.52;
    halfBeam = 2.1 - 0.46 * Math.pow(u, 1.85);
  }

  // Deep keel (~ -1.45m midships) sweeping smoothly up into curved Vietnamese bow stem
  let keelY = -1.1 + DRAFT_SINK_OFFSET;
  if (t < 0.18) {
    const u = 1 - t / 0.18;
    keelY = -1.1 + DRAFT_SINK_OFFSET + 1.18 * Math.pow(u, 2.1);
  } else if (t > 0.72) {
    const u = (t - 0.72) / 0.28;
    keelY = -1.1 + DRAFT_SINK_OFFSET + 0.4 * u * u;
  }

  // Graceful sweeping Central-Vietnam sheer line: proud elevated bow, dipped working waist, raised stern
  const bowSweep = Math.pow(Math.max(0, 1 - t / 0.58), 2.25) * 0.96;
  const sternRise = Math.pow(Math.max(0, (t - 0.58) / 0.42), 1.9) * 0.28;
  const gunwaleY = 1.76 + DRAFT_SINK_OFFSET + bowSweep + sternRise;

  const bulwarkHeight = 0.64 - 0.06 * Math.sin(t * Math.PI);
  const deckY = gunwaleY - bulwarkHeight;

  const bowFactor = Math.max(0, 1 - t * 2.3);
  return { z, halfBeam, keelY, deckY, gunwaleY, bowFactor };
}

/** Evaluates a point (x, y) on the starboard half-section from keel (s = 0) to gunwale (s = 1). */
function sampleSectionCurve(sec: HullSection, s: number): { x: number; y: number } {
  const y = THREE.MathUtils.lerp(sec.keelY, sec.gunwaleY, Math.pow(s, 0.92));

  let widthFactor: number;
  if (s < 0.32) {
    const u = s / 0.32;
    widthFactor = 0.02 + 0.68 * Math.pow(u, 0.72);
  } else if (s < 0.66) {
    const u = (s - 0.32) / 0.34;
    widthFactor = 0.7 + 0.28 * Math.sin(u * Math.PI * 0.5);
  } else {
    const u = (s - 0.66) / 0.34;
    const flare = 0.025 + 0.08 * sec.bowFactor;
    widthFactor = 0.98 + flare * u;
  }

  return { x: sec.halfBeam * widthFactor, y };
}

/** Exact starboard half-beam at waterline y = 0 for station t via 10-step binary search. */
function sampleWaterlineHalfBeam(t: number): number {
  const sec = sampleHullSection(t);
  if (sec.keelY >= 0) return 0.04;
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 10; iter++) {
    const mid = (lo + hi) * 0.5;
    if (sampleSectionCurve(sec, mid).y < 0) lo = mid;
    else hi = mid;
  }
  return sampleSectionCurve(sec, (lo + hi) * 0.5).x;
}

function prepForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  if (!nonIndexed.getAttribute('uv')) {
    const count = nonIndexed.getAttribute('position').count;
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const key of Object.keys(nonIndexed.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      nonIndexed.deleteAttribute(key);
    }
  }
  return nonIndexed;
}

function mergePrepared(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('BoatModel: failed to merge BufferGeometries');
  }
  return merged;
}

function makeTransformedBox(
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

function makeTransformedCylinder(
  rTop: number,
  rBot: number,
  height: number,
  radialSegs: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, height, radialSegs);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(x, y, z);
  return prepForMerge(g);
}

function makePipeBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  radialSegs = 6,
): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const g = new THREE.CylinderGeometry(radius, radius, len, radialSegs);
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.normalize(),
  );
  g.applyQuaternion(q);
  g.translate(mid.x, mid.y, mid.z);
  return prepForMerge(g);
}

/** Deterministic PRNG helper for repeatable realistic weathering across reloads. */
function createSeededRand(seedInit: number): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
}

/**
 * Generates weathered PBR Hull Textures (Diffuse + RoughnessMap + BumpMap, 1024x512).
 * Features:
 * - Horizontal wooden planks & caulk seams + bump grooves
 * - Submerged red-brown antifouling peeking only ~8cm above y = 0 waterline
 * - Salt crust & marine algae grime along the waterline
 * - Vertical rust drips from scupper drainage slots & bow hawsepipe
 * - Wet glossy waterline (roughness ~0.25) vs weathered matte upper paint (roughness ~0.70–0.86)
 * - Traditional Vietnamese "Mắt tàu" bow eyes & left-to-right `NA-90268-TS` on both sides
 */
function createHullPBRTextures(registrationNumber: string): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  repaintRegistration: (nextRegistration: string) => void;
} {
  const width = 1024;
  const height = 512;

  const baseDiffCanvas = document.createElement('canvas');
  baseDiffCanvas.width = width;
  baseDiffCanvas.height = height;
  const baseDCtx = baseDiffCanvas.getContext('2d');

  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = width;
  diffCanvas.height = height;
  const dCtx = diffCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = width;
  roughCanvas.height = height;
  const rCtx = roughCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = width;
  bumpCanvas.height = height;
  const bCtx = bumpCanvas.getContext('2d');

  const rand = createSeededRand(90268);

  if (dCtx && baseDCtx && rCtx && bCtx) {
    const drawSide = (bandTopY: number, bandHeight: number, bowOnRight: boolean) => {
      const worldYToPx = (wy: number): number => {
        const norm = (wy - HULL_UV_Y_MIN) / (HULL_UV_Y_MAX - HULL_UV_Y_MIN);
        return bandTopY + bandHeight * (1 - norm);
      };

      // Antifouling top sits at y = +0.08m so red bottom stays almost submerged under waves
      const antifoulPx = worldYToPx(0.08);
      const wlPx = worldYToPx(0.0);
      const wetZoneTopPx = worldYToPx(0.46);

      // --- 1. Base Diffuse Paint ---
      const upperGrad = dCtx.createLinearGradient(0, bandTopY, 0, antifoulPx);
      upperGrad.addColorStop(0.0, '#135482');
      upperGrad.addColorStop(0.45, '#0f4772');
      upperGrad.addColorStop(1.0, '#0b3557');
      dCtx.fillStyle = upperGrad;
      dCtx.fillRect(0, bandTopY, width, antifoulPx - bandTopY);

      const lowerGrad = dCtx.createLinearGradient(0, antifoulPx, 0, bandTopY + bandHeight);
      lowerGrad.addColorStop(0.0, '#78261d');
      lowerGrad.addColorStop(0.55, '#5f1c15');
      lowerGrad.addColorStop(1.0, '#41120d');
      dCtx.fillStyle = lowerGrad;
      dCtx.fillRect(0, antifoulPx, width, bandTopY + bandHeight - antifoulPx);

      // --- 2. Base Roughness Map (Dry matte wood ~0.76, wet waterline glossy ~0.25) ---
      rCtx.fillStyle = 'rgb(198, 198, 198)'; // ~0.78 dry matte
      rCtx.fillRect(0, bandTopY, width, wetZoneTopPx - bandTopY);

      const roughGrad = rCtx.createLinearGradient(0, wetZoneTopPx, 0, wlPx + 14);
      roughGrad.addColorStop(0.0, 'rgb(192, 192, 192)');
      roughGrad.addColorStop(0.65, 'rgb(96, 96, 96)');
      roughGrad.addColorStop(1.0, 'rgb(62, 62, 62)'); // ~0.24 wet gloss near waves
      rCtx.fillStyle = roughGrad;
      rCtx.fillRect(0, wetZoneTopPx, width, bandTopY + bandHeight - wetZoneTopPx);

      // --- 3. Base Bump Map ---
      bCtx.fillStyle = 'rgb(132, 132, 132)';
      bCtx.fillRect(0, bandTopY, width, bandHeight);

      // --- 4. Horizontal Wooden Hull Planks + Caulk Grooves + Paint Wear ---
      const plankStep = 14;
      for (let py = bandTopY; py < bandTopY + bandHeight; py += plankStep) {
        const delta = Math.floor((rand() - 0.5) * 16);
        dCtx.fillStyle =
          delta >= 0 ? `rgba(255, 255, 255, ${delta * 0.0028})` : `rgba(0, 0, 0, ${-delta * 0.004})`;
        dCtx.fillRect(0, py, width, plankStep);

        // Dark recessed plank seam in diffuse + bump + slightly rougher seam
        dCtx.fillStyle = py < antifoulPx ? 'rgba(5, 18, 34, 0.42)' : 'rgba(22, 6, 4, 0.45)';
        dCtx.fillRect(0, py, width, 1.5);
        bCtx.fillStyle = 'rgb(42, 42, 42)';
        bCtx.fillRect(0, py, width, 2);
        rCtx.fillStyle = 'rgb(225, 225, 225)';
        rCtx.fillRect(0, py, width, 2);

        // Subtle highlight ridge right below each seam
        bCtx.fillStyle = 'rgb(162, 162, 162)';
        bCtx.fillRect(0, py + 2, width, 1.5);

        // Random wood grain wisps & scuffed paint patches
        for (let wIdx = 0; wIdx < 16; wIdx++) {
          const sx = rand() * width;
          const sw = 24 + rand() * 85;
          const sy = py + 2 + rand() * (plankStep - 4);
          dCtx.fillStyle = `rgba(210, 224, 232, ${0.02 + rand() * 0.035})`;
          dCtx.fillRect(sx, sy, sw, 1.4);
          rCtx.fillStyle = `rgba(235, 235, 235, ${0.15 + rand() * 0.2})`;
          rCtx.fillRect(sx, sy, sw, 2.2);
        }
      }

      // --- 5. Sheer Accent Stripes (weathered red + off-white + pale sea-trim) ---
      const drawSheerStripe = (offsetBelowGunwale: number, thicknessPx: number, color: string) => {
        dCtx.strokeStyle = color;
        dCtx.lineWidth = thicknessPx;
        dCtx.beginPath();
        const steps = 48;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const sec = sampleHullSection(t);
          const px = (bowOnRight ? 1 - t : t) * width;
          const py = worldYToPx(sec.gunwaleY - offsetBelowGunwale);
          if (i === 0) dCtx.moveTo(px, py);
          else dCtx.lineTo(px, py);
        }
        dCtx.stroke();
      };

      drawSheerStripe(0.15, 11, '#a92c25'); // Sun-weathered crimson sheer band
      drawSheerStripe(0.32, 7, '#d9e0e5'); // Slightly weathered off-white stripe
      drawSheerStripe(0.43, 3.5, '#2b95ab'); // Subtle muted turquoise trim

      // Thin weathered boot-top white line right above antifouling
      dCtx.fillStyle = 'rgba(218, 226, 232, 0.82)';
      dCtx.fillRect(0, worldYToPx(0.16), width, antifoulPx - worldYToPx(0.16));

      // --- 6. Waterline Marine Algae & Salt Crust Staining ---
      const algaeGrad = dCtx.createLinearGradient(0, worldYToPx(0.24), 0, worldYToPx(-0.16));
      algaeGrad.addColorStop(0.0, 'rgba(180, 195, 185, 0.0)');
      algaeGrad.addColorStop(0.35, 'rgba(205, 214, 206, 0.14)'); // Salt spray chalk band
      algaeGrad.addColorStop(0.65, 'rgba(42, 66, 38, 0.36)'); // Dark olive marine moss
      algaeGrad.addColorStop(1.0, 'rgba(24, 42, 22, 0.0)');
      dCtx.fillStyle = algaeGrad;
      dCtx.fillRect(0, worldYToPx(0.24), width, worldYToPx(-0.16) - worldYToPx(0.24));

      // Organic mottled waterline scum & salt blotches
      for (let i = 0; i < 110; i++) {
        const bx = rand() * width;
        const by = wlPx + (rand() - 0.6) * 28;
        const rx = 5 + rand() * 18;
        const ry = 2 + rand() * 6;
        dCtx.fillStyle =
          rand() > 0.45
            ? `rgba(48, 72, 42, ${0.12 + rand() * 0.18})`
            : `rgba(215, 222, 218, ${0.08 + rand() * 0.12})`;
        dCtx.beginPath();
        dCtx.ellipse(bx, by, rx, ry, 0, 0, Math.PI * 2);
        dCtx.fill();
      }

      // --- 7. Scupper Holes & Vertical Rust Drips Running Down Hull Sides ---
      const scupperTs = [0.16, 0.28, 0.42, 0.56, 0.7, 0.84];
      for (const st of scupperTs) {
        const sec = sampleHullSection(st);
        const sx = (bowOnRight ? 1 - st : st) * width;
        const sy = worldYToPx(sec.deckY + 0.04);

        // Dark drainage slot
        dCtx.fillStyle = '#0c1118';
        dCtx.fillRect(sx - 5, sy - 2, 10, 4.5);
        bCtx.fillStyle = 'rgb(15, 15, 15)';
        bCtx.fillRect(sx - 5, sy - 2, 10, 4.5);

        // Tapered rusty brown runoff streak dripping toward the waterline
        const dripLen = 28 + rand() * 44;
        const dripGrad = dCtx.createLinearGradient(0, sy, 0, sy + dripLen);
        dripGrad.addColorStop(0.0, 'rgba(116, 48, 22, 0.65)');
        dripGrad.addColorStop(0.5, 'rgba(128, 58, 28, 0.34)');
        dripGrad.addColorStop(1.0, 'rgba(116, 48, 22, 0.0)');
        dCtx.fillStyle = dripGrad;
        dCtx.beginPath();
        dCtx.moveTo(sx - 4.5, sy + 2);
        dCtx.lineTo(sx + 4.5, sy + 2);
        dCtx.lineTo(sx + 2.5 + (rand() - 0.5) * 3, sy + dripLen);
        dCtx.lineTo(sx - 2.0 + (rand() - 0.5) * 3, sy + dripLen);
        dCtx.closePath();
        dCtx.fill();

        // Rust streak is slightly rougher
        rCtx.fillStyle = 'rgba(232, 232, 232, 0.65)';
        rCtx.fillRect(sx - 3, sy + 2, 6, dripLen * 0.8);
      }

      // Subtle fender rub scuff marks along midship-to-stern where tires touch
      for (const ft of TIRE_FENDER_STATIONS) {
        const sec = sampleHullSection(ft);
        const fx = (bowOnRight ? 1 - ft : ft) * width;
        const fy = worldYToPx(sec.gunwaleY - 0.62);
        dCtx.fillStyle = 'rgba(18, 22, 26, 0.22)';
        dCtx.beginPath();
        dCtx.ellipse(fx, fy, 17, 20, 0, 0, Math.PI * 2);
        dCtx.fill();
      }

      // --- 8. Traditional Vietnamese "Mắt tàu" (Painted Fish Eye) ---
      const eyeT = 0.105;
      const eyeSec = sampleHullSection(eyeT);
      const eyeX = (bowOnRight ? 1 - eyeT : eyeT) * width;
      const eyeY = worldYToPx(eyeSec.gunwaleY - 0.76);
      const faceDir = bowOnRight ? 1 : -1;

      dCtx.save();
      dCtx.translate(eyeX, eyeY);
      dCtx.scale(faceDir, 1);

      dCtx.beginPath();
      dCtx.moveTo(-40, -2);
      dCtx.quadraticCurveTo(0, -22, 42, 4);
      dCtx.quadraticCurveTo(0, 20, -40, -2);
      dCtx.closePath();
      dCtx.fillStyle = '#e7ecee';
      dCtx.fill();
      dCtx.lineWidth = 3.8;
      dCtx.strokeStyle = '#9e211e';
      dCtx.stroke();

      dCtx.lineWidth = 1.6;
      dCtx.strokeStyle = '#0f172a';
      dCtx.stroke();

      dCtx.beginPath();
      dCtx.ellipse(8, 1, 13.5, 10, 0.12, 0, Math.PI * 2);
      dCtx.fillStyle = '#090d16';
      dCtx.fill();

      dCtx.beginPath();
      dCtx.arc(13, -3, 3.2, 0, Math.PI * 2);
      dCtx.fillStyle = '#f8fafc';
      dCtx.fill();
      dCtx.restore();
    };

    drawSide(0, 256, true);
    drawSide(256, 256, false);

    // Snapshot weathered base hull before painting registration number so boatCode can update dynamically
    baseDCtx.drawImage(diffCanvas, 0, 0);
  }

  const drawRegistrationStencil = (regText: string) => {
    if (!dCtx || !baseDCtx) return;
    const cleanText = (regText.trim() || 'NA-90268-TS').toUpperCase().slice(0, 16);
    dCtx.clearRect(0, 0, width, height);
    dCtx.drawImage(baseDiffCanvas, 0, 0);

    const paintBand = (bandTopY: number, bandHeight: number, bowOnRight: boolean) => {
      const worldYToPx = (wy: number): number => {
        const norm = (wy - HULL_UV_Y_MIN) / (HULL_UV_Y_MAX - HULL_UV_Y_MIN);
        return bandTopY + bandHeight * (1 - norm);
      };
      const regT = 0.295;
      const regSec = sampleHullSection(regT);
      const regX = (bowOnRight ? 1 - regT : regT) * width;
      const regY = worldYToPx(regSec.gunwaleY - 0.72);

      dCtx.save();
      dCtx.font = cleanText.length > 12 ? 'bold 21px "Segoe UI", Arial, sans-serif' : 'bold 25px "Segoe UI", Arial, sans-serif';
      dCtx.textAlign = 'center';
      dCtx.textBaseline = 'middle';
      dCtx.lineWidth = 3.5;
      dCtx.strokeStyle = 'rgba(7, 25, 48, 0.78)';
      dCtx.strokeText(cleanText, regX, regY);
      dCtx.fillStyle = 'rgba(235, 240, 244, 0.92)';
      dCtx.fillText(cleanText, regX, regY);
      dCtx.restore();
    };

    paintBand(0, 256, true);
    paintBand(256, 256, false);
  };

  let currentReg = registrationNumber;
  drawRegistrationStencil(currentReg);

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 4;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = 4;

  const repaintRegistration = (nextRegistration: string) => {
    const normalized = (nextRegistration.trim() || 'NA-90268-TS').toUpperCase().slice(0, 16);
    if (normalized === currentReg) return;
    currentReg = normalized;
    drawRegistrationStencil(currentReg);
    map.needsUpdate = true;
  };

  return { map, roughnessMap, bumpMap, repaintRegistration };
}

/** Generates weathered aged-ivory cabin siding (rain streaks, lower grime, subtle vertical wood panels). */
function createCabinPBRTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const dCanvas = document.createElement('canvas');
  dCanvas.width = size;
  dCanvas.height = size;
  const dCtx = dCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  const rand = createSeededRand(7741);

  if (dCtx && rCtx && bCtx) {
    // Aged off-white / warm sea-salt ivory base
    dCtx.fillStyle = '#d5d0be';
    dCtx.fillRect(0, 0, size, size);

    rCtx.fillStyle = 'rgb(202, 202, 202)'; // Matte ~0.79
    rCtx.fillRect(0, 0, size, size);

    bCtx.fillStyle = 'rgb(132, 132, 132)';
    bCtx.fillRect(0, 0, size, size);

    // Subtle vertical wooden panel seams
    for (let x = 0; x < size; x += 24) {
      const shade = Math.floor((rand() - 0.5) * 10);
      dCtx.fillStyle = shade > 0 ? `rgba(255,255,255,${shade * 0.004})` : `rgba(40,35,25,${-shade * 0.005})`;
      dCtx.fillRect(x, 0, 24, size);

      dCtx.fillStyle = 'rgba(65, 58, 45, 0.22)';
      dCtx.fillRect(x, 0, 1.5, size);
      bCtx.fillStyle = 'rgb(74, 74, 74)';
      bCtx.fillRect(x, 0, 2, size);
    }

    // Damp roof-eave shadow & rain runoff grime at top (y = 0..110)
    const topGrime = dCtx.createLinearGradient(0, 0, 0, 115);
    topGrime.addColorStop(0.0, 'rgba(68, 62, 50, 0.36)');
    topGrime.addColorStop(0.6, 'rgba(84, 76, 62, 0.12)');
    topGrime.addColorStop(1.0, 'rgba(84, 76, 62, 0.0)');
    dCtx.fillStyle = topGrime;
    dCtx.fillRect(0, 0, size, 115);

    // Splash grime & mildew darkening at wall foot (y = 390..512)
    const botGrime = dCtx.createLinearGradient(0, 380, 0, size);
    botGrime.addColorStop(0.0, 'rgba(62, 56, 44, 0.0)');
    botGrime.addColorStop(0.55, 'rgba(68, 58, 44, 0.22)');
    botGrime.addColorStop(1.0, 'rgba(48, 42, 32, 0.48)');
    dCtx.fillStyle = botGrime;
    dCtx.fillRect(0, 380, size, size - 380);

    // Subtle vertical rain & rust streaks
    for (let i = 0; i < 38; i++) {
      const sx = rand() * size;
      const sy = rand() * 140;
      const len = 70 + rand() * 210;
      const isRust = rand() > 0.72;
      const g = dCtx.createLinearGradient(0, sy, 0, sy + len);
      g.addColorStop(0.0, isRust ? 'rgba(128, 66, 36, 0.24)' : 'rgba(82, 78, 68, 0.16)');
      g.addColorStop(1.0, 'rgba(82, 78, 68, 0.0)');
      dCtx.fillStyle = g;
      dCtx.fillRect(sx, sy, 2 + rand() * 4, len);
    }

    // Fine plaster/paint roughness variation
    for (let i = 0; i < 160; i++) {
      const px = rand() * size;
      const py = rand() * size;
      const val = 175 + Math.floor(rand() * 55);
      rCtx.fillStyle = `rgba(${val},${val},${val},0.28)`;
      rCtx.fillRect(px, py, 12 + rand() * 24, 12 + rand() * 24);
    }
  }

  const map = new THREE.CanvasTexture(dCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, roughnessMap, bumpMap };
}

/** Generates salt-bleached tropical wood deck diffuse + roughness + bump textures. */
function createWoodDeckTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d');

  const rand = createSeededRand(4219);

  if (cCtx && rCtx && bCtx) {
    cCtx.fillStyle = '#7e6143';
    cCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(205, 205, 205)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#888888';
    bCtx.fillRect(0, 0, size, size);

    const plankCount = 16;
    const plankW = size / plankCount;

    for (let i = 0; i < plankCount; i++) {
      const px = i * plankW;
      const shade = Math.floor((rand() - 0.5) * 28);
      const r = THREE.MathUtils.clamp(132 + shade, 92, 165);
      const g = THREE.MathUtils.clamp(102 + Math.floor(shade * 0.8), 72, 130);
      const b = THREE.MathUtils.clamp(71 + Math.floor(shade * 0.6), 48, 96);

      cCtx.fillStyle = `rgb(${r},${g},${b})`;
      cCtx.fillRect(px + 1, 0, plankW - 2, size);

      const roughVal = 175 + Math.floor(rand() * 48);
      rCtx.fillStyle = `rgb(${roughVal},${roughVal},${roughVal})`;
      rCtx.fillRect(px + 1, 0, plankW - 2, size);

      const bumpShade = 138 + Math.floor((rand() - 0.5) * 24);
      bCtx.fillStyle = `rgb(${bumpShade},${bumpShade},${bumpShade})`;
      bCtx.fillRect(px + 1, 0, plankW - 2, size);

      for (let gIdx = 0; gIdx < 12; gIdx++) {
        const gx = px + 2 + rand() * (plankW - 4);
        cCtx.strokeStyle = `rgba(48, 32, 16, ${0.07 + rand() * 0.09})`;
        cCtx.lineWidth = 1;
        cCtx.beginPath();
        cCtx.moveTo(gx, 0);
        cCtx.lineTo(gx + (rand() - 0.5) * 3, size);
        cCtx.stroke();
      }

      // Dark caulking seam
      cCtx.fillStyle = '#2b1e14';
      cCtx.fillRect(px, 0, 2, size);
      bCtx.fillStyle = '#1d1d1d';
      bCtx.fillRect(px, 0, 2, size);

      const jointY = Math.floor(((i * 97) % 420) + 40);
      cCtx.fillStyle = '#332418';
      cCtx.fillRect(px, jointY, plankW, 2);
      bCtx.fillStyle = '#242424';
      bCtx.fillRect(px, jointY, plankW, 2);
    }

    // Damp working-deck patches (slightly darker & glossier where fish water splashes)
    for (let i = 0; i < 14; i++) {
      const wx = rand() * size;
      const wy = rand() * size;
      const rad = 25 + rand() * 55;
      cCtx.fillStyle = 'rgba(26, 20, 14, 0.13)';
      cCtx.beginPath();
      cCtx.arc(wx, wy, rad, 0, Math.PI * 2);
      cCtx.fill();

      rCtx.fillStyle = 'rgba(95, 95, 95, 0.45)';
      rCtx.beginPath();
      rCtx.arc(wx, wy, rad, 0, Math.PI * 2);
      rCtx.fill();
    }
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 4);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(2, 4);
  roughnessMap.colorSpace = THREE.NoColorSpace;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 4);
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, roughnessMap, bumpMap };
}

/** Generates woven diamond-mesh purse-seine net diffuse + bump textures. */
function createPurseNetPBRTextures(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  if (cCtx && bCtx) {
    // Deep damp olive-green / weathered brown tarred nylon base
    cCtx.fillStyle = '#182b23';
    cCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#383838';
    bCtx.fillRect(0, 0, size, size);

    // Broad organic folded shadow bands
    for (let y = 0; y < size; y += 36) {
      const grad = cCtx.createLinearGradient(0, y, 0, y + 36);
      grad.addColorStop(0.0, 'rgba(12, 18, 14, 0.55)');
      grad.addColorStop(0.45, 'rgba(64, 54, 34, 0.28)');
      grad.addColorStop(1.0, 'rgba(12, 18, 14, 0.55)');
      cCtx.fillStyle = grad;
      cCtx.fillRect(0, y, size, 36);
    }

    // Crisp knotted diamond lattice mesh + strong bump knots
    const step = 12;
    cCtx.lineWidth = 1.8;
    bCtx.lineWidth = 2.0;

    for (let i = -size; i < size * 2; i += step) {
      cCtx.strokeStyle = 'rgba(54, 82, 65, 0.85)';
      cCtx.beginPath();
      cCtx.moveTo(i, 0);
      cCtx.lineTo(i + size, size);
      cCtx.stroke();

      cCtx.strokeStyle = 'rgba(72, 62, 42, 0.75)';
      cCtx.beginPath();
      cCtx.moveTo(i + size, 0);
      cCtx.lineTo(i, size);
      cCtx.stroke();

      bCtx.strokeStyle = 'rgb(215, 215, 215)';
      bCtx.beginPath();
      bCtx.moveTo(i, 0);
      bCtx.lineTo(i + size, size);
      bCtx.stroke();
      bCtx.beginPath();
      bCtx.moveTo(i + size, 0);
      bCtx.lineTo(i, size);
      bCtx.stroke();
    }
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 2);
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, bumpMap };
}

/** Generates a crisp Vietnamese national flag (Cờ đỏ sao vàng) texture. */
function createVietnamFlagTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 170;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#cf241d';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerR = h * 0.31;
    const innerR = outerR * 0.382;

    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#f8d718';
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds the custom lofted curved wooden hull exterior geometry (Starboard + Port + Transom).
 */
function buildLoftedHullExteriorGeometry(): THREE.BufferGeometry {
  const zSegs = 28;
  const sSegs = 12;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const worldYToBandV = (wy: number, isStarboard: boolean): number => {
    const norm = THREE.MathUtils.clamp(
      (wy - HULL_UV_Y_MIN) / (HULL_UV_Y_MAX - HULL_UV_Y_MIN),
      0.01,
      0.99,
    );
    return isStarboard ? 0.5 + norm * 0.5 : norm * 0.5;
  };

  const grid: { x: number; y: number; z: number }[][] = [];
  for (let iz = 0; iz <= zSegs; iz++) {
    const t = iz / zSegs;
    const sec = sampleHullSection(t);
    const col: { x: number; y: number; z: number }[] = [];
    for (let is = 0; is <= sSegs; is++) {
      const s = is / sSegs;
      const pt = sampleSectionCurve(sec, s);
      col.push({ x: pt.x, y: pt.y, z: sec.z });
    }
    grid.push(col);
  }

  const pushSide = (isStarboard: boolean) => {
    const baseVertex = positions.length / 3;
    const signX = isStarboard ? 1 : -1;

    for (let iz = 0; iz <= zSegs; iz++) {
      const t = iz / zSegs;
      const u = isStarboard ? 1 - t : t;
      for (let is = 0; is <= sSegs; is++) {
        const pt = grid[iz][is];
        positions.push(pt.x * signX, pt.y, pt.z);
        uvs.push(u, worldYToBandV(pt.y, isStarboard));
      }
    }

    const stride = sSegs + 1;
    for (let iz = 0; iz < zSegs; iz++) {
      for (let is = 0; is < sSegs; is++) {
        const p00 = baseVertex + iz * stride + is;
        const p10 = baseVertex + (iz + 1) * stride + is;
        const p01 = baseVertex + iz * stride + (is + 1);
        const p11 = baseVertex + (iz + 1) * stride + (is + 1);

        if (isStarboard) {
          indices.push(p00, p01, p10);
          indices.push(p10, p01, p11);
        } else {
          indices.push(p00, p10, p01);
          indices.push(p10, p11, p01);
        }
      }
    }
  };

  pushSide(true);
  pushSide(false);

  // Stern transom cap at iz = zSegs (outward normal +Z)
  const transomBase = positions.length / 3;
  const sternCol = grid[zSegs];
  for (let is = 0; is <= sSegs; is++) {
    const pt = sternCol[is];
    const v = worldYToBandV(pt.y, true);
    positions.push(-pt.x, pt.y, pt.z);
    uvs.push(0.02, v);
    positions.push(pt.x, pt.y, pt.z);
    uvs.push(0.06, v);
  }
  for (let is = 0; is < sSegs; is++) {
    const lBot = transomBase + is * 2;
    const rBot = lBot + 1;
    const lTop = transomBase + (is + 1) * 2;
    const rTop = lTop + 1;
    indices.push(lBot, rBot, lTop);
    indices.push(rBot, rTop, lTop);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds deck, inner bulwark, heavy dark timber gunwale cap rail + twin rub rails + curved stem. */
function buildBulwarkAndDeckGeometries(): {
  deckGeo: THREE.BufferGeometry;
  innerBulwarkGeo: THREE.BufferGeometry;
  woodTrimGeo: THREE.BufferGeometry;
} {
  const zSegs = 28;
  const wallThickness = 0.12;

  const deckPos: number[] = [];
  const deckUv: number[] = [];
  const deckIdx: number[] = [];

  for (let iz = 0; iz <= zSegs; iz++) {
    const t = iz / zSegs;
    const sec = sampleHullSection(t);
    const w = Math.max(0.02, sampleSectionCurve(sec, 0.72).x - wallThickness * 0.6);

    deckPos.push(-w, sec.deckY, sec.z);
    deckUv.push(0.5 - w / 4.2, t);

    deckPos.push(w, sec.deckY, sec.z);
    deckUv.push(0.5 + w / 4.2, t);
  }

  for (let iz = 0; iz < zSegs; iz++) {
    const pBow = iz * 2;
    const sBow = pBow + 1;
    const pStern = (iz + 1) * 2;
    const sStern = pStern + 1;
    deckIdx.push(pBow, pStern, sBow);
    deckIdx.push(sBow, pStern, sStern);
  }

  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(deckUv, 2));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();

  // Inner bulwark walls
  const inPos: number[] = [];
  const inIdx: number[] = [];

  const pushInnerSide = (isStarboard: boolean) => {
    const base = inPos.length / 3;
    const signX = isStarboard ? 1 : -1;
    for (let iz = 0; iz <= zSegs; iz++) {
      const t = iz / zSegs;
      const sec = sampleHullSection(t);
      const botX = Math.max(0.02, sampleSectionCurve(sec, 0.72).x - wallThickness);
      const topX = Math.max(0.02, sampleSectionCurve(sec, 1.0).x - wallThickness);
      inPos.push(botX * signX, sec.deckY, sec.z);
      inPos.push(topX * signX, sec.gunwaleY, sec.z);
    }
    for (let iz = 0; iz < zSegs; iz++) {
      const b0 = base + iz * 2;
      const t0 = b0 + 1;
      const b1 = base + (iz + 1) * 2;
      const t1 = b1 + 1;
      if (isStarboard) {
        inIdx.push(b0, b1, t0);
        inIdx.push(b1, t1, t0);
      } else {
        inIdx.push(b0, t0, b1);
        inIdx.push(b1, t0, t1);
      }
    }
  };

  pushInnerSide(true);
  pushInnerSide(false);

  const sternSec = sampleHullSection(1.0);
  const sBotW = Math.max(0.02, sampleSectionCurve(sternSec, 0.72).x - wallThickness);
  const sTopW = Math.max(0.02, sampleSectionCurve(sternSec, 1.0).x - wallThickness);
  const stZ = sternSec.z - wallThickness;
  const sb = inPos.length / 3;
  inPos.push(-sBotW, sternSec.deckY, stZ);
  inPos.push(sBotW, sternSec.deckY, stZ);
  inPos.push(-sTopW, sternSec.gunwaleY, stZ);
  inPos.push(sTopW, sternSec.gunwaleY, stZ);
  inIdx.push(sb, sb + 2, sb + 1);
  inIdx.push(sb + 1, sb + 2, sb + 3);

  const innerBulwarkGeo = new THREE.BufferGeometry();
  innerBulwarkGeo.setAttribute('position', new THREE.Float32BufferAttribute(inPos, 3));
  innerBulwarkGeo.setIndex(inIdx);
  innerBulwarkGeo.computeVertexNormals();

  // Heavy dark timber gunwale cap rail + twin thick protective rub rails + sweeping bow stem
  const trimParts: THREE.BufferGeometry[] = [];
  const railHeight = 0.095;

  for (const signX of [-1, 1]) {
    for (let iz = 0; iz < zSegs; iz++) {
      const t0 = iz / zSegs;
      const t1 = (iz + 1) / zSegs;
      const s0 = sampleHullSection(t0);
      const s1 = sampleHullSection(t1);
      const p0 = sampleSectionCurve(s0, 1.0);
      const p1 = sampleSectionCurve(s1, 1.0);

      // Thick gunwale timber cap
      trimParts.push(
        makePipeBetween(
          new THREE.Vector3((p0.x - 0.04) * signX, s0.gunwaleY + railHeight * 0.35, s0.z),
          new THREE.Vector3((p1.x - 0.04) * signX, s1.gunwaleY + railHeight * 0.35, s1.z),
          0.088,
          4,
        ),
      );

      // Upper heavy timber rub rail (gờ chống va trên)
      const ru0 = sampleSectionCurve(s0, 0.87);
      const ru1 = sampleSectionCurve(s1, 0.87);
      trimParts.push(
        makePipeBetween(
          new THREE.Vector3((ru0.x + 0.045) * signX, ru0.y, s0.z),
          new THREE.Vector3((ru1.x + 0.045) * signX, ru1.y, s1.z),
          0.065,
          4,
        ),
      );

      // Lower deck-level timber rub rail (gờ chống va dưới)
      const rl0 = sampleSectionCurve(s0, 0.72);
      const rl1 = sampleSectionCurve(s1, 0.72);
      trimParts.push(
        makePipeBetween(
          new THREE.Vector3((rl0.x + 0.042) * signX, rl0.y, s0.z),
          new THREE.Vector3((rl1.x + 0.042) * signX, rl1.y, s1.z),
          0.058,
          4,
        ),
      );
    }
  }

  // Stern cap rail
  const sternTopX = sampleSectionCurve(sternSec, 1.0).x - 0.04;
  trimParts.push(
    makePipeBetween(
      new THREE.Vector3(-sternTopX, sternSec.gunwaleY + railHeight * 0.35, sternSec.z - 0.04),
      new THREE.Vector3(sternTopX, sternSec.gunwaleY + railHeight * 0.35, sternSec.z - 0.04),
      0.088,
      4,
    ),
  );

  // Curved proud Vietnamese bow stem post (2-segment swept rake rising cleanly above sheer)
  trimParts.push(
    makePipeBetween(
      new THREE.Vector3(0, -0.75, -7.75),
      new THREE.Vector3(0, 0.95, -8.08),
      0.115,
      6,
    ),
  );
  trimParts.push(
    makePipeBetween(
      new THREE.Vector3(0, 0.92, -8.07),
      new THREE.Vector3(0, 2.74, -8.46),
      0.105,
      6,
    ),
  );

  // Underwater deep keel skeg (rudder blade is mounted separately on `mounts.rudder` so it pivots live)
  trimParts.push(makeTransformedBox(0.18, 0.34, 12.2, 0, -1.52, 0.4));

  return {
    deckGeo,
    innerBulwarkGeo,
    woodTrimGeo: mergePrepared(trimParts),
  };
}

/**
 * Builds a layered, organically folded purse-seine net pile (5 stacked draped folded ridges)
 * replacing the coarse sphere, plus a continuous chain of cork floats along the net edge.
 */
function buildLayeredPurseNetGeometries(netDeckY: number): {
  netGeo: THREE.BufferGeometry;
  corkGeo: THREE.BufferGeometry;
} {
  const layerConfigs = [
    { zCenter: 6.85, yBase: netDeckY + 0.02, width: 2.55, depth: 1.05, height: 0.46, phase: 0.0 },
    { zCenter: 6.18, yBase: netDeckY + 0.06, width: 2.75, depth: 1.15, height: 0.56, phase: 1.1 },
    { zCenter: 5.55, yBase: netDeckY + 0.04, width: 2.5, depth: 0.98, height: 0.44, phase: 2.2 },
    { zCenter: 6.48, yBase: netDeckY + 0.38, width: 2.25, depth: 1.0, height: 0.42, phase: 3.4 },
    { zCenter: 5.92, yBase: netDeckY + 0.42, width: 2.05, depth: 0.88, height: 0.36, phase: 4.7 },
  ];

  const netParts: THREE.BufferGeometry[] = [];
  for (const cfg of layerConfigs) {
    const segX = 14;
    const segZ = 6;
    const g = new THREE.PlaneGeometry(cfg.width, cfg.depth, segX, segZ);
    g.rotateX(-Math.PI / 2);

    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const nx = vx / (cfg.width * 0.5);
      const nz = vz / (cfg.depth * 0.5);
      const edgeMask = Math.max(0, 1 - nx * nx * 0.85) * Math.max(0, 1 - nz * nz * 0.85);
      const arch = Math.pow(edgeMask, 0.52);

      // Undulating fabric fold creases across the heaped net
      const fold =
        1.0 +
        0.16 * Math.sin(vx * 3.4 + cfg.phase) +
        0.1 * Math.cos(vz * 5.2 - vx * 2.1 + cfg.phase);
      const y = cfg.yBase + cfg.height * arch * fold;
      const swayZ = Math.sin(vx * 2.1 + cfg.phase) * 0.08 * edgeMask;

      pos.setXYZ(i, vx, y, cfg.zCenter + vz + swayZ);
    }
    g.computeVertexNormals();
    netParts.push(prepForMerge(g));
  }

  // Neat continuous chain of 22 yellow/white cork headline floats laid along the front-top fold
  const corkParts: THREE.BufferGeometry[] = [];
  const floatCount = 22;
  for (let i = 0; i < floatCount; i++) {
    const u = i / (floatCount - 1);
    const angle = (u - 0.5) * Math.PI * 1.15;
    const fx = Math.sin(angle) * 1.24;
    const fz = 5.58 + (1 - Math.cos(angle)) * 1.35 + Math.sin(u * Math.PI * 3) * 0.1;
    const fy = netDeckY + 0.62 + 0.24 * Math.sin(u * Math.PI) + 0.04 * Math.cos(u * 14);
    const yaw = angle + Math.PI * 0.5;
    corkParts.push(
      makeTransformedCylinder(0.068, 0.068, 0.145, 7, fx, fy, fz, Math.PI * 0.48, yaw, 0.15),
    );
  }

  return {
    netGeo: mergePrepared(netParts),
    corkGeo: mergePrepared(corkParts),
  };
}

const CONTACT_FOAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CONTACT_FOAM_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform float uTime;
  uniform vec3 uFoamTint;
  uniform float uDayFactor;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise2D(p);
      p = p * 2.05 + vec2(11.3, 27.1);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    // vUv.y = 0 at hull waterline contact, 1 at outer sea edge
    float radial = vUv.y;

    // Gentle breathing oscillation along the waterline perimeter
    vec2 p1 = vec2(vUv.x * 26.0 + uTime * 0.16, radial * 3.8 - uTime * 0.42);
    vec2 p2 = vec2(vUv.x * 52.0 - uTime * 0.22, radial * 6.5 - uTime * 0.65);
    float n = fbm(p1) * 0.65 + noise2D(p2) * 0.35;

    // Soft feathered radial fade: hugs hull cleanly, reaches 0 alpha well before outer mesh border
    float innerEdge = smoothstep(0.0, 0.16, radial);
    float outerEdge = pow(1.0 - smoothstep(0.14 + (n - 0.5) * 0.24, 0.86, radial), 1.65);
    float foamLace = smoothstep(0.28, 0.8, n + (1.0 - radial) * 0.36);

    float alpha = innerEdge * outerEdge * foamLace * mix(0.32, 0.52, uDayFactor);
    if (alpha < 0.008) discard;

    gl_FragColor = vec4(uFoamTint, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Builds a smooth closed waterline contact foam ribbon hugging the exact hull contour at y = 0. */
function createWaterlineContactFoamMesh(): {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  // Build a smooth closed counter-clockwise perimeter (bow -> starboard -> rounded stern -> port -> bow)
  const rawPts: { x: number; z: number }[] = [];
  const sideSteps = 26;

  // Starboard side from bow (t = 0.015) to stern corner (t = 0.985)
  for (let i = 0; i <= sideSteps; i++) {
    const t = 0.015 + (0.97 * i) / sideSteps;
    rawPts.push({ x: sampleWaterlineHalfBeam(t), z: -8.0 + 16.0 * t });
  }

  // Smooth rounded stern transom arc so outer foam has zero sharp protruding corner triangles
  const sternW = sampleWaterlineHalfBeam(0.985);
  const sternArcSteps = 8;
  for (let i = 1; i < sternArcSteps; i++) {
    const u = i / sternArcSteps; // 0 = starboard corner, 1 = port corner
    const x = THREE.MathUtils.lerp(sternW, -sternW, u);
    const bulge = Math.sin(u * Math.PI) * 0.16;
    rawPts.push({ x, z: 7.82 + bulge });
  }

  // Port side from stern corner (t = 0.985) back to bow (t = 0.015)
  for (let i = sideSteps; i >= 0; i--) {
    const t = 0.015 + (0.97 * i) / sideSteps;
    rawPts.push({ x: -sampleWaterlineHalfBeam(t), z: -8.0 + 16.0 * t });
  }

  // Smooth outward normals averaged across neighboring segments for a clean miter-free closed loop
  const nPts = rawPts.length;
  const normals: { nx: number; nz: number }[] = [];
  for (let i = 0; i < nPts; i++) {
    const prev = rawPts[(i - 1 + nPts) % nPts];
    const next = rawPts[(i + 1) % nPts];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    // Outward normal for clockwise-from-top loop (bow -> +X -> +Z -> -X -> bow): (+tz, -tx)
    const len = Math.hypot(tz, -tx) || 1;
    normals.push({ nx: tz / len, nz: -tx / len });
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const innerInset = -0.1;
  const outerSpread = 0.62;
  const foamY = 0.03;

  // Duplicate seam vertex (i = nPts wraps back to 0) so UV u runs cleanly 0 -> 1
  for (let i = 0; i <= nPts; i++) {
    const idx = i % nPts;
    const pt = rawPts[idx];
    const n = normals[idx];
    const u = i / nPts;

    // Slight taper near bow tip & transom so foam wraps tightly around the hull
    const sternTaper = pt.z > 7.4 ? 0.72 : 1.0;
    const spread = outerSpread * sternTaper;

    positions.push(pt.x + n.nx * innerInset, foamY, pt.z + n.nz * innerInset);
    uvs.push(u, 0);

    positions.push(pt.x + n.nx * spread, foamY - 0.025, pt.z + n.nz * spread);
    uvs.push(u, 1);
  }

  for (let i = 0; i < nPts; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    indices.push(a, c, b);
    indices.push(b, c, d);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.ShaderMaterial({
    vertexShader: CONTACT_FOAM_VERTEX,
    fragmentShader: CONTACT_FOAM_FRAGMENT,
    uniforms: {
      uTime: { value: 0 },
      uFoamTint: { value: new THREE.Color(0xdce7ec) },
      uDayFactor: { value: 1.0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'waterline_contact_foam';
  mesh.renderOrder = 2;
  return { mesh, geometry, material };
}

/** Creates the standardized BoatMounts anchor hierarchy (preserved identically for Step 2B/2C & GLB swap). */
function createBoatMounts(): BoatMounts {
  const makeMount = (name: string, x: number, y: number, z: number): THREE.Object3D => {
    const obj = new THREE.Object3D();
    obj.name = name;
    obj.position.set(x, y, z);
    return obj;
  };

  return {
    buoyancyPoints: {
      // Symmetrically balanced around z = 0 so bow (-Z) and stern (+Z) carry equal buoyancy reserve
      bow: makeMount('mount_buoyancy_bow', 0, 0, -6.4),
      stern: makeMount('mount_buoyancy_stern', 0, 0, 6.4),
      port: makeMount('mount_buoyancy_port', -1.92, 0, 0.0),
      starboard: makeMount('mount_buoyancy_starboard', 1.92, 0, 0.0),
      bowPort: makeMount('mount_buoyancy_bow_port', -1.4, 0, -3.6),
      bowStarboard: makeMount('mount_buoyancy_bow_starboard', 1.4, 0, -3.6),
      sternPort: makeMount('mount_buoyancy_stern_port', -1.58, 0, 3.6),
      sternStarboard: makeMount('mount_buoyancy_stern_starboard', 1.58, 0, 3.6),
    },
    propeller: makeMount('mount_propeller', 0, -0.72 + DRAFT_SINK_OFFSET, 6.95),
    rudder: makeMount('mount_rudder', 0, -1.12, 7.42),
    netStern: makeMount('mount_net_stern', 0, 1.85 + DRAFT_SINK_OFFSET, 7.85),
    cabinInterior: makeMount('mount_cabin_interior', 0, 2.35, 2.15),
    lightEmissiveMeshes: [],
    cabinGlassMesh: null,
    coiledNetMeshes: [],
    radarSpinner: null,
  };
}

/**
 * Creates a complete `BoatVisualRig` for the 16m Vietnamese wooden purse-seine vessel.
 * Weathered PBR textures, recessed wheelhouse, tire fenders, layered purse-seine net,
 * deck props, taut rigging cables, and waterline contact foam ring (< 14,000 tris).
 */
export function createBoatVisualRig(options: BoatVisualRigOptions = {}): BoatVisualRig {
  const root = new THREE.Group();
  root.name = 'vietnamese_purse_seine_boat';

  const mounts = createBoatMounts();
  const mountGroup = new THREE.Group();
  mountGroup.name = 'boat_mounts';
  mountGroup.add(
    mounts.buoyancyPoints.bow,
    mounts.buoyancyPoints.stern,
    mounts.buoyancyPoints.port,
    mounts.buoyancyPoints.starboard,
    mounts.buoyancyPoints.bowPort,
    mounts.buoyancyPoints.bowStarboard,
    mounts.buoyancyPoints.sternPort,
    mounts.buoyancyPoints.sternStarboard,
    mounts.propeller,
    mounts.rudder,
    mounts.netStern,
    mounts.cabinInterior,
  );
  root.add(mountGroup);

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const ownedTextures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    ownedTextures.push(t);
    return t;
  };

  let flagGeo: THREE.PlaneGeometry | null = null;
  let flagBasePositions: Float32Array | null = null;
  let contactFoamMat: THREE.ShaderMaterial | null = null;
  const foamColorScratch = new THREE.Color();
  const foamWhiteTarget = new THREE.Color(0xf0f6f8);

  // Soft waterline contact foam ring hugs hull at y = 0 (attached for both procedural & GLB)
  const foamRing = createWaterlineContactFoamMesh();
  trackGeo(foamRing.geometry);
  trackMat(foamRing.material);
  contactFoamMat = foamRing.material;
  root.add(foamRing.mesh);

  let repaintHullRegistration: ((nextRegistration: string) => void) | null = null;

  if (options.externalModel) {
    options.externalModel.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = true;
        if (child.name.toLowerCase().includes('fishing_lamp_bulb')) {
          mounts.lightEmissiveMeshes.push(
            child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>,
          );
        }
      }
    });
    root.add(options.externalModel);
  } else {
    const visualGroup = new THREE.Group();
    visualGroup.name = 'boat_procedural_visuals';
    root.add(visualGroup);

    const regNo = options.registrationNumber ?? 'NA-90268-TS';

    // -------------------------------------------------------------------------
    // 1. Weathered Curved Wooden Hull Exterior (Diffuse + RoughnessMap + BumpMap)
    // -------------------------------------------------------------------------
    const hullPBR = createHullPBRTextures(regNo);
    trackTex(hullPBR.map);
    trackTex(hullPBR.roughnessMap);
    trackTex(hullPBR.bumpMap);
    repaintHullRegistration = hullPBR.repaintRegistration;

    const hullGeo = trackGeo(buildLoftedHullExteriorGeometry());
    const hullMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: hullPBR.map,
        roughnessMap: hullPBR.roughnessMap,
        bumpMap: hullPBR.bumpMap,
        bumpScale: 0.024,
        roughness: 1.0, // Driven per-pixel by roughnessMap (0.24 wet waterline -> 0.85 matte dry paint)
        metalness: 0.04,
        envMapIntensity: 0.78,
      }),
    );
    const hullMesh = new THREE.Mesh(hullGeo, hullMat);
    hullMesh.name = 'hull_exterior';
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    visualGroup.add(hullMesh);

    // -------------------------------------------------------------------------
    // 2. Deck, Inner Bulwark, Heavy Dark Timber Rub Rails & Gunwale Cap
    // -------------------------------------------------------------------------
    const { deckGeo, innerBulwarkGeo, woodTrimGeo } = buildBulwarkAndDeckGeometries();
    trackGeo(deckGeo);
    trackGeo(innerBulwarkGeo);
    trackGeo(woodTrimGeo);

    const deckPBR = createWoodDeckTextures();
    trackTex(deckPBR.map);
    trackTex(deckPBR.roughnessMap);
    trackTex(deckPBR.bumpMap);

    const deckMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: deckPBR.map,
        roughnessMap: deckPBR.roughnessMap,
        bumpMap: deckPBR.bumpMap,
        bumpScale: 0.028,
        roughness: 1.0,
        metalness: 0.02,
        envMapIntensity: 0.65,
      }),
    );
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.name = 'wooden_deck';
    deckMesh.receiveShadow = true;
    visualGroup.add(deckMesh);

    const innerBulwarkMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x336582,
        roughness: 0.8,
        metalness: 0.03,
        envMapIntensity: 0.65,
      }),
    );
    const innerBulwarkMesh = new THREE.Mesh(innerBulwarkGeo, innerBulwarkMat);
    innerBulwarkMesh.name = 'inner_bulwark';
    innerBulwarkMesh.castShadow = true;
    innerBulwarkMesh.receiveShadow = true;
    visualGroup.add(innerBulwarkMesh);

    const darkTimberMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3a2417,
        roughness: 0.82,
        metalness: 0.04,
        envMapIntensity: 0.6,
      }),
    );
    const woodTrimMesh = new THREE.Mesh(woodTrimGeo, darkTimberMat);
    woodTrimMesh.name = 'gunwale_and_rub_rails';
    woodTrimMesh.castShadow = true;
    woodTrimMesh.receiveShadow = true;
    visualGroup.add(woodTrimMesh);

    // -------------------------------------------------------------------------
    // 3. Weathered Recessed Cabin Walls + Doorway Steps + Fish-Hold Coamings
    // -------------------------------------------------------------------------
    const cabinDeckY = sampleHullSection(0.66).deckY;
    const roofY = cabinDeckY + 2.08;
    const cabinPBR = createCabinPBRTextures();
    trackTex(cabinPBR.map);
    trackTex(cabinPBR.roughnessMap);
    trackTex(cabinPBR.bumpMap);

    // Build real recessed bridge openings (lower wall + corner/mullion pillars + upper lintel)
    const cabinParts: THREE.BufferGeometry[] = [
      // Lower solid cabin walls below window sill (height 1.15m)
      makeTransformedBox(2.56, 1.15, 3.65, 0, cabinDeckY + 0.575, 2.38),
      // Upper cabin lintel beam above windows
      makeTransformedBox(2.58, 0.24, 3.72, 0, cabinDeckY + 1.94, 2.34),
      // 4 sturdy corner pillars (front pillars tilted gently forward like real anti-glare trawler bridges)
      makeTransformedBox(0.24, 0.78, 0.24, -1.16, cabinDeckY + 1.52, 0.52, 0.14, 0, 0),
      makeTransformedBox(0.24, 0.78, 0.24, 1.16, cabinDeckY + 1.52, 0.52, 0.14, 0, 0),
      makeTransformedBox(0.24, 0.78, 0.24, -1.16, cabinDeckY + 1.52, 4.08),
      makeTransformedBox(0.24, 0.78, 0.24, 1.16, cabinDeckY + 1.52, 4.08),
      // Mid-side structural pillars separating forward bridge window from aft doorway
      makeTransformedBox(0.22, 0.78, 0.34, -1.17, cabinDeckY + 1.52, 2.52),
      makeTransformedBox(0.22, 0.78, 0.34, 1.17, cabinDeckY + 1.52, 2.52),
      // Forward reverse-raked windshield lower brow apron
      makeTransformedBox(2.52, 0.3, 0.28, 0, cabinDeckY + 1.1, 0.52, 0.14, 0, 0),
      // Aft solid lower engine-room / crew shelter step-down
      makeTransformedBox(2.22, 1.24, 0.86, 0, cabinDeckY + 0.62, 4.52),
      // Port & Starboard doorway wooden steps / threshold curbs
      makeTransformedBox(0.24, 0.16, 0.86, -1.36, cabinDeckY + 0.08, 3.25),
      makeTransformedBox(0.24, 0.16, 0.86, 1.36, cabinDeckY + 0.08, 3.25),
      // Forward fish-hold / ice-hold hatch coaming #1
      makeTransformedBox(1.74, 0.34, 1.66, 0, sampleHullSection(0.24).deckY + 0.16, -4.15),
      // Mid-forward main catch hold hatch coaming #2
      makeTransformedBox(1.98, 0.36, 1.78, 0, sampleHullSection(0.37).deckY + 0.17, -2.05),
    ];

    const cabinBodyGeo = trackGeo(mergePrepared(cabinParts));
    const cabinBodyMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: cabinPBR.map,
        roughnessMap: cabinPBR.roughnessMap,
        bumpMap: cabinPBR.bumpMap,
        bumpScale: 0.018,
        roughness: 1.0,
        metalness: 0.02,
        envMapIntensity: 0.72,
      }),
    );
    const cabinBodyMesh = new THREE.Mesh(cabinBodyGeo, cabinBodyMat);
    cabinBodyMesh.name = 'cabin_body_and_coamings';
    cabinBodyMesh.castShadow = true;
    cabinBodyMesh.receiveShadow = true;
    visualGroup.add(cabinBodyMesh);

    // -------------------------------------------------------------------------
    // 4. Recessed Thick Wooden Window Frames, Door Frames & Shadowed Bridge Interior
    // -------------------------------------------------------------------------
    const frameParts: THREE.BufferGeometry[] = [
      // Thick front windshield wooden mullions & sill/header frame (tilted forward +0.14 rad)
      makeTransformedBox(2.38, 0.08, 0.16, 0, cabinDeckY + 1.2, 0.56, 0.14, 0, 0),
      makeTransformedBox(2.38, 0.08, 0.16, 0, cabinDeckY + 1.84, 0.47, 0.14, 0, 0),
      makeTransformedBox(0.08, 0.68, 0.14, -0.4, cabinDeckY + 1.52, 0.52, 0.14, 0, 0),
      makeTransformedBox(0.08, 0.68, 0.14, 0.4, cabinDeckY + 1.52, 0.52, 0.14, 0, 0),
      // Side window thick recessed timber frames (port & starboard)
      makeTransformedBox(0.16, 0.07, 1.72, -1.21, cabinDeckY + 1.2, 1.48),
      makeTransformedBox(0.16, 0.07, 1.72, -1.21, cabinDeckY + 1.84, 1.48),
      makeTransformedBox(0.14, 0.66, 0.07, -1.21, cabinDeckY + 1.52, 1.48),
      makeTransformedBox(0.16, 0.07, 1.72, 1.21, cabinDeckY + 1.2, 1.48),
      makeTransformedBox(0.16, 0.07, 1.72, 1.21, cabinDeckY + 1.84, 1.48),
      makeTransformedBox(0.14, 0.66, 0.07, 1.21, cabinDeckY + 1.52, 1.48),
      // Recessed aft lookout window frame
      makeTransformedBox(1.88, 0.07, 0.16, 0, cabinDeckY + 1.24, 4.12),
      makeTransformedBox(1.88, 0.07, 0.16, 0, cabinDeckY + 1.82, 4.12),
      makeTransformedBox(0.07, 0.6, 0.14, 0, cabinDeckY + 1.53, 4.12),
      // Side sliding door wooden frames
      makeTransformedBox(0.12, 1.66, 0.08, -1.27, cabinDeckY + 0.92, 2.84),
      makeTransformedBox(0.12, 1.66, 0.08, -1.27, cabinDeckY + 0.92, 3.66),
      makeTransformedBox(0.12, 1.66, 0.08, 1.27, cabinDeckY + 0.92, 2.84),
      makeTransformedBox(0.12, 1.66, 0.08, 1.27, cabinDeckY + 0.92, 3.66),
    ];
    const windowFrameGeo = trackGeo(mergePrepared(frameParts));
    const windowFrameMesh = new THREE.Mesh(windowFrameGeo, darkTimberMat);
    windowFrameMesh.name = 'cabin_recessed_window_frames';
    windowFrameMesh.castShadow = true;
    windowFrameMesh.receiveShadow = true;
    visualGroup.add(windowFrameMesh);

    // Shadowed dark bridge interior (helm dashboard, captain wheel & bench dimly seen through glass)
    const interiorParts: THREE.BufferGeometry[] = [
      // Dark interior enclosure backing so windows have real depth
      makeTransformedBox(2.22, 0.72, 3.24, 0, cabinDeckY + 1.5, 2.32),
      // Helm console desk behind front windshield
      makeTransformedBox(1.9, 0.48, 0.55, 0, cabinDeckY + 1.15, 0.95),
      // Wooden ship helm wheel silhouette
      makeTransformedCylinder(0.28, 0.28, 0.06, 10, 0.0, cabinDeckY + 1.42, 1.28, Math.PI * 0.42, 0, 0),
    ];
    const interiorGeo = trackGeo(mergePrepared(interiorParts));
    const interiorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x161a1e,
        roughness: 0.95,
        metalness: 0.02,
        side: THREE.BackSide, // Renders interior walls when viewed inward through translucent glass
      }),
    );
    const interiorMesh = new THREE.Mesh(interiorGeo, interiorMat);
    interiorMesh.name = 'wheelhouse_interior_depth';
    visualGroup.add(interiorMesh);

    // Recessed reflective tinted bridge glass (translucent so shadowed interior depth shows through!)
    const glassParts: THREE.BufferGeometry[] = [
      // Forward tilted windshield glass set recessed inside thick wooden frames
      makeTransformedBox(2.28, 0.62, 0.03, 0, cabinDeckY + 1.52, 0.55, 0.14, 0, 0),
      // Port & Starboard recessed bridge windows
      makeTransformedBox(0.03, 0.62, 1.66, -1.19, cabinDeckY + 1.52, 1.48),
      makeTransformedBox(0.03, 0.62, 1.66, 1.19, cabinDeckY + 1.52, 1.48),
      // Door upper recessed glass
      makeTransformedBox(0.03, 0.54, 0.72, -1.24, cabinDeckY + 1.46, 3.25),
      makeTransformedBox(0.03, 0.54, 0.72, 1.24, cabinDeckY + 1.46, 3.25),
      // Aft lookout recessed window
      makeTransformedBox(1.82, 0.56, 0.03, 0, cabinDeckY + 1.53, 4.09),
    ];
    const glassGeo = trackGeo(mergePrepared(glassParts));
    const glassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0c2130,
        roughness: 0.08,
        metalness: 0.2,
        transparent: true,
        opacity: 0.72,
        envMapIntensity: 0.95,
      }),
    );
    const glassMesh = new THREE.Mesh(glassGeo, glassMat);
    glassMesh.name = 'wheelhouse_glass';
    visualGroup.add(glassMesh);
    mounts.cabinGlassMesh = glassMesh;

    // -------------------------------------------------------------------------
    // 5. Extended Cabin Roof Sunshades (Fore & Aft Overhangs) & Hatch Lids
    // -------------------------------------------------------------------------
    const blueRoofParts: THREE.BufferGeometry[] = [
      // Extended cabin roof overhanging well fore (-0.25m) & aft (+4.95m) for tropical sunshade
      makeTransformedBox(2.96, 0.13, 5.25, 0, roofY, 2.38),
      // Sloped forward brow lip
      makeTransformedBox(2.94, 0.07, 0.48, 0, roofY - 0.03, -0.35, 0.16, 0, 0),
      // Skylight / ventilation hatch on cabin roof
      makeTransformedBox(1.08, 0.17, 1.02, 0, roofY + 0.14, 2.75),
      // Lower engine-room shelter roof
      makeTransformedBox(2.38, 0.1, 1.0, 0, cabinDeckY + 1.28, 4.55),
      // Fish-hold hatch lids with raised slats
      makeTransformedBox(1.84, 0.12, 1.76, 0, sampleHullSection(0.24).deckY + 0.37, -4.15),
      makeTransformedBox(2.08, 0.12, 1.88, 0, sampleHullSection(0.37).deckY + 0.39, -2.05),
    ];
    const blueRoofGeo = trackGeo(mergePrepared(blueRoofParts));
    const blueRoofMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e5c82,
        roughness: 0.68,
        metalness: 0.08,
        envMapIntensity: 0.72,
      }),
    );
    const blueRoofMesh = new THREE.Mesh(blueRoofGeo, blueRoofMat);
    blueRoofMesh.name = 'cabin_roof_and_hatch_lids';
    blueRoofMesh.castShadow = true;
    blueRoofMesh.receiveShadow = true;
    visualGroup.add(blueRoofMesh);

    // -------------------------------------------------------------------------
    // 6. Galvanized Steel Hardware: Outrigger Lamp Racks, Sunshade Support Stanchions,
    //    Cabin Roof Railings, Taut Steel Rigging Cables, Exhaust Guard, Mast & Bollards
    // -------------------------------------------------------------------------
    const steelParts: THREE.BufferGeometry[] = [];
    const bulbPositions: THREE.Vector3[] = [];

    // Sunshade steel support stanchions (fore & aft roof overhangs down to deck)
    for (const signX of [-1, 1]) {
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(1.28 * signX, cabinDeckY, -0.15),
          new THREE.Vector3(1.36 * signX, roofY - 0.04, -0.15),
          0.032,
          6,
        ),
      );
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(1.26 * signX, cabinDeckY, 4.82),
          new THREE.Vector3(1.36 * signX, roofY - 0.04, 4.82),
          0.032,
          6,
        ),
      );
    }

    // Cabin roof safety railing (lan can tay vịn trên nóc cabin)
    const railTopY = roofY + 0.72;
    const railMidY = roofY + 0.38;
    const rX = 1.38;
    const rZFront = 0.08;
    const rZBack = 4.78;
    const roofPosts: [number, number][] = [
      [-rX, rZFront],
      [-rX, 1.65],
      [-rX, 3.25],
      [-rX, rZBack],
      [rX, rZFront],
      [rX, 1.65],
      [rX, 3.25],
      [rX, rZBack],
      [0, rZBack],
    ];
    for (const [px, pz] of roofPosts) {
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(px, roofY + 0.04, pz),
          new THREE.Vector3(px, railTopY, pz),
          0.022,
          5,
        ),
      );
    }
    for (const ry of [railTopY, railMidY]) {
      steelParts.push(makePipeBetween(new THREE.Vector3(-rX, ry, rZFront), new THREE.Vector3(-rX, ry, rZBack), 0.02, 5));
      steelParts.push(makePipeBetween(new THREE.Vector3(rX, ry, rZFront), new THREE.Vector3(rX, ry, rZBack), 0.02, 5));
      steelParts.push(makePipeBetween(new THREE.Vector3(-rX, ry, rZBack), new THREE.Vector3(rX, ry, rZBack), 0.02, 5));
    }

    // Twin side outrigger lamp racks (giàn đèn cao áp vươn 2 bên mạn)
    const rackZList = [-3.1, -1.2, 0.7, 2.6];
    const rackOutX = 3.25;
    const rackY = roofY + 0.56;

    for (const signX of [-1, 1]) {
      const innerX = 1.25 * signX;
      const outerX = rackOutX * signX;

      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(outerX, rackY, rackZList[0] - 0.35),
          new THREE.Vector3(outerX, rackY, rackZList[rackZList.length - 1] + 0.35),
          0.036,
          6,
        ),
      );
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(outerX * 0.78, rackY + 0.14, rackZList[0] - 0.2),
          new THREE.Vector3(outerX * 0.78, rackY + 0.14, rackZList[rackZList.length - 1] + 0.2),
          0.024,
          6,
        ),
      );

      const forwardBaseSec = sampleHullSection(0.32);
      const forwardBaseX = sampleSectionCurve(forwardBaseSec, 0.96).x * signX;
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(forwardBaseX, forwardBaseSec.gunwaleY, -2.9),
          new THREE.Vector3(outerX, rackY, -2.9),
          0.04,
          6,
        ),
      );
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(innerX, roofY + 0.05, 0.55),
          new THREE.Vector3(outerX, rackY, -1.1),
          0.036,
          6,
        ),
      );
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(innerX, roofY + 0.05, 2.55),
          new THREE.Vector3(outerX, rackY, 2.55),
          0.038,
          6,
        ),
      );
      const aftBaseSec = sampleHullSection(0.66);
      const aftBaseX = sampleSectionCurve(aftBaseSec, 0.96).x * signX;
      steelParts.push(
        makePipeBetween(
          new THREE.Vector3(aftBaseX, aftBaseSec.gunwaleY, 2.55),
          new THREE.Vector3(outerX, rackY, 2.55),
          0.036,
          6,
        ),
      );

      for (const lz of rackZList) {
        steelParts.push(
          makeTransformedCylinder(
            0.07,
            0.22,
            0.2,
            10,
            outerX,
            rackY - 0.12,
            lz,
            0,
            0,
            signX * 0.12,
          ),
        );
        bulbPositions.push(new THREE.Vector3(outerX + signX * 0.02, rackY - 0.22, lz));
      }
    }

    // Cabin roof mast, crossbar, radar scanner, VHF whip antenna
    const mastZ = 1.65;
    const mastTopY = roofY + 3.25;
    steelParts.push(makeTransformedCylinder(0.045, 0.075, 3.25, 8, 0, roofY + 1.62, mastZ));
    steelParts.push(makeTransformedCylinder(0.026, 0.026, 2.15, 6, 0, roofY + 1.95, mastZ, 0, 0, Math.PI / 2));
    steelParts.push(makeTransformedCylinder(0.01, 0.02, 2.6, 5, 1.05, roofY + 1.3, 1.05));
    steelParts.push(makeTransformedBox(0.76, 0.09, 0.16, 0, roofY + 1.38, mastZ - 0.12));

    // Taut Steel Rigging Cables (dây cáp thép căng chéo từ cột buồm ra mũi, giàn đèn và đuôi)
    const mastCrown = new THREE.Vector3(0, mastTopY - 0.22, mastZ);
    const mastMid = new THREE.Vector3(0, roofY + 2.05, mastZ);
    // Forestay down to proud bow stem
    steelParts.push(makePipeBetween(mastCrown, new THREE.Vector3(0, 2.55, -8.36), 0.012, 4));
    // Secondary forestay to forward deck
    steelParts.push(makePipeBetween(mastMid, new THREE.Vector3(0, sampleHullSection(0.14).deckY + 0.2, -5.8), 0.011, 4));
    // Port & Starboard outrigger tension cables + side shrouds + backstays
    for (const signX of [-1, 1]) {
      steelParts.push(
        makePipeBetween(mastCrown, new THREE.Vector3(rackOutX * signX, rackY + 0.04, -3.0), 0.011, 4),
      );
      steelParts.push(
        makePipeBetween(mastCrown, new THREE.Vector3(rackOutX * signX, rackY + 0.04, 2.55), 0.011, 4),
      );
      const shroudSec = sampleHullSection(0.55);
      steelParts.push(
        makePipeBetween(
          mastMid,
          new THREE.Vector3(sampleSectionCurve(shroudSec, 0.98).x * signX, shroudSec.gunwaleY, 0.8),
          0.011,
          4,
        ),
      );
      const aftStaySec = sampleHullSection(0.88);
      steelParts.push(
        makePipeBetween(
          mastCrown,
          new THREE.Vector3(sampleSectionCurve(aftStaySec, 0.96).x * signX, aftStaySec.gunwaleY, 6.1),
          0.011,
          4,
        ),
      );
    }

    // Diesel Exhaust Stack with slatted heat-shield guard cage (ống khói bọc lưới chống nóng)
    const exX = -0.86;
    const exZ = 4.38;
    steelParts.push(makeTransformedCylinder(0.088, 0.105, 2.55, 10, exX, cabinDeckY + 2.05, exZ));
    // Heat-shield perforated guard rings & vertical cage bars around lower exhaust
    for (const ringY of [cabinDeckY + 1.38, cabinDeckY + 1.85, cabinDeckY + 2.32]) {
      const ring = new THREE.TorusGeometry(0.155, 0.015, 5, 10);
      ring.rotateX(Math.PI / 2);
      ring.translate(exX, ringY, exZ);
      steelParts.push(prepForMerge(ring));
    }
    for (let bar = 0; bar < 6; bar++) {
      const a = (bar / 6) * Math.PI * 2;
      steelParts.push(
        makeTransformedCylinder(
          0.012,
          0.012,
          1.0,
          4,
          exX + Math.cos(a) * 0.155,
          cabinDeckY + 1.85,
          exZ + Math.sin(a) * 0.155,
        ),
      );
    }

    // 6 twin-post deck mooring bollards
    const bollardStations: [number, number][] = [
      [0.14, -1],
      [0.14, 1],
      [0.48, -1],
      [0.48, 1],
      [0.9, -1],
      [0.9, 1],
    ];
    for (const [bt, signX] of bollardStations) {
      const sec = sampleHullSection(bt);
      const bx = (sampleSectionCurve(sec, 0.92).x - 0.22) * signX;
      const by = sec.deckY;
      steelParts.push(makeTransformedBox(0.16, 0.06, 0.34, bx, by + 0.03, sec.z));
      steelParts.push(makeTransformedCylinder(0.05, 0.055, 0.3, 7, bx, by + 0.18, sec.z - 0.09));
      steelParts.push(makeTransformedCylinder(0.05, 0.055, 0.3, 7, bx, by + 0.18, sec.z + 0.09));
    }

    // Underwater propeller shaft sleeve leading to animated propeller mount
    const propPos = mounts.propeller.position;
    steelParts.push(
      makeTransformedCylinder(0.075, 0.09, 0.85, 8, propPos.x, propPos.y, propPos.z - 0.42, Math.PI / 2, 0, 0),
    );

    const steelGeo = trackGeo(mergePrepared(steelParts));
    const steelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8996a3,
        roughness: 0.48,
        metalness: 0.72,
        envMapIntensity: 0.85,
      }),
    );
    const steelMesh = new THREE.Mesh(steelGeo, steelMat);
    steelMesh.name = 'steel_rigging_and_hardware';
    steelMesh.castShadow = true;
    steelMesh.receiveShadow = true;
    visualGroup.add(steelMesh);

    // Animated 3-blade bronze propeller attached directly to `mounts.propeller` (spins around Z)
    const propParts: THREE.BufferGeometry[] = [
      makeTransformedCylinder(0.09, 0.06, 0.22, 8, 0, 0, 0, Math.PI / 2, 0, 0),
    ];
    for (let bIdx = 0; bIdx < 3; bIdx++) {
      const ang = (bIdx * Math.PI * 2) / 3;
      const blade = new THREE.BoxGeometry(0.16, 0.42, 0.045);
      blade.rotateY(0.48);
      blade.translate(0, 0.22, 0);
      blade.rotateZ(ang);
      propParts.push(prepForMerge(blade));
    }
    const propGeo = trackGeo(mergePrepared(propParts));
    const propMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xa87e3c, // Marine bronze propeller
        roughness: 0.38,
        metalness: 0.82,
        envMapIntensity: 0.8,
      }),
    );
    const propMesh = new THREE.Mesh(propGeo, propMat);
    propMesh.name = 'animated_propeller';
    mounts.propeller.add(propMesh);

    // Animated wooden rudder blade attached directly to `mounts.rudder` (pivots around Y)
    const rudderParts: THREE.BufferGeometry[] = [
      makeTransformedCylinder(0.045, 0.045, 0.95, 6, 0, 0.35, 0),
      makeTransformedBox(0.12, 0.82, 0.66, 0, 0, 0.26),
    ];
    const rudderGeo = trackGeo(mergePrepared(rudderParts));
    const rudderMesh = new THREE.Mesh(rudderGeo, darkTimberMat);
    rudderMesh.name = 'animated_rudder';
    mounts.rudder.add(rudderMesh);

    // -------------------------------------------------------------------------
    // 7. Mid-Deck Purse-Seine Winch + Soot-Blackened Exhaust Tip (1 draw call)
    // -------------------------------------------------------------------------
    const winchDeckY = sampleHullSection(0.47).deckY;
    const winchZ = -0.52;
    const winchParts: THREE.BufferGeometry[] = [
      makeTransformedBox(1.55, 0.14, 0.92, 0, winchDeckY + 0.07, winchZ),
      makeTransformedBox(0.12, 0.72, 0.78, -0.68, winchDeckY + 0.46, winchZ),
      makeTransformedBox(0.12, 0.72, 0.78, 0.0, winchDeckY + 0.46, winchZ),
      makeTransformedBox(0.12, 0.72, 0.78, 0.68, winchDeckY + 0.46, winchZ),
      makeTransformedCylinder(0.27, 0.27, 0.56, 12, -0.34, winchDeckY + 0.52, winchZ, 0, 0, Math.PI / 2),
      makeTransformedCylinder(0.27, 0.27, 0.56, 12, 0.34, winchDeckY + 0.52, winchZ, 0, 0, Math.PI / 2),
      makeTransformedCylinder(0.15, 0.19, 0.24, 10, -0.88, winchDeckY + 0.52, winchZ, 0, 0, Math.PI / 2),
      makeTransformedCylinder(0.15, 0.19, 0.24, 10, 0.88, winchDeckY + 0.52, winchZ, 0, 0, Math.PI / 2),
      // Soot-blackened curved diesel exhaust nozzle tip
      makeTransformedCylinder(0.095, 0.095, 0.48, 10, exX, cabinDeckY + 3.25, exZ + 0.02, 0.22, 0, 0),
      makeTransformedCylinder(0.088, 0.092, 0.28, 8, exX, cabinDeckY + 3.55, exZ + 0.12, 0.62, 0, 0),
    ];
    const winchGeo = trackGeo(mergePrepared(winchParts));
    const winchMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x252b31,
        roughness: 0.62,
        metalness: 0.62,
        envMapIntensity: 0.75,
      }),
    );
    const winchMesh = new THREE.Mesh(winchGeo, winchMat);
    winchMesh.name = 'purse_seine_winch_and_exhaust_soot';
    winchMesh.castShadow = true;
    winchMesh.receiveShadow = true;
    visualGroup.add(winchMesh);

    // -------------------------------------------------------------------------
    // 8. 8 Matte-Black Rubber Tire Fenders Along Midship-to-Stern (Clear of NA-90268-TS)
    // -------------------------------------------------------------------------
    const tireParts: THREE.BufferGeometry[] = [];
    for (const signX of [-1, 1]) {
      for (const tt of TIRE_FENDER_STATIONS) {
        const sec = sampleHullSection(tt);
        const hullSide = sampleSectionCurve(sec, 0.82);
        const tx = (hullSide.x + 0.13) * signX;
        const ty = sec.gunwaleY - 0.58;

        const tire = new THREE.TorusGeometry(0.32, 0.115, 8, 12);
        tire.rotateY(Math.PI / 2);
        tire.rotateZ(signX * 0.08);
        tire.translate(tx, ty, sec.z);
        tireParts.push(prepForMerge(tire));

        // Short rope lanyard tying tire over the gunwale cap rail
        const topEdge = sampleSectionCurve(sec, 1.0);
        tireParts.push(
          makePipeBetween(
            new THREE.Vector3(tx, ty + 0.3, sec.z),
            new THREE.Vector3((topEdge.x - 0.04) * signX, sec.gunwaleY + 0.06, sec.z),
            0.018,
            4,
          ),
        );
      }
    }
    const tireGeo = trackGeo(mergePrepared(tireParts));
    const tireMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a1c20,
        roughness: 0.92,
        metalness: 0.04,
        envMapIntensity: 0.55,
      }),
    );
    const tireMesh = new THREE.Mesh(tireGeo, tireMat);
    tireMesh.name = 'rubber_tire_fenders';
    tireMesh.castShadow = true;
    tireMesh.receiveShadow = true;
    visualGroup.add(tireMesh);

    // -------------------------------------------------------------------------
    // 9. Multi-Layer Folded Purse-Seine Net & Cork Float Chain (2 draw calls)
    // -------------------------------------------------------------------------
    const netDeckY = sampleHullSection(0.86).deckY;
    const { netGeo, corkGeo } = buildLayeredPurseNetGeometries(netDeckY);
    trackGeo(netGeo);
    trackGeo(corkGeo);

    const netPBR = createPurseNetPBRTextures();
    trackTex(netPBR.map);
    trackTex(netPBR.bumpMap);

    const netMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: netPBR.map,
        bumpMap: netPBR.bumpMap,
        bumpScale: 0.04,
        roughness: 0.92,
        metalness: 0.02,
        envMapIntensity: 0.55,
        side: THREE.DoubleSide,
      }),
    );
    const netMesh = new THREE.Mesh(netGeo, netMat);
    netMesh.name = 'layered_purse_seine_net';
    netMesh.castShadow = true;
    netMesh.receiveShadow = true;
    visualGroup.add(netMesh);
    mounts.coiledNetMeshes.push(netMesh);

    const corkMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdca718,
        roughness: 0.7,
        metalness: 0.02,
        envMapIntensity: 0.6,
      }),
    );
    const corkMesh = new THREE.Mesh(corkGeo, corkMat);
    corkMesh.name = 'purse_net_cork_chain';
    corkMesh.castShadow = true;
    visualGroup.add(corkMesh);
    mounts.coiledNetMeshes.push(corkMesh);

    // -------------------------------------------------------------------------
    // 10. Living Deck Props: Stacked Plastic Fish Crates, Coiled Anchor Rope,
    //     & 2 Orange Safety Lifebuoys (3 draw calls)
    // -------------------------------------------------------------------------
    // 3 stacked blue maritime plastic fish crates on mid-starboard deck beside hatch #2
    const crateDeckY = sampleHullSection(0.36).deckY;
    const crateParts: THREE.BufferGeometry[] = [];
    const buildCrate = (cx: number, cy: number, cz: number, ry: number) => {
      const wallT = 0.04;
      const w = 0.62;
      const h = 0.3;
      const d = 0.44;
      const parts = [
        makeTransformedBox(w, 0.04, d, 0, 0.02, 0),
        makeTransformedBox(w, h, wallT, 0, h * 0.5, d * 0.5),
        makeTransformedBox(w, h, wallT, 0, h * 0.5, -d * 0.5),
        makeTransformedBox(wallT, h, d, w * 0.5, h * 0.5, 0),
        makeTransformedBox(wallT, h, d, -w * 0.5, h * 0.5, 0),
      ];
      const merged = mergePrepared(parts);
      merged.rotateY(ry);
      merged.translate(cx, cy, cz);
      crateParts.push(merged);
    };
    buildCrate(1.36, crateDeckY, -2.35, 0.14);
    buildCrate(1.34, crateDeckY + 0.3, -2.33, -0.08);
    buildCrate(1.32, crateDeckY, -1.78, -0.22);

    const cratesGeo = trackGeo(mergePrepared(crateParts));
    const cratesMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b74b8, // Classic Vietnamese blue plastic seafood baskets
        roughness: 0.52,
        metalness: 0.02,
        envMapIntensity: 0.72,
      }),
    );
    const cratesMesh = new THREE.Mesh(cratesGeo, cratesMat);
    cratesMesh.name = 'plastic_fish_crates';
    cratesMesh.castShadow = true;
    cratesMesh.receiveShadow = true;
    visualGroup.add(cratesMesh);

    // Coiled thick hemp anchor rope on foredeck (cuộn dây thừng neo ở mũi tàu)
    const ropeDeckY = sampleHullSection(0.12).deckY;
    const ropeParts: THREE.BufferGeometry[] = [];
    for (let ring = 0; ring < 3; ring++) {
      const r = 0.36 - ring * 0.075;
      const torus = new THREE.TorusGeometry(r, 0.055, 7, 14);
      torus.rotateX(Math.PI / 2);
      torus.translate(-0.28, ropeDeckY + 0.055 + ring * 0.075, -5.85);
      ropeParts.push(prepForMerge(torus));
    }
    const ropeGeo = trackGeo(mergePrepared(ropeParts));
    const ropeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xa68b60,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.5,
      }),
    );
    const ropeMesh = new THREE.Mesh(ropeGeo, ropeMat);
    ropeMesh.name = 'anchor_rope_coil';
    ropeMesh.castShadow = true;
    ropeMesh.receiveShadow = true;
    visualGroup.add(ropeMesh);

    // 2 bright orange maritime lifebuoys mounted on port & starboard cabin sides
    const buoyParts: THREE.BufferGeometry[] = [];
    for (const signX of [-1, 1]) {
      const torus = new THREE.TorusGeometry(0.32, 0.085, 8, 14);
      torus.rotateY(Math.PI / 2);
      torus.translate(1.36 * signX, cabinDeckY + 0.72, 2.08);
      buoyParts.push(prepForMerge(torus));
    }
    const lifebuoyGeo = trackGeo(mergePrepared(buoyParts));
    const lifebuoyMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe66515,
        roughness: 0.5,
        metalness: 0.04,
        envMapIntensity: 0.7,
      }),
    );
    const lifebuoyMesh = new THREE.Mesh(lifebuoyGeo, lifebuoyMat);
    lifebuoyMesh.name = 'safety_lifebuoys';
    lifebuoyMesh.castShadow = true;
    visualGroup.add(lifebuoyMesh);

    // -------------------------------------------------------------------------
    // 11. Maritime Navigation Lights (1 draw call)
    // -------------------------------------------------------------------------
    const navLightsGeo = trackGeo(buildColoredNavLightsGeometry(roofY, mastZ, mastTopY));
    const navLightsMat = trackMat(new THREE.MeshBasicMaterial({ vertexColors: true }));
    const navLightsMesh = new THREE.Mesh(navLightsGeo, navLightsMat);
    navLightsMesh.name = 'navigation_lights';
    visualGroup.add(navLightsMesh);

    // -------------------------------------------------------------------------
    // 12. High-Pressure Fishing Lamp Bulbs (`mounts.lightEmissiveMeshes`, 8 draw calls)
    // -------------------------------------------------------------------------
    const sharedBulbGeo = trackGeo(new THREE.SphereGeometry(0.11, 8, 6));
    sharedBulbGeo.scale(1.0, 1.35, 1.0);

    bulbPositions.forEach((pos, idx) => {
      const bulbMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xfefce8,
          emissive: 0xfff0b3,
          emissiveIntensity: 0.15,
          roughness: 0.18,
          metalness: 0.05,
          envMapIntensity: 0.85,
        }),
      );
      const bulbMesh = new THREE.Mesh(sharedBulbGeo, bulbMat);
      bulbMesh.name = `fishing_lamp_bulb_${idx + 1}`;
      bulbMesh.position.copy(pos);
      visualGroup.add(bulbMesh);
      mounts.lightEmissiveMeshes.push(bulbMesh);
    });

    // -------------------------------------------------------------------------
    // 13. Fluttering Vietnamese National Flag (Cờ đỏ sao vàng) (1 draw call)
    // -------------------------------------------------------------------------
    flagGeo = trackGeo(new THREE.PlaneGeometry(1.35, 0.9, 10, 4));
    flagGeo.translate(0.675, 0, 0);
    flagGeo.rotateY(-Math.PI / 2);
    flagBasePositions = new Float32Array(flagGeo.getAttribute('position').array as Float32Array);

    const flagTex = trackTex(createVietnamFlagTexture());
    const flagMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: flagTex,
        roughness: 0.78,
        metalness: 0.0,
        envMapIntensity: 0.55,
        side: THREE.DoubleSide,
      }),
    );
    const flagMesh = new THREE.Mesh(flagGeo, flagMat);
    flagMesh.name = 'vietnam_flag';
    flagMesh.position.set(0, mastTopY - 0.55, mastZ + 0.03);
    flagMesh.castShadow = true;
    visualGroup.add(flagMesh);

    // -------------------------------------------------------------------------
    // 14. Optional Spinning Marine Radar Scanner on Cabin Roof (Upgrade sonarFuel Lv 2+, ~36 tris)
    // -------------------------------------------------------------------------
    const radarGroup = new THREE.Group();
    radarGroup.name = 'cabin_roof_radar_upgrade';
    radarGroup.position.set(0, roofY + 0.42, 0.95);
    radarGroup.visible = false;

    const rawPed = new THREE.CylinderGeometry(0.11, 0.14, 0.42, 8);
    rawPed.translate(0, -0.18, 0);
    const radarPedGeo = rawPed.toNonIndexed();
    rawPed.dispose();

    const rawBar = new THREE.BoxGeometry(1.18, 0.11, 0.16);
    rawBar.translate(0, 0.08, 0);
    const radarBarGeo = rawBar.toNonIndexed();
    rawBar.dispose();

    const radarMergedRaw = mergeGeometries([radarPedGeo, radarBarGeo], false);
    radarPedGeo.dispose();
    radarBarGeo.dispose();
    if (!radarMergedRaw) {
      throw new Error('BoatModel: failed to merge radar scanner geometry');
    }
    const radarMerged = trackGeo(radarMergedRaw);
    const radarMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.35,
        metalness: 0.3,
        envMapIntensity: 0.85,
      }),
    );
    const radarMesh = new THREE.Mesh(radarMerged, radarMat);
    radarMesh.castShadow = true;
    radarGroup.add(radarMesh);
    visualGroup.add(radarGroup);
    mounts.radarSpinner = radarGroup;
  }

  // Snapshot Tier 1 visual mounts so setShipTier(1 | 2) swaps cleanly without replacing `root` or `mounts`
  let activeShipTier: ShipTier = 1;
  let currentRegistration = options.registrationNumber ?? 'NA-90268-TS';
  let tier2Handle: SteelTrawlerVisualHandle | null = null;

  const tier1VisualRoot = options.externalModel ?? root.getObjectByName('boat_visual_mesh') ?? null;
  const tier1LightMeshes = [...mounts.lightEmissiveMeshes];
  const tier1CabinGlass = mounts.cabinGlassMesh;
  const tier1CoiledNetMeshes = [...mounts.coiledNetMeshes];
  const tier1RadarSpinner = mounts.radarSpinner;
  const tier1PropPos = mounts.propeller.position.clone();
  const tier1RudderPos = mounts.rudder.position.clone();
  const tier1NetSternPos = mounts.netStern.position.clone();
  const tier1CabinInteriorPos = mounts.cabinInterior.position.clone();

  const setShipTier = (tier: ShipTier): void => {
    if (tier === activeShipTier) return;
    const prevRadarVisible = mounts.radarSpinner?.visible ?? false;
    activeShipTier = tier;

    if (tier === 2) {
      if (!tier2Handle) {
        tier2Handle = buildSteelTrawlerVisualGroup({
          registrationNumber: currentRegistration,
        });
        root.add(tier2Handle.group);
      }
      if (tier1VisualRoot) tier1VisualRoot.visible = false;
      tier2Handle.group.visible = true;

      mounts.lightEmissiveMeshes.splice(
        0,
        mounts.lightEmissiveMeshes.length,
        ...tier2Handle.lightEmissiveMeshes,
      );
      mounts.cabinGlassMesh = tier2Handle.cabinGlassMesh;
      mounts.coiledNetMeshes.splice(
        0,
        mounts.coiledNetMeshes.length,
        ...tier2Handle.coiledNetMeshes,
      );
      mounts.radarSpinner = tier2Handle.radarSpinner;
      if (mounts.radarSpinner) {
        mounts.radarSpinner.visible = prevRadarVisible;
      }

      mounts.propeller.position.set(0, -1.18, 9.2);
      mounts.rudder.position.set(0, -1.24, 9.75);
      mounts.netStern.position.set(0, 1.95, 10.1);
      mounts.cabinInterior.position.set(0, 3.85, 1.55);
    } else {
      if (tier2Handle) tier2Handle.group.visible = false;
      if (tier1VisualRoot) tier1VisualRoot.visible = true;

      mounts.lightEmissiveMeshes.splice(0, mounts.lightEmissiveMeshes.length, ...tier1LightMeshes);
      mounts.cabinGlassMesh = tier1CabinGlass;
      mounts.coiledNetMeshes.splice(0, mounts.coiledNetMeshes.length, ...tier1CoiledNetMeshes);
      mounts.radarSpinner = tier1RadarSpinner;
      if (mounts.radarSpinner) {
        mounts.radarSpinner.visible = prevRadarVisible;
      }

      mounts.propeller.position.copy(tier1PropPos);
      mounts.rudder.position.copy(tier1RudderPos);
      mounts.netStern.position.copy(tier1NetSternPos);
      mounts.cabinInterior.position.copy(tier1CabinInteriorPos);
    }
  };

  // Flag wind ripple + radar rotation + waterline contact foam animation & lighting sync
  const update = (dt: number, time: number, lighting?: SkyLightingState): void => {
    if (activeShipTier === 2 && tier2Handle) {
      tier2Handle.update(dt, time, lighting);
      return;
    }

    if (mounts.radarSpinner && mounts.radarSpinner.visible) {
      mounts.radarSpinner.rotation.y += dt * 2.8;
    }
    if (contactFoamMat) {
      contactFoamMat.uniforms.uTime.value = time;
      if (lighting) {
        contactFoamMat.uniforms.uDayFactor.value = lighting.dayFactor;
        foamColorScratch
          .copy(lighting.skyHorizonColor)
          .lerp(foamWhiteTarget, 0.55)
          .multiplyScalar(THREE.MathUtils.lerp(0.28, 0.92, lighting.dayFactor));
        (contactFoamMat.uniforms.uFoamTint.value as THREE.Color).copy(foamColorScratch);
      }
    }

    if (!flagGeo || !flagBasePositions) return;

    const posAttr = flagGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const bx = flagBasePositions[i * 3];
      const by = flagBasePositions[i * 3 + 1];
      const bz = flagBasePositions[i * 3 + 2];

      const factor = Math.max(0, bz / 1.35);
      const waveX =
        (Math.sin(bz * 4.8 - time * 5.6) * 0.11 + Math.sin(bz * 8.5 - time * 8.2 + by * 2.5) * 0.035) *
        factor;
      const waveY = Math.cos(bz * 3.8 - time * 4.6) * 0.025 * factor;

      posAttr.setXYZ(i, bx + waveX, by + waveY, bz);
    }
    posAttr.needsUpdate = true;
    flagGeo.computeVertexNormals();
  };

  const setRegistrationNumber = (registrationNumber: string): void => {
    currentRegistration = registrationNumber;
    repaintHullRegistration?.(registrationNumber);
    tier2Handle?.setRegistrationNumber(registrationNumber);
  };

  const dispose = (): void => {
    if (tier2Handle) {
      root.remove(tier2Handle.group);
      tier2Handle.dispose();
      tier2Handle = null;
    }
    for (const g of ownedGeometries) g.dispose();
    for (const m of ownedMaterials) m.dispose();
    for (const t of ownedTextures) t.dispose();
  };

  return {
    root,
    mounts,
    update,
    setRegistrationNumber,
    setShipTier,
    getShipTier: () => activeShipTier,
    dispose,
  };
}

function buildColoredNavLightsGeometry(
  roofY: number,
  mastZ: number,
  mastTopY: number,
): THREE.BufferGeometry {
  const specs: { x: number; y: number; z: number; color: THREE.Color }[] = [
    { x: -1.42, y: roofY + 0.14, z: 0.35, color: new THREE.Color(0xff2b2b) },
    { x: 1.42, y: roofY + 0.14, z: 0.35, color: new THREE.Color(0x22ff55) },
    { x: 0.0, y: mastTopY + 0.04, z: mastZ, color: new THREE.Color(0xfffbeb) },
  ];

  const parts: THREE.BufferGeometry[] = [];
  for (const s of specs) {
    const raw = new THREE.SphereGeometry(0.085, 8, 6);
    const nonIdx = raw.toNonIndexed();
    raw.dispose();
    nonIdx.translate(s.x, s.y, s.z);

    const count = nonIdx.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = s.color.r;
      colors[i * 3 + 1] = s.color.g;
      colors[i * 3 + 2] = s.color.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(nonIdx);
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('BoatModel: failed to merge navigation lights');
  }
  return merged;
}
