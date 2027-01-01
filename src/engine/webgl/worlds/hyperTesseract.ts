import type { EngineCallbacks, GhostMode, PolytopeId, TrackingFrame } from '../../../types/spatial';
import { Effects, TAU, camera, clamp, link, rotation, unproject, vec } from '../glUtils';

/*
 * All three polytopes share one 24-vertex frame: the 8 axis points ±e_i and the
 * 16 half-points (±½)⁴. Together they are the 24-cell; the half-points alone are
 * the tesseract, the axis points alone the 16-cell. Morphing is therefore a true
 * 4D deformation: only vertex radii move, while the three face/edge sets
 * crossfade on top of the same moving vertices.
 */
const POLYTOPES: readonly PolytopeId[] = ['tesseract', 'cell24', 'hyperstar'];
const VERTS = 24;
const AXIS = 8;
const RADII: ReadonlyArray<readonly [number, number]> = [
  // [axis points, half points]
  [0.5, 1], // Axis points rest at the centres of the eight cubic cells.
  [1, 1],
  [1.14, 0.44],
];
/** How far edges and faces bulge toward the 3-sphere: flat glass -> soap film. */
const INFLATE = [0.34, 0.5, 0.16] as const;
const FILM_GAIN = [0.5, 0.15, 0.085] as const;
const EDGE_GAIN = [1, 0.58, 0.45] as const;
const EDGE_SEGMENTS = [7, 4, 3] as const;

const DIRS = new Float32Array(VERTS * 4);
for (let i = 0; i < AXIS; i++) DIRS[i * 4 + (i >> 1)] = i & 1 ? -1 : 1;
for (let i = 0; i < 16; i++)
  for (let k = 0; k < 4; k++) DIRS[(AXIS + i) * 4 + k] = (i >> k) & 1 ? 0.5 : -0.5;

function adjacent(a: number, b: number): boolean {
  let d = 0;
  for (let k = 0; k < 4; k++) d += (DIRS[a * 4 + k] - DIRS[b * 4 + k]) ** 2;
  return Math.abs(d - 1) < 0.01;
}

interface Topology {
  /** Vertex index pairs; `primary` edges come first. */
  edges: Uint8Array;
  primary: number;
  /** Four vertex indices per face; triangles repeat the last one. */
  faces: Uint8Array;
  /** Grid subdivisions of each face. */
  grids: Uint8Array;
  firstVertex: number;
  vertexCount: number;
  firstIndex: number;
  indexCount: number;
}

function buildTopology(kind: number): Topology {
  const edges: number[] = [];
  const spokes: number[] = [];
  const faces: number[] = [];
  const grids: number[] = [];
  if (kind === 0) {
    for (let a = AXIS; a < VERTS; a++)
      for (let b = a + 1; b < VERTS; b++) if (adjacent(a, b)) edges.push(a, b);
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++)
        for (let base = 0; base < 16; base++) {
          const u = 1 << i,
            v = 1 << j;
          if (base & u || base & v) continue;
          faces.push(AXIS + base, AXIS + base + u, AXIS + base + u + v, AXIS + base + v);
          grids.push(5);
        }
  } else if (kind === 1) {
    for (let a = 0; a < VERTS; a++)
      for (let b = a + 1; b < VERTS; b++) {
        if (!adjacent(a, b)) continue;
        edges.push(a, b);
        for (let c = b + 1; c < VERTS; c++)
          if (adjacent(a, c) && adjacent(b, c)) {
            faces.push(a, b, c, c);
            grids.push(4);
          }
      }
  } else {
    for (let a = 0; a < AXIS; a++)
      for (let b = a + 1; b < AXIS; b++) {
        if (a >> 1 === b >> 1) continue;
        edges.push(a, b);
        for (let c = b + 1; c < AXIS; c++)
          if (c >> 1 !== b >> 1) {
            faces.push(a, b, c, c);
            grids.push(3);
          }
        for (let apex = AXIS; apex < VERTS; apex++)
          if (adjacent(a, apex) && adjacent(b, apex)) {
            faces.push(apex, a, b, b);
            grids.push(3);
          }
      }
    for (let apex = AXIS; apex < VERTS; apex++)
      for (let a = 0; a < AXIS; a++) if (adjacent(a, apex)) spokes.push(apex, a);
  }
  return {
    edges: new Uint8Array([...edges, ...spokes]),
    primary: edges.length / 2,
    faces: new Uint8Array(faces),
    grids: new Uint8Array(grids),
    firstVertex: 0,
    vertexCount: 0,
    firstIndex: 0,
    indexCount: 0,
  };
}

/** position 3, normal 3, W depth 1. */
const FILM_STRIDE = 7;
const TIP_COUNT = 10;
const RING_COUNT = 3;
const RING_SEGMENTS = 96;
const RING_SIDES = 9;
const DUST = 72;
const DEFAULT_FOCAL = 1.85;
const CENTER_Y = 0.03;

const filmVertex =
  camera +
  `
attribute vec3 position;
attribute vec3 normal;
attribute float depthW;
attribute vec4 cell;
varying vec3 P;
varying vec3 N;
varying vec4 C;
varying float W;
void main(){
  P=position;N=normal;C=cell;W=depthW;
  gl_Position=project(position);
}
`;
const filmFragment = `
varying vec3 P;
varying vec3 N;
varying vec4 C;
varying float W;
uniform float time;
uniform float gain;
uniform float flash;
uniform float body;
void main(){
  vec3 n=normalize(N+vec3(0.,0.,1e-5));
  vec3 v=normalize(P-vec3(0.,0.,-3.));
  float c=abs(dot(n,v));
  float fres=pow(1.-c,2.6);
  // Draining soap film: thickness depends on height, hyper-depth and slow swirl.
  float swirl=sin(P.x*9.+sin(P.y*7.+time*.6)*1.7+C.w*6.28)*sin(P.y*8.-time*.5+W*3.);
  float thick=1.05+.42*W+.20*swirl-.35*P.y+.55*flash;
  // Optical path through a film of index 1.33; one phase per wavelength.
  float path=thick*sqrt(1.-(1.-c*c)*.565);
  vec3 phase=path*vec3(9.2,11.1,13.6)+vec3(0.,.35,.75);
  vec3 film=.5+.5*cos(phase);
  film*=film;
  float near=clamp(W*.68+.5,0.,1.);
  vec3 farTint=mix(vec3(1.,.50,.08),mix(vec3(1.,.08,.55),vec3(.46,.10,1.),smoothstep(.22,.46,near)),smoothstep(.02,.24,near));
  vec3 tintW=mix(farTint,mix(vec3(.07,.62,1.),vec3(.08,1.,.68),smoothstep(.62,.95,near)),smoothstep(.44,.72,near));
  // Distance to the nearest polygon edge; C.xy are barycentric or square coords.
  float e=C.z<.5?2.*min(min(C.x,1.-C.x),min(C.y,1.-C.y)):3.*min(min(C.x,C.y),1.-C.x-C.y);
  e=max(e,0.);
  // Each wavelength refracts to its own band: a prismatic bevel.
  float spread=.055+.10*flash;
  vec3 bevel=exp(-abs(vec3(e)-vec3(0.,spread,2.*spread))*vec3(17.,19.,21.));
  vec3 h=normalize(vec3(-.45,.75,-.62));
  vec3 r=reflect(v,n);
  float spec=pow(max(abs(dot(r,h)),0.),46.);
  vec3 rgb=tintW*(.15+.10*near)+film*tintW*(.34+.16*near)+film*(.07+fres*.95);
  rgb+=bevel*mix(vec3(1.),tintW,.55)*(.20+.30*near+.5*flash);
  rgb+=vec3(1.)*spec*.85;
  gl_FragColor=vec4(rgb*gain*(1.+flash*.5),body*gain);
}
`;
const ringVertex =
  camera +
  `
attribute vec2 angle;
uniform mat4 spin;
uniform vec3 ring;
uniform float center;
uniform vec4 tips[${TIP_COUNT}];
varying vec3 P;
varying vec3 N;
varying vec2 A;
varying float heat;
float warm;
vec3 path(float a){
  vec3 p=(spin*vec4(cos(a),sin(a),0.,0.)).xyz*ring.x*(1.+.012*sin(a*5.+time*1.4));
  p.y+=center;
  warm=0.;
  for(int i=0;i<${TIP_COUNT};i++){
    vec3 d=p-tips[i].xyz;
    float q=exp(-dot(d,d)*17.)*tips[i].w;
    vec3 away=d/(length(d)+.04);
    p+=away*q*(.085+.020*sin(a*34.-time*13.));
    warm+=q;
  }
  return p;
}
void main(){
  vec3 before=path(angle.x-.02),after=path(angle.x+.02),p=path(angle.x);
  vec3 t=normalize(after-before);
  vec3 o=p-vec3(0.,center,0.);
  vec3 n=normalize(o-t*dot(o,t));
  vec3 b=cross(t,n);
  N=n*cos(angle.y)+b*sin(angle.y);
  heat=clamp(warm,0.,1.5);
  P=p+N*ring.y*(1.+.35*sin(angle.x*3.+time*.9+ring.z)+.9*heat);
  A=angle;
  gl_Position=project(P);
}
`;
const ringFragment = `
varying vec3 P;
varying vec3 N;
varying vec2 A;
varying float heat;
uniform float time;
uniform vec3 ring;
uniform float flash;
void main(){
  vec3 n=normalize(N);
  vec3 v=normalize(P-vec3(0.,0.,-3.));
  float c=abs(dot(n,v));
  float fres=pow(1.-c,2.2);
  vec3 r=reflect(v,n);
  // Procedural studio: dark floor, soft sky, three moving strip lights.
  float sky=smoothstep(-.35,.95,r.y);
  float strips=pow(.5+.5*sin(r.y*7.+r.x*4.+time*.5),14.)+.7*pow(.5+.5*sin(r.x*9.-r.y*3.-time*.35+ring.z),22.);
  vec3 irid=.5+.5*cos(6.2831*(vec3(0.,.33,.67)+fres*1.15+r.x*.38+r.y*.22+A.x*.32+time*.06+ring.z*.21+heat*.5));
  vec3 rgb=mix(vec3(.018,.022,.06),vec3(.42,.52,.72),sky)*(.35+.75*irid);
  rgb+=strips*(.55+.45*irid)*1.15;
  rgb+=irid*fres*1.1;
  rgb+=irid*heat*.85+flash*irid*.9;
  gl_FragColor=vec4(rgb,1.);
}
`;

interface FilmProgram {
  program: WebGLProgram;
  position: number;
  normal: number;
  depthW: number;
  cell: number;
  aspect: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  gain: WebGLUniformLocation | null;
  flash: WebGLUniformLocation | null;
  body: WebGLUniformLocation | null;
}
interface RingProgram {
  program: WebGLProgram;
  angle: number;
  aspect: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  spin: WebGLUniformLocation | null;
  ring: WebGLUniformLocation | null;
  center: WebGLUniformLocation | null;
  tips: WebGLUniformLocation | null;
  flash: WebGLUniformLocation | null;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
/** Near hyper-depth is cyan-emerald, then ultraviolet, magenta, and far gold. */
const hueOfW = (w: number) => {
  const far = clamp(0.5 - w * 0.68);
  return 0.455 + 0.64 * far * (0.55 + 0.45 * far);
};

export class HyperTesseract {
  private readonly topologies = [buildTopology(0), buildTopology(1), buildTopology(2)];
  private readonly filmData: Float32Array;
  private readonly filmViews: Float32Array[];
  private readonly cellData: Float32Array;
  private readonly filmIndices: Uint16Array;
  private readonly ringData: Float32Array;
  private readonly ringIndices: Uint16Array;
  private film: FilmProgram | null = null;
  private ring: RingProgram | null = null;
  private filmBuffer: WebGLBuffer | null = null;
  private cellBuffer: WebGLBuffer | null = null;
  private filmIndexBuffer: WebGLBuffer | null = null;
  private ringBuffer: WebGLBuffer | null = null;
  private ringIndexBuffer: WebGLBuffer | null = null;

  private current = 0;
  private auto4D = true;
  private autoLevel = 1;
  private morph = 1;
  private readonly weights = new Float32Array([1, 0, 0]);
  private readonly radius = new Float32Array(VERTS);
  private readonly radiusFrom = new Float32Array(VERTS);

  /** Orthogonal 4x4, row-major, applied as view = R * v. */
  private readonly R = new Float64Array(16);
  /** Angular velocities for XY, XZ, YZ, XW, YW, ZW. */
  private readonly omega = new Float64Array(6);
  private focal = DEFAULT_FOCAL;
  private focalGoal = DEFAULT_FOCAL;
  private zoom = 1;
  private zoomGoal = 1;
  private size = 0.3;
  private epsilon = 0;

  /** Rotated 4D vertices, and their projections [x, y, z, w]. */
  private readonly rotated = new Float64Array(VERTS * 4);
  private readonly projected = new Float64Array(VERTS * 4);
  private readonly grid = new Float64Array(36 * 4);
  private readonly tips = new Float32Array(TIP_COUNT * 4);
  private readonly ringSpin = [new Float32Array(16), new Float32Array(16), new Float32Array(16)];
  private readonly ringShape = new Float32Array(RING_COUNT * 3);
  private readonly dust = new Float32Array(DUST * 5);
  private readonly fourD = [false, false];
  private readonly lastFist = [-1, -1];
  private fistCooldown = 0;
  private burst = 10;
  private flash = 0;
  private uploaded = false;
  private readonly p = vec();

  constructor(
    private readonly gl: WebGLRenderingContext,
    private readonly callbacks: EngineCallbacks,
  ) {
    let vertices = 0;
    let indices = 0;
    for (const topology of this.topologies) {
      topology.firstVertex = vertices;
      topology.firstIndex = indices;
      for (const n of topology.grids) {
        vertices += (n + 1) * (n + 1);
        indices += n * n * 6;
      }
      topology.vertexCount = vertices - topology.firstVertex;
      topology.indexCount = indices - topology.firstIndex;
    }
    this.filmData = new Float32Array(vertices * FILM_STRIDE);
    this.filmViews = this.topologies.map((t) =>
      this.filmData.subarray(
        t.firstVertex * FILM_STRIDE,
        (t.firstVertex + t.vertexCount) * FILM_STRIDE,
      ),
    );
    this.cellData = new Float32Array(vertices * 4);
    this.filmIndices = new Uint16Array(indices);
    let cv = 0;
    let ci = 0;
    for (const topology of this.topologies)
      topology.grids.forEach((n, f) => {
        const base = cv / 4;
        const triangle = topology.faces[f * 4 + 2] === topology.faces[f * 4 + 3];
        for (let a = 0; a <= n; a++)
          for (let b = 0; b <= n; b++) {
            const u = a / n,
              v = b / n;
            this.cellData[cv++] = triangle ? u * (1 - v) : u;
            this.cellData[cv++] = triangle ? u * v : v;
            this.cellData[cv++] = triangle ? 1 : 0;
            this.cellData[cv++] = (f * 0.618034) % 1;
          }
        for (let a = 0; a < n; a++)
          for (let b = 0; b < n; b++) {
            const i = base + a * (n + 1) + b;
            this.filmIndices[ci++] = i;
            this.filmIndices[ci++] = i + n + 1;
            this.filmIndices[ci++] = i + n + 2;
            this.filmIndices[ci++] = i;
            this.filmIndices[ci++] = i + n + 2;
            this.filmIndices[ci++] = i + 1;
          }
      });

    this.ringData = new Float32Array((RING_SEGMENTS + 1) * (RING_SIDES + 1) * 2);
    this.ringIndices = new Uint16Array(RING_SEGMENTS * RING_SIDES * 6);
    let rv = 0;
    let ri = 0;
    for (let a = 0; a <= RING_SEGMENTS; a++)
      for (let b = 0; b <= RING_SIDES; b++) {
        this.ringData[rv++] = (a / RING_SEGMENTS) * TAU;
        this.ringData[rv++] = (b / RING_SIDES) * TAU;
        if (a === RING_SEGMENTS || b === RING_SIDES) continue;
        const i = a * (RING_SIDES + 1) + b,
          j = i + RING_SIDES + 1;
        this.ringIndices[ri++] = i;
        this.ringIndices[ri++] = j;
        this.ringIndices[ri++] = j + 1;
        this.ringIndices[ri++] = i;
        this.ringIndices[ri++] = j + 1;
        this.ringIndices[ri++] = i + 1;
      }

    for (let i = 0; i < VERTS; i++) this.radius[i] = RADII[0][i < AXIS ? 0 : 1];
    for (let i = 0; i < 4; i++) this.R[i * 5] = 1;
    // A three-quarter opening pose, already leaning into hyperspace.
    this.turn(0, 2, 0.62);
    this.turn(1, 2, -0.42);
    this.turn(0, 3, 0.5);
    this.turn(2, 3, 0.35);
    for (let i = 0; i < DUST; i++) {
      const d = this.dust;
      let n = 0;
      for (let k = 0; k < 4; k++) {
        const g = Math.random() + Math.random() + Math.random() - 1.5;
        d[i * 5 + k] = g;
        n += g * g;
      }
      const s = (1.5 + Math.random() * 1.6) / (Math.sqrt(n) || 1);
      for (let k = 0; k < 4; k++) d[i * 5 + k] *= s;
      d[i * 5 + 4] = Math.random();
    }
    try {
      this.restore();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  restore(): void {
    const gl = this.gl;
    const film = link(gl, filmVertex, filmFragment);
    this.film = {
      program: film,
      position: gl.getAttribLocation(film, 'position'),
      normal: gl.getAttribLocation(film, 'normal'),
      depthW: gl.getAttribLocation(film, 'depthW'),
      cell: gl.getAttribLocation(film, 'cell'),
      aspect: gl.getUniformLocation(film, 'aspect'),
      time: gl.getUniformLocation(film, 'time'),
      gain: gl.getUniformLocation(film, 'gain'),
      flash: gl.getUniformLocation(film, 'flash'),
      body: gl.getUniformLocation(film, 'body'),
    };
    const ring = link(gl, ringVertex, ringFragment);
    this.ring = {
      program: ring,
      angle: gl.getAttribLocation(ring, 'angle'),
      aspect: gl.getUniformLocation(ring, 'aspect'),
      time: gl.getUniformLocation(ring, 'time'),
      spin: gl.getUniformLocation(ring, 'spin'),
      ring: gl.getUniformLocation(ring, 'ring'),
      center: gl.getUniformLocation(ring, 'center'),
      tips: gl.getUniformLocation(ring, 'tips[0]'),
      flash: gl.getUniformLocation(ring, 'flash'),
    };
    this.filmBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.filmBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.filmData, gl.DYNAMIC_DRAW);
    this.cellBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cellBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.cellData, gl.STATIC_DRAW);
    this.ringBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ringBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.ringData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.filmIndexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.filmIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.filmIndices, gl.STATIC_DRAW);
    this.ringIndexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ringIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.ringIndices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.uploaded = false;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.film?.program ?? null);
    gl.deleteProgram(this.ring?.program ?? null);
    gl.deleteBuffer(this.filmBuffer);
    gl.deleteBuffer(this.cellBuffer);
    gl.deleteBuffer(this.filmIndexBuffer);
    gl.deleteBuffer(this.ringBuffer);
    gl.deleteBuffer(this.ringIndexBuffer);
    this.film = null;
    this.ring = null;
    this.filmBuffer = this.cellBuffer = this.filmIndexBuffer = null;
    this.ringBuffer = this.ringIndexBuffer = null;
  }

  /** Lets go of every hand, e.g. when another world becomes active. */
  release(): void {
    for (let i = 0; i < TIP_COUNT; i++) this.tips[i * 4 + 3] = 0;
    this.fourD[0] = this.fourD[1] = false;
    this.focalGoal = DEFAULT_FOCAL;
    this.zoomGoal = 1;
  }

  cyclePolytope(): void {
    this.current = (this.current + 1) % POLYTOPES.length;
    // Restart from wherever a previous morph had got to.
    this.radiusFrom.set(this.radius);
    this.morph = 0;
    this.burst = 0;
    this.flash = 1;
    const kick = this.omega[3] >= 0 ? 1 : -1;
    this.omega[3] += kick * 3.4;
    this.omega[5] += kick * 2.1;
    this.omega[1] += 1.1;
    this.callbacks.onPolytopeMorph?.(POLYTOPES[this.current]);
    this.notify();
  }

  toggleAuto4D(): void {
    this.auto4D = !this.auto4D;
    this.notify();
  }

  private notify(): void {
    this.callbacks.onPrismChange?.({ polytope: POLYTOPES[this.current], auto4D: this.auto4D });
  }

  update(
    fx: Effects,
    frame: TrackingFrame,
    aspect: number,
    time: number,
    dt: number,
    viewportHeight: number,
  ): void {
    this.uploaded = false;
    this.control(fx, frame, aspect, time, dt);
    this.advance(aspect, time, dt);
    this.solve();
    for (let k = 0; k < POLYTOPES.length; k++) if (this.weights[k] > 0.004) this.tessellate(k);
    // Keep the hairline beams at least ~1.3 device pixels wide on small canvases.
    const hairline = Math.max(0.0042, 2.6 / Math.max(1, viewportHeight));
    this.emitSpace(fx, time);
    for (let k = 0; k < POLYTOPES.length; k++)
      if (this.weights[k] > 0.004) this.emitEdges(fx, k, time, hairline);
    this.emitVertices(fx, time);
    this.emitSatellites(fx, time, hairline);
    this.emitBurst(fx, dt);
  }

  // ---- Interaction ---------------------------------------------------------

  private control(
    fx: Effects,
    frame: TrackingFrame,
    aspect: number,
    time: number,
    dt: number,
  ): void {
    const omega = this.omega;
    const hands = frame.hands;
    const both = frame.leftHand !== null && frame.rightHand !== null;
    const stretch = both ? clamp(frame.twoHandDeltaDistance, -0.12, 0.12) : 0;
    // Pulling hands apart is a stretch, not two opposing spins.
    const grip = 1 / (1 + (Math.abs(stretch) / dt) * 2.2);
    let spinning = false;
    let tumbling = false;
    this.fistCooldown -= dt;
    for (let i = 0; i < TIP_COUNT; i++) this.tips[i * 4 + 3] *= Math.exp(-dt * 7);

    for (let n = 0; n < hands.length && n < 2; n++) {
      const hand = hands[n];
      if (!hand.active) continue;
      if (
        hand.justTriggeredFist &&
        this.fistCooldown <= 0 &&
        this.lastFist[n] !== frame.timestamp
      ) {
        this.lastFist[n] = frame.timestamp;
        this.fistCooldown = 0.7;
        this.cyclePolytope();
      }
      const releasing = hand.source === 'pointer' && hand.confidence < 0.999;
      // A lifted finger keeps its role while it coasts, so throws carry through.
      if (!releasing)
        this.fourD[n] =
          hand.isPinching ||
          hand === frame.leftHand ||
          (n === 1 && hands[0].active && hand !== frame.rightHand);
      const v = hand.palmVelocity;
      const vx = clamp(v.x * aspect, -5, 5),
        vy = clamp(v.y, -5, 5),
        vz = clamp(v.z, -3, 3);
      const follow = (1 - Math.exp(-dt / 0.055)) * clamp(hand.palmSpeed * 3 - 0.25);
      if (!hand.isFist) {
        if (this.fourD[n]) {
          tumbling = true;
          omega[3] += (vx * 2.9 * grip - omega[3]) * follow;
          omega[4] += (vy * 2.9 * grip - omega[4]) * follow;
          omega[5] += (vz * 2.4 * grip - omega[5]) * follow;
        } else {
          spinning = true;
          omega[1] += (vx * 2.9 * grip - omega[1]) * follow;
          omega[2] += (vy * 2.9 * grip - omega[2]) * follow;
          // Circling around the centre rolls the polytope in the screen plane.
          const c = hand.palmCenter,
            cx = c.x * aspect,
            cy = c.y - CENTER_Y;
          const roll = (cx * vy - cy * vx) / (0.25 + cx * cx + cy * cy);
          omega[0] += (roll * 0.8 * grip - omega[0]) * follow;
        }
      }
      const p = this.p;
      for (let f = 0; f < 5; f++) {
        const t = (n * 5 + f) * 4;
        unproject(p, hand.fingertips[f], aspect);
        this.tips[t] = p.x;
        this.tips[t + 1] = p.y;
        this.tips[t + 2] = p.z;
        this.tips[t + 3] += (hand.confidence - this.tips[t + 3]) * (1 - Math.exp(-dt * 20));
      }
      if (hand.isPinching) {
        unproject(p, hand.pinchPoint, aspect);
        fx.glow(p.x, p.y, p.z, 0.12 + 0.012 * Math.sin(time * 9), 0.83, 0.8, 3);
        fx.glow(p.x, p.y, p.z, 0.06, 0.78, 1.1);
      }
    }

    if (both) {
      this.focalGoal = clamp(this.focalGoal - stretch * 1.15, 0.5, 3.6);
      this.zoomGoal = clamp(this.zoomGoal * Math.exp(stretch * 0.5), 0.62, 1.5);
    } else {
      this.focalGoal += (DEFAULT_FOCAL - this.focalGoal) * (1 - Math.exp(-dt / 2.2));
      this.zoomGoal += (1 - this.zoomGoal) * (1 - Math.exp(-dt / 3));
    }
    const ease = 1 - Math.exp(-dt / 0.085);
    this.focal += (this.focalGoal - this.focal) * ease;
    this.zoom += (this.zoomGoal - this.zoom) * ease;

    const drag3 = Math.exp(-dt * (spinning ? 2.4 : 0.75)),
      drag4 = Math.exp(-dt * (tumbling ? 2.2 : 0.85));
    for (let i = 0; i < 6; i++) omega[i] = clamp(omega[i] * (i < 3 ? drag3 : drag4), -9, 9);
    const auto = this.auto4D ? (tumbling ? 0.25 : spinning ? 0.7 : 1) : 0;
    this.autoLevel += (auto - this.autoLevel) * (1 - Math.exp(-dt / 0.6));
  }

  // ---- Four-dimensional kinematics -----------------------------------------

  /** Rotates the view rows a and b of R by `angle`, in place. */
  private turn(a: number, b: number, angle: number): void {
    const R = this.R,
      c = Math.cos(angle),
      s = Math.sin(angle);
    for (let k = 0; k < 4; k++) {
      const x = R[a * 4 + k],
        y = R[b * 4 + k];
      R[a * 4 + k] = c * x - s * y;
      R[b * 4 + k] = s * x + c * y;
    }
  }

  private advance(aspect: number, time: number, dt: number): void {
    const o = this.omega,
      auto = this.autoLevel;
    this.turn(0, 1, dt * (o[0] + auto * 0.05 * Math.sin(time * 0.19)));
    this.turn(0, 2, dt * (o[1] + auto * 0.17));
    this.turn(1, 2, dt * (o[2] + auto * 0.09 * Math.sin(time * 0.23 + 1)));
    this.turn(0, 3, dt * (o[3] + auto * 0.36));
    this.turn(1, 3, dt * (o[4] + auto * 0.2 * Math.cos(time * 0.17)));
    this.turn(2, 3, dt * (o[5] + auto * 0.27));
    // Gram-Schmidt: rounding must never shear the polytope.
    const R = this.R;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < i; j++) {
        let d = 0;
        for (let k = 0; k < 4; k++) d += R[i * 4 + k] * R[j * 4 + k];
        for (let k = 0; k < 4; k++) R[i * 4 + k] -= d * R[j * 4 + k];
      }
      const s = 1 / (Math.hypot(R[i * 4], R[i * 4 + 1], R[i * 4 + 2], R[i * 4 + 3]) || 1);
      for (let k = 0; k < 4; k++) R[i * 4 + k] *= s;
    }

    this.morph = Math.min(1, this.morph + dt / 1.15);
    const m = smooth(this.morph),
      goal = RADII[this.current];
    for (let i = 0; i < VERTS; i++) {
      const target = goal[i < AXIS ? 0 : 1];
      this.radius[i] = this.radiusFrom[i] + (target - this.radiusFrom[i]) * m;
      if (this.morph >= 1) this.radius[i] = target;
    }
    for (let k = 0; k < 3; k++)
      this.weights[k] = clamp(this.weights[k] + (k === this.current ? dt : -dt) / 0.95);
    this.flash *= Math.exp(-dt * 2.3);

    const breathe = 1 + 0.018 * Math.sin(time * 0.9);
    this.size = Math.min(0.41, aspect * 0.66) * this.zoom * breathe;
    // Exact projection while every vertex is in front of the focal point; below
    // that a small regulariser turns the pole into a finite inside-out flip.
    const near = clamp((1.5 - this.focal) / 0.45);
    this.epsilon = (0.34 * smooth(near)) ** 2;

    const reach = Math.min(0.78, aspect * 1.04);
    for (let i = 0; i < RING_COUNT; i++) {
      const s = i & 1 ? -1 : 1;
      rotation(
        this.ringSpin[i],
        time * (0.31 - i * 0.07) * s + i * 2.1 + o[1] * 0.06,
        1.16 + 0.34 * Math.sin(time * 0.27 + i * 2.4) + o[2] * 0.05,
        i * 1.05 + time * 0.11 * s,
      );
      this.ringShape[i * 3] =
        reach * (0.82 + i * 0.09) * (0.8 + 0.2 * this.zoom) * (1 + 0.16 * this.flash);
      this.ringShape[i * 3 + 1] = 0.0165 - i * 0.003;
      this.ringShape[i * 3 + 2] = i * 1.7;
    }
  }

  /** Stereographic 4D -> 3D: scale = focal / (focal - w). Writes x, y, z, w. */
  private project(x: number, y: number, z: number, w: number, out: Float64Array, o: number): void {
    const d = this.focal - w;
    let s = (this.focal * d) / (d * d + this.epsilon);
    // Saturate smoothly so a near-pole point sweeps the screen edge, not infinity.
    const r2 = (x * x + y * y + z * z) * s * s;
    s /= Math.sqrt(Math.sqrt(1 + (r2 * r2) / 42));
    s *= this.size;
    out[o] = x * s;
    out[o + 1] = y * s + CENTER_Y;
    out[o + 2] = z * s;
    out[o + 3] = w;
  }

  private solve(): void {
    const R = this.R,
      q = this.rotated;
    for (let i = 0; i < VERTS; i++) {
      const r = this.radius[i],
        o = i * 4;
      const a = DIRS[o] * r,
        b = DIRS[o + 1] * r,
        c = DIRS[o + 2] * r,
        d = DIRS[o + 3] * r;
      q[o] = R[0] * a + R[1] * b + R[2] * c + R[3] * d;
      q[o + 1] = R[4] * a + R[5] * b + R[6] * c + R[7] * d;
      q[o + 2] = R[8] * a + R[9] * b + R[10] * c + R[11] * d;
      q[o + 3] = R[12] * a + R[13] * b + R[14] * c + R[15] * d;
      this.project(q[o], q[o + 1], q[o + 2], q[o + 3], this.projected, o);
    }
  }

  /**
   * Blends four vertices, bulges the result toward the 3-sphere and projects it.
   * Edges use the same path with two zero weights, so they always lie on faces.
   */
  private sample(
    a: number,
    b: number,
    c: number,
    d: number,
    wa: number,
    wb: number,
    wc: number,
    wd: number,
    inflate: number,
    out: Float64Array,
    o: number,
  ): void {
    const q = this.rotated,
      r = this.radius;
    const A = a * 4,
      B = b * 4,
      C = c * 4,
      D = d * 4;
    const x = q[A] * wa + q[B] * wb + q[C] * wc + q[D] * wd;
    const y = q[A + 1] * wa + q[B + 1] * wb + q[C + 1] * wc + q[D + 1] * wd;
    const z = q[A + 2] * wa + q[B + 2] * wb + q[C + 2] * wc + q[D + 2] * wd;
    const w = q[A + 3] * wa + q[B + 3] * wb + q[C + 3] * wc + q[D + 3] * wd;
    const length = Math.sqrt(x * x + y * y + z * z + w * w) + 1e-6;
    const k = 1 + inflate * ((r[a] * wa + r[b] * wb + r[c] * wc + r[d] * wd) / length - 1);
    this.project(x * k, y * k, z * k, w * k, out, o);
  }

  private tessellate(kind: number): void {
    const topology = this.topologies[kind],
      { faces, grids } = topology;
    const grid = this.grid,
      data = this.filmData,
      inflate = INFLATE[kind];
    let j = topology.firstVertex * FILM_STRIDE;
    for (let f = 0; f < grids.length; f++) {
      const n = grids[f],
        row = n + 1,
        o = f * 4;
      const a = faces[o],
        b = faces[o + 1],
        c = faces[o + 2],
        d = faces[o + 3],
        triangle = c === d;
      for (let i = 0, g = 0; i <= n; i++)
        for (let k = 0; k <= n; k++, g += 4) {
          const u = i / n,
            v = k / n;
          if (triangle) this.sample(a, b, c, c, 1 - u, u * (1 - v), u * v, 0, inflate, grid, g);
          else
            this.sample(
              a,
              b,
              c,
              d,
              (1 - u) * (1 - v),
              u * (1 - v),
              u * v,
              (1 - u) * v,
              inflate,
              grid,
              g,
            );
        }
      for (let i = 0; i <= n; i++)
        for (let k = 0; k <= n; k++) {
          // Central differences; a triangle's collapsed apex borrows row one.
          const t = triangle && i === 0 ? 1 : i;
          const u0 = Math.max(0, i - 1) * row + k,
            u1 = Math.min(n, i + 1) * row + k;
          const v0 = t * row + Math.max(0, k - 1),
            v1 = t * row + Math.min(n, k + 1);
          const ux = grid[u1 * 4] - grid[u0 * 4],
            uy = grid[u1 * 4 + 1] - grid[u0 * 4 + 1],
            uz = grid[u1 * 4 + 2] - grid[u0 * 4 + 2];
          const vx = grid[v1 * 4] - grid[v0 * 4],
            vy = grid[v1 * 4 + 1] - grid[v0 * 4 + 1],
            vz = grid[v1 * 4 + 2] - grid[v0 * 4 + 2];
          const nx = uy * vz - uz * vy,
            ny = uz * vx - ux * vz,
            nz = ux * vy - uy * vx;
          const s = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) + 1e-9),
            g = (i * row + k) * 4;
          data[j++] = grid[g];
          data[j++] = grid[g + 1];
          data[j++] = grid[g + 2];
          data[j++] = nx * s;
          data[j++] = ny * s;
          data[j++] = nz * s;
          data[j++] = grid[g + 3];
        }
    }
  }

  // ---- Light ---------------------------------------------------------------

  /** Hyperspace backdrop: a 4D star field that streams as W rotates. */
  private emitSpace(fx: Effects, time: number): void {
    const s = this.size;
    fx.glow(0, CENTER_Y, 0.9, s * 3.4, 0.7, 0.1);
    fx.glow(0, CENTER_Y, 0.5, s * 1.9, 0.52, 0.09);
    const R = this.R,
      d = this.dust,
      out = this.grid;
    for (let i = 0; i < DUST; i++) {
      const o = i * 5,
        a = d[o],
        b = d[o + 1],
        c = d[o + 2],
        e = d[o + 3];
      const x = R[0] * a + R[1] * b + R[2] * c + R[3] * e;
      const y = R[4] * a + R[5] * b + R[6] * c + R[7] * e;
      const z = R[8] * a + R[9] * b + R[10] * c + R[11] * e;
      const w = R[12] * a + R[13] * b + R[14] * c + R[15] * e;
      // Further back in W than the polytope, so the pole stays clear of them.
      const k = 3.4 / (4.4 - w);
      out[0] = x * k * s * 1.25;
      out[1] = y * k * s * 1.25;
      out[2] = clamp(z * k * s * 1.25, -1.2, 2);
      const twinkle = 0.55 + 0.45 * Math.sin(time * (1 + d[o + 4] * 2) + d[o + 4] * 40);
      fx.glow(
        out[0],
        out[1] + CENTER_Y,
        out[2],
        0.008 + 0.011 * k * d[o + 4],
        hueOfW(w / 3),
        0.35 + twinkle * k * 0.6,
      );
    }
  }

  private emitEdges(fx: Effects, kind: number, time: number, hairline: number): void {
    const topology = this.topologies[kind],
      edges = topology.edges;
    const weight = smooth(this.weights[kind]),
      segments = EDGE_SEGMENTS[kind],
      inflate = INFLATE[kind];
    const g = this.grid,
      flash = this.flash;
    for (let i = 0; i < edges.length; i += 2) {
      const a = edges[i],
        b = edges[i + 1],
        spoke = i / 2 >= topology.primary;
      let prev = 0;
      this.sample(a, b, b, b, 1, 0, 0, 0, inflate, g, 0);
      for (let k = 1; k <= segments; k++) {
        const next = prev ^ 4,
          f = k / segments;
        this.sample(a, b, b, b, 1 - f, f, 0, 0, inflate, g, next);
        const w = (g[prev + 3] + g[next + 3]) / 2,
          near = clamp(0.5 + w * 0.5);
        const blaze = (0.13 + 0.62 * near * near) * weight * EDGE_GAIN[kind];
        // A charge packet runs along every edge, out of phase with its neighbours.
        const phase = time * 1.5 + i * 0.37 - f * 2.2,
          packet = Math.exp(-14 * (1 - Math.cos(phase)));
        const gain = blaze * (1 + packet * 1.8 + flash * 0.6) * (spoke ? 0.5 : 1);
        const r = hairline * (0.7 + 1.5 * near),
          hue = hueOfW(w) + (spoke ? 0.1 : 0);
        const x = g[prev],
          y = g[prev + 1],
          z = g[prev + 2],
          X = g[next],
          Y = g[next + 1],
          Z = g[next + 2];
        fx.beam(x, y, z, X, Y, Z, r, hue, gain);
        if (near > 0.45 && !spoke) fx.beam(x, y, z, X, Y, Z, r * 4.6, hue, gain * 0.16);
        if (flash > 0.06) {
          // Dispersion: red and violet copies separate radially, then re-merge.
          const s0 = 1 + flash * 0.075,
            s1 = 1 - flash * 0.065;
          fx.beam(x * s0, y * s0, z * s0, X * s0, Y * s0, Z * s0, r * 1.2, 0.99, flash * blaze);
          fx.beam(x * s1, y * s1, z * s1, X * s1, Y * s1, Z * s1, r * 1.2, 0.72, flash * blaze);
        }
        prev = next;
      }
    }
  }

  private emitVertices(fx: Effects, time: number): void {
    const p = this.projected,
      s = this.size,
      star = smooth(this.weights[2]);
    const axis = clamp(this.weights[1] + this.weights[2] + 0.16);
    for (let i = 0; i < VERTS; i++) {
      const o = i * 4,
        near = clamp(0.5 + p[o + 3] * 0.5);
      const pulse = 0.82 + 0.18 * Math.sin(time * 2.6 + i * 1.9);
      const g = (i < AXIS ? axis : 1) * pulse * (0.25 + 0.8 * near) * (1 + this.flash * 0.6);
      const r = s * (0.045 + 0.075 * near) * (i < AXIS ? 1 + 0.5 * star : 1);
      const hue = hueOfW(p[o + 3]);
      fx.glow(p[o], p[o + 1], p[o + 2], r, hue, g);
      if (i < AXIS && star > 0.02) {
        // Primary star vertices flare into four-point diffraction spikes.
        fx.glow(p[o], p[o + 1], p[o + 2], r * 2.6, hue, g * star * 0.5, 1, r * 0.14);
        fx.glow(p[o], p[o + 1], p[o + 2], r * 0.14, hue, g * star * 0.5, 1, r * 2.6);
      }
    }
    const beat = 1 + 0.12 * Math.sin(time * 3.1);
    fx.glow(0, CENTER_Y, 0, s * (0.34 + 0.3 * star) * beat, 0.6, 0.12 + 0.13 * star + this.flash * 0.3);
    fx.glow(0, CENTER_Y, 0, s * 0.13 * beat, 0.53, 0.2 + 0.5 * star);
    if (star > 0.02)
      fx.glow(0, CENTER_Y, 0, s * 0.36 * beat, 0.11, star * 0.35, 3, s * 0.36 * beat);
  }

  /** Energy motes orbit each fingertip; tips near a vertex arc to it. */
  private emitSatellites(fx: Effects, time: number, hairline: number): void {
    const tips = this.tips,
      p = this.projected;
    for (let i = 0; i < TIP_COUNT; i++) {
      const t = i * 4,
        g = tips[t + 3];
      if (g < 0.02) continue;
      const x = tips[t],
        y = tips[t + 1],
        z = tips[t + 2];
      const hue = i < 5 ? 0.5 + i * 0.02 : 0.8 + (i - 5) * 0.025;
      for (let k = 0; k < 3; k++) {
        const a = time * (3.1 + k * 0.7) + i * 1.3 + k * 2.1,
          r = 0.036 + k * 0.011;
        const X = x + Math.cos(a) * r,
          Y = y + Math.sin(a) * r * (0.45 + 0.3 * k),
          Z = z + Math.sin(a) * r;
        fx.glow(X, Y, Z, 0.0125, hue + k * 0.05, g * 1.2);
        const b = a - 0.55;
        fx.beam(
          X,
          Y,
          Z,
          x + Math.cos(b) * r,
          y + Math.sin(b) * r * (0.45 + 0.3 * k),
          z + Math.sin(b) * r,
          0.0055,
          hue + k * 0.05,
          g * 0.6,
          0.001,
        );
      }
      let best = -1,
        distance = 0.34;
      for (let v = 0; v < VERTS; v++) {
        if (v < AXIS && this.weights[0] > 0.9) continue;
        const o = v * 4,
          d = Math.hypot(p[o] - x, p[o + 1] - y, (p[o + 2] - z) * 0.5);
        if (d < distance) {
          distance = d;
          best = o;
        }
      }
      if (best < 0) continue;
      const power = g * (1 - distance / 0.34);
      let px = x,
        py = y,
        pz = z;
      for (let k = 1; k <= 6; k++) {
        const f = k / 6,
          e = Math.sin(f * Math.PI) * 0.022;
        const nx = x + (p[best] - x) * f + e * Math.sin(time * 31 + k * 4.1 + i),
          ny = y + (p[best + 1] - y) * f + e * Math.cos(time * 27 + k * 5.3 + i),
          nz = z + (p[best + 2] - z) * f;
        fx.beam(px, py, pz, nx, ny, nz, hairline * 2.2, hue, power * 1.3);
        px = nx;
        py = ny;
        pz = nz;
      }
    }
  }

  /** Prism shockwave: three wavelengths expand at slightly different speeds. */
  private emitBurst(fx: Effects, dt: number): void {
    if (this.burst > 1.3) return;
    const age = (this.burst += dt),
      fade = Math.max(0, 1 - age / 1.3);
    for (let k = 0; k < 5; k++) {
      const r = (0.1 + 2.1 * (1 - Math.exp(-2.1 * age))) * (1 - k * 0.055);
      const hue = 0.99 - k * 0.2;
      fx.glow(0, CENTER_Y, 0, r, hue, fade * fade * 0.42, 3);
      if (k % 2 === 0) fx.glow(0, CENTER_Y, 0, r, hue, fade * 0.5, 2, r * 0.34, r * 0.3);
    }
    fx.glow(0, CENTER_Y, 0, this.size * 2.2, 0.56, fade ** 4 * 0.6);
  }

  // ---- Rendering -----------------------------------------------------------

  /** Replays the last solved geometry, so it is safe to call more than once. */
  draw(aspect: number, time: number, ghostMode: GhostMode): void {
    const gl = this.gl,
      film = this.film,
      ring = this.ring;
    if (!film || !ring) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // Chrome is opaque and writes depth, so it weaves through the glass.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.useProgram(ring.program);
    gl.uniform1f(ring.aspect, aspect);
    gl.uniform1f(ring.time, time);
    gl.uniform1f(ring.center, CENTER_Y);
    gl.uniform1f(ring.flash, this.flash);
    gl.uniform4fv(ring.tips, this.tips);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ringBuffer);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ringIndexBuffer);
    gl.enableVertexAttribArray(ring.angle);
    gl.vertexAttribPointer(ring.angle, 2, gl.FLOAT, false, 0, 0);
    for (let i = 0; i < RING_COUNT; i++) {
      const s = this.ringShape;
      gl.uniformMatrix4fv(ring.spin, false, this.ringSpin[i]);
      gl.uniform3f(ring.ring, s[i * 3], s[i * 3 + 1], s[i * 3 + 2]);
      gl.drawElements(gl.TRIANGLES, this.ringIndices.length, gl.UNSIGNED_SHORT, 0);
    }
    gl.disableVertexAttribArray(ring.angle);

    // Glass is additive, hence order-independent: no sorting needed.
    gl.depthMask(false);
    gl.useProgram(film.program);
    gl.uniform1f(film.aspect, aspect);
    gl.uniform1f(film.time, time);
    gl.uniform1f(film.flash, this.flash);
    // Over live video the film also absorbs a little light, to stay legible.
    gl.uniform1f(film.body, ghostMode === 'void' ? 0 : ghostMode === 'ghost' ? 0.06 : 0.16);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cellBuffer);
    gl.enableVertexAttribArray(film.cell);
    gl.vertexAttribPointer(film.cell, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.filmBuffer);
    const stride = FILM_STRIDE * 4;
    gl.enableVertexAttribArray(film.position);
    gl.vertexAttribPointer(film.position, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(film.normal);
    gl.vertexAttribPointer(film.normal, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(film.depthW);
    gl.vertexAttribPointer(film.depthW, 1, gl.FLOAT, false, stride, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.filmIndexBuffer);
    for (let k = 0; k < POLYTOPES.length; k++) {
      if (this.weights[k] <= 0.004) continue;
      const topology = this.topologies[k];
      if (!this.uploaded)
        gl.bufferSubData(gl.ARRAY_BUFFER, topology.firstVertex * stride, this.filmViews[k]);
      gl.uniform1f(film.gain, FILM_GAIN[k] * smooth(this.weights[k]));
      gl.drawElements(
        gl.TRIANGLES,
        topology.indexCount,
        gl.UNSIGNED_SHORT,
        topology.firstIndex * 2,
      );
    }
    this.uploaded = true;
    gl.disableVertexAttribArray(film.cell);
    gl.disableVertexAttribArray(film.position);
    gl.disableVertexAttribArray(film.normal);
    gl.disableVertexAttribArray(film.depthW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.disable(gl.DEPTH_TEST);
  }
}
