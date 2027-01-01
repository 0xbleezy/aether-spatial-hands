import type { HandState, WorldId } from '../../types/spatial';
import {
  VirtualHand,
  clamp,
  easeFactor,
  type Handedness,
  type SynthGesture,
  type VirtualHandTarget,
} from './handPoseSynth';

export type SculptorTouchMode = 'draw' | 'orbit';
/** Deltas in tracking units (2 = full viewport, y up); zoom is logarithmic, + = closer. */
export type OrbitDeltaCallback = (dx: number, dy: number, zoomDelta: number) => void;

const HOLD_TO_PINCH_MS = 380;
/** The swarm's helix nest is its signature move, so it engages a beat sooner. */
const HOLD_TO_NEST_MS = 360;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_RADIUS = 0.2;
const TAP_MAX_MS = 260;
const TAP_MAX_TRAVEL = 0.06;
const STILL_RADIUS = 0.04;
/** Delay before a stroke starts, so a second finger can turn it into an orbit. */
const DRAW_ARM_MS = 70;
const PULSE_MS = 420;
const PULSE_COOLDOWN_MS = 300;
const OPEN_PALM_MS = 900;
/** Released hands coast briefly so worlds observe the release and its velocity. */
const LINGER_MS = 140;
const SAMPLE_COUNT = 12;
const VELOCITY_WINDOW_MS = 90;
const VELOCITY_STALE_MS = 70;
const UI_SELECTOR = 'button,a,input,select,textarea,label,[role="button"],[data-no-track]';

/** Worlds where a double tap is a fist. */
function isFistWorld(world: WorldId): boolean {
  return world !== 'sculptor' && world !== 'telekinesis';
}

/** Ring buffer of pointer samples with a least-squares velocity estimate. */
class VelocityEstimator {
  vx = 0;
  vy = 0;
  private readonly xs = new Float64Array(SAMPLE_COUNT);
  private readonly ys = new Float64Array(SAMPLE_COUNT);
  private readonly ts = new Float64Array(SAMPLE_COUNT);
  private head = 0;
  private count = 0;

  reset(): void {
    this.count = this.head = 0;
    this.vx = this.vy = 0;
  }

  add(x: number, y: number, t: number): void {
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.ts[this.head] = t;
    this.head = (this.head + 1) % SAMPLE_COUNT;
    this.count = Math.min(this.count + 1, SAMPLE_COUNT);
  }

  /** Updates `vx`/`vy` in units/sec; zero if the pointer has come to rest. */
  estimate(nowMs: number): void {
    this.vx = this.vy = 0;
    if (this.count < 2) return;
    const newest = (this.head + SAMPLE_COUNT - 1) % SAMPLE_COUNT;
    const origin = this.ts[newest];
    if (nowMs - origin > VELOCITY_STALE_MS) return;
    let n = 0;
    let st = 0;
    let sx = 0;
    let sy = 0;
    let stt = 0;
    let stx = 0;
    let sty = 0;
    for (let i = 0; i < this.count; i++) {
      const k = (newest + SAMPLE_COUNT - i) % SAMPLE_COUNT;
      const t = (this.ts[k] - origin) / 1000;
      if (-t * 1000 > VELOCITY_WINDOW_MS) break;
      n++;
      st += t;
      sx += this.xs[k];
      sy += this.ys[k];
      stt += t * t;
      stx += t * this.xs[k];
      sty += t * this.ys[k];
    }
    const denominator = n * stt - st * st;
    if (n < 2 || denominator < 1e-7) return;
    this.vx = clamp((n * stx - st * sx) / denominator, -12, 12);
    this.vy = clamp((n * sty - st * sy) / denominator, -12, 12);
  }
}

interface PointerSlot {
  pointerId: number | null;
  hand: VirtualHand;
  velocity: VelocityEstimator;
  x: number;
  y: number;
  downX: number;
  downY: number;
  downMs: number;
  /** Greatest distance from the press point, in aspect-corrected units. */
  travel: number;
  stillX: number;
  stillY: number;
  stillSinceMs: number;
  /** Right button or Shift. */
  modifier: boolean;
  heldPinch: boolean;
  openPalm: boolean;
  /** Slow-building pinch from holding still, for synth pitch bend. */
  bend: number;
  anchor: number;
  releasedMs: number;
  target: VirtualHandTarget;
}

function createSlot(id: number, handedness: Handedness): PointerSlot {
  return {
    pointerId: null,
    hand: new VirtualHand(id, handedness, 'pointer'),
    velocity: new VelocityEstimator(),
    x: 0,
    y: 0,
    downX: 0,
    downY: 0,
    downMs: 0,
    travel: 0,
    stillX: 0,
    stillY: 0,
    stillSinceMs: 0,
    modifier: false,
    heldPinch: false,
    openPalm: false,
    bend: 0,
    anchor: 0,
    releasedMs: -Infinity,
    target: {
      x: 0,
      y: 0,
      z: 0,
      gesture: 'open_palm',
      spread: 1,
      scale: 0.3,
      aspect: 1,
      confidence: 1,
    },
  };
}

/**
 * Turns touches / mouse input into virtual 21-joint hands. All timestamps are
 * on the `performance.now()` timeline, as is the `nowMs` passed to `getHands`.
 */
export class PointerFallbackController {
  private world: WorldId = 'plasma';
  private sculptorMode: SculptorTouchMode = 'draw';
  private orbitCallback: OrbitDeltaCallback | null = null;
  private detachCurrent: (() => void) | null = null;
  private left = 0;
  private top = 0;
  private width = 1;
  private height = 1;
  /** Slot 0 is the first finger down, slot 1 the second. */
  private readonly slots: readonly [PointerSlot, PointerSlot] = [
    createSlot(201, 'Right'),
    createSlot(202, 'Left'),
  ];
  private readonly output: HandState[] = [];
  private depth = 0;
  /** After a two-finger orbit, the remaining finger must lift before drawing. */
  private orbitLatched = false;
  private lastTapMs = -Infinity;
  private lastTapX = 0;
  private lastTapY = 0;
  private pulsePending = false;
  private pulseStartMs = -Infinity;
  private openPalmUntilMs = -Infinity;

  attach(element: HTMLElement): () => void {
    this.detachCurrent?.();

    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      this.left = rect.left;
      this.top = rect.top;
      this.width = Math.max(1, rect.width);
      this.height = Math.max(1, rect.height);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);

    const style = element.style;
    const savedTouchAction = style.touchAction;
    const savedUserSelect = style.userSelect;
    style.touchAction = 'none';
    style.userSelect = 'none';
    style.setProperty('-webkit-user-select', 'none');
    style.setProperty('-webkit-touch-callout', 'none');

    const abort = new AbortController();
    const signal = abort.signal;
    const active = { signal, passive: false };
    const block = (event: Event): void => {
      if (event.cancelable) event.preventDefault();
    };
    const cancelAll = (): void => this.cancelAll();
    element.addEventListener('pointerdown', (e) => this.onDown(e, element), active);
    element.addEventListener('pointermove', (e) => this.onMove(e), active);
    element.addEventListener('pointerup', (e) => this.onUp(e), { signal });
    element.addEventListener('pointercancel', (e) => this.onUp(e), { signal });
    element.addEventListener('lostpointercapture', (e) => this.onUp(e), { signal });
    element.addEventListener('wheel', (e) => this.onWheel(e), active);
    element.addEventListener('contextmenu', block, { signal });
    // iOS Safari ignores touch-action for page pinch-zoom and rubber-banding.
    element.addEventListener('touchmove', block, active);
    element.addEventListener('gesturestart', block, active);
    element.addEventListener('gesturechange', block, active);
    window.addEventListener('resize', measure, { signal });
    window.addEventListener('orientationchange', measure, { signal });
    window.addEventListener('blur', cancelAll, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) cancelAll();
      },
      { signal },
    );

    const detach = (): void => {
      if (this.detachCurrent !== detach) return;
      this.detachCurrent = null;
      abort.abort();
      observer?.disconnect();
      style.touchAction = savedTouchAction;
      style.userSelect = savedUserSelect;
      style.removeProperty('-webkit-user-select');
      style.removeProperty('-webkit-touch-callout');
      this.reset();
    };
    this.detachCurrent = detach;
    return detach;
  }

  setActiveWorld(world: WorldId): void {
    if (world === this.world) return;
    this.world = world;
    this.reset();
  }

  setSculptorTouchMode(mode: SculptorTouchMode): void {
    this.sculptorMode = mode;
  }

  setOrbitCallback(callback: OrbitDeltaCallback | null): void {
    this.orbitCallback = callback;
  }

  /** Plays one fist pulse at the current or most recent pointer position. */
  triggerVirtualFistPulse(): void {
    const now = performance.now();
    if (now - this.pulseStartMs < PULSE_COOLDOWN_MS) return;
    this.pulsePending = true;
    this.pulseStartMs = now;
  }

  /** Shows an open palm briefly (the telekinesis freeze gesture). */
  triggerVirtualOpenPalm(durationMs = OPEN_PALM_MS): void {
    this.openPalmUntilMs = performance.now() + durationMs;
  }

  hasActivePointers(): boolean {
    return this.slots[0].pointerId !== null || this.slots[1].pointerId !== null;
  }

  /** Cached width / height of the attached element, or null when detached. */
  getViewportAspect(): number | null {
    return this.detachCurrent ? this.width / this.height : null;
  }

  /** Call once per frame. The returned array and its hands are reused. */
  getHands(nowMs: number, dt: number): HandState[] {
    const output = this.output;
    output.length = 0;
    const [first, second] = this.slots;
    const pulsing = this.pulsePending || nowMs - this.pulseStartMs < PULSE_MS;
    const showPalm = nowMs < this.openPalmUntilMs;

    if (this.isOrbiting()) {
      // Two-finger / orbit input steers the view and must not show up as hands.
      for (const slot of this.slots) {
        if (slot.hand.state.active) slot.hand.reset();
      }
      if (pulsing) output.push(this.updateOverlay(first, 'fist', nowMs, dt));
      return output;
    }

    for (const slot of this.slots) {
      const down = slot.pointerId !== null;
      if (slot === first && pulsing) {
        output.push(this.updateOverlay(slot, 'fist', nowMs, dt));
      } else if (slot === first && showPalm && !down && second.pointerId === null) {
        output.push(this.updateOverlay(slot, 'open_palm', nowMs, dt));
      } else if (down) {
        output.push(this.updatePressed(slot, showPalm, nowMs, dt));
      } else if (nowMs - slot.releasedMs < LINGER_MS && slot.hand.state.active) {
        output.push(this.updateReleased(slot, nowMs, dt));
      } else if (slot.hand.state.active) {
        slot.hand.reset();
      }
    }
    return output;
  }

  reset(): void {
    for (const slot of this.slots) {
      slot.pointerId = null;
      slot.releasedMs = -Infinity;
      slot.hand.reset();
    }
    this.output.length = 0;
    this.orbitLatched = false;
    this.pulsePending = false;
    this.pulseStartMs = this.openPalmUntilMs = this.lastTapMs = -Infinity;
  }

  dispose(): void {
    this.detachCurrent?.();
    this.orbitCallback = null;
    this.reset();
  }

  // ---- Hand synthesis ------------------------------------------------------

  private isOrbiting(): boolean {
    if (this.world !== 'sculptor' || !this.hasActivePointers()) return false;
    return (
      this.sculptorMode === 'orbit' ||
      this.orbitLatched ||
      this.slots[0].modifier ||
      this.slots[1].modifier
    );
  }

  private place(slot: PointerSlot, anchorGoal: number, dt: number): VirtualHandTarget {
    const target = slot.target;
    const aspect = this.width / this.height;
    slot.anchor += (anchorGoal - slot.anchor) * easeFactor(dt, 0.05);
    target.x = slot.x;
    target.y = slot.y;
    target.z = this.depth;
    target.aspect = aspect;
    target.scale = 0.3 * Math.min(1, aspect * 1.35);
    target.pinchAnchor = slot.anchor;
    target.pinchAmount = 0;
    target.spread = 1;
    target.gesture = 'open_palm';
    target.confidence = 1;
    target.roll = clamp(-slot.velocity.vx * 0.05, -0.3, 0.3);
    return target;
  }

  private updateOverlay(
    slot: PointerSlot,
    gesture: SynthGesture,
    nowMs: number,
    dt: number,
  ): HandState {
    slot.velocity.estimate(nowMs);
    const target = this.place(slot, 0, dt);
    target.gesture = gesture;
    const hand = slot.hand.update(target, nowMs, dt);
    if (gesture === 'fist' && this.pulsePending) {
      this.pulsePending = false;
      // Restart the window so a slow frame cannot swallow the pulse.
      this.pulseStartMs = nowMs;
      hand.justTriggeredFist = true;
      hand.fistStrength = 1;
    }
    return hand;
  }

  private updatePressed(
    slot: PointerSlot,
    showPalm: boolean,
    nowMs: number,
    dt: number,
  ): HandState {
    slot.velocity.estimate(nowMs);
    const stillMs = nowMs - slot.stillSinceMs;
    let gesture: SynthGesture = 'open_palm';
    let spread = 1;
    let bend = 0;
    let anchor = 0;

    switch (this.world) {
      // One finger is an open hand: portals charge, discs tilt, the polytope
      // spins, the flock follows. Holding still (or the right button) pinches:
      // the portal is carried, jets fire, hyperspace turns, the helix forms.
      // Two fingers are always two open hands, so paired effects can engage.
      case 'plasma':
      case 'portal':
      case 'blackhole':
      case 'prism':
      case 'biolum': {
        const alone = this.slots[0].pointerId === null || this.slots[1].pointerId === null;
        const holdMs = this.world === 'biolum' ? HOLD_TO_NEST_MS : HOLD_TO_PINCH_MS;
        if (alone && stillMs > holdMs) slot.heldPinch = true;
        if (!alone) {
          slot.heldPinch = false;
          // Lifting the other finger must not instantly read as a long hold.
          if (this.world !== 'plasma') slot.stillSinceMs = nowMs;
        }
        if (slot.heldPinch || slot.modifier) gesture = 'pinch';
        anchor = gesture === 'pinch' ? 1 : 0;
        break;
      }
      case 'sculptor':
        anchor = 1;
        if (nowMs - slot.downMs > DRAW_ARM_MS || slot.travel > 0.03) gesture = 'pinch';
        else spread = 0.45;
        break;
      case 'telekinesis':
        if (slot.openPalm || showPalm) break;
        gesture = 'pinch';
        anchor = 1;
        break;
      case 'synth': {
        const holding = stillMs > 260;
        slot.bend = clamp(slot.bend + (holding ? dt / 0.9 : -dt / 0.35), 0, 1);
        if (slot.modifier) gesture = 'pinch';
        else bend = slot.bend;
        // The drone hand's horizontal position plays its openness (filter sweep).
        if (slot.hand.state.handedness === 'Left') {
          bend = 0;
          spread = clamp(0.55 + slot.x * 0.55, 0.1, 1);
        }
        break;
      }
    }

    const target = this.place(slot, anchor, dt);
    target.gesture = gesture;
    target.spread = spread;
    target.pinchAmount = bend;
    const hand = slot.hand.update(target, nowMs, dt);
    // The event-rate estimator is more accurate than differencing frames.
    hand.palmVelocity.x = slot.velocity.vx;
    hand.palmVelocity.y = slot.velocity.vy;
    hand.palmSpeed = Math.hypot(hand.palmVelocity.x, hand.palmVelocity.y, hand.palmVelocity.z);
    return hand;
  }

  private updateReleased(slot: PointerSlot, nowMs: number, dt: number): HandState {
    const decay = 1 - clamp((nowMs - slot.releasedMs) / LINGER_MS, 0, 1);
    const { vx, vy } = slot.velocity;
    slot.x = clamp(slot.x + vx * decay * dt, -1.2, 1.2);
    slot.y = clamp(slot.y + vy * decay * dt, -1.2, 1.2);
    const target = this.place(slot, slot.anchor, dt);
    target.spread = 0.5; // Relaxed, so a release never reads as an open-palm gesture.
    target.confidence = decay;
    const hand = slot.hand.update(target, nowMs, dt);
    // Every tip carries the throw: unfurling fingers must not skew it.
    hand.palmVelocity.x = vx;
    hand.palmVelocity.y = vy;
    hand.palmVelocity.z = 0;
    hand.palmSpeed = Math.hypot(vx, vy);
    for (const v of hand.fingertipVelocities) {
      v.x = vx;
      v.y = vy;
      v.z = 0;
    }
    return hand;
  }

  // ---- Input ---------------------------------------------------------------

  private toX(clientX: number): number {
    return clamp(((clientX - this.left) / this.width) * 2 - 1, -1.1, 1.1);
  }

  private toY(clientY: number): number {
    return clamp(1 - ((clientY - this.top) / this.height) * 2, -1.1, 1.1);
  }

  /** Distance with x scaled so equal values mean equal physical travel. */
  private distance(dx: number, dy: number): number {
    return Math.hypot((dx * this.width) / this.height, dy);
  }

  private findSlot(pointerId: number): PointerSlot | null {
    for (const slot of this.slots) if (slot.pointerId === pointerId) return slot;
    return null;
  }

  private onDown(event: PointerEvent, element: HTMLElement): void {
    const origin = event.target;
    if (origin instanceof Element && origin !== element && origin.closest(UI_SELECTOR)) return;
    if (this.findSlot(event.pointerId)) return;
    const slot = this.slots[0].pointerId === null ? this.slots[0] : this.slots[1];
    if (slot.pointerId !== null) return; // Third finger.
    const other = slot === this.slots[0] ? this.slots[1] : this.slots[0];
    if (event.pointerType === 'mouse') event.preventDefault();
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // Capture is an enhancement; the pointer may already be gone.
    }

    const now = performance.now();
    const x = this.toX(event.clientX);
    const y = this.toY(event.clientY);
    const alone = other.pointerId === null;
    const handedness: Handedness = !alone
      ? other.hand.state.handedness === 'Right'
        ? 'Left'
        : 'Right'
      : this.world === 'synth' || this.world === 'prism' || x >= 0
        ? 'Right'
        : 'Left';
    slot.hand.reset();
    slot.hand.state.handedness = handedness;
    slot.pointerId = event.pointerId;
    slot.x = slot.downX = slot.stillX = x;
    slot.y = slot.downY = slot.stillY = y;
    slot.downMs = slot.stillSinceMs = now;
    slot.travel = 0;
    slot.modifier = event.button === 2 || event.shiftKey;
    slot.heldPinch = slot.openPalm = false;
    slot.bend = 0;
    slot.anchor =
      this.world === 'sculptor' || this.world === 'telekinesis' || slot.modifier ? 1 : 0;
    slot.velocity.reset();
    slot.velocity.add(x, y, now);
    if (!alone && this.world === 'sculptor') this.orbitLatched = true;

    const doubleTap =
      alone &&
      now - this.lastTapMs < DOUBLE_TAP_MS &&
      this.distance(x - this.lastTapX, y - this.lastTapY) < DOUBLE_TAP_RADIUS;
    this.lastTapMs = -Infinity;
    if (!doubleTap) return;
    if (isFistWorld(this.world)) {
      this.triggerVirtualFistPulse();
    } else if (this.world === 'telekinesis') {
      slot.openPalm = true;
      slot.anchor = 0;
      this.triggerVirtualOpenPalm();
    }
  }

  private onMove(event: PointerEvent): void {
    const slot = this.findSlot(event.pointerId);
    if (!slot) return;
    const now = performance.now();
    const x = this.toX(event.clientX);
    const y = this.toY(event.clientY);
    if (event.pointerType === 'mouse') {
      slot.modifier = (event.buttons & 2) !== 0 || event.shiftKey;
    }
    if (this.isOrbiting()) this.orbit(slot, x, y);
    slot.x = x;
    slot.y = y;
    slot.velocity.add(x, y, now);
    slot.travel = Math.max(slot.travel, this.distance(x - slot.downX, y - slot.downY));
    if (this.distance(x - slot.stillX, y - slot.stillY) > STILL_RADIUS) {
      slot.stillX = x;
      slot.stillY = y;
      slot.stillSinceMs = now;
    }
  }

  private orbit(slot: PointerSlot, x: number, y: number): void {
    if (!this.orbitCallback) return;
    const other = slot === this.slots[0] ? this.slots[1] : this.slots[0];
    if (other.pointerId === null) {
      this.orbitCallback(x - slot.x, y - slot.y, 0);
      return;
    }
    // Each finger moves the midpoint by half its own delta.
    const before = this.distance(slot.x - other.x, slot.y - other.y);
    const after = this.distance(x - other.x, y - other.y);
    const zoom = before > 0.05 && after > 0.05 ? Math.log(after / before) : 0;
    this.orbitCallback((x - slot.x) / 2, (y - slot.y) / 2, zoom);
  }

  private onUp(event: PointerEvent): void {
    const slot = this.findSlot(event.pointerId);
    if (!slot) return;
    const now = performance.now();
    slot.velocity.estimate(now);
    slot.pointerId = null;
    slot.releasedMs = now;
    const tapped =
      event.type === 'pointerup' &&
      now - slot.downMs < TAP_MAX_MS &&
      slot.travel < TAP_MAX_TRAVEL &&
      !this.hasActivePointers();
    this.lastTapMs = tapped ? now : -Infinity;
    this.lastTapX = slot.x;
    this.lastTapY = slot.y;
    if (!this.hasActivePointers()) this.orbitLatched = false;
  }

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    const pixels = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const amount = clamp(-pixels * 0.0016, -0.25, 0.25);
    if (this.world === 'sculptor') this.orbitCallback?.(0, 0, amount);
    else this.depth = clamp(this.depth - amount, -0.8, 0.8); // Scroll up = nearer.
  }

  private cancelAll(): void {
    const now = performance.now();
    for (const slot of this.slots) {
      if (slot.pointerId === null) continue;
      slot.pointerId = null;
      slot.velocity.reset();
      slot.releasedMs = now;
    }
    this.orbitLatched = false;
    this.lastTapMs = -Infinity;
  }
}
