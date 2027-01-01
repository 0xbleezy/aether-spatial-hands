import type { EngineCallbacks, TrackingFrame, HandState, Vec3 } from '../../../types/spatial';
import {
  Batch,
  Effects,
  vec,
  set,
  rotation,
  rotate,
  normalize,
  cross,
  TAU,
  clamp,
  camera,
  color,
  unproject,
} from '../glUtils';

const vertex =
  camera +
  `
attribute vec3 position;
attribute vec3 normal;
attribute vec3 bary;
attribute float hue;
varying vec3 n;
varying vec3 edge;
varying vec3 view;
varying float h;
void main(){
  gl_Position=project(position);
  edge=bary;n=normal;view=position+vec3(0.,0.,3.);h=hue;
}
`;
const fragment =
  color +
  `
varying vec3 n;
varying vec3 edge;
varying vec3 view;
varying float h;
void main(){
  vec3 v=normalize(view);
  vec3 l=normalize(vec3(.5,-.8,1.));
  float fres=pow(1.-abs(dot(n,v)),2.);
  float spec=pow(abs(dot(reflect(v,n),l)),15.);
  float line=1.-smoothstep(.0,.045,min(edge.x,min(edge.y,edge.z)));
  vec3 base=tint(h+.075*n.x+.065*n.y);
  vec3 rgb=base*(.22+.35*abs(dot(l,n))+.54*fres)+vec3(.86*spec)+(base+.28)*line;
  gl_FragColor=vec4(rgb,.72+.28*line);
}
`;
function shape(kind: number) {
  const count = kind === 0 ? 5 : kind === 1 ? 4 : kind === 2 ? 6 : 8;
  const vertices: number[] = [];
  const ring = (i: number, top: boolean) => {
    const a = ((i + (kind === 0 && top ? 0.5 : 0)) * TAU) / count;
    const y = kind === 1 ? 0 : kind === 2 ? 0.63 : kind === 3 ? 0.18 : 0.447;
    const r = kind === 2 ? 0.49 : kind === 0 ? 0.894 : kind === 3 && top ? 0.6 : 0.91;
    return [r * Math.cos(a), top ? y : -y, r * Math.sin(a)];
  };
  for (let i = 0; i < count; i++) {
    const a = ring(i, true),
      b = ring(i + 1, true),
      c = ring(i, false),
      d = ring(i + 1, false);
    vertices.push(0, kind === 3 ? 0.5 : 1, 0, ...a, ...b, 0, -1, 0, ...d, ...c);
    if (kind !== 1) vertices.push(...a, ...c, ...d, ...a, ...d, ...b);
  }
  return new Float32Array(vertices);
}
const shapes = [shape(0), shape(1), shape(2), shape(3)];
const matrix = new Float32Array(16),
  a = vec(),
  b = vec(),
  c = vec(),
  u = vec(),
  v = vec(),
  normal = vec(),
  target = vec(),
  other = vec();
class Crystal {
  p = vec();
  velocity = vec();
  spin = vec();
  angle = vec();
  owner: number | null = null;
  scale = 1;
  base = 0;
  initial = 1;
  radius = 0.1;
  dead = 0;
  growth = 1;
  hue = 0.5;
  kind = 0;
}
export class TelekinesisLab {
  readonly batch: Batch;
  private crystals = Array.from({ length: 14 }, () => new Crystal());
  private sparks = new Float32Array(280 * 8);
  private cursor = 0;
  private shards = Array.from({ length: 112 }, () => new Crystal());
  private shardIndex = 0;
  private frozen = false;
  private manual = false;
  private speed = 1;
  private hold = 0;
  private count = 14;
  private grabs = 0;
  private aspect = 1;
  private initialized = false;
  constructor(
    gl: WebGLRenderingContext,
    private callbacks: EngineCallbacks,
  ) {
    this.batch = new Batch(
      gl,
      new Float32Array(1550 * 30),
      { position: 3, normal: 3, bary: 3, hue: 1 },
      vertex,
      fragment,
    );
  }
  private notify() {
    this.callbacks.onTelekinesisChange?.({
      timeFrozen: this.frozen,
      crystalCount: this.count,
      grabbedCount: this.grabs,
    });
  }
  private spawn(i: number) {
    const o = this.crystals[i];
    const angle = i * 2.4,
      r = 0.82 * Math.sqrt((i + 0.45) / 14);
    set(o.p, r * Math.cos(angle) * this.aspect, r * Math.sin(angle), 0.36 * Math.sin(4 * i));
    set(o.velocity, 0.074 * Math.sin(i * 12), 0.091 * Math.cos(i * 11), 0.085 * Math.cos(i));
    set(o.spin, 0.6 * Math.sin(i + 0.5), 0.66 * Math.cos(i), 0.37);
    set(o.angle, i, i * 2, i * 0.4);
    o.scale = o.growth = 1;
    o.kind = i % 4;
    o.dead = o.base = 0;
    o.owner = null;
    o.hue = (0.48 + i * 0.071) % 1;
    o.radius = this.size(i);
  }
  private size(i: number) {
    return Math.min(0.136, this.aspect * 0.174) * (0.77 + 0.22 * Math.cos(i * 7));
  }
  reset() {
    this.manual = this.frozen = false;
    this.hold = this.grabs = 0;
    this.count = 14;
    this.speed = 1;
    this.sparks.fill(0);
    for (let i = 0; i < 14; i++) this.spawn(i);
    for (let i = 0; i < this.shards.length; i++) this.shards[i].dead = 0;
    this.notify();
  }
  toggle() {
    this.manual = !this.frozen;
    this.hold = 0;
    this.frozen = this.manual;
    this.notify();
  }
  release() {
    for (let i = 0; i < 14; i++) {
      this.crystals[i].owner = null;
      this.crystals[i].base = 0;
    }
    this.grabs = this.hold = 0;
    this.frozen = this.manual;
    this.notify();
  }
  private burst(o: Crystal, power: number, explode = false) {
    const d = this.sparks;
    for (let i = 0; i < (explode ? 65 : 10); i++) {
      const k = (this.cursor++ % 280) * 8;
      d[k] = o.p.x;
      d[k + 1] = o.p.y;
      d[k + 2] = o.p.z;
      for (let j = 3; j < 6; j++) d[k + j] = (Math.random() - 0.5) * power;
      d[k + 6] = o.hue;
      d[k + 7] = 1;
    }
    if (!explode) {
      this.callbacks.onCrystalCollide?.({ x: o.p.x / this.aspect, y: o.p.y, z: o.p.z }, power, o.hue);
      return;
    }
    o.dead = 3;
    o.owner = null;
    for (let i = 0; i < 22; i++) {
      const f = this.shards[this.shardIndex++ % this.shards.length];
      set(f.p, o.p.x, o.p.y, o.p.z);
      set(f.velocity, Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
      set(f.spin, Math.random() * 13, Math.random() * 14, -6);
      f.kind = 1;
      f.dead = 1.4;
      f.radius = o.radius * 0.23;
      f.hue = o.hue + i * 0.005;
    }
    this.callbacks.onCrystalExplode?.({ x: o.p.x / this.aspect, y: o.p.y, z: o.p.z }, o.hue);
  }
  private mesh(o: Crystal, r: number) {
    const s = shapes[o.kind],
      m = rotation(matrix, o.angle.x, o.angle.y, o.angle.z);
    for (let j = 0; j < s.length; j += 9) {
      rotate(a, m, s[j], s[j + 1], s[j + 2]);
      rotate(b, m, s[j + 3], s[j + 4], s[j + 5]);
      rotate(c, m, s[j + 6], s[j + 7], s[j + 8]);
      set(u, b.x - a.x, b.y - a.y, b.z - a.z);
      set(v, c.x - a.x, c.y - a.y, c.z - a.z);
      normalize(cross(normal, u, v));
      for (let i = 0; i < 3; i++) {
        const p = i === 0 ? a : i === 1 ? b : c,
          d = this.batch.data;
        let k = this.batch.count++ * 10;
        d[k++] = o.p.x + p.x * r;
        d[k++] = o.p.y + p.y * r;
        d[k++] = o.p.z + p.z * r;
        d[k++] = normal.x;
        d[k++] = normal.y;
        d[k++] = normal.z;
        d[k++] = +(i === 0);
        d[k++] = +(i === 1);
        d[k++] = +(i === 2);
        d[k] = o.hue + (0.53 - o.hue) * (1 - this.speed) * 0.82;
      }
    }
  }
  private bind(hand: HandState) {
    if (!hand.active || !hand.isPinching) return;
    let best: Crystal | null = null,
      dist = 1;
    for (let i = 0; i < 14; i++) {
      const o = this.crystals[i];
      if (o.owner === hand.id) return;
      if (o.dead || o.owner !== null) continue;
      const p = unproject(target, hand.pinchPoint, this.aspect, o.p.z);
      const d = Math.hypot(p.x - o.p.x, p.y - o.p.y);
      if (d < dist && d < o.radius + 0.146) {
        dist = d;
        best = o;
      }
    }
    if (best) best.owner = hand.id;
  }
  private interact(o: Crystal, i: number, frame: TrackingFrame, fx: Effects, dt: number) {
    const hands = frame.hands,
      p = o.p,
      w = o.velocity;
    let hand: HandState | null = null;
    for (let j = 0; j < hands.length; j++) {
      const h = hands[j];
      if (h.active && h.id === o.owner) {
        if (h.isPinching) hand = h;
        else {
          const f = h.fingertipVelocities[1];
          set(
            w,
            clamp(w.x * 0.62 + f.x * this.aspect * 0.72, -4, 4),
            clamp(w.y * 0.62 + f.y * 0.72, -4, 4),
            clamp(w.z * 0.62 + f.z * 0.72, -3, 3),
          );
        }
      }
    }
    if (!hand) o.owner = null;
    if (hands[0]?.active && hands[1]?.active) {
      unproject(target, hands[0].palmCenter, this.aspect);
      unproject(other, hands[1].palmCenter, this.aspect);
      const distance = Math.max(
        0.045,
        Math.hypot(target.x - other.x, target.y - other.y, target.z - other.z),
      );
      const close =
        Math.hypot(target.x - p.x, target.y - p.y) < 0.29 && Math.hypot(other.x - p.x, other.y - p.y) < 0.29;
      if (hand || close || o.base) {
        if (!o.base) {
          o.base = Math.max(0.16, distance);
          o.initial = o.scale;
        }
        const ratio = distance / o.base;
        o.scale += (clamp(o.initial * ratio, 0.5, 2.35) - o.scale) * (1 - Math.exp(-11 * dt));
        if (ratio > 2.12 && distance - o.base > 0.32) {
          this.burst(o, 2.4, true);
          return;
        }
      }
    } else o.base = 0;
    o.radius = this.size(i) * o.scale * o.growth;
    if (hand) {
      unproject(target, hand.pinchPoint, this.aspect);
      const f = hand.fingertipVelocities[1],
        gain = 1 - Math.exp(-19 * dt);
      w.x += ((target.x - p.x) * 13 + f.x * this.aspect * 0.53 - w.x) * gain;
      w.y += ((target.y - p.y) * 13 + f.y * 0.53 - w.y) * gain;
      w.z += ((target.z - p.z) * 13 + f.z * 0.53 - w.z) * gain;
      let x = p.x,
        y = p.y,
        z = p.z;
      for (let j = 1; j <= 14; j++) {
        const k = j / 14,
          e = 0.025 * Math.sin(k * Math.PI);
        const X = p.x + (target.x - p.x) * k + e * (Math.random() - 0.5),
          Y = p.y + (target.y - p.y) * k + e * (Math.random() - 0.5),
          Z = p.z + (target.z - p.z) * k;
        fx.beam(x, y, z, X, Y, Z, 0.014, 0.52, 1.23);
        x = X;
        y = Y;
        z = Z;
      }
      fx.glow(p.x, p.y, p.z, o.radius * 1.82, 0.52, 0.8, 3);
    }
  }
  private collide(a: Crystal, b: Crystal) {
    const x = b.p.x - a.p.x,
      y = b.p.y - a.p.y,
      z = b.p.z - a.p.z,
      r = a.radius + b.radius;
    const d2 = x * x + y * y + z * z;
    if (d2 >= r * r) return;
    const d = Math.sqrt(d2) || 0.00001,
      nx = x / d,
      ny = y / d,
      nz = z / d;
    const wa = a.owner === null ? 1 / a.radius ** 3 : 0,
      wb = b.owner === null ? 1 / b.radius ** 3 : 0;
    if (wa + wb === 0) return;
    const f = wa / (wa + wb),
      g = 1 - f;
    const diff = r - d;
    a.p.x -= nx * diff * f;
    a.p.y -= ny * diff * f;
    a.p.z -= nz * diff * f;
    b.p.x += nx * diff * g;
    b.p.y += ny * diff * g;
    b.p.z += nz * diff * g;
    const u = a.velocity,
      v = b.velocity,
      impact = (u.x - v.x) * nx + (u.y - v.y) * ny + (u.z - v.z) * nz;
    if (impact <= 0) return;
    const j = impact * 1.94;
    u.x -= j * nx * f;
    u.y -= j * ny * f;
    u.z -= j * nz * f;
    v.x += j * nx * g;
    v.y += j * ny * g;
    v.z += j * nz * g;
    if (impact > 0.28) {
      a.spin.y = clamp(a.spin.y + ny * impact, -4, 4);
      b.spin.x = clamp(b.spin.x - nx * impact, -4, 4);
      this.burst(a, impact);
    }
  }
  private wall(o: Crystal, key: keyof Vec3, bound: number) {
    const x = o.p[key],
      v = o.velocity[key],
      limit = Math.max(0.01, bound - o.radius);
    if (Math.abs(x) <= limit) return;
    o.p[key] = Math.sign(x) * limit;
    if (x * v > 0) {
      o.velocity[key] = -v * 0.91;
      if (Math.abs(v) > 0.4 && o.owner === null) this.burst(o, Math.abs(v));
    }
  }
  update(fx: Effects, frame: TrackingFrame, aspect: number, t: number, dt: number) {
    if (!this.initialized) {
      this.initialized = true;
      this.aspect = aspect;
      for (let i = 0; i < 14; i++) this.spawn(i);
    } else if (this.aspect !== aspect) {
      for (let i = 0; i < 14; i++) this.crystals[i].p.x *= aspect / this.aspect;
      this.aspect = aspect;
    }
    this.batch.count = 0;
    const hands = frame.hands;
    let open = false,
      pinch = false;
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      if (!h.active) continue;
      this.bind(h);
      open ||= h.isOpenPalm;
      pinch ||= h.isPinching;
    }
    this.hold = open && !pinch ? this.hold + dt : 0;
    const frozen = this.manual || this.hold > 0.35;
    this.speed += ((frozen ? 0.035 : 1) - this.speed) * (1 - Math.exp(-7 * dt));
    const delta = dt * this.speed;
    let count = 0,
      grabs = 0;
    for (let i = 0; i < 14; i++) {
      const o = this.crystals[i];
      if (o.dead) {
        const age = 3 - o.dead;
        if (age < 0.85) fx.glow(o.p.x, o.p.y, o.p.z, 0.06 + age * 1.55, o.hue, 1 - age / 0.85, 3);
        o.dead -= dt;
        if (o.dead <= 0) {
          this.spawn(i);
          o.growth = 0.01;
        } else continue;
      }
      o.growth = Math.min(1, o.growth + dt * 1.2);
      this.interact(o, i, frame, fx, dt);
      if (o.dead) continue;
      count++;
      if (o.owner !== null) grabs++;
      o.velocity.x += Math.cos(t * 0.57 + i * 5) * delta * 0.031;
      o.velocity.y += Math.sin(t + i) * delta * 0.028;
      o.velocity.z += Math.cos(t * 0.74 + i) * delta * 0.022;
    }
    const steps = Math.max(1, Math.ceil(delta * 150)),
      step = delta / steps;
    for (let k = 0; k < steps; k++)
      for (let i = 0; i < 14; i++) {
        const o = this.crystals[i];
        if (o.dead) continue;
        this.integrate(o, step);
        for (let j = 0; j < i; j++) if (!this.crystals[j].dead) this.collide(o, this.crystals[j]);
        this.wall(o, 'z', 0.76);
        this.wall(o, 'x', aspect * (1 + o.p.z / 3));
        this.wall(o, 'y', 1 + o.p.z / 3);
      }
    for (let i = 0; i < 14; i++) {
      const o = this.crystals[i];
      if (o.dead) continue;
      this.mesh(o, o.radius);
      fx.glow(o.p.x, o.p.y, o.p.z, o.radius * 2.6, o.hue, 0.22);
    }
    if (count !== this.count || grabs !== this.grabs || this.frozen !== frozen) {
      this.count = count;
      this.grabs = grabs;
      this.frozen = frozen;
      this.notify();
    }
    for (let i = 0; i < this.shards.length; i++) {
      const o = this.shards[i];
      if (o.dead <= 0) continue;
      this.integrate(o, delta);
      this.mesh(o, o.radius * o.dead);
      o.dead -= delta;
    }
    const d = this.sparks;
    for (let k = 0; k < d.length; k += 8)
      if (d[k + 7] > 0) {
        d[k] += delta * d[k + 3];
        d[k + 1] += delta * d[k + 4];
        d[k + 2] += delta * d[k + 5];
        d[k + 7] -= delta * 1.75;
        fx.glow(d[k], d[k + 1], d[k + 2], 0.023, d[k + 6], Math.max(0, d[k + 7]));
      }
    this.chamber(fx, t);
  }
  private integrate(o: Crystal, dt: number) {
    const p = o.p,
      w = o.velocity,
      d = Math.exp(-0.19 * dt);
    p.x += w.x * dt;
    p.y += w.y * dt;
    p.z += w.z * dt;
    w.x *= d;
    w.y *= d;
    w.z *= d;
    o.angle.x += o.spin.x * dt;
    o.angle.y += o.spin.y * dt;
    o.angle.z += o.spin.z * dt;
  }
  private chamber(fx: Effects, t: number) {
    const a = this.aspect,
      f = 1 - this.speed;
    for (let i = -8; i <= 8; i++) {
      const x = (i * a) / 8,
        z = i / 10;
      fx.beam(x, -0.81, -0.8, x, -0.81, 0.8, 0.005, 0.55, 0.22 + f * 0.25);
      fx.beam(-a, -0.81, z, a, -0.81, z, 0.005, 0.55, 0.23 + f * 0.25);
    }
    for (let i = 0; i < 8; i++) {
      const x = (i & 1 ? 1 : -1) * a * 0.9,
        y = (i & 2 ? 1 : -1) * 0.89,
        z = i & 4 ? 0.65 : -0.15;
      fx.beam(x, y, z, x * 0.8, y, z, 0.008, 0.54, 0.56);
      fx.beam(x, y, z, x, y * 0.89, z, 0.008, 0.54, 0.56);
      fx.beam(x, y, z, x, y, z * 0.2, 0.008, 0.54, 0.56);
    }
    if (f > 0.01) {
      fx.glow(0, 0, 0, Math.max(a, 1) * 2, 0.52, f * 0.16);
      fx.glow(0, 0, 0, 2 * f, 0.52, 0.5 * f, 3);
      for (let i = 0; i < 140; i++)
        fx.glow(
          a * Math.sin(i * 43),
          Math.cos(i * 77),
          0.4 * Math.cos(i),
          0.018,
          0.51,
          f * (0.48 + 0.34 * Math.sin(i + t * 2)),
        );
    }
  }
}
