import type {
  AcousticRippleEvent,
  AudioVisualSnapshot,
  HandState,
  SynthScaleId,
  TrackingFrame,
  Vec3,
  WorldId,
} from '../../types/spatial';

interface ScaleDefinition {
  /** MIDI note of scale degree 0 for the crystalline voices. */
  root: number;
  /** MIDI note of the bass drone. */
  drone: number;
  intervals: readonly [number, number, number, number, number];
}

const SCALES: Record<SynthScaleId, ScaleDefinition> = {
  celestial: { root: 62, drone: 38, intervals: [0, 2, 4, 7, 11] }, // D maj9
  aurora: { root: 54, drone: 42, intervals: [0, 3, 5, 7, 10] }, // F# m11
  zen: { root: 57, drone: 45, intervals: [0, 2, 3, 7, 8] }, // A hirajoshi
  cyber: { root: 60, drone: 36, intervals: [0, 3, 5, 7, 10] }, // C minor pentatonic
};

/** Two octaves plus a third: matches the 16-string stage with headroom. */
const NOTE_COUNT = 13;
const FINGERS = 5;
/** Two voices per finger, so a new strike lets the previous one ring out. */
const VOICES_PER_FINGER = 2;
const Y_LOW = -0.85;
const Y_HIGH = 0.9;
/** How far (in notes) a finger must cross a boundary before the note changes. */
const NOTE_HYSTERESIS = 0.62;
const FINGER_COOLDOWN_MS = 110;
/** Global spacing turns whole-hand moves into an arpeggio, not a cluster. */
const STRIKE_SPACING_MS = 34;
const FLICK_SPEED = 1.7;
const IDLE_PULSE_MS = 1900;

const MAX_CENTS = 200;
const REVERB_TIMES = [0.0971, 0.1327, 0.1733, 0.2213] as const;
const REVERB_PANS = [-0.85, 0.85, -0.45, 0.45] as const;
const MAX_FEEDBACK = 0.7;
const MASTER_LEVEL = 0.9;
const MAX_ONE_SHOTS = 14;
const SPECTRUM_BINS = 32;

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };
type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function approach(value: number, goal: number, dt: number, tau: number): number {
  return value + (goal - value) * (1 - Math.exp(-dt / tau));
}

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function noteMidi(scale: ScaleDefinition, index: number): number {
  return scale.root + Math.floor(index / 5) * 12 + scale.intervals[index % 5];
}

/** AudioParam wrapper that skips redundant automation from per-frame control. */
class Control {
  private last = NaN;

  constructor(
    private readonly param: AudioParam,
    /** Smallest change worth scheduling, relative to the current value. */
    private readonly tolerance = 0.004,
  ) {}

  set(value: number, now: number, tau: number): void {
    if (Math.abs(value - this.last) <= this.tolerance * Math.max(Math.abs(this.last), 0.02)) return;
    this.last = value;
    this.param.cancelScheduledValues(now);
    this.param.setTargetAtTime(value, now, tau);
  }
}

/** Persistent two-operator FM bell with an additive partial. */
class CrystalVoice {
  private readonly carrier: OscillatorNode;
  private readonly modulator: OscillatorNode;
  private readonly partial: OscillatorNode;
  private readonly index: GainNode;
  private readonly partialGain: GainNode;
  private readonly envelope: GainNode;
  private readonly panner: StereoPannerNode;
  private readonly pan: Control;
  private readonly cents: readonly [Control, Control, Control];
  private readonly ratio: number;

  constructor(context: AudioContext, destination: AudioNode, ratio: number) {
    this.carrier = context.createOscillator();
    this.modulator = context.createOscillator();
    this.partial = context.createOscillator();
    this.index = context.createGain();
    this.partialGain = context.createGain();
    this.envelope = context.createGain();
    this.panner = context.createStereoPanner();
    this.ratio = ratio;
    this.index.gain.value = 0;
    this.partialGain.gain.value = 0;
    this.envelope.gain.value = 0;
    this.modulator.connect(this.index).connect(this.carrier.frequency);
    this.carrier.connect(this.envelope);
    this.partial.connect(this.partialGain).connect(this.envelope);
    this.envelope.connect(this.panner).connect(destination);
    this.pan = new Control(this.panner.pan, 0.02);
    this.cents = [
      new Control(this.carrier.detune, 0.01),
      new Control(this.modulator.detune, 0.01),
      new Control(this.partial.detune, 0.01),
    ];
    for (const oscillator of [this.carrier, this.modulator, this.partial]) oscillator.start();
  }

  strike(frequency: number, velocity: number, brilliance: number, sustain: number, t: number): void {
    // A 3ms glide hides the retune of a voice that may still be ringing.
    this.retune(this.carrier.frequency, frequency, t);
    this.retune(this.modulator.frequency, frequency * this.ratio, t);
    this.retune(this.partial.frequency, frequency * 3.003, t);

    // Higher notes get shallower FM, or they turn harsh on phone speakers.
    const depth = frequency * (0.5 + brilliance * 1.9) * clamp(520 / frequency, 0.35, 1);
    const index = this.index.gain;
    index.cancelScheduledValues(t);
    index.setTargetAtTime(depth * velocity, t, 0.003);
    index.setTargetAtTime(depth * 0.12, t + 0.02, 0.22);

    const partial = this.partialGain.gain;
    partial.cancelScheduledValues(t);
    partial.setTargetAtTime(0.16 + brilliance * 0.22, t, 0.003);
    partial.setTargetAtTime(0.02, t + 0.015, 0.16);

    const peak = 0.05 + velocity * 0.15;
    const envelope = this.envelope.gain;
    envelope.cancelScheduledValues(t);
    envelope.setTargetAtTime(peak, t, 0.005);
    envelope.setTargetAtTime(peak * sustain, t + 0.03, 0.42);
  }

  release(t: number, tau: number): void {
    const envelope = this.envelope.gain;
    envelope.cancelScheduledValues(t);
    envelope.setTargetAtTime(0, t, tau);
  }

  steer(pan: number, cents: number, t: number): void {
    this.pan.set(clamp(pan, -0.9, 0.9), t, 0.03);
    for (const control of this.cents) control.set(cents, t, 0.04);
  }

  dispose(): void {
    for (const oscillator of [this.carrier, this.modulator, this.partial]) {
      oscillator.stop();
      oscillator.disconnect();
    }
    this.panner.disconnect();
  }

  private retune(param: AudioParam, frequency: number, t: number): void {
    param.cancelScheduledValues(t);
    param.setTargetAtTime(frequency, t, 0.003);
  }
}

interface Graph {
  context: AudioContext;
  master: GainNode;
  sfx: GainNode;
  voices: CrystalVoice[];
  noise: AudioBuffer;
  analyser: AnalyserNode;
  drone: {
    oscillators: { node: OscillatorNode; semitones: number }[];
    cutoff: Control;
    resonance: Control;
    level: Control;
  };
  reverb: { send: Control; feedback: Control[]; cross: Control; shimmer: Control; comb: AudioParam };
  arc: { level: Control; filter: Control; tremolo: Control };
  sources: AudioScheduledSourceNode[];
}

/** Per-finger musical state; exists even before audio is unlocked. */
interface FingerState {
  present: boolean;
  /** Hysteretic note under the finger, before chord de-duplication. */
  base: number;
  note: number;
  pending: boolean;
  lastStrikeMs: number;
  flicking: boolean;
  voice: number;
}

function createFinger(): FingerState {
  return {
    present: false,
    base: -1,
    note: -1,
    pending: false,
    lastStrikeMs: -Infinity,
    flicking: false,
    voice: 0,
  };
}

/** tanh curve: transparent at low level, cannot exceed full scale. */
function createSoftClipCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * 1.25) / Math.tanh(1.25) * 0.97;
  }
  return curve;
}

function buildGraph(context: AudioContext, scale: ScaleDefinition): Graph {
  const gain = (value: number): GainNode => {
    const node = context.createGain();
    node.gain.value = value;
    return node;
  };
  // Low/high-pass Q is in dB, so -3 is the flat (Butterworth, no peak) response.
  const filter = (type: BiquadFilterType, frequency: number, q = -3, db = 0): BiquadFilterNode => {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.gain.value = db;
    return node;
  };
  const panner = (pan: number): StereoPannerNode => {
    const node = context.createStereoPanner();
    node.pan.value = pan;
    return node;
  };
  const sources: AudioScheduledSourceNode[] = [];
  const oscillator = (type: OscillatorType, frequency: number): OscillatorNode => {
    const node = context.createOscillator();
    node.type = type;
    node.frequency.value = frequency;
    node.start();
    sources.push(node);
    return node;
  };

  // Master: mix -> limiter -> soft clip -> mute -> speakers.
  // The compressor adds ~7dB of makeup gain, so the mix feeds it low.
  const mix = gain(0.5);
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.knee.value = 8;
  limiter.ratio.value = 16;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.22;
  const clipper = context.createWaveShaper();
  clipper.curve = createSoftClipCurve();
  const master = gain(0);
  mix.connect(limiter).connect(clipper).connect(master).connect(context.destination);
  // Tapped before the mute, so visuals keep reacting while muted.
  const analyser = context.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.72;
  analyser.minDecibels = -88;
  analyser.maxDecibels = -18;
  clipper.connect(analyser);

  // Reverb: 4-line feedback delay network with a Householder matrix
  // (I - 1/2 J). That matrix is lossless, so loop gain is exactly `feedback`.
  const reverbIn = gain(0);
  const reverbTone = filter('highpass', 190);
  reverbIn.connect(reverbTone);
  const reverbOut = gain(0.62);
  const cross = gain(0);
  const feedback: Control[] = [];
  const delays = REVERB_TIMES.map((time, i) => {
    const delay = context.createDelay(0.5);
    delay.delayTime.value = time;
    const damping = filter('lowpass', 5200 - i * 500);
    const loop = gain(0);
    const pan = panner(REVERB_PANS[i]);
    reverbTone.connect(delay);
    delay.connect(damping);
    damping.connect(loop).connect(delay);
    damping.connect(cross);
    damping.connect(pan).connect(reverbOut);
    feedback.push(new Control(loop.gain));
    return delay;
  });
  for (const delay of delays) cross.connect(delay);

  // Shimmer: a high-passed comb tuned to the scale's root adds a bright
  // harmonic halo. It sits outside the loop, so it cannot destabilise it.
  const combIn = filter('highpass', 1400);
  const comb = context.createDelay(0.05);
  comb.delayTime.value = 1 / midiToHz(scale.root);
  const combLoop = gain(0.58);
  const shelf = filter('highshelf', 3600, 0.7, 7);
  const shimmer = gain(0);
  reverbOut.connect(mix);
  reverbOut.connect(combIn);
  combIn.connect(comb);
  comb.connect(combLoop).connect(comb);
  comb.connect(shelf).connect(shimmer).connect(mix);

  // Crystal voices.
  const voiceBus = gain(1);
  voiceBus.connect(mix);
  voiceBus.connect(reverbIn);
  const voices: CrystalVoice[] = [];
  for (let i = 0; i < FINGERS * VOICES_PER_FINGER; i++) {
    const finger = Math.floor(i / VOICES_PER_FINGER);
    voices.push(new CrystalVoice(context, voiceBus, finger % 2 === 0 ? 2.001 : 3.002));
  }

  // Drone: every partial shares one resonant stereo low-pass.
  const droneFilter = filter('lowpass', 160, 1);
  const droneLevel = gain(0);
  droneFilter.connect(droneLevel);
  droneLevel.connect(mix);
  const droneSend = gain(0.3);
  droneLevel.connect(droneSend).connect(reverbIn);
  const droneHz = midiToHz(scale.drone);
  const droneOscillators = (
    [
      // type, semitones, cents, pan, level
      ['sine', 0, 0, 0, 0.42],
      ['triangle', 12, -7, -0.7, 0.3],
      ['triangle', 12, 7, 0.7, 0.3],
      ['triangle', 19, 3, 0.25, 0.14],
      // Quiet saws supply the overtones that make the filter sweep audible.
      ['sawtooth', 12, -4, 0.5, 0.06],
      ['sawtooth', 19, 5, -0.5, 0.045],
    ] as const
  ).map(([type, semitones, cents, pan, level]) => {
    const node = oscillator(type, droneHz * 2 ** (semitones / 12));
    node.detune.value = cents;
    node.connect(gain(level)).connect(panner(pan)).connect(droneFilter);
    return { node, semitones };
  });
  const drift = oscillator('sine', 0.09);
  const driftDepth = gain(5);
  drift.connect(driftDepth);
  driftDepth.connect(droneOscillators[1].node.detune);

  // Plasma arc: beating saws, band-passed, with a fast electrical tremolo.
  const arcFilter = filter('bandpass', 420, 1.6);
  const arcTremolo = gain(0.7);
  const arcLevel = gain(0);
  for (const frequency of [58, 87.4, 116.9]) {
    oscillator('sawtooth', frequency).connect(gain(0.3)).connect(arcFilter);
  }
  const flutter = oscillator('triangle', 23);
  const flutterDepth = gain(0.25);
  flutter.connect(flutterDepth).connect(arcTremolo.gain);
  arcFilter.connect(arcTremolo).connect(arcLevel).connect(mix);

  const sfx = gain(1.1);
  sfx.connect(mix);
  // Effects reach the reverb on their own send: the main one rests at zero
  // outside the synth world.
  const sfxSend = gain(0.3);
  sfx.connect(sfxSend).connect(reverbTone);

  const noise = context.createBuffer(1, Math.ceil(context.sampleRate * 2), context.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

  return {
    context,
    master,
    sfx,
    voices,
    noise,
    analyser,
    drone: {
      oscillators: droneOscillators,
      cutoff: new Control(droneFilter.frequency, 0.006),
      resonance: new Control(droneFilter.Q, 0.02),
      level: new Control(droneLevel.gain),
    },
    reverb: {
      send: new Control(reverbIn.gain),
      feedback,
      cross: new Control(cross.gain),
      shimmer: new Control(shimmer.gain),
      comb: comb.delayTime,
    },
    arc: {
      level: new Control(arcLevel.gain),
      filter: new Control(arcFilter.frequency, 0.01),
      tremolo: new Control(flutter.frequency, 0.02),
    },
    sources,
  };
}

export class SpatialAudioEngine {
  private graph: Graph | null = null;
  private disposed = false;
  private muted = false;
  private suspended = false;
  private scaleId: SynthScaleId = 'celestial';
  private world: WorldId = 'plasma';

  private readonly fingers = Array.from({ length: FINGERS }, createFinger);
  private lastGlobalStrikeMs = -Infinity;
  private rippleId = 0;
  private playing = false;
  private lastUpdateMs = 0;

  private openness = 0;
  private height = 0.5;
  private bend = 0;
  private drone = 0;
  private arc = 0;
  private activity = 0;

  private oneShots = 0;
  private lastCollideMs = -Infinity;

  private readonly bins = new Uint8Array(64);
  private readonly binEdges = new Uint8Array(SPECTRUM_BINS + 1);
  private readonly snapshot: AudioVisualSnapshot = {
    active: false,
    muted: false,
    scale: 'celestial',
    bassLevel: 0,
    midLevel: 0,
    highLevel: 0,
    filterCutoffNorm: 0,
    shimmerAmount: 0,
    droneIntensity: 0,
    activeNoteIndices: [],
    pitchBend: 0,
    spectrum: new Float32Array(SPECTRUM_BINS),
    newRipples: [],
  };

  constructor() {
    // Gently warped: one FFT bin per bar in the bass, several in the treble.
    for (let i = 0; i <= SPECTRUM_BINS; i++) {
      this.binEdges[i] = Math.max(i, Math.round((i / SPECTRUM_BINS) ** 1.5 * 52));
    }
  }

  /**
   * Call synchronously from a tap / pointerdown handler. Safe to call on every
   * tap; it also revives a context iOS interrupted (calls, Siri, app switches).
   */
  unlockInUserGesture(): void {
    if (this.disposed) return;
    this.suspended = false;
    if (!this.graph) {
      const Context = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
      if (!Context) return;
      try {
        // Without this, iOS 17+ silences Web Audio when the ring switch is off.
        const session = (navigator as AudioSessionNavigator).audioSession;
        if (session) session.type = 'playback';
      } catch {
        // Optional API.
      }
      let context: AudioContext | null = null;
      try {
        context = new Context({ latencyHint: 'interactive' });
        this.graph = buildGraph(context, SCALES[this.scaleId]);
      } catch (error) {
        console.warn('AETHER: audio unavailable.', error);
        context?.close().catch(() => {});
        return;
      }
      this.applyMute();
    }
    const { context } = this.graph;
    if (context.state === 'running') return;
    context.resume().catch(() => {});
    const silence = context.createBufferSource();
    silence.buffer = context.createBuffer(1, 1, context.sampleRate);
    silence.connect(context.destination);
    silence.start(0);
  }

  /**
   * Call once per frame. Ripples and notes are produced even while muted or
   * locked, so visuals stay alive. The returned snapshot is reused.
   */
  update(frame: TrackingFrame): AudioVisualSnapshot {
    const nowMs = frame.timestamp;
    const dt = clamp((nowMs - this.lastUpdateMs) / 1000, 0.001, 0.1);
    this.lastUpdateMs = nowMs;
    const snapshot = this.snapshot;
    snapshot.newRipples.length = 0;
    snapshot.activeNoteIndices.length = 0;
    this.activity = approach(this.activity, 0, dt, 0.5);

    if (this.world === 'synth') {
      // A lone hand of either side plays the crystals and nudges the drone.
      const lead = frame.rightHand ?? frame.leftHand;
      const bass = frame.rightHand ? frame.leftHand : null;
      this.playCrystals(lead, nowMs, dt);
      this.playDrone(lead, bass, dt);
    } else {
      if (this.playing) this.releaseCrystals();
      this.drone = approach(this.drone, 0, dt, 0.35);
      this.bend = approach(this.bend, 0, dt, 0.1);
    }
    this.updateArc(frame, dt);
    this.updateContinuous();
    this.analyse(dt);
    return snapshot;
  }

  getSnapshot(): AudioVisualSnapshot {
    return this.snapshot;
  }

  // ---- Settings and lifecycle ----------------------------------------------

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.snapshot.muted = muted;
    this.applyMute();
  }

  isMuted(): boolean {
    return this.muted;
  }

  setScale(scale: SynthScaleId): void {
    if (scale === this.scaleId) return;
    this.scaleId = scale;
    this.snapshot.scale = scale;
    // Held fingers re-strike in the new scale on the next update.
    for (const finger of this.fingers) finger.base = -1;
    const graph = this.graph;
    if (!graph) return;
    const t = graph.context.currentTime;
    const definition = SCALES[scale];
    for (const { node, semitones } of graph.drone.oscillators) {
      node.frequency.cancelScheduledValues(t);
      node.frequency.setTargetAtTime(midiToHz(definition.drone + semitones), t, 0.18);
    }
    graph.reverb.comb.cancelScheduledValues(t);
    graph.reverb.comb.setTargetAtTime(1 / midiToHz(definition.root), t, 0.05);
  }

  getScale(): SynthScaleId {
    return this.scaleId;
  }

  setWorld(world: WorldId): void {
    if (world === this.world) return;
    this.world = world;
    if (world !== 'synth') this.releaseCrystals();
  }

  suspend(): void {
    this.suspended = true;
    this.releaseCrystals();
    this.graph?.context.suspend().catch(() => {});
  }

  /** After an iOS interruption this may need a tap; see unlockInUserGesture. */
  resume(): void {
    this.suspended = false;
    this.graph?.context.resume().catch(() => {});
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const graph = this.graph;
    this.graph = null;
    if (!graph) return;
    for (const voice of graph.voices) voice.dispose();
    for (const source of graph.sources) {
      source.stop();
      source.disconnect();
    }
    graph.master.disconnect();
    graph.context.close().catch(() => {});
  }

  private applyMute(): void {
    const graph = this.graph;
    if (!graph) return;
    const t = graph.context.currentTime;
    graph.master.gain.cancelScheduledValues(t);
    graph.master.gain.setTargetAtTime(this.muted ? 0 : MASTER_LEVEL, t, 0.025);
  }

  /** The graph when it is actually producing sound, otherwise null. */
  private live(): Graph | null {
    const graph = this.graph;
    return graph && !this.suspended && graph.context.state === 'running' ? graph : null;
  }

  // ---- Instrument ----------------------------------------------------------

  private playCrystals(hand: HandState | null, nowMs: number, dt: number): void {
    if (!hand) {
      if (this.playing) this.releaseCrystals();
      this.bend = approach(this.bend, 0, dt, 0.1);
      return;
    }
    this.playing = true;
    this.bend = approach(this.bend, hand.pinchStrength ** 1.4, dt, 0.05);
    const graph = this.live();
    const t = graph?.context.currentTime ?? 0;
    const cents = this.bend * MAX_CENTS;

    for (let i = 0; i < FINGERS; i++) {
      const finger = this.fingers[i];
      const tip = hand.fingertips[i];
      const position = clamp((tip.y - Y_LOW) / (Y_HIGH - Y_LOW), 0, 1) * (NOTE_COUNT - 1);
      if (!finger.present) {
        finger.present = true;
        finger.base = -1;
        // Stagger the entrance into an upward arpeggio.
        finger.lastStrikeMs = nowMs - FINGER_COOLDOWN_MS + i * 55;
      }
      if (finger.base < 0 || Math.abs(position - finger.base) > NOTE_HYSTERESIS) {
        finger.base = Math.round(position);
        finger.pending = true;
      }

      // Re-articulate on a flick of this finger relative to the whole hand.
      const v = hand.fingertipVelocities[i];
      const flick = Math.hypot(v.x - hand.palmVelocity.x, v.y - hand.palmVelocity.y);
      if (flick > FLICK_SPEED && !finger.flicking) {
        finger.flicking = true;
        finger.pending = true;
      } else if (flick < FLICK_SPEED * 0.55) {
        finger.flicking = false;
      }

      const sinceStrike = nowMs - finger.lastStrikeMs;
      const idle = !finger.pending && sinceStrike > IDLE_PULSE_MS + i * 230;
      const ready =
        sinceStrike >= FINGER_COOLDOWN_MS && nowMs - this.lastGlobalStrikeMs >= STRIKE_SPACING_MS;
      if (ready && (finger.pending || idle || hand.justTriggeredFist)) {
        finger.pending = false;
        finger.note = this.freeNote(i, finger.base);
        finger.lastStrikeMs = this.lastGlobalStrikeMs = nowMs;
        const speed = Math.hypot(v.x, v.y);
        const intensity = idle ? 0.3 : clamp(0.42 + speed * 0.16, 0.42, 1);
        this.strike(finger, i, tip, intensity, hand, graph, t);
      }
      if (finger.note >= 0) this.snapshot.activeNoteIndices.push(finger.note);
      if (graph) {
        for (let k = 0; k < VOICES_PER_FINGER; k++) {
          graph.voices[i * VOICES_PER_FINGER + k].steer(tip.x * 0.9, cents, t);
        }
      }
    }
  }

  /** Nearest scale note at or above `base` that no other finger is holding. */
  private freeNote(index: number, base: number): number {
    for (let offset = 0; offset < NOTE_COUNT; offset++) {
      const note = (base + offset) % NOTE_COUNT;
      let taken = false;
      for (let i = 0; i < FINGERS; i++) {
        if (i !== index && this.fingers[i].present && this.fingers[i].note === note) taken = true;
      }
      if (!taken) return note;
    }
    return base;
  }

  private strike(
    finger: FingerState,
    index: number,
    tip: Vec3,
    intensity: number,
    hand: HandState,
    graph: Graph | null,
    t: number,
  ): void {
    const frequency = midiToHz(noteMidi(SCALES[this.scaleId], finger.note));
    if (graph) {
      const first = index * VOICES_PER_FINGER;
      graph.voices[first + finger.voice].release(t, 0.35);
      finger.voice = (finger.voice + 1) % VOICES_PER_FINGER;
      const brilliance = clamp(0.25 + this.bend * 0.6 + hand.openness * 0.15, 0, 1);
      graph.voices[first + finger.voice].strike(frequency, intensity, brilliance, 0.16, t);
    }
    this.activity = Math.min(1, this.activity + intensity * 0.35);
    const ripple: AcousticRippleEvent = {
      id: ++this.rippleId,
      x: tip.x,
      y: tip.y,
      z: tip.z,
      frequency: frequency * 2 ** ((this.bend * MAX_CENTS) / 1200),
      noteIndex: finger.note,
      intensity,
      hue: 0.51 + finger.note * 0.019, // Matches the stage's string colours.
      timestamp: this.lastUpdateMs,
    };
    this.snapshot.newRipples.push(ripple);
  }

  private releaseCrystals(): void {
    this.playing = false;
    for (const finger of this.fingers) {
      finger.present = finger.pending = finger.flicking = false;
      finger.base = finger.note = -1;
    }
    const graph = this.graph;
    if (!graph) return;
    for (const voice of graph.voices) voice.release(graph.context.currentTime, 0.45);
  }

  private playDrone(lead: HandState | null, bass: HandState | null, dt: number): void {
    let level = 0;
    let openness = this.openness;
    let height = this.height;
    if (bass) {
      level = 1;
      openness = bass.openness;
      height = clamp((bass.palmCenter.y + 1) / 2, 0, 1);
    } else if (lead) {
      level = 0.5;
      openness = 0.15 + lead.openness * 0.3;
      height = clamp((lead.palmCenter.x + 1) / 2, 0, 1) * 0.6;
    }
    this.openness = approach(this.openness, openness, dt, 0.09);
    this.height = approach(this.height, height, dt, 0.09);
    this.drone = approach(this.drone, level, dt, level > this.drone ? 0.25 : 0.7);
  }

  private updateArc(frame: TrackingFrame, dt: number): void {
    const goal =
      this.world === 'plasma' && frame.isTwoHandArcActive
        ? clamp(1.15 - frame.twoHandDistance * 0.35, 0.35, 1)
        : 0;
    this.arc = approach(this.arc, goal, dt, goal > this.arc ? 0.06 : 0.14);
    const graph = this.live();
    if (!graph) return;
    const t = graph.context.currentTime;
    graph.arc.level.set(this.arc < 0.004 ? 0 : this.arc * 0.2, t, 0.03);
    if (this.arc < 0.004) return;
    const speed = clamp(Math.abs(frame.twoHandDeltaDistance) / dt, 0, 4);
    graph.arc.filter.set(300 + this.arc * 520 + speed * 160, t, 0.05);
    graph.arc.tremolo.set(17 + this.arc * 16 + speed * 3, t, 0.05);
  }

  /** Pushes smoothed control state to the audio thread and the snapshot. */
  private updateContinuous(): void {
    const cutoffNorm = clamp(this.openness * 0.62 + this.height * 0.38, 0, 1);
    const audible = this.world === 'synth' ? 1 : 0;
    const shimmer = audible * clamp(0.18 + this.openness * 0.52 + this.height * 0.3, 0, 1);
    const snapshot = this.snapshot;
    snapshot.filterCutoffNorm = cutoffNorm;
    snapshot.shimmerAmount = shimmer;
    snapshot.droneIntensity = this.drone;
    snapshot.pitchBend = this.bend;

    const graph = this.live();
    if (!graph) return;
    const t = graph.context.currentTime;
    graph.drone.cutoff.set(160 * (5800 / 160) ** cutoffNorm, t, 0.05);
    graph.drone.resonance.set(1 + 10 * Math.sin(Math.PI * clamp(this.openness, 0, 1)) ** 2, t, 0.06);
    graph.drone.level.set(this.drone < 0.003 ? 0 : this.drone * 0.3, t, 0.05);
    graph.reverb.send.set(audible * (0.3 + shimmer * 0.25), t, 0.12);
    graph.reverb.shimmer.set(shimmer * 0.3, t, 0.12);
    const feedback = Math.min(MAX_FEEDBACK, 0.5 + shimmer * 0.2);
    for (const control of graph.reverb.feedback) control.set(feedback, t, 0.2);
    graph.reverb.cross.set(-0.5 * feedback, t, 0.2);
  }

  private analyse(dt: number): void {
    const snapshot = this.snapshot;
    const spectrum = snapshot.spectrum;
    const graph = this.live();
    snapshot.active = graph !== null;
    if (!graph) {
      // No audio to measure: derive gentle levels from what would be playing.
      snapshot.bassLevel = approach(snapshot.bassLevel, this.drone * 0.5 + this.arc * 0.3, dt, 0.1);
      snapshot.midLevel = approach(snapshot.midLevel, this.activity * 0.6, dt, 0.08);
      snapshot.highLevel = approach(snapshot.highLevel, this.activity * 0.45, dt, 0.06);
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const band =
          i < 5 ? snapshot.bassLevel : i < 16 ? snapshot.midLevel : snapshot.highLevel;
        const wobble = 0.72 + 0.28 * Math.sin(this.lastUpdateMs * 0.006 + i * 1.7);
        spectrum[i] = approach(spectrum[i], band * wobble, dt, 0.08);
      }
      return;
    }
    graph.analyser.getByteFrequencyData(this.bins);
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const from = this.binEdges[i];
      const to = Math.max(from + 1, this.binEdges[i + 1]);
      let peak = 0;
      for (let k = from; k < to; k++) peak = Math.max(peak, this.bins[k]);
      spectrum[i] = peak / 255;
    }
    snapshot.bassLevel = this.average(0, 2);
    snapshot.midLevel = this.average(2, 10);
    snapshot.highLevel = this.average(10, 30);
  }

  private average(from: number, to: number): number {
    let sum = 0;
    for (let i = from; i < to; i++) sum += this.bins[i];
    return sum / ((to - from) * 255);
  }

  // ---- One-shot effects ----------------------------------------------------

  /** Graph to play an effect on, or null if muted, locked or saturated. */
  private effects(voices = 1): Graph | null {
    if (this.muted || this.oneShots + voices > MAX_ONE_SHOTS) return null;
    return this.live();
  }

  /** Routes a source through its envelope and frees the nodes when it ends. */
  private launch(
    graph: Graph,
    source: AudioScheduledSourceNode,
    envelope: GainNode,
    pan: number,
    start: number,
    stop: number,
    extra?: AudioScheduledSourceNode,
  ): void {
    const panner = graph.context.createStereoPanner();
    panner.pan.value = clamp(pan, -0.9, 0.9);
    envelope.connect(panner).connect(graph.sfx);
    this.oneShots++;
    source.onended = () => {
      source.onended = null; // Chromium occasionally fires `ended` twice.
      this.oneShots--;
      source.disconnect();
      extra?.disconnect();
      panner.disconnect();
    };
    source.start(start);
    source.stop(stop);
    extra?.start(start);
    extra?.stop(stop);
  }

  private chime(
    graph: Graph,
    frequency: number,
    level: number,
    decay: number,
    pan: number,
    start: number,
  ): void {
    const { context } = graph;
    const carrier = context.createOscillator();
    const modulator = context.createOscillator();
    const index = context.createGain();
    const envelope = context.createGain();
    carrier.frequency.value = frequency;
    modulator.frequency.value = frequency * 2.756; // Inharmonic, glass-like.
    index.gain.setValueAtTime(frequency * 0.9, start);
    index.gain.exponentialRampToValueAtTime(frequency * 0.02, start + decay * 0.5);
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(level, start + 0.004);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    modulator.connect(index).connect(carrier.frequency);
    carrier.connect(envelope);
    this.launch(graph, carrier, envelope, pan, start, start + decay + 0.02, modulator);
  }

  private sweep(
    graph: Graph,
    type: BiquadFilterType,
    from: number,
    to: number,
    q: number,
    level: number,
    attack: number,
    duration: number,
    pan: number,
    start: number,
  ): void {
    const { context } = graph;
    const source = context.createBufferSource();
    source.buffer = graph.noise;
    source.loop = true;
    const tone = context.createBiquadFilter();
    tone.type = type;
    tone.Q.value = q;
    tone.frequency.setValueAtTime(from, start);
    tone.frequency.exponentialRampToValueAtTime(to, start + duration);
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(level, start + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(tone).connect(envelope);
    this.launch(graph, source, envelope, pan, start, start + duration + 0.02);
  }

  private glide(
    graph: Graph,
    type: OscillatorType,
    from: number,
    to: number,
    level: number,
    duration: number,
    pan: number,
    start: number,
  ): void {
    const { context } = graph;
    const source = context.createOscillator();
    source.type = type;
    source.frequency.setValueAtTime(from, start);
    source.frequency.exponentialRampToValueAtTime(to, start + duration * 0.8);
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(level, start + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(envelope);
    this.launch(graph, source, envelope, pan, start, start + duration + 0.02);
  }

  playSupernova(intensity = 1): void {
    const graph = this.effects(4);
    if (!graph) return;
    const t = graph.context.currentTime;
    const power = clamp(intensity, 0.2, 1.5) / 1.5;
    this.glide(graph, 'sine', 148, 31, 0.3 + power * 0.5, 1.5, 0, t);
    // Phone speakers cannot reproduce the sub, so an octave carries the drop.
    this.glide(graph, 'triangle', 296, 62, 0.12 + power * 0.16, 1.1, 0, t);
    this.sweep(graph, 'lowpass', 5200, 110, 0.9, 0.16 + power * 0.26, 0.015, 1.7, -0.3, t);
    this.sweep(graph, 'bandpass', 700, 5400, 1.4, 0.05 + power * 0.07, 0.35, 1.4, 0.4, t);
  }

  /** `hue` may be 0..1 or degrees; it selects the pitch. */
  playCrystalCollide(impulse: number, hue: number, panX = 0): void {
    const now = performance.now();
    if (now - this.lastCollideMs < 38) return;
    const graph = this.effects(2);
    if (!graph) return;
    this.lastCollideMs = now;
    const turn = Math.abs(hue) > 1 ? hue / 360 : hue;
    const index = Math.floor((turn - Math.floor(turn)) * NOTE_COUNT);
    const frequency = midiToHz(noteMidi(SCALES[this.scaleId], index) + 12);
    const force = clamp(Math.abs(impulse) / 3, 0.08, 1);
    const t = graph.context.currentTime;
    this.chime(graph, frequency, 0.04 + force * 0.17, 0.5 + force * 0.9, panX, t);
    if (force > 0.3) this.chime(graph, frequency * 1.5, 0.05 * force, 0.5, -panX * 0.5, t + 0.018);
  }

  playCrystalExplode(panX = 0): void {
    const graph = this.effects(6);
    if (!graph) return;
    const t = graph.context.currentTime;
    const scale = SCALES[this.scaleId];
    this.sweep(graph, 'highpass', 2200, 7600, 0.8, 0.13, 0.004, 0.55, panX, t);
    for (let i = 0; i < 5; i++) {
      const spread = clamp(panX + (i - 2) * 0.28, -0.9, 0.9);
      const midi = noteMidi(scale, 5 + i) + 12;
      this.chime(graph, midiToHz(midi), 0.085, 1.1 + i * 0.14, spread, t + i * 0.032);
    }
  }

  playTimeFreeze(frozen: boolean): void {
    const graph = this.effects(3);
    if (!graph) return;
    const t = graph.context.currentTime;
    if (frozen) {
      this.glide(graph, 'triangle', 880, 52, 0.26, 1.3, -0.2, t);
      this.glide(graph, 'sine', 1327, 78, 0.12, 1.15, 0.3, t + 0.02);
      this.sweep(graph, 'bandpass', 6200, 240, 2.2, 0.16, 0.02, 1.25, 0, t);
    } else {
      this.glide(graph, 'triangle', 66, 740, 0.2, 0.85, 0.2, t);
      this.glide(graph, 'sine', 99, 1110, 0.1, 0.8, -0.3, t + 0.02);
      this.sweep(graph, 'bandpass', 320, 6800, 1.8, 0.12, 0.25, 0.8, 0, t);
    }
  }
}
