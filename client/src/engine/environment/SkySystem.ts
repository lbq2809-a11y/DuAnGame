import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

/** Cube face size used by PMREMGenerator (128 => 384x512 CubeUV atlas, max mip = 7.0) */
export const SKY_PMREM_CUBE_SIZE = 128;
const PMREM_MIN_ANGLE_DEG = 1.5;
const PMREM_DOT_THRESHOLD = Math.cos(THREE.MathUtils.degToRad(PMREM_MIN_ANGLE_DEG));

export interface SkyLightingState {
  primaryLightDirection: THREE.Vector3;
  primaryLightColor: THREE.Color;
  primaryLightIntensity: number;
  skyZenithColor: THREE.Color;
  skyHorizonColor: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  dayFactor: number;
  nightFactor: number;
  /** Cached PMREM CubeUV environment texture generated from the active sky dome */
  envMap: THREE.Texture | null;
}

const NIGHT_GLOW_VERTEX = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const NIGHT_GLOW_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uMoonDir;
  uniform float uNightFactor;

  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = clamp(dir.y, 0.0, 1.0);

    vec3 grad = mix(uHorizonColor, uZenithColor, pow(elev, 0.45));

    // Soft atmospheric lunar scattering around the Moon
    float moonAlign = max(dot(dir, normalize(uMoonDir)), 0.0);
    float moonGlow = pow(moonAlign, 14.0) * 0.14 + pow(moonAlign, 96.0) * 0.25;
    vec3 moonTint = vec3(0.42, 0.56, 0.78) * moonGlow * smoothstep(-0.05, 0.15, uMoonDir.y);

    vec3 col = (grad + moonTint) * uNightFactor;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const STARS_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;

  uniform float uTime;
  uniform float uPixelRatio;

  varying vec3 vColor;
  varying float vTwinkle;
  varying float vElevation;

  void main() {
    vec3 dir = normalize(position);
    vElevation = dir.y;
    vColor = aColor;
    vTwinkle = 0.68 + 0.32 * sin(uTime * 1.9 + aPhase);

    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uPixelRatio;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STARS_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform float uOpacity;

  varying vec3 vColor;
  varying float vTwinkle;
  varying float vElevation;

  void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;

    float core = smoothstep(0.5, 0.05, r);
    float horizonFade = smoothstep(0.02, 0.22, vElevation);
    float alpha = core * core * vTwinkle * horizonFade * uOpacity;

    gl_FragColor = vec4(vColor * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const MOON_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MOON_FRAGMENT = /* glsl */ `
  precision mediump float;

  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float d = length(p);

    float disc = 1.0 - smoothstep(0.18, 0.22, d);
    float halo = exp(-d * 4.2) * 0.55;

    float maria = 0.88 + 0.12 * sin(p.x * 16.0 + 1.2) * cos(p.y * 14.0 - 0.7);
    vec3 discColor = vec3(0.95, 0.97, 1.0) * maria * disc * 2.2;
    vec3 haloColor = vec3(0.48, 0.65, 0.92) * halo;

    vec3 col = (discColor + haloColor) * uOpacity;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class SkySystem {
  private readonly scene: THREE.Scene;
  private readonly sky: Sky;
  private readonly nightDome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly starField: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly moonMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  // Offscreen PMREM sky-bake resources (updated ONLY when sun angle changes > 1.5 deg)
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly pmremScene: THREE.Scene;
  private readonly pmremSky: Sky;
  private readonly pmremNightDome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private pmremRenderTarget: THREE.WebGLRenderTarget | null = null;
  private readonly lastBakedSunDir = new THREE.Vector3();
  private hasBakedEnvMap = false;

  public readonly primaryLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fog: THREE.FogExp2;

  private readonly sunDir = new THREE.Vector3();
  private readonly moonDir = new THREE.Vector3();
  private readonly skySunPosition = new THREE.Vector3();
  private readonly shadowFocus = new THREE.Vector3(0, 0, 0);
  private timeOfDay = 16.8;

  public readonly lightingState: SkyLightingState = {
    primaryLightDirection: new THREE.Vector3(0.4, 0.7, -0.5).normalize(),
    primaryLightColor: new THREE.Color(0xfff1d6),
    primaryLightIntensity: 1.8,
    skyZenithColor: new THREE.Color(0x1b4e8f),
    skyHorizonColor: new THREE.Color(0xa6cbe3),
    fogColor: new THREE.Color(0xa6cbe3),
    fogDensity: 0.0016,
    dayFactor: 1.0,
    nightFactor: 0.0,
    envMap: null,
  };

  // Reusable scratch colors calibrated for realistic marine atmosphere (no neon horizon bands)
  private readonly cNightZenith = new THREE.Color(0x040917);
  private readonly cNightHorizon = new THREE.Color(0x0d1b30);
  private readonly cDawnZenith = new THREE.Color(0x27406b);
  private readonly cDawnHorizon = new THREE.Color(0xc48562);
  private readonly cDuskZenith = new THREE.Color(0x28274d);
  private readonly cDuskHorizon = new THREE.Color(0x8f5b58);
  private readonly cNoonZenith = new THREE.Color(0x134f94);
  private readonly cNoonHorizon = new THREE.Color(0x7fb4d8);

  private readonly cSunNoon = new THREE.Color(0xfff8eb);
  private readonly cSunDawn = new THREE.Color(0xf7aa68);
  private readonly cSunDusk = new THREE.Color(0xe88662);
  private readonly cMoonLight = new THREE.Color(0x92b8e8);

  private readonly cGroundDay = new THREE.Color(0x0f2d42);
  private readonly cGroundNight = new THREE.Color(0x040b14);

  // Weather atmosphere modulation caches (zero per-frame PMREM rebakes, zero extra lights)
  private readonly baseZenith = new THREE.Color(0x1b4e8f);
  private readonly baseHorizon = new THREE.Color(0xa6cbe3);
  private readonly baseFogColor = new THREE.Color(0xa6cbe3);
  private readonly cStormDayZenith = new THREE.Color(0x222d3a);
  private readonly cStormDayHorizon = new THREE.Color(0x4c5a68);
  private readonly cStormNightZenith = new THREE.Color(0x04070e);
  private readonly cStormNightHorizon = new THREE.Color(0x111822);
  private readonly cLightningFlash = new THREE.Color(0xdbeafe);
  private readonly scratchStormZenith = new THREE.Color();
  private readonly scratchStormHorizon = new THREE.Color();

  private basePrimaryIntensity = 1.8;
  private baseHemiIntensity = 0.6;
  private baseFogDensity = 0.0016;
  private baseStarOpacity = 0;
  private baseMoonOpacity = 0;
  private baseTurbidity = 3.0;
  private baseRayleigh = 2.0;
  private baseMieCoefficient = 0.004;
  private baseMieDirectionalG = 0.8;
  private baseCastShadow = true;

  private weatherOvercast = 0;
  private weatherFogMult = 1.0;
  private weatherLightning = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;

    // 1. Main Three.js physical atmospheric Sky
    this.sky = new Sky();
    this.sky.scale.setScalar(9000);
    this.sky.renderOrder = -4;
    this.initSkyDefaults(this.sky);
    this.scene.add(this.sky);

    // 2. Additive night-sky atmospheric dome
    const nightGeo = new THREE.SphereGeometry(4200, 32, 20);
    const nightMat = this.createNightDomeMaterial();
    this.nightDome = new THREE.Mesh(nightGeo, nightMat);
    this.nightDome.renderOrder = -3;
    this.nightDome.frustumCulled = false;
    this.scene.add(this.nightDome);

    // 3. Dedicated lightweight offscreen scene for cached PMREM cubemap baking
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileCubemapShader();

    this.pmremScene = new THREE.Scene();
    this.pmremSky = new Sky();
    this.pmremSky.scale.setScalar(1000);
    this.pmremSky.renderOrder = -2;
    this.initSkyDefaults(this.pmremSky);
    this.pmremScene.add(this.pmremSky);

    const pmremNightGeo = new THREE.SphereGeometry(850, 24, 16);
    const pmremNightMat = this.createNightDomeMaterial();
    this.pmremNightDome = new THREE.Mesh(pmremNightGeo, pmremNightMat);
    this.pmremNightDome.renderOrder = -1;
    this.pmremScene.add(this.pmremNightDome);

    // 4. Procedural twinkling starfield dome
    this.starField = this.createStarField(1600, 4000);
    this.scene.add(this.starField);

    // 5. Moon disc & lunar halo billboard
    const moonGeo = new THREE.PlaneGeometry(520, 520);
    const moonMat = new THREE.ShaderMaterial({
      vertexShader: MOON_VERTEX,
      fragmentShader: MOON_FRAGMENT,
      uniforms: {
        uOpacity: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.moonMesh = new THREE.Mesh(moonGeo, moonMat);
    this.moonMesh.renderOrder = -1;
    this.moonMesh.frustumCulled = false;
    this.scene.add(this.moonMesh);

    // 6. Scene lights synchronized with Sun/Moon + 1024px tight boat shadow frustum (4x faster on iGPU)
    this.primaryLight = new THREE.DirectionalLight(0xfff4e0, 2.4);
    this.primaryLight.position.set(35, 42, -28);
    this.primaryLight.castShadow = true;
    this.primaryLight.shadow.mapSize.set(1024, 1024);
    this.primaryLight.shadow.camera.near = 2;
    this.primaryLight.shadow.camera.far = 90;
    const shadowHalfExtent = 13;
    this.primaryLight.shadow.camera.left = -shadowHalfExtent;
    this.primaryLight.shadow.camera.right = shadowHalfExtent;
    this.primaryLight.shadow.camera.top = shadowHalfExtent;
    this.primaryLight.shadow.camera.bottom = -shadowHalfExtent;
    this.primaryLight.shadow.bias = -0.0005;
    this.primaryLight.shadow.normalBias = 0.045;
    this.scene.add(this.primaryLight);
    this.scene.add(this.primaryLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x8ec5ea, 0x0d2638, 0.75);
    this.scene.add(this.hemiLight);

    // 7. Horizon exponential fog tuned for the 2000m ocean grid
    this.fog = new THREE.FogExp2(0x9bc8e8, 0.0016);
    this.scene.fog = this.fog;

    this.applyTimeOfDay(this.timeOfDay, true);
  }

  private initSkyDefaults(targetSky: Sky): void {
    const u = targetSky.material.uniforms;
    u['turbidity'].value = 4.5;
    u['rayleigh'].value = 2.0;
    u['mieCoefficient'].value = 0.005;
    u['mieDirectionalG'].value = 0.82;
  }

  private createNightDomeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: NIGHT_GLOW_VERTEX,
      fragmentShader: NIGHT_GLOW_FRAGMENT,
      uniforms: {
        uZenithColor: { value: this.cNightZenith.clone() },
        uHorizonColor: { value: this.cNightHorizon.clone() },
        uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
        uNightFactor: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }

  private createStarField(
    count: number,
    radius: number,
  ): THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> {
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const colors = new Float32Array(count * 3);

    let seed = 20261216;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    const starPalette = [
      new THREE.Color(0xcad8ff),
      new THREE.Color(0xffffff),
      new THREE.Color(0xfff2d6),
      new THREE.Color(0xffd2a6),
    ];

    for (let i = 0; i < count; i++) {
      const u = rand();
      const v = rand();
      const theta = u * Math.PI * 2;
      const sinElev = 0.02 + v * 0.98;
      const cosElev = Math.sqrt(Math.max(0, 1 - sinElev * sinElev));

      positions[i * 3] = cosElev * Math.cos(theta) * radius;
      positions[i * 3 + 1] = sinElev * radius;
      positions[i * 3 + 2] = cosElev * Math.sin(theta) * radius;

      sizes[i] = 1.4 + Math.pow(rand(), 3.2) * 3.6;
      phases[i] = rand() * Math.PI * 2;

      const c = starPalette[Math.floor(rand() * starPalette.length)];
      const brightness = 0.55 + rand() * 0.45;
      colors[i * 3] = c.r * brightness;
      colors[i * 3 + 1] = c.g * brightness;
      colors[i * 3 + 2] = c.b * brightness;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.ShaderMaterial({
      vertexShader: STARS_VERTEX,
      fragmentShader: STARS_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.renderOrder = -2;
    points.frustumCulled = false;
    return points;
  }

  public setTimeOfDay(hours: number): void {
    const wrapped = ((hours % 24) + 24) % 24;
    this.timeOfDay = wrapped;
    this.applyTimeOfDay(wrapped, false);
  }

  public getTimeOfDay(): number {
    return this.timeOfDay;
  }

  private applySkyUniforms(
    targetSky: Sky,
    turbidity: number,
    rayleigh: number,
    mieCoefficient: number,
    mieDirectionalG: number,
  ): void {
    const u = targetSky.material.uniforms;
    u['sunPosition'].value.copy(this.skySunPosition);
    u['turbidity'].value = turbidity;
    u['rayleigh'].value = rayleigh;
    u['mieCoefficient'].value = mieCoefficient;
    u['mieDirectionalG'].value = mieDirectionalG;
  }

  /**
   * Re-bakes the Sky PMREM Environment CubeMap.
   * Called strictly on startup or when sun angle shifts past PMREM_MIN_ANGLE_DEG (never per-frame).
   */
  private rebuildEnvironmentMap(): void {
    const mainU = this.sky.material.uniforms;
    this.applySkyUniforms(
      this.pmremSky,
      mainU['turbidity'].value as number,
      mainU['rayleigh'].value as number,
      mainU['mieCoefficient'].value as number,
      mainU['mieDirectionalG'].value as number,
    );

    const pmremNightU = this.pmremNightDome.material.uniforms;
    pmremNightU.uNightFactor.value = this.lightingState.nightFactor;
    (pmremNightU.uMoonDir.value as THREE.Vector3).copy(this.moonDir);

    const nextTarget = this.pmremGenerator.fromScene(this.pmremScene, 0, 0.1, 2000, {
      size: SKY_PMREM_CUBE_SIZE,
    });

    this.pmremRenderTarget?.dispose();
    this.pmremRenderTarget = nextTarget;

    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity = THREE.MathUtils.lerp(0.55, 0.78, this.lightingState.dayFactor);
    this.lightingState.envMap = nextTarget.texture;
    this.lastBakedSunDir.copy(this.sunDir);
    this.hasBakedEnvMap = true;
  }

  private applyTimeOfDay(hours: number, forceEnvBake: boolean): void {
    const sunPhase = ((hours - 6) / 24) * Math.PI * 2;
    const maxElevationRad = THREE.MathUtils.degToRad(74);

    const sunY = Math.sin(sunPhase) * Math.sin(maxElevationRad);
    const sunX = Math.cos(sunPhase);
    const sunZ = -0.46 - 0.14 * Math.sin(sunPhase);
    this.sunDir.set(sunX, sunY, sunZ).normalize();

    const moonPhase = sunPhase + Math.PI;
    const moonY = Math.sin(moonPhase) * Math.sin(THREE.MathUtils.degToRad(62));
    const moonX = Math.cos(moonPhase) * 0.92;
    const moonZ = -0.48 - 0.12 * Math.sin(moonPhase);
    this.moonDir.set(moonX, moonY, moonZ).normalize();

    const sunElev = this.sunDir.y;
    const isAfternoon = hours >= 12;

    const dayFactor = THREE.MathUtils.smoothstep(sunElev, -0.08, 0.22);
    const noonFactor = THREE.MathUtils.smoothstep(sunElev, 0.12, 0.65);
    const twilightFactor = Math.exp(-Math.pow((sunElev - 0.02) / 0.13, 2));
    const nightFactor = 1.0 - THREE.MathUtils.smoothstep(sunElev, -0.14, 0.08);

    // Preetham Sky shader expects sunPosition scaled by ~450000
    // Tuned for rich tropical blue daytime sky (avoiding whiteout) and controlled twilight glow
    this.skySunPosition.copy(this.sunDir).multiplyScalar(450000);
    const turbidity = THREE.MathUtils.lerp(2.1, 6.2, twilightFactor);
    const rayleigh = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(0.55, 2.55, dayFactor),
      3.1,
      twilightFactor,
    );
    const mieCoefficient = THREE.MathUtils.lerp(0.0022, 0.0068, twilightFactor);
    const mieDirectionalG = THREE.MathUtils.lerp(0.76, 0.84, twilightFactor);

    this.baseTurbidity = turbidity;
    this.baseRayleigh = rayleigh;
    this.baseMieCoefficient = mieCoefficient;
    this.baseMieDirectionalG = mieDirectionalG;
    this.applySkyUniforms(this.sky, turbidity, rayleigh, mieCoefficient, mieDirectionalG);

    const twilightZenith = isAfternoon ? this.cDuskZenith : this.cDawnZenith;
    const twilightHorizon = isAfternoon ? this.cDuskHorizon : this.cDawnHorizon;

    const zenith = this.lightingState.skyZenithColor;
    const horizon = this.lightingState.skyHorizonColor;

    zenith.copy(this.cNightZenith).lerp(twilightZenith, Math.max(twilightFactor, dayFactor * 0.5));
    zenith.lerp(this.cNoonZenith, noonFactor);

    horizon.copy(this.cNightHorizon).lerp(twilightHorizon, Math.max(twilightFactor, dayFactor * 0.4));
    horizon.lerp(this.cNoonHorizon, noonFactor);

    const useSun = sunElev > -0.05;
    if (useSun) {
      this.lightingState.primaryLightDirection.copy(this.sunDir);
      const sunTint = isAfternoon ? this.cSunDusk : this.cSunDawn;
      this.lightingState.primaryLightColor.copy(sunTint).lerp(this.cSunNoon, noonFactor);
      this.lightingState.primaryLightIntensity =
        THREE.MathUtils.smoothstep(sunElev, -0.05, 0.16) * (1.55 + 1.25 * noonFactor);
    } else {
      this.lightingState.primaryLightDirection.copy(this.moonDir);
      this.lightingState.primaryLightColor.copy(this.cMoonLight);
      const moonAboveHorizon = THREE.MathUtils.smoothstep(this.moonDir.y, -0.02, 0.25);
      this.lightingState.primaryLightIntensity = 0.28 + 0.48 * moonAboveHorizon;
    }

    this.basePrimaryIntensity = this.lightingState.primaryLightIntensity;
    this.baseHemiIntensity = THREE.MathUtils.lerp(0.24, 0.62, dayFactor);
    this.baseCastShadow = useSun && sunElev > 0.05;

    this.baseZenith.copy(zenith);
    this.baseHorizon.copy(horizon);
    this.baseFogColor.copy(horizon).lerp(zenith, 0.14 * twilightFactor);
    this.baseFogDensity = THREE.MathUtils.lerp(0.00215, 0.00155, noonFactor);

    this.primaryLight.target.position.copy(this.shadowFocus);
    this.primaryLight.position
      .copy(this.shadowFocus)
      .addScaledVector(this.lightingState.primaryLightDirection, 45);
    this.primaryLight.color.copy(this.lightingState.primaryLightColor);
    this.hemiLight.groundColor.copy(this.cGroundNight).lerp(this.cGroundDay, dayFactor);

    this.lightingState.dayFactor = dayFactor;
    this.lightingState.nightFactor = nightFactor;

    this.nightDome.material.uniforms.uNightFactor.value = nightFactor;
    (this.nightDome.material.uniforms.uMoonDir.value as THREE.Vector3).copy(this.moonDir);

    this.baseStarOpacity = Math.pow(nightFactor, 1.35);
    this.baseMoonOpacity = nightFactor * THREE.MathUtils.smoothstep(this.moonDir.y, -0.04, 0.12);

    this.applyWeatherAtmosphere();

    // Only bake PMREM when sun moved >= 1.5 degrees (or on first init)
    if (
      forceEnvBake ||
      !this.hasBakedEnvMap ||
      this.sunDir.dot(this.lastBakedSunDir) < PMREM_DOT_THRESHOLD
    ) {
      this.rebuildEnvironmentMap();
    }
  }

  /** Modulates sky overcast, fog thickness, and lightning flashes from WeatherSystem (0 extra lights). */
  public setWeatherModifiers(overcast: number, fogMult: number, lightningFlash: number): void {
    this.weatherOvercast = THREE.MathUtils.clamp(overcast, 0, 1);
    this.weatherFogMult = Math.max(0.5, fogMult);
    this.weatherLightning = THREE.MathUtils.clamp(lightningFlash, 0, 1);
    this.applyWeatherAtmosphere();
  }

  private applyWeatherAtmosphere(): void {
    const ov = this.weatherOvercast;
    const flash = this.weatherLightning;
    const dayFactor = this.lightingState.dayFactor;

    // 1. Blend Zenith, Horizon & Fog toward brooding marine storm slate-grey
    this.scratchStormZenith
      .copy(this.cStormNightZenith)
      .lerp(this.cStormDayZenith, dayFactor);
    this.scratchStormHorizon
      .copy(this.cStormNightHorizon)
      .lerp(this.cStormDayHorizon, dayFactor);

    const zenith = this.lightingState.skyZenithColor;
    const horizon = this.lightingState.skyHorizonColor;
    zenith.copy(this.baseZenith).lerp(this.scratchStormZenith, ov * 0.88);
    horizon.copy(this.baseHorizon).lerp(this.scratchStormHorizon, ov * 0.88);
    this.lightingState.fogColor.copy(this.baseFogColor).lerp(this.scratchStormHorizon, ov * 0.88);

    // 2. Lightning flash dramatically illuminates storm sky, fog & ocean reflections (silhouetting boat!)
    if (flash > 0.005) {
      zenith.lerp(this.cLightningFlash, Math.min(0.92, flash * 0.72));
      horizon.lerp(this.cLightningFlash, Math.min(0.96, flash * 0.88));
      this.lightingState.fogColor.lerp(this.cLightningFlash, Math.min(0.92, flash * 0.82));
    }

    // 3. Modulate primary sunlight/moonlight, HemisphereLight & FogExp2 density
    const sunDim = 1.0 - ov * 0.66;
    this.lightingState.primaryLightIntensity = this.basePrimaryIntensity * sunDim + flash * 1.45;
    this.primaryLight.intensity = this.lightingState.primaryLightIntensity;
    this.primaryLight.castShadow = this.baseCastShadow && ov < 0.78;

    this.hemiLight.color.copy(horizon).lerp(zenith, 0.45);
    this.hemiLight.intensity =
      this.baseHemiIntensity * (1.0 - ov * 0.25) + flash * 3.8;
    this.scene.environmentIntensity =
      THREE.MathUtils.lerp(0.55, 0.78, dayFactor) * (1.0 - ov * 0.45) + flash * 0.85;

    this.lightingState.fogDensity = this.baseFogDensity * this.weatherFogMult;
    this.fog.color.copy(this.lightingState.fogColor);
    this.fog.density = this.lightingState.fogDensity;

    // 4. Mute Preetham sky blue into hazy overcast grey during rain/storm
    const skyTurbidity = THREE.MathUtils.lerp(this.baseTurbidity, 14.0, ov);
    const skyRayleigh = THREE.MathUtils.lerp(this.baseRayleigh, 0.28, ov);
    const skyMie = THREE.MathUtils.lerp(this.baseMieCoefficient, 0.025, ov);
    this.applySkyUniforms(this.sky, skyTurbidity, skyRayleigh, skyMie, this.baseMieDirectionalG);

    // 5. Obscure stars & moon behind storm cloud cover
    const cloudCoverCut = 1.0 - ov * 0.88;
    const starOpacity = this.baseStarOpacity * cloudCoverCut;
    this.starField.material.uniforms.uOpacity.value = starOpacity;
    this.starField.visible = starOpacity > 0.005;

    const moonVisibility = this.baseMoonOpacity * cloudCoverCut;
    this.moonMesh.material.uniforms.uOpacity.value = moonVisibility;
    this.moonMesh.visible = moonVisibility > 0.005;
  }

  public update(elapsedSeconds: number, camera: THREE.Camera): void {
    this.sky.position.copy(camera.position);
    this.nightDome.position.copy(camera.position);
    this.starField.position.copy(camera.position);

    this.starField.material.uniforms.uTime.value = elapsedSeconds;

    if (this.moonMesh.visible) {
      this.moonMesh.position
        .copy(camera.position)
        .addScaledVector(this.moonDir, 3600);
      this.moonMesh.lookAt(camera.position);
    }
  }

  public onResize(pixelRatio: number): void {
    this.starField.material.uniforms.uPixelRatio.value = Math.min(pixelRatio, 2);
  }

  public setShadowFocus(x: number, y: number, z: number): void {
    this.shadowFocus.set(x, y, z);
    this.primaryLight.target.position.copy(this.shadowFocus);
    this.primaryLight.position
      .copy(this.shadowFocus)
      .addScaledVector(this.lightingState.primaryLightDirection, 45);
  }

  public dispose(): void {
    this.scene.remove(this.sky, this.nightDome, this.starField, this.moonMesh);
    this.scene.remove(this.primaryLight, this.primaryLight.target, this.hemiLight);
    this.scene.environment = null;

    this.pmremRenderTarget?.dispose();
    this.pmremRenderTarget = null;
    this.pmremGenerator.dispose();

    this.pmremSky.geometry.dispose();
    this.pmremSky.material.dispose();
    this.pmremNightDome.geometry.dispose();
    this.pmremNightDome.material.dispose();

    this.sky.geometry.dispose();
    this.sky.material.dispose();

    this.nightDome.geometry.dispose();
    this.nightDome.material.dispose();

    this.starField.geometry.dispose();
    this.starField.material.dispose();

    this.moonMesh.geometry.dispose();
    this.moonMesh.material.dispose();
  }
}
