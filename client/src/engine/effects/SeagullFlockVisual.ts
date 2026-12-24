import * as THREE from 'three';
import type { SkyLightingState } from '../environment/SkySystem';

const SEAGULL_COUNT = 12;

const SEAGULL_VERTEX = /* glsl */ `
  attribute float aFlapPhase;

  uniform float uTime;

  varying vec3 vColor;
  varying float vWingHighlight;

  void main() {
    vColor = color;

    vec3 pos = position;
    float wingSpan = abs(pos.x);
    // Natural gull wingbeat: outer wingtips flex more than inner shoulders, gentle glide cadence
    float beat = sin(uTime * 7.2 + aFlapPhase) + 0.25 * sin(uTime * 14.4 + aFlapPhase);
    pos.y += wingSpan * wingSpan * beat * 0.26;
    pos.z += wingSpan * beat * 0.04;

    vWingHighlight = clamp(0.65 + pos.y * 0.45, 0.45, 1.15);

    vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SEAGULL_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uLightTint;
  uniform float uGlowBoost;

  varying vec3 vColor;
  varying float vWingHighlight;

  void main() {
    vec3 col = vColor * uLightTint * vWingHighlight + vec3(0.24, 0.21, 0.12) * uGlowBoost;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Builds an ultra-light 14-triangle low-poly seagull geometry facing local -Z
 * with crisp vertex colors (bright white body/wings + charcoal wingtips + warm beak).
 */
function createLowPolySeagullGeometry(): THREE.BufferGeometry {
  // Coordinates in meters (~1.9m stylized wingspan so flock reads clearly across 350m of open ocean)
  const positions = new Float32Array([
    // 0: Beak tip
    0.0, 0.0, -0.58,
    // 1: Chest / nose root
    0.0, 0.06, -0.32,
    // 2: Back mid-body
    0.0, 0.1, 0.06,
    // 3: Belly keel
    0.0, -0.07, 0.02,
    // 4: Tail tip
    0.0, 0.03, 0.56,
    // 5: Left inner wing elbow
    -0.46, 0.12, -0.08,
    // 6: Left outer wing tip
    -1.02, 0.05, 0.14,
    // 7: Left trailing wing edge
    -0.44, 0.06, 0.22,
    // 8: Right inner wing elbow
    0.46, 0.12, -0.08,
    // 9: Right outer wing tip
    1.02, 0.05, 0.14,
    // 10: Right trailing wing edge
    0.44, 0.06, 0.22,
    // 11: Left tail feather corner
    -0.16, 0.03, 0.52,
    // 12: Right tail feather corner
    0.16, 0.03, 0.52,
  ]);

  const colors = new Float32Array([
    // 0: Warm amber beak
    0.98, 0.72, 0.22,
    // 1..4: Crisp sunlit white fuselage
    0.98, 0.98, 0.99,
    0.94, 0.96, 0.98,
    0.85, 0.89, 0.94,
    0.95, 0.96, 0.98,
    // 5..7: Left wing (pale grey-white inner -> dark slate gull wingtip)
    0.9, 0.93, 0.96,
    0.22, 0.26, 0.32,
    0.82, 0.86, 0.92,
    // 8..10: Right wing
    0.9, 0.93, 0.96,
    0.22, 0.26, 0.32,
    0.82, 0.86, 0.92,
    // 11..12: White tail fan
    0.94, 0.96, 0.98,
    0.94, 0.96, 0.98,
  ]);

  const indices = [
    // Slender body & beak
    0, 1, 3,
    1, 2, 3,
    2, 4, 3,
    // Tail fan
    2, 11, 4,
    2, 4, 12,
    // Left wing (inner + outer tapered tip)
    1, 5, 7,
    1, 7, 2,
    5, 6, 7,
    // Right wing (inner + outer tapered tip)
    1, 10, 8,
    1, 2, 10,
    8, 10, 9,
  ];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface GullOrbitSpec {
  orbitRadius: number;
  baseHeight: number;
  angularSpeed: number;
  startAngle: number;
  bobSpeed: number;
  bobAmp: number;
  scale: number;
  dir: 1 | -1;
}

/**
 * Ultra-light Mobile-Safe 3D Seagull Flock circling above active Golden Fish Schools:
 *   - Strictly 1 THREE.InstancedMesh (12 low-poly gulls, 1 draw call when active, 0 when hidden)
 *   - 0 PointLights, castShadow = false, receiveShadow = false
 *   - Per-bird out-of-phase vertex wingbeat animation + graceful banking orbit & feeding swoops.
 */
export class SeagullFlockVisual {
  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.InstancedMesh;
  private readonly specs: GullOrbitSpec[] = [];

  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly tintScratch = new THREE.Color();
  private readonly whiteDay = new THREE.Color(0xffffff);
  private readonly goldenNight = new THREE.Color(0xfff1c2);

  private active = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.geometry = createLowPolySeagullGeometry();

    const flapPhases = new Float32Array(SEAGULL_COUNT);
    for (let i = 0; i < SEAGULL_COUNT; i++) {
      flapPhases[i] = i * 1.17 + (i % 3) * 0.65;
      this.specs.push({
        orbitRadius: 9.5 + (i % 4) * 4.8 + Math.floor(i / 4) * 1.8,
        baseHeight: 11.5 + (i % 5) * 3.1,
        angularSpeed: 0.42 + (i % 4) * 0.11,
        startAngle: (i / SEAGULL_COUNT) * Math.PI * 2,
        bobSpeed: 0.75 + (i % 3) * 0.28,
        bobAmp: 1.6 + (i % 4) * 0.65,
        scale: 0.92 + (i % 3) * 0.18,
        dir: i % 3 === 0 ? -1 : 1,
      });
    }
    this.geometry.setAttribute('aFlapPhase', new THREE.InstancedBufferAttribute(flapPhases, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: SEAGULL_VERTEX,
      fragmentShader: SEAGULL_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uLightTint: { value: new THREE.Color(0xffffff) },
        uGlowBoost: { value: 0.25 },
      },
      vertexColors: true,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, SEAGULL_COUNT);
    this.mesh.name = 'golden_school_seagulls_instanced';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.visible = false;
    this.mesh.count = 0;
    this.scene.add(this.mesh);
  }

  public setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.mesh.visible = active;
    this.mesh.count = active ? SEAGULL_COUNT : 0;
  }

  public update(
    elapsedSeconds: number,
    centerX: number,
    centerZ: number,
    lighting: SkyLightingState,
  ): void {
    if (!this.active) return;

    this.material.uniforms.uTime.value = elapsedSeconds;

    // Bright readable white by day, warm moonlit gold-silver at night so flock stays visible from afar
    this.tintScratch
      .copy(this.goldenNight)
      .lerp(this.whiteDay, lighting.dayFactor)
      .lerp(lighting.skyHorizonColor, 0.18);
    (this.material.uniforms.uLightTint.value as THREE.Color).copy(this.tintScratch);
    this.material.uniforms.uGlowBoost.value = THREE.MathUtils.lerp(0.65, 0.15, lighting.dayFactor);

    for (let i = 0; i < SEAGULL_COUNT; i++) {
      const sp = this.specs[i];
      const theta = sp.startAngle + elapsedSeconds * sp.angularSpeed * sp.dir;
      const radialDrift = Math.sin(elapsedSeconds * 0.38 + i * 1.4) * 3.2;
      const r = sp.orbitRadius + radialDrift;

      const x = centerX + Math.cos(theta) * r;
      const z = centerZ + Math.sin(theta) * r;

      // Occasional graceful feeding dip lower over the golden fish ripples
      const dipWave = Math.sin(elapsedSeconds * sp.bobSpeed + i * 2.1);
      const swoopDown = dipWave < -0.7 ? (dipWave + 0.7) * 8.5 : 0;
      const y = Math.max(4.5, sp.baseHeight + dipWave * sp.bobAmp + swoopDown);

      // Face along orbit tangent (local -Z forward) and bank cleanly inward into the turn
      const tangAngle = theta + (sp.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      const vx = Math.cos(tangAngle);
      const vz = Math.sin(tangAngle);
      const yaw = Math.atan2(-vx, -vz);
      const bankRoll = sp.dir > 0 ? -0.34 : 0.34;
      const pitch = Math.cos(elapsedSeconds * sp.bobSpeed + i * 2.1) * 0.14;

      this.dummyPos.set(x, y, z);
      this.dummyEuler.set(pitch, yaw, bankRoll, 'YXZ');
      this.dummyQuat.setFromEuler(this.dummyEuler);
      this.dummyScale.set(sp.scale, sp.scale, sp.scale);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.mesh.setMatrixAt(i, this.dummyMatrix);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
