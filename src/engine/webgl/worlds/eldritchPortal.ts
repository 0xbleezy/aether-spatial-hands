import type { EngineCallbacks, GhostMode, HandState, TrackingFrame, Vec3 } from '../../../types/spatial';
import { Batch, camera, clamp, type Effects, rotate, rotation, set, TAU, unproject, vec } from '../glUtils';

const discVertex =
  camera +
  `
attribute vec3 position;
attribute vec2 local;
attribute vec4 lens;
varying vec2 uv;
varying vec4 field;
void main(){
  gl_Position=project(position);
  uv=local;
  field=lens;
}`;

const discFragment = `
uniform float time;
varying vec2 uv;
varying vec4 field;
float hash(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+19.19);
  return fract((q.x+q.y)*q.z);
}
float fog(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
             mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
vec2 turn(vec2 p,float a){
  float c=cos(a),s=sin(a);
  return mat2(c,s,-s,c)*p;
}
float stars(vec2 p){
  float h=hash(floor(p));
  vec2 d=fract(p)-.15-.7*fract(h*vec2(43.,71.));
  return smoothstep(.86,1.,h)*exp(-dot(d,d)*185.);
}
void main(){
  float r=length(uv);
  if(r>1.)discard;
  float t=time*(1.-field.z*2.);
  vec2 p=uv-(1.-r*r)*(field.xy+.075*vec2(cos(.43*t),sin(.57*t)));
  float d=length(p)+.008, depth=-log(d);
  float a=atan(p.y,p.x+.00001)+.25*t+1.45*depth;
  vec2 q=turn(p,1.45*depth+.25*t);
  float dust=0.,amp=.55;
  vec2 f=q*3.+depth*.4;
  for(int i=0;i<5;i++){
    dust+=amp*fog(f);
    f=mat2(1.62,1.27,-1.27,1.62)*f+.09*t;
    amp*=.52;
  }
  float plume=pow(max(0.,dust+.16*sin(3.*a+5.*dust)),3.);
  vec3 rgb=vec3(.008,.009,.046)+plume*mix(vec3(.56,.09,1.22),vec3(.03,1.08,1.32),.5+.5*sin(a*2.+dust*6.));
  rgb+=vec3(.65,.85,1.)*(stars(turn(p,.06*t)*26.)+stars(q*51.+.3*t)*.7);
  // Polar sectors fold the drifting caustics into concentric broken mirrors.
  float facet=abs(fract((a-depth*1.1)*2.864789)-.5);
  float layer=depth*5.+.58*t+facet*.72;
  float shard=hash(vec2(floor(layer),floor((a-depth*1.1)*2.864789)));
  vec3 split=abs(fract(layer+vec3(-.035,0.,.035)*r)-.5);
  rgb+=(.12+shard)*(.13*facet+exp(-split*46.)*.38)*smoothstep(.12,.87,r);
  rgb+=vec3(.32,.68,1.)*(exp(-45.*abs(d-.105))*.74+exp(-11.*d)*.52);
  vec3 fire=mix(vec3(1.,.29,.028),vec3(.16,.47,1.),field.z);
  float edge=1.-r;
  rgb+=fire*(.65+field.w)*(.32*exp(-8.*edge)+1.9*exp(-62.*edge));
  gl_FragColor=vec4(rgb,1.);
}`;

const sparkVertex =
  camera +
  `
attribute vec3 position;
attribute vec3 velocity;
attribute vec4 style;
varying vec2 axis;
varying vec3 radiance;
varying float stretch;
void main(){
  gl_Position=project(position);
  vec2 v=velocity.xy-position.xy*velocity.z/max(.5,3.+position.z);
  float speed=length(v);
  axis=v/max(.0001,speed);
  float size=max(1.6,style.w/max(.5,gl_Position.w));
  gl_PointSize=min(40.,size*(1.+speed*1.85));
  stretch=gl_PointSize/size;
  float heat=style.x;
  vec3 hot=vec3(1.,.12+.77*heat*heat,.025+.62*pow(heat,6.));
  vec3 cold=mix(vec3(.5,.06,1.),vec3(.38,1.,1.),heat*heat);
  radiance=mix(hot,cold,style.y)*style.z*heat;
}`;
const sparkFragment = `
varying vec2 axis;
varying vec3 radiance;
varying float stretch;
void main(){
  vec2 p=(gl_PointCoord-.5)*vec2(2.,-2.);
  vec2 q=vec2(dot(p,axis),dot(p,vec2(-axis.y,axis.x))*stretch);
  float k=dot(q,q);
  gl_FragColor=vec4(radiance*(exp(-3.8*k)+.12*exp(-.8*k))*(1.-smoothstep(.76,1.,length(p))),0.);
}`;

const COUNT = 7500;
const corners = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
function gate() {
  return {
    center: vec(),
    basis: new Float32Array(16),
    radius: 0,
    charge: 0,
    yaw: 0,
    pitch: 0,
    held: false,
    view: vec(),
    hand: null as HandState | null,
  };
}
type Gate = ReturnType<typeof gate>;
function point(out: Vec3, g: Gate, a: number, r: number, z = 0) {
  rotate(out, g.basis, Math.cos(a) * r, Math.sin(a) * r, z);
  return set(out, out.x + g.center.x, out.y + g.center.y, out.z + g.center.z);
}

export class EldritchPortal {
  private disc: Batch;
  private sparks: Batch;
  private gates = [gate(), gate()];
  private wrist = gate();
  private p = vec();
  private q = vec();
  private v = vec();
  private mid = vec();
  // Remaining life, inverse lifespan, source gate, transport phase.
  private life = new Float32Array(COUNT * 4);
  private count = 1;
  private demo = false;
  private collapse = -1;
  private flare = 0;
  private rift = 0;
  private arcing = false;
  private seeded = false;
  private lastCount = -1;
  private lastEnergy = -1;

  constructor(
    gl: WebGLRenderingContext,
    private callbacks: EngineCallbacks,
  ) {
    this.disc = new Batch(
      gl,
      new Float32Array(12 * 9),
      { position: 3, local: 2, lens: 4 },
      discVertex,
      discFragment,
    );
    try {
      this.sparks = new Batch(
        gl,
        new Float32Array(COUNT * 10),
        { position: 3, velocity: 3, style: 4 },
        sparkVertex,
        sparkFragment,
      );
    } catch (error) {
      this.disc.dispose();
      throw error;
    }
  }
  restore() {
    this.disc.restore();
    this.sparks.restore();
  }
  dispose() {
    this.disc.dispose();
    this.sparks.dispose();
  }
  release() {
    this.demo = this.arcing = this.seeded = false;
    this.collapse = -1;
    this.count = 1;
    this.flare = this.rift = 0;
    this.lastCount = -1;
    this.life.fill(0);
    for (const g of this.gates) {
      g.hand = null;
      g.held = false;
      g.radius = g.charge = 0;
    }
  }
  conjureDemo() {
    this.demo = true;
    this.count = 2;
    this.collapse = -1;
    this.flare = 1;
    this.life.fill(0);
    for (const g of this.gates) {
      g.held = false;
      g.radius = 0;
    }
    this.callbacks.onPortalEvent?.('open', set(this.mid, 0, 0, 0), 1.2);
  }
  implode() {
    if (!this.count || this.collapse >= 0) return;
    this.collapse = 0;
    this.demo = false;
    this.callbacks.onPortalEvent?.('implode', this.mid, 1.2);
  }

  private track(g: Gate, i: number, aspect: number, t: number, dt: number) {
    const hand = g.hand,
      dual = this.count === 2,
      scale = Math.min(1, aspect);
    const k = g.radius ? 1 - Math.exp(-13 * dt) : 1;
    const side = i ? -1 : 1,
      portrait = aspect < 0.86;
    let x = dual
      ? side * (portrait ? 0.22 * aspect : Math.min(0.62, aspect * 0.49))
      : 0.05 * scale * Math.sin(0.58 * t);
    let y = dual ? side * (portrait ? 0.344 : 0.105) : 0.043 * Math.cos(0.72 * t);
    let z = 0.07 * Math.sin(0.8 * t + i),
      yaw = side * 0.23 * Math.cos(0.66 * t),
      pitch = 0.17 * Math.sin(0.85 * t),
      power = 0;
    if (hand) {
      const palm = hand.palmCenter,
        tip = hand.joints[8],
        vel = hand.fingertipVelocities[1];
      const dx = (tip.x - palm.x) * aspect,
        dy = tip.y - palm.y;
      const swirl =
        Math.abs(dx * (vel.y - hand.palmVelocity.y) - dy * (vel.x - hand.palmVelocity.x) * aspect) /
        (0.012 + dx * dx + dy * dy);
      power = clamp(0.16 * swirl + 0.42 * hand.palmSpeed);
      if (hand.isPinching || dual) {
        const target = unproject(this.v, hand.isPinching ? hand.pinchPoint : palm, aspect);
        x = target.x;
        y = target.y;
        z = target.z;
        yaw = 0.99 * hand.palmNormal.x;
        pitch = -0.99 * hand.palmNormal.y;
        g.held = hand.isPinching;
      }
      g.view.x += (clamp(palm.x, -1, 1) * 0.23 - g.view.x) * k;
      g.view.y += (palm.y * 0.23 - g.view.y) * k;
    } else {
      g.view.x *= 1 - k;
      g.view.y *= 1 - k;
    }
    if (this.collapse < 0 && (!g.held || hand?.isPinching || dual)) {
      g.center.x += (x - g.center.x) * k;
      g.center.y += (y - g.center.y) * k;
      g.center.z += (z - g.center.z) * k;
      g.yaw += (yaw - g.yaw) * k;
      g.pitch += (pitch - g.pitch) * k;
    }
    rotation(g.basis, g.yaw, g.pitch);
    g.charge += (power - g.charge) * (1 - Math.exp(-dt * (power > g.charge ? 6 : 1.5)));
    const base = dual
      ? portrait
        ? Math.min(0.295, 0.53 * aspect)
        : Math.min(0.38, 0.37 * aspect)
      : 0.59 * scale;
    if (this.collapse < 0)
      g.radius += (base * (1 + 0.34 * g.charge + 0.13 * this.flare + 0.025 * Math.sin(3 * t)) - g.radius) * k;
    else g.radius *= Math.max(0, 1 - dt / Math.max(0.001, 0.34 - this.collapse));
  }

  private mandala(fx: Effects, g: Gate, i: number, t: number, shield: boolean) {
    const r = g.radius,
      h = i ? 0.54 : 0.095,
      a = (i ? -1 : 1) * t;
    const w = Math.max(0.0021, r * 0.009),
      gain = shield ? 0.55 : 0.38 + g.charge * 0.26;
    const p = this.p,
      q = this.q;
    for (let ring = 0; ring < 3; ring++) {
      const n = ring === 1 ? 72 : 96,
        rad = r * (ring === 0 ? 1 : ring === 1 ? 1.089 : 1.19);
      for (let j = 0; j < n; j++) {
        if (ring === 1 && j % 6 === 0) continue;
        const b = (j * TAU) / n + a * (ring === 1 ? -0.67 : 0.29);
        point(p, g, b, rad);
        point(q, g, b + TAU / n, rad);
        fx.beam(p.x, p.y, p.z, q.x, q.y, q.z, w * (ring ? 1 : 4), ring && i ? 0.73 : h, ring ? gain : 1.16);
        if (ring === 1) {
          point(p, g, b, r * 1.108);
          point(q, g, b + (j % 3 === 1 ? 0.036 : 0), r * (j % 3 ? 1.145 : 1.185));
          fx.beam(p.x, p.y, p.z, q.x, q.y, q.z, w * 1.45, h, gain * 1.65);
        }
      }
    }
    // Two interleaved triangles and a counter-spinning inscribed hexagon.
    for (let j = 0; j < 12; j++) {
      const b = (j * TAU) / 6 + (j < 6 ? 0.43 : -0.32) * a,
        rad = r * (j < 6 ? 1.035 : 0.93);
      point(p, g, b, rad);
      point(q, g, b + (j < 6 ? TAU / 3 : TAU / 6), rad);
      fx.beam(p.x, p.y, p.z, q.x, q.y, q.z, w, h, gain * (shield ? 1 : 0.54));
      fx.glow(p.x, p.y, p.z, w * 8, h, gain * 1.8);
    }
  }

  private bridge(fx: Effects, t: number) {
    const from = this.gates[0],
      to = this.gates[1],
      p = this.p,
      q = this.q;
    const a = from.center,
      b = to.center,
      dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const span = Math.min(0.42, (from.radius * 0.9) / length),
      end = 1 - Math.min(0.42, (to.radius * 0.9) / length);
    for (let strand = 0; strand < 4; strand++) {
      for (let j = 0; j <= 36; j++) {
        const u = j / 36,
          f = span + u * (end - span);
        const bend =
          Math.sin(Math.PI * u) *
          (0.042 * Math.sin(u * 9 + t * 6 + strand * 2) + 0.037 * (Math.random() - 0.5));
        set(
          q,
          a.x + dx * f - (bend * dy) / length,
          a.y + dy * f + (bend * dx) / length,
          a.z + (b.z - a.z) * f,
        );
        if (j)
          fx.beam(
            p.x,
            p.y,
            p.z,
            q.x,
            q.y,
            q.z,
            strand ? 0.004 : 0.022,
            u < 0.5 ? 0.085 : 0.55,
            this.rift * (strand ? 0.96 : 0.29),
          );
        set(p, q.x, q.y, q.z);
      }
    }
  }

  private particles(aspect: number, t: number, dt: number, height: number, burst: boolean) {
    const d = this.sparks.data,
      l = this.life,
      p = this.p,
      v = this.v;
    const drag = Math.exp(-1.36 * dt),
      pixel = clamp(height / 950, 0.72, 1.85);
    const collapse = this.collapse >= 0 && this.collapse < 0.34;
    let n = 0;
    for (let j = 0; j < COUNT; j++) {
      const s = j * 4,
        k = j * 10;
      let age = 0;
      if (l[s] <= 0 || burst) {
        if (!this.count) {
          d[k + 8] = 0;
          continue;
        }
        const i = this.count === 2 ? j % 2 : 0,
          g = this.gates[i],
          hand = g.hand;
        const a = Math.random() * TAU,
          dir = i ? -1 : 1,
          r = g.radius;
        const stream = this.count === 2 && j % 7 === 0 && !collapse && !burst;
        const finger = hand && j % 9 === 0 && !collapse && !burst;
        const speed = (0.1 + Math.random() ** 2 * 1.92) * (0.58 + g.charge + this.flare);
        let life = (0.18 + Math.random() ** 2 * 0.97) / (1 + 0.58 * g.charge);
        if (burst) {
          set(p, g.center.x, g.center.y, g.center.z);
          const launch = 0.27 + Math.random() * 2.38;
          set(v, Math.cos(a) * launch, Math.sin(a) * launch, Math.random() * 2 - 1);
          life = 0.32 + Math.random() * 1.18;
        } else if (stream) {
          point(p, g, a, 0.85 * r, -0.055 - 0.22 * Math.random());
          rotate(v, g.basis, -Math.cos(a) * r, -Math.sin(a) * r, 0.75);
          life = 1.17;
        } else {
          if (finger) unproject(p, hand.fingertips[j % 5], aspect);
          else point(p, g, a, r * (0.974 + 0.054 * Math.random()), 0.018 * (Math.random() - 0.5));
          const radial = (Math.random() - 0.18) * speed * 0.45;
          rotate(
            v,
            g.basis,
            radial * Math.cos(a) - dir * Math.sin(a) * speed,
            radial * Math.sin(a) + dir * Math.cos(a) * speed,
            (Math.random() - 0.5) * speed,
          );
        }
        if (!this.seeded && !stream && !burst) age = life * Math.random();
        l[s] = life - age;
        l[s + 1] = 1 / life;
        l[s + 2] = i;
        l[s + 3] = stream ? 1 : 0;
        d[k] = p.x + v.x * age;
        d[k + 1] = p.y + v.y * age - 0.39 * age * age;
        d[k + 2] = p.z + v.z * age;
        d[k + 3] = v.x;
        d[k + 4] = v.y - 0.78 * age;
        d[k + 5] = v.z;
        d[k + 7] = burst ? 0 : i;
        d[k + 8] = (0.23 + Math.random() ** 3 * 1.74) * (1 + g.charge + this.flare);
        d[k + 9] = pixel * (stream ? 5 : 1.3 + Math.random() * 2.45);
      }
      n = j + 1;
      const g = this.gates[this.count === 1 ? 0 : l[s + 2]];
      let x = d[k],
        y = d[k + 1],
        z = d[k + 2],
        vx = d[k + 3],
        vy = d[k + 4],
        vz = d[k + 5];
      if (collapse) {
        const pull = 1 / Math.max(0.024, 0.34 - this.collapse);
        vx = (g.center.x - x) * pull;
        vy = (g.center.y - y) * pull;
        vz = (g.center.z - z) * pull;
      } else {
        const noise = Math.sin(t * 7 + j * 0.71 + y * 13);
        vx = vx * drag + noise * 0.48 * dt;
        vy = vy * drag - (0.83 + 0.33 * noise) * dt;
        vz = vz * drag + noise * 0.26 * dt;
      }
      if (this.count === 2 && !collapse && l[s + 3] !== 2) {
        // Detect a front-to-back crossing in the moving rim's local tangent frame.
        rotate(p, g.basis, x - g.center.x, y - g.center.y, z - g.center.z, true);
        rotate(v, g.basis, vx, vy, vz, true);
        if (p.z <= 0 && p.z + v.z * dt >= 0 && p.x * p.x + p.y * p.y < g.radius * g.radius) {
          const dest = this.gates[1 - l[s + 2]],
            angle = Math.atan2(p.y, p.x);
          point(p, dest, angle, Math.min(0.94 * dest.radius, Math.hypot(p.x, p.y)), -0.02);
          rotate(v, dest.basis, Math.cos(angle) * 1.37, Math.sin(angle) * 1.37, -0.68);
          x = p.x;
          y = p.y;
          z = p.z;
          vx = v.x;
          vy = v.y;
          vz = v.z;
          d[k + 7] = 1 - l[s + 2];
          l[s + 3] = 2;
          l[s + 2] = 1 - l[s + 2];
          l[s] = 0.64;
          l[s + 1] = 1 / 0.64;
        }
      }
      d[k] = x + dt * vx;
      d[k + 1] = y + dt * vy;
      d[k + 2] = z + dt * vz;
      d[k + 3] = vx;
      d[k + 4] = vy;
      d[k + 5] = vz;
      d[k + 6] = Math.max(0, l[s] * l[s + 1]);
      l[s] -= dt;
    }
    this.sparks.count = n;
    this.seeded = true;
  }

  update(
    fx: Effects,
    frame: TrackingFrame,
    aspect: number,
    time: number,
    dt: number,
    viewportHeight: number,
  ) {
    const a = this.gates[0],
      b = this.gates[1],
      right = frame.rightHand,
      left = frame.leftHand;
    const both = !!(right && left);
    if (right?.justTriggeredFist || left?.justTriggeredFist) this.implode();
    let burst = false;
    if (this.collapse >= 0) {
      this.collapse += dt;
      if (this.collapse >= 0.34 && this.count) {
        burst = true;
        this.flare = 1;
      }
      if (this.collapse > 1.12) this.collapse = -1;
    } else {
      const prev = this.count,
        lead = right ?? left;
      if (both || this.demo) this.count = 2;
      else if (prev || (lead && !lead.isFist)) this.count = 1;
      if (this.count > prev) {
        this.flare = 1;
        this.callbacks.onPortalEvent?.('open', both ? frame.twoHandMidpoint : lead!.palmCenter, 1);
        this.life.fill(0);
      }
    }
    a.hand = right ?? (this.count === 1 ? left : null);
    b.hand = this.count === 2 ? left : null;
    this.flare *= Math.exp(-4 * dt);
    this.disc.count = 0;
    for (let i = 0; i < this.count; i++) {
      const g = this.gates[i];
      this.track(g, i, aspect, time, dt);
      if (g.radius > 0.004) {
        this.mandala(fx, g, i, time, false);
        const d = this.disc.data;
        for (let j = 0; j < 12; j += 2) {
          const u = corners[j],
            v = corners[j + 1],
            p = rotate(this.p, g.basis, u * g.radius, v * g.radius, 0);
          let k = this.disc.count++ * 9;
          d[k++] = g.center.x + p.x;
          d[k++] = g.center.y + p.y;
          d[k++] = g.center.z + p.z;
          d[k++] = u;
          d[k++] = v;
          d[k++] = g.view.x;
          d[k++] = g.view.y;
          d[k++] = i;
          d[k] = g.charge + this.flare;
        }
      }
      const h = g.hand;
      if (h && !h.isFist && this.collapse < 0) {
        const w = this.wrist;
        unproject(w.center, h.joints[0], aspect);
        rotation(w.basis, h.palmNormal.x, -h.palmNormal.y);
        w.radius = clamp(
          Math.hypot((h.joints[5].x - h.joints[17].x) * aspect, h.joints[5].y - h.joints[17].y),
          0.062,
          0.19,
        );
        this.mandala(fx, w, i, -time * 2, true);
        unproject(w.center, h.palmCenter, aspect);
        fx.glow(w.center.x, w.center.y, w.center.z, w.radius * 1.5, i ? 0.56 : 0.09, 0.72, 2);
      }
    }
    if (this.count) {
      const c = a.center,
        e = this.count === 2 ? b.center : c;
      const w = 1 + (c.z + e.z) / 6;
      set(this.mid, (c.x + e.x) / (2 * aspect * w), (c.y + e.y) / (2 * w), (c.z + e.z) / 2);
    }
    this.rift =
      this.count === 2 && this.collapse < 0 ? clamp(0.19 + (both ? frame.twoHandDistance - 0.42 : 0.73)) : 0;
    if (this.rift > 0.58 && !this.arcing) {
      this.callbacks.onPortalEvent?.('rift', this.mid, this.rift);
      this.arcing = true;
    } else if (this.rift < 0.34) this.arcing = false;
    if (this.rift) this.bridge(fx, time);
    this.particles(aspect, time, dt, viewportHeight, burst);
    if (burst) {
      this.count = 0;
      a.held = b.held = false;
    }
    if (!this.count && this.collapse >= 0.34) {
      const age = this.collapse - 0.34,
        x = this.mid.x * aspect,
        y = this.mid.y;
      fx.glow(x, y, 0, 1.35, 0.1, 4 * Math.exp(-12 * age));
      fx.glow(x, y, 0, 0.04 + age * 2.6, 0.095, 2.5 * Math.exp(-5 * age), 3);
    }
    const energy = Math.round(this.rift * 20);
    if (this.lastCount !== this.count || energy !== this.lastEnergy) {
      this.lastEnergy = energy;
      this.lastCount = this.count;
      this.callbacks.onPortalChange?.({ activePortals: this.count, riftEnergy: this.rift });
    }
  }
  draw(aspect: number, time: number, _ghostMode: GhostMode) {
    // Discarded exterior and zero-alpha sparks preserve the engine's camera clear.
    this.disc.draw(aspect, time);
    this.sparks.draw(aspect, time, true);
  }
}
