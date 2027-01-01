import type { GestureType, HandState, Vec3 } from '../../types/spatial';
import { FINGERTIP_INDICES } from '../../types/spatial';

export const TRAIL_LENGTH = 14;
/** Trail points are time-gated so 120Hz displays keep the same trail length. */
const TRAIL_INTERVAL_MS = 15;
const DEG = Math.PI / 180;

export type Handedness = 'Left' | 'Right';
export type SynthGesture = Exclude<GestureType, 'none'>;

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Frame-rate independent smoothing factor for time constant `tau` (seconds). */
export function easeFactor(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}

function vecArray(length: number): Vec3[] {
  return Array.from({ length }, () => vec3());
}

export function createHandState(
  id: number,
  handedness: Handedness,
  source: HandState['source'],
): HandState {
  return {
    id,
    handedness,
    active: false,
    confidence: 0,
    source,
    joints: vecArray(21),
    palmCenter: vec3(),
    palmVelocity: vec3(),
    palmSpeed: 0,
    palmNormal: vec3(0, 0, -1),
    pinchPoint: vec3(),
    pinchStrength: 0,
    isPinching: false,
    fistStrength: 0,
    isFist: false,
    justTriggeredFist: false,
    openness: 0,
    isOpenPalm: false,
    gesture: 'none',
    fingertips: vecArray(5),
    fingertipVelocities: vecArray(5),
    fingertipTrails: [[], [], [], [], []],
  };
}

/**
 * Derives palm centre, velocities, normal, pinch point and trails from
 * `hand.joints`. Shared by every source so consumers see identical semantics.
 */
export class HandKinematics {
  private primed = false;
  private lastTrailMs = -Infinity;

  reset(hand: HandState): void {
    this.primed = false;
    this.lastTrailMs = -Infinity;
    hand.palmVelocity.x = hand.palmVelocity.y = hand.palmVelocity.z = 0;
    hand.palmSpeed = 0;
    for (let i = 0; i < 5; i++) {
      const v = hand.fingertipVelocities[i];
      v.x = v.y = v.z = 0;
      hand.fingertipTrails[i].length = 0;
    }
  }

  update(hand: HandState, aspect: number, nowMs: number, dt: number): void {
    const j = hand.joints;
    const palm = hand.palmCenter;
    // Wrist + four knuckles: stable under finger curl.
    const px = (j[0].x + j[5].x + j[9].x + j[13].x + j[17].x) / 5;
    const py = (j[0].y + j[5].y + j[9].y + j[13].y + j[17].y) / 5;
    const pz = (j[0].z + j[5].z + j[9].z + j[13].z + j[17].z) / 5;
    const step = Math.max(dt, 1 / 240);
    const k = easeFactor(step, 0.032);

    if (this.primed) {
      const v = hand.palmVelocity;
      v.x += ((px - palm.x) / step - v.x) * k;
      v.y += ((py - palm.y) / step - v.y) * k;
      v.z += ((pz - palm.z) / step - v.z) * k;
      hand.palmSpeed = Math.hypot(v.x, v.y, v.z);
    }
    palm.x = px;
    palm.y = py;
    palm.z = pz;

    const addPoint = nowMs - this.lastTrailMs >= TRAIL_INTERVAL_MS || nowMs < this.lastTrailMs;
    if (addPoint) this.lastTrailMs = nowMs;
    for (let i = 0; i < 5; i++) {
      const joint = j[FINGERTIP_INDICES[i]];
      const tip = hand.fingertips[i];
      if (this.primed) {
        const v = hand.fingertipVelocities[i];
        v.x += ((joint.x - tip.x) / step - v.x) * k;
        v.y += ((joint.y - tip.y) / step - v.y) * k;
        v.z += ((joint.z - tip.z) / step - v.z) * k;
      }
      tip.x = joint.x;
      tip.y = joint.y;
      tip.z = joint.z;

      const trail = hand.fingertipTrails[i];
      if (addPoint) {
        // Recycle the oldest point as the newest once the trail is full.
        const point = trail.length >= TRAIL_LENGTH ? (trail.pop() as Vec3) : vec3();
        trail.unshift(point);
      }
      if (trail.length > 0) {
        const head = trail[0];
        head.x = tip.x;
        head.y = tip.y;
        head.z = tip.z;
      }
    }

    const thumb = hand.fingertips[0];
    const index = hand.fingertips[1];
    hand.pinchPoint.x = (thumb.x + index.x) / 2;
    hand.pinchPoint.y = (thumb.y + index.y) / 2;
    hand.pinchPoint.z = (thumb.z + index.z) / 2;

    // cross(wrist->index_mcp, wrist->pinky_mcp) in aspect-corrected space,
    // negated for left hands so both palms facing the camera agree.
    const ax = (j[5].x - j[0].x) * aspect;
    const ay = j[5].y - j[0].y;
    const az = j[5].z - j[0].z;
    const bx = (j[17].x - j[0].x) * aspect;
    const by = j[17].y - j[0].y;
    const bz = j[17].z - j[0].z;
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const length = Math.hypot(nx, ny, nz);
    if (length > 1e-6) {
      const s = (hand.handedness === 'Left' ? -1 : 1) / length;
      hand.palmNormal.x = nx * s;
      hand.palmNormal.y = ny * s;
      hand.palmNormal.z = nz * s;
    }
    this.primed = true;
  }
}

/** Continuous gesture blend, so synthesized hands morph instead of popping. */
export interface PoseWeights {
  pinch: number;
  fist: number;
  point: number;
  /** 0 = relaxed/closed fingers, 1 = fully splayed. */
  spread: number;
}

export interface HandPoseOptions {
  /** Position of the anchor in tracking space. */
  position: Vec3;
  handedness: Handedness;
  /** A discrete gesture, or blended weights for animated transitions. */
  gesture: SynthGesture | PoseWeights;
  /** Wrist-to-middle-knuckle length in vertical tracking units. */
  scale: number;
  /** Viewport width / height; keeps hands undistorted on portrait phones. */
  aspect: number;
  /** In-plane rotation (radians, counter-clockwise). */
  roll?: number;
  /** Extra curl applied to every finger, 0..1. */
  curl?: number;
  /** Drives subtle idle sway; pass seconds. */
  time?: number;
  /** 0 places the palm centre at `position`, 1 places the pinch point there. */
  pinchAnchor?: number;
}

// Right hand as seen in a mirror, palm to camera: thumb on the left, fingers up.
// Units: wrist -> middle knuckle = 1. z < 0 is toward the viewer.
const KNUCKLES: ReadonlyArray<readonly [number, number]> = [
  [-0.29, 0.95],
  [0, 1],
  [0.23, 0.94],
  [0.43, 0.8],
];
const PHALANGES: ReadonlyArray<readonly [number, number, number]> = [
  [0.47, 0.28, 0.23],
  [0.52, 0.33, 0.25],
  [0.47, 0.31, 0.24],
  [0.36, 0.22, 0.2],
];
const SPLAY_REST = [3 * DEG, 0, -3 * DEG, -7 * DEG] as const;
const SPLAY_OPEN = [13 * DEG, 1 * DEG, -11 * DEG, -25 * DEG] as const;
const THUMB_OPEN: ReadonlyArray<readonly [number, number, number]> = [
  [-0.3, 0.2, -0.05],
  [-0.56, 0.48, -0.1],
  [-0.78, 0.76, -0.12],
  [-0.95, 1.02, -0.13],
];
const THUMB_FIST: ReadonlyArray<readonly [number, number, number]> = [
  [-0.28, 0.24, -0.14],
  [-0.42, 0.52, -0.34],
  [-0.22, 0.72, -0.52],
  [0.06, 0.74, -0.58],
];
const PINCH_TARGET = [-0.5, 1.28, -0.42] as const;
const PALM_X = (KNUCKLES[0][0] + KNUCKLES[1][0] + KNUCKLES[2][0] + KNUCKLES[3][0]) / 5;
const PALM_Y = (KNUCKLES[0][1] + KNUCKLES[1][1] + KNUCKLES[2][1] + KNUCKLES[3][1]) / 5;

const GESTURE_WEIGHTS: Record<SynthGesture, PoseWeights> = {
  open_palm: { pinch: 0, fist: 0, point: 0, spread: 1 },
  pinch: { pinch: 1, fist: 0, point: 0, spread: 0.45 },
  fist: { pinch: 0, fist: 1, point: 0, spread: 0 },
  point: { pinch: 0, fist: 0, point: 1, spread: 0.2 },
};

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Pulls a joint toward its chain's end effector, for the pinch contact. */
function pull(joint: Vec3, dx: number, dy: number, dz: number, amount: number): void {
  joint.x += dx * amount;
  joint.y += dy * amount;
  joint.z += dz * amount;
}

/** Writes an anatomical 21-joint hand into `out` (allocated once by the caller). */
export function synthesizeHandPose(out: Vec3[], options: HandPoseOptions): Vec3[] {
  const weights =
    typeof options.gesture === 'string' ? GESTURE_WEIGHTS[options.gesture] : options.gesture;
  const { pinch, fist, point, spread } = weights;
  const time = options.time ?? 0;
  const extraCurl = options.curl ?? 0;

  out[0].x = out[0].y = out[0].z = 0;
  for (let i = 0; i < 4; i++) {
    const joint = out[1 + i];
    const thumbIn = Math.max(fist, point * 0.85);
    const breathe = Math.sin(time * 1.3) * 0.012 * i;
    const tuck = (1 - spread) * (1 - thumbIn) * 0.1 * i;
    joint.x = mix(THUMB_OPEN[i][0] + tuck + breathe, THUMB_FIST[i][0], thumbIn);
    joint.y = mix(THUMB_OPEN[i][1] + breathe, THUMB_FIST[i][1], thumbIn);
    joint.z = mix(THUMB_OPEN[i][2], THUMB_FIST[i][2], thumbIn);
  }

  for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4;
    const pinchCurl = f === 0 ? 0.42 : 0.16 + f * 0.07;
    const pointCurl = f === 0 ? 0 : 0.94;
    const sway = 0.035 + 0.03 * Math.sin(time * 1.1 + f * 0.8);
    let curl = sway + (1 - spread) * 0.16 + extraCurl;
    curl = mix(curl, pinchCurl + sway, pinch);
    curl = mix(curl, pointCurl, point);
    curl = clamp(mix(curl, 1, fist), 0, 1);

    const splay =
      mix(SPLAY_REST[f], SPLAY_OPEN[f], spread * (1 - fist)) + Math.sin(time * 0.9 + f) * 0.012;
    const dirX = -Math.sin(splay);
    const dirY = Math.cos(splay);
    const root = out[base];
    root.x = KNUCKLES[f][0];
    root.y = KNUCKLES[f][1];
    root.z = -0.04;
    let bend = 0;
    for (let p = 0; p < 3; p++) {
      bend += curl * (p === 0 ? 78 : p === 1 ? 98 : 58) * DEG;
      const previous = out[base + p];
      const next = out[base + p + 1];
      const length = PHALANGES[f][p];
      next.x = previous.x + dirX * Math.cos(bend) * length;
      next.y = previous.y + dirY * Math.cos(bend) * length;
      next.z = previous.z - Math.sin(bend) * length;
    }
  }

  const contact = pinch * (1 - fist);
  if (contact > 0.001) {
    // Tips stop a finger-width apart, one on either side of the contact.
    const ix = PINCH_TARGET[0] + 0.03 - out[8].x;
    const iy = PINCH_TARGET[1] + 0.03 - out[8].y;
    const iz = PINCH_TARGET[2] - out[8].z;
    pull(out[6], ix, iy, iz, contact * 0.28);
    pull(out[7], ix, iy, iz, contact * 0.66);
    pull(out[8], ix, iy, iz, contact);
    const tx = PINCH_TARGET[0] - 0.03 - out[4].x;
    const ty = PINCH_TARGET[1] - 0.03 - out[4].y;
    const tz = PINCH_TARGET[2] - out[4].z;
    pull(out[2], tx, ty, tz, contact * 0.2);
    pull(out[3], tx, ty, tz, contact * 0.58);
    pull(out[4], tx, ty, tz, contact);
  }

  const mirror = options.handedness === 'Left' ? -1 : 1;
  const roll = (options.roll ?? 0) + Math.sin(time * 0.7) * 0.025;
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  const anchor = options.pinchAnchor ?? 0;
  const originX = mix(PALM_X, (out[4].x + out[8].x) / 2, anchor);
  const originY = mix(PALM_Y, (out[4].y + out[8].y) / 2, anchor);
  const originZ = mix(0, (out[4].z + out[8].z) / 2, anchor);
  const scaleX = options.scale / Math.max(0.2, options.aspect);
  for (let i = 0; i < 21; i++) {
    const joint = out[i];
    const x = (joint.x - originX) * mirror;
    const y = joint.y - originY;
    joint.x = options.position.x + (x * cos - y * sin) * scaleX;
    joint.y = options.position.y + (x * sin + y * cos) * options.scale;
    joint.z = clamp(options.position.z + (joint.z - originZ) * options.scale, -1, 1);
  }
  return out;
}

export interface VirtualHandTarget {
  x: number;
  y: number;
  z: number;
  gesture: SynthGesture;
  /** 0..1 openness expressed when the gesture is an open palm. */
  spread: number;
  /** Partial pinch for continuous control (pitch bend), 0..1. */
  pinchAmount?: number;
  scale: number;
  aspect: number;
  roll?: number;
  /** When omitted, the anchor follows the pinch blend (palm -> fingertips). */
  pinchAnchor?: number;
  confidence: number;
}

/** A persistent synthesized hand with animated gesture transitions. */
export class VirtualHand {
  readonly state: HandState;
  private readonly kinematics = new HandKinematics();
  private readonly weights: PoseWeights = { pinch: 0, fist: 0, point: 0, spread: 0.7 };
  private readonly pose: HandPoseOptions = {
    position: vec3(),
    handedness: 'Right',
    gesture: this.weights,
    scale: 0.3,
    aspect: 1,
    roll: 0,
    time: 0,
    pinchAnchor: 0,
  };
  private fresh = true;

  constructor(id: number, handedness: Handedness, source: HandState['source']) {
    this.state = createHandState(id, handedness, source);
  }

  /** Forgets history so the next update appears in place with no motion streak. */
  reset(): void {
    this.fresh = true;
    this.state.active = false;
    this.state.isPinching = this.state.isFist = this.state.isOpenPalm = false;
    this.state.justTriggeredFist = false;
    this.state.gesture = 'none';
    this.kinematics.reset(this.state);
  }

  update(target: VirtualHandTarget, nowMs: number, dt: number): HandState {
    const hand = this.state;
    const w = this.weights;
    const pinchGoal = target.gesture === 'pinch' ? 1 : (target.pinchAmount ?? 0);
    const fistGoal = target.gesture === 'fist' ? 1 : 0;
    const pointGoal = target.gesture === 'point' ? 1 : 0;
    const k = this.fresh ? 1 : easeFactor(dt, 0.045);
    w.pinch += (pinchGoal - w.pinch) * k;
    w.fist += (fistGoal - w.fist) * k;
    w.point += (pointGoal - w.point) * k;
    w.spread += (target.spread - w.spread) * k;
    this.fresh = false;

    const pose = this.pose;
    pose.position.x = target.x;
    pose.position.y = target.y;
    pose.position.z = target.z;
    pose.handedness = hand.handedness;
    pose.scale = target.scale;
    pose.aspect = target.aspect;
    pose.roll = target.roll ?? 0;
    pose.time = nowMs / 1000;
    pose.pinchAnchor = target.pinchAnchor ?? w.pinch;
    synthesizeHandPose(hand.joints, pose);
    this.kinematics.update(hand, target.aspect, nowMs, dt);

    hand.active = true;
    hand.confidence = target.confidence;
    hand.pinchStrength = clamp(w.pinch, 0, 1);
    hand.fistStrength = clamp(w.fist, 0, 1);
    // State flags follow intent immediately; only the visible pose eases.
    hand.isFist = target.gesture === 'fist';
    hand.isPinching = !hand.isFist && (target.gesture === 'pinch' || pinchGoal > 0.72);
    hand.openness = clamp(w.spread * (1 - w.fist) * (1 - w.pinch * 0.55), 0, 1);
    hand.isOpenPalm = target.gesture === 'open_palm' && !hand.isPinching && target.spread > 0.65;
    hand.justTriggeredFist = false;
    hand.gesture = hand.isFist
      ? 'fist'
      : hand.isPinching
        ? 'pinch'
        : hand.isOpenPalm
          ? 'open_palm'
          : target.gesture === 'point'
            ? 'point'
            : 'none';
    return hand;
  }
}
