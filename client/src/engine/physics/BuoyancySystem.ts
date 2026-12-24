import * as THREE from 'three';
import type { BoatBuoyancyTelemetry } from '../../types/environment';
import type { BoatBuoyancyMounts, BoatVisualRig } from '../entities/BoatModel';
import { GRAVITY, getWaveHeightAndNormal } from '../utils/WaveMath';

export interface BuoyancyHorizontalPose {
  /** World X position (controlled externally by BoatController) */
  x: number;
  /** World Z position (controlled externally by BoatController) */
  z: number;
  /** Heading yaw in radians around +Y (0 = bow facing -Z) */
  yaw: number;
  /** Optional dynamic bow-trim pitch torque (N·m) from forward propulsion */
  extraPitchTorque?: number;
  /** Optional dynamic turning heel roll torque (N·m) from rudder turns at speed */
  extraRollTorque?: number;
}

export interface BuoyancyState {
  y: number;
  vy: number;
  pitch: number;
  roll: number;
  pitchVel: number;
  rollVel: number;
}

interface ProbeDefinition {
  key: keyof BoatBuoyancyMounts;
  localPos: THREE.Vector3;
  /** Symmetrical hull volume share (sums to 1.0, sum(weight * lz) == 0, sum(weight * lx) == 0) */
  weight: number;
  submerged: boolean;
}

const FIXED_SUBSTEP = 1 / 120;
const MAX_FRAME_DT = 0.05;
const WAVE_VEL_TIME_EPS = 0.025; // Finite-difference step for local wave vertical velocity

// Calibrated physical constants for a heavy ~38-ton, 16m Vietnamese wooden purse-seiner
const VESSEL_MASS_KG = 38_000;
const VESSEL_WEIGHT_N = VESSEL_MASS_KG * GRAVITY;

// Calm-water static equilibrium draft: on flat water (waveHeight = 0), y settles cleanly at 0.0m
// (red antifouling tucked neatly beneath the sea surface, deck dry).
const EQUILIBRIUM_DRAFT = 0.84;
// Generous safety cap so storm waves (2.0x) never choke progressive reserve buoyancy lift
const MAX_EFFECTIVE_SUBMERSION = 5.5;

// Linear buoyancy stiffness k1 (exact static balance at EQUILIBRIUM_DRAFT)
const LINEAR_BUOYANCY_K1 = VESSEL_WEIGHT_N / EQUILIBRIUM_DRAFT;
// Nonlinear progressive reserve buoyancy k2 (kicks in above normal waterline — flared hull & enclosed deck)
// Force per unit weight: k1 * s + k2 * max(0, s - EQUILIBRIUM_DRAFT)^2
const RESERVE_BUOYANCY_K2 = LINEAR_BUOYANCY_K1 * 2.35;

// Vertical hydrodynamic drag acting on RELATIVE velocity (pointVy - waveVy):
// heavily damps bounce while letting rising storm swells lift the hull cleanly onto crests
const TOTAL_VERTICAL_DAMPING = 160_000;

// Effective rotational inertias (including hydrodynamic added water mass)
// Pitch responds briskly enough to climb 2.0 storm crests; roll keeps heavy ~3.4s wooden boat sway
const INERTIA_PITCH = 1_220_000;
const INERTIA_ROLL = 365_000;

// Metacentric righting stiffness (keeps vessel upright in heavy beam seas)
const METACENTRIC_PITCH_K = 1_150_000;
const METACENTRIC_ROLL_K = 285_000;

// Dedicated hydrodynamic angular damping (separate for pitch & roll)
const ANGULAR_DAMPING_PITCH = 980_000;
const ANGULAR_DAMPING_ROLL = 320_000;

// Safety tilt clamps so extreme waves (intensity 2.0) never capsize the boat 180 deg
const MAX_PITCH_RAD = THREE.MathUtils.degToRad(22);
const MAX_ROLL_RAD = THREE.MathUtils.degToRad(28);

// Exact symmetric bow/stern & port/starboard volume shares:
//   bow half (0.115 + 0.125*2 = 0.365) == stern half (0.115 + 0.125*2 = 0.365)
//   midships (0.135*2 = 0.270), total = 1.000, sum(w * lz) = 0, sum(w * lx) = 0
const PROBE_WEIGHTS: Record<keyof BoatBuoyancyMounts, number> = {
  bow: 0.115,
  bowPort: 0.125,
  bowStarboard: 0.125,
  port: 0.135,
  starboard: 0.135,
  sternPort: 0.125,
  sternStarboard: 0.125,
  stern: 0.115,
};

const COLOR_SUBMERGED = new THREE.Color(0x2563eb); // Blue: submerged under wave
const COLOR_EMERGED = new THREE.Color(0x22c55e); // Green: above wave surface

/**
 * Multi-point inertial Archimedes buoyancy & hydrodynamic damping solver.
 * Features progressive quadratic reserve buoyancy and relative-to-wave vertical damping
 * so the hull floats accurately at y ≈ 0 in calm seas (0.2x) AND rides cleanly over storm crests (2.0x).
 */
export class BuoyancySystem {
  private readonly boat: BoatVisualRig;
  private readonly probes: ProbeDefinition[];

  public readonly state: BuoyancyState = {
    y: 0,
    vy: 0,
    pitch: 0,
    roll: 0,
    pitchVel: 0,
    rollVel: 0,
  };

  private readonly stepEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly stepQuat = new THREE.Quaternion();
  private readonly worldOffset = new THREE.Vector3();

  private readonly debugGroup: THREE.Group;
  private readonly debugSphereGeo: THREE.SphereGeometry;
  private readonly debugProbeMeshes: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>[] = [];
  private showDebugProbes = false;
  /** Anti-roll & anti-pitch storm stabilization factor [0..0.52] from Reinforced Hull upgrade */
  private stormStabilizer = 0;
  /** Tier 2 Steel Offshore Trawler heavy-hull roll reduction (0 for Tier 1, 0.45 for Tier 2) */
  private steelHullRollReduction = 0;

  constructor(boat: BoatVisualRig) {
    this.boat = boat;
    this.boat.root.rotation.order = 'YXZ';

    const bp = boat.mounts.buoyancyPoints;
    const keys: (keyof BoatBuoyancyMounts)[] = [
      'bow',
      'stern',
      'port',
      'starboard',
      'bowPort',
      'bowStarboard',
      'sternPort',
      'sternStarboard',
    ];

    this.probes = keys.map((key) => ({
      key,
      localPos: bp[key].position.clone(),
      weight: PROBE_WEIGHTS[key],
      submerged: true,
    }));

    this.debugGroup = new THREE.Group();
    this.debugGroup.name = 'buoyancy_debug_probes';
    this.debugGroup.visible = false;

    this.debugSphereGeo = new THREE.SphereGeometry(0.24, 10, 8);
    for (const probe of this.probes) {
      const mat = new THREE.MeshStandardMaterial({
        color: COLOR_SUBMERGED.clone(),
        emissive: COLOR_SUBMERGED.clone(),
        emissiveIntensity: 0.85,
        roughness: 0.3,
        metalness: 0.0,
      });
      const mesh = new THREE.Mesh(this.debugSphereGeo, mat);
      mesh.position.copy(probe.localPos);
      mesh.renderOrder = 5;
      this.debugGroup.add(mesh);
      this.debugProbeMeshes.push(mesh);
    }

    this.boat.root.add(this.debugGroup);
  }

  public setShowDebugProbes(visible: boolean): void {
    this.showDebugProbes = visible;
    this.debugGroup.visible = visible;
  }

  /** Sets Reinforced Hull storm stabilization [0..0.52] to reduce deck roll/pitch in rough seas. */
  public setStormStabilizer(factor: number): void {
    this.stormStabilizer = THREE.MathUtils.clamp(factor, 0, 0.6);
  }

  /** Applies Tier 2 Steel Offshore Trawler heavy-hull stability (-45% lateral roll/wallowing). */
  public setSteelHullRollReduction(reduction: number): void {
    this.steelHullRollReduction = THREE.MathUtils.clamp(reduction, 0, 0.6);
  }

  /** Applies an instantaneous rotational shudder impulse (rad/s) when hull strikes buoys or docks. */
  public applyImpactImpulse(pitchVelDelta: number, rollVelDelta: number): void {
    this.state.pitchVel = THREE.MathUtils.clamp(this.state.pitchVel + pitchVelDelta, -0.8, 0.8);
    this.state.rollVel = THREE.MathUtils.clamp(this.state.rollVel + rollVelDelta, -1.0, 1.0);
  }

  public getTelemetry(): BoatBuoyancyTelemetry {
    return {
      heave: this.state.y,
      pitchDeg: THREE.MathUtils.radToDeg(this.state.pitch),
      rollDeg: THREE.MathUtils.radToDeg(this.state.roll),
    };
  }

  public update(
    dt: number,
    elapsedSeconds: number,
    waveIntensity: number,
    pose: BuoyancyHorizontalPose,
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), MAX_FRAME_DT);
    if (clampedDt <= 0) return;

    const subSteps = Math.max(1, Math.ceil(clampedDt / FIXED_SUBSTEP));
    const h = clampedDt / subSteps;
    const startTime = elapsedSeconds - clampedDt;

    for (let s = 0; s < subSteps; s++) {
      const simTime = startTime + (s + 1) * h;
      this.integrateSubStep(h, simTime, waveIntensity, pose);
    }

    this.boat.root.position.set(pose.x, this.state.y, pose.z);
    this.boat.root.rotation.order = 'YXZ';
    this.boat.root.rotation.set(this.state.pitch, pose.yaw, this.state.roll);

    if (this.showDebugProbes) {
      for (let i = 0; i < this.probes.length; i++) {
        const mat = this.debugProbeMeshes[i].material;
        const targetColor = this.probes[i].submerged ? COLOR_SUBMERGED : COLOR_EMERGED;
        mat.color.copy(targetColor);
        mat.emissive.copy(targetColor);
      }
    }
  }

  private integrateSubStep(
    h: number,
    time: number,
    waveIntensity: number,
    pose: BuoyancyHorizontalPose,
  ): void {
    const st = this.state;

    this.stepEuler.set(st.pitch, pose.yaw, st.roll, 'YXZ');
    this.stepQuat.setFromEuler(this.stepEuler);

    let totalFy = 0;
    let tauX = 0; // Pitch torque around local +X (-lz * Fy => bow wave lifts bow up, pitch > 0)
    let tauZ = 0; // Roll torque around local +Z (+lx * Fy => starboard wave lifts starboard up, roll > 0)

    for (let i = 0; i < this.probes.length; i++) {
      const probe = this.probes[i];
      const lx = probe.localPos.x;
      const lz = probe.localPos.z;

      this.worldOffset.copy(probe.localPos).applyQuaternion(this.stepQuat);
      const wx = pose.x + this.worldOffset.x;
      const wy = st.y + this.worldOffset.y;
      const wz = pose.z + this.worldOffset.z;

      const waveNow = getWaveHeightAndNormal(wx, wz, time, waveIntensity);
      const waterlineSubmersion = waveNow.height - wy;
      probe.submerged = waterlineSubmersion > 0;

      const effectiveSubmersion = THREE.MathUtils.clamp(
        waterlineSubmersion + EQUILIBRIUM_DRAFT,
        0,
        MAX_EFFECTIVE_SUBMERSION,
      );

      if (effectiveSubmersion > 0) {
        // Local wave vertical rise/fall velocity via small forward finite difference
        const waveAhead = getWaveHeightAndNormal(
          wx,
          wz,
          time + WAVE_VEL_TIME_EPS,
          waveIntensity,
        );
        const waveVy = (waveAhead.height - waveNow.height) / WAVE_VEL_TIME_EPS;

        // Relative vertical velocity of probe vs rising/falling water surface
        const pointVy = st.vy - lz * st.pitchVel + lx * st.rollVel;
        const relativeVy = pointVy - waveVy;

        // Progressive Reserve Buoyancy:
        //   - Linear below/at normal waterline (exact calm-sea balance at y = 0)
        //   - Strong quadratic reserve lift above normal waterline (flared topsides & sealed deck)
        const reserveExtra = Math.max(0, effectiveSubmersion - EQUILIBRIUM_DRAFT);
        const buoyantLift =
          probe.weight *
          (LINEAR_BUOYANCY_K1 * effectiveSubmersion +
            RESERVE_BUOYANCY_K2 * reserveExtra * reserveExtra);

        // Relative hydrodynamic damping (prevents bounce without dragging the boat under rising crests)
        const submersionRatio = Math.min(1.5, effectiveSubmersion / EQUILIBRIUM_DRAFT);
        const waterDrag = -probe.weight * TOTAL_VERTICAL_DAMPING * submersionRatio * relativeVy;

        // Water can pull down gently through suction/drag only moderately; keep buoyancy dominant
        const pointFy = buoyantLift + waterDrag;
        totalFy += pointFy;

        tauX += -lz * pointFy;
        tauZ += lx * pointFy;
      }
    }

    // Reinforced Hull Lv3+ storm stabilization + Tier 2 Steel Ship heavy-hull -45% roll reduction
    const roughSeaBlend = THREE.MathUtils.smoothstep(waveIntensity, 1.0, 1.65);
    const stabActive = this.stormStabilizer * (0.28 + 0.72 * roughSeaBlend);
    const pitchWaveScale = 1.0 - stabActive * 0.55 - this.steelHullRollReduction * 0.25;
    const rollWaveScale = (1.0 - stabActive * 0.6) * (1.0 - this.steelHullRollReduction);
    const pitchRightingBoost = 1.0 + stabActive * 0.8 + this.steelHullRollReduction * 0.4;
    const rollRightingBoost = 1.0 + stabActive * 0.85 + this.steelHullRollReduction * 0.95;
    const pitchDampingBoost = 1.0 + stabActive * 0.85 + this.steelHullRollReduction * 0.45;
    const rollDampingBoost = 1.0 + stabActive * 0.9 + this.steelHullRollReduction * 1.1;

    const pitchRighting = -METACENTRIC_PITCH_K * pitchRightingBoost * Math.sin(st.pitch);
    const rollRighting = -METACENTRIC_ROLL_K * rollRightingBoost * Math.sin(st.roll);

    const pitchDrag = -ANGULAR_DAMPING_PITCH * pitchDampingBoost * st.pitchVel;
    const rollDrag = -ANGULAR_DAMPING_ROLL * rollDampingBoost * st.rollVel;

    const extPitch = pose.extraPitchTorque ?? 0;
    const extRoll = (pose.extraRollTorque ?? 0) * (1.0 - this.steelHullRollReduction * 0.45);

    const ay = (totalFy - VESSEL_WEIGHT_N) / VESSEL_MASS_KG;
    const pitchAcc = (tauX * pitchWaveScale + pitchRighting + pitchDrag + extPitch) / INERTIA_PITCH;
    const rollAcc = (tauZ * rollWaveScale + rollRighting + rollDrag + extRoll) / INERTIA_ROLL;

    // Semi-implicit Euler integration
    st.vy += ay * h;
    st.y += st.vy * h;

    st.pitchVel += pitchAcc * h;
    st.pitch += st.pitchVel * h;

    st.rollVel += rollAcc * h;
    st.roll += st.rollVel * h;

    // Safety clamps against extreme capsizing on rough waves (waveIntensity = 2.0)
    if (st.pitch > MAX_PITCH_RAD) {
      st.pitch = MAX_PITCH_RAD;
      if (st.pitchVel > 0) st.pitchVel = 0;
    } else if (st.pitch < -MAX_PITCH_RAD) {
      st.pitch = -MAX_PITCH_RAD;
      if (st.pitchVel < 0) st.pitchVel = 0;
    }

    if (st.roll > MAX_ROLL_RAD) {
      st.roll = MAX_ROLL_RAD;
      if (st.rollVel > 0) st.rollVel = 0;
    } else if (st.roll < -MAX_ROLL_RAD) {
      st.roll = -MAX_ROLL_RAD;
      if (st.rollVel < 0) st.rollVel = 0;
    }
  }

  public dispose(): void {
    this.boat.root.remove(this.debugGroup);
    this.debugSphereGeo.dispose();
    for (const mesh of this.debugProbeMeshes) {
      mesh.material.dispose();
    }
    this.debugProbeMeshes.length = 0;
  }
}
