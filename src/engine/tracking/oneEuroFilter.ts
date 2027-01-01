import type { Vec3 } from '../../types/spatial';

export interface OneEuroOptions {
  /** Cutoff (Hz) at rest. Lower = steadier when still. */
  minCutoff?: number;
  /** Cutoff gain per unit/sec of speed. Higher = less lag on fast motion. */
  beta?: number;
  /** Cutoff (Hz) for the speed estimate. */
  dCutoff?: number;
}

const DEFAULT_MIN_CUTOFF = 1.7;
const DEFAULT_BETA = 4.5;
const DEFAULT_D_CUTOFF = 2.2;

/** Exponential smoothing factor for a first-order low-pass at `cutoff` Hz. */
function smoothing(cutoff: number, dt: number): number {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}

function safeDt(dt: number): number {
  return dt > 1 / 500 ? Math.min(dt, 0.25) : 1 / 500;
}

/** Scalar One-Euro filter (Casiez et al. 2012). `dt` is in seconds. */
export class OneEuroFilter {
  value = 0;
  /** Filtered derivative in units/sec. */
  velocity = 0;
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private primed = false;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? DEFAULT_MIN_CUTOFF;
    this.beta = options.beta ?? DEFAULT_BETA;
    this.dCutoff = options.dCutoff ?? DEFAULT_D_CUTOFF;
  }

  filter(raw: number, dt: number): number {
    if (!this.primed) {
      this.primed = true;
      this.value = raw;
      this.velocity = 0;
      return raw;
    }
    const step = safeDt(dt);
    this.velocity += ((raw - this.value) / step - this.velocity) * smoothing(this.dCutoff, step);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.velocity);
    this.value += (raw - this.value) * smoothing(cutoff, step);
    return this.value;
  }

  reset(): void {
    this.primed = false;
    this.velocity = 0;
  }
}

/**
 * One-Euro filter for points. All axes share one cutoff driven by the vector
 * speed, so diagonal motion is not bent by per-axis lag differences.
 */
export class Vec3OneEuroFilter {
  readonly value: Vec3 = { x: 0, y: 0, z: 0 };
  /** Filtered derivative in units/sec. */
  readonly velocity: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private primed = false;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? DEFAULT_MIN_CUTOFF;
    this.beta = options.beta ?? DEFAULT_BETA;
    this.dCutoff = options.dCutoff ?? DEFAULT_D_CUTOFF;
  }

  /** Filters a sample; the returned vector is owned and reused by the filter. */
  filter(x: number, y: number, z: number, dt: number): Vec3 {
    const p = this.value;
    const v = this.velocity;
    if (!this.primed) {
      this.primed = true;
      p.x = x;
      p.y = y;
      p.z = z;
      v.x = v.y = v.z = 0;
      return p;
    }
    const step = safeDt(dt);
    const dAlpha = smoothing(this.dCutoff, step);
    v.x += ((x - p.x) / step - v.x) * dAlpha;
    v.y += ((y - p.y) / step - v.y) * dAlpha;
    v.z += ((z - p.z) / step - v.z) * dAlpha;
    // Landmark depth is far noisier than x/y, so it barely opens the cutoff.
    const speed = Math.hypot(v.x, v.y, v.z * 0.35);
    const alpha = smoothing(this.minCutoff + this.beta * speed, step);
    p.x += (x - p.x) * alpha;
    p.y += (y - p.y) * alpha;
    p.z += (z - p.z) * alpha;
    return p;
  }

  reset(): void {
    this.primed = false;
    this.velocity.x = this.velocity.y = this.velocity.z = 0;
  }
}
