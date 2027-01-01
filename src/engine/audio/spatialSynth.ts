import { HOUSE_PADS, HouseMpk } from './houseMpk';
import type {
  AcousticRippleEvent,
  AudioVisualSnapshot,
  HandState,
  PolytopeId,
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
/** The clipper cannot exceed 0.97, so output is hard-bounded at 0.834. */
const MASTER_LEVEL = 0.86;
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
  mix: GainNode;
  /** Reverb input that bypasses the synth world's own send. */
  space: AudioNode;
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
    mix,
    space: reverbTone,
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

const MPK_REVERB_FEEDBACK = 0.66;

type AmbientWorld = 'portal' | 'blackhole' | 'prism' | 'biolum';

function isAmbient(world: WorldId): world is AmbientWorld {
  return world === 'portal' || world === 'blackhole' || world === 'prism' || world === 'biolum';
}

/** Smoothed, normalised performance of the hands; drives every ambience. */
interface Expression {
  /** 0..1: a hand is present. */
  presence: number;
  /** 0..1: palm speed. */
  motion: number;
  pinch: number;
  /** 0..1: two hands are up, stronger the further apart. */
  rift: number;
  /** 0..1: closeness of the nearest palm to the world's centre. */
  proximity: number;
  /** -1..1: mean palm position. */
  x: number;
  y: number;
}

/** Overall level of each bed, kept well under the one-shots. */
const AMBIENT_LEVEL: Record<AmbientWorld, number> = {
  portal: 0.3,
  blackhole: 0.34,
  prism: 0.26,
  biolum: 0.3,
};

/** Sparse decaying ticks: embers popping rather than steady hiss. */
function createCrackle(context: AudioContext): AudioBuffer {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(rate * 3.1), rate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < 150; i++) {
    const start = Math.floor(Math.random() * (samples.length - rate * 0.03));
    const level = 0.2 + Math.random() ** 3 * 0.8;
    const decay = rate * (0.0006 + Math.random() * 0.0042);
    for (let k = 0; k < decay * 5; k++) {
      samples[start + k] += (Math.random() * 2 - 1) * level * Math.exp(-k / decay);
    }
  }
  for (let i = 0; i < samples.length; i++) samples[i] = clamp(samples[i], -1, 1);
  return buffer;
}

/**
 * Continuous bed for one world. Built when the world is entered and torn down
 * after its fade-out, so idle worlds cost the audio thread nothing.
 */
class Ambience {
  private readonly output: GainNode;
  private readonly send: GainNode;
  private readonly level: Control;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private steer: (e: Expression, t: number) => void = () => {};

  constructor(
    private readonly graph: Graph,
    readonly world: AmbientWorld,
    scale: ScaleDefinition,
  ) {
    const { context } = graph;
    this.output = this.gain(0);
    this.send = this.gain(world === 'portal' ? 0.16 : 0.34);
    this.output.connect(graph.mix);
    this.output.connect(this.send).connect(graph.space);
    this.level = new Control(this.output.gain);
    if (world === 'portal') this.buildPortal(context, scale);
    else if (world === 'blackhole') this.buildBlackHole(scale);
    else if (world === 'prism') this.buildPrism(scale);
    else this.buildBiolum(scale);
  }

  update(e: Expression, t: number): void {
    this.level.set(AMBIENT_LEVEL[this.world], t, 0.5);
    this.steer(e, t);
  }

  /** Fades out, then frees every node. */
  retire(): void {
    const t = this.graph.context.currentTime;
    this.level.set(0, t, 0.22);
    const [first] = this.sources;
    if (first) {
      first.onended = () => {
        first.onended = null;
        this.disconnect();
      };
    }
    for (const source of this.sources) source.stop(t + 1.6);
  }

  /** Immediate teardown, for when the whole context is closing. */
  dispose(): void {
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
    }
    this.disconnect();
  }

  private disconnect(): void {
    for (const source of this.sources) source.disconnect();
    this.output.disconnect();
    this.send.disconnect();
  }

  // Patch helpers ------------------------------------------------------------

  private gain(value: number): GainNode {
    const node = this.graph.context.createGain();
    node.gain.value = value;
    return node;
  }

  private filter(type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
    const node = this.graph.context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  }

  private pan(value: number): StereoPannerNode {
    const node = this.graph.context.createStereoPanner();
    node.pan.value = value;
    return node;
  }

  private tone(type: OscillatorType, frequency: number, cents = 0): OscillatorNode {
    const node = this.graph.context.createOscillator();
    node.type = type;
    node.frequency.value = frequency;
    node.detune.value = cents;
    node.start();
    this.sources.push(node);
    return node;
  }

  private loop(buffer: AudioBuffer, rate = 1): AudioBufferSourceNode {
    const node = this.graph.context.createBufferSource();
    node.buffer = buffer;
    node.loop = true;
    node.playbackRate.value = rate;
    node.start(0, Math.random() * buffer.duration);
    this.sources.push(node);
    return node;
  }

  /** Slow modulation of any parameter, as `param ± depth`. */
  private wobble(param: AudioParam, rate: number, depth: number): void {
    this.tone('sine', rate).connect(this.gain(depth)).connect(param);
  }

  // Worlds -------------------------------------------------------------------

  /** Sling-ring embers over a warm, rotating mandala drone. */
  private buildPortal(context: AudioContext, scale: ScaleDefinition): void {
    const root = midiToHz(scale.drone);
    const body = this.filter('lowpass', 420, 0);
    const bodyLevel = this.gain(0.5);
    for (const [ratio, cents, level, pan, rate] of [
      [1, 0, 0.34, 0, 0.11],
      [2, -5, 0.26, -0.6, 0.17],
      [2, 6, 0.26, 0.6, 0.13],
      [3, 2, 0.15, 0.35, 0.23],
      [4, -3, 0.1, -0.35, 0.31],
      [6, 4, 0.06, 0.1, 0.43],
    ] as const) {
      const voice = this.gain(level);
      // Each harmonic turns at its own rate, like counter-rotating rings.
      this.wobble(voice.gain, rate, level * 0.45);
      this.tone('triangle', root * ratio, cents).connect(voice).connect(this.pan(pan)).connect(body);
    }
    body.connect(bodyLevel).connect(this.output);

    const crackle = createCrackle(context);
    const sizzleTone = this.filter('bandpass', 2600, 0.6);
    const sizzle = this.gain(0);
    this.loop(crackle).connect(this.pan(-0.55)).connect(sizzleTone);
    this.loop(crackle, 1.37).connect(this.pan(0.55)).connect(sizzleTone);
    sizzleTone.connect(sizzle).connect(this.output);

    const fireTone = this.filter('bandpass', 900, 0.5);
    const fire = this.gain(0);
    this.loop(this.graph.noise).connect(fireTone).connect(fire).connect(this.output);

    // The rift between two portals sings a beating open fifth.
    const rift = this.gain(0);
    this.tone('sine', root * 6, -6).connect(this.gain(0.5)).connect(this.pan(-0.7)).connect(rift);
    this.tone('sine', root * 6, 7).connect(this.gain(0.5)).connect(this.pan(0.7)).connect(rift);
    rift.connect(this.output);

    const cutoff = new Control(body.frequency, 0.01);
    const drone = new Control(bodyLevel.gain);
    const ember = new Control(sizzle.gain);
    const emberTone = new Control(sizzleTone.frequency, 0.01);
    const flame = new Control(fire.gain);
    const flameTone = new Control(fireTone.frequency, 0.01);
    const bridge = new Control(rift.gain);
    this.steer = (e, t) => {
      const drive = clamp(e.motion + e.rift * 0.45, 0, 1);
      cutoff.set(380 + 900 * e.presence * 0.4 + 1500 * drive, t, 0.08);
      drone.set(0.48 + 0.3 * e.presence + 0.2 * drive, t, 0.15);
      ember.set(0.22 + 0.35 * e.presence + 1.1 * drive, t, 0.05);
      emberTone.set(2200 + 2600 * drive, t, 0.06);
      flame.set(0.015 + 0.2 * drive * drive, t, 0.06);
      flameTone.set(700 + 2100 * e.motion, t, 0.06);
      bridge.set(0.17 * e.rift, t, 0.15);
    };
  }

  /** Cathedral organ at the edge of a horizon: pipes, swell box and air. */
  private buildBlackHole(scale: ScaleDefinition): void {
    const root = midiToHz(scale.drone);
    const box = this.filter('lowpass', 260, 0);
    const swell = this.gain(0.6);
    // Semitones above the drone; a suspended, unresolved voicing.
    for (const [semitones, level, pan, rate] of [
      [-12, 0.34, 0, 0.05],
      [0, 0.3, -0.15, 0.07],
      [7, 0.2, 0.3, 0.06],
      [12, 0.19, -0.45, 0.083],
      [14, 0.1, 0.55, 0.057],
      [19, 0.12, -0.6, 0.071],
      [24, 0.08, 0.5, 0.09],
    ] as const) {
      const pipe = this.gain(level);
      this.wobble(pipe.gain, rate, level * 0.4);
      const hz = root * 2 ** (semitones / 12);
      // A rank of flutes plus a slightly celeste second rank.
      this.tone('sine', hz).connect(pipe);
      this.tone('triangle', hz, pan * 9 + 3).connect(this.gain(0.42)).connect(pipe);
      pipe.connect(this.pan(pan)).connect(box);
    }
    box.connect(swell).connect(this.output);

    const halo = this.gain(0);
    for (const [semitones, cents, pan] of [
      [31, -4, -0.8],
      [36, 5, 0.8],
      [38, 2, 0.2],
    ] as const) {
      const voice = this.gain(0.3);
      this.wobble(voice.gain, 0.16 + Math.abs(pan) * 0.1, 0.2);
      this.tone('sine', root * 2 ** (semitones / 12), cents)
        .connect(voice)
        .connect(this.pan(pan))
        .connect(halo);
    }
    halo.connect(this.output);

    const airTone = this.filter('bandpass', 320, 0.8);
    const air = this.gain(0);
    this.loop(this.graph.noise, 0.5).connect(airTone).connect(air).connect(this.output);

    const warmth = new Control(box.frequency, 0.01);
    const level = new Control(swell.gain);
    const shimmer = new Control(halo.gain);
    const wind = new Control(air.gain);
    const windTone = new Control(airTone.frequency, 0.01);
    this.steer = (e, t) => {
      const mass = clamp(e.proximity * 0.6 + e.pinch * 0.45 + e.rift * 0.3, 0, 1);
      warmth.set(250 * (2400 / 250) ** mass, t, 0.18);
      level.set(0.55 + 0.4 * mass, t, 0.2);
      shimmer.set(0.03 + 0.24 * mass, t, 0.25);
      wind.set(0.02 + 0.12 * e.motion + 0.05 * mass, t, 0.12);
      windTone.set(260 + 900 * e.motion, t, 0.12);
    };
  }

  /** Bowed glass: five scale tones with inharmonic partials, bent by hands. */
  private buildPrism(scale: ScaleDefinition): void {
    const tilt = this.filter('lowpass', 2400, 0);
    const body = this.gain(0.6);
    const sheen = this.gain(0.1);
    const detunes: Control[] = [];
    const ratios = [1, 1, 2, 2, 2];
    scale.intervals.forEach((interval, i) => {
      const hz = midiToHz(scale.root + interval) * ratios[i];
      const side = (i % 2 === 0 ? -1 : 1) * (0.2 + i * 0.15);
      const voice = this.gain(0.15);
      this.wobble(voice.gain, 0.09 + i * 0.037, 0.11);
      const glass = this.tone('sine', hz);
      const rim = this.tone('sine', hz * 2.756);
      const pan = this.pan(side);
      glass.connect(voice);
      rim.connect(this.gain(0.1)).connect(voice);
      voice.connect(pan);
      pan.connect(tilt);
      pan.connect(sheen);
      detunes.push(new Control(glass.detune, 0.01), new Control(rim.detune, 0.01));
    });
    this.tone('triangle', midiToHz(scale.root - 12)).connect(this.gain(0.16)).connect(tilt);
    tilt.connect(body).connect(this.output);
    // High, moving band over the same voices: light sliding along an edge.
    const edge = this.filter('bandpass', 3400, 4);
    sheen.connect(edge).connect(this.output);

    const tone = new Control(tilt.frequency, 0.01);
    const level = new Control(body.gain);
    const edgeLevel = new Control(sheen.gain);
    const edgeTone = new Control(edge.frequency, 0.01);
    this.steer = (e, t) => {
      for (let i = 0; i < detunes.length; i++) {
        // Neighbours bend by different amounts, so movement opens the chord.
        const spread = 0.6 + (i >> 1) * 0.2;
        const cents = e.presence * (e.x * 26 + e.y * 14) * spread + e.motion * 16 * (i & 2 ? -1 : 1);
        detunes[i].set(cents, t, 0.09);
      }
      tone.set(1500 + 2600 * e.presence * (0.4 + 0.6 * e.motion) + 900 * e.pinch, t, 0.12);
      level.set(0.5 + 0.25 * e.presence + 0.2 * e.motion, t, 0.15);
      edgeLevel.set(0.25 + 1.1 * e.motion + 0.5 * e.pinch + 0.3 * e.rift, t, 0.1);
      edgeTone.set(2600 + 1500 * (e.y + 1) * 0.5 + 1300 * e.motion, t, 0.12);
    };
  }

  /** Deep water: a filtered chord that breathes, bubbles and distant sparkle. */
  private buildBiolum(scale: ScaleDefinition): void {
    const water = this.filter('lowpass', 620, 2);
    this.wobble(water.frequency, 0.12, 190);
    this.wobble(water.frequency, 0.31, 70);
    const body = this.gain(0.6);
    for (const [semitones, cents, level, pan] of [
      [0, 0, 0.26, 0],
      [12, -8, 0.24, -0.6],
      [12, 8, 0.24, 0.6],
      [12 + scale.intervals[2], 3, 0.15, 0.4],
      [12 + scale.intervals[3], -4, 0.17, -0.3],
      [24 + scale.intervals[1], 5, 0.09, 0.15],
    ] as const) {
      this.tone('triangle', midiToHz(scale.drone + semitones), cents)
        .connect(this.gain(level))
        .connect(this.pan(pan))
        .connect(water);
    }
    water.connect(body).connect(this.output);

    const currentTone = this.filter('bandpass', 380, 0.9);
    this.wobble(currentTone.frequency, 0.19, 120);
    const current = this.gain(0);
    this.loop(this.graph.noise, 0.7).connect(currentTone).connect(current).connect(this.output);

    const sparkle = this.gain(0);
    for (let i = 0; i < 4; i++) {
      const voice = this.gain(0);
      // Product of two slow cycles: each tone surfaces only now and then.
      const swell = this.gain(0.16);
      this.wobble(swell.gain, 0.21 + i * 0.07, 0.16);
      this.wobble(voice.gain, 0.13 + i * 0.045, 1);
      const bell = this.tone('sine', midiToHz(scale.root + 24 + scale.intervals[(i * 2) % 5]));
      this.wobble(bell.detune, 4.1 + i * 0.6, 9);
      bell.connect(voice).connect(swell).connect(this.pan((i - 1.5) * 0.5)).connect(sparkle);
    }
    sparkle.connect(this.output);

    const depth = new Control(water.frequency, 0.01);
    const level = new Control(body.gain);
    const flow = new Control(current.gain);
    const flowTone = new Control(currentTone.frequency, 0.01);
    const glitter = new Control(sparkle.gain);
    this.steer = (e, t) => {
      const swell = clamp(e.presence * 0.3 + e.motion * 0.75 + e.pinch * 0.3, 0, 1);
      depth.set(560 + 1100 * swell, t, 0.2);
      level.set(0.5 + 0.38 * swell, t, 0.22);
      flow.set(0.05 + 0.34 * e.motion, t, 0.12);
      flowTone.set(340 + 620 * e.motion, t, 0.12);
      glitter.set(0.35 + 0.75 * swell + 0.3 * e.rift, t, 0.18);
    };
  }
}

export class SpatialAudioEngine {
  private graph: Graph | null = null;
  private disposed = false;
  private muted = false;
  private suspended = false;
  private scaleId: SynthScaleId = 'celestial';
  private world: WorldId = 'plasma';

  /** The MPK world's instrument; it shares this graph's limiter and reverb. */
  readonly house = new HouseMpk(() => {
    const graph = this.graph;
    return graph && { context: graph.context, output: graph.mix, space: graph.space, noise: graph.noise };
  });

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

  private ambience: Ambience | null = null;
  private readonly expression: Expression = {
    presence: 0,
    motion: 0,
    pinch: 0,
    rift: 0,
    proximity: 0,
    x: 0,
    y: 0,
  };

  private oneShots = 0;
  private lastCollideMs = -Infinity;
  private readonly lastPortalMs = { open: -Infinity, implode: -Infinity, rift: -Infinity };
  private lastSonarMs = -Infinity;
  /** Envelope of a sounding gravitational-wave chirp, so impact can cut it. */
  private chirpEnvelope: GainNode | null = null;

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
    this.house.drain((hit) => {
      const pad = hit.kind === 'pad';
      const column = pad ? (hit.id % 4) / 3 : ((hit.id + 3) % 13) / 12;
      snapshot.newRipples.push({
        id: ++this.rippleId,
        x: (column * 2 - 1) * 0.8,
        y: pad ? 0.5 + (hit.id % 8 < 4 ? 0.2 : 0) : 0.78,
        z: 0,
        frequency: pad ? 120 : midiToHz(hit.id),
        noteIndex: pad ? hit.id : 100,
        intensity: hit.velocity,
        hue: pad ? HOUSE_PADS[hit.id].hue / 360 : 0.5 + column * 0.35,
        timestamp: nowMs,
      });
    });
    this.updateArc(frame, dt);
    this.updateAmbience(frame, dt);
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
    if (world !== 'mpk') this.house.halt();
  }

  suspend(): void {
    this.suspended = true;
    this.releaseCrystals();
    this.house.halt();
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
    this.house.halt();
    const graph = this.graph;
    this.graph = null;
    if (!graph) return;
    this.ambience?.dispose();
    this.ambience = null;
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

  /** Follows the hands and keeps exactly one world's bed alive. */
  private updateAmbience(frame: TrackingFrame, dt: number): void {
    const e = this.expression;
    let count = 0;
    let speed = 0;
    let pinch = 0;
    let proximity = 0;
    let x = 0;
    let y = 0;
    for (let i = 0; i < frame.hands.length; i++) {
      const hand = frame.hands[i];
      if (!hand.active) continue;
      const palm = hand.palmCenter;
      count++;
      speed = Math.max(speed, hand.palmSpeed);
      pinch = Math.max(pinch, hand.pinchStrength);
      proximity = Math.max(proximity, 1 - Math.hypot(palm.x * 0.7, palm.y) / 1.15);
      x += palm.x;
      y += palm.y;
    }
    const rift = count > 1 ? clamp(0.35 + frame.twoHandDistance * 0.5, 0, 1) : 0;
    e.presence = approach(e.presence, count > 0 ? 1 : 0, dt, count > 0 ? 0.18 : 0.6);
    const motion = clamp(speed / 2.6, 0, 1);
    e.motion = approach(e.motion, motion, dt, motion > e.motion ? 0.06 : 0.38);
    e.pinch = approach(e.pinch, pinch, dt, 0.14);
    e.rift = approach(e.rift, rift, dt, 0.2);
    e.proximity = approach(e.proximity, clamp(proximity, 0, 1), dt, 0.2);
    if (count > 0) {
      e.x = approach(e.x, clamp(x / count, -1, 1), dt, 0.1);
      e.y = approach(e.y, clamp(y / count, -1, 1), dt, 0.1);
    }

    const graph = this.live();
    if (!graph) return;
    if (this.ambience && this.ambience.world !== this.world) {
      this.ambience.retire();
      this.ambience = null;
    }
    if (!this.ambience && isAmbient(this.world)) {
      this.ambience = new Ambience(graph, this.world, SCALES[this.scaleId]);
    }
    this.ambience?.update(e, graph.context.currentTime);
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
    const feedback =
      this.world === 'mpk' ? MPK_REVERB_FEEDBACK : Math.min(MAX_FEEDBACK, 0.5 + shimmer * 0.2);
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
      const bed = isAmbient(this.world) ? 0.12 + this.expression.motion * 0.4 : 0;
      const bass = this.drone * 0.5 + this.arc * 0.3 + bed;
      snapshot.bassLevel = approach(snapshot.bassLevel, bass, dt, 0.1);
      snapshot.midLevel = approach(snapshot.midLevel, this.activity * 0.6 + bed * 0.7, dt, 0.08);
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

  /** Blazing ring ignition, twin-gate rift, or a reversed collapse. */
  playPortalEvent(kind: 'open' | 'implode' | 'rift', panX = 0, intensity = 1): void {
    const now = performance.now();
    if (now - this.lastPortalMs[kind] < 180) return;
    const graph = this.effects(6);
    if (!graph) return;
    this.lastPortalMs[kind] = now;
    const t = graph.context.currentTime;
    const power = clamp(intensity, 0.2, 1.5) / 1.5;
    const scale = SCALES[this.scaleId];
    if (kind === 'open') {
      // Two whooshes cross the stereo field while the ring catches fire.
      this.sweep(graph, 'bandpass', 420, 4800, 1.1, 0.12 + power * 0.2, 0.16, 0.75, panX - 0.5, t);
      this.sweep(graph, 'highpass', 6800, 2600, 0.7, 0.04 + power * 0.08, 0.05, 0.9, panX + 0.5, t);
      this.glide(graph, 'triangle', 58, 174, 0.08 + power * 0.14, 0.7, panX, t);
      for (let i = 0; i < 3; i++) {
        const hz = midiToHz(noteMidi(scale, i * 2));
        this.chime(graph, hz, 0.06 + power * 0.06, 1.7, panX + (i - 1) * 0.45, t + 0.14 + i * 0.07);
      }
    } else if (kind === 'rift') {
      this.sweep(graph, 'bandpass', 900, 3400, 5, 0.1 + power * 0.18, 0.25, 1.1, panX - 0.6, t);
      this.sweep(graph, 'bandpass', 3400, 900, 5, 0.1 + power * 0.18, 0.25, 1.1, panX + 0.6, t);
      const hz = midiToHz(scale.drone + 12);
      this.glide(graph, 'triangle', hz, hz * 1.5, 0.1 + power * 0.12, 1.2, panX - 0.3, t);
      this.glide(graph, 'sine', hz * 2, hz * 3, 0.06 + power * 0.08, 1.3, panX + 0.3, t + 0.03);
      this.chime(graph, hz * 6, 0.05 + power * 0.05, 1.5, panX, t + 0.1);
    } else {
      // Everything is sucked backwards into silence, then the door slams.
      const slam = t + 0.46;
      this.sweep(graph, 'bandpass', 300, 5200, 1.3, 0.14 + power * 0.22, 0.44, 0.5, panX, t);
      this.glide(graph, 'triangle', 110, 660, 0.05 + power * 0.07, 0.5, panX, t);
      this.glide(graph, 'sine', 170, 34, 0.24 + power * 0.36, 1, panX, slam);
      this.glide(graph, 'triangle', 320, 66, 0.08 + power * 0.12, 0.6, panX, slam);
      this.sweep(graph, 'lowpass', 3600, 120, 0.8, 0.12 + power * 0.2, 0.008, 0.9, panX, slam);
      this.chime(graph, midiToHz(scale.root - 12), 0.05 + power * 0.06, 1.8, panX, slam + 0.02);
    }
  }

  /** LIGO-style inspiral, or the collision that ends it. */
  playGravityMerger(phase: 'chirp' | 'impact', panX = 0, intensity = 1): void {
    const power = clamp(intensity, 0.2, 1.5) / 1.5;
    if (phase === 'chirp') {
      if (this.chirpEnvelope) return;
      const graph = this.effects(2);
      if (graph) this.inspiral(graph, panX, power);
      return;
    }
    const live = this.live();
    if (live && this.chirpEnvelope) {
      // Coalescence ends the wave, however early the horizons touched.
      const now = live.context.currentTime;
      const level = this.chirpEnvelope.gain;
      level.cancelScheduledValues(now);
      level.setTargetAtTime(0, now, 0.018);
      this.chirpEnvelope = null;
    }
    const graph = this.effects(6);
    if (!graph) return;
    const t = graph.context.currentTime;
    this.glide(graph, 'sine', 128, 27, 0.34 + power * 0.42, 2.2, panX, t);
    // An octave up carries the drop on phone speakers.
    this.glide(graph, 'triangle', 256, 54, 0.14 + power * 0.18, 1.6, panX * 0.5, t);
    this.sweep(graph, 'lowpass', 2400, 70, 0.9, 0.18 + power * 0.28, 0.012, 2.1, -0.4, t);
    this.sweep(graph, 'bandpass', 240, 2100, 1.2, 0.05 + power * 0.08, 0.5, 2, 0.4, t + 0.05);
    // Ringdown: the merged horizon settles in a fading, sinking tone.
    this.glide(graph, 'sine', 392, 311, 0.07 + power * 0.09, 1.5, panX, t + 0.02);
    this.chime(graph, midiToHz(SCALES[this.scaleId].root - 12), 0.06, 2.4, -panX, t + 0.12);
  }

  /** f(t) ~ (tc - t)^(-3/8), with amplitude following f^(2/3). */
  private inspiral(graph: Graph, panX: number, power: number): void {
    const { context } = graph;
    const duration = 2.55;
    const steps = 160;
    const frequency = new Float32Array(steps);
    const octave = new Float32Array(steps);
    const level = new Float32Array(steps);
    const peak = 0.1 + power * 0.2;
    for (let i = 0; i < steps; i++) {
      const left = 1 - (i / (steps - 1)) * 0.9985;
      const rise = left ** (-3 / 8);
      frequency[i] = 46 * rise;
      octave[i] = 92 * rise;
      const fade = clamp((steps - 1 - i) / 4, 0, 1) * clamp(i / 12, 0, 1);
      level[i] = peak * clamp((rise / 11.4) ** (2 / 3) * 1.25, 0, 1) * fade;
    }
    const t = context.currentTime;
    const source = context.createOscillator();
    const overtone = context.createOscillator();
    overtone.type = 'triangle';
    const mixLevel = context.createGain();
    mixLevel.gain.value = 0.55;
    source.frequency.setValueCurveAtTime(frequency, t, duration);
    overtone.frequency.setValueCurveAtTime(octave, t, duration);
    // Shaped by a separate gain, so the outer envelope is free to be cut.
    const shape = context.createGain();
    shape.gain.value = 0;
    shape.gain.setValueCurveAtTime(level, t, duration);
    const envelope = context.createGain();
    source.connect(shape);
    overtone.connect(mixLevel).connect(shape);
    shape.connect(envelope);
    this.chirpEnvelope = envelope;
    this.launch(graph, source, envelope, panX, t, t + duration + 0.02, overtone);
    const finished = source.onended;
    source.onended = (event) => {
      if (this.chirpEnvelope === envelope) this.chirpEnvelope = null;
      finished?.call(source, event);
    };
  }

  /** Each polytope has its own voicing, rolled through the stereo field. */
  playPolytopeMorph(polytope: PolytopeId): void {
    const graph = this.effects(8);
    if (!graph) return;
    const t = graph.context.currentTime;
    const scale = SCALES[this.scaleId];
    const notes =
      polytope === 'tesseract'
        ? [0, 2, 3, 5, 7, 8]
        : polytope === 'cell24'
          ? [1, 3, 5, 6, 8, 10]
          : [10, 8, 7, 5, 9, 12];
    const step = polytope === 'hyperstar' ? 0.048 : 0.062;
    notes.forEach((note, i) => {
      const hz = midiToHz(noteMidi(scale, note) + 12);
      this.chime(graph, hz, 0.1 - i * 0.007, 1.2 + i * 0.16, (i % 2 ? 1 : -1) * (0.2 + i * 0.12), t + i * step);
    });
    this.sweep(graph, 'bandpass', 1800, 8200, 3, 0.09, 0.22, 0.85, -0.3, t);
    const root = midiToHz(scale.root - 12);
    this.glide(graph, 'triangle', root, root * 1.5, 0.11, 1, 0, t);
  }

  /** One deep ping, its returning echoes, and a shimmering tail. */
  playSonarPulse(panX = 0, intensity = 1): void {
    const now = performance.now();
    if (now - this.lastSonarMs < 160) return;
    const graph = this.effects(6);
    if (!graph) return;
    this.lastSonarMs = now;
    const t = graph.context.currentTime;
    const power = clamp(intensity, 0.2, 1.5) / 1.5;
    const ping = midiToHz(noteMidi(SCALES[this.scaleId], 3));
    const level = 0.12 + power * 0.2;
    this.glide(graph, 'sine', ping * 1.012, ping * 0.985, level, 2.6, panX, t);
    this.glide(graph, 'triangle', ping / 4, ping / 8, level * 0.8, 0.9, panX, t);
    this.glide(graph, 'sine', ping, ping * 0.975, level * 0.38, 1.9, -panX - 0.35, t + 0.42);
    this.glide(graph, 'sine', ping * 0.995, ping * 0.97, level * 0.17, 1.6, 0.5 - panX, t + 0.86);
    this.chime(graph, ping * 2, level * 0.22, 2.4, panX + 0.4, t + 0.05);
    this.chime(graph, ping * 3, level * 0.13, 2, panX - 0.4, t + 0.12);
  }
}
