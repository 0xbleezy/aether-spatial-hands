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
import { Effects, clamp } from './glUtils';
import { handOverlay } from './handOverlay';
import { AirSculptor } from './worlds/airSculptor';
import { BiolumSwarm } from './worlds/biolumSwarm';
import { EldritchPortal } from './worlds/eldritchPortal';
import { HoloSynth } from './worlds/holoSynth';
import { HouseClub } from './worlds/houseClub';
import { HyperTesseract } from './worlds/hyperTesseract';
import { PlasmaGalaxy } from './worlds/plasmaGalaxy';
import { SingularityLens } from './worlds/singularityLens';
import { TelekinesisLab } from './worlds/telekinesisLab';

interface ManagedResource {
  restore(): void;
  dispose(): void;
}

export class SpatialEngine implements SpatialEngineAPI {
  private gl: WebGLRenderingContext;
  private fx: Effects;
  private plasma: PlasmaGalaxy;
  private sculptor: AirSculptor;
  private synth = new HoloSynth();
  private club = new HouseClub();
  private lab: TelekinesisLab;
  private portal: EldritchPortal;
  private blackhole: SingularityLens;
  private prism: HyperTesseract;
  private biolum: BiolumSwarm;
  private resources: ManagedResource[];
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
    this.resources = [];
    try {
      this.fx = new Effects(gl);
      this.resources.push(this.fx);

      this.plasma = new PlasmaGalaxy(gl, callbacks);
      this.resources.push(this.plasma.batch);

      this.sculptor = new AirSculptor(gl, config.sculptorPalette, callbacks);
      this.resources.push(this.sculptor.batch);

      this.lab = new TelekinesisLab(gl, callbacks);
      this.resources.push(this.lab.batch);

      this.portal = new EldritchPortal(gl, callbacks);
      this.resources.push(this.portal);

      this.blackhole = new SingularityLens(gl, callbacks);
      this.resources.push(this.blackhole);

      this.prism = new HyperTesseract(gl, callbacks);
      this.resources.push(this.prism);

      this.biolum = new BiolumSwarm(gl, callbacks);
      this.resources.push(this.biolum);
    } catch (e) {
      for (const res of this.resources) res.dispose();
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
      for (const res of this.resources) res.restore();
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.lost = false;
    } catch (error) {
      console.error('WebGL restore failed', error);
    }
  };

  resize(cssWidth: number, cssHeight: number) {
    if (this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.aspect = w / h;
    if (!this.lost) this.gl.viewport(0, 0, w, h);
  }

  setWorld(world: WorldId) {
    if (this.world === world) return;
    switch (this.world) {
      case 'sculptor':
        this.sculptor.release();
        break;
      case 'telekinesis':
        this.lab.release();
        break;
      case 'portal':
        this.portal.release();
        break;
      case 'blackhole':
        this.blackhole.release();
        break;
      case 'prism':
        this.prism.release();
        break;
      case 'biolum':
        this.biolum.release();
        break;
      default:
        break;
    }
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

  portalConjureDemo() {
    this.portal.conjureDemo();
  }

  portalImplode() {
    this.portal.implode();
  }

  blackHoleTriggerMerger() {
    this.blackhole.triggerMerger();
  }

  prismCyclePolytope() {
    this.prism.cyclePolytope();
  }

  prismToggleAuto4D() {
    this.prism.toggleAuto4D();
  }

  biolumSonarPulse() {
    this.biolum.sonarPulse();
  }

  biolumToggleColonies() {
    this.biolum.toggleColonies();
  }

  updateAndRender(frame: TrackingFrame, audio: AudioVisualSnapshot) {
    if (this.disposed || this.lost || this.gl.isContextLost()) return;
    const dt = clamp(frame.dt > 1 ? frame.dt * 0.001 : frame.dt || 1 / 60, 0.001, 0.05);
    const t = (this.time += dt);
    const fx = this.fx;
    const a = this.aspect;
    const vh = this.canvas.height;
    fx.count = 0;

    switch (this.world) {
      case 'plasma':
        this.plasma.update(fx, frame, a, t, dt, vh);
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
      case 'portal':
        this.portal.update(fx, frame, a, t, dt, vh);
        break;
      case 'blackhole':
        this.blackhole.update(fx, frame, a, t, dt, vh);
        break;
      case 'prism':
        this.prism.update(fx, frame, a, t, dt, vh);
        break;
      case 'biolum':
        this.biolum.update(fx, frame, a, t, dt, vh);
        break;
      case 'mpk':
        this.club.update(fx, frame, audio, a, t, dt);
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
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    switch (this.world) {
      case 'telekinesis':
        gl.enable(gl.DEPTH_TEST);
        this.lab.batch.draw(this.aspect, this.time);
        break;
      case 'sculptor':
        gl.enable(gl.DEPTH_TEST);
        this.sculptor.batch.draw(this.aspect, this.time);
        break;
      case 'plasma':
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        this.plasma.batch.draw(this.aspect, this.time, true);
        break;
      case 'portal':
        this.portal.draw(this.aspect, this.time, mode);
        break;
      case 'blackhole':
        this.blackhole.draw(this.aspect, this.time, mode);
        break;
      case 'prism':
        this.prism.draw(this.aspect, this.time, mode);
        break;
      case 'biolum':
        this.biolum.draw(this.aspect, this.time, mode);
        break;
      case 'synth':
      case 'mpk':
        break;
    }

    // Restore canonical premultiplied state before drawing shared FX & 21-joint overlay.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    this.fx.draw(this.aspect, this.time);
  }

  exportPNG() {
    if (this.disposed || this.lost || this.gl.isContextLost()) return null;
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
    for (const res of this.resources) res.dispose();
  }
}

export function createSpatialEngine(
  canvas: HTMLCanvasElement,
  config: EngineConfig,
  callbacks?: EngineCallbacks,
): SpatialEngineAPI {
  return new SpatialEngine(canvas, config, callbacks);
}
