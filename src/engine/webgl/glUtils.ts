import type { Vec3 } from '../../types/spatial';

export const TAU = 2 * Math.PI;
export const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(n, max));
export const vec = (): Vec3 => ({ x: 0, y: 0, z: 0 });
export function set(v: Vec3, x: number, y: number, z: number) {
  v.x = x;
  v.y = y;
  v.z = z;
  return v;
}
export function normalize(v: Vec3) {
  const s = 1 / (Math.hypot(v.x, v.y, v.z) || 1);
  return set(v, v.x * s, v.y * s, v.z * s);
}
export function cross(out: Vec3, a: Vec3, b: Vec3) {
  return set(out, a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export type Mat4 = Float32Array;
export function perspective(m: Mat4, fovy: number, aspect: number, near: number, far: number) {
  m.fill(0);
  m[5] = 1 / Math.tan(fovy / 2);
  m[0] = m[5] / aspect;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}
const forward = vec(),
  right = vec(),
  vertical = vec();
export function lookAt(m: Mat4, eye: Vec3, target: Vec3, up: Vec3) {
  const z = normalize(set(forward, eye.x - target.x, eye.y - target.y, eye.z - target.z));
  const x = normalize(cross(right, up, z)),
    y = cross(vertical, z, x);
  m[0] = x.x;
  m[4] = x.y;
  m[8] = x.z;
  m[12] = -dot(x, eye);
  m[1] = y.x;
  m[5] = y.y;
  m[9] = y.z;
  m[13] = -dot(y, eye);
  m[2] = z.x;
  m[6] = z.y;
  m[10] = z.z;
  m[14] = -dot(z, eye);
  m[3] = m[7] = m[11] = 0;
  m[15] = 1;
  return m;
}
const scratch = new Float32Array(16);
export function multiply(out: Mat4, a: Mat4, b: Mat4) {
  for (let j = 0; j < 16; j += 4)
    for (let i = 0; i < 4; i++)
      scratch[j + i] = a[i] * b[j] + a[4 + i] * b[j + 1] + a[8 + i] * b[j + 2] + a[12 + i] * b[j + 3];
  out.set(scratch);
  return out;
}
export function rotation(m: Mat4, yaw: number, pitch: number, roll = 0) {
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    a = Math.cos(pitch),
    b = Math.sin(pitch),
    r = Math.cos(roll),
    t = Math.sin(roll);
  m[0] = c * r + s * b * t;
  m[4] = -c * t + s * b * r;
  m[8] = s * a;
  m[1] = a * t;
  m[5] = a * r;
  m[9] = -b;
  m[2] = -s * r + c * b * t;
  m[6] = s * t + c * b * r;
  m[10] = c * a;
  m[3] = m[7] = m[11] = m[12] = m[13] = m[14] = 0;
  m[15] = 1;
  return m;
}
export function rotate(o: Vec3, m: Mat4, x: number, y: number, z: number, inverse = false) {
  return inverse
    ? set(o, m[0] * x + m[1] * y + m[2] * z, m[4] * x + m[5] * y + m[6] * z, m[8] * x + m[9] * y + m[10] * z)
    : set(o, m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z);
}
// Camera looks toward +Z from (0,0,-3). The tracking plane spans ±1 vertically.
export function unproject(out: Vec3, p: Vec3, aspect: number, z = p.z) {
  const w = 1 + z / 3;
  return set(out, p.x * aspect * w, p.y * w, z);
}
export function screenRay(out: Vec3, x: number, y: number, aspect: number) {
  return normalize(set(out, x * aspect, y, 3));
}
export const precision = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;
export const camera = `
uniform float aspect;
uniform float time;
vec4 project(vec3 p){
  return vec4(p.x/aspect,p.y,p.z*0.23,1.0+p.z/3.0);
}
`;
export const color = `
vec3 tint(float h){
  vec3 c=abs(fract(h+vec3(0.,.666667,.333333))*6.-3.);
  return .04+.96*clamp(c-1.,0.,1.);
}
`;
type GL = WebGLRenderingContext;
function compile(gl: GL, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw Error('Cannot allocate shader');
  gl.shaderSource(shader, precision + source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw Error(
      'AETHER ' +
        (type === gl.VERTEX_SHADER ? 'vertex' : 'fragment') +
        ' shader: ' +
        error +
        '\n' +
        precision +
        source,
    );
  }
  return shader;
}
export function link(gl: GL, vs: string, fs: string) {
  const program = gl.createProgram();
  if (!program) throw Error('Cannot allocate WebGL program');
  try {
    for (const type of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
      const shader = compile(gl, type, type === gl.VERTEX_SHADER ? vs : fs);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error('AETHER link: ' + gl.getProgramInfoLog(program));
    return program;
  } catch (e) {
    gl.deleteProgram(program);
    throw e;
  }
}

// CPU backing survives context restoration. Cache partial views by power of two
// so changing batch sizes never create transient typed arrays.
export class Batch {
  private program!: WebGLProgram;
  private buffer!: WebGLBuffer;
  private aspect: WebGLUniformLocation | null = null;
  private time: WebGLUniformLocation | null = null;
  private locs: number[] = [];
  private views: Float32Array[] = [];
  private stride = 0;
  count = 0;
  constructor(
    private gl: GL,
    readonly data: Float32Array,
    private attrs: Record<string, number>,
    private vs: string,
    private fs: string,
  ) {
    this.stride = Object.values(attrs).reduce((a, b) => a + b);
    for (let i = 1024; i < data.length; i *= 2) this.views.push(data.subarray(0, i));
    this.views.push(data);
    this.restore();
  }
  restore() {
    const gl = this.gl,
      p = (this.program = link(gl, this.vs, this.fs));
    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    this.aspect = gl.getUniformLocation(p, 'aspect');
    this.time = gl.getUniformLocation(p, 'time');
    this.locs = [];
    let offset = 0;
    for (const name in this.attrs) {
      const size = this.attrs[name],
        loc = gl.getAttribLocation(p, name);
      if (loc >= 0) this.locs.push(loc, size, offset);
      offset += size * 4;
    }
  }
  draw(aspect: number, time: number, points = false) {
    if (!this.count) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform1f(this.aspect, aspect);
    gl.uniform1f(this.time, time);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    let i = 0;
    while (this.views[i].length < this.count * this.stride) i++;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.views[i]);
    for (i = 0; i < this.locs.length; i += 3) {
      gl.enableVertexAttribArray(this.locs[i]);
      gl.vertexAttribPointer(
        this.locs[i],
        this.locs[i + 1],
        gl.FLOAT,
        false,
        this.stride * 4,
        this.locs[i + 2],
      );
    }
    gl.drawArrays(points ? gl.POINTS : gl.TRIANGLES, 0, this.count);
    for (i = 0; i < this.locs.length; i += 3) gl.disableVertexAttribArray(this.locs[i]);
  }
  dispose() {
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
  }
}

const fxVertex =
  camera +
  `
attribute vec3 position;
attribute vec2 uv;
attribute vec3 style;
varying vec2 v;
varying vec3 s;
void main(){v=uv;s=style;gl_Position=project(position);}
`;
const fxFragment =
  color +
  `
varying vec2 v;
varying vec3 s;
uniform float time;
void main(){
  float d=length(v),k=s.z,gain=s.y,h=s.x;
  float a=0.;
  float core=0.;
  if(k<.5){
    a=exp(-5.*v.y*v.y);
    core=exp(-75.*v.y*v.y);
  }else if(k<1.5){
    a=exp(-5.*d*d)*(1.-smoothstep(.7,1.,d));
    core=exp(-72.*d*d);
  }else{
    float theta=atan(v.y,v.x+.00001);
    float e=abs(d-.71);
    if(k>2.5)e+=.009*sin(11.*theta+time*6.)*sin(theta*5.-time*4.);
    a=exp(-13.*abs(e))*(.82+.18*sin(theta*4.+time*3.));
    core=exp(-100.*abs(e));
    if(k>2.5){
      h+=.06*sin(3.*theta+time*2.);
      a+=.32*exp(-35.*abs(e-.07))+.14*exp(-6.*abs(e));
    }
    if(k>3.5 && d<.70){
      gl_FragColor=vec4((tint(h)*a+core)*gain*smoothstep(.53,.70,d),1.);
      return;
    }
  }
  vec3 rgb=(tint(h)*a+vec3(core*.88))*gain;
  gl_FragColor=vec4(rgb,0.);
}
`;
export class Effects extends Batch {
  constructor(gl: GL) {
    super(gl, new Float32Array(8192 * 6 * 8), { position: 3, uv: 2, style: 3 }, fxVertex, fxFragment);
  }
  private vertex(x: number, y: number, z: number, u: number, v: number, h: number, g: number, k: number) {
    const d = this.data;
    let i = this.count++ * 8;
    d[i++] = x;
    d[i++] = y;
    d[i++] = z;
    d[i++] = u;
    d[i++] = v;
    d[i++] = h;
    d[i++] = g;
    d[i] = k;
  }
  glow(x: number, y: number, z: number, r: number, h: number, g: number, k = 1, ry = r, tilt = 0) {
    if (this.count >= 49152) return;
    this.vertex(x - r, y - ry, z - tilt, -1, -1, h, g, k);
    this.vertex(x + r, y - ry, z - tilt, 1, -1, h, g, k);
    this.vertex(x - r, y + ry, z + tilt, -1, 1, h, g, k);
    this.vertex(x - r, y + ry, z + tilt, -1, 1, h, g, k);
    this.vertex(x + r, y - ry, z - tilt, 1, -1, h, g, k);
    this.vertex(x + r, y + ry, z + tilt, 1, 1, h, g, k);
  }
  /**
   * One span of a continuous glowing strip. Unlike beam(), both ends take their
   * own screen-space offset, so neighbouring spans share edges and never split
   * apart at bends.
   */
  strip(
    x: number,
    y: number,
    z: number,
    ox: number,
    oy: number,
    X: number,
    Y: number,
    Z: number,
    OX: number,
    OY: number,
    h: number,
    g: number,
  ) {
    if (this.count >= 49152) return;
    this.vertex(x - ox, y - oy, z, 0, -1, h, g, 0);
    this.vertex(x + ox, y + oy, z, 0, 1, h, g, 0);
    this.vertex(X - OX, Y - OY, Z, 1, -1, h, g, 0);
    this.vertex(X - OX, Y - OY, Z, 1, -1, h, g, 0);
    this.vertex(x + ox, y + oy, z, 0, 1, h, g, 0);
    this.vertex(X + OX, Y + OY, Z, 1, 1, h, g, 0);
  }
  beam(
    x: number,
    y: number,
    z: number,
    X: number,
    Y: number,
    Z: number,
    r: number,
    h: number,
    g: number,
    end = r,
  ) {
    if (this.count >= 49152) return;
    const dx = X * (3 + z) - x * (3 + Z),
      dy = Y * (3 + z) - y * (3 + Z),
      inv = 1 / (Math.sqrt(dx * dx + dy * dy) || 1);
    const a = -dy * inv,
      b = dx * inv;
    this.vertex(x - a * r, y - b * r, z, 0, -1, h, g, 0);
    this.vertex(x + a * r, y + b * r, z, 0, 1, h, g, 0);
    this.vertex(X - a * end, Y - b * end, Z, 1, -1, h, g, 0);
    this.vertex(X - a * end, Y - b * end, Z, 1, -1, h, g, 0);
    this.vertex(x + a * r, y + b * r, z, 0, 1, h, g, 0);
    this.vertex(X + a * end, Y + b * end, Z, 1, 1, h, g, 0);
  }
}
