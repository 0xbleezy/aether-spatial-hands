import type { TrackingFrame, Vec3, EngineCallbacks } from '../../../types/spatial';
import { Batch, Effects, camera, color, TAU, vec, unproject, clamp } from '../glUtils';

export const PARTICLE_COUNT = 30000;
const vertex =
  camera +
  color +
  `
attribute vec3 position;
attribute vec3 params;
varying vec3 rgb;
varying float energy;
void main(){
  gl_Position=project(position);
  energy=params.z;
  float h=params.y+.032*sin(time*.6+position.y*6.);
  rgb=mix(tint(h),vec3(1.,.47,.08),smoothstep(.35,1.45,energy));
  rgb=mix(rgb,vec3(1.),smoothstep(1.4,3.,energy));
  gl_PointSize=clamp(params.x*(1.+energy*.29)/max(.4,gl_Position.w),1.,62.);
}
`;
const fragment = `
varying vec3 rgb;
varying float energy;
void main(){
  vec2 v=gl_PointCoord*2.-1.;
  float r=dot(v,v);
  float glow=exp(-5.*r)*(1.-smoothstep(.55,1.,r));
  float core=exp(-52.*r);
  gl_FragColor=vec4((rgb*glow+.86*core)*(.52+energy*.23),0.);
}
`;
export class PlasmaGalaxy {
  readonly batch: Batch;
  private home = new Float32Array(PARTICLE_COUNT * 4);
  private velocity = new Float32Array(PARTICLE_COUNT * 3);
  private nodes = Array.from({ length: 46 }, vec);
  private waves = Array.from({ length: 6 }, () => ({ p: vec(), age: 10 }));
  private sparks = new Float32Array(240 * 7);
  private cursor = 0;
  private wave = 0;
  private aspect = 1;
  private firstFrame = true;
  private lastFist = [-1, -1];
  constructor(
    gl: WebGLRenderingContext,
    private callbacks: EngineCallbacks,
  ) {
    const data = new Float32Array(PARTICLE_COUNT * 6);
    this.batch = new Batch(gl, data, { position: 3, params: 3 }, vertex, fragment);
    this.batch.count = PARTICLE_COUNT;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const j = i * 4,
        k = i * 6,
        star = i % 9 === 0;
      const r = 0.013 + Math.pow(Math.random(), 0.88) * 1.43;
      const scatter = Math.random() + Math.random() + Math.random() - 1.5;
      const a = ((i % 4) * TAU) / 4 + r * 4.7 + scatter * (i % 3 === 0 ? 2 : 0.32);
      this.home[j] = star ? Math.random() * 4 - 2 : r * Math.cos(a);
      this.home[j + 1] = star ? Math.random() * 3 - 1.5 : r * Math.sin(a);
      this.home[j + 2] = star
        ? Math.random() * 2 - 1
        : (Math.random() + Math.random() - 1) * (0.07 + r * 0.22);
      this.home[j + 3] = 2.8 + Math.pow(Math.random(), 5) * 8 + (i % 69 === 0 ? 29 : 0);
      data[k + 4] = 0.515 + 0.23 * (0.5 + 0.5 * Math.sin(2 * a - 9.4 * r)) + 0.055 * Math.random();
    }
    this.step(0, 0, null, 1, 700);
  }
  triggerSupernova(origin: Vec3 = { x: 0, y: 0, z: 0 }) {
    const w = this.waves[this.wave++ % this.waves.length];
    w.age = 0;
    const p = unproject(w.p, origin, this.aspect),
      d = this.batch.data,
      v = this.velocity;
    for (let i = 0, j = 0; i < d.length; i += 6, j += 3) {
      const x = d[i] - p.x,
        y = d[i + 1] - p.y,
        z = d[i + 2] - p.z;
      const r = Math.sqrt(x * x + y * y + z * z) + 0.01,
        f = (2 + Math.random() * 3) / (r * (1 + r));
      v[j] += x * f;
      v[j + 1] += y * f;
      v[j + 2] += z * f;
      d[i + 5] = 3.7 / (1 + r);
    }
    this.callbacks.onSupernova?.(origin, 1);
  }
  private step(dt: number, t: number, frame: TrackingFrame | null, aspect: number, height: number) {
    const d = this.batch.data,
      v = this.velocity,
      h = this.home;
    const c = Math.cos(0.11 * t),
      s = Math.sin(0.11 * t),
      breath = 0.72 + 0.04 * Math.sin(0.73 * t);
    const damp = Math.exp(-2.35 * dt),
      fade = Math.exp(-2.1 * dt);
    const width = clamp(aspect * 1.22, 0.62, 1.6);
    for (let i = 0, j = 0, k = 0; i < PARTICLE_COUNT; i++, j += 6, k += 3) {
      const l = i * 4,
        star = i % 9 === 0;
      const u = star ? h[l] * aspect : (h[l] * c - h[l + 1] * s) * width;
      const b = star ? h[l + 1] : (h[l] * s + h[l + 1] * c) * breath;
      const X = star ? u : 0.86 * u - 0.5 * b,
        Y = star ? b : 0.5 * u + 0.86 * b,
        Z = h[l + 2] + (star ? 0 : b * 0.62);
      let x = d[j],
        y = d[j + 1],
        z = d[j + 2];
      let vx = v[k] + (X - x) * dt * 3,
        vy = v[k + 1] + (Y - y) * dt * 3,
        vz = v[k + 2] + (Z - z) * dt * 3;
      if (frame)
        for (let n = 0; n < frame.hands.length && n < 2; n++) {
          const hand = frame.hands[n];
          if (!hand.active) continue;
          const pin = hand.isPinching,
            open = hand.isOpenPalm,
            index = n * 23;
          // Each particle samples a different joint and fingertip across the field.
          for (let m = 0; m < (open ? 3 : 2); m++) {
            const p = this.nodes[index + (m === 0 ? (pin ? 22 : 21) : m === 1 ? i % 21 : 4 * (1 + (i % 5)))];
            const dx = x - p.x,
              dy = y - p.y,
              dz = z - p.z,
              r = dx * dx + dy * dy + dz * dz * 0.32;
            if (r > 1.8 || (pin && star)) continue;
            const f = (dt * (1 - r / 1.8)) / (0.009 + r);
            const radial = m === 0 ? (pin ? -2.8 : open ? 1.42 : 0.16) : m === 2 ? 0.68 : 0.16;
            const curl =
              m === 0 ? (pin ? 0.14 + (i % 23) * 0.031 : open ? 1.73 : 0.18) : m === 2 ? -1.64 : 0.34;
            vx += (dx * radial - dy * curl) * f;
            vy += (dy * radial + dx * curl) * f;
            vz += dz * radial * f * 0.42;
            if (open && m === 0) {
              vx += hand.palmVelocity.x * aspect * f * 0.18;
              vy += hand.palmVelocity.y * f * 0.18;
            }
          }
        }
      v[k] = vx = clamp(vx * damp, -6, 6);
      v[k + 1] = vy = clamp(vy * damp, -6, 6);
      v[k + 2] = vz = clamp(vz * damp, -5, 5);
      d[j] = dt ? x + vx * dt : X;
      d[j + 1] = dt ? y + vy * dt : Y;
      d[j + 2] = dt ? clamp(z + vz * dt, -1.85, 3) : Z;
      d[j + 3] = h[l + 3] * clamp(height / 940, 0.78, 1.65);
      d[j + 5] = Math.max(d[j + 5] * fade, Math.min(1.8, Math.sqrt(vx * vx + vy * vy + vz * vz) * 0.42));
    }
  }
  update(fx: Effects, frame: TrackingFrame, aspect: number, t: number, dt: number, height: number) {
    this.aspect = aspect;
    if (this.firstFrame) {
      this.firstFrame = false;
      this.step(0, t, null, aspect, height);
    }
    // Broad emission lobes under the stars follow the rotating spiral arms.
    fx.glow(0, 0, 0, 0.46, 0.665, 0.21);
    fx.glow(0, 0, 0, 0.144, 0.535, 0.36);
    for (let i = 0; i < 68; i++) {
      const r = 0.06 + (i % 17) * 0.052,
        angle = (Math.floor(i / 17) * TAU) / 4 + 4.7 * r + t * 0.11 - 0.084;
      const x = r * Math.cos(angle) * clamp(aspect * 1.22, 0.62, 1.6);
      const y = r * Math.sin(angle) * (0.72 + 0.04 * Math.sin(0.73 * t));
      fx.glow(
        x * 0.86 - y * 0.5,
        y * 0.86 + x * 0.5,
        y * 0.62,
        0.14 + 0.19 * r,
        i < 17 || (i >= 34 && i < 51) ? 0.728 : 0.577,
        0.054,
      );
    }
    for (let n = 0; n < frame.hands.length && n < 2; n++) {
      const hand = frame.hands[n];
      if (!hand.active) continue;
      for (let j = 0; j < 21; j++) unproject(this.nodes[n * 23 + j], hand.joints[j], aspect);
      unproject(this.nodes[n * 23 + 21], hand.palmCenter, aspect);
      const p = unproject(this.nodes[n * 23 + 22], hand.pinchPoint, aspect);
      if (hand.justTriggeredFist && this.lastFist[n] !== frame.timestamp) {
        this.lastFist[n] = frame.timestamp;
        this.triggerSupernova(hand.palmCenter);
      }
      if (hand.isPinching) {
        fx.glow(p.x, p.y, p.z, 0.38, 0.76, 0.54);
        fx.glow(p.x, p.y, p.z, 0.28, 0.09, 1.38, 3, 0.062, 0.1);
        fx.glow(p.x, p.y, p.z, 0.137, 0.105, 1.65, 4);
      }
    }
    this.step(dt, t, frame, aspect, height);
    const a = this.nodes[21],
      b = this.nodes[44];
    if (frame.isTwoHandArcActive && frame.hands[0]?.active && frame.hands[1]?.active) {
      for (let j = 0; j < 5; j++) {
        let x = a.x,
          y = a.y,
          z = a.z;
        for (let i = 1; i <= 54; i++) {
          const f = i / 54,
            e = Math.sin(f * Math.PI),
            phase = t * 18 + j * 11;
          const jitter =
            e *
            (Math.sin(phase + f * 17) * 0.033 +
              Math.cos(phase * 2 + f * 39) * 0.014 +
              (Math.random() - 0.5) * 0.028);
          const X = a.x + (b.x - a.x) * f + jitter * 0.56,
            Y = a.y + (b.y - a.y) * f + jitter,
            Z = a.z + (b.z - a.z) * f + e * 0.079 * Math.cos(f * 23 + phase);
          if (!j) fx.beam(x, y, z, X, Y, Z, 0.088, 0.738, 0.74);
          fx.beam(x, y, z, X, Y, Z, j ? 0.008 : 0.022, j ? 0.64 : 0.51, j ? 0.57 : 2);
          if (!j && Math.random() < 0.25) {
            const k = (this.cursor++ % 240) * 7,
              d = this.sparks;
            d[k] = X;
            d[k + 1] = Y;
            d[k + 2] = Z;
            d[k + 3] = Math.random() - 0.5;
            d[k + 4] = Math.random() * 2 - 1;
            d[k + 5] = Math.random() - 0.5;
            d[k + 6] = 1;
          }
          x = X;
          y = Y;
          z = Z;
        }
      }
    }
    const d = this.sparks;
    for (let i = 0; i < d.length; i += 7)
      if (d[i + 6] > 0) {
        d[i] += dt * d[i + 3];
        d[i + 1] += dt * d[i + 4];
        d[i + 2] += dt * d[i + 5];
        fx.glow(d[i], d[i + 1], d[i + 2], 0.019, 0.55, d[i + 6]);
        d[i + 6] -= dt * 2.6;
      }
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i],
        p = w.p;
      if (w.age > 1.35) continue;
      const r = 0.025 + 3.6 * (1 - Math.exp(-1.55 * w.age)),
        g = 1 - w.age / 1.35;
      fx.glow(p.x, p.y, p.z, r, 0.09, g * 1.52, 3);
      fx.glow(p.x, p.y, p.z, r * 0.9, 0.78, g, 3, r * 0.54, r * 0.31);
      fx.glow(p.x, p.y, p.z, r * 1.3, 0.06, g * g * 0.72);
      w.age += dt;
    }
  }
}
