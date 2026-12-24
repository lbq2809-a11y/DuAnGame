import * as THREE from 'three';
import type { FishingLightTelemetry } from '../../types/environment';
import type { BoatVisualRig } from '../entities/BoatModel';

const WARMUP_DURATION_SEC = 1.25;
const COOLDOWN_DURATION_SEC = 0.35;

/** Effective underwater attraction radius used by Step 3B fish schooling AI */
export const FISHING_LIGHT_ATTRACTION_RADIUS = 45.0;
/** Visual ocean-shader glow falloff radius (meters) */
export const FISHING_LIGHT_OCEAN_RADIUS = 58.0;

/**
 * Generates a single soft radial halo CanvasTexture shared by all 8 fishing lamp glow sprites.
 */
function createLampHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const cx = size * 0.5;
    const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
    // Crisp bright filament core with tighter halo rim so each of the 8 bulbs stays distinct
    grad.addColorStop(0.0, 'rgba(255, 254, 245, 1.0)');
    grad.addColorStop(0.14, 'rgba(255, 246, 206, 0.85)');
    grad.addColorStop(0.32, 'rgba(255, 224, 142, 0.28)');
    grad.addColorStop(0.58, 'rgba(170, 232, 220, 0.06)');
    grad.addColorStop(1.0, 'rgba(120, 200, 210, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Computes smooth night-darkness factor for automatic cabin interior lighting
 * (active when hour < 5.5 or hour > 18.5, with smooth twilight fades).
 */
function computeCabinNightFactor(timeOfDayHours: number): number {
  const h = ((timeOfDayHours % 24) + 24) % 24;
  if (h >= 18.0) {
    return THREE.MathUtils.smoothstep(h, 18.0, 19.0);
  }
  if (h <= 6.0) {
    return 1.0 - THREE.MathUtils.smoothstep(h, 5.0, 6.0);
  }
  return 0.0;
}

/**
 * High-pressure metal-halide night fishing light rig + automatic night cabin lighting.
 * Designed strictly within the 55-60 FPS iGPU budget (3 non-shadow PointLights + 1 shared halo texture).
 * Exposes `isOn`, `power` (0..1), `effectiveRadius`, and `worldPosition` directly for Step 3B fish AI.
 */
export class FishingLightSystem {
  private readonly boat: BoatVisualRig;
  private readonly rigGroup: THREE.Group;

  // 2 dynamic non-shadow deck/side fishing lights (port & starboard lamp racks)
  private readonly portDeckLight: THREE.PointLight;
  private readonly starboardDeckLight: THREE.PointLight;
  // 1 subtle warm amber interior wheelhouse light (auto-on at dusk/night)
  private readonly cabinInteriorLight: THREE.PointLight;

  // Shared glow halo sprites attached right on the 8 high-pressure bulbs
  private readonly haloTexture: THREE.CanvasTexture;
  private readonly haloMaterial: THREE.SpriteMaterial;
  private readonly haloSprites: THREE.Sprite[] = [];

  // Reusable colors (zero per-frame GC)
  private readonly colorStrikeBlueWhite = new THREE.Color(0xdbeeff);
  private readonly colorWarmMetalHalide = new THREE.Color(0xfff1c4);
  private readonly colorHighOutputCyanWhite = new THREE.Color(0xdcf6ff);
  private readonly colorTargetLamp = new THREE.Color(0xfff1c4);
  private readonly colorCurrentLamp = new THREE.Color(0xfff1c4);
  private readonly colorCabinAmber = new THREE.Color(0xd48332);
  private readonly localLampCenter = new THREE.Vector3(0, 3.6, -0.25);

  public isOn = false;
  public power = 0; // Effective illumination 0..1 including warm-up strike flicker
  public effectiveRadius = FISHING_LIGHT_ATTRACTION_RADIUS;
  public oceanRadius = FISHING_LIGHT_OCEAN_RADIUS;
  public readonly worldPosition = new THREE.Vector3(0, 3.6, 0);

  private intensityMult = 1.0;
  private coolColorBlend = 0.0;

  private warmupTimer = 0;
  private baseWarmupLevel = 0;

  constructor(boat: BoatVisualRig) {
    this.boat = boat;

    this.rigGroup = new THREE.Group();
    this.rigGroup.name = 'fishing_light_rig';
    this.boat.root.add(this.rigGroup);

    // Compute average local center of the 8 high-pressure lamp bulbs (fallback if GLB has none)
    const bulbs = boat.mounts.lightEmissiveMeshes;
    if (bulbs.length > 0) {
      this.localLampCenter.set(0, 0, 0);
      for (const b of bulbs) {
        this.localLampCenter.add(b.position);
      }
      this.localLampCenter.divideScalar(bulbs.length);
    }

    // 1. 2 non-shadow PointLights flanking the port & starboard lamp booms to illuminate deck, net & cabin
    this.portDeckLight = new THREE.PointLight(0xfff2c9, 0, 38, 1.55);
    this.portDeckLight.position.set(-2.9, this.localLampCenter.y - 0.15, -0.25);
    this.portDeckLight.castShadow = false;
    this.rigGroup.add(this.portDeckLight);

    this.starboardDeckLight = new THREE.PointLight(0xfff2c9, 0, 38, 1.55);
    this.starboardDeckLight.position.set(2.9, this.localLampCenter.y - 0.15, -0.25);
    this.starboardDeckLight.castShadow = false;
    this.rigGroup.add(this.starboardDeckLight);

    // 2. Warm interior wheelhouse light attached at mounts.cabinInterior (auto-enabled at night)
    this.cabinInteriorLight = new THREE.PointLight(0xffb454, 0, 9.5, 1.7);
    this.cabinInteriorLight.position.copy(boat.mounts.cabinInterior.position);
    this.cabinInteriorLight.castShadow = false;
    this.rigGroup.add(this.cabinInteriorLight);

    // 3. Shared radial-gradient additive halo sprites mounted at each of the 8 high-pressure bulbs
    this.haloTexture = createLampHaloTexture();
    this.haloMaterial = new THREE.SpriteMaterial({
      map: this.haloTexture,
      color: 0xfff5d4,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    for (const bulb of bulbs) {
      const sprite = new THREE.Sprite(this.haloMaterial);
      sprite.position.copy(bulb.position);
      sprite.scale.set(0.01, 0.01, 1);
      sprite.visible = false;
      sprite.renderOrder = 4;
      this.rigGroup.add(sprite);
      this.haloSprites.push(sprite);
    }
  }

  /** Applies High-Pressure Fishing Light upgrades (radius, brightness & cool-white metal-halide tint at Lv3-4). */
  public applyLightUpgrade(
    oceanRadius: number,
    fishPullRadius: number,
    intensityMult: number,
    coolColorBlend: number,
  ): void {
    this.oceanRadius = oceanRadius;
    this.effectiveRadius = fishPullRadius;
    this.intensityMult = intensityMult;
    this.coolColorBlend = THREE.MathUtils.clamp(coolColorBlend, 0, 1);
  }

  /** Re-aligns existing halo sprites & deck lights whenever BoatVisualRig switches between Tier 1 & Tier 2 hulls (0 new PointLights). */
  public syncToBoatMounts(): void {
    const bulbs = this.boat.mounts.lightEmissiveMeshes;
    if (bulbs.length > 0) {
      this.localLampCenter.set(0, 0, 0);
      for (const b of bulbs) {
        this.localLampCenter.add(b.position);
      }
      this.localLampCenter.divideScalar(bulbs.length);
    }

    const beamX = this.boat.getShipTier() === 2 ? 3.55 : 2.9;
    this.portDeckLight.position.set(-beamX, this.localLampCenter.y - 0.15, this.localLampCenter.z);
    this.starboardDeckLight.position.set(beamX, this.localLampCenter.y - 0.15, this.localLampCenter.z);
    this.cabinInteriorLight.position.copy(this.boat.mounts.cabinInterior.position);

    for (let i = 0; i < this.haloSprites.length && i < bulbs.length; i++) {
      this.haloSprites[i].position.copy(bulbs[i].position);
    }
  }

  public setEnabled(enabled: boolean): void {
    if (this.isOn === enabled) return;
    this.isOn = enabled;
    if (enabled) {
      this.warmupTimer = 0;
    }
  }

  public toggle(): void {
    this.setEnabled(!this.isOn);
  }

  public getTelemetry(): FishingLightTelemetry {
    return {
      isOn: this.isOn,
      power: this.power,
      effectiveRadius: this.effectiveRadius,
    };
  }

  /**
   * Advances metal-halide warm-up/cool-down, drives bulb emissives, halo sprites, deck PointLights,
   * and automatic night wheelhouse lighting.
   */
  public update(dt: number, elapsedSeconds: number, timeOfDayHours: number): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);

    // 1. Metal-halide ignition strike flicker + smooth ~1.25s warm-up curve
    if (this.isOn) {
      this.warmupTimer = Math.min(this.warmupTimer + clampedDt, WARMUP_DURATION_SEC);
      const t = this.warmupTimer / WARMUP_DURATION_SEC;

      if (t < 0.24) {
        // Brief high-voltage ballast ignition flash & subtle arc stutter
        const strikeWave = Math.sin(elapsedSeconds * 58.0) * 0.5 + 0.5;
        const strikePulse = t < 0.07 ? 0.55 : 0.18 + 0.34 * strikeWave;
        this.baseWarmupLevel = Math.max(this.baseWarmupLevel * 0.85, strikePulse);
      } else {
        // Smooth thermal ramp up to 100% metal-halide radiance
        const rampT = (t - 0.24) / 0.76;
        const eased = 1 - Math.pow(1 - rampT, 2.4);
        this.baseWarmupLevel = 0.22 + 0.78 * eased;
      }

      // Subtle living electrical hum shimmer (~1.5%)
      const hum = 0.985 + 0.015 * Math.sin(elapsedSeconds * 13.0);
      this.power = THREE.MathUtils.clamp(this.baseWarmupLevel * hum, 0, 1);

      // Color shifts from cool arc-ignition blue-white -> upgraded metal-halide white-gold / crisp cyan-white
      this.colorTargetLamp
        .copy(this.colorWarmMetalHalide)
        .lerp(this.colorHighOutputCyanWhite, this.coolColorBlend);
      const tempBlend = THREE.MathUtils.smoothstep(t, 0.12, 0.85);
      this.colorCurrentLamp.copy(this.colorStrikeBlueWhite).lerp(this.colorTargetLamp, tempBlend);
    } else {
      this.baseWarmupLevel = Math.max(0, this.baseWarmupLevel - clampedDt / COOLDOWN_DURATION_SEC);
      this.power = this.baseWarmupLevel * this.baseWarmupLevel;
      this.colorCurrentLamp
        .copy(this.colorWarmMetalHalide)
        .lerp(this.colorHighOutputCyanWhite, this.coolColorBlend);
    }

    // 2. Update world-space center of lamp array (for OceanSystem shader & Step 3B fish attraction)
    this.worldPosition.copy(this.localLampCenter).applyMatrix4(this.boat.root.matrixWorld);

    // 3. Drive the 8 high-pressure bulb emissive materials & glow halo sprites
    const bulbs = this.boat.mounts.lightEmissiveMeshes;
    const emissiveStrength = 0.08 + this.power * 6.2 * this.intensityMult;
    for (let i = 0; i < bulbs.length; i++) {
      const mat = bulbs[i].material;
      mat.emissive.copy(this.colorCurrentLamp);
      mat.emissiveIntensity = emissiveStrength;
    }

    const showHalos = this.power > 0.015;
    // Compact ~55% halo size scaled gently with lamp upgrade tier
    const haloScale = (0.42 + this.power * 0.96) * (0.92 + 0.14 * this.intensityMult);
    this.haloMaterial.color.copy(this.colorCurrentLamp);
    this.haloMaterial.opacity = Math.min(0.92, this.power * 0.86 * this.intensityMult);
    for (let i = 0; i < this.haloSprites.length; i++) {
      const s = this.haloSprites[i];
      s.visible = showHalos;
      if (showHalos) {
        s.scale.set(haloScale, haloScale, 1);
      }
    }

    // 4. Drive 2 port/starboard non-shadow deck PointLights (stronger contrast at night)
    const nightFactor = computeCabinNightFactor(timeOfDayHours);
    const deckLightIntensity = this.power * THREE.MathUtils.lerp(18, 42, nightFactor) * this.intensityMult;
    this.portDeckLight.color.copy(this.colorCurrentLamp);
    this.portDeckLight.intensity = deckLightIntensity;
    this.starboardDeckLight.color.copy(this.colorCurrentLamp);
    this.starboardDeckLight.intensity = deckLightIntensity;

    // 5. Automatic cozy warm interior wheelhouse light when dark (hour < 5.5 or hour > 18.5)
    this.cabinInteriorLight.intensity = nightFactor * 7.5;
    const glassMesh = this.boat.mounts.cabinGlassMesh;
    if (glassMesh) {
      glassMesh.material.emissive.copy(this.colorCabinAmber);
      glassMesh.material.emissiveIntensity = nightFactor * 0.58;
    }
  }

  public dispose(): void {
    this.boat.root.remove(this.rigGroup);
    this.haloMaterial.dispose();
    this.haloTexture.dispose();
    this.haloSprites.length = 0;
  }
}
