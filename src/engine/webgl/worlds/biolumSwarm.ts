import type { EngineCallbacks, GhostMode, HandState, TrackingFrame, Vec3 } from '../../../types/spatial';
import { Effects, TAU, camera, clamp, color, link, unproject, vec } from '../glUtils';

export const BOID_COUNT = 2400;
const GX = 8;
const GY = 8;
const GZ = 6;
const CELLS = GX * GY * GZ;
/** Neighbourhood radius; see the cell walk in `flock` for why it is exact. */
const SIGHT = 0.15;
/** Neighbours sampled per cell. Dense cells rotate through their members. */
const CELL_SAMPLES = 5;
const Z_NEAR = -0.8;
const Z_FAR = 1.45;
const HALF_HEIGHT = 1.25;

/** Dinoflagellate flash: rise, glow, and a refractory pause, in seconds. */
const FLASH_RISE = 0.05;
const FLASH_RELAY_END = 0.15;
const FLASH_REFRACTORY = 1.25;
const RELAY_LOSS = 0.965;

const SONAR_COUNT = 4;
const SONAR_SPEED = 1.55;
const SONAR_LIFE = 2.1;
const PANIC_SPEED = 1.8;

/*
 * One manta: 7 vertices, 6 triangles. x spans the wings, y runs tail -> nose,
 * z is the raised dorsal ridge (also an outline distance for the shader).
 */
const SHAPE = [
  0, 0.78, 0.1, // nose
  -1.05, -0.2, 0, // left wing tip, swept back
  1.05, -0.2, 0, // right wing tip
  0, 0.16, 1, // dorsal ridge
  -0.16, -0.36, 0.2, // tail root, left
  0.16, -0.36, 0.2, // tail root, right
  0, -1.4, 0, // tail tip
];
const TRIANGLES = [0, 1, 3, 0, 3, 2, 1, 4, 3, 3, 5, 2, 3, 4, 5, 4, 6, 5];
const SHAPE_VERTS = SHAPE.length / 3;
/** position 3, velocity 3, bank 1, light 1 (negative = sonar gold). */
const STRIDE = 8;
const STATIC_STRIDE = 7;

const vertex =
  camera +
  color +
  `
attribute vec3 shape;
attribute vec4 seed;
attribute vec3 position;
attribute vec3 velocity;
attribute vec2 motion;
uniform float split;
uniform float scale;
varying vec2 body;
varying vec3 rgb;
varying vec2 glow;
varying float ridge;
void main(){
  float speed=length(velocity);
  vec3 f=velocity/max(speed,.0001);
  // Backs lean toward the viewer so wings read as wings; banking rolls them.
  vec3 up=normalize(vec3(.06,.42,-.91)+f.yzx*.05);
  vec3 side=normalize(cross(f,up)+vec3(.0001,0.,0.));
  vec3 back=cross(side,f);
  float cb=cos(motion.x),sb=sin(motion.x);
  vec3 s=side*cb+back*sb,u=back*cb-side*sb;
  float size=seed.y*scale;
  float beat=time*(6.5+seed.z*4.)+seed.x*6.2831;
  float span=abs(shape.x);
  // The wing beat lags toward the tips; the tail whips in a travelling wave.
  float flap=sin(beat-span*1.25)*span*(.38+.24*min(speed,1.6));
  float whip=sin(beat*.72+shape.y*3.4)*min(0.,shape.y+.2)*.24;
  float stretch=1.+min(speed,2.)*.16;
  vec3 p=position+size*(
    s*(shape.x*(1.-.16*abs(sin(beat)))+whip)
    +f*shape.y*stretch
    +u*(flap+shape.z*.22));
  gl_Position=project(p);

  float e=abs(motion.y);
  float gold=step(motion.y,0.)*step(.001,e);
  float hue=.49+.12*seed.z+.15*sin(position.x*2.1+position.y*1.7+time*.23);
  // Colony zero is cyan-emerald, colony one is coral-magenta.
  float rival=mix(.395+.10*seed.z,.90+.10*seed.z,seed.w);
  vec3 base=mix(tint(hue),tint(rival),split);
  vec3 flare=mix(vec3(.18,1.,.93),mix(vec3(.25,1.,.78),vec3(1.,.34,.42),seed.w),split);
  flare=mix(flare,vec3(.52,.30,1.),.55*smoothstep(.45,.05,e)*(1.-split));
  flare=mix(flare,vec3(1.,.80,.30),gold);
  rgb=mix(base,flare,smoothstep(.02,.35,e));
  // Water swallows distant light.
  glow=vec2((.36+.14*min(speed,1.6))*exp(-max(0.,position.z+.25)*.72),e);
  body=shape.xy;
  ridge=shape.z;
}
`;
const fragment = `
varying vec2 body;
varying vec3 rgb;
varying vec2 glow;
varying float ridge;
uniform float time;
uniform float alpha;
void main(){
  float across=abs(body.x);
  float spine=exp(-across*13.)*(.55+.45*sin(body.y*16.-time*9.));
  float rim=exp(-ridge*9.)*smoothstep(-1.5,-.2,body.y);
  float veins=.5+.5*sin(across*21.-body.y*9.-time*5.);
  float wing=(.34+.30*veins)*(1.-.35*across);
  float light=glow.x*(wing+rim*.55+max(0.,spine)*1.35)+glow.y*(.10+wing*.42+rim*.45+.8*exp(-across*7.));
  vec3 c=rgb*light+vec3(.85,1.,.95)*(max(0.,spine)*glow.x*.45+glow.y*glow.y*exp(-across*10.)*.42);
  // Brighter bodies cover more, so a dense flashing shoal keeps its colour
  // instead of summing to white.
  gl_FragColor=vec4(c,clamp(alpha*(.6+.4*ridge)+glow.y*.55,0.,.9));
}
`;

interface SwarmProgram {
  program: WebGLProgram;
  shape: number;
  seed: number;
  position: number;
  velocity: number;
  motion: number;
  aspect: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  split: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  alpha: WebGLUniformLocation | null;
}

interface SonarRing {
  p: Vec3;
  age: number;
  power: number;
}

/** Per-hand interaction state in world space. */
interface HandField {
  active: boolean;
  mode: 'lure' | 'nest' | 'idle';
  strength: number;
  palm: Vec3;
  pinch: Vec3;
  velocity: Vec3;
  tips: Vec3[];
  panicCooldown: number;
  lastFist: number;
}

const createField = (): HandField => ({
  active: false,
  mode: 'idle',
  strength: 0,
  palm: vec(),
  pinch: vec(),
  velocity: vec(),
  tips: [vec(), vec(), vec(), vec(), vec()],
  panicCooldown: 0,
  lastFist: -1,
});

/** x, y, parent, sway order, hue, radius per coral node. */
const CORAL_STRIDE = 6;
const CORAL_NODES = 132;

export class BiolumSwarm {
  private readonly pos = new Float32Array(BOID_COUNT * 3);
  private readonly vel = new Float32Array(BOID_COUNT * 3);
  private readonly bank = new Float32Array(BOID_COUNT);
  /** Seconds since this organism last flashed, and how brightly. */
  private readonly flashAge = new Float32Array(BOID_COUNT).fill(10);
  private readonly flashPower = new Float32Array(BOID_COUNT);
  private readonly gold = new Uint8Array(BOID_COUNT);
  private readonly seeds = new Float32Array(BOID_COUNT * 4);

  private readonly cellOf = new Uint16Array(BOID_COUNT);
  private readonly cellStart = new Uint16Array(CELLS + 1);
  private readonly cellFill = new Uint16Array(CELLS);
  private readonly members = new Uint16Array(BOID_COUNT);
  /** Centres of the densest cells, refreshed every frame: x, y, z, count. */
  private readonly clusters = new Float32Array(4 * 4);

  private readonly dynamic = new Float32Array(BOID_COUNT * SHAPE_VERTS * STRIDE);
  private readonly fixed = new Float32Array(BOID_COUNT * SHAPE_VERTS * STATIC_STRIDE);
  private readonly indices = new Uint16Array(BOID_COUNT * TRIANGLES.length);
  private program: SwarmProgram | null = null;
  private dynamicBuffer: WebGLBuffer | null = null;
  private fixedBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private uploaded = false;

  private readonly fields: readonly [HandField, HandField] = [createField(), createField()];
  private readonly sonar: SonarRing[] = Array.from({ length: SONAR_COUNT }, () => ({
    p: vec(),
    age: 10,
    power: 0,
  }));
  private sonarCursor = 0;
  private sonarCooldown = 0;
  /** Two attractors: one per colony, or both halves of a single murmuration. */
  private readonly goals: readonly [Vec3, Vec3] = [vec(), vec()];
  private readonly coral = new Float32Array(CORAL_NODES * CORAL_STRIDE);
  private readonly coralXY = new Float32Array(CORAL_NODES * 2);

  private manualSplit = false;
  private split = false;
  private splitLevel = 0;
  private panic = 0;
  private aspect = 0.5;
  private tick = 0;
  private nextSpark = 0.4;
  private flockSpeed = 0;
  private reportedSpeed = 0;
  private reportTimer = 0;
  private clash = 0;
  private placed = false;

  constructor(
    private readonly gl: WebGLRenderingContext,
    private readonly callbacks: EngineCallbacks,
  ) {
    for (let i = 0; i < BOID_COUNT; i++) {
      const s = i * 4;
      this.seeds[s] = Math.random();
      this.seeds[s + 1] = 0.66 + Math.random() ** 3 * 0.95;
      this.seeds[s + 2] = Math.random();
      this.seeds[s + 3] = i & 1;
      for (let v = 0; v < SHAPE_VERTS; v++) {
        const o = (i * SHAPE_VERTS + v) * STATIC_STRIDE;
        for (let k = 0; k < 3; k++) this.fixed[o + k] = SHAPE[v * 3 + k];
        for (let k = 0; k < 4; k++) this.fixed[o + 3 + k] = this.seeds[s + k];
      }
      for (let t = 0; t < TRIANGLES.length; t++)
        this.indices[i * TRIANGLES.length + t] = i * SHAPE_VERTS + TRIANGLES[t];
    }
    this.growCoral();
    try {
      this.restore();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  restore(): void {
    const gl = this.gl;
    const p = link(gl, vertex, fragment);
    this.program = {
      program: p,
      shape: gl.getAttribLocation(p, 'shape'),
      seed: gl.getAttribLocation(p, 'seed'),
      position: gl.getAttribLocation(p, 'position'),
      velocity: gl.getAttribLocation(p, 'velocity'),
      motion: gl.getAttribLocation(p, 'motion'),
      aspect: gl.getUniformLocation(p, 'aspect'),
      time: gl.getUniformLocation(p, 'time'),
      split: gl.getUniformLocation(p, 'split'),
      scale: gl.getUniformLocation(p, 'scale'),
      alpha: gl.getUniformLocation(p, 'alpha'),
    };
    this.fixedBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fixedBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.fixed, gl.STATIC_DRAW);
    this.dynamicBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.dynamic, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.uploaded = false;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program?.program ?? null);
    gl.deleteBuffer(this.dynamicBuffer);
    gl.deleteBuffer(this.fixedBuffer);
    gl.deleteBuffer(this.indexBuffer);
    this.program = null;
    this.dynamicBuffer = this.fixedBuffer = this.indexBuffer = null;
  }

  /** Lets go of every hand, e.g. when another world becomes active. */
  release(): void {
    for (const field of this.fields) {
      field.active = false;
      field.strength = 0;
      field.mode = 'idle';
    }
    this.panic = 0;
  }

  /** Fires from the first active hand, or from the centre when none is up. */
  sonarPulse(): void {
    for (const field of this.fields)
      if (field.active) {
        this.ping(field.palm, 1);
        return;
      }
    const p = this.goals[0];
    p.x = p.y = p.z = 0;
    this.ping(p, 1);
  }

  toggleColonies(): void {
    this.manualSplit = !this.manualSplit;
    this.applySplit();
  }

  private ping(origin: Vec3, intensity: number): void {
    if (this.sonarCooldown > 0) return;
    this.sonarCooldown = 0.22;
    const ring = this.sonar[this.sonarCursor++ % SONAR_COUNT];
    ring.p.x = origin.x;
    ring.p.y = origin.y;
    ring.p.z = origin.z;
    ring.age = 0;
    ring.power = intensity;
    // Report in tracking space, like every other world's origin.
    const w = 1 + origin.z / 3;
    this.callbacks.onSonarPulse?.(
      { x: origin.x / (this.aspect * w), y: origin.y / w, z: origin.z },
      intensity,
    );
  }

  private applySplit(): void {
    const split = this.manualSplit || (this.fields[0].active && this.fields[1].active);
    if (split === this.split) return;
    this.split = split;
    this.report();
  }

  private report(): void {
    this.reportTimer = 0;
    this.reportedSpeed = this.flockSpeed;
    this.callbacks.onBiolumChange?.({ splitColonies: this.split, flockSpeed: this.flockSpeed });
  }

  update(
    fx: Effects,
    frame: TrackingFrame,
    aspect: number,
    time: number,
    dt: number,
    viewportHeight: number,
  ): void {
    this.aspect = aspect;
    this.uploaded = false;
    this.tick++;
    if (!this.placed) this.scatterInitial(aspect);
    this.sonarCooldown -= dt;
    this.readHands(frame, aspect, dt);
    this.applySplit();
    this.splitLevel += ((this.split ? 1 : 0) - this.splitLevel) * (1 - Math.exp(-dt / 0.35));
    this.panic *= Math.exp(-dt * 1.5);
    this.steerGoals(aspect, time);
    this.spark(dt);
    this.hash(aspect);
    this.flock(aspect, time, dt);
    for (const ring of this.sonar) ring.age += dt;
    this.write();

    const hairline = Math.max(0.0042, 2.6 / Math.max(1, viewportHeight));
    this.emitOcean(fx, aspect, time);
    this.emitHands(fx, time, hairline);
    this.emitSonar(fx, time);

    this.reportTimer += dt;
    if (this.reportTimer > 0.5 && Math.abs(this.flockSpeed - this.reportedSpeed) > 0.08)
      this.report();
  }

  // ---- Hands ---------------------------------------------------------------

  private readHands(frame: TrackingFrame, aspect: number, dt: number): void {
    for (let n = 0; n < 2; n++) {
      const field = this.fields[n],
        hand: HandState | undefined = frame.hands[n];
      field.panicCooldown -= dt;
      field.active = hand !== undefined && hand.active;
      const goal = field.active ? 1 : 0;
      field.strength += (goal - field.strength) * (1 - Math.exp(-dt / (goal ? 0.12 : 0.3)));
      if (!hand || !field.active) {
        field.mode = 'idle';
        continue;
      }
      unproject(field.palm, hand.palmCenter, aspect);
      unproject(field.pinch, hand.pinchPoint, aspect);
      for (let f = 0; f < 5; f++) unproject(field.tips[f], hand.fingertips[f], aspect);
      field.velocity.x = clamp(hand.palmVelocity.x * aspect, -5, 5);
      field.velocity.y = clamp(hand.palmVelocity.y, -5, 5);
      field.velocity.z = clamp(hand.palmVelocity.z, -3, 3);
      field.mode = hand.isPinching ? 'nest' : hand.isFist ? 'idle' : 'lure';
      if (hand.justTriggeredFist && field.lastFist !== frame.timestamp) {
        field.lastFist = frame.timestamp;
        this.ping(field.palm, 1);
      }
      if (hand.palmSpeed > PANIC_SPEED && !hand.isPinching && field.panicCooldown <= 0) {
        field.panicCooldown = 0.55;
        this.startle(field, clamp(hand.palmSpeed / 4, 0.5, 1.2));
      }
    }
  }

  /** Predator strike: a shock outward from the palm plus a flash front. */
  private startle(field: HandField, force: number): void {
    this.panic = Math.max(this.panic, force);
    const { pos, vel } = this,
      c = field.palm,
      v = field.velocity;
    for (let i = 0, j = 0; i < BOID_COUNT; i++, j += 3) {
      const dx = pos[j] - c.x,
        dy = pos[j + 1] - c.y,
        dz = pos[j + 2] - c.z;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.02;
      if (r > 0.85) continue;
      const k = (1 - r / 0.85) * force,
        out = (1.9 * k) / r;
      vel[j] += dx * out + v.x * k * 0.3 + (this.seeds[i * 4] - 0.5) * k;
      vel[j + 1] += dy * out + v.y * k * 0.3 + (this.seeds[i * 4 + 2] - 0.5) * k;
      vel[j + 2] += dz * out;
      // Only the nearest cells fire; neighbours relay the wave from there.
      if (r < 0.24) this.ignite(i, 1, 0);
    }
  }

  private steerGoals(aspect: number, time: number): void {
    const [a, b] = this.goals,
      [f, g] = this.fields;
    const w = Math.min(aspect * 0.72, 0.95);
    if (f.active && g.active) {
      // Rival colonies orbit their palms, then lunge at each other and clash.
      const lunge = Math.max(0, Math.sin(time * 1.25)) ** 9;
      this.clash = lunge;
      for (let n = 0; n < 2; n++) {
        const own = this.fields[n].palm,
          rival = this.fields[1 - n].palm,
          goal = this.goals[n];
        goal.x = own.x + (rival.x - own.x) * lunge * 0.52;
        goal.y = own.y + (rival.y - own.y) * lunge * 0.52;
        goal.z = own.z + (rival.z - own.z) * lunge * 0.52;
      }
      return;
    }
    this.clash = 0;
    if (this.split) {
      const t = time * 0.55,
        r = 0.62 + 0.38 * Math.cos(time * 0.43);
      a.x = Math.cos(t) * w * r;
      a.y = Math.sin(t) * 0.52 * r;
      a.z = 0.25 + Math.sin(t * 0.8) * 0.4;
      b.x = -a.x;
      b.y = -a.y;
      b.z = 0.5 - a.z;
      return;
    }
    // One murmuration, led around by two points that braid past each other.
    a.x = Math.sin(time * 0.37) * w;
    a.y = Math.sin(time * 0.53 + 0.8) * 0.56;
    a.z = 0.25 + Math.cos(time * 0.31) * 0.55;
    b.x = Math.sin(time * 0.37 + 1.25) * w * 0.9;
    b.y = Math.sin(time * 0.53 + 2) * 0.6;
    b.z = 0.25 + Math.cos(time * 0.31 + 1.4) * 0.55;
  }

  // ---- Light propagation ---------------------------------------------------

  private ignite(i: number, power: number, gold: number): void {
    this.flashAge[i] = 0;
    this.flashPower[i] = power;
    this.gold[i] = gold;
  }

  /** Spontaneous flashes keep slow waves rolling through an undisturbed flock. */
  private spark(dt: number): void {
    this.nextSpark -= dt;
    if (this.nextSpark > 0) return;
    this.nextSpark = this.split ? 0.9 + Math.random() : 1.5 + Math.random() * 1.6;
    const i = Math.floor(Math.random() * BOID_COUNT);
    if (this.flashAge[i] > FLASH_REFRACTORY) this.ignite(i, 0.95, 0);
  }

  // ---- Flocking ------------------------------------------------------------

  private scatterInitial(aspect: number): void {
    this.placed = true;
    for (let i = 0, j = 0; i < BOID_COUNT; i++, j += 3) {
      const a = this.seeds[i * 4] * TAU,
        r = 0.15 + 0.6 * Math.sqrt(this.seeds[i * 4 + 2]);
      this.pos[j] = Math.cos(a) * r * Math.min(1.4, aspect * 1.3);
      this.pos[j + 1] = Math.sin(a) * r * 1.1;
      this.pos[j + 2] = 0.25 + (Math.random() - 0.5) * 1.1;
      this.vel[j] = -Math.sin(a) * 0.5;
      this.vel[j + 1] = Math.cos(a) * 0.5;
      this.vel[j + 2] = (Math.random() - 0.5) * 0.3;
    }
  }

  /** Counting sort into an 8x8x6 grid: contiguous buckets, zero allocation. */
  private hash(aspect: number): void {
    const { pos, cellOf, cellStart, cellFill, members, clusters } = this;
    const halfWidth = Math.max(0.64, aspect * 1.3);
    const sx = GX / (2 * halfWidth),
      sy = GY / (2 * HALF_HEIGHT),
      sz = GZ / (Z_FAR - Z_NEAR);
    cellFill.fill(0);
    for (let i = 0, j = 0; i < BOID_COUNT; i++, j += 3) {
      const cx = clamp(((pos[j] + halfWidth) * sx) | 0, 0, GX - 1),
        cy = clamp(((pos[j + 1] + HALF_HEIGHT) * sy) | 0, 0, GY - 1),
        cz = clamp(((pos[j + 2] - Z_NEAR) * sz) | 0, 0, GZ - 1);
      const c = cx + GX * (cy + GY * cz);
      cellOf[i] = c;
      cellFill[c]++;
    }
    let sum = 0;
    for (let n = 0; n < 4; n++) clusters[n * 4 + 3] = 0;
    for (let c = 0; c < CELLS; c++) {
      const n = cellFill[c];
      cellStart[c] = sum;
      cellFill[c] = sum;
      sum += n;
      // Insertion into the four densest cells seen so far.
      if (n <= clusters[15]) continue;
      let slot = 3;
      while (slot > 0 && n > clusters[slot * 4 - 1]) {
        for (let k = 0; k < 4; k++) clusters[slot * 4 + k] = clusters[slot * 4 - 4 + k];
        slot--;
      }
      const cz = (c / (GX * GY)) | 0,
        cy = ((c / GX) | 0) % GY,
        cx = c % GX;
      clusters[slot * 4] = (cx + 0.5) / sx - halfWidth;
      clusters[slot * 4 + 1] = (cy + 0.5) / sy - HALF_HEIGHT;
      clusters[slot * 4 + 2] = (cz + 0.5) / sz + Z_NEAR;
      clusters[slot * 4 + 3] = n;
    }
    cellStart[CELLS] = sum;
    for (let i = 0; i < BOID_COUNT; i++) members[cellFill[cellOf[i]]++] = i;
  }

  private flock(aspect: number, time: number, dt: number): void {
    const { pos, vel, bank, seeds, members, cellStart, flashAge, flashPower, gold } = this;
    const halfWidth = Math.max(0.64, aspect * 1.3);
    const sx = GX / (2 * halfWidth),
      sy = GY / (2 * HALF_HEIGHT),
      sz = GZ / (Z_FAR - Z_NEAR);
    const split = this.split,
      panic = this.panic,
      calm = 1 / (1 + panic * 3);
    const [f0, f1] = this.fields;
    const two = f0.active && f1.active,
      tick = this.tick;
    const sight2 = SIGHT * SIGHT;
    const bankEase = 1 - Math.exp(-dt / 0.16);
    const spin = time * 1.5,
      brake = Math.exp(-dt * 9);
    let speedSum = 0;

    for (let i = 0, j = 0, s = 0; i < BOID_COUNT; i++, j += 3, s += 4) {
      const x = pos[j],
        y = pos[j + 1],
        z = pos[j + 2];
      let vx = vel[j],
        vy = vel[j + 1],
        vz = vel[j + 2];
      const colony = i & 1,
        a0 = seeds[s],
        a1 = seeds[s + 2];

      // --- Neighbours. Cells are at least SIGHT wide in x (walk 3) and at least
      // 2 * SIGHT in y and z (walk the 2 nearer), so these 12 cover the sphere.
      const gx = (x + halfWidth) * sx,
        gy = (y + HALF_HEIGHT) * sy,
        gz = (z - Z_NEAR) * sz;
      const cx = clamp(gx | 0, 0, GX - 1);
      const y0 = clamp(Math.floor(gy - 0.5), 0, GY - 1),
        y1 = clamp(Math.floor(gy + 0.5), 0, GY - 1);
      const z0 = clamp(Math.floor(gz - 0.5), 0, GZ - 1),
        z1 = clamp(Math.floor(gz + 0.5), 0, GZ - 1);
      const x0 = cx > 0 ? cx - 1 : 0,
        x1 = cx < GX - 1 ? cx + 1 : cx;
      let n = 0,
        ax = 0,
        ay = 0,
        az = 0,
        px = 0,
        py = 0,
        pz = 0,
        rx = 0,
        ry = 0,
        rz = 0,
        relay = 0,
        relayGold = 0;
      for (let kz = z0; kz <= z1; kz++)
        for (let ky = y0; ky <= y1; ky++)
          for (let kx = x0; kx <= x1; kx++) {
            const c = kx + GX * (ky + GY * kz),
              from = cellStart[c],
              count = cellStart[c + 1] - from;
            if (!count) continue;
            const take = count < CELL_SAMPLES ? count : CELL_SAMPLES;
            let m = count > CELL_SAMPLES ? (i * 7 + tick * 5) % count : 0;
            for (let q = 0; q < take; q++) {
              const o = members[from + m];
              if (++m === count) m = 0;
              if (o === i) continue;
              const k = o * 3,
                dx = pos[k] - x,
                dy = pos[k + 1] - y,
                dz = pos[k + 2] - z;
              const r2 = dx * dx + dy * dy + dz * dz;
              if (r2 > sight2) continue;
              const age = flashAge[o];
              if (age > FLASH_RISE && age < FLASH_RELAY_END && flashPower[o] > relay) {
                relay = flashPower[o];
                relayGold = gold[o];
              }
              const rival = split && (o & 1) !== colony;
              const push = (rival ? 2.6 : 1) * (1 - r2 / sight2) * (0.0016 / (r2 + 0.0007));
              rx -= dx * push;
              ry -= dy * push;
              rz -= dz * push;
              if (rival) continue;
              n++;
              ax += vel[k];
              ay += vel[k + 1];
              az += vel[k + 2];
              px += dx;
              py += dy;
              pz += dz;
            }
          }

      let fx = rx * 34,
        fy = ry * 34,
        fz = rz * 34;
      if (n) {
        const inv = 1 / n;
        fx += (ax * inv - vx) * 3.1 * calm + px * inv * 6.5 * calm;
        fy += (ay * inv - vy) * 3.1 * calm + py * inv * 6.5 * calm;
        fz += (az * inv - vz) * 3.1 * calm + pz * inv * 6.5 * calm;
      }

      // --- Flash relay: fire once, pass the light on, then rest.
      const age = (flashAge[i] += dt);
      if (relay > 0.34 && age > FLASH_REFRACTORY) {
        flashAge[i] = 0;
        flashPower[i] = relay * RELAY_LOSS;
        gold[i] = relayGold;
      }
      for (let w = 0; w < SONAR_COUNT; w++) {
        const ring = this.sonar[w];
        if (ring.age > SONAR_LIFE) continue;
        const dx = x - ring.p.x,
          dy = y - ring.p.y,
          dz = z - ring.p.z;
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz),
          front = ring.age * SONAR_SPEED;
        if (r > front || r < front - SONAR_SPEED * dt - 0.03) continue;
        if (flashAge[i] > 0.25) {
          flashAge[i] = 0;
          flashPower[i] = 1.15 * ring.power;
          gold[i] = a1 < 0.62 ? 1 : 0;
        }
        const kick = 0.34 / (r + 0.2);
        vx += dx * kick;
        vy += dy * kick;
        vz += dz * kick;
      }

      // --- Where this organism wants to be.
      const field = two ? (colony ? f1 : f0) : f0.active ? f0 : f1;
      let cruise = 0.42 + 0.16 * a1;
      if (field.active && field.mode === 'nest') {
        // DNA: two strands, base-pair rungs, and a torus roll at either end.
        const c = field.pinch,
          flow = (a0 + time * (0.045 + 0.012 * a1)) % 1;
        const rung = a1 > 0.84;
        const u = rung ? (Math.floor(flow * 15) + 0.5) / 15 : flow,
          e = 2 * u - 1;
        const flare = e * e * Math.abs(e);
        const phase = u * TAU * 2.1 - spin + colony * Math.PI;
        const lateral = rung ? 1 - (a1 - 0.84) * 12.4 : 1;
        const radius = (0.125 + 0.17 * flare + 0.012 * Math.sin(a0 * 97)) * lateral;
        const roll = flare * 0.16 * Math.sin(spin * 1.7 + a0 * 40);
        const tx = c.x + Math.cos(phase) * radius * Math.min(1.25, 0.72 + aspect * 0.6),
          ty = c.y + e * 0.52 * (1 - 0.18 * flare) + roll,
          tz = c.z + 0.1 + Math.sin(phase) * radius * 1.5;
        const k = 26 * field.strength,
          damp = 6.4 * field.strength;
        // Lead along the strand, so bodies align with the helix they swim.
        const swim = -1.5 * radius;
        fx = fx * 0.35 + (tx - x) * k - vx * damp - Math.sin(phase) * swim * damp;
        fy = fy * 0.35 + (ty - y) * k - vy * damp + 0.11 * damp;
        fz = fz * 0.35 + (tz - z) * k - vz * damp + Math.cos(phase) * swim * damp * 1.5;
        cruise = 0;
      } else if (field.active && field.mode === 'lure') {
        const tip = field.tips[(i >> 1) % 5],
          goal = two ? this.goals[colony] : field.palm;
        // Ribbons: stream to one fingertip, orbit it, and trail off the palm.
        const pullTip = two ? 0.55 * (1 - this.clash) : 0.68;
        const sweep = Math.sin(time * 0.8 + a0 * 5) * 0.07;
        const tx = goal.x + (tip.x - goal.x) * pullTip + sweep,
          ty = goal.y + (tip.y - goal.y) * pullTip + sweep * 0.6,
          tz = goal.z + (tip.z - goal.z) * pullTip + 0.12 * Math.sin(a0 * 31);
        const dx = tx - x,
          dy = ty - y,
          dz = tz - z;
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.03;
        const want = field.strength * calm * (two ? 3.7 : 2.9) * Math.min(1, r * 3.2);
        const orbit = field.strength * calm * 1.55 * Math.exp(-r * 2.3) * (colony ? -1 : 1);
        fx += (dx / r) * want - (dy / r) * orbit + (dz / r) * orbit * 0.5;
        fy += (dy / r) * want + (dx / r) * orbit;
        fz += (dz / r) * want * 1.1 - (dx / r) * orbit * 0.5;
        cruise += 0.16;
      } else {
        const goal = this.goals[colony];
        // Personal offsets stretch the shoal into a wide, view-filling ribbon.
        const reach = split ? 0.3 : 0.62;
        const dx = goal.x + (a0 - 0.5) * reach * (0.5 + aspect) - x,
          dy = goal.y + (a1 - 0.5) * reach - y,
          dz = goal.z - z;
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.05;
        const want = (split ? 1.5 : 1.05) * calm * Math.min(1, r * 1.8);
        // Divergence-free swirl sheets fold the flock into ribbons.
        fx += (dx / r) * want + 0.62 * Math.sin(y * 4.3 + time * 0.7 + z * 2);
        fy += (dy / r) * want + 0.62 * Math.sin(z * 3.7 - time * 0.6 + x * 2.6);
        fz += (dz / r) * want + 0.5 * Math.sin(x * 4.1 + time * 0.5 - y * 1.7);
      }

      // --- Predator: an active, fast palm keeps repelling during panic.
      if (panic > 0.08) {
        for (let h = 0; h < 2; h++) {
          const p = this.fields[h];
          if (!p.active || p.mode === 'nest') continue;
          const dx = x - p.palm.x,
            dy = y - p.palm.y,
            dz = z - p.palm.z,
            r2 = dx * dx + dy * dy + dz * dz;
          if (r2 > 0.5) continue;
          const k = (panic * 2.4 * (1 - r2 * 2)) / (Math.sqrt(r2) + 0.06);
          fx += dx * k;
          fy += dy * k;
          fz += dz * k;
        }
        cruise += panic * 1.5;
      }

      const force = Math.sqrt(fx * fx + fy * fy + fz * fz),
        limit = 7 + panic * 9;
      if (force > limit) {
        const k = limit / force;
        fx *= k;
        fy *= k;
        fz *= k;
      }
      vx += fx * dt;
      vy += fy * dt;
      vz += fz * dt;

      // --- Soft aquarium walls that widen with depth, like the view frustum.
      // They act past the steering limit and absorb outward speed, so even a
      // full panic stays on screen.
      const depth = 1 + z / 3,
        wall = Math.min(halfWidth, aspect * depth) * 0.93,
        ceiling = Math.min(HALF_HEIGHT, depth) * 0.9;
      if (x > wall) vx = Math.max(vx, 0) * brake + Math.min(vx, 0) - (x - wall) * 20 * dt;
      else if (x < -wall) vx = Math.min(vx, 0) * brake + Math.max(vx, 0) - (x + wall) * 20 * dt;
      if (y > ceiling) vy = Math.max(vy, 0) * brake + Math.min(vy, 0) - (y - ceiling) * 20 * dt;
      else if (y < -ceiling)
        vy = Math.min(vy, 0) * brake + Math.max(vy, 0) - (y + ceiling) * 20 * dt;
      if (z > 1.1) vz = Math.max(vz, 0) * brake + Math.min(vz, 0) - (z - 1.1) * 20 * dt;
      else if (z < -0.45) vz = Math.min(vz, 0) * brake + Math.max(vz, 0) - (z + 0.45) * 20 * dt;

      let speed = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-5;
      if (cruise > 0) {
        const goal = speed + (cruise - speed) * (1 - Math.exp(-dt * 1.7));
        const k = goal / speed;
        vx *= k;
        vy *= k;
        vz *= k;
        speed = goal;
      }
      const top = 1.15 + panic * 1.6;
      if (speed > top) {
        const k = top / speed;
        vx *= k;
        vy *= k;
        vz *= k;
        speed = top;
      }
      speedSum += speed;

      // Bank into the turn: lateral acceleration in the screen plane.
      const lateral = (fx * vy - fy * vx) / speed;
      bank[i] += (clamp(lateral * 0.24, -1.15, 1.15) - bank[i]) * bankEase;

      vel[j] = vx;
      vel[j + 1] = vy;
      vel[j + 2] = vz;
      pos[j] = clamp(x + vx * dt, -halfWidth * 1.15, halfWidth * 1.15);
      pos[j + 1] = clamp(y + vy * dt, -1.4, 1.4);
      pos[j + 2] = clamp(z + vz * dt, -0.72, 1.4);
    }
    this.flockSpeed += (speedSum / BOID_COUNT - this.flockSpeed) * (1 - Math.exp(-dt / 0.2));
  }

  /** Expands organisms to manta vertices; the GPU orients and animates them. */
  private write(): void {
    const { pos, vel, bank, flashAge, flashPower, gold, dynamic } = this;
    for (let i = 0, j = 0, d = 0; i < BOID_COUNT; i++, j += 3) {
      const age = flashAge[i];
      let light = 0;
      if (age < 2) {
        light = flashPower[i] * (age < FLASH_RISE ? age / FLASH_RISE : Math.exp(-(age - FLASH_RISE) * 3.4));
        if (gold[i]) light = -light;
      }
      const x = pos[j],
        y = pos[j + 1],
        z = pos[j + 2],
        vx = vel[j],
        vy = vel[j + 1],
        vz = vel[j + 2],
        b = bank[i];
      for (let v = 0; v < SHAPE_VERTS; v++) {
        dynamic[d++] = x;
        dynamic[d++] = y;
        dynamic[d++] = z;
        dynamic[d++] = vx;
        dynamic[d++] = vy;
        dynamic[d++] = vz;
        dynamic[d++] = b;
        dynamic[d++] = light;
      }
    }
  }

  // ---- Reef, hands and sonar light -----------------------------------------

  /** Six branching neural corals, stored as a parent-linked node list. */
  private growCoral(): void {
    const c = this.coral;
    const perTree = CORAL_NODES / 6;
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let t = 0; t < 6; t++) {
      const base = t * perTree,
        rootX = ((t + 0.5) / 6) * 2 - 1;
      const tall = 0.7 + 0.5 * random();
      for (let k = 0; k < perTree; k++) {
        const o = (base + k) * CORAL_STRIDE;
        // A short trunk, then a heap-ordered binary fan.
        const parent = k === 0 ? -1 : k < 3 ? k - 1 : 2 + ((k - 3) >> 1);
        const order = k < 3 ? k : Math.floor(Math.log2(k - 1)) + 2;
        const from = (base + Math.max(0, parent)) * CORAL_STRIDE;
        const fan = k < 3 ? (random() - 0.5) * 0.3 : (k & 1 ? -1 : 1) * (0.16 + 0.62 * random());
        const step = (k === 0 ? 0 : 0.085 * tall) * (1 - order * 0.07) * (0.72 + 0.56 * random());
        c[o] = k === 0 ? rootX : c[from] + Math.sin(fan + (c[from] - rootX) * 3) * step;
        c[o + 1] = k === 0 ? -1.06 : c[from + 1] + Math.cos(fan * 0.9) * step;
        c[o + 2] = parent < 0 ? -1 : base + parent;
        c[o + 3] = order;
        c[o + 4] = [0.93, 0.52, 0.78, 0.45, 0.02, 0.6][t];
        c[o + 5] = 0.0105 - order * 0.0011;
      }
    }
  }

  private emitOcean(fx: Effects, aspect: number, time: number): void {
    // Abyssal haze and two slow shafts of light.
    fx.glow(0, 0.1, 1.2, 1.5, 0.58, 0.085);
    for (let k = 0; k < 2; k++) {
      const x = (k - 0.5) * aspect * 1.1 + Math.sin(time * 0.13 + k * 2) * 0.16;
      fx.glow(x, 0.75, 1, 0.3, 0.53, 0.05 + 0.02 * Math.sin(time * 0.3 + k), 1, 1.5);
    }
    const c = this.coral,
      at = this.coralXY;
    // Roots spread to the edges of any viewport; branches keep their shape.
    for (let i = 0; i < CORAL_NODES; i++) {
      const o = i * CORAL_STRIDE,
        tree = Math.floor(i / (CORAL_NODES / 6)),
        rootX = ((tree + 0.5) / 6) * 2 - 1;
      const order = c[o + 3],
        sway = Math.sin(time * 0.8 + tree * 1.7 + order * 0.45) * 0.0065 * order;
      const x = (at[i * 2] = rootX * aspect * 1.12 + (c[o] - rootX) + sway),
        y = (at[i * 2 + 1] = c[o + 1]),
        z = 0.2 + (tree % 3) * 0.2;
      const parent = c[o + 2];
      // Nerve impulses climb each tree, and sonar makes the whole reef answer.
      let fire = Math.exp(-7 * (1 - Math.cos(time * 1.7 + tree * 2.3 - order * 0.75)));
      for (let w = 0; w < SONAR_COUNT; w++) {
        const ring = this.sonar[w];
        if (ring.age > SONAR_LIFE) continue;
        const d = Math.hypot(x - ring.p.x, y - ring.p.y, z - ring.p.z) - ring.age * SONAR_SPEED;
        fire += Math.exp(-d * d * 30) * 1.8;
      }
      const hue = c[o + 4];
      if (parent >= 0)
        fx.beam(
          at[parent * 2],
          at[parent * 2 + 1],
          z,
          x,
          y,
          z,
          c[o + 5] * 1.15,
          hue,
          0.13 + fire * 0.42,
          c[o + 5],
        );
      if (order >= 5) fx.glow(x, y, z, 0.017 + fire * 0.012, hue + 0.06, 0.25 + fire * 0.75);
    }
  }

  /** A wandering nerve fibre with impulses running from A to B. */
  private synapse(
    fx: Effects,
    a: Vec3,
    bx: number,
    by: number,
    bz: number,
    hueA: number,
    hueB: number,
    gain: number,
    width: number,
    time: number,
    phase: number,
  ): void {
    const dx = bx - a.x,
      dy = by - a.y,
      dz = bz - a.z;
    const length = Math.sqrt(dx * dx + dy * dy) + 1e-4,
      nx = -dy / length,
      ny = dx / length;
    const amp = Math.min(0.075, length * 0.17);
    const segments = 20;
    let x = a.x,
      y = a.y,
      z = a.z;
    for (let k = 1; k <= segments; k++) {
      const f = k / segments,
        e = Math.sin(f * Math.PI);
      const wave =
        e *
        amp *
        (Math.sin(f * 7 + time * 2.1 + phase) + 0.45 * Math.sin(f * 17 - time * 3.7 + phase * 2));
      const X = a.x + dx * f + nx * wave,
        Y = a.y + dy * f + ny * wave,
        Z = a.z + dz * f + e * amp * Math.cos(f * 9 + phase + time);
      const pulse = Math.exp(-16 * (1 - Math.cos(f * 6 - time * 6.5 + phase)));
      const hue = hueA + (hueB - hueA) * f;
      fx.beam(x, y, z, X, Y, Z, width * (1 + pulse), hue, gain * (0.42 + 1.9 * pulse));
      fx.beam(x, y, z, X, Y, Z, width * 5, hue, gain * (0.07 + 0.2 * pulse));
      x = X;
      y = Y;
      z = Z;
    }
  }

  private emitHands(fx: Effects, time: number, hairline: number): void {
    const [f0, f1] = this.fields;
    for (let n = 0; n < 2; n++) {
      const field = this.fields[n],
        g = field.strength;
      if (!field.active) continue;
      const hue = this.split ? (n ? 0.95 : 0.47) : 0.5;
      for (let t = 0; t < 5; t++) {
        const p = field.tips[t];
        fx.glow(p.x, p.y, p.z, 0.05 + 0.008 * Math.sin(time * 5 + t), hue + t * 0.012, 0.75 * g);
        fx.glow(p.x, p.y, p.z, 0.13, hue, 0.13 * g);
      }
      if (field.mode === 'nest') {
        const c = field.pinch,
          r = 0.1 + 0.014 * Math.sin(time * 6);
        fx.glow(c.x, c.y, c.z, r, 0.78, 0.8 * g, 3);
        fx.glow(c.x, c.y, c.z, 0.5, 0.56, 0.16 * g, 1, 0.75);
        fx.glow(c.x, c.y + 0.5, c.z + 0.1, 0.27, 0.5, 0.34 * g, 2, 0.06, 0.16);
        fx.glow(c.x, c.y - 0.5, c.z + 0.1, 0.27, 0.9, 0.34 * g, 2, 0.06, 0.16);
      }
      if (f0.active && f1.active) continue;
      // A lone hand grows tendrils into whichever dense shoals are in reach.
      for (let t = 0; t < 5; t++) {
        const p = field.tips[t],
          c = this.clusters,
          o = (t % 4) * 4;
        const d = Math.hypot(c[o] - p.x, c[o + 1] - p.y, (c[o + 2] - p.z) * 0.6);
        if (c[o + 3] < 14 || d > 0.62) continue;
        this.synapse(
          fx,
          p,
          c[o],
          c[o + 1],
          c[o + 2],
          hue,
          0.72,
          g * 0.6 * (1 - d / 0.62),
          hairline * 1.1,
          time,
          t * 2.4,
        );
      }
    }
    if (!f0.active || !f1.active) return;
    const g = Math.min(f0.strength, f1.strength);
    for (let t = 0; t < 5; t++) {
      const a = f0.tips[t],
        b = f1.tips[t],
        d = f1.tips[(t + 2) % 5];
      this.synapse(fx, a, b.x, b.y, b.z, 0.47, 0.95, g * 0.95, hairline * 1.4, time, t * 1.9);
      this.synapse(fx, a, d.x, d.y, d.z, 0.5, 0.82, g * 0.4, hairline, time * 0.8, t * 3.1 + 1);
    }
    if (this.clash > 0.15) {
      const x = (f0.palm.x + f1.palm.x) / 2,
        y = (f0.palm.y + f1.palm.y) / 2,
        z = (f0.palm.z + f1.palm.z) / 2;
      fx.glow(x, y, z, 0.3 + 0.2 * this.clash, 0.72, this.clash * 0.65 * g);
      fx.glow(x, y, z, 0.16 + 0.3 * this.clash, 0.08, this.clash * 0.5 * g, 3);
    }
  }

  private emitSonar(fx: Effects, time: number): void {
    for (const ring of this.sonar) {
      if (ring.age > SONAR_LIFE) continue;
      const { p, age } = ring,
        fade = (1 - age / SONAR_LIFE) ** 1.4 * ring.power;
      // The ring shader peaks at 0.71 of the quad; scale so it meets the front.
      const r = (age * SONAR_SPEED + 0.02) / 0.71;
      fx.glow(p.x, p.y, p.z, r, 0.5, fade * 0.62, 3);
      fx.glow(p.x, p.y, p.z, r * 0.93, 0.115, fade * 0.42, 2);
      fx.glow(p.x, p.y, p.z, r, 0.47, fade * 0.55, 2, r * 0.3, Math.min(r * 0.5, 1.2));
      if (age > 0.28) fx.glow(p.x, p.y, p.z, r * 0.68, 0.56, fade * 0.4, 2);
      fx.glow(
        p.x,
        p.y,
        p.z,
        0.34,
        0.5,
        Math.exp(-age * 5) * 1.9 * (0.9 + 0.1 * Math.sin(time * 40)),
      );
    }
  }

  // ---- Rendering -----------------------------------------------------------

  /** Replays the last simulated state, so it is safe to call more than once. */
  draw(aspect: number, time: number, ghostMode: GhostMode): void {
    const gl = this.gl,
      p = this.program;
    if (!p) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(p.program);
    gl.uniform1f(p.aspect, aspect);
    gl.uniform1f(p.time, time);
    gl.uniform1f(p.split, this.splitLevel);
    gl.uniform1f(p.scale, 0.0265 * clamp(0.72 + aspect * 0.32, 0.8, 1.15));
    // Over live video, bodies also shade what is behind them.
    gl.uniform1f(p.alpha, ghostMode === 'void' ? 0.3 : ghostMode === 'ghost' ? 0.36 : 0.5);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.fixedBuffer);
    gl.enableVertexAttribArray(p.shape);
    gl.vertexAttribPointer(p.shape, 3, gl.FLOAT, false, STATIC_STRIDE * 4, 0);
    gl.enableVertexAttribArray(p.seed);
    gl.vertexAttribPointer(p.seed, 4, gl.FLOAT, false, STATIC_STRIDE * 4, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
    if (!this.uploaded) gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.dynamic);
    this.uploaded = true;
    gl.enableVertexAttribArray(p.position);
    gl.vertexAttribPointer(p.position, 3, gl.FLOAT, false, STRIDE * 4, 0);
    gl.enableVertexAttribArray(p.velocity);
    gl.vertexAttribPointer(p.velocity, 3, gl.FLOAT, false, STRIDE * 4, 12);
    gl.enableVertexAttribArray(p.motion);
    gl.vertexAttribPointer(p.motion, 2, gl.FLOAT, false, STRIDE * 4, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.drawElements(gl.TRIANGLES, this.indices.length, gl.UNSIGNED_SHORT, 0);

    gl.disableVertexAttribArray(p.shape);
    gl.disableVertexAttribArray(p.seed);
    gl.disableVertexAttribArray(p.position);
    gl.disableVertexAttribArray(p.velocity);
    gl.disableVertexAttribArray(p.motion);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  }
}
