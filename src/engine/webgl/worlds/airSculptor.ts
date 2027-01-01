import type { EngineCallbacks, TrackingFrame, SculptorPaletteId, Vec3 } from '../../../types/spatial';
import {
  Batch,
  Effects,
  vec,
  unproject,
  rotation,
  rotate,
  TAU,
  clamp,
  camera,
  color,
  cross,
  normalize,
  set,
  dot,
} from '../glUtils';

const vertex =
  camera +
  `
attribute vec3 position;
attribute vec3 normal;
attribute float hue;
varying vec3 n;
varying float h;
void main(){
  gl_Position=project(position);
  n=normal;
  h=hue;
}
`;
const fragment =
  color +
  `
varying vec3 n;
varying float h;
uniform float time;
void main(){
  float face=abs(normalize(n).z);
  float edge=pow(1.-face,2.);
  vec3 rgb=tint(h+.1*edge+.035*sin(time*2.+n.y*4.));
  gl_FragColor=vec4(rgb*(.63+.5*face)+.9*pow(face,9.)+.55*edge,1.);
}
`;
const palettes = { plasma: 0.724, solar: 0.035, biolum: 0.405, prism: 0.52 };
const limit = 6000;
interface Stroke {
  id: number;
  palette: SculptorPaletteId;
  points: Float32Array;
  length: number;
}
const p = vec(),
  q = vec(),
  tangent = vec(),
  normal = vec(),
  binormal = vec(),
  axis = vec();
const sides = 6;
const circle = new Float32Array(sides * 2);
for (let i = 0; i < sides; i++) {
  circle[i * 2] = Math.cos((i * TAU) / sides);
  circle[i * 2 + 1] = Math.sin((i * TAU) / sides);
}

export class AirSculptor {
  readonly batch: Batch;
  private strokes: Stroke[] = [];
  private drawing = new Map<number, Stroke>();
  private total = 0;
  private yaw = 0;
  private pitch = -0.19;
  private zoom = 1;
  private spinX = 0;
  private spinY = 0;
  private matrix = new Float32Array(16);
  private dust = Float32Array.from({ length: 540 }, () => Math.random() * 2 - 1);
  private rings = new Float32Array(sides * 12);
  constructor(
    gl: WebGLRenderingContext,
    private palette: SculptorPaletteId,
    private callbacks: EngineCallbacks,
  ) {
    this.batch = new Batch(
      gl,
      new Float32Array(limit * sides * 6 * 7),
      { position: 3, normal: 3, hue: 1 },
      vertex,
      fragment,
    );
  }
  private notify() {
    this.callbacks.onSculptorChange?.({
      strokeCount: this.strokes.length,
      canUndo: this.strokes.length > 0,
      palette: this.palette,
    });
  }
  setPalette(palette: SculptorPaletteId) {
    this.palette = palette;
    this.notify();
  }
  undo() {
    const last = this.strokes.pop();
    if (last) {
      this.total -= last.length;
      this.drawing.delete(last.id);
    }
    this.notify();
  }
  release() {
    this.drawing.clear();
  }
  clear() {
    this.release();
    this.strokes.length = this.total = this.batch.count = 0;
    this.notify();
  }
  orbit(dx: number, dy: number, dz = 0) {
    this.spinX = clamp(this.spinX + dx * 15, -5, 5);
    this.spinY = clamp(this.spinY - dy * 15, -5, 5);
    this.zoom = clamp(this.zoom * Math.exp(dz), 0.32, 2.8);
  }
  private append(id: number, point: Vec3, aspect: number, dt: number) {
    if (this.total >= limit) return;
    unproject(p, point, aspect);
    rotate(q, this.matrix, p.x / this.zoom, p.y / this.zoom, p.z / this.zoom, true);
    let stroke = this.drawing.get(id);
    if (!stroke) {
      stroke = { id, palette: this.palette, points: new Float32Array(64), length: 0 };
      this.strokes.push(stroke);
      this.drawing.set(id, stroke);
      this.notify();
    }
    let a = stroke.points;
    const k = stroke.length * 4;
    let r = 0.012;
    if (k) {
      const x = a[k - 4],
        y = a[k - 3],
        z = a[k - 2],
        dx = q.x - x,
        dy = q.y - y,
        dz = q.z - z;
      const dist = Math.hypot(dx, dy, dz) * this.zoom;
      if (dist < 0.006) return;
      const f = 1 - Math.exp(-dt * 58);
      set(q, x + dx * f, y + dy * f, z + dz * f);
      r = 0.6 * a[k - 1] * this.zoom + 0.4 * (0.008 + 0.012 * clamp((dist * f) / dt));
    }
    if (k === a.length) {
      stroke.points = new Float32Array(k * 2);
      stroke.points.set(a);
      a = stroke.points;
    }
    a[k] = q.x;
    a[k + 1] = q.y;
    a[k + 2] = q.z;
    a[k + 3] = r / this.zoom;
    stroke.length++;
    this.total++;
  }
  private vertex(index: number, h: number) {
    const a = this.batch.data,
      b = this.rings,
      i = this.batch.count++ * 7;
    for (let j = 0; j < 6; j++) a[i + j] = b[index + j];
    a[i + 6] = h;
  }
  private tube(stroke: Stroke, fx: Effects) {
    const a = stroke.points,
      m = this.matrix,
      z = this.zoom;
    for (let i = 0; i < stroke.length; i++) {
      const k = i * 4,
        b = Math.max(0, k - 4),
        c = Math.min(k + 4, 4 * stroke.length - 4);
      rotate(p, m, a[k] * z, a[k + 1] * z, a[k + 2] * z);
      const r = a[k + 3] * z,
        h = palettes[stroke.palette] + i * (stroke.palette === 'prism' ? 0.008 : 0.001);
      if (i === 0 || i === stroke.length - 1) fx.glow(p.x, p.y, p.z, r * 3.5, h, 1);
      if (!i) set(axis, 0, 1, 0);
      else {
        fx.beam(q.x, q.y, q.z, p.x, p.y, p.z, r * 4, h, 0.35);
        set(axis, normal.x, normal.y, normal.z);
      }
      set(q, p.x, p.y, p.z);
      if (stroke.length === 1) break;
      normalize(rotate(tangent, m, a[c] - a[b], a[c + 1] - a[b + 1], a[c + 2] - a[b + 2]));
      if (Math.abs(dot(axis, tangent)) > 0.999)
        set(axis, Math.abs(tangent.x) < 0.8 ? 1 : 0, 0, Math.abs(tangent.x) < 0.8 ? 0 : 1);
      normalize(cross(binormal, tangent, axis));
      cross(normal, binormal, tangent);
      // Parallel transport keeps the hexagonal tube from twisting at bends.
      const offset = (i % 2) * sides * 6;
      for (let j = 0; j < sides; j++) {
        const u = circle[2 * j],
          v = circle[2 * j + 1],
          o = offset + j * 6;
        const x = normal.x * u + binormal.x * v,
          y = normal.y * u + binormal.y * v,
          w = normal.z * u + binormal.z * v;
        const d = this.rings;
        d[o] = p.x + r * x;
        d[o + 1] = p.y + r * y;
        d[o + 2] = p.z + r * w;
        d[o + 3] = x;
        d[o + 4] = y;
        d[o + 5] = w;
      }
      if (i)
        for (let j = 0; j < sides; j++) {
          const prev = sides * 6 - offset,
            u = j * 6,
            v = ((j + 1) % sides) * 6;
          this.vertex(prev + u, h);
          this.vertex(offset + u, h);
          this.vertex(offset + v, h);
          this.vertex(prev + u, h);
          this.vertex(offset + v, h);
          this.vertex(prev + v, h);
        }
    }
  }
  update(fx: Effects, frame: TrackingFrame, aspect: number, t: number, dt: number) {
    const hands = frame.hands;
    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      if (hand.active && !hand.isPinching && (hands.length > 1 || hand.isOpenPalm)) {
        const v = hand.palmVelocity;
        this.orbit(v.x * dt, v.y * dt, -v.z * dt * 0.7);
      }
    }
    this.yaw += this.spinX * dt;
    this.pitch += this.spinY * dt;
    this.spinX *= Math.exp(-5 * dt);
    this.spinY *= Math.exp(-5 * dt);
    rotation(this.matrix, this.yaw, this.pitch);
    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      if (hand.active && hand.isPinching) this.append(hand.id, hand.pinchPoint, aspect, dt);
    }
    if (this.drawing.size)
      for (let i = this.strokes.length - 1; i >= 0; i--) {
        const id = this.strokes[i].id;
        if (this.drawing.get(id) !== this.strokes[i]) continue;
        let held = false;
        for (let j = 0; j < hands.length; j++)
          if (hands[j].active && hands[j].id === id && hands[j].isPinching) held = true;
        if (!held) this.drawing.delete(id);
      }
    for (let i = 0; i < this.dust.length; i += 3) {
      fx.glow(
        this.dust[i] * aspect * 1.4,
        0.06 * Math.sin(t * 0.35 + i) + this.dust[i + 1],
        this.dust[i + 2],
        0.008 + (i % 5) * 0.002,
        0.55,
        0.24 + 0.14 * Math.sin(i + t),
      );
    }
    const radius = Math.min(0.65, aspect * 0.73) * this.zoom;
    for (let i = 0; i <= 120; i++) {
      const angle = (i * TAU) / 120;
      rotate(p, this.matrix, Math.cos(angle) * radius, -0.19 * radius, Math.sin(angle) * radius);
      if (i) fx.beam(q.x, q.y, q.z, p.x, p.y, p.z, 0.004, 0.54, 0.24);
      if (i % 5 === 0)
        fx.beam(p.x, p.y, p.z, p.x * 1.06, p.y * 1.06, p.z * 1.06, i % 30 ? 0.004 : 0.009, 0.51, 0.6);
      set(q, p.x, p.y, p.z);
    }
    this.batch.count = 0;
    if (!this.strokes.length) {
      const h = palettes[this.palette];
      fx.glow(0, 0.05, 0, radius * 0.96, h, 0.22, 3, radius * 0.69, radius * 0.36 * Math.sin(t * 0.7));
      fx.glow(0, 0.05, 0, radius * 1.3, h, 0.13);
    }
    for (let i = 0; i < this.strokes.length; i++) this.tube(this.strokes[i], fx);
  }
}
