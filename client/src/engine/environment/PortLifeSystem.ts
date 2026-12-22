import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getWaveHeightAndNormal } from '../utils/WaveMath';
import { PORT_DOCKING_ZONE } from './PortSystem';

const PORT_CENTER_X = 10;
const PORT_CENTER_Z = 140;
const ACTIVE_ANIM_RADIUS_SQ = 280 * 280; // Skip all animations beyond 280m to protect mobile FPS!
const PIER_DECK_Y = 2.28;
const QUAY_DECK_Y = 2.3;

type VillagerRole = 'walker' | 'trader' | 'observer';

interface AnimatedVillager {
  role: VillagerRole;
  root: THREE.Group;
  headGroup: THREE.Group;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  baseX: number;
  baseY: number;
  baseZ: number;
  baseYaw: number;
  phase: number;
  // Walker patrol endpoints
  endX: number;
  endZ: number;
  walkSpeed: number;
  walkProgress: number;
  walkDir: 1 | -1;
}

interface BobbingHarborCraft {
  group: THREE.Group;
  x: number;
  z: number;
  baseYaw: number;
  phase: number;
  isBasket: boolean;
}

interface CirclingSeagull {
  root: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  centerX: number;
  centerZ: number;
  radius: number;
  altitude: number;
  angularSpeed: number;
  angle: number;
  flapSpeed: number;
  flapPhase: number;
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
  if (!merged) throw new Error('PortLifeSystem: failed to merge geometries');
  return merged;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  ry = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry !== 0) g.rotateY(ry);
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
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  g.translate(x, y, z);
  return prepForMerge(g);
}

/**
 * Living Lạch Quèn Harbor Atmosphere System (Mobile-FPS Friendly):
 *   - 22 low-poly villagers (7 patrolling porters/walkers, 9 bargaining market traders, 6 waving pier observers)
 *     sharing 6 tiny reusable primitive geometries + realistic Vietnamese workwear palette (nón lá / mũ cối)
 *   - Additional plastic fish baskets, insulated ice chests, stacked fishing net mounds (merged static batches)
 *   - 4 gently bobbing wooden sampans & Vietnamese basket boats along the sheltered west inner seawall
 *   - 7 animated flapping seagulls wheeling overhead above the pier & lighthouse
 *   - Warm glowing night market string lights (emissive only — strictly ZERO PointLights, ZERO shadows!)
 *   - Automatic distance culling: freezes all animation updates when player is >= 280m offshore!
 */
export class PortLifeSystem {
  private readonly scene: THREE.Scene;
  private readonly root: THREE.Group;

  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];

  private readonly villagers: AnimatedVillager[] = [];
  private readonly harborCrafts: BobbingHarborCraft[] = [];
  private readonly seagulls: CirclingSeagull[] = [];
  private readonly marketBulbMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'port_lach_quen_living_life';
    this.scene.add(this.root);

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.ownedGeos.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.ownedMats.push(m);
      return m;
    };

    // 1. 22 Low-Poly Port Residents & Traders (shared geometries & materials)
    this.buildVillagers(trackGeo, trackMat);

    // 2. Merged Harbor Props: Blue/Orange Fish Baskets, Ice Chests, Folded Net Mounds
    this.buildHarborProps(trackGeo, trackMat);

    // 3. 4 Gently Bobbing Small Wooden Boats & Basket Boats (West sheltered quay — clear of berth)
    this.buildBobbingShoreCrafts(trackGeo, trackMat);

    // 4. Warm Night Market Emissive String Lights (0 PointLights!)
    this.marketBulbMat = this.buildMarketStringLights(trackGeo, trackMat);

    // 5. 7 Circling Low-Poly Seagulls over Pier, Market & Lighthouse
    this.buildSeagulls(trackGeo, trackMat);
  }

  private buildVillagers(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    // Shared ultra-lightweight low-poly character parts (total ~110 tris per person!)
    const legsGeo = trackGeo(new THREE.BoxGeometry(0.36, 0.72, 0.22));
    legsGeo.translate(0, 0.36, 0);

    const torsoGeo = trackGeo(new THREE.BoxGeometry(0.44, 0.56, 0.26));
    torsoGeo.translate(0, 0.98, 0);

    const headGeo = trackGeo(new THREE.SphereGeometry(0.16, 7, 6));
    headGeo.translate(0, 0.14, 0);

    // Arm pivoted at top shoulder so rotation.x smoothly swings/waves!
    const armGeo = trackGeo(new THREE.BoxGeometry(0.12, 0.46, 0.12));
    armGeo.translate(0, -0.2, 0);

    // Traditional Vietnamese conical leaf hat (Nón lá) & green pith helmet (Mũ cối)
    const nonLaGeo = trackGeo(new THREE.ConeGeometry(0.32, 0.19, 8));
    nonLaGeo.translate(0, 0.31, 0);

    const pithHelmetGeo = trackGeo(new THREE.SphereGeometry(0.21, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.55));
    pithHelmetGeo.translate(0, 0.2, 0);

    const carriedBasketGeo = trackGeo(new THREE.CylinderGeometry(0.24, 0.18, 0.24, 8));

    // Realistic Central-Vietnam fishing harbor workwear shirt colors
    const shirtMats = [
      0x265985, // Navy work shirt
      0x34699a, // Coastal denim blue
      0x5e6770, // Slate work grey
      0x9e3c2f, // Brick red
      0x2c5c50, // Deep teal bà ba
      0xa6813e, // Warm ochre shirt
      0xc4bcab, // Aged off-white cotton
    ].map((hex) =>
      trackMat(new THREE.MeshStandardMaterial({ color: hex, roughness: 0.86, metalness: 0.02 })),
    );

    const pantsMats = [
      trackMat(new THREE.MeshStandardMaterial({ color: 0x202733, roughness: 0.9 })),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x353b42, roughness: 0.9 })),
    ];
    const skinMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd4a47e, roughness: 0.82 }));
    const nonLaMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xdcc78e, roughness: 0.88, side: THREE.DoubleSide }),
    );
    const pithMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4f6140, roughness: 0.85 }));
    const carryBlueMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1b74b8, roughness: 0.55 }));
    const carryOrangeMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd96b27, roughness: 0.55 }));

    const spawnPerson = (cfg: {
      role: VillagerRole;
      x: number;
      y: number;
      z: number;
      yaw: number;
      endX?: number;
      endZ?: number;
      walkSpeed?: number;
      shirtIdx: number;
      hat: 'nonla' | 'pith' | 'none';
      carryBasket?: 'blue' | 'orange';
      phase: number;
    }): void => {
      const root = new THREE.Group();
      root.position.set(cfg.x, cfg.y, cfg.z);
      root.rotation.y = cfg.yaw;

      const legs = new THREE.Mesh(legsGeo, pantsMats[cfg.shirtIdx % pantsMats.length]);
      const torso = new THREE.Mesh(torsoGeo, shirtMats[cfg.shirtIdx % shirtMats.length]);
      root.add(legs, torso);

      const headGroup = new THREE.Group();
      headGroup.position.set(0, 1.26, 0);
      const head = new THREE.Mesh(headGeo, skinMat);
      headGroup.add(head);
      if (cfg.hat === 'nonla') {
        headGroup.add(new THREE.Mesh(nonLaGeo, nonLaMat));
      } else if (cfg.hat === 'pith') {
        headGroup.add(new THREE.Mesh(pithHelmetGeo, pithMat));
      }
      root.add(headGroup);

      const leftArm = new THREE.Mesh(armGeo, shirtMats[cfg.shirtIdx % shirtMats.length]);
      leftArm.position.set(-0.28, 1.2, 0);
      const rightArm = new THREE.Mesh(armGeo, shirtMats[cfg.shirtIdx % shirtMats.length]);
      rightArm.position.set(0.28, 1.2, 0);
      root.add(leftArm, rightArm);

      if (cfg.carryBasket) {
        const basket = new THREE.Mesh(
          carriedBasketGeo,
          cfg.carryBasket === 'blue' ? carryBlueMat : carryOrangeMat,
        );
        basket.position.set(0, 0.94, 0.34);
        root.add(basket);
        leftArm.rotation.x = -0.78;
        rightArm.rotation.x = -0.78;
      }

      this.root.add(root);
      this.villagers.push({
        role: cfg.role,
        root,
        headGroup,
        leftArm,
        rightArm,
        baseX: cfg.x,
        baseY: cfg.y,
        baseZ: cfg.z,
        baseYaw: cfg.yaw,
        phase: cfg.phase,
        endX: cfg.endX ?? cfg.x,
        endZ: cfg.endZ ?? cfg.z,
        walkSpeed: cfg.walkSpeed ?? 1.2,
        walkProgress: (cfg.phase * 0.17) % 1,
        walkDir: cfg.phase % 2 > 1 ? 1 : -1,
      });
    };

    // --- Group 1: 7 Patrolling Porters & Harbor Walkers ---
    const walkers: {
      x0: number;
      z0: number;
      x1: number;
      z1: number;
      y: number;
      speed: number;
      hat: 'nonla' | 'pith';
      carry?: 'blue' | 'orange';
    }[] = [
      { x0: 13.7, z0: 102.5, x1: 13.7, z1: 138.0, y: PIER_DECK_Y, speed: 1.35, hat: 'nonla', carry: 'blue' },
      { x0: 15.1, z0: 108.0, x1: 15.1, z1: 141.5, y: PIER_DECK_Y, speed: 1.15, hat: 'pith' },
      { x0: -13.5, z0: 146.4, x1: 11.5, z1: 146.4, y: QUAY_DECK_Y, speed: 1.25, hat: 'nonla', carry: 'orange' },
      { x0: -5.5, z0: 148.6, x1: 14.5, z1: 148.6, y: QUAY_DECK_Y, speed: 1.1, hat: 'pith', carry: 'blue' },
      { x0: -27.0, z0: 147.2, x1: -14.0, z1: 147.2, y: QUAY_DECK_Y, speed: 1.2, hat: 'nonla' },
      { x0: 16.5, z0: 147.8, x1: 29.0, z1: 147.8, y: QUAY_DECK_Y, speed: 1.15, hat: 'pith' },
      { x0: -12.5, z0: 153.6, x1: 11.5, z1: 153.6, y: QUAY_DECK_Y, speed: 1.05, hat: 'nonla', carry: 'orange' },
    ];
    walkers.forEach((w, idx) => {
      spawnPerson({
        role: 'walker',
        x: w.x0,
        y: w.y,
        z: w.z0,
        yaw: Math.atan2(w.x1 - w.x0, w.z1 - w.z0),
        endX: w.x1,
        endZ: w.z1,
        walkSpeed: w.speed,
        shirtIdx: idx,
        hat: w.hat,
        carryBasket: w.carry,
        phase: idx * 1.45,
      });
    });

    // --- Group 2: 9 Traders & Fishermen Huddled in 3 Groups of 3 Near Weighing Tables ---
    const traders: { x: number; z: number; yaw: number; hat: 'nonla' | 'pith' | 'none' }[] = [
      // Cluster A: West fish-weighing table (-7.5, 158.0)
      { x: -8.6, z: 156.5, yaw: 0.25, hat: 'nonla' },
      { x: -6.3, z: 156.6, yaw: -0.35, hat: 'pith' },
      { x: -7.5, z: 159.4, yaw: Math.PI, hat: 'nonla' },
      // Cluster B: East fish-weighing table (+7.5, 158.0)
      { x: 6.4, z: 156.5, yaw: 0.3, hat: 'nonla' },
      { x: 8.6, z: 156.7, yaw: -0.4, hat: 'none' },
      { x: 7.4, z: 159.5, yaw: Math.PI - 0.1, hat: 'pith' },
      // Cluster C: Front Fish Market apron bargaining circle
      { x: -1.1, z: 150.1, yaw: 1.15, hat: 'nonla' },
      { x: 0.55, z: 150.3, yaw: -1.35, hat: 'pith' },
      { x: -0.2, z: 151.4, yaw: Math.PI, hat: 'nonla' },
    ];
    traders.forEach((t, idx) => {
      spawnPerson({
        role: 'trader',
        x: t.x,
        y: QUAY_DECK_Y,
        z: t.z,
        yaw: t.yaw,
        shirtIdx: idx + 2,
        hat: t.hat,
        phase: idx * 0.92 + 0.4,
      });
    });

    // --- Group 3: 6 Pier-Edge Observers Watching Boats Enter & Waving on Approach ---
    const observers: { x: number; y: number; z: number; yaw: number; hat: 'nonla' | 'pith' }[] = [
      { x: 10.75, y: PIER_DECK_Y, z: 105.0, yaw: -Math.PI * 0.5, hat: 'pith' },
      { x: 10.75, y: PIER_DECK_Y, z: 114.6, yaw: -Math.PI * 0.5, hat: 'nonla' },
      { x: 10.75, y: PIER_DECK_Y, z: 121.8, yaw: -Math.PI * 0.5, hat: 'pith' },
      { x: 10.75, y: PIER_DECK_Y, z: 130.4, yaw: -Math.PI * 0.5, hat: 'nonla' },
      { x: 12.1, y: PIER_DECK_Y, z: 99.6, yaw: Math.PI, hat: 'pith' }, // North pier tip lookout
      { x: -8.2, y: QUAY_DECK_Y, z: 143.4, yaw: Math.PI + 0.15, hat: 'nonla' }, // Quay apron edge
    ];
    observers.forEach((o, idx) => {
      spawnPerson({
        role: 'observer',
        x: o.x,
        y: o.y,
        z: o.z,
        yaw: o.yaw,
        shirtIdx: idx + 4,
        hat: o.hat,
        phase: idx * 1.18 + 0.7,
      });
    });
  }

  private buildHarborProps(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    // 1. Additional Round Plastic Fish Baskets (Blue & Orange — 2 merged draw calls)
    const blueBaskets: THREE.BufferGeometry[] = [];
    const orangeBaskets: THREE.BufferGeometry[] = [];

    const blueCoords: [number, number, number][] = [
      [15.8, PIER_DECK_Y, 104.2],
      [16.3, PIER_DECK_Y, 104.7],
      [15.9, PIER_DECK_Y, 118.4],
      [-14.6, QUAY_DECK_Y, 149.2],
      [-13.9, QUAY_DECK_Y, 149.6],
      [18.8, QUAY_DECK_Y, 145.6],
      [19.5, QUAY_DECK_Y, 146.1],
    ];
    for (const [x, y, z] of blueCoords) {
      blueBaskets.push(makeCyl(0.32, 0.24, 0.36, 9, x, y + 0.18, z));
    }

    const orangeCoords: [number, number, number][] = [
      [16.1, PIER_DECK_Y, 103.6],
      [15.7, PIER_DECK_Y, 119.2],
      [-15.2, QUAY_DECK_Y, 149.8],
      [-4.8, QUAY_DECK_Y, 152.2],
      [5.4, QUAY_DECK_Y, 152.1],
      [19.1, QUAY_DECK_Y, 144.9],
    ];
    for (const [x, y, z] of orangeCoords) {
      orangeBaskets.push(makeCyl(0.32, 0.24, 0.36, 9, x, y + 0.18, z));
    }

    const blueBasketMesh = new THREE.Mesh(
      trackGeo(mergePrepared(blueBaskets)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x1a78c2, roughness: 0.5 })),
    );
    const orangeBasketMesh = new THREE.Mesh(
      trackGeo(mergePrepared(orangeBaskets)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xdf6a22, roughness: 0.5 })),
    );
    this.root.add(blueBasketMesh, orangeBasketMesh);

    // 2. Insulated Seafood Ice Chests / Thùng Đá (White bodies + Red lids — 2 merged draw calls)
    const iceBodies: THREE.BufferGeometry[] = [];
    const iceLids: THREE.BufferGeometry[] = [];
    const coolerSpecs: [number, number, number, number][] = [
      [-23.5, QUAY_DECK_Y, 149.2, 0.15],
      [-22.1, QUAY_DECK_Y, 149.4, -0.08],
      [-15.6, QUAY_DECK_Y, 152.2, 0.05],
      [15.4, QUAY_DECK_Y, 152.0, -0.12],
      [16.3, PIER_DECK_Y, 129.8, 1.57],
    ];
    for (const [x, y, z, ry] of coolerSpecs) {
      iceBodies.push(makeBox(1.12, 0.68, 0.68, x, y + 0.34, z, ry));
      iceLids.push(makeBox(1.18, 0.11, 0.74, x, y + 0.72, z, ry));
    }

    const iceBodyMesh = new THREE.Mesh(
      trackGeo(mergePrepared(iceBodies)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6ecf0, roughness: 0.45 })),
    );
    const iceLidMesh = new THREE.Mesh(
      trackGeo(mergePrepared(iceLids)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xc23426, roughness: 0.48 })),
    );
    this.root.add(iceBodyMesh, iceLidMesh);

    // 3. Folded Purse-Seine Net Mounds with Yellow Cork Floats (2 merged draw calls)
    const netMounds: THREE.BufferGeometry[] = [];
    const netFloats: THREE.BufferGeometry[] = [];
    const netSpots: [number, number, number][] = [
      [-18.8, QUAY_DECK_Y, 144.4],
      [24.4, QUAY_DECK_Y, 144.6],
      [16.1, PIER_DECK_Y, 100.4],
    ];
    for (const [nx, ny, nz] of netSpots) {
      const mound = new THREE.SphereGeometry(1.15, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
      mound.scale(1.25, 0.62, 0.95);
      mound.translate(nx, ny, nz);
      netMounds.push(prepForMerge(mound));

      // Yellow float corks tucked across top of folded net pile
      for (let k = -2; k <= 2; k++) {
        netFloats.push(makeCyl(0.08, 0.08, 0.16, 6, nx + k * 0.34, ny + 0.68 - Math.abs(k) * 0.08, nz, Math.PI / 2, 0.2 * k));
      }
    }

    const netMoundMesh = new THREE.Mesh(
      trackGeo(mergePrepared(netMounds)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x1b4740, roughness: 0.94 })),
    );
    const netFloatMesh = new THREE.Mesh(
      trackGeo(mergePrepared(netFloats)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6b622, roughness: 0.58 })),
    );
    this.root.add(netMoundMesh, netFloatMesh);
  }

  /** Moored sampans & Vietnamese basket boats along the sheltered WEST inner quay wall (100% clear of player berth). */
  private buildBobbingShoreCrafts(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    // 5.8m small coastal wooden sampan (thuyền gỗ nhỏ)
    const sampanGeo = trackGeo(
      mergePrepared([
        makeBox(1.55, 0.68, 4.2, 0, 0.08, 0),
        makeCyl(0.08, 0.78, 1.5, 6, 0, 0.16, -2.85, -Math.PI / 2),
        makeBox(1.45, 0.12, 0.36, 0, 0.44, -0.4), // Thwart bench
        makeBox(1.45, 0.12, 0.36, 0, 0.44, 0.9),
      ]),
    );
    const sampanMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1e6091, roughness: 0.76, metalness: 0.04 }),
    );

    // Traditional Vietnamese bamboo basket boat (Thuyền thúng) with lighter bamboo rim
    const basketGeo = trackGeo(new THREE.CylinderGeometry(1.08, 0.74, 0.58, 12));
    const basketRimGeo = trackGeo(new THREE.TorusGeometry(1.06, 0.065, 6, 12));
    basketRimGeo.rotateX(Math.PI / 2);
    basketRimGeo.translate(0, 0.28, 0);
    const basketMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x33271e, roughness: 0.9 }));
    const rimMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x9b7e4c, roughness: 0.85 }));

    // Sheltered west harbor corner (x in [-34..-15], z in [136..139]) — completely clear of docking zone (x in [-5.7..8.7])
    const specs: { x: number; z: number; yaw: number; isBasket: boolean; phase: number }[] = [
      { x: -33.0, z: 138.0, yaw: 1.48, isBasket: false, phase: 0.4 },
      { x: -24.5, z: 138.4, yaw: 1.62, isBasket: false, phase: 2.1 },
      { x: -18.2, z: 138.6, yaw: 0.3, isBasket: true, phase: 3.5 },
      { x: -14.8, z: 139.2, yaw: 1.1, isBasket: true, phase: 4.9 },
    ];

    for (const s of specs) {
      const g = new THREE.Group();
      if (s.isBasket) {
        g.add(new THREE.Mesh(basketGeo, basketMat));
        g.add(new THREE.Mesh(basketRimGeo, rimMat));
      } else {
        g.add(new THREE.Mesh(sampanGeo, sampanMat));
      }
      g.position.set(s.x, 0, s.z);
      g.rotation.y = s.yaw;
      this.root.add(g);
      this.harborCrafts.push({
        group: g,
        x: s.x,
        z: s.z,
        baseYaw: s.yaw,
        phase: s.phase,
        isBasket: s.isBasket,
      });
    }
  }

  /** Warm market string lights across the Fish Market entrance (pure emissive — ZERO PointLights!). */
  private buildMarketStringLights(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): THREE.MeshStandardMaterial {
    const bulbParts: THREE.BufferGeometry[] = [];
    const cordParts: THREE.BufferGeometry[] = [];

    // Drape 11 warm amber festive market bulbs along front eave (z = 150.25, x = -15..+15)
    for (let i = 0; i < 11; i++) {
      const t = i / 10;
      const bx = THREE.MathUtils.lerp(-15.5, 15.5, t);
      const sag = Math.sin(t * Math.PI * 2) * 0.25;
      const by = 6.72 - Math.abs(sag);
      const bz = 150.25;

      const s = new THREE.SphereGeometry(0.14, 7, 6);
      s.translate(bx, by, bz);
      bulbParts.push(prepForMerge(s));
      cordParts.push(makeCyl(0.015, 0.015, 0.35, 4, bx, by + 0.22, bz));
    }

    const cordMesh = new THREE.Mesh(
      trackGeo(mergePrepared(cordParts)),
      trackMat(new THREE.MeshBasicMaterial({ color: 0x1e242b })),
    );
    const bulbMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfff5d6,
        emissive: 0xffb84d,
        emissiveIntensity: 0.1,
        roughness: 0.22,
      }),
    );
    const bulbMesh = new THREE.Mesh(trackGeo(mergePrepared(bulbParts)), bulbMat);
    bulbMesh.name = 'port_market_emissive_bulbs';
    this.root.add(cordMesh, bulbMesh);
    return bulbMat;
  }

  /** Builds 7 lightweight animated low-poly seagulls wheeling over Lạch Quèn Harbor. */
  private buildSeagulls(
    trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
    trackMat: <T extends THREE.Material>(m: T) => T,
  ): void {
    const bodyGeo = trackGeo(new THREE.ConeGeometry(0.11, 0.62, 5));
    bodyGeo.rotateX(Math.PI / 2);

    const leftWingGeo = trackGeo(new THREE.BoxGeometry(0.66, 0.04, 0.22));
    leftWingGeo.translate(-0.33, 0, 0);

    const rightWingGeo = trackGeo(new THREE.BoxGeometry(0.66, 0.04, 0.22));
    rightWingGeo.translate(0.33, 0, 0);

    const bodyMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.72 }));
    const wingMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xdbe4ee, roughness: 0.75 }));

    const gullSpecs = [
      { cx: 6, cz: 126, r: 22, alt: 16.5, spd: 0.36, ang: 0.2, flap: 5.8 },
      { cx: 12, cz: 138, r: 28, alt: 19.2, spd: -0.31, ang: 1.7, flap: 5.2 },
      { cx: -14, cz: 118, r: 26, alt: 21.8, spd: 0.29, ang: 3.1, flap: 4.9 },
      { cx: -32, cz: 108, r: 24, alt: 24.0, spd: -0.34, ang: 4.4, flap: 5.5 },
      { cx: 22, cz: 148, r: 30, alt: 18.0, spd: 0.27, ang: 5.2, flap: 5.1 },
      { cx: 0, cz: 152, r: 19, alt: 15.2, spd: -0.4, ang: 2.5, flap: 6.1 },
      { cx: -8, cz: 132, r: 34, alt: 26.5, spd: 0.24, ang: 0.9, flap: 4.6 },
    ];

    for (let i = 0; i < gullSpecs.length; i++) {
      const s = gullSpecs[i];
      const g = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      const lw = new THREE.Mesh(leftWingGeo, wingMat);
      const rw = new THREE.Mesh(rightWingGeo, wingMat);
      g.add(body, lw, rw);
      this.root.add(g);
      this.seagulls.push({
        root: g,
        leftWing: lw,
        rightWing: rw,
        centerX: s.cx,
        centerZ: s.cz,
        radius: s.r,
        altitude: s.alt,
        angularSpeed: s.spd,
        angle: s.ang,
        flapSpeed: s.flap,
        flapPhase: i * 1.1,
      });
    }
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    timeOfDayHours: number,
    waveIntensity: number,
    playerX: number,
    playerZ: number,
  ): void {
    // 1. Mobile Performance Guard: pause all animations when captain is >= 280m away from Lạch Quèn
    const dxPort = playerX - PORT_CENTER_X;
    const dzPort = playerZ - PORT_CENTER_Z;
    if (dxPort * dxPort + dzPort * dzPort >= ACTIVE_ANIM_RADIUS_SQ) {
      return;
    }

    const clampedDt = Math.min(Math.max(dt, 0), 0.05);

    // 2. Warm Night Market Emissive String Lights (brighten smoothly 17:30 -> 06:00)
    const h = ((timeOfDayHours % 24) + 24) % 24;
    const isNightWindow = h >= 17.6 || h <= 6.2;
    let nightFactor = 0;
    if (isNightWindow) {
      if (h >= 17.6 && h < 18.7) nightFactor = (h - 17.6) / 1.1;
      else if (h > 5.3 && h <= 6.2) nightFactor = 1 - (h - 5.3) / 0.9;
      else nightFactor = 1;
    }
    this.marketBulbMat.emissiveIntensity = 0.08 + nightFactor * 2.85;

    // Check if player boat is approaching the docking berth (< 55m) so pier observers wave!
    const distToDock = Math.hypot(
      playerX - PORT_DOCKING_ZONE.centerX,
      playerZ - PORT_DOCKING_ZONE.centerZ,
    );
    const boatApproachingBerth = distToDock < 55;

    // 3. Animate 22 Villagers (walkers patrol, traders converse, observers wave on approach)
    for (let i = 0; i < this.villagers.length; i++) {
      const v = this.villagers[i];

      if (v.role === 'walker') {
        const segLen = Math.max(1, Math.hypot(v.endX - v.baseX, v.endZ - v.baseZ));
        v.walkProgress += (v.walkDir * v.walkSpeed * clampedDt) / segLen;
        if (v.walkProgress >= 1) {
          v.walkProgress = 1;
          v.walkDir = -1;
        } else if (v.walkProgress <= 0) {
          v.walkProgress = 0;
          v.walkDir = 1;
        }

        const px = THREE.MathUtils.lerp(v.baseX, v.endX, v.walkProgress);
        const pz = THREE.MathUtils.lerp(v.baseZ, v.endZ, v.walkProgress);
        const stride = elapsedSeconds * 6.8 + v.phase;
        const bob = Math.abs(Math.sin(stride)) * 0.065;

        v.root.position.set(px, v.baseY + bob, pz);
        const dirX = (v.endX - v.baseX) * v.walkDir;
        const dirZ = (v.endZ - v.baseZ) * v.walkDir;
        v.root.rotation.y = Math.atan2(dirX, dirZ);

        // If hands aren't holding a carried fish basket, swing arms naturally
        if (v.leftArm.rotation.x > -0.65) {
          const swing = Math.sin(stride) * 0.42;
          v.leftArm.rotation.x = swing;
          v.rightArm.rotation.x = -swing;
        }
      } else if (v.role === 'trader') {
        // Gentle head turn & conversational hand gestures
        const talkT = elapsedSeconds * 2.2 + v.phase;
        v.headGroup.rotation.y = Math.sin(talkT * 0.85) * 0.34;
        v.headGroup.rotation.x = Math.sin(talkT * 1.6) * 0.08;
        v.rightArm.rotation.x = -0.35 + Math.sin(talkT * 1.9) * 0.28;
        v.leftArm.rotation.x = -0.15 + Math.cos(talkT * 1.4) * 0.14;
      } else {
        // Pier-edge observers: watch boat approach & wave enthusiastically when within 55m
        const watchT = elapsedSeconds * 1.8 + v.phase;
        if (boatApproachingBerth) {
          const lookAngle = Math.atan2(playerX - v.baseX, playerZ - v.baseZ);
          v.root.rotation.y = lookAngle;
          v.rightArm.rotation.x = -2.45 + Math.sin(elapsedSeconds * 8.5 + v.phase) * 0.38;
          v.rightArm.rotation.z = -0.35 + Math.sin(elapsedSeconds * 8.5 + v.phase) * 0.25;
          v.leftArm.rotation.x = -0.1;
        } else {
          v.root.rotation.y = v.baseYaw + Math.sin(watchT * 0.4) * 0.22;
          v.rightArm.rotation.x = Math.sin(watchT) * 0.08;
          v.rightArm.rotation.z = 0;
          v.leftArm.rotation.x = -Math.sin(watchT) * 0.08;
        }
      }
    }

    // 4. Gently Bob Moored West-Quay Sampans & Basket Boats on Harbor Waves
    for (let i = 0; i < this.harborCrafts.length; i++) {
      const c = this.harborCrafts[i];
      const w = getWaveHeightAndNormal(c.x, c.z, elapsedSeconds, waveIntensity);
      c.group.position.y = w.height + (c.isBasket ? 0.06 : -0.02);
      c.group.rotation.x = Math.sin(elapsedSeconds * 1.7 + c.phase) * 0.055;
      c.group.rotation.z = Math.cos(elapsedSeconds * 1.45 + c.phase) * 0.065;
    }

    // 5. Animate Circling Flapping Seagulls Overhead (calm down / glide higher at night)
    for (let i = 0; i < this.seagulls.length; i++) {
      const g = this.seagulls[i];
      g.angle += g.angularSpeed * clampedDt;
      const gx = g.centerX + Math.cos(g.angle) * g.radius;
      const gz = g.centerZ + Math.sin(g.angle) * g.radius;
      const gy = g.altitude + Math.sin(elapsedSeconds * 0.9 + g.flapPhase) * 1.1;

      g.root.position.set(gx, gy, gz);
      // Tangent heading along circular flight path
      const dirSign = g.angularSpeed >= 0 ? 1 : -1;
      const tx = -Math.sin(g.angle) * dirSign;
      const tz = Math.cos(g.angle) * dirSign;
      g.root.rotation.y = Math.atan2(tx, tz);
      g.root.rotation.z = -dirSign * 0.18; // Natural slight banking into the turn

      // Alternate brief gliding with energetic wingbeats
      const glideMod = Math.sin(elapsedSeconds * 0.55 + g.flapPhase) > -0.25 ? 1 : 0.18;
      const flap = Math.sin(elapsedSeconds * g.flapSpeed + g.flapPhase) * 0.58 * glideMod;
      g.leftWing.rotation.z = flap;
      g.rightWing.rotation.z = -flap;
    }
  }

  public dispose(): void {
    this.scene.remove(this.root);
    for (const g of this.ownedGeos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.villagers.length = 0;
    this.harborCrafts.length = 0;
    this.seagulls.length = 0;
  }
}
