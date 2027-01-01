import type { EngineCallbacks, GhostMode, HandState, TrackingFrame, Vec3 } from '../../../types/spatial';
import { clamp, type Effects, link, set, vec } from '../glUtils';

// Coordinates on the image plane use half the viewport height as one unit.
// Hole = center, shadow radius, mass. Axis = disk tangent, foreshortening, spin.
const uniforms = `
uniform vec4 uHole0,uHole1,uAxis0,uAxis1;
uniform float aspect,time;
uniform vec2 uWaveOrigin;
uniform float uWaveRadius,uWaveAmp;
`;
const screenVertex = `
attribute vec2 seed;
varying vec2 uv;
uniform float aspect;
void main(){
  uv=seed*vec2(aspect,1.);
  gl_Position=vec4(seed,0.,1.);
}`;

const lensFragment =
  uniforms +
  `
varying vec2 uv;
uniform float opacity;
float hash(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+19.19);
  return fract((q.x+q.y)*q.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
             mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float stars(vec2 p){
  float h=hash(floor(p));
  vec2 q=fract(p)-.12-.76*fract(h*vec2(19.2,67.7));
  float e=dot(q,q);
  return smoothstep(.78,1.,h)*(exp(-e*133.)+.15*exp(-e*22.))*(.65+.35*sin(73.*h+time*1.6));
}
vec3 cosmos(vec2 p){
  p+=vec2(.005,-.002)*time;
  float cloud=noise(p*3.6)+.53*noise(p*10.)+.31*noise(p*29.);
  float band=exp(-3.9*abs(p.y-.48*p.x-.32+.29*(cloud-.8)));
  vec3 gas=mix(vec3(.02,.13,.33),vec3(.28,.066,.19),noise(p*4.1));
  return vec3(.004,.008,.025)+gas*band*cloud*cloud*.61
    +vec3(.68,.81,1.)*stars(p*39.)+vec3(1.,.83,.62)*stars(p*88.)*.74;
}
// Thin-lens equation with a bounded impact parameter near the photon sphere.
vec2 deflection(vec2 p,vec4 h){
  vec2 b=p-h.xy;
  return b*(h.z*h.z*(2.24+.45*h.w)/max(dot(b,b),h.z*h.z+.00001));
}
vec3 disk(vec2 delta,vec4 h,vec4 axis){
  vec2 p=vec2(dot(delta,axis.xy),dot(delta,vec2(-axis.y,axis.x)))/h.z;
  float r=length(p);
  if(r>5.8)return vec3(0.);
  float tilt=axis.z,spin=axis.w;
  float y=p.y/tilt,planar=length(vec2(p.x,y));
  // Two indirect images of the far disk wrap around the shadow. The lower
  // image compresses towards the critical curve as inclination increases.
  float upper=step(0.,p.y);
  float b=1.+tilt*mix(.14,-.64,upper);
  float bent=length(vec2(p.x,p.y*b));
  float indirect=1.42+(bent-1.06)*mix(5.7,3.35,upper);
  float halo=smoothstep(1.31,1.62,indirect)*(1.-smoothstep(2.,4.6,indirect))
             *mix(.76,.92,upper)*smoothstep(.04,.43,abs(p.y));
  float direct=smoothstep(1.34,1.69,planar)*(1.-smoothstep(1.83,5.35,planar));
  float orbit=mix(indirect,planar,step(halo,direct));
  float az=atan(mix(abs(p.y),y,step(halo,direct)),p.x+.00001);
  float phase=az*spin-time*2.6/max(1.,orbit);
  float braid=orbit+.057*sin(phase*3.+orbit*4.)+.024*sin(7.*phase+orbit*9.);
  float filament=noise(vec2(braid*31.,sin(phase)*3.))+.48*noise(vec2(braid*87.,cos(phase)*9.));
  float beta=clamp(.46*p.x*spin/max(1.,r),-.5,.5);
  float doppler=.91/(1.-beta);
  vec3 heat=mix(vec3(1.45,.22,.045),vec3(1.2,.74,.36),smoothstep(-.51,.12,beta));
  heat=mix(heat,vec3(.41,.81,1.35),smoothstep(.02,.45,beta));
  float fire=(direct+.76*halo)*(.11+filament*filament)*doppler*doppler;
  float glow=exp(-abs(p.y)*4.1)*exp(-abs(p.x)*.52)*smoothstep(.5,1.65,abs(p.x));
  float ring=abs(r-1.036);
  vec3 photon=mix(vec3(1.,.53,.25),vec3(.58,.85,1.),.5+beta);
  return heat*(fire+.44*glow)+photon*(.79+.42*h.w)*
    (1.95*exp(-ring*145.)+.47*exp(-ring*23.)+.105*exp(-ring*4.));
}
void main(){
  vec2 w=uv-uWaveOrigin;
  float dist=length(w);
  vec2 n=w/max(.0001,dist);
  float lag=dist-uWaveRadius;
  float wave=uWaveAmp*exp(-abs(lag)*4.6);
  vec2 p=uv+wave*.071*vec2(n.x,-n.y)*sin(38.*lag);
  vec2 d0=deflection(p,uHole0),d1=deflection(p,uHole1);
  vec2 a=p-uHole0.xy-.19*d1,b=p-uHole1.xy-.19*d0;
  float shadow=length(a)/uHole0.z;
  if(uHole1.z>0.)shadow=min(shadow,length(b)/uHole1.z);
  float outside=smoothstep(.98,1.012,shadow);
  vec3 light=disk(a,uHole0,uAxis0);
  if(uHole1.z>0.)light+=disk(b,uHole1,uAxis1);
  light*=outside;
  light+=vec3(.33,.72,1.)*(wave*.32*pow(.5+.5*cos(38.*lag),4.)
          +uWaveAmp*3.9*exp(-uWaveRadius*6.-dist*2.));
  vec3 background=vec3(0.);
  if(opacity>0.)background=cosmos(p-d0-d1)*outside*opacity;
  float cover=1.-outside*exp(-1.85*max(light.r,max(light.g,light.b)));
  float alpha=opacity>0.?opacity:cover;
  gl_FragColor=vec4(background+1.-exp(-light),alpha);
}`;

const particleVertex =
  uniforms +
  `
attribute vec4 seed;
uniform vec2 jets;
uniform float pixels;
varying vec3 emission;
void main(){
  float second=step(.5,seed.w)*step(.0001,uHole1.z);
  vec4 h=mix(uHole0,uHole1,second),axis=mix(uAxis0,uAxis1,second);
  float power=mix(jets.x,jets.y,second);
  float angle=seed.x*6.2831853;
  float radius=1.52+3.16*seed.y*seed.y;
  float phi=angle+axis.w*time*3.5/(radius*sqrt(radius));
  float height=sin(phi)*axis.z*radius+.14*(seed.z-.5);
  vec2 local=vec2(radius*cos(phi),height);
  float z=sin(phi)*radius;
  vec3 rgb=mix(vec3(1.,.32,.055),vec3(.29,.72,1.),.5+.5*cos(phi)*axis.w);
  float gain=(.045+.43*seed.z*seed.z)*smoothstep(1.04,1.32,length(local));
  if(seed.w<.15||seed.w>.85){
    float side=seed.z>.5?1.:-1.;
    float f=fract(seed.y+time*(.68+.45*seed.x));
    float spread=(.1+f*.46)*sin(angle+f*14.);
    local=vec2(spread,side*(1.05+f*7.)*sqrt(1.-axis.z*axis.z));
    z=-side*f*axis.z*7.;
    rgb=mix(vec3(.89,1.,1.),vec3(.06,.39,1.),sqrt(f));
    gain=power*(1.-f)*smoothstep(1.,1.19,abs(local.y));
  }
  vec2 p=h.xy+mat2(axis.x,axis.y,-axis.y,axis.x)*local*h.z;
  vec4 other=mix(uHole1,uHole0,second);
  gain*=smoothstep(other.z,other.z+.008,length(p-other.xy));
  gl_Position=vec4(p.x/aspect,p.y,0.,1.);
  gl_PointSize=clamp(pixels*(1.65+3.2*seed.z)/max(.7,1.+z*h.z/3.),1.5,10.);
  emission=rgb*gain;
}`;
const particleFragment = `
varying vec3 emission;
void main(){
  vec2 q=gl_PointCoord-.5;
  gl_FragColor=vec4(emission*exp(-18.*dot(q,q)),0.);
}`;

const names = [
  'uHole0',
  'uHole1',
  'uAxis0',
  'uAxis1',
  'aspect',
  'time',
  'uWaveOrigin',
  'uWaveRadius',
  'uWaveAmp',
  'opacity',
  'pixels',
  'jets',
] as const;
type GL = WebGLRenderingContext;
class Pass {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  seed: number;
  u = {} as Record<(typeof names)[number], WebGLUniformLocation | null>;
  constructor(
    private gl: GL,
    vs: string,
    fs: string,
    data: Float32Array,
  ) {
    this.program = link(gl, vs, fs);
    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.seed = gl.getAttribLocation(this.program, 'seed');
    for (const name of names) this.u[name] = gl.getUniformLocation(this.program, name);
  }
  dispose() {
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
  }
}
const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
const COUNT = 4000;
function hole() {
  return { x: 0, y: 0, r: 0, mass: 1, roll: 0, tilt: 0.22, spin: 1, jet: 0 };
}
type Hole = ReturnType<typeof hole>;

export class SingularityLens {
  private screen!: Pass;
  private plasma!: Pass;
  private seeds = new Float32Array(COUNT * 4);
  private holes = [hole(), hole()];
  private wave = vec();
  private origin = vec();
  private radius = 0;
  private amplitude = 0;
  private timer = -1;
  private cooldown = 0;
  private binary = false;
  private chirping = false;
  private locked = false;
  private scale = 1;
  private lastStatus = -1;
  private prev = vec();
  private next = vec();

  constructor(
    private gl: GL,
    private callbacks: EngineCallbacks,
  ) {
    for (let i = 0; i < this.seeds.length; i++) this.seeds[i] = Math.random();
    this.holes[1].spin = -1;
    this.restore();
  }
  restore() {
    this.screen = new Pass(this.gl, screenVertex, lensFragment, quad);
    try {
      this.plasma = new Pass(this.gl, particleVertex, particleFragment, this.seeds);
    } catch (error) {
      this.screen.dispose();
      throw error;
    }
  }
  dispose() {
    this.screen.dispose();
    this.plasma.dispose();
  }
  release() {
    this.timer = -1;
    this.amplitude = this.radius = this.cooldown = 0;
    this.binary = this.chirping = this.locked = false;
    this.holes[0].r = this.holes[1].r = 0;
    this.lastStatus = -1;
  }
  triggerMerger() {
    if (this.timer >= 0) return;
    this.timer = 0;
    this.binary = this.chirping = true;
    this.cooldown = this.amplitude = 0;
    this.callbacks.onGravityMerger?.(set(this.origin, 0, 0, 0), 'chirp', 1);
  }
  private impact(pos: Vec3, aspect: number) {
    const h = this.holes[0];
    set(this.wave, pos.x * aspect, pos.y, 0);
    this.amplitude = 1.25;
    this.radius = 0;
    this.cooldown = 1.65;
    this.timer = -1;
    this.locked = true;
    this.binary = this.chirping = false;
    h.x = this.wave.x;
    h.y = this.wave.y;
    h.jet = 1.6;
    h.mass = 2.5;
    h.r = 0.374 * Math.min(aspect, 1);
    this.holes[1].r = 0;
    this.callbacks.onGravityMerger?.(pos, 'impact', 1.2);
  }
  private follow(h: Hole, hand: HandState | null, x: number, y: number, r: number, t: number, k: number) {
    const power = hand?.isPinching ? 1 : 0;
    const roll = hand
      ? -0.62 * hand.palmNormal.x + 0.09 * clamp(hand.palmVelocity.x, -1, 1)
      : 0.16 + 0.115 * Math.sin(0.36 * t);
    const tilt = hand?.palmNormal.y ?? 0.13 * Math.cos(0.53 * t);
    if (!h.r) k = 1;
    h.x += (x - h.x) * k;
    h.y += (y - h.y) * k;
    h.roll += (roll - h.roll) * k;
    h.tilt += (clamp(0.22 + 0.32 * tilt, 0.085, 0.54) - h.tilt) * k;
    h.mass += (1 + power * 1.45 - h.mass) * k;
    h.r += (r * (1 + 0.43 * power) - h.r) * k;
    h.jet += (power - h.jet) * k;
  }

  private grid(fx: Effects, aspect: number) {
    // Sample two families of lines on a perspective plane, then displace
    // each vertex by both wells and the outgoing quadrupole disturbance.
    const a = this.holes[0],
      b = this.holes[1],
      p = this.prev,
      q = this.next;
    const extent = Math.min(2.7, aspect * 1.42),
      step = Math.min(1, aspect) * 0.205;
    for (let axis = 0; axis < 2; axis++) {
      const cols = Math.min(19, Math.ceil((axis ? extent : 1.25) / step));
      for (let i = -cols; i <= cols; i++) {
        let last = 0;
        for (let j = 0; j <= 50; j++) {
          const u = j / 25 - 1;
          const x = axis ? i * step : extent * u,
            y = axis ? 1.25 * u : i * step;
          const z = 0.58 * y + 0.21,
            bias = 1 + z / 3,
            sx = x / bias,
            sy = y / bias;
          const r0 = Math.hypot(sx - a.x, sy - a.y) / a.r;
          const r1 = this.binary ? Math.hypot(sx - b.x, sy - b.y) / b.r : 100;
          const well = (a.r * 3.6) / (1 + r0 * r0) + (b.r * 3.6) / (1 + r1 * r1);
          const dx = sx - this.wave.x,
            dy = sy - this.wave.y;
          const lag = Math.hypot(dx, dy) - this.radius;
          const wave =
            this.amplitude > 0.001
              ? this.amplitude * 0.13 * Math.sin(lag * 38) * Math.exp(-4 * Math.abs(lag))
              : 0;
          set(q, x + wave * dx, y - well + wave * (0.5 - dy), z + 0.57 * well);
          const w = 1 + q.z / 3;
          const fade =
            clamp((Math.hypot(q.x / w - a.x, q.y / w - a.y) / a.r - 1.15) * 2) *
            (this.binary ? clamp((Math.hypot(q.x / w - b.x, q.y / w - b.y) / b.r - 1.15) * 2) : 1);
          const gain = fade * (0.071 + 0.33 * well + 1.7 * Math.abs(wave)) * (1 - 0.36 * sy);
          if (j && last * gain > 0) fx.beam(p.x, p.y, p.z, q.x, q.y, q.z, 0.0036, 0.59, Math.min(last, gain));
          set(p, q.x, q.y, q.z);
          last = gain;
        }
      }
    }
    for (let i = 0; i < (this.binary ? 2 : 1); i++) {
      const h = this.holes[i];
      if (h.jet < 0.02) continue;
      for (let side = -1; side <= 1; side += 2) {
        const dx = -side * Math.sin(h.roll) * h.r,
          dy = side * Math.cos(h.roll) * h.r;
        fx.beam(
          h.x + dx,
          h.y + dy,
          0,
          h.x + 7 * dx,
          h.y + 7 * dy,
          0,
          0.09 * h.r,
          0.55,
          h.jet * 0.68,
          h.r * 0.009,
        );
        fx.glow(h.x + 1.16 * dx, h.y + 1.16 * dy, 0, h.r * 0.52, 0.54, h.jet);
      }
    }
  }

  update(
    fx: Effects,
    frame: TrackingFrame,
    aspect: number,
    time: number,
    dt: number,
    viewportHeight: number,
  ) {
    this.scale = clamp(viewportHeight / 950, 0.7, 1.85);
    const left = frame.leftHand,
      right = frame.rightHand,
      both = !!(left && right);
    const a = this.holes[0],
      b = this.holes[1],
      size = Math.min(1, aspect);
    const distance = frame.twoHandDistance;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.radius = Math.min(5, this.radius + dt * 1.36);
    this.amplitude *= Math.exp(-dt * 1.15);
    if (!both || distance > 0.67) this.locked = false;
    if (left?.justTriggeredFist || right?.justTriggeredFist) this.triggerMerger();
    if (this.timer >= 0) {
      this.timer += dt;
      const u = clamp(this.timer / 2.6),
        phase = 0.45 + u * 5.6 + u ** 4 * 14;
      const orbit = size * 0.51 * Math.sqrt(1 - u);
      a.x = orbit * Math.cos(phase);
      a.y = orbit * Math.sin(phase);
      b.x = -a.x;
      b.y = -a.y;
      a.r = b.r = size * (0.122 + 0.044 * u);
      a.mass = b.mass = 1 + u;
      a.roll = 0.36 * Math.sin(phase);
      b.roll = -a.roll;
      a.tilt = b.tilt = 0.24;
      a.jet = b.jet = 0.12 + 0.86 * u ** 4;
      if (this.timer >= 2.6 - 1e-7) this.impact(this.origin, aspect);
    } else if (this.cooldown > 0) {
      a.jet = Math.max(0, this.cooldown - 0.28);
      a.r += (size * 0.222 - a.r) * (1 - Math.exp(-dt * 2.1));
      a.mass = 1 + this.cooldown * 0.78;
    } else {
      this.binary = both && !this.locked;
      if (this.binary && distance < 0.58 && !this.chirping) {
        this.chirping = true;
        this.callbacks.onGravityMerger?.(frame.twoHandMidpoint, 'chirp', 0.94);
      }
      if (!this.binary || distance > 0.65) this.chirping = false;
      if (this.binary && distance < 0.32) this.impact(frame.twoHandMidpoint, aspect);
      else {
        const lead = right ?? left,
          center = this.locked ? frame.twoHandMidpoint : lead?.palmCenter;
        const k = 1 - Math.exp(-dt * 11);
        const r = size * (this.binary ? 0.132 : 0.21);
        const drift = this.chirping ? 0.054 * size : 0;
        const dx = drift * Math.cos(time * 12),
          dy = drift * Math.sin(time * 12);
        this.follow(
          a,
          lead,
          (center?.x ?? 0.052 * Math.sin(time * 0.38)) * aspect + dx,
          (center?.y ?? 0.04 * Math.cos(time * 0.57)) + dy,
          r,
          time,
          k,
        );
        if (this.binary && left)
          this.follow(b, left, left.palmCenter.x * aspect - dx, left.palmCenter.y - dy, r, time, k);
        else b.r = 0;
      }
    }
    this.grid(fx, aspect);
    const active = this.chirping || this.cooldown > 0,
      status = (active ? 2 : 0) + (this.binary ? 1 : 0);
    if (status !== this.lastStatus) {
      this.lastStatus = status;
      this.callbacks.onBlackHoleChange?.({ mergerActive: active, binaryCount: this.binary ? 2 : 1 });
    }
  }
  private render(pass: Pass, aspect: number, time: number, opacity: number, points: boolean) {
    const gl = this.gl,
      u = pass.u,
      a = this.holes[0],
      b = this.holes[1];
    gl.useProgram(pass.program);
    gl.uniform4f(u.uHole0, a.x, a.y, a.r, a.mass);
    gl.uniform4f(u.uHole1, b.x, b.y, b.r, b.mass);
    gl.uniform4f(u.uAxis0, Math.cos(a.roll), Math.sin(a.roll), a.tilt, a.spin);
    gl.uniform4f(u.uAxis1, Math.cos(b.roll), Math.sin(b.roll), b.tilt, b.spin);
    gl.uniform1f(u.time, time);
    gl.uniform1f(u.aspect, aspect);
    gl.uniform2f(u.uWaveOrigin, this.wave.x, this.wave.y);
    gl.uniform1f(u.uWaveRadius, this.radius);
    gl.uniform1f(u.uWaveAmp, this.amplitude);
    gl.uniform1f(u.opacity, opacity);
    gl.uniform1f(u.pixels, this.scale);
    gl.uniform2f(u.jets, a.jet, b.jet);
    gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer);
    gl.enableVertexAttribArray(pass.seed);
    gl.vertexAttribPointer(pass.seed, points ? 4 : 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(points ? gl.POINTS : gl.TRIANGLE_STRIP, 0, points ? COUNT : 4);
    gl.disableVertexAttribArray(pass.seed);
  }
  draw(aspect: number, time: number, ghostMode: GhostMode) {
    if (!this.holes[0].r) return;
    const opacity = ghostMode === 'void' ? 1 : ghostMode === 'ghost' ? 0.74 : 0;
    // Replace the engine clear so ghost alpha is exactly .74, then return
    // to the shared premultiplied emission blend for plasma and overlays.
    this.gl.disable(this.gl.BLEND);
    this.render(this.screen, aspect, time, opacity, false);
    this.gl.enable(this.gl.BLEND);
    this.render(this.plasma, aspect, time, opacity, true);
  }
}
