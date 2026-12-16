import * as THREE from 'three';
import type { BoatControllerState } from './BoatController';

/** 3 local hull collision circles along the Z axis matching the 16m wooden boat envelope */
export const BOAT_HULL_CIRCLES = [
  { id: 'bow', localZ: -5.4, radius: 1.65 },
  { id: 'mid', localZ: 0.0, radius: 2.15 },
  { id: 'stern', localZ: 5.4, radius: 1.95 },
] as const;

const BOAT_MASS_KG = 38_000;

export interface TetheredColliderConfig {
  id: string;
  anchorX: number;
  anchorZ: number;
  radius: number;
  maxTetherLength?: number;
  massKg?: number;
}

export interface TetheredColliderState {
  id: string;
  anchorX: number;
  anchorZ: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  maxTetherLength: number;
  massKg: number;
  /** Impact-induced tilt around world X axis (positive tilts top toward +Z) */
  impactTiltX: number;
  /** Impact-induced tilt around world Z axis (positive tilts top toward -X) */
  impactTiltZ: number;
  tiltVelX: number;
  tiltVelZ: number;
}

export type SolidCollider =
  | {
      id: string;
      shape: 'circle';
      x: number;
      z: number;
      radius: number;
    }
  | {
      id: string;
      shape: 'box';
      x: number;
      z: number;
      halfWidth: number;
      halfDepth: number;
      /** Rotation around +Y in radians */
      yaw: number;
    };

export interface BoatCollisionResponse {
  hadCollision: boolean;
  /** Maximum inward collision speed (m/s) against a SOLID obstacle (pier/island); 0 for buoys */
  solidImpactSpeed: number;
  /** Maximum closing speed (m/s) against a TETHERED channel buoy */
  tetheredImpactSpeed: number;
  deltaX: number;
  deltaZ: number;
  deltaForwardSpeed: number;
  deltaLateralSpeed: number;
  deltaYawVel: number;
  impactPitchVel: number;
  impactRollVel: number;
}

interface WorldHullCircle {
  localZ: number;
  radius: number;
  wx: number;
  wz: number;
}

const MAX_BUOY_TILT_RAD = THREE.MathUtils.degToRad(58);

/**
 * 2D Multi-Circle marine collision solver supporting:
 *   - `tethered` colliders (anchored floating buoys with chain spring, water drag & knockback tilt)
 *   - `solid` colliders (fixed circles & oriented boxes with smooth tangential sliding for docks/islands)
 * Includes lightweight wireframe debug circles controlled by the existing Debug HUD checkbox.
 */
export class CollisionSystem {
  private readonly scene: THREE.Scene;
  private readonly tetheredList: TetheredColliderState[] = [];
  private readonly solidList: SolidCollider[] = [];

  private readonly worldHullCircles: WorldHullCircle[] = BOAT_HULL_CIRCLES.map((c) => ({
    localZ: c.localZ,
    radius: c.radius,
    wx: 0,
    wz: 0,
  }));

  private readonly responseOut: BoatCollisionResponse = {
    hadCollision: false,
    solidImpactSpeed: 0,
    tetheredImpactSpeed: 0,
    deltaX: 0,
    deltaZ: 0,
    deltaForwardSpeed: 0,
    deltaLateralSpeed: 0,
    deltaYawVel: 0,
    impactPitchVel: 0,
    impactRollVel: 0,
  };

  // Optional debug wireframe rings (default OFF, toggled with Buoyancy Debug checkbox)
  private readonly debugGroup: THREE.Group;
  private readonly unitCircleGeo: THREE.BufferGeometry;
  private readonly boatRingMat: THREE.LineBasicMaterial;
  private readonly tetheredRingMat: THREE.LineBasicMaterial;
  private readonly solidRingMat: THREE.LineBasicMaterial;
  private readonly boatDebugRings: THREE.LineLoop[] = [];
  private readonly tetheredDebugRings: THREE.LineLoop[] = [];
  private readonly solidDebugLines: THREE.LineLoop[] = [];
  private readonly solidCustomGeos: THREE.BufferGeometry[] = [];
  private showDebug = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.debugGroup = new THREE.Group();
    this.debugGroup.name = 'collision_debug_wireframes';
    this.debugGroup.visible = false;
    this.scene.add(this.debugGroup);

    // Shared unit circle on XZ plane (28 segments)
    const segs = 28;
    const pts: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a), 0, Math.sin(a));
    }
    this.unitCircleGeo = new THREE.BufferGeometry();
    this.unitCircleGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));

    this.boatRingMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 }); // Amber hull circles
    this.tetheredRingMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 }); // Sky-blue buoy circles
    this.solidRingMat = new THREE.LineBasicMaterial({ color: 0xf43f5e }); // Rose solid obstacles

    for (const c of BOAT_HULL_CIRCLES) {
      const ring = new THREE.LineLoop(this.unitCircleGeo, this.boatRingMat);
      ring.scale.set(c.radius, 1, c.radius);
      ring.renderOrder = 6;
      this.debugGroup.add(ring);
      this.boatDebugRings.push(ring);
    }
  }

  public addTetheredCollider(config: TetheredColliderConfig): TetheredColliderState {
    const state: TetheredColliderState = {
      id: config.id,
      anchorX: config.anchorX,
      anchorZ: config.anchorZ,
      x: config.anchorX,
      z: config.anchorZ,
      vx: 0,
      vz: 0,
      radius: config.radius,
      maxTetherLength: config.maxTetherLength ?? 10.0,
      massKg: config.massKg ?? 300,
      impactTiltX: 0,
      impactTiltZ: 0,
      tiltVelX: 0,
      tiltVelZ: 0,
    };
    this.tetheredList.push(state);

    const ring = new THREE.LineLoop(this.unitCircleGeo, this.tetheredRingMat);
    ring.scale.set(state.radius, 1, state.radius);
    ring.position.set(state.x, 0.3, state.z);
    ring.renderOrder = 6;
    this.debugGroup.add(ring);
    this.tetheredDebugRings.push(ring);

    return state;
  }

  public addSolidCollider(collider: SolidCollider): void {
    this.solidList.push(collider);

    if (collider.shape === 'circle') {
      const ring = new THREE.LineLoop(this.unitCircleGeo, this.solidRingMat);
      ring.scale.set(collider.radius, 1, collider.radius);
      ring.position.set(collider.x, 0.4, collider.z);
      ring.renderOrder = 6;
      this.debugGroup.add(ring);
      this.solidDebugLines.push(ring);
    } else {
      const hw = collider.halfWidth;
      const hd = collider.halfDepth;
      const boxGeo = new THREE.BufferGeometry();
      boxGeo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [-hw, 0, -hd, hw, 0, -hd, hw, 0, hd, -hw, 0, hd],
          3,
        ),
      );
      this.solidCustomGeos.push(boxGeo);
      const loop = new THREE.LineLoop(boxGeo, this.solidRingMat);
      loop.position.set(collider.x, 0.4, collider.z);
      loop.rotation.y = collider.yaw;
      loop.renderOrder = 6;
      this.debugGroup.add(loop);
      this.solidDebugLines.push(loop);
    }
  }

  public getTetheredColliders(): readonly TetheredColliderState[] {
    return this.tetheredList;
  }

  public setShowDebug(visible: boolean): void {
    this.showDebug = visible;
    this.debugGroup.visible = visible;
  }

  /**
   * Solves boat-vs-tethered and boat-vs-solid collisions, updates anchored buoy drift/tilt physics,
   * and returns the net collision response to apply to BoatController and BuoyancySystem.
   */
  public update(dt: number, boat: BoatControllerState): BoatCollisionResponse {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);

    const res = this.responseOut;
    res.hadCollision = false;
    res.solidImpactSpeed = 0;
    res.tetheredImpactSpeed = 0;
    res.deltaX = 0;
    res.deltaZ = 0;
    res.deltaForwardSpeed = 0;
    res.deltaLateralSpeed = 0;
    res.deltaYawVel = 0;
    res.impactPitchVel = 0;
    res.impactRollVel = 0;

    const sinY = Math.sin(boat.yaw);
    const cosY = Math.cos(boat.yaw);
    const forwardX = -sinY;
    const forwardZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const boatBaseVx = forwardX * boat.forwardSpeed + rightX * boat.lateralSpeed;
    const boatBaseVz = forwardZ * boat.forwardSpeed + rightZ * boat.lateralSpeed;

    // 1. Transform the 3 local hull circles (Bow, Mid, Stern) to world (wx, wz)
    for (let i = 0; i < this.worldHullCircles.length; i++) {
      const hc = this.worldHullCircles[i];
      hc.wx = boat.x + hc.localZ * sinY;
      hc.wz = boat.z + hc.localZ * cosY;
    }

    // 2. Solve Boat vs Tethered Buoys (realistic 38t boat vs ~300kg anchored buoy)
    for (let bi = 0; bi < this.tetheredList.length; bi++) {
      const buoy = this.tetheredList[bi];

      for (let hi = 0; hi < this.worldHullCircles.length; hi++) {
        const hc = this.worldHullCircles[hi];
        const dx = buoy.x - (hc.wx + res.deltaX);
        const dz = buoy.z - (hc.wz + res.deltaZ);
        const minDist = hc.radius + buoy.radius;
        const distSq = dx * dx + dz * dz;

        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        let nx: number;
        let nz: number;
        if (dist > 1e-4) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          // Safe fallback: kick buoy off starboard/port side so it never traps under bow
          nx = rightX;
          nz = rightZ;
        }

        const overlap = minDist - dist;
        res.hadCollision = true;

        // Mass-weighted separation (buoy moves ~99%, heavy 38t boat barely nudges ~1%)
        const massRatio = buoy.massKg / (BOAT_MASS_KG + buoy.massKg);
        const buoyPush = overlap * (1 - massRatio) + 0.015;
        buoy.x += nx * buoyPush;
        buoy.z += nz * buoyPush;
        res.deltaX -= nx * (overlap * massRatio * 0.4);
        res.deltaZ -= nz * (overlap * massRatio * 0.4);

        // Local boat velocity at this hull circle (includes yaw swing)
        const circleVx = boatBaseVx + rightX * (hc.localZ * boat.yawVel);
        const circleVz = boatBaseVz + rightZ * (hc.localZ * boat.yawVel);
        const relVn = (circleVx - buoy.vx) * nx + (circleVz - buoy.vz) * nz;

        if (relVn > -0.15) {
          const closingSpeed = Math.max(relVn, 0.35);
          if (closingSpeed > res.tetheredImpactSpeed) {
            res.tetheredImpactSpeed = closingSpeed;
          }

          // Kick buoy outward + subtle tangential deflection so it slides past the bow cleanly
          const tx = -nz;
          const tz = nx;
          const tangSign = (circleVx * tx + circleVz * tz) >= 0 ? -1 : 1;
          const kickNormal = Math.min(closingSpeed * 1.65 + overlap * 3.2, 8.5);
          const kickTangent = Math.min(closingSpeed * 0.55, 2.4) * tangSign;

          buoy.vx += nx * kickNormal + tx * kickTangent;
          buoy.vz += nz * kickNormal + tz * kickTangent;

          // Strong knock-over tilt angular velocity on the buoy along impact vector (nx, nz)
          const knockTorque = THREE.MathUtils.clamp(closingSpeed * 1.15 + overlap * 1.8, 0.9, 6.2);
          buoy.tiltVelX += nz * knockTorque;
          buoy.tiltVelZ += -nx * knockTorque;

          // Subtle tactile reaction onto the 38-ton boat (never stops boat dead or traps it)
          const reactX = -nx;
          const reactZ = -nz;
          const reactForward = reactX * forwardX + reactZ * forwardZ;
          const reactRight = reactX * rightX + reactZ * rightZ;

          const boatKickScale = THREE.MathUtils.clamp(closingSpeed * 0.055, 0.03, 0.38);
          res.deltaForwardSpeed += reactForward * boatKickScale;
          res.deltaLateralSpeed += reactRight * boatKickScale * 0.75;

          // Glancing bow/stern hits gently nudge boat yaw
          const yawLever = (hc.localZ / 5.4) * reactRight;
          res.deltaYawVel += yawLever * boatKickScale * 0.14;

          // Tactile impact shudder transmitted to BuoyancySystem (roll & pitch impulse)
          res.impactRollVel += reactRight * boatKickScale * 0.24;
          res.impactPitchVel += reactForward * boatKickScale * 0.12;
        }
      }

      // Integrate buoy tether spring, water drag, and damped impact tilt pendulum
      this.stepTetheredBuoy(buoy, clampedDt);
    }

    // 3. Solve Boat vs Solid Fixed Obstacles (Stage 3 piers, islands, reefs — smooth sliding response)
    for (let si = 0; si < this.solidList.length; si++) {
      const solid = this.solidList[si];

      for (let hi = 0; hi < this.worldHullCircles.length; hi++) {
        const hc = this.worldHullCircles[hi];
        const cx = hc.wx + res.deltaX;
        const cz = hc.wz + res.deltaZ;

        const hit = this.testCircleVsSolid(cx, cz, hc.radius, solid);
        if (!hit) continue;

        res.hadCollision = true;

        // Push boat strictly outside solid overlap along outward normal (+nx, +nz)
        res.deltaX += hit.nx * hit.overlap;
        res.deltaZ += hit.nz * hit.overlap;

        const circleVx = boatBaseVx + rightX * (hc.localZ * boat.yawVel);
        const circleVz = boatBaseVz + rightZ * (hc.localZ * boat.yawVel);
        // Velocity component moving INTO the solid wall (negative along outward normal)
        const vn = circleVx * hit.nx + circleVz * hit.nz;

        if (vn < 0) {
          const impactSpeed = -vn;
          if (impactSpeed > res.solidImpactSpeed) {
            res.solidImpactSpeed = impactSpeed;
          }
          // Cancel inward normal speed + tiny bounce (restitution = 0.08), preserving tangential slide!
          const normalCorrection = impactSpeed * 1.08;
          const corrX = hit.nx * normalCorrection;
          const corrZ = hit.nz * normalCorrection;

          // Mild scraping friction along wall tangent
          const tx = -hit.nz;
          const tz = hit.nx;
          const vt = circleVx * tx + circleVz * tz;
          const frictionDrop = -vt * Math.min(0.28, impactSpeed * 0.08);

          const totalDvX = corrX + tx * frictionDrop;
          const totalDvZ = corrZ + tz * frictionDrop;

          res.deltaForwardSpeed += totalDvX * forwardX + totalDvZ * forwardZ;
          res.deltaLateralSpeed += totalDvX * rightX + totalDvZ * rightZ;

          // Bow/stern scrape steers boat cleanly parallel to dock/island edge
          const normalRight = hit.nx * rightX + hit.nz * rightZ;
          const normalForward = hit.nx * forwardX + hit.nz * forwardZ;
          res.deltaYawVel += (hc.localZ / 5.4) * normalRight * Math.min(impactSpeed * 0.09, 0.28);

          res.impactRollVel += normalRight * Math.min(impactSpeed * 0.14, 0.32);
          res.impactPitchVel += normalForward * Math.min(impactSpeed * 0.08, 0.18);
        }
      }
    }

    return res;
  }

  /** Synchronizes wireframe ring heights & positions when the Debug checkbox is ON. */
  public updateDebugVisuals(
    boatX: number,
    boatY: number,
    boatZ: number,
    boatYaw: number,
    buoyHeights: readonly number[],
  ): void {
    if (!this.showDebug) return;

    const sinY = Math.sin(boatYaw);
    const cosY = Math.cos(boatYaw);

    for (let i = 0; i < this.boatDebugRings.length; i++) {
      const c = BOAT_HULL_CIRCLES[i];
      this.boatDebugRings[i].position.set(
        boatX + c.localZ * sinY,
        boatY + 0.35,
        boatZ + c.localZ * cosY,
      );
    }

    for (let i = 0; i < this.tetheredList.length; i++) {
      const b = this.tetheredList[i];
      const by = buoyHeights[i] ?? 0;
      this.tetheredDebugRings[i].position.set(b.x, by + 0.25, b.z);
    }
  }

  private stepTetheredBuoy(buoy: TetheredColliderState, dt: number): void {
    // 1. Horizontal anchor-chain spring & water drag pulling buoy gently back to anchor
    const ox = buoy.x - buoy.anchorX;
    const oz = buoy.z - buoy.anchorZ;
    const dist = Math.hypot(ox, oz);

    if (dist > 1e-4) {
      // Gentle return spring near anchor + stiffening chain tension as tether pulls taut
      const slackRatio = dist / Math.max(buoy.maxTetherLength, 1.0);
      const springK = 0.65 + (slackRatio > 0.6 ? (slackRatio - 0.6) * 5.5 : 0);
      buoy.vx -= ox * springK * dt;
      buoy.vz -= oz * springK * dt;
    }

    // Hydrodynamic water drag slows knocked buoys smoothly
    const waterDrag = Math.exp(-1.55 * dt);
    buoy.vx *= waterDrag;
    buoy.vz *= waterDrag;

    buoy.x += buoy.vx * dt;
    buoy.z += buoy.vz * dt;

    // Hard anchor chain length limit so buoy never drifts away from its mooring
    const newOx = buoy.x - buoy.anchorX;
    const newOz = buoy.z - buoy.anchorZ;
    const newDist = Math.hypot(newOx, newOz);
    if (newDist > buoy.maxTetherLength) {
      const scale = buoy.maxTetherLength / newDist;
      buoy.x = buoy.anchorX + newOx * scale;
      buoy.z = buoy.anchorZ + newOz * scale;
      // Remove outward radial velocity along taut chain
      const rx = newOx / newDist;
      const rz = newOz / newDist;
      const radialV = buoy.vx * rx + buoy.vz * rz;
      if (radialV > 0) {
        buoy.vx -= rx * radialV * 1.15;
        buoy.vz -= rz * radialV * 1.15;
      }
    }

    // 2. Damped righting pendulum for buoy knock-over impact tilt
    const tiltK = 9.5; // Natural oscillation ~2.0s
    const tiltDamp = 2.1;
    buoy.tiltVelX += (-tiltK * buoy.impactTiltX - tiltDamp * buoy.tiltVelX) * dt;
    buoy.tiltVelZ += (-tiltK * buoy.impactTiltZ - tiltDamp * buoy.tiltVelZ) * dt;
    buoy.impactTiltX = THREE.MathUtils.clamp(
      buoy.impactTiltX + buoy.tiltVelX * dt,
      -MAX_BUOY_TILT_RAD,
      MAX_BUOY_TILT_RAD,
    );
    buoy.impactTiltZ = THREE.MathUtils.clamp(
      buoy.impactTiltZ + buoy.tiltVelZ * dt,
      -MAX_BUOY_TILT_RAD,
      MAX_BUOY_TILT_RAD,
    );
  }

  private testCircleVsSolid(
    cx: number,
    cz: number,
    cr: number,
    solid: SolidCollider,
  ): { nx: number; nz: number; overlap: number } | null {
    if (solid.shape === 'circle') {
      const dx = cx - solid.x;
      const dz = cz - solid.z;
      const minDist = cr + solid.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) return null;
      const dist = Math.sqrt(distSq);
      if (dist > 1e-4) {
        return { nx: dx / dist, nz: dz / dist, overlap: minDist - dist };
      }
      return { nx: 1, nz: 0, overlap: minDist };
    }

    // Circle vs Oriented Bounding Box (OBB)
    const cosY = Math.cos(solid.yaw);
    const sinY = Math.sin(solid.yaw);
    const dx = cx - solid.x;
    const dz = cz - solid.z;

    // World -> Box local coordinates
    const lx = dx * cosY - dz * sinY;
    const lz = dx * sinY + dz * cosY;

    const hw = solid.halfWidth;
    const hd = solid.halfDepth;
    const clx = THREE.MathUtils.clamp(lx, -hw, hw);
    const clz = THREE.MathUtils.clamp(lz, -hd, hd);

    const dlx = lx - clx;
    const dlz = lz - clz;
    const distSq = dlx * dlx + dlz * dlz;
    if (distSq >= cr * cr) return null;

    let nlx: number;
    let nlz: number;
    let overlap: number;

    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      nlx = dlx / dist;
      nlz = dlz / dist;
      overlap = cr - dist;
    } else {
      // Circle center is inside the box: eject along nearest face
      const penX = hw - Math.abs(lx);
      const penZ = hd - Math.abs(lz);
      if (penX < penZ) {
        nlx = lx >= 0 ? 1 : -1;
        nlz = 0;
        overlap = penX + cr;
      } else {
        nlx = 0;
        nlz = lz >= 0 ? 1 : -1;
        overlap = penZ + cr;
      }
    }

    // Rotate outward normal from Box local back to World coordinates
    const nx = nlx * cosY + nlz * sinY;
    const nz = -nlx * sinY + nlz * cosY;
    return { nx, nz, overlap };
  }

  public dispose(): void {
    this.scene.remove(this.debugGroup);
    this.unitCircleGeo.dispose();
    for (const g of this.solidCustomGeos) g.dispose();
    this.solidCustomGeos.length = 0;
    this.boatRingMat.dispose();
    this.tetheredRingMat.dispose();
    this.solidRingMat.dispose();
    this.boatDebugRings.length = 0;
    this.tetheredDebugRings.length = 0;
    this.solidDebugLines.length = 0;
  }
}
