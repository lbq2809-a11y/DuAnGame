import * as THREE from 'three';

const SMOKE_PUFF_COUNT = 6;

interface SharedFlareAssets {
  orbGeo: THREE.SphereGeometry;
  smokeGeo: THREE.SphereGeometry;
  haloTex: THREE.CanvasTexture;
}

let sharedAssets: SharedFlareAssets | null = null;

function getSharedFlareAssets(): SharedFlareAssets {
  if (sharedAssets) return sharedAssets;

  const orbGeo = new THREE.SphereGeometry(0.42, 10, 8);
  const smokeGeo = new THREE.SphereGeometry(0.55, 7, 6);

  // Soft crimson-white radial glow texture for AdditiveBlending flare halo (cuts through night & storm fog)
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0.0, 'rgba(255, 245, 240, 1.0)');
    grad.addColorStop(0.16, 'rgba(255, 86, 68, 0.94)');
    grad.addColorStop(0.48, 'rgba(220, 24, 24, 0.45)');
    grad.addColorStop(1.0, 'rgba(180, 10, 10, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const haloTex = new THREE.CanvasTexture(canvas);
  haloTex.colorSpace = THREE.SRGBColorSpace;

  sharedAssets = { orbGeo, smokeGeo, haloTex };
  return sharedAssets;
}

/**
 * Lightweight 3D Maritime Red SOS Parachute Flare (strictly ZERO PointLights, castShadow = false):
 *   - Floating crimson emissive orb hovering 18–25m above the distressed vessel
 *   - Large AdditiveBlending pulsing halo (fog: false so visible across storm & night rain)
 *   - 6 recycled trailing smoke puffs sharing 1 single BufferGeometry
 *   - Hidden at 0 GPU/CPU cost whenever `active === false`
 */
export class SosFlareVisual {
  private readonly scene: THREE.Scene;
  private readonly group: THREE.Group;
  private readonly orbMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly orbMat: THREE.MeshBasicMaterial;
  private readonly haloSprite: THREE.Sprite;
  private readonly haloMat: THREE.SpriteMaterial;
  private readonly smokeMeshes: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly smokeMats: THREE.MeshBasicMaterial[] = [];

  private active = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const assets = getSharedFlareAssets();

    this.group = new THREE.Group();
    this.group.name = 'sos_red_flare_3d';
    this.group.visible = false;

    this.orbMat = new THREE.MeshBasicMaterial({
      color: 0xff5a4a,
      fog: false,
    });
    this.orbMesh = new THREE.Mesh(assets.orbGeo, this.orbMat);
    this.orbMesh.castShadow = false;
    this.orbMesh.receiveShadow = false;
    this.group.add(this.orbMesh);

    this.haloMat = new THREE.SpriteMaterial({
      map: assets.haloTex,
      color: 0xff3b30,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.haloSprite = new THREE.Sprite(this.haloMat);
    this.haloSprite.scale.set(9.5, 9.5, 1);
    this.haloSprite.renderOrder = 6;
    this.group.add(this.haloSprite);

    for (let i = 0; i < SMOKE_PUFF_COUNT; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xd98a82,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(assets.smokeGeo, mat);
      puff.castShadow = false;
      puff.receiveShadow = false;
      this.group.add(puff);
      this.smokeMats.push(mat);
      this.smokeMeshes.push(puff);
    }

    this.scene.add(this.group);
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.group.visible = active;
  }

  public update(elapsedSeconds: number, worldX: number, worldZ: number, waveY: number): void {
    if (!this.active) return;

    // Hover cleanly 18–25m above the distressed vessel with a gentle parachute sway
    const hoverY = waveY + 21.2 + Math.sin(elapsedSeconds * 1.4) * 2.4;
    const swayX = Math.sin(elapsedSeconds * 1.1) * 1.1;
    const swayZ = Math.cos(elapsedSeconds * 0.95) * 0.9;
    this.group.position.set(worldX + swayX, hoverY, worldZ + swayZ);

    // Distinct maritime distress strobe flicker
    const flicker =
      0.72 +
      0.28 * Math.sin(elapsedSeconds * 14.5) * Math.cos(elapsedSeconds * 5.2);
    const haloScale = 8.4 + flicker * 4.4;
    this.haloSprite.scale.set(haloScale, haloScale, 1);
    this.haloMat.opacity = 0.65 + flicker * 0.35;
    this.orbMesh.scale.setScalar(0.85 + flicker * 0.35);

    // Animate 6 light rising/drifting crimson-grey smoke puffs above & below flare
    for (let i = 0; i < SMOKE_PUFF_COUNT; i++) {
      const t = (elapsedSeconds * 0.42 + i / SMOKE_PUFF_COUNT) % 1.0;
      const puff = this.smokeMeshes[i];
      const mat = this.smokeMats[i];
      puff.position.set(
        t * 2.8 + Math.sin(elapsedSeconds * 2.0 + i) * 0.35,
        0.5 + t * 5.6,
        t * 1.9 + Math.cos(elapsedSeconds * 1.7 + i) * 0.35,
      );
      const s = 0.55 + t * 2.1;
      puff.scale.setScalar(s);
      mat.opacity = Math.sin(t * Math.PI) * 0.32;
    }
  }

  public dispose(): void {
    this.scene.remove(this.group);
    // Keep shared geometries/texture cached; dispose per-instance materials cleanly
    this.orbMat.dispose();
    this.haloMat.dispose();
    for (const m of this.smokeMats) m.dispose();
  }
}
