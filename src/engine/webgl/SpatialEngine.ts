import type {
  AudioVisualSnapshot,
  EngineCallbacks,
  EngineConfig,
  GhostMode,
  SculptorPaletteId,
  SpatialEngineAPI,
  TrackingFrame,
  Vec3,
  WorldId,
} from '../../types/spatial';
import { Effects, clamp, type Batch } from './glUtils';
import { handOverlay } from './handOverlay';
import { AirSculptor } from './worlds/airSculptor';
import { PlasmaGalaxy } from './worlds/plasmaGalaxy';
import { HoloSynth } from './worlds/holoSynth';
import { TelekinesisLab } from './worlds/telekinesisLab';

export class SpatialEngine implements SpatialEngineAPI {
  private gl: WebGLRenderingContext;
  private fx: Effects;
  private plasma: PlasmaGalaxy;
  private sculptor: AirSculptor;
  private synth = new HoloSynth();
  private lab: TelekinesisLab;
  private batches: Batch[];
  private world: WorldId;
  private ghost: GhostMode;
  private skeleton: boolean;
  private aspect = 1;
  private time = 0;
  private lost = false;
  private disposed = false;
  constructor(
    private canvas: HTMLCanvasElement,
    config: EngineConfig,
    callbacks: EngineCallbacks = {},
  ) {
    const attrs: WebGLContextAttributes = {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    };
    const gl =
      canvas.getContext('webgl', attrs) ??
      (canvas.getContext('experimental-webgl', attrs) as WebGLRenderingContext | null);
    if (!gl) throw Error('AETHER requires WebGL 1.0');
    this.gl = gl;
    this.world = config.world;
    this.ghost = config.ghostMode;
    this.skeleton = config.showSkeleton;
    this.batches = [];
    try {
      this.fx = new Effects(gl);
      this.batches.push(this.fx);
      this.plasma = new PlasmaGalaxy(gl, callbacks);
      this.batches.push(this.plasma.batch);
      this.sculptor = new AirSculptor(gl, config.sculptorPalette, callbacks);
      this.batches.push(this.sculptor.batch);
      this.lab = new TelekinesisLab(gl, callbacks);
      this.batches.push(this.lab.batch);
    } catch (e) {
      for (const batch of this.batches) batch.dispose();
      throw e;
    }
    canvas.addEventListener('webglcontextlost', this.onLoss);
    canvas.addEventListener('webglcontextrestored', this.onRestore);
    this.resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height);
  }
  private onLoss = (event: Event) => {
    event.preventDefault();
    this.lost = true;
  };
  private onRestore = () => {
    if (this.disposed) return;
    try {
      for (const batch of this.batches) batch.restore();
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.lost = false;
    } catch (error) {
      console.error('WebGL restore failed', error);
    }
  };
  resize(cssWidth: number, cssHeight: number) {
    if (this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.round(cssWidth * dpr)),
      h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.aspect = w / h;
    if (!this.lost) this.gl.viewport(0, 0, w, h);
  }
  setWorld(world: WorldId) {
    if (this.world === world) return;
    if (this.world === 'sculptor') this.sculptor.release();
    if (this.world === 'telekinesis') this.lab.release();
    this.world = world;
    this.fx.count = 0;
  }
  setGhostMode(mode: GhostMode) {
    this.ghost = mode;
  }
  setShowSkeleton(show: boolean) {
    this.skeleton = show;
  }
  setSculptorPalette(palette: SculptorPaletteId) {
    this.sculptor.setPalette(palette);
  }
  sculptorUndo() {
    this.sculptor.undo();
  }
  sculptorClear() {
    this.sculptor.clear();
  }
  sculptorOrbitDelta(dx: number, dy: number, zoomDelta = 0) {
    this.sculptor.orbit(dx, dy, zoomDelta);
  }
  telekinesisReset() {
    this.lab.reset();
  }
  telekinesisToggleFreeze() {
    this.lab.toggle();
  }
  triggerSupernova(origin?: Vec3) {
    this.plasma.triggerSupernova(origin);
  }
  updateAndRender(frame: TrackingFrame, audio: AudioVisualSnapshot) {
    if (this.disposed || this.lost || this.gl.isContextLost()) return;
    const dt = clamp(frame.dt > 1 ? frame.dt * 0.001 : frame.dt || 1 / 60, 0.001, 0.05);
    const t = (this.time += dt),
      fx = this.fx,
      a = this.aspect;
    fx.count = 0;
    switch (this.world) {
      case 'plasma':
        this.plasma.update(fx, frame, a, t, dt, this.canvas.height);
        break;
      case 'sculptor':
        this.sculptor.update(fx, frame, a, t, dt);
        break;
      case 'telekinesis':
        this.lab.update(fx, frame, a, t, dt);
        break;
      case 'synth':
        this.synth.update(fx, frame, audio, a, t, dt);
        break;
    }
    if (this.skeleton) handOverlay(fx, frame, a, t);
    this.draw(this.ghost);
  }
  private draw(mode: GhostMode) {
    const gl = this.gl;
    if (mode === 'mirror') gl.clearColor(0, 0, 0, 0);
    else gl.clearColor(0.015, 0.02, 0.045, mode === 'ghost' ? 0.68 : 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    // Premultiplied emission has zero alpha, allowing additive light over video.
    // Opaque fragments also allow the black hole to occlude the galaxy.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.world === 'telekinesis' || this.world === 'sculptor') {
      gl.enable(gl.DEPTH_TEST);
      const batch = this.world === 'telekinesis' ? this.lab.batch : this.sculptor.batch;
      batch.draw(this.aspect, this.time);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (this.world === 'plasma') this.plasma.batch.draw(this.aspect, this.time, true);
    this.fx.draw(this.aspect, this.time);
  }
  exportPNG() {
    if (this.disposed || this.lost || this.gl.isContextLost()) return null;
    // Replay the last geometry without consuming gestures or advancing physics.
    try {
      this.draw('void');
      return this.canvas.toDataURL('image/png');
    } catch (error) {
      console.error('AETHER PNG export failed', error);
      return null;
    } finally {
      this.draw(this.ghost);
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onLoss);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestore);
    for (const batch of this.batches) batch.dispose();
  }
}
export function createSpatialEngine(
  canvas: HTMLCanvasElement,
  config: EngineConfig,
  callbacks?: EngineCallbacks,
): SpatialEngineAPI {
  return new SpatialEngine(canvas, config, callbacks);
}
