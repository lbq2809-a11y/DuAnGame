import * as THREE from 'three';
import type { BoatVisualRig } from '../entities/BoatModel';
import type { SkyLightingState } from '../environment/SkySystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

const WAKE_NODE_COUNT = 112; // Ring buffer of 112 cross-sections (1 draw call)
const WAKE_LIFETIME_SEC = 13.5;
const WAKE_EMIT_DISTANCE = 0.72;
const WAKE_EMIT_INTERVAL = 0.2;

const SPRAY_PARTICLE_COUNT = 120; // Pooled bow spray droplets (1 draw call)
const MIN_SPRAY_SPEED_MS = 1.55; // ~3.0 knots

interface WakeNode {
  x: number;
  z: number;
  rightX: number;
  rightZ: number;
  birthTime: number;
  intensity: number;
  speedNorm: number;
  uCoord: number;
}

interface SprayParticle {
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

const WAKE_RIBBON_VERTEX = /* glsl */ `
  attribute float aAge;
  attribute float aIntensity;

  varying vec2 vUv;
  varying float vAge;
  varying float vIntensity;
  varying float vCameraDist;

  void main() {
    vUv = uv;
    vAge = aAge;
    vIntensity = aIntensity;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vCameraDist = length(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WAKE_RIBBON_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform float uTime;
  uniform vec3 uFoamColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uDayFactor;

  varying vec2 vUv;
  varying float vAge;
  varying float vIntensity;
  varying float vCameraDist;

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
      p = p * 2.04 + vec2(13.7, 29.1);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    if (vIntensity <= 0.01 || vAge >= 0.995) discard;

    // vUv.y in [0, 1] spans left edge -> center -> right edge of V-wake
    float across = abs(vUv.y * 2.0 - 1.0); // 0 at centerline, 1 at outer V edge

    // Dual scrolling foam turbulence
    vec2 p1 = vec2(vUv.x * 0.45 - uTime * 0.25, vUv.y * 3.8);
    vec2 p2 = vec2(vUv.x * 1.15 - uTime * 0.48, vUv.y * 7.4 + 3.1);
    float n = fbm(p1) * 0.65 + noise2D(p2) * 0.35;

    // Distinct Kelvin V-arms near outer edges + frothy turbulent central propeller wash
    float vArm = exp(-pow((across - 0.72) / 0.17, 2.0)) * (0.65 + 0.55 * n);
    float centerWash = (1.0 - smoothstep(0.0, 0.58, across)) * (0.45 + 0.75 * n) * (1.0 - vAge * 0.45);
    float outerCut = 1.0 - smoothstep(0.76, 1.0, across);

    // Smooth birth near stern & gradual dissipation into sea
    float birthFade = smoothstep(0.0, 0.05, vAge);
    float lifeFade = pow(1.0 - vAge, 1.55);

    float foamPattern = clamp((vArm + centerWash) * outerCut, 0.0, 1.0);
    foamPattern *= smoothstep(0.22, 0.82, n + 0.38 * (1.0 - vAge));

    float alpha = foamPattern * birthFade * lifeFade * vIntensity * mix(0.42, 0.68, uDayFactor);
    if (alpha < 0.008) discard;

    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vCameraDist * vCameraDist);
    vec3 col = mix(uFoamColor, uFogColor, clamp(fogFactor, 0.0, 1.0));
    alpha *= (1.0 - clamp(fogFactor, 0.0, 1.0) * 0.85);

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SPRAY_VERTEX = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;

  uniform float uPixelRatio;

  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * 210.0 * uPixelRatio) / dist, 1.5, 42.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPRAY_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uSprayColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r = length(p);
    if (r > 0.5) discard;

    float soft = pow(1.0 - smoothstep(0.05, 0.5, r), 1.6);
    gl_FragColor = vec4(uSprayColor, soft * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * High-efficiency sea wake & bow spray system (strictly 2 draw calls total):
 *   1. Dynamic ring-buffer Kelvin V-wake ribbon behind `mounts.propeller`, draped onto live Gerstner waves.
 *   2. Pooled 120-particle bow sea spray (`THREE.Points`) proportional to forward speed (> 3 knots) & wave pitch.
 */
export class WakeSystem {
  private readonly scene: THREE.Scene;

  // Draw Call 1: Propeller V-Wake Ribbon
  private readonly wakeNodes: WakeNode[] = [];
  private wakeHead = 0;
  private wakeActiveCount = 0;
  private engineWakeBoost = 1.0;
  private lastEmitX = 0;
  private lastEmitZ = 0;
  private lastEmitTime = -10;
  private wakeDistanceAccum = 0;

  private readonly wakeGeo: THREE.BufferGeometry;
  private readonly wakeMat: THREE.ShaderMaterial;
  private readonly wakeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly wakePosAttr: THREE.BufferAttribute;
  private readonly wakeUvAttr: THREE.BufferAttribute;
  private readonly wakeAgeAttr: THREE.BufferAttribute;
  private readonly wakeIntAttr: THREE.BufferAttribute;

  // Draw Call 2: Bow Spray Particles
  private readonly sprayParticles: SprayParticle[] = [];
  private spraySpawnAccum = 0;
  private readonly sprayGeo: THREE.BufferGeometry;
  private readonly sprayMat: THREE.ShaderMaterial;
  private readonly sprayPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly sprayPosAttr: THREE.BufferAttribute;
  private readonly sprayAlphaAttr: THREE.BufferAttribute;
  private readonly spraySizeAttr: THREE.BufferAttribute;

  // Scratch vectors & colors (zero per-frame GC)
  private readonly propWorldPos = new THREE.Vector3();
  private readonly bowLocalCheck = new THREE.Vector3();
  private readonly bowWorldPos = new THREE.Vector3();
  private readonly foamTintScratch = new THREE.Color();
  private readonly whiteFoam = new THREE.Color(0xf2f7fa);

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // --- 1. Build Wake Ribbon BufferGeometry ---
    for (let i = 0; i < WAKE_NODE_COUNT; i++) {
      this.wakeNodes.push({
        x: 0,
        z: 0,
        rightX: 1,
        rightZ: 0,
        birthTime: -100,
        intensity: 0,
        speedNorm: 0,
        uCoord: 0,
      });
    }

    const vertCount = WAKE_NODE_COUNT * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const ages = new Float32Array(vertCount).fill(1);
    const intensities = new Float32Array(vertCount);
    const indices = new Uint16Array((WAKE_NODE_COUNT - 1) * 6);

    for (let i = 0; i < WAKE_NODE_COUNT - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = (i + 1) * 2;
      const d = c + 1;
      indices[i * 6] = a;
      indices[i * 6 + 1] = c;
      indices[i * 6 + 2] = b;
      indices[i * 6 + 3] = b;
      indices[i * 6 + 4] = c;
      indices[i * 6 + 5] = d;
    }

    this.wakeGeo = new THREE.BufferGeometry();
    this.wakePosAttr = new THREE.BufferAttribute(positions, 3);
    this.wakePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeUvAttr = new THREE.BufferAttribute(uvs, 2);
    this.wakeUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeAgeAttr = new THREE.BufferAttribute(ages, 1);
    this.wakeAgeAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeIntAttr = new THREE.BufferAttribute(intensities, 1);
    this.wakeIntAttr.setUsage(THREE.DynamicDrawUsage);

    this.wakeGeo.setAttribute('position', this.wakePosAttr);
    this.wakeGeo.setAttribute('uv', this.wakeUvAttr);
    this.wakeGeo.setAttribute('aAge', this.wakeAgeAttr);
    this.wakeGeo.setAttribute('aIntensity', this.wakeIntAttr);
    this.wakeGeo.setIndex(new THREE.BufferAttribute(indices, 1));

    this.wakeMat = new THREE.ShaderMaterial({
      vertexShader: WAKE_RIBBON_VERTEX,
      fragmentShader: WAKE_RIBBON_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uFoamColor: { value: new THREE.Color(0xe6eff4) },
        uFogColor: { value: new THREE.Color(0x9bc4e2) },
        uFogDensity: { value: 0.0016 },
        uDayFactor: { value: 1.0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.wakeMesh = new THREE.Mesh(this.wakeGeo, this.wakeMat);
    this.wakeMesh.name = 'propeller_wake_ribbon';
    this.wakeMesh.frustumCulled = false;
    this.wakeMesh.renderOrder = 2;
    this.scene.add(this.wakeMesh);

    // --- 2. Build Bow Spray Particle Pool ---
    const sprayPositions = new Float32Array(SPRAY_PARTICLE_COUNT * 3);
    const sprayAlphas = new Float32Array(SPRAY_PARTICLE_COUNT);
    const spraySizes = new Float32Array(SPRAY_PARTICLE_COUNT).fill(0.4);

    for (let i = 0; i < SPRAY_PARTICLE_COUNT; i++) {
      this.sprayParticles.push({
        active: false,
        age: 0,
        maxAge: 1,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        size: 0.4,
      });
      sprayPositions[i * 3 + 1] = -50;
    }

    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayPosAttr = new THREE.BufferAttribute(sprayPositions, 3);
    this.sprayPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.sprayAlphaAttr = new THREE.BufferAttribute(sprayAlphas, 1);
    this.sprayAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.spraySizeAttr = new THREE.BufferAttribute(spraySizes, 1);
    this.spraySizeAttr.setUsage(THREE.DynamicDrawUsage);

    this.sprayGeo.setAttribute('position', this.sprayPosAttr);
    this.sprayGeo.setAttribute('aAlpha', this.sprayAlphaAttr);
    this.sprayGeo.setAttribute('aSize', this.spraySizeAttr);

    this.sprayMat = new THREE.ShaderMaterial({
      vertexShader: SPRAY_VERTEX,
      fragmentShader: SPRAY_FRAGMENT,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uSprayColor: { value: new THREE.Color(0xeef5f8) },
      },
      transparent: true,
      depthWrite: false,
    });

    this.sprayPoints = new THREE.Points(this.sprayGeo, this.sprayMat);
    this.sprayPoints.name = 'bow_spray_particles';
    this.sprayPoints.frustumCulled = false;
    this.sprayPoints.renderOrder = 3;
    this.scene.add(this.sprayPoints);
  }

  /** Slightly thickens propeller wake foam when Engine Diesel is upgraded to Level 3-4. */
  public setEngineWakeBoost(boost: number): void {
    this.engineWakeBoost = THREE.MathUtils.clamp(boost, 1.0, 1.55);
  }

  public onResize(pixelRatio: number): void {
    this.sprayMat.uniforms.uPixelRatio.value = Math.min(pixelRatio, 2);
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    waveIntensity: number,
    boat: BoatVisualRig,
    forwardSpeed: number,
    enginePower: number,
    yaw: number,
    lighting: SkyLightingState,
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);

    // Sync foam/spray colors with SkySystem day/sunset/night lighting
    this.foamTintScratch
      .copy(lighting.skyHorizonColor)
      .lerp(this.whiteFoam, 0.58)
      .multiplyScalar(THREE.MathUtils.lerp(0.26, 0.94, lighting.dayFactor));

    this.wakeMat.uniforms.uTime.value = elapsedSeconds;
    (this.wakeMat.uniforms.uFoamColor.value as THREE.Color).copy(this.foamTintScratch);
    (this.wakeMat.uniforms.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    this.wakeMat.uniforms.uFogDensity.value = lighting.fogDensity;
    this.wakeMat.uniforms.uDayFactor.value = lighting.dayFactor;
    (this.sprayMat.uniforms.uSprayColor.value as THREE.Color).copy(this.foamTintScratch);

    // --- 1. Emit & Update Wake Ribbon Nodes ---
    boat.mounts.propeller.getWorldPosition(this.propWorldPos);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const backwardX = Math.sin(yaw);
    const backwardZ = Math.cos(yaw);

    // Anchor wake emission just aft of the transom behind mounts.propeller
    const emitX = this.propWorldPos.x + backwardX * 1.15;
    const emitZ = this.propWorldPos.z + backwardZ * 1.15;

    const absSpeed = Math.abs(forwardSpeed);
    const propActivity = Math.max(absSpeed / 5.5, Math.abs(enginePower) * 0.72);
    const moveDist = Math.hypot(emitX - this.lastEmitX, emitZ - this.lastEmitZ);
    const timeSinceEmit = elapsedSeconds - this.lastEmitTime;

    const shouldEmit =
      this.wakeActiveCount === 0 ||
      (propActivity > 0.08 &&
        (moveDist >= WAKE_EMIT_DISTANCE || timeSinceEmit >= WAKE_EMIT_INTERVAL));

    if (shouldEmit) {
      this.wakeDistanceAccum += Math.max(moveDist, 0.35);
      this.wakeHead = (this.wakeHead + 1) % WAKE_NODE_COUNT;
      const node = this.wakeNodes[this.wakeHead];
      node.x = emitX;
      node.z = emitZ;
      node.rightX = rightX;
      node.rightZ = rightZ;
      node.birthTime = elapsedSeconds;
      node.intensity = THREE.MathUtils.clamp(propActivity * this.engineWakeBoost, 0, 1.25);
      node.speedNorm = THREE.MathUtils.clamp(absSpeed / 6.0, 0, 1.4);
      node.uCoord = this.wakeDistanceAccum;

      this.wakeActiveCount = Math.min(this.wakeActiveCount + 1, WAKE_NODE_COUNT);
      this.lastEmitX = emitX;
      this.lastEmitZ = emitZ;
      this.lastEmitTime = elapsedSeconds;
    }

    // Write active ring-buffer nodes in chronological order (newest -> oldest) into vertex buffers
    const posArr = this.wakePosAttr.array as Float32Array;
    const uvArr = this.wakeUvAttr.array as Float32Array;
    const ageArr = this.wakeAgeAttr.array as Float32Array;
    const intArr = this.wakeIntAttr.array as Float32Array;

    for (let i = 0; i < WAKE_NODE_COUNT; i++) {
      const vLeft = i * 2;
      const vRight = vLeft + 1;

      if (i >= this.wakeActiveCount) {
        ageArr[vLeft] = 1;
        ageArr[vRight] = 1;
        intArr[vLeft] = 0;
        intArr[vRight] = 0;
        continue;
      }

      const ringIdx = (this.wakeHead - i + WAKE_NODE_COUNT) % WAKE_NODE_COUNT;
      const node = this.wakeNodes[ringIdx];

      // Continuously glue the newest ribbon edge (i = 0) right to the moving stern
      const cx = i === 0 ? emitX : node.x;
      const cz = i === 0 ? emitZ : node.z;
      const rx = i === 0 ? rightX : node.rightX;
      const rz = i === 0 ? rightZ : node.rightZ;

      const ageSec = Math.max(0, elapsedSeconds - node.birthTime);
      const ageNorm = Math.min(1, ageSec / WAKE_LIFETIME_SEC);

      // Spread smoothly into a Kelvin V-wake as each segment ages
      const halfWidth = 0.85 + ageSec * (0.48 + 0.28 * node.speedNorm);

      const lx = cx - rx * halfWidth;
      const lz = cz - rz * halfWidth;
      const rxPos = cx + rx * halfWidth;
      const rzPos = cz + rz * halfWidth;

      let ly = 0;
      let ry = 0;
      if (ageNorm < 0.99 && node.intensity > 0.01) {
        // Sample live Gerstner wave height so the wake hugs every ocean swell
        ly = getWaveHeightAndNormal(lx, lz, elapsedSeconds, waveIntensity).height + 0.065;
        ry = getWaveHeightAndNormal(rxPos, rzPos, elapsedSeconds, waveIntensity).height + 0.065;
      }

      posArr[vLeft * 3] = lx;
      posArr[vLeft * 3 + 1] = ly;
      posArr[vLeft * 3 + 2] = lz;

      posArr[vRight * 3] = rxPos;
      posArr[vRight * 3 + 1] = ry;
      posArr[vRight * 3 + 2] = rzPos;

      uvArr[vLeft * 2] = node.uCoord;
      uvArr[vLeft * 2 + 1] = 0;
      uvArr[vRight * 2] = node.uCoord;
      uvArr[vRight * 2 + 1] = 1;

      ageArr[vLeft] = ageNorm;
      ageArr[vRight] = ageNorm;
      intArr[vLeft] = node.intensity;
      intArr[vRight] = node.intensity;
    }

    this.wakePosAttr.needsUpdate = true;
    this.wakeUvAttr.needsUpdate = true;
    this.wakeAgeAttr.needsUpdate = true;
    this.wakeIntAttr.needsUpdate = true;

    // --- 2. Spawn & Integrate Bow Sea Spray Particles ---
    const forwardX = -Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);

    if (forwardSpeed > MIN_SPRAY_SPEED_MS) {
      const speedFactor = THREE.MathUtils.clamp(
        (forwardSpeed - MIN_SPRAY_SPEED_MS) / (6.0 - MIN_SPRAY_SPEED_MS),
        0,
        1,
      );
      const spawnRate = (14 + 58 * speedFactor) * (0.65 + 0.45 * waveIntensity);
      this.spraySpawnAccum += spawnRate * clampedDt;

      while (this.spraySpawnAccum >= 1) {
        this.spraySpawnAccum -= 1;
        this.spawnBowSprayParticle(
          boat,
          elapsedSeconds,
          waveIntensity,
          forwardSpeed,
          speedFactor,
          forwardX,
          forwardZ,
          rightX,
          rightZ,
        );
      }
    }

    const spPos = this.sprayPosAttr.array as Float32Array;
    const spAlpha = this.sprayAlphaAttr.array as Float32Array;
    const spSize = this.spraySizeAttr.array as Float32Array;

    for (let i = 0; i < SPRAY_PARTICLE_COUNT; i++) {
      const p = this.sprayParticles[i];
      if (!p.active) {
        spAlpha[i] = 0;
        continue;
      }

      p.age += clampedDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        spAlpha[i] = 0;
        continue;
      }

      // Ballistic trajectory with air drag & gravity
      p.vy -= 8.8 * clampedDt;
      const airDrag = 1 - 1.15 * clampedDt;
      p.vx *= airDrag;
      p.vz *= airDrag;
      p.x += p.vx * clampedDt;
      p.y += p.vy * clampedDt;
      p.z += p.vz * clampedDt;

      const t = p.age / p.maxAge;
      spPos[i * 3] = p.x;
      spPos[i * 3 + 1] = p.y;
      spPos[i * 3 + 2] = p.z;
      spAlpha[i] = Math.sin(t * Math.PI) * 0.52 * THREE.MathUtils.lerp(0.45, 1.0, lighting.dayFactor);
      spSize[i] = p.size * (0.75 + t * 1.35);
    }

    this.sprayPosAttr.needsUpdate = true;
    this.sprayAlphaAttr.needsUpdate = true;
    this.spraySizeAttr.needsUpdate = true;
  }

  private spawnBowSprayParticle(
    boat: BoatVisualRig,
    time: number,
    waveIntensity: number,
    forwardSpeed: number,
    speedFactor: number,
    forwardX: number,
    forwardZ: number,
    rightX: number,
    rightZ: number,
  ): void {
    // Find an inactive particle slot
    let slot: SprayParticle | null = null;
    for (let i = 0; i < SPRAY_PARTICLE_COUNT; i++) {
      if (!this.sprayParticles[i].active) {
        slot = this.sprayParticles[i];
        break;
      }
    }
    if (!slot) return;

    const side = Math.random() < 0.5 ? -1 : 1;
    const zOffset = -7.2 + Math.random() * 2.4; // Along bow cheek
    const xOffset = side * (0.45 + Math.random() * 0.65);

    this.bowLocalCheck.set(xOffset, 0.25, zOffset);
    this.bowWorldPos.copy(this.bowLocalCheck).applyMatrix4(boat.root.matrixWorld);

    const localWaveH = getWaveHeightAndNormal(
      this.bowWorldPos.x,
      this.bowWorldPos.z,
      time,
      waveIntensity,
    ).height;

    // Only burst spray when bow cheek is actually slicing close to or into the wave surface
    if (this.bowWorldPos.y > localWaveH + 1.15) return;

    const sideBurst = (1.6 + Math.random() * 2.6) * (0.55 + 0.65 * speedFactor);
    const upBurst = (1.4 + Math.random() * 2.4) * (0.45 + 0.75 * speedFactor);

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.55 + Math.random() * 0.55;
    slot.x = this.bowWorldPos.x;
    slot.y = Math.max(localWaveH + 0.08, this.bowWorldPos.y);
    slot.z = this.bowWorldPos.z;
    slot.vx = forwardX * forwardSpeed * 0.45 + rightX * side * sideBurst;
    slot.vy = upBurst;
    slot.vz = forwardZ * forwardSpeed * 0.45 + rightZ * side * sideBurst;
    slot.size = 0.35 + Math.random() * 0.45;
  }

  public dispose(): void {
    this.scene.remove(this.wakeMesh);
    this.wakeGeo.dispose();
    this.wakeMat.dispose();

    this.scene.remove(this.sprayPoints);
    this.sprayGeo.dispose();
    this.sprayMat.dispose();
  }
}
