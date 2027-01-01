import type { HandState } from '../../types/spatial';
import { VirtualHand, clamp, easeFactor, type Handedness, type VirtualHandTarget } from './handPoseSynth';
import { OneEuroFilter } from './oneEuroFilter';

const W = 64;
const H = 48;
const PIXELS = W * H;
/** Luminance change (0..255) below which a pixel counts as sensor noise. */
const NOISE_FLOOR = 11;
/** Fraction of changed pixels above which the frame is a flash / camera bump. */
const GLOBAL_CHANGE = 0.62;
/** Mean above-noise energy per pixel needed to treat motion as a hand. */
const MIN_ENERGY = 0.16;
const HOLD_MS = 1100;
const FADE_MS = 350;
const MAX_MOTION_GAP_MS = 250;

interface Blob {
  mass: number;
  /** Centroid in camera pixels. */
  x: number;
  y: number;
  /** RMS radius as a fraction of frame height. */
  radius: number;
}

interface FlowSlot {
  hand: VirtualHand;
  filterX: OneEuroFilter;
  filterY: OneEuroFilter;
  filterSpread: OneEuroFilter;
  /** Displayed (per-render-frame) position easing toward the filtered one. */
  x: number;
  y: number;
  lastSeenMs: number;
  target: VirtualHandTarget;
}

function createSlot(id: number, handedness: Handedness): FlowSlot {
  return {
    hand: new VirtualHand(id, handedness, 'optical_flow'),
    filterX: new OneEuroFilter({ minCutoff: 1.3, beta: 2.2 }),
    filterY: new OneEuroFilter({ minCutoff: 1.3, beta: 2.2 }),
    filterSpread: new OneEuroFilter({ minCutoff: 0.9, beta: 0.6 }),
    x: 0,
    y: 0,
    lastSeenMs: -Infinity,
    target: {
      x: 0,
      y: 0,
      z: 0,
      gesture: 'open_palm',
      spread: 0.7,
      scale: 0.22,
      aspect: 1,
      confidence: 0,
    },
  };
}

/**
 * Motion-energy tracker used while MediaPipe downloads. It differences tiny
 * 64x48 frames, so it locates *moving* things; it cannot see finger shape and
 * therefore only ever reports open hands (never a pinch or fist).
 */
export class OpticalFlowTracker {
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private readonly previous = new Uint8Array(PIXELS);
  private readonly energy = new Float32Array(PIXELS);
  private readonly difference = new Float32Array(PIXELS);
  private hasPrevious = false;
  private lastVideoTime = -1;
  private lastFrameMs = 0;
  private twoHandScore = 0;
  private readonly left = createSlot(101, 'Left');
  private readonly right = createSlot(102, 'Right');
  private readonly blobA: Blob = { mass: 0, x: 0, y: 0, radius: 0 };
  private readonly blobB: Blob = { mass: 0, x: 0, y: 0, radius: 0 };
  private readonly output: HandState[] = [];

  /** `aspect` is the on-screen viewport aspect, used for hand proportions. */
  update(video: HTMLVideoElement, nowMs: number, dt: number, aspect: number): HandState[] {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      const sampleDt = clamp((nowMs - this.lastFrameMs) / 1000, 1 / 120, 0.25);
      const contiguous = nowMs - this.lastFrameMs < MAX_MOTION_GAP_MS;
      this.lastFrameMs = nowMs;
      if (this.accumulateMotion(video, sampleDt) && contiguous) {
        this.locateHands(video.videoWidth / video.videoHeight, nowMs, sampleDt);
      }
    }
    this.output.length = 0;
    this.emit(this.left, nowMs, dt, aspect);
    this.emit(this.right, nowMs, dt, aspect);
    return this.output;
  }

  reset(): void {
    this.hasPrevious = false;
    this.lastVideoTime = -1;
    this.lastFrameMs = 0;
    this.twoHandScore = 0;
    this.energy.fill(0);
    this.output.length = 0;
    this.releaseSlot(this.left);
    this.releaseSlot(this.right);
  }

  private releaseSlot(slot: FlowSlot): void {
    slot.hand.reset();
    slot.filterX.reset();
    slot.filterY.reset();
    slot.filterSpread.reset();
    slot.lastSeenMs = -Infinity;
  }

  /** Returns false when the frame carries no usable motion. */
  private accumulateMotion(video: HTMLVideoElement, dt: number): boolean {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = W;
      this.canvas.height = H;
      this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    const context = this.context;
    if (!context) return false;
    let data: Uint8ClampedArray;
    try {
      context.drawImage(video, 0, 0, W, H);
      data = context.getImageData(0, 0, W, H).data;
    } catch {
      return false;
    }

    const { previous, difference, energy } = this;
    let sum = 0;
    for (let i = 0, p = 0; i < PIXELS; i++, p += 4) {
      const luma = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      const delta = luma - previous[i];
      previous[i] = luma;
      difference[i] = delta;
      sum += delta;
    }
    if (!this.hasPrevious) {
      this.hasPrevious = true;
      return false;
    }
    // Removing the mean change cancels auto-exposure drift.
    const mean = sum / PIXELS;
    let changed = 0;
    let fresh = 0;
    for (let i = 0; i < PIXELS; i++) {
      const magnitude = Math.abs(difference[i] - mean) - NOISE_FLOOR;
      difference[i] = magnitude > 0 ? magnitude : 0;
      if (magnitude > 0) {
        changed++;
        fresh += magnitude;
      }
    }
    if (changed > PIXELS * GLOBAL_CHANGE) {
      energy.fill(0);
      return false;
    }
    // A short energy tail bridges the gap between leading and trailing edges.
    const keep = Math.exp(-dt / 0.07);
    for (let i = 0; i < PIXELS; i++) energy[i] = energy[i] * keep + difference[i];
    return fresh / PIXELS > MIN_ENERGY;
  }

  /** Centroid of columns [x0, x1), refined with a mean-shift window. */
  private measure(out: Blob, x0: number, x1: number): void {
    const energy = this.energy;
    let mass = 0;
    let sx = 0;
    let sy = 0;
    for (let y = 0; y < H; y++) {
      for (let x = x0; x < x1; x++) {
        const e = energy[y * W + x];
        mass += e;
        sx += e * x;
        sy += e * y;
      }
    }
    out.mass = mass;
    if (mass <= 0) return;
    let cx = sx / mass;
    let cy = sy / mass;
    let variance = 0;
    const window = H * 0.36;
    for (let pass = 0; pass < 3; pass++) {
      let m = 0;
      let mx = 0;
      let my = 0;
      let mr = 0;
      const yStart = Math.max(0, Math.floor(cy - window));
      const yEnd = Math.min(H, Math.ceil(cy + window));
      const xStart = Math.max(x0, Math.floor(cx - window));
      const xEnd = Math.min(x1, Math.ceil(cx + window));
      for (let y = yStart; y < yEnd; y++) {
        for (let x = xStart; x < xEnd; x++) {
          const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          const falloff = 1 - d2 / (window * window);
          if (falloff <= 0) continue;
          const e = energy[y * W + x] * falloff;
          m += e;
          mx += e * x;
          my += e * y;
          mr += e * d2;
        }
      }
      if (m <= 0) break;
      cx = mx / m;
      cy = my / m;
      variance = mr / m;
    }
    out.x = cx;
    out.y = cy;
    out.radius = Math.sqrt(variance) / H;
  }

  private locateHands(videoAspect: number, nowMs: number, dt: number): void {
    // Camera frames are unmirrored: the camera's right half is the screen's left.
    const half = W / 2;
    const onScreenRight = this.blobA;
    const onScreenLeft = this.blobB;
    this.measure(onScreenRight, 0, half);
    this.measure(onScreenLeft, half, W);
    const total = onScreenRight.mass + onScreenLeft.mass;
    if (total <= 0) return;

    let centre = 0;
    for (let y = 0; y < H; y++) {
      for (let x = half - 5; x < half + 5; x++) centre += this.energy[y * W + x];
    }
    const balanced = Math.min(onScreenRight.mass, onScreenLeft.mass) / total > 0.24;
    const separated = onScreenLeft.x - onScreenRight.x > W * 0.34;
    const twoSided = balanced && separated && centre / total < 0.2;
    this.twoHandScore = clamp(this.twoHandScore + (twoSided ? dt * 6 : -dt * 2), 0, 1);

    if (this.twoHandScore > 0.5) {
      if (onScreenRight.mass / total > 0.15) this.feed(this.right, onScreenRight, videoAspect, nowMs, dt);
      if (onScreenLeft.mass / total > 0.15) this.feed(this.left, onScreenLeft, videoAspect, nowMs, dt);
      return;
    }

    const single = this.blobA;
    this.measure(single, 0, W);
    const x = (0.5 - (single.x + 0.5) / W) * 2;
    const rightAge = nowMs - this.right.lastSeenMs;
    const leftAge = nowMs - this.left.lastSeenMs;
    let slot = x >= 0 ? this.right : this.left;
    // Keep feeding the hand already being followed when it crosses the middle.
    const recent = rightAge <= leftAge ? this.right : this.left;
    if (Math.min(rightAge, leftAge) < HOLD_MS && Math.abs(recent.filterX.value - x) < 0.7) {
      slot = recent;
    }
    this.feed(slot, single, videoAspect, nowMs, dt);
  }

  private feed(slot: FlowSlot, blob: Blob, videoAspect: number, nowMs: number, dt: number): void {
    const x = clamp((0.5 - (blob.x + 0.5) / W) * 2, -1, 1);
    const y = clamp((0.5 - (blob.y + 0.5) / H) * 2, -1, 1);
    if (nowMs - slot.lastSeenMs > HOLD_MS) {
      this.releaseSlot(slot);
      slot.x = x;
      slot.y = y;
    }
    slot.filterX.filter(x, dt);
    slot.filterY.filter(y, dt);
    // Broad motion reads as a splayed hand, tight motion as a relaxed one.
    const openness = clamp((blob.radius * Math.sqrt(videoAspect / (W / H)) - 0.08) / 0.15, 0, 1);
    slot.filterSpread.filter(openness, dt);
    slot.lastSeenMs = nowMs;
  }

  private emit(slot: FlowSlot, nowMs: number, dt: number, aspect: number): void {
    const age = nowMs - slot.lastSeenMs;
    if (age > HOLD_MS) {
      if (slot.hand.state.active) this.releaseSlot(slot);
      return;
    }
    const k = easeFactor(dt, 0.035);
    slot.x += (slot.filterX.value - slot.x) * k;
    slot.y += (slot.filterY.value - slot.y) * k;
    const target = slot.target;
    const portrait = Math.min(1, aspect * 1.35);
    target.x = slot.x;
    target.y = slot.y;
    target.spread = 0.55 + 0.45 * clamp(slot.filterSpread.value, 0, 1);
    target.scale = (0.24 + 0.08 * clamp(slot.filterSpread.value, 0, 1)) * portrait;
    target.aspect = aspect;
    target.roll = clamp(-slot.filterX.velocity * 0.12, -0.35, 0.35);
    target.confidence = 0.55 * clamp((HOLD_MS - age) / FADE_MS, 0, 1);
    this.output.push(slot.hand.update(target, nowMs, dt));
  }
}
