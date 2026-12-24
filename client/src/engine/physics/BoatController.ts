import * as THREE from 'three';
import type { BoatVisualRig } from '../entities/BoatModel';
import { getHarborCalmFactor } from '../utils/WaveMath';
import type { BuoyancyHorizontalPose } from './BuoyancySystem';
import type { BoatCollisionResponse } from './CollisionSystem';

const MS_TO_KNOTS = 1.943844;

/** Classic 5-notch Marine Engine Order Telegraph: Lùi -> Mo -> 1/3 -> 2/3 -> Hết ga */
export const THROTTLE_NOTCHES = [-0.4, 0.0, 0.33, 0.66, 1.0] as const;

const THROTTLE_REPEAT_INTERVAL = 0.26; // Seconds between notch steps when holding W/S

// Heavy ~38-ton, 16m wooden purse-seiner hydrodynamic constants
const VESSEL_MASS_KG = 38_000;
const MAX_FORWARD_THRUST_N = 26_000;
const FORWARD_QUAD_DRAG = 635; // Yields steady-state 6.0 m/s (~11.7 knots) at throttle = 1.0
const FORWARD_LINEAR_DRAG = 520;
const ASTERN_QUAD_DRAG = 2_300; // Yields steady-state -2.0 m/s (~3.9 knots) at throttle = -0.4
const ASTERN_LINEAR_DRAG = 600;

const ENGINE_SPOOL_RATE = 0.85; // Diesel thrust lag (heavy flywheel/prop inertia)
const RUDDER_TURN_SPEED = 1.45; // Full lock in ~0.7s
const RUDDER_RETURN_SPEED = 1.15; // Gentle self-centering on release
const MAX_RUDDER_ANGLE_RAD = THREE.MathUtils.degToRad(32);

const MAX_YAW_RATE = 0.36; // rad/s (~20.6 deg/s => ~33m turning diameter)
const YAW_RESPONSE_RATE = 2.1;
const LATERAL_KEEL_DRAG = 2.4;

export interface BoatControllerState {
  x: number;
  z: number;
  yaw: number;
  forwardSpeed: number;
  lateralSpeed: number;
  yawVel: number;
  throttle: number;
  enginePower: number;
  rudder: number;
}

/**
 * Marine helm & engine telegraph controller for the 16m Vietnamese wooden fishing vessel.
 * Drives horizontal pose (x, z, yaw) + subtle dynamic heel/trim torques for BuoyancySystem,
 * plus live underwater propeller rotation and rudder blade deflection.
 */
export interface BoatControllerCallbacks {
  onToggleCamera?: () => void;
  onToggleLights?: () => void;
  onToggleSonar?: () => void;
  onPurseSeineAction?: () => void;
  onPurseSeineCancel?: () => void;
  onToggleDock?: () => void;
  onHornChange?: (active: boolean) => void;
  onToggleMute?: () => void;
  onVoicePttChange?: (active: boolean) => void;
  onTriggerTrade?: () => void;
  onOpenChat?: () => void;
  onToggleLeaderboard?: () => void;
}

export class BoatController {
  private readonly boat: BoatVisualRig;
  private readonly callbacks: BoatControllerCallbacks;

  private notchIndex = 1; // Starts at MO (0.0)
  private throttleHoldTimer = 0;
  private controlsLocked = false;
  private fuelDisabled = false;
  private speedLimitMultiplier = 1.0;
  private engineSpeedScale = 1.0; // Upgraded max speed / 6.0 (1.0 -> ~1.61 on Tier 2 Lv5)
  private engineAccelMult = 1.0;
  private engineRudderMult = 1.0;
  /** Tier 2 Steel Ship wider turning circle multiplier (1.0 for Tier 1, ~1/1.12 for Tier 2) */
  private hullYawRateScale = 1.0;
  private touchRudderDir: -1 | 0 | 1 = 0;

  private readonly keys = {
    throttleUp: false,
    throttleDown: false,
    steerLeft: false,
    steerRight: false,
  };
  private chatLocked = false;

  public readonly state: BoatControllerState = {
    x: 0,
    z: 0,
    yaw: 0,
    forwardSpeed: 0,
    lateralSpeed: 0,
    yawVel: 0,
    throttle: 0,
    enginePower: 0,
    rudder: 0,
  };

  private readonly poseOut: BuoyancyHorizontalPose = {
    x: 0,
    z: 0,
    yaw: 0,
    extraPitchTorque: 0,
    extraRollTorque: 0,
  };

  constructor(boat: BoatVisualRig, callbacks: BoatControllerCallbacks = {}) {
    this.boat = boat;
    this.callbacks = callbacks;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
  }

  private isTypingInInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  private stepThrottle(delta: 1 | -1): void {
    if (this.fuelDisabled) {
      this.setNeutral();
      return;
    }
    const next = THREE.MathUtils.clamp(this.notchIndex + delta, 0, THROTTLE_NOTCHES.length - 1);
    this.notchIndex = next;
    this.state.throttle = THROTTLE_NOTCHES[this.notchIndex];
  }

  public setNeutral(): void {
    this.notchIndex = 1;
    this.state.throttle = 0;
  }

  /** Directly selects one of the 5 Marine Telegraph notches (0=LÙI, 1=MO, 2=1/3, 3=2/3, 4=HẾT GA). */
  public setThrottleLevel(index: number): void {
    if (this.controlsLocked) return;
    if (this.fuelDisabled) {
      this.setNeutral();
      return;
    }
    const clamped = THREE.MathUtils.clamp(Math.round(index), 0, THROTTLE_NOTCHES.length - 1);
    this.notchIndex = clamped;
    this.state.throttle = THROTTLE_NOTCHES[clamped];
  }

  /** Sets continuous touch rudder direction (-1 port/left, 0 center, +1 starboard/right). */
  public setTouchRudder(dir: -1 | 0 | 1): void {
    this.touchRudderDir = this.controlsLocked ? 0 : dir;
  }

  /** Forces throttle to Neutral (Mo) and prevents engaging gear when Diesel tank is empty. */
  public setFuelDisabled(disabled: boolean): void {
    this.fuelDisabled = disabled;
    if (disabled && this.state.throttle !== 0) {
      this.setNeutral();
    }
  }

  /** Applies Engine upgrade + Tier 2 Steel Ship (+15% speed, ~12% wider turning radius). */
  public applyEngineUpgrade(
    maxSpeedMs: number,
    accelMult: number,
    rudderMult: number,
    hullYawRateScale = 1.0,
  ): void {
    this.engineSpeedScale = THREE.MathUtils.clamp(maxSpeedMs / 6.0, 0.8, 2.2);
    this.engineAccelMult = THREE.MathUtils.clamp(accelMult, 0.8, 2.5);
    this.engineRudderMult = THREE.MathUtils.clamp(rudderMult, 0.8, 2.0);
    this.hullYawRateScale = THREE.MathUtils.clamp(hullYawRateScale, 0.7, 1.2);
  }

  /** Scales top propulsion speed (e.g., 0.75x when hull integrity drops below 35%). */
  public setSpeedLimitMultiplier(multiplier: number): void {
    this.speedLimitMultiplier = THREE.MathUtils.clamp(multiplier, 0.35, 1.5);
  }

  /** Applies smooth live tow-line motion from SAR-37 (or Stage 5 Multiplayer tug) while keeping buoyancy live. */
  public applyTowMotion(x: number, z: number, yaw: number, forwardSpeed: number): void {
    this.state.x = x;
    this.state.z = z;
    this.state.yaw = yaw;
    this.state.forwardSpeed = forwardSpeed;
    this.state.lateralSpeed = 0;
    this.state.yawVel = 0;
    this.state.enginePower = 0;
    this.setNeutral();
    this.poseOut.x = x;
    this.poseOut.z = z;
    this.poseOut.yaw = yaw;
    this.poseOut.extraPitchTorque = 0;
    this.poseOut.extraRollTorque = 0;
  }

  /** Teleports boat cleanly to a safe mooring pose (fallback utility). */
  public teleportToDock(x: number, z: number, yaw = 0): void {
    this.state.x = x;
    this.state.z = z;
    this.state.yaw = yaw;
    this.state.forwardSpeed = 0;
    this.state.lateralSpeed = 0;
    this.state.yawVel = 0;
    this.state.enginePower = 0;
    this.state.rudder = 0;
    this.setNeutral();
    this.poseOut.x = x;
    this.poseOut.z = z;
    this.poseOut.yaw = yaw;
    this.poseOut.extraPitchTorque = 0;
    this.poseOut.extraRollTorque = 0;
  }

  /** Locks WASD/driving keys while Port Modal is open and clears held inputs cleanly. */
  public setControlsLocked(locked: boolean): void {
    this.controlsLocked = locked;
    if (locked) {
      this.keys.throttleUp = false;
      this.keys.throttleDown = false;
      this.keys.steerLeft = false;
      this.keys.steerRight = false;
      this.touchRudderDir = 0;
      this.throttleHoldTimer = 0;
      this.setNeutral();
    }
  }

  /** Locks ALL ship & shortcut keys while VHF Chat panel is open (without resetting throttle notch). */
  public setChatLocked(locked: boolean): void {
    this.chatLocked = locked;
    if (locked) {
      this.keys.throttleUp = false;
      this.keys.throttleDown = false;
      this.keys.steerLeft = false;
      this.keys.steerRight = false;
      this.throttleHoldTimer = 0;
      this.callbacks.onHornChange?.(false);
      this.callbacks.onVoicePttChange?.(false);
    }
  }

  /** Gently damps boat speed when moored at the port pier. */
  public dampDockedDrift(dt: number): void {
    const damp = Math.exp(-3.2 * dt);
    this.state.forwardSpeed *= damp;
    this.state.lateralSpeed *= damp;
    this.state.yawVel *= damp;
    this.state.enginePower *= damp;
  }

  /** Applies 2-circle hull-vs-hull depenetration, parallel sliding velocity, and glancing yaw nudge. */
  public applyRemoteBoatCollision(
    deltaX: number,
    deltaZ: number,
    newForwardSpeed: number,
    newLateralSpeed: number,
    deltaYawVel: number,
  ): void {
    const st = this.state;
    const maxForward = 6.2 * this.engineSpeedScale;
    const minAstern = -2.2 * this.engineSpeedScale;
    st.x += deltaX;
    st.z += deltaZ;
    st.forwardSpeed = THREE.MathUtils.clamp(newForwardSpeed, minAstern, maxForward);
    st.lateralSpeed = THREE.MathUtils.clamp(newLateralSpeed, -2.0, 2.0);
    st.yawVel = THREE.MathUtils.clamp(
      st.yawVel + deltaYawVel,
      -MAX_YAW_RATE * 1.4,
      MAX_YAW_RATE * 1.4,
    );
    this.poseOut.x = st.x;
    this.poseOut.z = st.z;
    this.poseOut.yaw = st.yaw;
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.chatLocked || this.isTypingInInput(e.target)) return;

    const code = e.code;
    if (code === 'KeyM' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleMute?.();
      return;
    }
    if (code === 'KeyE' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleDock?.();
      return;
    }
    if (code === 'KeyV' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onVoicePttChange?.(true);
      return;
    }
    if (code === 'KeyT' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onOpenChat?.();
      return;
    }
    if (code === 'KeyB' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleLeaderboard?.();
      return;
    }

    // Ignore driving / fishing controls while Port or Trade Modal is open
    if (this.controlsLocked) return;
    if (code === 'KeyK' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onTriggerTrade?.();
      return;
    }
    if (code === 'KeyH' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onHornChange?.(true);
      return;
    }
    if (code === 'KeyW' || code === 'ArrowUp') {
      e.preventDefault();
      if (!this.keys.throttleUp) {
        this.keys.throttleUp = true;
        this.stepThrottle(1);
        this.throttleHoldTimer = 0;
      }
    } else if (code === 'KeyS' || code === 'ArrowDown') {
      e.preventDefault();
      if (!this.keys.throttleDown) {
        this.keys.throttleDown = true;
        this.stepThrottle(-1);
        this.throttleHoldTimer = 0;
      }
    } else if (code === 'KeyA' || code === 'ArrowLeft') {
      e.preventDefault();
      this.keys.steerLeft = true;
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      e.preventDefault();
      this.keys.steerRight = true;
    } else if (code === 'KeyX' || code === 'Space') {
      e.preventDefault();
      this.setNeutral();
    } else if (code === 'KeyC' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleCamera?.();
    } else if (code === 'KeyL' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleLights?.();
    } else if (code === 'KeyR' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onToggleSonar?.();
    } else if (code === 'KeyF' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onPurseSeineAction?.();
    } else if (code === 'KeyG' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onPurseSeineCancel?.();
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (this.chatLocked) return;
    const code = e.code;
    if (code === 'KeyW' || code === 'ArrowUp') {
      this.keys.throttleUp = false;
      this.throttleHoldTimer = 0;
    } else if (code === 'KeyS' || code === 'ArrowDown') {
      this.keys.throttleDown = false;
      this.throttleHoldTimer = 0;
    } else if (code === 'KeyA' || code === 'ArrowLeft') {
      this.keys.steerLeft = false;
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      this.keys.steerRight = false;
    } else if (code === 'KeyH') {
      this.callbacks.onHornChange?.(false);
    } else if (code === 'KeyV') {
      this.callbacks.onVoicePttChange?.(false);
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.keys.throttleUp = false;
    this.keys.throttleDown = false;
    this.keys.steerLeft = false;
    this.keys.steerRight = false;
    this.touchRudderDir = 0;
    this.throttleHoldTimer = 0;
    this.callbacks.onHornChange?.(false);
    this.callbacks.onVoicePttChange?.(false);
  };

  /**
   * Integrates boat throttle telegraph, hydrodynamic thrust/drag, rudder yaw, and lateral drift.
   * Returns the horizontal pose + subtle hydrodynamic heel/trim torques for BuoyancySystem.
   */
  public update(dt: number, windDriftX = 0, windDriftZ = 0): BuoyancyHorizontalPose {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    const st = this.state;

    // 1. Handle held W/S smooth notch stepping
    if (this.keys.throttleUp !== this.keys.throttleDown) {
      this.throttleHoldTimer += clampedDt;
      if (this.throttleHoldTimer >= THROTTLE_REPEAT_INTERVAL) {
        this.throttleHoldTimer -= THROTTLE_REPEAT_INTERVAL;
        this.stepThrottle(this.keys.throttleUp ? 1 : -1);
      }
    }

    // 2. Smooth rudder deflection (-1 = port/left, +1 = starboard/right) combining Keyboard & Touch cleanly
    const keySteer = (this.keys.steerRight ? 1 : 0) - (this.keys.steerLeft ? 1 : 0);
    const steerInput = keySteer !== 0 ? keySteer : this.touchRudderDir;
    if (steerInput !== 0) {
      st.rudder = THREE.MathUtils.clamp(
        st.rudder + steerInput * RUDDER_TURN_SPEED * this.engineRudderMult * clampedDt,
        -1,
        1,
      );
    } else {
      const returnStep = RUDDER_RETURN_SPEED * this.engineRudderMult * clampedDt;
      if (Math.abs(st.rudder) <= returnStep) {
        st.rudder = 0;
      } else {
        st.rudder -= Math.sign(st.rudder) * returnStep;
      }
    }

    // 3. Diesel engine spool lag toward commanded telegraph throttle
    const powerLerp = 1 - Math.exp(-ENGINE_SPOOL_RATE * this.engineAccelMult * clampedDt);
    st.enginePower += (st.throttle - st.enginePower) * powerLerp;
    if (Math.abs(st.enginePower) < 0.002 && st.throttle === 0) {
      st.enginePower = 0;
    }

    // 4. Longitudinal thrust & quadratic hydrodynamic hull drag (scaled by engine upgrade & hull damage)
    const effectiveSpeedScale = this.engineSpeedScale * this.speedLimitMultiplier;
    const thrustForce =
      st.enginePower * MAX_FORWARD_THRUST_N * effectiveSpeedScale * effectiveSpeedScale;
    const isMovingAstern = st.forwardSpeed < 0;
    const quadDrag = isMovingAstern ? ASTERN_QUAD_DRAG : FORWARD_QUAD_DRAG;
    const linDrag = isMovingAstern ? ASTERN_LINEAR_DRAG : FORWARD_LINEAR_DRAG;

    // Extra turning drag when carving hard turns at speed
    const turnDragBonus = 1 + Math.abs(st.rudder) * Math.abs(st.yawVel) * 0.9;
    const dragForce =
      (quadDrag * st.forwardSpeed * Math.abs(st.forwardSpeed) + linDrag * st.forwardSpeed) *
      turnDragBonus;

    const accelForward = (thrustForce - dragForce) / VESSEL_MASS_KG;
    st.forwardSpeed = THREE.MathUtils.clamp(
      st.forwardSpeed + accelForward * clampedDt,
      -2.2 * effectiveSpeedScale,
      6.2 * effectiveSpeedScale,
    );
    if (Math.abs(st.forwardSpeed) < 0.01 && Math.abs(st.enginePower) < 0.01) {
      st.forwardSpeed = 0;
    }

    // 5. Rudder authority depends on water flow across the rudder (hull speed + forward prop wash)
    const propWashFlow = Math.max(0, st.enginePower) * 2.15 * this.engineSpeedScale;
    const waterFlowOverRudder = Math.abs(st.forwardSpeed) + propWashFlow;
    const flowAuthority = THREE.MathUtils.clamp(waterFlowOverRudder / 4.2, 0, 1);

    // Reverse rudder sign when backing down astern without forward prop wash
    const asternReversal = st.forwardSpeed < -0.25 && st.enginePower <= 0.02 ? -1 : 1;
    // Right rudder (+1) rotates clockwise (-yaw in right-handed Y-up); Tier 2 Steel Ship turns ~12% wider
    const targetYawRate =
      -st.rudder *
      MAX_YAW_RATE *
      this.engineRudderMult *
      this.hullYawRateScale *
      flowAuthority *
      asternReversal;

    const yawLerp = 1 - Math.exp(-YAW_RESPONSE_RATE * clampedDt);
    st.yawVel += (targetYawRate - st.yawVel) * yawLerp;
    st.yaw += st.yawVel * clampedDt;

    // 6. Subtle lateral drift (sideslip) when turning at speed, strongly damped by deep wooden keel
    const centrifugalSlipAccel = -st.forwardSpeed * st.yawVel * 0.42;
    st.lateralSpeed += (centrifugalSlipAccel - st.lateralSpeed * LATERAL_KEEL_DRAG) * clampedDt;
    st.lateralSpeed = THREE.MathUtils.clamp(st.lateralSpeed, -1.6, 1.6);

    // 7. Integrate world horizontal position (bow local -Z, starboard local +X) + storm wind leeway drift
    const forwardX = -Math.sin(st.yaw);
    const forwardZ = -Math.cos(st.yaw);
    const rightX = Math.cos(st.yaw);
    const rightZ = -Math.sin(st.yaw);

    // Harbor breakwater shields vessel from storm wind drift inside Lạch Quèn berth
    const windExposure = getHarborCalmFactor(st.x, st.z);
    const vxWorld = forwardX * st.forwardSpeed + rightX * st.lateralSpeed + windDriftX * windExposure;
    const vzWorld = forwardZ * st.forwardSpeed + rightZ * st.lateralSpeed + windDriftZ * windExposure;

    st.x += vxWorld * clampedDt;
    st.z += vzWorld * clampedDt;

    // 8. Animate underwater bronze propeller spin & wooden rudder pivot
    const propSpinRadPerSec = st.enginePower * 18.0 + st.forwardSpeed * 1.4;
    this.boat.mounts.propeller.rotation.z -= propSpinRadPerSec * clampedDt;
    // Rudder blade pivots opposite to turn flow to deflect stern smoothly
    this.boat.mounts.rudder.rotation.y = -st.rudder * MAX_RUDDER_ANGLE_RAD;

    // 9. Compute gentle hydrodynamic turning heel & speed bow-trim torques (layered onto waves)
    // Right turn (yawVel < 0, speed > 0) => outward heel to port => roll > 0 (starboard rises)
    const rawRollTorque = -st.yawVel * st.forwardSpeed * 88_000;
    const clampedRollTorque = THREE.MathUtils.clamp(rawRollTorque, -110_000, 110_000);

    const posSpeed = Math.max(0, st.forwardSpeed);
    const rawPitchTorque = posSpeed * posSpeed * 6_800 + Math.max(0, st.enginePower) * 45_000;

    this.poseOut.x = st.x;
    this.poseOut.z = st.z;
    this.poseOut.yaw = st.yaw;
    this.poseOut.extraPitchTorque = rawPitchTorque;
    this.poseOut.extraRollTorque = clampedRollTorque;
    return this.poseOut;
  }

  /** Applies position separation, velocity damping, and yaw nudge from CollisionSystem. */
  public applyCollisionResponse(response: BoatCollisionResponse): BuoyancyHorizontalPose {
    if (response.hadCollision) {
      const st = this.state;
      st.x += response.deltaX;
      st.z += response.deltaZ;
      st.forwardSpeed = THREE.MathUtils.clamp(
        st.forwardSpeed + response.deltaForwardSpeed,
        -2.2,
        6.2,
      );
      st.lateralSpeed = THREE.MathUtils.clamp(
        st.lateralSpeed + response.deltaLateralSpeed,
        -2.0,
        2.0,
      );
      st.yawVel = THREE.MathUtils.clamp(
        st.yawVel + response.deltaYawVel,
        -MAX_YAW_RATE * 1.4,
        MAX_YAW_RATE * 1.4,
      );

      this.poseOut.x = st.x;
      this.poseOut.z = st.z;
      this.poseOut.yaw = st.yaw;
    }
    return this.poseOut;
  }

  public getHeadingDeg(): number {
    const raw = -THREE.MathUtils.radToDeg(this.state.yaw);
    return ((raw % 360) + 360) % 360;
  }

  public getSpeedKnots(): number {
    return this.state.forwardSpeed * MS_TO_KNOTS;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
  }
}
