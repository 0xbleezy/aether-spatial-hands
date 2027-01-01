export type WorldId =
  | 'plasma'
  | 'sculptor'
  | 'synth'
  | 'telekinesis'
  | 'portal'
  | 'blackhole'
  | 'prism'
  | 'biolum'
  | 'mpk';

export type PolytopeId = 'tesseract' | 'cell24' | 'hyperstar';

export type GhostMode = 'void' | 'ghost' | 'mirror';

export type CameraStatus =
  | 'idle'
  | 'starting'
  | 'optical_flow'
  | 'mediapipe_gpu'
  | 'mediapipe_cpu'
  | 'denied'
  | 'unsupported'
  | 'stopped';

export type GestureType = 'none' | 'open_palm' | 'pinch' | 'fist' | 'point';

export type SynthScaleId = 'celestial' | 'aurora' | 'zen' | 'cyber';

export type SculptorPaletteId = 'plasma' | 'solar' | 'biolum' | 'prism';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const;

export const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  // Thumb
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  // Index
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  // Middle
  [0, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  // Ring
  [0, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  // Pinky
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  // Palm bridge
  [5, 9],
  [9, 13],
  [13, 17],
] as const;

export interface HandState {
  id: number;
  handedness: 'Left' | 'Right';
  active: boolean;
  confidence: number;
  source: 'mediapipe' | 'optical_flow' | 'pointer';
  /**
   * 21 landmarks in mirrored NDC-like coordinates:
   * x: [-1 (left), +1 (right)]
   * y: [-1 (bottom), +1 (top)]
   * z: [-1 (near), +1 (far)], centered around 0
   */
  joints: Vec3[];
  palmCenter: Vec3;
  palmVelocity: Vec3;
  palmSpeed: number;
  palmNormal: Vec3;
  pinchPoint: Vec3;
  pinchStrength: number; // 0..1
  isPinching: boolean;
  fistStrength: number; // 0..1
  isFist: boolean;
  justTriggeredFist: boolean;
  openness: number; // 0..1
  isOpenPalm: boolean;
  gesture: GestureType;
  /** 5 fingertip positions: thumb, index, middle, ring, pinky */
  fingertips: Vec3[];
  /** 5 fingertip velocities in units/sec */
  fingertipVelocities: Vec3[];
  /** 5 fingertip trail histories (index 0 = newest) */
  fingertipTrails: Vec3[][];
}

export interface TrackingFrame {
  timestamp: number;
  dt: number;
  hands: HandState[];
  leftHand: HandState | null;
  rightHand: HandState | null;
  twoHandDistance: number;
  twoHandDeltaDistance: number;
  twoHandMidpoint: Vec3;
  twoHandAngle: number;
  isTwoHandArcActive: boolean;
  trackingMode: 'mediapipe' | 'optical_flow' | 'pointer' | 'idle';
}

export interface AcousticRippleEvent {
  id: number;
  x: number;
  y: number;
  z: number;
  frequency: number;
  noteIndex: number;
  intensity: number;
  hue: number;
  timestamp: number;
}

export interface AudioVisualSnapshot {
  active: boolean;
  muted: boolean;
  scale: SynthScaleId;
  bassLevel: number;
  midLevel: number;
  highLevel: number;
  filterCutoffNorm: number;
  shimmerAmount: number;
  droneIntensity: number;
  activeNoteIndices: number[];
  pitchBend: number;
  /** 32 normalized frequency bins (0..1) */
  spectrum: Float32Array;
  /** Newly triggered ripples since last frame; engine consumes/renders them */
  newRipples: AcousticRippleEvent[];
}

export interface SculptorStateInfo {
  strokeCount: number;
  canUndo: boolean;
  palette: SculptorPaletteId;
}

export interface TelekinesisStateInfo {
  timeFrozen: boolean;
  crystalCount: number;
  grabbedCount: number;
}

export interface PortalStateInfo {
  activePortals: number;
  riftEnergy: number;
}

export interface BlackHoleStateInfo {
  mergerActive: boolean;
  binaryCount: number;
}

export interface PrismStateInfo {
  polytope: PolytopeId;
  auto4D: boolean;
}

export interface BiolumStateInfo {
  splitColonies: boolean;
  flockSpeed: number;
}

export interface EngineCallbacks {
  onSupernova?: (origin: Vec3, intensity: number) => void;
  onCrystalCollide?: (pos: Vec3, impulse: number, hue: number) => void;
  onCrystalExplode?: (pos: Vec3, hue: number) => void;
  onSculptorChange?: (info: SculptorStateInfo) => void;
  onTelekinesisChange?: (info: TelekinesisStateInfo) => void;
  onPortalEvent?: (kind: 'open' | 'implode' | 'rift', pos: Vec3, intensity: number) => void;
  onGravityMerger?: (pos: Vec3, phase: 'chirp' | 'impact', intensity: number) => void;
  onPolytopeMorph?: (polytope: PolytopeId) => void;
  onSonarPulse?: (origin: Vec3, intensity: number) => void;
  onPortalChange?: (info: PortalStateInfo) => void;
  onBlackHoleChange?: (info: BlackHoleStateInfo) => void;
  onPrismChange?: (info: PrismStateInfo) => void;
  onBiolumChange?: (info: BiolumStateInfo) => void;
}

export interface EngineConfig {
  world: WorldId;
  ghostMode: GhostMode;
  showSkeleton: boolean;
  sculptorPalette: SculptorPaletteId;
}

export interface SpatialEngineAPI {
  setWorld(world: WorldId): void;
  setGhostMode(mode: GhostMode): void;
  setShowSkeleton(show: boolean): void;
  setSculptorPalette(palette: SculptorPaletteId): void;
  triggerSupernova(origin?: Vec3): void;
  sculptorUndo(): void;
  sculptorClear(): void;
  sculptorOrbitDelta(dx: number, dy: number, zoomDelta?: number): void;
  telekinesisReset(): void;
  telekinesisToggleFreeze(): void;
  portalConjureDemo(): void;
  portalImplode(): void;
  blackHoleTriggerMerger(): void;
  prismCyclePolytope(): void;
  prismToggleAuto4D(): void;
  biolumSonarPulse(): void;
  biolumToggleColonies(): void;
  exportPNG(): string | null;
  updateAndRender(frame: TrackingFrame, audio: AudioVisualSnapshot): void;
  resize(cssWidth: number, cssHeight: number): void;
  dispose(): void;
}
