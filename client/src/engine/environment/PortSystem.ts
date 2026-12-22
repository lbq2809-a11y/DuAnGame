import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CollisionSystem } from '../physics/CollisionSystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

export const PORT_NAME = 'Cảng cá Quỳnh Lập';

/** Primary docking zone rectangle alongside the sheltered west face of the Main Pier (unchanged) */
export const PORT_DOCKING_ZONE = {
  centerX: 1.5,
  centerZ: 118.0,
  halfWidth: 7.2, // x in [-5.7, +8.7] (pier west wall sits at x = +9.6)
  halfLength: 17.5, // z in [100.5, 135.5]
  maxDockSpeedKnots: 2.5,
} as const;

/** Safe exclusion region used by FishSystem so schools never spawn or swim into port land/piers */
export const PORT_EXCLUSION_ZONE = {
  minX: -95,
  maxX: 115,
  minZ: 84,
  centerX: 8,
  centerZ: 170,
  minSpawnDistance: 135,
} as const;

const LIGHTHOUSE_X = -44.5;
const LIGHTHOUSE_Z = 99.0;

// Volumetric Lighthouse Beam Shader: smooth axial + Fresnel edge fade (zero hard polygon edges)
const LIGHTHOUSE_BEAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const LIGHTHOUSE_BEAM_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uColor;
  uniform float uOpacity;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    // vUv.y = 1.0 at narrow lantern origin, 0.0 at far open cone end
    float distAlong = 1.0 - vUv.y;
    float originFade = smoothstep(0.0, 0.06, distAlong);
    float tailFade = pow(max(1.0 - distAlong, 0.0001), 2.15);

    // Soft Fresnel roll-off along grazing cone edges so no hard silhouette edge ever appears
    float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float edgeSoft = pow(max(ndv, 0.0001), 2.25);

    float alpha = originFade * tailFade * edgeSoft * uOpacity;
    if (alpha < 0.004) discard;

    gl_FragColor = vec4(uColor, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Subtle Maritime Docking Zone Water Marker Shader (soft feathered translucent outline, no harsh neon)
const DOCK_ZONE_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DOCK_ZONE_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;

  varying vec2 vUv;

  void main() {
    vec2 edgeDist = min(vUv, 1.0 - vUv);
    // Soft feathered perimeter band (thicker on long sides, very gentle interior tint)
    float borderX = 1.0 - smoothstep(0.02, 0.14, edgeDist.x);
    float borderY = 1.0 - smoothstep(0.01, 0.07, edgeDist.y);
    float border = max(borderX, borderY);
    float outerCut = smoothstep(0.0, 0.025, min(edgeDist.x, edgeDist.y));

    // Gentle nautical dashed shimmer along perimeter
    float dash = 0.72 + 0.28 * sin((vUv.x * 16.0 + vUv.y * 32.0) - uTime * 1.8);
    float innerWash = 0.16;
    float alpha = (border * dash * 0.85 + innerWash) * outerCut * uOpacity;
    if (alpha < 0.005) discard;

    gl_FragColor = vec4(uColor, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Distant Hillside Coastal Village Warm Lights (Points)
const VILLAGE_LIGHTS_VERTEX = /* glsl */ `
  attribute float aPhase;
  attribute float aSize;

  uniform float uTime;
  uniform float uPixelRatio;

  varying float vTwinkle;

  void main() {
    vTwinkle = 0.78 + 0.22 * sin(uTime * 1.6 + aPhase);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uPixelRatio;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VILLAGE_LIGHTS_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform float uOpacity;
  varying float vTwinkle;

  void main() {
    if (uOpacity < 0.01) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r = length(p);
    if (r > 0.5) discard;
    float core = pow(max(1.0 - smoothstep(0.05, 0.5, r), 0.0001), 1.8);
    vec3 warmCol = vec3(1.0, 0.78, 0.42);
    gl_FragColor = vec4(warmCol, core * vTwinkle * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createRand(seedInit: number): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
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
  if (!merged) throw new Error('PortSystem: failed to merge geometries');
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

function makePipe(a: THREE.Vector3, b: THREE.Vector3, radius: number, segs = 5): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const g = new THREE.CylinderGeometry(radius, radius, len, segs);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
  g.translate(mid.x, mid.y, mid.z);
  return prepForMerge(g);
}

/** Weathered coastal concrete PBR texture suite (cracks, damp stains, tidal moss, varied roughness). */
function createWeatheredConcretePBR(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  const rand = createRand(8821);

  if (cCtx && rCtx && bCtx) {
    cCtx.fillStyle = '#7d7f78';
    cCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(212, 212, 212)'; // Dry weathered matte concrete ~0.83
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(128, 128, 128)';
    bCtx.fillRect(0, 0, size, size);

    // Organic mottled aggregate, bleached salt & dark damp patches
    for (let i = 0; i < 650; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rx = 4 + rand() * 24;
      const ry = 4 + rand() * 20;
      const tone = 82 + Math.floor(rand() * 76);
      cCtx.fillStyle = `rgba(${tone}, ${tone + 1}, ${tone - 5}, ${0.07 + rand() * 0.14})`;
      cCtx.beginPath();
      cCtx.ellipse(x, y, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
      cCtx.fill();

      const bv = 95 + Math.floor(rand() * 70);
      bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.22)`;
      bCtx.fillRect(x, y, rx * 0.8, ry * 0.8);
    }

    // Wet fish-water & diesel-stained darker patches (smoother roughness ~0.35)
    for (let i = 0; i < 24; i++) {
      const wx = rand() * size;
      const wy = rand() * size;
      const rad = 18 + rand() * 48;
      cCtx.fillStyle = `rgba(38, 42, 36, ${0.14 + rand() * 0.16})`;
      cCtx.beginPath();
      cCtx.arc(wx, wy, rad, 0, Math.PI * 2);
      cCtx.fill();

      rCtx.fillStyle = 'rgba(92, 92, 92, 0.55)';
      rCtx.beginPath();
      rCtx.arc(wx, wy, rad, 0, Math.PI * 2);
      rCtx.fill();
    }

    // Irregular hairline concrete cracks
    cCtx.strokeStyle = 'rgba(34, 36, 32, 0.42)';
    bCtx.strokeStyle = 'rgb(35, 35, 35)';
    for (let c = 0; c < 18; c++) {
      let px = rand() * size;
      let py = rand() * size;
      cCtx.lineWidth = 1 + rand() * 1.2;
      bCtx.lineWidth = 1.5;
      cCtx.beginPath();
      bCtx.beginPath();
      cCtx.moveTo(px, py);
      bCtx.moveTo(px, py);
      for (let s = 0; s < 6; s++) {
        px += (rand() - 0.5) * 34;
        py += (rand() - 0.5) * 34;
        cCtx.lineTo(px, py);
        bCtx.lineTo(px, py);
      }
      cCtx.stroke();
      bCtx.stroke();
    }

    // Dark greenish-brown tidal moss fouling along lower water-contact edge
    const mossGrad = cCtx.createLinearGradient(0, size * 0.64, 0, size);
    mossGrad.addColorStop(0.0, 'rgba(36, 56, 32, 0.0)');
    mossGrad.addColorStop(0.55, 'rgba(32, 52, 28, 0.36)');
    mossGrad.addColorStop(1.0, 'rgba(22, 38, 20, 0.62)');
    cCtx.fillStyle = mossGrad;
    cCtx.fillRect(0, size * 0.64, size, size * 0.36);

    const wetFootRough = rCtx.createLinearGradient(0, size * 0.72, 0, size);
    wetFootRough.addColorStop(0.0, 'rgba(85, 85, 85, 0.0)');
    wetFootRough.addColorStop(1.0, 'rgba(70, 70, 70, 0.75)');
    rCtx.fillStyle = wetFootRough;
    rCtx.fillRect(0, size * 0.72, size, size * 0.28);
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 4);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(4, 4);
  roughnessMap.colorSpace = THREE.NoColorSpace;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 4);
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, roughnessMap, bumpMap };
}

/** Weathered coastal plaster wall texture (aged ochre/ivory, damp dark wall foot, rain runoff). */
function createWeatheredStuccoPBR(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  const rand = createRand(5193);

  if (cCtx && bCtx) {
    cCtx.fillStyle = '#cdc5ae'; // Warm sea-aged tropical plaster
    cCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 320; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 4 + rand() * 18;
      const v = 165 + Math.floor(rand() * 45);
      cCtx.fillStyle = `rgba(${v}, ${v - 8}, ${v - 24}, 0.14)`;
      cCtx.beginPath();
      cCtx.arc(x, y, r, 0, Math.PI * 2);
      cCtx.fill();

      const bv = 105 + Math.floor(rand() * 50);
      bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.28)`;
      bCtx.fillRect(x, y, r, r);
    }

    // Damp mildew & splash stain along wall base
    const bot = cCtx.createLinearGradient(0, size * 0.65, 0, size);
    bot.addColorStop(0.0, 'rgba(52, 50, 40, 0.0)');
    bot.addColorStop(0.6, 'rgba(54, 52, 42, 0.28)');
    bot.addColorStop(1.0, 'rgba(34, 38, 28, 0.58)');
    cCtx.fillStyle = bot;
    cCtx.fillRect(0, size * 0.65, size, size * 0.35);

    // Rain runoff streaks under roof eaves
    for (let i = 0; i < 28; i++) {
      const sx = rand() * size;
      const len = 35 + rand() * 110;
      const g = cCtx.createLinearGradient(0, 0, 0, len);
      g.addColorStop(0, 'rgba(65, 60, 48, 0.28)');
      g.addColorStop(1, 'rgba(65, 60, 48, 0.0)');
      cCtx.fillStyle = g;
      cCtx.fillRect(sx, 0, 2 + rand() * 4, len);
    }
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, bumpMap };
}

function createCorrugatedRoofPBR(baseHex: string, rustHex: string): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  if (cCtx && bCtx) {
    cCtx.fillStyle = baseHex;
    cCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    for (let x = 0; x < size; x += 8) {
      cCtx.fillStyle = 'rgba(255,255,255,0.14)';
      cCtx.fillRect(x, 0, 3, size);
      cCtx.fillStyle = 'rgba(0,0,0,0.26)';
      cCtx.fillRect(x + 4, 0, 3, size);

      bCtx.fillStyle = '#dcdcdc';
      bCtx.fillRect(x, 0, 4, size);
      bCtx.fillStyle = '#282828';
      bCtx.fillRect(x + 4, 0, 4, size);
    }

    const rand = createRand(baseHex.charCodeAt(2) * 997);
    for (let i = 0; i < 60; i++) {
      cCtx.fillStyle = rustHex;
      cCtx.globalAlpha = 0.16 + rand() * 0.28;
      cCtx.beginPath();
      cCtx.ellipse(rand() * size, rand() * size, 8 + rand() * 26, 16 + rand() * 38, 0, 0, Math.PI * 2);
      cCtx.fill();
    }
    cCtx.globalAlpha = 1;
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 2);
  map.colorSpace = THREE.SRGBColorSpace;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 2);
  bumpMap.colorSpace = THREE.NoColorSpace;

  return { map, bumpMap };
}

/** Single 1024x512 signboard atlas holding Main Port Sign + Cold Storage Sign + Repair Workshop Sign (1 draw call). */
function createPortSignAtlasTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Top half (y: 0..255 => UV v: 0.5..1.0): Main "CẢNG CÁ QUỲNH LẬP"
    ctx.fillStyle = '#0e3966';
    ctx.fillRect(0, 0, w, 256);
    ctx.strokeStyle = '#eab308';
    ctx.lineWidth = 10;
    ctx.strokeRect(12, 12, w - 24, 232);
    ctx.fillStyle = '#fef08a';
    ctx.font = 'bold 82px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('CẢNG CÁ QUỲNH LẬP', w / 2, 108);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 30px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CHỢ CÁ & KHU NEO ĐẬU · HOÀNG MAI, NGHỆ AN', w / 2, 188);

    // Bottom-left (x: 0..511, y: 256..511 => UV u: 0..0.5, v: 0..0.5): "KHO ĐÁ LẠNH"
    ctx.fillStyle = '#155e75';
    ctx.fillRect(0, 256, 512, 256);
    ctx.strokeStyle = '#bae6fd';
    ctx.lineWidth = 8;
    ctx.strokeRect(12, 268, 488, 232);
    ctx.fillStyle = '#f0f9ff';
    ctx.font = 'bold 58px "Segoe UI", Arial, sans-serif';
    ctx.fillText('KHO ĐÁ LẠNH', 256, 368);
    ctx.fillStyle = '#7dd3fc';
    ctx.font = '600 24px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CẤP ĐÁ CÂY & BẢO QUẢN', 256, 434);

    // Bottom-right (x: 512..1023, y: 256..511 => UV u: 0.5..1.0, v: 0..0.5): "XƯỞNG SỬA TÀU"
    ctx.fillStyle = '#7f1d1d';
    ctx.fillRect(512, 256, 512, 256);
    ctx.strokeStyle = '#fcd34d';
    ctx.lineWidth = 8;
    ctx.strokeRect(524, 268, 488, 232);
    ctx.fillStyle = '#fef3c7';
    ctx.font = 'bold 54px "Segoe UI", Arial, sans-serif';
    ctx.fillText('XƯỞNG SỬA TÀU', 768, 368);
    ctx.fillStyle = '#fca5a5';
    ctx.font = '600 24px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CƠ KHÍ · DẦU DIESEL', 768, 434);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeSubUvSignPlane(
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  x: number,
  y: number,
  z: number,
): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, height);
  g.rotateY(Math.PI); // Face -Z toward arriving vessels
  const uv = g.getAttribute('uv');
  uv.setXY(0, u0, v1);
  uv.setXY(1, u1, v1);
  uv.setXY(2, u0, v0);
  uv.setXY(3, u1, v0);
  g.translate(x, y, z);
  return prepForMerge(g);
}

function createLighthouseStripeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const bands = 6;
    const bandH = 256 / bands;
    for (let i = 0; i < bands; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#a8221e' : '#dddad0';
      ctx.fillRect(0, i * bandH, 64, bandH + 1);
    }
    ctx.fillStyle = 'rgba(34, 34, 28, 0.22)';
    ctx.fillRect(0, 188, 64, 68);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWarmHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, 'rgba(255, 250, 224, 1.0)');
    g.addColorStop(0.18, 'rgba(255, 212, 118, 0.84)');
    g.addColorStop(0.5, 'rgba(255, 162, 52, 0.24)');
    g.addColorStop(1.0, 'rgba(255, 130, 18, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Deterministic height query for the rugged coastal headland (shared by terrain, trees & village lights). */
function evaluateHeadlandHeight(wx: number, wz: number): number {
  const d1 = Math.hypot((wx - 4) / 70, (wz - 216) / 54);
  const d2 = Math.hypot((wx - 58) / 44, (wz - 190) / 38);
  const d3 = Math.hypot((wx + 44) / 32, (wz - 196) / 34);
  const lobe1 = Math.max(0, 1 - d1 * d1);
  const lobe2 = Math.max(0, 1 - d2 * d2) * 0.85;
  const lobe3 = Math.max(0, 1 - d3 * d3) * 0.65;
  const mound = Math.max(lobe1, lobe2, lobe3);

  // Multi-octave rugged coastal ridge & crag noise (avoids smooth playdough hills)
  const n1 = Math.sin(wx * 0.075 + wz * 0.048) * Math.cos(wx * 0.032 - wz * 0.064) * 3.4;
  const n2 = Math.abs(Math.sin(wx * 0.16 - wz * 0.12)) * 1.9;
  const n3 = Math.sin(wx * 0.34 + wz * 0.29) * 0.72 + Math.cos(wx * 0.52 - wz * 0.41) * 0.38;

  let y = -5.6 + Math.pow(mound, 0.82) * 32.5 + (n1 + n2 + n3) * Math.min(1.0, mound * 1.55);

  // Carve flat quay terrace softly so concrete quay & buildings embed cleanly
  if (wx > -50 && wx < 66 && wz > 138 && wz < 174) {
    const edgeBlend = Math.min(
      1,
      Math.max(0, (wz - 166) / 8),
    );
    y = THREE.MathUtils.lerp(Math.min(y, 1.85), y, edgeBlend);
  }
  return y;
}

/** Builds rugged vertex-colored headland terrain (granite cliffs, ochre earth & dark coastal pine slopes). */
function buildCoastalHeadlandGeometry(): THREE.BufferGeometry {
  const width = 200;
  const depth = 148;
  const segX = 62;
  const segZ = 44;
  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);

  const cWetSlate = new THREE.Color(0x2e3332);
  const cDryCliff = new THREE.Color(0x5b5d57);
  const cOchreDirt = new THREE.Color(0x6d5f46);
  const cScrubGreen = new THREE.Color(0x284524);
  const cDeepCanopy = new THREE.Color(0x183019);
  const scratch = new THREE.Color();

  const centerX = 10;
  const centerZ = 212;

  for (let i = 0; i < pos.count; i++) {
    const wx = centerX + pos.getX(i);
    const wz = centerZ + pos.getZ(i);
    const y = evaluateHeadlandHeight(wx, wz);
    pos.setXYZ(i, wx, y, wz);

    // Estimate local slope from finite difference so steep cliffs stay rocky while slopes turn vegetated
    const hx = evaluateHeadlandHeight(wx + 2.0, wz);
    const hz = evaluateHeadlandHeight(wx, wz + 2.0);
    const slope = Math.hypot(hx - y, hz - y) * 0.5;
    const patchNoise = 0.5 + 0.5 * Math.sin(wx * 0.22 + wz * 0.19);

    if (y < 2.2) {
      scratch.copy(cWetSlate);
    } else if (y < 5.5 || slope > 0.72) {
      scratch.copy(cWetSlate).lerp(cDryCliff, Math.min(1, (y - 1.5) / 4.0));
      if (patchNoise > 0.65 && y > 4.0) scratch.lerp(cOchreDirt, 0.35);
    } else if (y < 11.5) {
      scratch.copy(cOchreDirt).lerp(cScrubGreen, Math.min(1, (y - 5.2) / 5.5));
    } else {
      scratch.copy(cScrubGreen).lerp(cDeepCanopy, Math.min(1, (y - 11.0) / 14.0));
      if (patchNoise < 0.28) scratch.lerp(cOchreDirt, 0.22);
    }

    colors[i * 3] = scratch.r;
    colors[i * 3 + 1] = scratch.g;
    colors[i * 3 + 2] = scratch.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Overhauled 3D Cảng cá Lạch Quèn (~13.5k tris, ~23 draw calls):
 * - Weathered PBR concrete/stucco/corrugated roofs + unobstructed signboards
 * - Open-air Fish Market with trusses, warm hanging lights, weighing tables & multi-color fish crates
 * - Volumetric Fresnel Lighthouse beam + coastal boulders + 34 casuarina trees + village night lights
 * - Subtle maritime docking berth (2 corner green buoys + painted pier lines + soft water outline)
 * - Moored NPC wooden boats & basket boats on the east pier side + all 5 solid colliders preserved.
 */
export class PortSystem {
  private readonly scene: THREE.Scene;
  private readonly root: THREE.Group;

  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];
  private readonly ownedTexs: THREE.Texture[] = [];

  // Dynamic night/lighthouse elements
  private readonly lighthouseBeamPivot: THREE.Group;
  private readonly lighthouseBeamMat: THREE.ShaderMaterial;
  private readonly lighthouseHalo: THREE.Sprite;
  private readonly lighthouseHaloMat: THREE.SpriteMaterial;

  private readonly nightEmissiveMat: THREE.MeshStandardMaterial;
  private readonly signMat: THREE.MeshStandardMaterial;
  private readonly lampHaloMat: THREE.SpriteMaterial;
  private readonly lampHaloSprites: THREE.Sprite[] = [];
  private readonly marketPointLight: THREE.PointLight;
  private readonly villageLightsMat: THREE.ShaderMaterial;

  // Maritime docking berth visuals (2 floating corner buoys + subtle feathered water strip)
  private readonly dockZoneMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly dockZoneMat: THREE.ShaderMaterial;
  private readonly cornerBuoys: { group: THREE.Group; x: number; z: number }[] = [];
  private readonly cornerBeaconMat: THREE.MeshBasicMaterial;

  // Moored NPC small wooden boats & basket boats (east side of pier, gently bobbing)
  private readonly npcBoats: { group: THREE.Group; x: number; z: number; phase: number }[] = [];

  constructor(scene: THREE.Scene, collisionSystem: CollisionSystem) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'port_lach_quen';
    this.scene.add(this.root);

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
    // 1. Register Solid Colliders (Identical coordinates to Step 4A — unchanged)
    // -------------------------------------------------------------------------
    collisionSystem.addSolidCollider({
      id: 'port_main_pier',
      shape: 'box',
      x: 14.0,
      z: 121.0,
      halfWidth: 4.4,
      halfDepth: 23.2,
      yaw: 0,
    });
    collisionSystem.addSolidCollider({
      id: 'port_quay_apron',
      shape: 'box',
      x: 8.0,
      z: 156.0,
      halfWidth: 54.0,
      halfDepth: 14.0,
      yaw: 0,
    });
    collisionSystem.addSolidCollider({
      id: 'port_west_breakwater',
      shape: 'box',
      x: -44.5,
      z: 124.0,
      halfWidth: 5.5,
      halfDepth: 28.0,
      yaw: 0,
    });
    collisionSystem.addSolidCollider({
      id: 'port_headland_core',
      shape: 'circle',
      x: 12.0,
      z: 205.0,
      radius: 64.0,
    });
    collisionSystem.addSolidCollider({
      id: 'port_headland_east',
      shape: 'circle',
      x: 58.0,
      z: 185.0,
      radius: 34.0,
    });

    // -------------------------------------------------------------------------
    // 2. Rugged Coastal Headland, Shoreline Boulders & 34 Casuarina Trees (4 draw calls)
    // -------------------------------------------------------------------------
    const islandGeo = trackGeo(buildCoastalHeadlandGeometry());
    const islandMat = trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.02,
        envMapIntensity: 0.45,
      }),
    );
    const islandMesh = new THREE.Mesh(islandGeo, islandMat);
    islandMesh.name = 'coastal_headland';
    islandMesh.receiveShadow = true;
    this.root.add(islandMesh);

    this.buildCoastalRocksAndTrees(trackGeo, trackMat);

    // Distant hillside village lights (twinkling warm dots on dark hills at night)
    this.villageLightsMat = this.buildVillageLights(trackGeo, trackMat);

    // -------------------------------------------------------------------------
    // 3. Weathered Concrete Quay, Pier Deck (Flush Curbs!), Breakwater (1 draw call)
    // -------------------------------------------------------------------------
    const concretePBR = createWeatheredConcretePBR();
    trackTex(concretePBR.map);
    trackTex(concretePBR.roughnessMap);
    trackTex(concretePBR.bumpMap);

    const concreteParts: THREE.BufferGeometry[] = [
      // Quay apron slab (y top = +2.30m)
      makeBox(108, 6.4, 28, 8, -0.9, 156),
      // Main Pier deck slab (x: 9.75..18.25, z: 98..144, y top = +2.28m)
      makeBox(8.5, 0.9, 46, 14, 1.83, 121),
      // Flush concrete curbs seated tightly INSIDE the pier slab (zero overhang!)
      makeBox(0.28, 0.2, 45.6, 9.9, 2.38, 121),
      makeBox(0.28, 0.2, 45.6, 18.1, 2.38, 121),
      makeBox(8.2, 0.2, 0.28, 14, 2.38, 98.18),
      // West Breakwater seawall + parapet
      makeBox(10.5, 7.2, 56, -44.5, -0.4, 124),
      makeBox(2.0, 1.35, 52, -48.2, 3.8, 125),
      // Lighthouse circular base pedestal
      makeCyl(4.4, 5.2, 2.4, 12, LIGHTHOUSE_X, 3.6, LIGHTHOUSE_Z),
      // Boat slipway concrete ramp beside workshop
      makeBox(10, 0.8, 14, 34, 0.8, 139, 0.22, 0, 0),
      // 2 concrete fish-weighing tables inside the open Fish Market
      makeBox(4.2, 0.85, 1.4, -7.5, 2.72, 158.0),
      makeBox(4.2, 0.85, 1.4, 7.5, 2.72, 158.0),
    ];

    const concreteGeo = trackGeo(mergePrepared(concreteParts));
    const concreteMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: concretePBR.map,
        roughnessMap: concretePBR.roughnessMap,
        bumpMap: concretePBR.bumpMap,
        bumpScale: 0.045,
        roughness: 1.0,
        metalness: 0.03,
        envMapIntensity: 0.55,
      }),
    );
    const concreteMesh = new THREE.Mesh(concreteGeo, concreteMat);
    concreteMesh.name = 'port_concrete_structures';
    concreteMesh.receiveShadow = true;
    concreteMesh.castShadow = true;
    this.root.add(concreteMesh);

    // -------------------------------------------------------------------------
    // 4. Timber Pilings, Ladder, Drum Pallets & Coiled Mooring Ropes (2 draw calls)
    // -------------------------------------------------------------------------
    const timberParts: THREE.BufferGeometry[] = [];
    for (let z = 100; z <= 142; z += 7) {
      timberParts.push(makeCyl(0.32, 0.36, 7.0, 8, 10.55, -1.5, z));
      timberParts.push(makeCyl(0.32, 0.36, 7.0, 8, 14.0, -1.5, z));
      timberParts.push(makeCyl(0.32, 0.36, 7.0, 8, 17.45, -1.5, z));
    }
    // Access ladder flush against western pier face (x = 9.7)
    timberParts.push(makeBox(0.08, 3.0, 0.1, 9.72, 0.9, 116.6));
    timberParts.push(makeBox(0.08, 3.0, 0.1, 9.72, 0.9, 117.4));
    for (let ry = -0.3; ry <= 2.1; ry += 0.42) {
      timberParts.push(makeBox(0.08, 0.06, 0.8, 9.69, ry, 117.0));
    }
    // Wooden pallets beneath oil drum clusters
    timberParts.push(makeBox(1.8, 0.14, 1.8, 22.4, 2.37, 151.0));
    timberParts.push(makeBox(1.4, 0.14, 1.8, 16.7, 2.35, 134.5));
    // Timber side door & window lintels on Cold Storage & Repair Workshop
    timberParts.push(makeBox(0.14, 2.4, 1.3, -26.2, 3.5, 153.5));
    timberParts.push(makeBox(1.5, 0.12, 0.2, 27.6, 4.9, 153.9));

    const timberGeo = trackGeo(mergePrepared(timberParts));
    const timberMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x453222,
        roughness: 0.88,
        metalness: 0.03,
        envMapIntensity: 0.48,
      }),
    );
    const timberMesh = new THREE.Mesh(timberGeo, timberMat);
    timberMesh.name = 'pier_timber_and_pallets';
    timberMesh.receiveShadow = true;
    this.root.add(timberMesh);

    // Painted yellow/white hazard docking markings along western pier curb + yellow fish crane (1 draw call)
    const yellowParts: THREE.BufferGeometry[] = [];
    // Dashed maritime docking stripe flush atop western pier curb (z = 102..135)
    for (let z = 102; z <= 134; z += 3.2) {
      yellowParts.push(makeBox(0.24, 0.025, 1.7, 9.9, 2.495, z));
    }
    // Old yellow steel Fish-Unloading Davit Crane on Main Pier (x = 12.2, z = 112)
    yellowParts.push(makeCyl(0.22, 0.28, 3.6, 8, 12.2, 4.05, 112.0));
    yellowParts.push(makeBox(0.55, 0.45, 0.65, 12.6, 3.25, 112.0)); // Winch motor box
    yellowParts.push(
      makePipe(new THREE.Vector3(12.2, 5.5, 112.0), new THREE.Vector3(9.4, 7.1, 112.0), 0.12, 6),
    );
    yellowParts.push(
      makePipe(new THREE.Vector3(12.2, 3.9, 112.0), new THREE.Vector3(10.5, 6.2, 112.0), 0.08, 6),
    );
    const yellowGeo = trackGeo(mergePrepared(yellowParts));
    const yellowMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc9961d, // Weathered industrial maritime yellow
        roughness: 0.62,
        metalness: 0.35,
        envMapIntensity: 0.68,
      }),
    );
    const yellowMesh = new THREE.Mesh(yellowGeo, yellowMat);
    yellowMesh.name = 'pier_berth_markings_and_crane';
    yellowMesh.castShadow = true;
    this.root.add(yellowMesh);

    // -------------------------------------------------------------------------
    // 5. Tire Fenders Along Western Pier Wall (1 draw call)
    // -------------------------------------------------------------------------
    const fenderParts: THREE.BufferGeometry[] = [];
    for (let z = 102; z <= 138; z += 6) {
      const tire = new THREE.TorusGeometry(0.45, 0.16, 7, 12);
      tire.rotateY(Math.PI / 2);
      tire.translate(9.58, 1.25, z);
      fenderParts.push(prepForMerge(tire));
    }
    const fenderGeo = trackGeo(mergePrepared(fenderParts));
    const fenderMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a1c20,
        roughness: 0.92,
        metalness: 0.04,
      }),
    );
    const fenderMesh = new THREE.Mesh(fenderGeo, fenderMat);
    fenderMesh.name = 'pier_tire_fenders';
    this.root.add(fenderMesh);

    // -------------------------------------------------------------------------
    // 6. Galvanized Steel: Unobstructed Lamp Poles, Market Roof Trusses,
    //    Roller Shutter Doors, Gutters, Bollards & Lamp Shades (1 draw call)
    // -------------------------------------------------------------------------
    const steelParts: THREE.BufferGeometry[] = [];
    const nightHaloPositions: { pos: THREE.Vector3; scale: number }[] = [];
    const nightEmissiveParts: THREE.BufferGeometry[] = [];

    // Pier mooring bollards + coiled rope rings along western edge
    for (let z = 101; z <= 141; z += 8) {
      steelParts.push(makeCyl(0.14, 0.16, 0.5, 7, 10.38, 2.52, z));
      steelParts.push(makeCyl(0.2, 0.2, 0.08, 7, 10.38, 2.78, z));
    }

    // Crane cable & hook
    steelParts.push(makeCyl(0.02, 0.02, 2.4, 5, 9.45, 5.85, 112.0));
    steelParts.push(makeBox(0.16, 0.24, 0.16, 9.45, 4.6, 112.0));

    // Unobstructed Streetlamp Poles: 3 along east pier edge + 2 flanking OUTSIDE the main signboard!
    const poleCoords: { x: number; z: number; armDirX: number }[] = [
      { x: 17.55, z: 102, armDirX: -1 },
      { x: 17.55, z: 118, armDirX: -1 },
      { x: 17.55, z: 134, armDirX: -1 },
      { x: -21.5, z: 146.5, armDirX: 0.4 }, // Left of signboard — ZERO obstruction!
      { x: 21.5, z: 146.5, armDirX: -0.4 }, // Right of signboard — ZERO obstruction!
    ];
    for (const p of poleCoords) {
      steelParts.push(makeCyl(0.08, 0.12, 6.8, 7, p.x, 5.65, p.z));
      steelParts.push(makeBox(1.5, 0.09, 0.1, p.x + p.armDirX * 0.72, 9.0, p.z));
      const lx = p.x + p.armDirX * 1.42;
      const ly = 8.86;
      nightEmissiveParts.push(makeBox(0.5, 0.16, 0.26, lx, ly, p.z));
      nightHaloPositions.push({ pos: new THREE.Vector3(lx, ly - 0.05, p.z), scale: 2.6 });
    }

    // Open-air Fish Market steel columns + authentic triangular roof trusses (vì kèo tam giác)
    const marketColsX = [-18, -9, 0, 9, 18];
    for (const cx of marketColsX) {
      steelParts.push(makeCyl(0.14, 0.15, 5.2, 6, cx, 4.9, 151.2));
      steelParts.push(makeCyl(0.14, 0.15, 5.2, 6, cx, 4.9, 165.8));
      // Horizontal bottom tie-beam & triangular rafters
      steelParts.push(makeBox(0.14, 0.16, 15.2, cx, 7.35, 158.5));
      steelParts.push(
        makePipe(new THREE.Vector3(cx, 7.35, 151.0), new THREE.Vector3(cx, 9.15, 158.5), 0.075, 4),
      );
      steelParts.push(
        makePipe(new THREE.Vector3(cx, 7.35, 166.0), new THREE.Vector3(cx, 9.15, 158.5), 0.075, 4),
      );
      steelParts.push(makeCyl(0.06, 0.06, 1.8, 5, cx, 8.25, 158.5)); // King post
    }
    // Longitudinal purlin beams & front roof rain gutters (máng xối)
    steelParts.push(makeBox(38.8, 0.16, 0.2, 0, 7.3, 150.2));
    steelParts.push(makeBox(18.2, 0.16, 0.2, 34, 7.35, 153.1));
    steelParts.push(makeBox(11.4, 0.16, 0.2, -31, 6.45, 150.5));

    // 4 industrial hanging enamel lamp shades inside the Fish Market (x = -12, -4, +4, +12)
    for (const mx of [-12, -4, 4, 12]) {
      steelParts.push(makeCyl(0.025, 0.025, 1.0, 4, mx, 6.85, 158.0));
      steelParts.push(makeCyl(0.12, 0.36, 0.22, 8, mx, 6.3, 158.0));
      nightEmissiveParts.push(makeCyl(0.16, 0.16, 0.16, 8, mx, 6.14, 158.0));
      nightHaloPositions.push({ pos: new THREE.Vector3(mx, 6.1, 158.0), scale: 2.8 });
    }

    // 2 small gooseneck floodlights above the main CẢNG CÁ LẠCH QUÈN signboard
    for (const fx of [-4.2, 4.2]) {
      steelParts.push(makePipe(new THREE.Vector3(fx, 9.3, 150.3), new THREE.Vector3(fx, 9.3, 148.6), 0.04, 4));
      steelParts.push(makeBox(0.45, 0.16, 0.25, fx, 9.24, 148.55, 0.35, 0, 0));
      nightEmissiveParts.push(makeBox(0.36, 0.08, 0.16, fx, 9.15, 148.6, 0.35, 0, 0));
    }

    // Corrugated steel roller-shutter doors & metal window frames on Workshop & Cold Storage
    // Repair Workshop wide roller shutter facing north (x = 34, z = 153.9)
    steelParts.push(makeBox(5.2, 3.6, 0.18, 34.0, 4.1, 153.95));
    for (let sy = 2.6; sy <= 5.6; sy += 0.42) {
      steelParts.push(makeBox(5.05, 0.06, 0.24, 34.0, sy, 153.92));
    }
    // Cold Storage heavy insulated steel door facing north (x = -31, z = 151.15)
    steelParts.push(makeBox(2.6, 2.8, 0.22, -31.8, 3.7, 151.15));
    // Window frames & recessed glowing warm night window panes on both buildings
    const winSpecs: [number, number, number, number, number][] = [
      // [x, y, z, width, height]
      [28.6, 4.2, 153.92, 1.8, 1.2],
      [39.4, 4.2, 153.92, 1.8, 1.2],
      [-28.2, 4.1, 151.16, 1.6, 1.15],
      [-34.6, 4.1, 151.16, 1.5, 1.15],
    ];
    for (const [wx, wy, wz, ww, wh] of winSpecs) {
      steelParts.push(makeBox(ww + 0.18, 0.1, 0.2, wx, wy + wh * 0.5, wz));
      steelParts.push(makeBox(ww + 0.18, 0.1, 0.2, wx, wy - wh * 0.5, wz));
      steelParts.push(makeBox(0.1, wh, 0.2, wx - ww * 0.5, wy, wz));
      steelParts.push(makeBox(0.1, wh, 0.2, wx + ww * 0.5, wy, wz));
      steelParts.push(makeBox(0.06, wh, 0.18, wx, wy, wz)); // Center mullion
      nightEmissiveParts.push(makeBox(ww - 0.06, wh - 0.06, 0.06, wx, wy, wz + 0.04));
    }

    // Lighthouse upper gallery railing
    const lhGallery = new THREE.TorusGeometry(2.15, 0.06, 6, 16);
    lhGallery.rotateX(Math.PI / 2);
    lhGallery.translate(LIGHTHOUSE_X, 18.8, LIGHTHOUSE_Z);
    steelParts.push(prepForMerge(lhGallery));

    const steelGeo = trackGeo(mergePrepared(steelParts));
    const steelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5c6773,
        roughness: 0.56,
        metalness: 0.65,
        envMapIntensity: 0.72,
      }),
    );
    const steelMesh = new THREE.Mesh(steelGeo, steelMat);
    steelMesh.name = 'port_steel_trusses_and_hardware';
    steelMesh.castShadow = true;
    this.root.add(steelMesh);

    // Combined Night Emissive Mesh (pier lamps + market bulbs + warm glowing building windows)
    const nightEmissiveGeo = trackGeo(mergePrepared(nightEmissiveParts));
    this.nightEmissiveMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x363b42,
        emissive: 0xffc466,
        emissiveIntensity: 0,
        roughness: 0.25,
      }),
    );
    const nightEmissiveMesh = new THREE.Mesh(nightEmissiveGeo, this.nightEmissiveMat);
    nightEmissiveMesh.name = 'port_night_emissive_lights';
    this.root.add(nightEmissiveMesh);

    // -------------------------------------------------------------------------
    // 7. Weathered Stucco Building Walls & Corrugated Tin Roofs (3 draw calls)
    // -------------------------------------------------------------------------
    const stuccoPBR = createWeatheredStuccoPBR();
    trackTex(stuccoPBR.map);
    trackTex(stuccoPBR.bumpMap);

    const wallParts: THREE.BufferGeometry[] = [
      // Fish Market rear wall & low side splash walls (open breathable front)
      makeBox(36.4, 4.8, 0.55, 0, 4.7, 166.0),
      makeBox(0.55, 1.65, 14.8, -18, 3.1, 158.5),
      makeBox(0.55, 1.65, 14.8, 18, 3.1, 158.5),
      // Boat Repair Workshop (east)
      makeBox(16.4, 5.1, 12.0, 34, 4.85, 160.0),
      // Cold Storage / Ice House (west)
      makeBox(10.2, 4.3, 7.6, -31, 4.45, 155.0),
    ];
    const wallGeo = trackGeo(mergePrepared(wallParts));
    const wallMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: stuccoPBR.map,
        bumpMap: stuccoPBR.bumpMap,
        bumpScale: 0.03,
        roughness: 0.88,
        metalness: 0.02,
        envMapIntensity: 0.55,
      }),
    );
    const wallMesh = new THREE.Mesh(wallGeo, wallMat);
    wallMesh.name = 'port_weathered_buildings';
    wallMesh.receiveShadow = true;
    wallMesh.castShadow = true;
    this.root.add(wallMesh);

    // Weathered blue corrugated tin roofs (Market Hall + Cold Storage)
    const blueRoofPBR = createCorrugatedRoofPBR('#1d5882', '#6b3e24');
    trackTex(blueRoofPBR.map);
    trackTex(blueRoofPBR.bumpMap);
    const blueRoofParts: THREE.BufferGeometry[] = [
      makeBox(39.4, 0.22, 9.4, 0, 8.35, 154.5, -0.22, 0, 0),
      makeBox(39.4, 0.22, 9.4, 0, 8.35, 162.8, 0.22, 0, 0),
      makeBox(11.6, 0.22, 9.2, -31, 6.82, 155.0, -0.1, 0, 0),
    ];
    const blueRoofGeo = trackGeo(mergePrepared(blueRoofParts));
    const blueRoofMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: blueRoofPBR.map,
        bumpMap: blueRoofPBR.bumpMap,
        bumpScale: 0.035,
        roughness: 0.7,
        metalness: 0.28,
        envMapIntensity: 0.7,
      }),
    );
    const blueRoofMesh = new THREE.Mesh(blueRoofGeo, blueRoofMat);
    blueRoofMesh.name = 'port_market_blue_roof';
    blueRoofMesh.castShadow = true;
    blueRoofMesh.receiveShadow = true;
    this.root.add(blueRoofMesh);

    // Weathered rusty-red corrugated tin roof (Repair Workshop)
    const redRoofPBR = createCorrugatedRoofPBR('#852b22', '#522614');
    trackTex(redRoofPBR.map);
    trackTex(redRoofPBR.bumpMap);
    const redRoofParts: THREE.BufferGeometry[] = [
      makeBox(18.6, 0.22, 7.6, 34, 8.05, 156.8, -0.2, 0, 0),
      makeBox(18.6, 0.22, 7.6, 34, 8.05, 163.2, 0.2, 0, 0),
    ];
    const redRoofGeo = trackGeo(mergePrepared(redRoofParts));
    const redRoofMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: redRoofPBR.map,
        bumpMap: redRoofPBR.bumpMap,
        bumpScale: 0.035,
        roughness: 0.74,
        metalness: 0.22,
        envMapIntensity: 0.65,
      }),
    );
    const redRoofMesh = new THREE.Mesh(redRoofGeo, redRoofMat);
    redRoofMesh.name = 'port_workshop_red_roof';
    redRoofMesh.castShadow = true;
    this.root.add(redRoofMesh);

    // -------------------------------------------------------------------------
    // 8. All 3 Signboards Merged via 1 Single Texture Atlas (1 draw call, zero obstruction!)
    // -------------------------------------------------------------------------
    const signAtlas = trackTex(createPortSignAtlasTexture());
    const signGeo = trackGeo(
      mergePrepared([
        // Main "CẢNG CÁ LẠCH QUÈN" high on market front gable (unobstructed!)
        makeSubUvSignPlane(15.2, 2.55, 0.0, 0.5, 1.0, 1.0, 0, 8.05, 149.85),
        // "KHO ĐÁ LẠNH" on west building
        makeSubUvSignPlane(6.8, 1.45, 0.0, 0.0, 0.5, 0.5, -31, 5.75, 151.02),
        // "XƯỞNG SỬA TÀU" on east workshop
        makeSubUvSignPlane(8.4, 1.55, 0.5, 0.0, 1.0, 0.5, 34, 6.45, 153.82),
      ]),
    );
    this.signMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: signAtlas,
        emissiveMap: signAtlas,
        emissive: 0xffe4a8,
        emissiveIntensity: 0.15,
        roughness: 0.55,
      }),
    );
    const signMesh = new THREE.Mesh(signGeo, this.signMat);
    signMesh.name = 'port_signboards';
    this.root.add(signMesh);

    // -------------------------------------------------------------------------
    // 9. Living Port Props: Multi-Color Fish Crates (InstancedMesh) + Ribbed Oil Drums (2 draw calls)
    // -------------------------------------------------------------------------
    this.buildInstancedFishCrates(trackGeo, trackMat);
    this.buildRibbedOilDrumsAndRopes(trackGeo, trackMat);

    // -------------------------------------------------------------------------
    // 10. Static Moored NPC Wooden Boats & Basket Boats on EAST Pier Side (1 draw call)
    // -------------------------------------------------------------------------
    this.buildMooredNpcBoats(trackGeo, trackMat);

    // -------------------------------------------------------------------------
    // 11. Red-and-White Lighthouse + Volumetric Gradient Fresnel Beams (3 draw calls)
    // -------------------------------------------------------------------------
    const lhStripeTex = trackTex(createLighthouseStripeTexture());
    const lhTowerGeo = trackGeo(
      mergePrepared([
        makeCyl(1.45, 2.35, 14.0, 14, LIGHTHOUSE_X, 11.4, LIGHTHOUSE_Z),
        makeCyl(2.2, 2.2, 0.45, 14, LIGHTHOUSE_X, 18.2, LIGHTHOUSE_Z),
        makeCyl(0.15, 1.55, 1.5, 12, LIGHTHOUSE_X, 21.1, LIGHTHOUSE_Z),
      ]),
    );
    const lhTowerMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: lhStripeTex,
        roughness: 0.74,
        metalness: 0.05,
        envMapIntensity: 0.65,
      }),
    );
    const lhTowerMesh = new THREE.Mesh(lhTowerGeo, lhTowerMat);
    lhTowerMesh.name = 'port_lighthouse_tower';
    this.root.add(lhTowerMesh);

    const warmHaloTex = trackTex(createWarmHaloTexture());

    // Volumetric soft-gradient twin Lighthouse beams (open-ended cones -> smooth UV length + Fresnel)
    this.lighthouseBeamPivot = new THREE.Group();
    this.lighthouseBeamPivot.position.set(LIGHTHOUSE_X, 19.45, LIGHTHOUSE_Z);
    this.root.add(this.lighthouseBeamPivot);

    const coneA = new THREE.CylinderGeometry(0.42, 6.2, 52, 18, 1, true);
    coneA.rotateX(Math.PI / 2);
    coneA.translate(0, 0, -26.2);

    const coneB = new THREE.CylinderGeometry(0.42, 6.2, 52, 18, 1, true);
    coneB.rotateX(-Math.PI / 2);
    coneB.translate(0, 0, 26.2);

    const beamGeo = trackGeo(mergePrepared([prepForMerge(coneA), prepForMerge(coneB)]));
    this.lighthouseBeamMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: LIGHTHOUSE_BEAM_VERTEX,
        fragmentShader: LIGHTHOUSE_BEAM_FRAGMENT,
        uniforms: {
          uColor: { value: new THREE.Color(0xffe08a) },
          uOpacity: { value: 0 },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    const beamMesh = new THREE.Mesh(beamGeo, this.lighthouseBeamMat);
    beamMesh.renderOrder = 4;
    this.lighthouseBeamPivot.add(beamMesh);

    this.lighthouseHaloMat = trackMat(
      new THREE.SpriteMaterial({
        map: warmHaloTex,
        color: 0xffdf7a,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    this.lighthouseHalo = new THREE.Sprite(this.lighthouseHaloMat);
    this.lighthouseHalo.position.set(LIGHTHOUSE_X, 19.45, LIGHTHOUSE_Z);
    this.lighthouseHalo.scale.set(9.5, 9.5, 1);
    this.lighthouseHalo.renderOrder = 5;
    this.root.add(this.lighthouseHalo);

    // Night lamp halo sprites (pier poles + 4 warm hanging Fish Market bulbs) + 1 shared PointLight
    this.lampHaloMat = trackMat(
      new THREE.SpriteMaterial({
        map: warmHaloTex,
        color: 0xffcf78,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    for (const h of nightHaloPositions) {
      const s = new THREE.Sprite(this.lampHaloMat);
      s.position.copy(h.pos);
      s.scale.set(h.scale, h.scale, 1);
      s.visible = false;
      s.renderOrder = 4;
      this.root.add(s);
      this.lampHaloSprites.push(s);
    }

    // 1 single non-shadow warm amber PointLight illuminating the Fish Market interior & pier apron
    this.marketPointLight = new THREE.PointLight(0xffbe66, 0, 72, 1.35);
    this.marketPointLight.position.set(4, 7.5, 142);
    this.marketPointLight.castShadow = false;
    this.root.add(this.marketPointLight);

    // -------------------------------------------------------------------------
    // 12. Subtle Maritime Docking Zone (Soft Water Outline + 2 Floating Green Corner Buoys)
    // -------------------------------------------------------------------------
    const dockPlaneGeo = trackGeo(
      new THREE.PlaneGeometry(PORT_DOCKING_ZONE.halfWidth * 2, PORT_DOCKING_ZONE.halfLength * 2),
    );
    dockPlaneGeo.rotateX(-Math.PI / 2);
    this.dockZoneMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: DOCK_ZONE_VERTEX,
        fragmentShader: DOCK_ZONE_FRAGMENT,
        uniforms: {
          uColor: { value: new THREE.Color(0x34d399) },
          uOpacity: { value: 0 },
          uTime: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.dockZoneMesh = new THREE.Mesh(dockPlaneGeo, this.dockZoneMat);
    this.dockZoneMesh.name = 'port_docking_zone_soft';
    this.dockZoneMesh.position.set(PORT_DOCKING_ZONE.centerX, 0.08, PORT_DOCKING_ZONE.centerZ);
    this.dockZoneMesh.renderOrder = 2;
    this.root.add(this.dockZoneMesh);

    // 2 small floating maritime corner mooring buoys marking the outer berth edge
    const cBuoyBodyGeo = trackGeo(new THREE.CylinderGeometry(0.32, 0.38, 0.65, 8));
    const cBuoyBodyMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.52, metalness: 0.1 }),
    );
    const cBeaconGeo = trackGeo(new THREE.SphereGeometry(0.14, 8, 6));
    this.cornerBeaconMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x4ade80 }));

    const cornerCoords: [number, number][] = [
      [-5.3, 102.0],
      [-5.3, 134.0],
    ];
    for (const [bx, bz] of cornerCoords) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(cBuoyBodyGeo, cBuoyBodyMat);
      body.position.y = 0.1;
      g.add(body);
      const beacon = new THREE.Mesh(cBeaconGeo, this.cornerBeaconMat);
      beacon.position.y = 0.62;
      g.add(beacon);
      g.position.set(bx, 0, bz);
      this.root.add(g);
      this.cornerBuoys.push({ group: g, x: bx, z: bz });
    }
  }

  private buildCoastalRocksAndTrees(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    const rand = createRand(20264);
    const dummy = new THREE.Object3D();

    // 1. 28 Jagged Shoreline Boulders (1 InstancedMesh draw call)
    const rockGeo = trackGeo(new THREE.DodecahedronGeometry(1.0, 0));
    const rockMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4b4e4b,
        roughness: 0.94,
        metalness: 0.04,
        flatShading: true,
        envMapIntensity: 0.45,
      }),
    );
    const rockCount = 28;
    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    rockInst.name = 'coastal_shoreline_boulders';
    rockInst.receiveShadow = true;

    let rIdx = 0;
    // Scatter boulders naturally along western breakwater foot & eastern rocky shoreline
    const rockZones: [number, number, number, number][] = [
      [-51, 105, 6, 48], // Outside west breakwater riprap
      [48, 146, 36, 26], // East rocky shore beside workshop
      [-62, 165, 22, 36], // West headland cliff shore
    ];
    for (const [cx, cz, sx, sz] of rockZones) {
      const n = rIdx === 0 ? 11 : rIdx === 11 ? 10 : rockCount - rIdx;
      for (let i = 0; i < n && rIdx < rockCount; i++) {
        const rx = cx + (rand() - 0.5) * sx;
        const rz = cz + (rand() - 0.5) * sz;
        const ry = Math.max(-0.4, Math.min(2.6, evaluateHeadlandHeight(rx, rz) + 0.3));
        dummy.position.set(rx, ry, rz);
        dummy.rotation.set(rand() * 3, rand() * 6, rand() * 3);
        const s = 1.4 + rand() * 2.8;
        dummy.scale.set(s * (0.8 + rand() * 0.6), s * (0.55 + rand() * 0.45), s * (0.8 + rand() * 0.6));
        dummy.updateMatrix();
        rockInst.setMatrixAt(rIdx++, dummy.matrix);
      }
    }
    rockInst.instanceMatrix.needsUpdate = true;
    this.root.add(rockInst);

    // 2. 36 Coastal Casuarina Pine Trees & Coastal Shrubs (2 InstancedMesh draw calls: trunks + canopies)
    const treePositions: { x: number; y: number; z: number; scale: number }[] = [];
    for (let attempt = 0; attempt < 260 && treePositions.length < 36; attempt++) {
      const tx = -62 + rand() * 145;
      const tz = 172 + rand() * 76;
      const ty = evaluateHeadlandHeight(tx, tz);
      if (ty < 4.5 || ty > 24.5) continue;
      treePositions.push({ x: tx, y: ty, z: tz, scale: 0.72 + rand() * 0.78 });
    }

    const trunkGeo = trackGeo(new THREE.CylinderGeometry(0.12, 0.24, 3.8, 5));
    trunkGeo.translate(0, 1.9, 0);
    const trunkMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x463526, roughness: 0.92 }),
    );
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    trunkInst.name = 'coastal_casuarina_trunks';

    // Layered casuarina pine silhouette (2 stacked cones merged into 1 lightweight canopy geometry)
    const c1 = new THREE.ConeGeometry(1.75, 4.4, 6);
    c1.translate(0, 4.2, 0);
    const c2 = new THREE.ConeGeometry(1.25, 3.6, 6);
    c2.translate(0, 6.2, 0);
    const canopyGeo = trackGeo(mergePrepared([prepForMerge(c1), prepForMerge(c2)]));
    const canopyMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.9,
        flatShading: true,
        envMapIntensity: 0.4,
      }),
    );
    const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, treePositions.length);
    canopyInst.name = 'coastal_casuarina_canopies';

    const foliagePalette = [
      new THREE.Color(0x1f3f21),
      new THREE.Color(0x284d27),
      new THREE.Color(0x19361d),
      new THREE.Color(0x315429),
    ];

    treePositions.forEach((tp, idx) => {
      dummy.position.set(tp.x, tp.y - 0.35, tp.z);
      dummy.rotation.set((rand() - 0.5) * 0.12, rand() * Math.PI * 2, (rand() - 0.5) * 0.12);
      dummy.scale.set(tp.scale, tp.scale * (0.9 + rand() * 0.3), tp.scale);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(idx, dummy.matrix);
      canopyInst.setMatrixAt(idx, dummy.matrix);
      canopyInst.setColorAt(idx, foliagePalette[idx % foliagePalette.length]);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    this.root.add(trunkInst, canopyInst);
  }

  private buildVillageLights(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): THREE.ShaderMaterial {
    const rand = createRand(9901);
    const count = 18;
    const pos = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const vx = -45 + rand() * 115;
      const vz = 182 + rand() * 58;
      const vy = Math.max(6.5, evaluateHeadlandHeight(vx, vz) + 1.4);
      pos[i * 3] = vx;
      pos[i * 3 + 1] = vy;
      pos[i * 3 + 2] = vz;
      phases[i] = rand() * Math.PI * 2;
      sizes[i] = 3.2 + rand() * 2.8;
    }

    const geo = trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const mat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: VILLAGE_LIGHTS_VERTEX,
        fragmentShader: VILLAGE_LIGHTS_FRAGMENT,
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 0 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );

    const pts = new THREE.Points(geo, mat);
    pts.name = 'hillside_village_lights';
    this.root.add(pts);
    return mat;
  }

  private buildInstancedFishCrates(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    const crateGeo = trackGeo(new THREE.BoxGeometry(0.76, 0.36, 0.52));
    const crateMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.54,
        metalness: 0.04,
        envMapIntensity: 0.65,
      }),
    );

    // Cluster stacks (3-5 crates) inside Fish Market & along east Main Pier
    const clusters: { x: number; z: number; stack: number; color: number }[] = [
      // Inside open Fish Market around weighing tables
      { x: -11.5, z: 155.5, stack: 3, color: 0x1d70b8 },
      { x: -10.6, z: 155.7, stack: 2, color: 0xc93b2b },
      { x: -11.1, z: 156.4, stack: 2, color: 0xdca718 },
      { x: -3.2, z: 157.8, stack: 3, color: 0x1d70b8 },
      { x: -2.3, z: 158.0, stack: 2, color: 0x1d70b8 },
      { x: 3.4, z: 157.6, stack: 3, color: 0xc93b2b },
      { x: 4.3, z: 157.9, stack: 2, color: 0xdca718 },
      { x: 12.2, z: 155.8, stack: 3, color: 0x1d70b8 },
      { x: 13.1, z: 156.1, stack: 2, color: 0xc93b2b },
      // Along east half of Main Pier (near crane & staging area)
      { x: 16.4, z: 110.5, stack: 3, color: 0x1d70b8 },
      { x: 16.3, z: 111.3, stack: 2, color: 0xdca718 },
      { x: 16.5, z: 124.2, stack: 3, color: 0xc93b2b },
      { x: 16.4, z: 125.0, stack: 2, color: 0x1d70b8 },
    ];

    const totalCrates = clusters.reduce((acc, c) => acc + c.stack, 0);
    const inst = new THREE.InstancedMesh(crateGeo, crateMat, totalCrates);
    inst.name = 'port_multicolor_fish_crates';

    const dummy = new THREE.Object3D();
    const colorScratch = new THREE.Color();
    let idx = 0;
    clusters.forEach((cl, ci) => {
      colorScratch.setHex(cl.color);
      for (let s = 0; s < cl.stack; s++) {
        dummy.position.set(
          cl.x + Math.sin(ci * 3 + s) * 0.04,
          2.47 + s * 0.365,
          cl.z + Math.cos(ci * 2 + s) * 0.04,
        );
        dummy.rotation.set(0, ((ci * 1.1 + s * 0.25) % 0.6) - 0.3, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
        inst.setColorAt(idx, colorScratch);
        idx++;
      }
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.root.add(inst);
  }

  /** Builds realistic ribbed 200L steel diesel drums on pallets + coiled mooring ropes. */
  private buildRibbedOilDrumsAndRopes(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    const drumParts: THREE.BufferGeometry[] = [];
    const addRibbedDrum = (x: number, yBase: number, z: number) => {
      drumParts.push(makeCyl(0.3, 0.3, 0.92, 10, x, yBase + 0.46, z));
      // Top & bottom chime rims + 2 signature rolling ribs around drum barrel
      for (const dy of [0.04, 0.32, 0.62, 0.9]) {
        const rib = new THREE.TorusGeometry(0.305, 0.022, 5, 10);
        rib.rotateX(Math.PI / 2);
        rib.translate(x, yBase + dy, z);
        drumParts.push(prepForMerge(rib));
      }
      // Small metal filler bung cap on top
      drumParts.push(makeCyl(0.045, 0.045, 0.05, 6, x + 0.14, yBase + 0.94, z));
    };

    // Cluster on pallet near repair workshop
    addRibbedDrum(22.0, 2.44, 150.6);
    addRibbedDrum(22.75, 2.44, 150.65);
    addRibbedDrum(22.35, 2.44, 151.35);
    // Cluster on pallet on pier root
    addRibbedDrum(16.65, 2.42, 134.1);
    addRibbedDrum(16.7, 2.42, 134.85);

    const drumGeo = trackGeo(mergePrepared(drumParts));
    const drumMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b598a,
        roughness: 0.56,
        metalness: 0.48,
        envMapIntensity: 0.72,
      }),
    );
    const drumMesh = new THREE.Mesh(drumGeo, drumMat);
    drumMesh.name = 'port_ribbed_diesel_drums';
    this.root.add(drumMesh);

    // Coiled hemp mooring ropes next to pier bollards
    const ropeParts: THREE.BufferGeometry[] = [];
    for (const rz of [109.5, 125.5, 140.2]) {
      for (let ring = 0; ring < 2; ring++) {
        const r = 0.34 - ring * 0.08;
        const t = new THREE.TorusGeometry(r, 0.055, 6, 12);
        t.rotateX(Math.PI / 2);
        t.translate(10.95, 2.34 + ring * 0.075, rz);
        ropeParts.push(prepForMerge(t));
      }
    }
    const ropeGeo = trackGeo(mergePrepared(ropeParts));
    const ropeMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x9b8055, roughness: 0.94 }),
    );
    const ropeMesh = new THREE.Mesh(ropeGeo, ropeMat);
    ropeMesh.name = 'port_mooring_ropes';
    this.root.add(ropeMesh);
  }

  /** Builds 2 small moored wooden NPC fishing boats & 2 Vietnamese basket boats on the EAST side of Main Pier. */
  private buildMooredNpcBoats(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    // Shared mini-boat geometry (8m coastal wooden sampan/small boat)
    const hullParts: THREE.BufferGeometry[] = [
      makeBox(2.2, 1.0, 5.4, 0, 0.1, 0),
      makeCyl(0.08, 1.1, 2.2, 6, 0, 0.22, -3.7, -Math.PI / 2, 0, 0), // Pointed bow
      makeBox(1.5, 1.25, 2.0, 0, 1.15, 1.2), // Tiny cabin
      makeBox(1.75, 0.1, 2.4, 0, 1.82, 1.2), // Cabin roof
    ];
    const miniBoatGeo = trackGeo(mergePrepared(hullParts));
    const miniBoatMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x185780,
        roughness: 0.72,
        metalness: 0.06,
        envMapIntensity: 0.65,
      }),
    );

    // Vietnamese bamboo basket boat (Thuyền thúng) geometry
    const basketGeo = trackGeo(new THREE.CylinderGeometry(1.05, 0.72, 0.62, 12));
    const basketMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2c241d, // Pitch-tarred bamboo weave
        roughness: 0.88,
      }),
    );

    // Strictly placed on EAST side of Main Pier (x >= 21.5) — zero interference with player's WEST berth!
    const npcConfigs: { x: number; z: number; yaw: number; isBasket: boolean; phase: number }[] = [
      { x: 22.8, z: 110.0, yaw: 0.08, isBasket: false, phase: 0.0 },
      { x: 23.4, z: 124.0, yaw: -0.12, isBasket: false, phase: 1.9 },
      { x: 21.5, z: 134.0, yaw: 0.5, isBasket: true, phase: 3.1 },
      { x: 25.2, z: 136.5, yaw: 1.4, isBasket: true, phase: 4.5 },
    ];

    for (const cfg of npcConfigs) {
      const g = new THREE.Group();
      const m = new THREE.Mesh(
        cfg.isBasket ? basketGeo : miniBoatGeo,
        cfg.isBasket ? basketMat : miniBoatMat,
      );
      g.add(m);
      g.position.set(cfg.x, 0, cfg.z);
      g.rotation.y = cfg.yaw;
      this.root.add(g);
      this.npcBoats.push({ group: g, x: cfg.x, z: cfg.z, phase: cfg.phase });
    }
  }

  public isPointInDockingZone(x: number, z: number): boolean {
    return (
      Math.abs(x - PORT_DOCKING_ZONE.centerX) <= PORT_DOCKING_ZONE.halfWidth &&
      Math.abs(z - PORT_DOCKING_ZONE.centerZ) <= PORT_DOCKING_ZONE.halfLength
    );
  }

  public getDistanceToDock(x: number, z: number): number {
    return Math.hypot(x - PORT_DOCKING_ZONE.centerX, z - PORT_DOCKING_ZONE.centerZ);
  }

  public getBearingToDockDeg(x: number, z: number): number {
    const dx = PORT_DOCKING_ZONE.centerX - x;
    const dz = PORT_DOCKING_ZONE.centerZ - z;
    const rad = Math.atan2(dx, -dz);
    return ((THREE.MathUtils.radToDeg(rad) % 360) + 360) % 360;
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    timeOfDayHours: number,
    waveIntensity: number,
    boatX: number,
    boatZ: number,
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);

    const h = ((timeOfDayHours % 24) + 24) % 24;
    let nightFactor = 0;
    if (h >= 17.6) nightFactor = THREE.MathUtils.smoothstep(h, 17.6, 18.6);
    else if (h <= 6.4) nightFactor = 1.0 - THREE.MathUtils.smoothstep(h, 5.4, 6.4);

    // 1. Rotating Volumetric Lighthouse Beam & Long-Range Beacon
    this.lighthouseBeamPivot.rotation.y += clampedDt * 0.68;
    const beaconFlash = 0.64 + 0.36 * Math.pow(Math.max(0, Math.sin(elapsedSeconds * 2.2)), 4);
    const lhScale = THREE.MathUtils.lerp(4.0, 11.2, nightFactor) * (0.86 + 0.32 * beaconFlash);
    this.lighthouseHalo.scale.set(lhScale, lhScale, 1);
    this.lighthouseHaloMat.opacity = THREE.MathUtils.lerp(0.28, 0.98, nightFactor) * beaconFlash;
    this.lighthouseBeamMat.uniforms.uOpacity.value = nightFactor * 0.28;
    this.lighthouseBeamPivot.visible = nightFactor > 0.04;

    // 2. Warm Night Pier Streetlamps, Market Hanging Lights, Building Windows & Floodlit Signboards
    this.nightEmissiveMat.emissiveIntensity = nightFactor * 3.8;
    this.signMat.emissiveIntensity = THREE.MathUtils.lerp(0.08, 0.62, nightFactor);
    this.marketPointLight.intensity = nightFactor * 62;
    this.lampHaloMat.opacity = nightFactor * 0.72;
    const showHalos = nightFactor > 0.04;
    for (let i = 0; i < this.lampHaloSprites.length; i++) {
      this.lampHaloSprites[i].visible = showHalos;
    }

    // 3. Distant Hillside Village Lights at night
    this.villageLightsMat.uniforms.uTime.value = elapsedSeconds;
    this.villageLightsMat.uniforms.uOpacity.value = nightFactor * 0.85;

    // 4. Subtle Maritime Docking Berth Marker (< 90m) + 2 Floating Corner Buoys
    const dist = this.getDistanceToDock(boatX, boatZ);
    const proximityFade = 1.0 - THREE.MathUtils.smoothstep(dist, 35, 92);
    const inZone = this.isPointInDockingZone(boatX, boatZ);

    this.dockZoneMat.uniforms.uTime.value = elapsedSeconds;
    if (proximityFade > 0.01) {
      const waveY = getWaveHeightAndNormal(
        PORT_DOCKING_ZONE.centerX,
        PORT_DOCKING_ZONE.centerZ,
        elapsedSeconds,
        waveIntensity,
      ).height;
      this.dockZoneMesh.position.y = waveY + 0.08;
      // Subtle translucent nautical alpha (~0.18–0.26 max, never blinding neon!)
      this.dockZoneMat.uniforms.uOpacity.value = proximityFade * (inZone ? 0.26 : 0.17);
      this.dockZoneMesh.visible = true;
    } else {
      this.dockZoneMesh.visible = false;
    }

    const blinkGreen = Math.sin(elapsedSeconds * 3.2) > 0;
    this.cornerBeaconMat.color.setHex(blinkGreen ? 0x4ade80 : 0x166534);
    for (let i = 0; i < this.cornerBuoys.length; i++) {
      const cb = this.cornerBuoys[i];
      const wy = getWaveHeightAndNormal(cb.x, cb.z, elapsedSeconds, waveIntensity).height;
      cb.group.position.y = wy;
    }

    // 5. Gentle Harbor Bobbing for Moored NPC Wooden Boats & Basket Boats on East Pier Side
    if (dist < 260) {
      for (let i = 0; i < this.npcBoats.length; i++) {
        const nb = this.npcBoats[i];
        const wy = getWaveHeightAndNormal(nb.x, nb.z, elapsedSeconds, waveIntensity).height;
        nb.group.position.y = wy;
        nb.group.rotation.z = Math.sin(elapsedSeconds * 1.45 + nb.phase) * 0.055;
        nb.group.rotation.x = Math.cos(elapsedSeconds * 1.15 + nb.phase) * 0.035;
      }
    }
  }

  public dispose(): void {
    this.scene.remove(this.root);
    for (const g of this.ownedGeos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    for (const t of this.ownedTexs) t.dispose();
    this.ownedGeos.length = 0;
    this.ownedMats.length = 0;
    this.ownedTexs.length = 0;
    this.lampHaloSprites.length = 0;
    this.cornerBuoys.length = 0;
    this.npcBoats.length = 0;
  }
}
