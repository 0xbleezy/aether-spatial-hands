/**
 * House-music groovebox behind the MPK world. Every sound is synthesised, so
 * there are no samples to download. The UI calls it directly for the lowest
 * latency; a look-ahead clock on the audio timeline runs the beat and looper.
 */

export type HouseSoundId = 'piano' | 'organ' | 'stab' | 'bass' | 'vox';
export type HouseKnobId =
  | 'filter'
  | 'cutoff'
  | 'reso'
  | 'release'
  | 'reverb'
  | 'delay'
  | 'pump'
  | 'swing';

export interface HouseBus {
  context: AudioContext;
  output: AudioNode;
  space: AudioNode;
  noise: AudioBuffer;
}

/** Something audible; reported when it is heard, not when it is scheduled. */
export interface HouseHit {
  time: number;
  kind: 'pad' | 'note';
  /** Pad index 0-15, or MIDI note. */
  id: number;
  velocity: number;
}

export const HOUSE_SOUNDS: ReadonlyArray<{ id: HouseSoundId; label: string }> = [
  { id: 'piano', label: 'Piano' },
  { id: 'organ', label: 'Organ' },
  { id: 'stab', label: 'Stab' },
  { id: 'bass', label: 'Bass' },
  { id: 'vox', label: 'Vox' },
];

/** Pads 0-7 are bank A, 8-15 bank B. */
export const HOUSE_PADS: ReadonlyArray<{ label: string; hue: number }> = [
  { label: 'Kick', hue: 350 },
  { label: 'Clap', hue: 24 },
  { label: 'Hat', hue: 48 },
  { label: 'Open', hue: 66 },
  { label: 'Snare', hue: 320 },
  { label: 'Shaker', hue: 160 },
  { label: 'Conga', hue: 188 },
  { label: 'Bell', hue: 212 },
  { label: 'Am9', hue: 262 },
  { label: 'Fmaj7', hue: 280 },
  { label: 'Dm9', hue: 298 },
  { label: 'Em7', hue: 316 },
  { label: 'Hey', hue: 24 },
  { label: 'Riser', hue: 188 },
  { label: 'Crash', hue: 48 },
  { label: 'Laser', hue: 350 },
];

export const HOUSE_CHORDS = [
  { label: 'Single', notes: [0] },
  { label: 'Min 7', notes: [0, 3, 7, 10] },
  { label: 'Min 9', notes: [0, 3, 7, 10, 14] },
  { label: 'Maj 7', notes: [0, 4, 7, 11] },
] as const;

interface Groove {
  label: string;
  bpm: number;
  swing: number;
  /** Pad index -> 16 steps; 1-9 is velocity, '.' is silence. */
  drums: Readonly<Record<number, string>>;
  /** [step of 32, MIDI note, length in steps] */
  bass: ReadonlyArray<readonly [number, number, number]>;
}

export const HOUSE_GROOVES: ReadonlyArray<Groove> = [
  {
    label: 'Classic',
    bpm: 124,
    swing: 0.18,
    drums: {
      0: '9...9...9...9...',
      1: '....8.......8...',
      2: '4.2.4.2.4.2.4.2.',
      3: '..7...7...7...7.',
      5: '3131313131313131',
    },
    bass: [[2, 33, 1], [5, 33, 1], [6, 45, 1], [10, 33, 1], [13, 36, 1], [14, 38, 2], [18, 29, 1], [21, 29, 1], [22, 41, 1], [26, 31, 1], [29, 31, 1], [30, 43, 2]],
  },
  {
    label: 'Deep',
    bpm: 120,
    swing: 0.34,
    drums: {
      0: '9...9...9...9..3',
      1: '....6.......6...',
      2: '..5..2....5..2.3',
      4: '.......3..4.....',
      5: '2141214121412141',
      6: '...5..4....5..3.',
    },
    bass: [[0, 33, 3], [6, 33, 1], [7, 40, 2], [11, 43, 1], [14, 45, 2], [16, 38, 3], [22, 38, 1], [23, 45, 2], [27, 36, 1], [30, 35, 2]],
  },
  {
    label: 'Garage',
    bpm: 130,
    swing: 0.5,
    drums: {
      0: '9.....6...8.....',
      1: '....8.......8...',
      2: '4.6.4.63.46.4.63',
      3: '..6.......6.....',
      4: '.......4.3.....4',
      5: '2121212121212121',
    },
    bass: [[0, 33, 2], [3, 45, 1], [6, 33, 2], [11, 31, 1], [14, 36, 2], [16, 29, 2], [19, 41, 1], [22, 29, 2], [27, 31, 1], [30, 43, 1]],
  },
  {
    label: 'Jackin',
    bpm: 127,
    swing: 0.24,
    drums: {
      0: '9...9...9..49...',
      1: '....8..3....8.3.',
      2: '5353535353535353',
      3: '..6...6...6...6.',
      6: '5..4..5...4.5...',
      7: '..4..4.....4....',
    },
    bass: [[0, 33, 1], [3, 33, 1], [4, 45, 1], [7, 43, 1], [10, 33, 1], [12, 40, 1], [14, 43, 1], [16, 33, 1], [19, 33, 1], [20, 45, 1], [23, 48, 1], [26, 45, 1], [28, 43, 1], [30, 40, 1]],
  },
];

export const HOUSE_KNOBS: ReadonlyArray<{ id: HouseKnobId; label: string; initial: number }> = [
  { id: 'filter', label: 'Filter', initial: 0.5 },
  { id: 'cutoff', label: 'Cutoff', initial: 0.78 },
  { id: 'reso', label: 'Reso', initial: 0.12 },
  { id: 'release', label: 'Release', initial: 0.3 },
  { id: 'reverb', label: 'Reverb', initial: 0.32 },
  { id: 'delay', label: 'Delay', initial: 0.22 },
  { id: 'pump', label: 'Pump', initial: 0.55 },
  { id: 'swing', label: 'Swing', initial: HOUSE_GROOVES[0].swing },
];

export interface HouseState {
  playing: boolean;
  recording: boolean;
  hasLoop: boolean;
  bassline: boolean;
  repeat: boolean;
  bpm: number;
  groove: number;
  sound: HouseSoundId;
  chord: number;
  knobs: Record<HouseKnobId, number>;
}

interface Chain {
  bus: HouseBus;
  drums: GainNode;
  drumSend: GainNode;
  keys: GainNode;
  cutoff: BiquadFilterNode;
  pump: GainNode;
  reverb: GainNode;
  delaySend: GainNode;
  delay: DelayNode;
  low: BiquadFilterNode;
  high: BiquadFilterNode;
  waves: Record<'piano' | 'organ', PeriodicWave>;
}

interface Voice {
  gate: GainNode;
  sources: AudioScheduledSourceNode[];
  ended: boolean;
}

interface LoopEvent {
  step: number;
  kind: 'pad' | 'note';
  notes: readonly number[];
  sound: HouseSoundId;
  velocity: number;
  length: number;
  /** Absolute step it was played live on, so that pass does not double it. */
  born: number;
}

interface Held {
  voices: Voice[];
  pad: number;
  event: LoopEvent | null;
  startPosition: number;
}

const LOOP_STEPS = 32;
const LOOKAHEAD = 0.12;
const TICK_MS = 25;
const MAX_VOICES = 28;
const MAX_LOOP_EVENTS = 160;
const MAX_HOLD = 10;

const clamp = (n: number, min = 0, max = 1): number => Math.min(max, Math.max(min, n));
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

export class HouseMpk {
  /** Called for each hit as it becomes audible. */
  onHit: ((hit: HouseHit) => void) | null = null;
  onState: ((state: HouseState) => void) | null = null;

  private chain: Chain | null = null;
  private state: HouseState = {
    playing: false,
    recording: false,
    hasLoop: false,
    bassline: true,
    repeat: false,
    bpm: HOUSE_GROOVES[0].bpm,
    groove: 0,
    sound: 'piano',
    chord: 2,
    knobs: Object.fromEntries(HOUSE_KNOBS.map((k) => [k.id, k.initial])) as Record<
      HouseKnobId,
      number
    >,
  };
  private filterOverride: number | null = null;
  private readonly held = new Map<string, Held>();
  private voices: Voice[] = [];
  private loop: LoopEvent[] = [];
  private hits: HouseHit[] = [];
  private openHat: GainNode | null = null;

  private timer: number | null = null;
  /** Absolute index and un-swung time of the next step to schedule. */
  private step = 0;
  private stepTime = 0;

  constructor(private readonly getBus: () => HouseBus | null) {}

  getState(): HouseState {
    return { ...this.state, knobs: { ...this.state.knobs } };
  }

  // ---- Performance ---------------------------------------------------------

  /** `key` identifies the finger, hand or keyboard key holding the sound. */
  pressPad(key: string, pad: number, velocity = 1): void {
    this.release(key);
    const chain = this.ready();
    if (!chain) return;
    const now = chain.bus.context.currentTime;
    this.playPad(chain, pad, velocity, now);
    this.held.set(key, {
      voices: [],
      pad,
      event: this.record('pad', [pad], velocity, now),
      startPosition: this.position(now),
    });
    if (this.state.repeat) this.startClock(now);
  }

  pressKey(key: string, midi: number, velocity = 0.9): void {
    this.release(key);
    const chain = this.ready();
    if (!chain) return;
    const now = chain.bus.context.currentTime;
    const notes = this.chordFor(midi);
    this.held.set(key, {
      voices: notes.map((note) => this.note(chain, note, velocity, now, this.state.sound)),
      pad: -1,
      event: this.record('note', notes, velocity, now),
      startPosition: this.position(now),
    });
    // Reported once per key, not once per chord tone.
    this.hit('note', midi, velocity, now);
  }

  release(key: string): void {
    const held = this.held.get(key);
    if (!held) return;
    this.held.delete(key);
    const chain = this.chain;
    if (!chain) return;
    const now = chain.bus.context.currentTime;
    for (const voice of held.voices) this.end(voice, now);
    if (held.event) {
      held.event.length = clamp(Math.round(this.position(now) - held.startPosition), 1, 16);
    }
    this.stopIdleClock();
  }

  releaseAll(): void {
    for (const key of [...this.held.keys()]) this.release(key);
  }

  // ---- Settings ------------------------------------------------------------

  setKnob(id: HouseKnobId, value: number): void {
    this.state.knobs[id] = clamp(value);
    this.applyKnobs();
  }

  /** Temporary DJ-filter position from an open palm; null hands it back. */
  setFilterOverride(value: number | null): void {
    if (value === this.filterOverride) return;
    this.filterOverride = value === null ? null : clamp(value);
    this.applyKnobs();
  }

  setSound(sound: HouseSoundId): void {
    this.patch({ sound });
  }

  setBpm(bpm: number): void {
    this.patch({ bpm: clamp(Math.round(bpm), 90, 150) });
    this.applyKnobs();
  }

  cycleChord(): void {
    this.patch({ chord: (this.state.chord + 1) % HOUSE_CHORDS.length });
  }

  cycleGroove(): void {
    const groove = (this.state.groove + 1) % HOUSE_GROOVES.length;
    const { bpm, swing } = HOUSE_GROOVES[groove];
    this.state.knobs.swing = swing;
    this.patch({ groove, bpm });
    this.applyKnobs();
  }

  toggleBassline(): void {
    this.patch({ bassline: !this.state.bassline });
  }

  toggleRepeat(): void {
    this.patch({ repeat: !this.state.repeat });
    this.stopIdleClock();
  }

  togglePlay(): void {
    if (this.state.playing) this.stop();
    else this.play();
  }

  toggleRecord(): void {
    const recording = !this.state.recording;
    if (recording && !this.state.playing) this.play();
    this.patch({ recording: recording && this.state.playing });
  }

  clearLoop(): void {
    this.loop = [];
    for (const held of this.held.values()) held.event = null;
    this.patch({ hasLoop: false });
  }

  play(): void {
    const chain = this.ready();
    if (!chain) return;
    this.stopClock();
    this.startClock(chain.bus.context.currentTime + 0.04);
    this.patch({ playing: true });
  }

  stop(): void {
    this.stopClock();
    if (this.state.playing || this.state.recording) this.patch({ playing: false, recording: false });
    const chain = this.chain;
    if (!chain) return;
    const now = chain.bus.context.currentTime;
    for (const voice of this.voices) this.end(voice, now);
    this.hits = this.hits.filter((hit) => hit.time <= now);
  }

  /** Leaving the world or backgrounding the page. */
  halt(): void {
    this.releaseAll();
    this.stop();
    this.setFilterOverride(null);
  }

  /** Reports hits that are due. Call once per frame. */
  drain(sink: (hit: HouseHit) => void): void {
    if (!this.chain || this.hits.length === 0) return;
    const now = this.chain.bus.context.currentTime;
    let kept = 0;
    for (const hit of this.hits) {
      if (hit.time > now) {
        this.hits[kept++] = hit;
        continue;
      }
      sink(hit);
      this.onHit?.(hit);
    }
    this.hits.length = kept;
  }

  // ---- Internals -----------------------------------------------------------

  private patch(change: Partial<HouseState>): void {
    Object.assign(this.state, change);
    this.onState?.(this.getState());
  }

  private chordFor(midi: number): number[] {
    const { sound, chord } = this.state;
    // Chords turn to mud in the bass register.
    if (sound === 'bass') return [midi - 24];
    const root = sound === 'organ' ? midi - 12 : midi;
    return HOUSE_CHORDS[chord].notes.map((offset) => root + offset);
  }

  private hit(kind: HouseHit['kind'], id: number, velocity: number, time: number): void {
    if (this.hits.length < 128) this.hits.push({ kind, id, velocity, time });
  }

  private ready(): Chain | null {
    if (this.chain) return this.chain;
    const bus = this.getBus();
    if (!bus) return null;
    const { context } = bus;
    const gain = (value: number): GainNode => {
      const node = context.createGain();
      node.gain.value = value;
      return node;
    };
    const filter = (type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      node.Q.value = q;
      return node;
    };
    // drums ------------------------.
    // keys -> cutoff -> pump -------+-> low-pass -> high-pass -> output
    //                     |-> delay -'
    const low = filter('lowpass', 20000, 1);
    const high = filter('highpass', 10, 1);
    low.connect(high).connect(bus.output);
    const drums = gain(0.8);
    drums.connect(low);
    const drumSend = gain(0.16);
    drumSend.connect(bus.space);
    const keys = gain(0.62);
    const cutoff = filter('lowpass', 8000, 0);
    const pump = gain(1);
    keys.connect(cutoff).connect(pump).connect(low);
    const reverb = gain(0);
    pump.connect(reverb).connect(bus.space);
    const delaySend = gain(0);
    const delay = context.createDelay(1);
    const tone = filter('bandpass', 1500, 0.4);
    const feedback = gain(0.44);
    pump.connect(delaySend).connect(delay);
    delay.connect(tone).connect(feedback).connect(delay);
    tone.connect(low);

    const wave = (partials: number[]): PeriodicWave =>
      context.createPeriodicWave(
        new Float32Array(partials.length + 1),
        Float32Array.from([0, ...partials]),
      );
    this.chain = {
      bus,
      drums,
      drumSend,
      keys,
      cutoff,
      pump,
      reverb,
      delaySend,
      delay,
      low,
      high,
      waves: {
        piano: wave([1, 0.62, 0.42, 0.36, 0.2, 0.17, 0.13, 0.1, 0.06, 0.05, 0.04, 0.03]),
        organ: wave([1, 0.75, 0.42, 0.3, 0, 0.14, 0, 0.1]),
      },
    };
    this.applyKnobs();
    return this.chain;
  }

  private applyKnobs(): void {
    const chain = this.chain;
    if (!chain) return;
    const { knobs, bpm } = this.state;
    const t = chain.bus.context.currentTime;
    const glide = (param: AudioParam, value: number): void => {
      param.cancelScheduledValues(t);
      param.setTargetAtTime(value, t, 0.025);
    };
    // One-knob DJ filter: low-pass to the left, high-pass to the right.
    const position = (this.filterOverride ?? knobs.filter) * 2 - 1;
    const left = clamp((-position - 0.06) / 0.94);
    const right = clamp((position - 0.06) / 0.94);
    glide(chain.low.frequency, 20000 * (140 / 20000) ** left);
    glide(chain.low.Q, 1 + left * 6);
    glide(chain.high.frequency, 10 * (4200 / 10) ** right ** 0.6);
    glide(chain.high.Q, 1 + right * 5);
    glide(chain.cutoff.frequency, 180 * (16000 / 180) ** knobs.cutoff);
    glide(chain.cutoff.Q, knobs.reso * 20);
    glide(chain.reverb.gain, knobs.reverb * 0.9);
    glide(chain.delaySend.gain, knobs.delay * 0.9);
    glide(chain.delay.delayTime, (60 / bpm) * 0.75);
  }

  // ---- Clock and looper ----------------------------------------------------

  private stepLength(): number {
    return 15 / this.state.bpm;
  }

  /** Fractional absolute step at an audio time. */
  private position(time: number): number {
    return this.timer === null ? 0 : this.step - (this.stepTime - time) / this.stepLength();
  }

  private startClock(at: number): void {
    if (this.timer !== null) return;
    this.step = 0;
    this.stepTime = at;
    this.timer = window.setInterval(this.tick, TICK_MS);
    this.tick();
  }

  private stopClock(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
  }

  /** The clock also runs without the beat while a repeating pad is held. */
  private stopIdleClock(): void {
    if (this.state.playing) return;
    if (this.state.repeat && [...this.held.values()].some((held) => held.pad >= 0)) return;
    this.stopClock();
  }

  private readonly tick = (): void => {
    const chain = this.chain;
    if (!chain) return;
    const now = chain.bus.context.currentTime;
    // After a stall, rejoin the grid instead of machine-gunning missed steps.
    while (this.stepTime < now - 0.05) this.advance();
    while (this.stepTime < now + LOOKAHEAD) {
      const swing = this.step % 2 ? this.state.knobs.swing * 0.5 * this.stepLength() : 0;
      this.playStep(chain, this.step, Math.max(now, this.stepTime + swing), now);
      this.advance();
    }
  };

  private advance(): void {
    this.step++;
    this.stepTime += this.stepLength();
  }

  private playStep(chain: Chain, absolute: number, time: number, now: number): void {
    if (this.state.repeat) {
      for (const held of this.held.values()) {
        // Skip the step the finger itself just played.
        if (held.pad >= 0 && absolute - held.startPosition > 0.5) {
          this.playPad(chain, held.pad, absolute % 2 ? 0.6 : 0.85, Math.max(time, now));
        }
      }
    }
    if (!this.state.playing) return;
    const groove = HOUSE_GROOVES[this.state.groove];
    const step = absolute % LOOP_STEPS;
    for (const pad in groove.drums) {
      const velocity = Number(groove.drums[pad][step % 16]);
      if (velocity > 0) this.playPad(chain, Number(pad), velocity / 9, time);
    }
    const length = this.stepLength();
    if (this.state.bassline) {
      for (const [at, midi, steps] of groove.bass) {
        if (at !== step) continue;
        this.end(this.note(chain, midi, 0.8, time, 'bass'), time + steps * length * 0.85);
      }
    }
    for (const event of this.loop) {
      if (event.step !== step || absolute <= event.born) continue;
      if (event.kind === 'pad') {
        this.playPad(chain, event.notes[0], event.velocity, time);
        continue;
      }
      for (const midi of event.notes) {
        const voice = this.note(chain, midi, event.velocity, time, event.sound);
        this.end(voice, time + event.length * length * 0.95);
      }
      this.hit('note', event.notes[0], event.velocity, time);
    }
  }

  private record(
    kind: LoopEvent['kind'],
    notes: readonly number[],
    velocity: number,
    time: number,
  ): LoopEvent | null {
    if (!this.state.recording || this.timer === null) return null;
    if (this.loop.length >= MAX_LOOP_EVENTS) return null;
    const born = Math.max(0, Math.round(this.position(time)));
    const event: LoopEvent = {
      step: born % LOOP_STEPS,
      kind,
      notes,
      sound: this.state.sound,
      velocity,
      length: 2,
      born,
    };
    this.loop.push(event);
    if (!this.state.hasLoop) this.patch({ hasLoop: true });
    return event;
  }

  // ---- Keys ----------------------------------------------------------------

  private end(voice: Voice, time: number): void {
    if (voice.ended) return;
    voice.ended = true;
    const tau = 0.025 + this.state.knobs.release ** 2 * 0.9;
    voice.gate.gain.cancelScheduledValues(time);
    voice.gate.gain.setTargetAtTime(0, time, tau);
    for (const source of voice.sources) source.stop(time + tau * 7);
  }

  private note(
    chain: Chain,
    midi: number,
    velocity: number,
    t: number,
    sound: HouseSoundId,
  ): Voice {
    const { context, noise } = chain.bus;
    const f = hz(midi);
    const gate = context.createGain();
    const amp = context.createGain();
    amp.connect(gate).connect(chain.keys);
    const voice: Voice = { gate, sources: [], ended: false };
    const osc = (
      type: OscillatorType | PeriodicWave,
      frequency: number,
      cents: number,
      level: number,
      to: AudioNode,
    ): OscillatorNode => {
      const node = context.createOscillator();
      if (type instanceof PeriodicWave) node.setPeriodicWave(type);
      else node.type = type;
      node.frequency.value = frequency;
      node.detune.value = cents;
      const gain = context.createGain();
      gain.gain.value = level;
      node.connect(gain).connect(to);
      node.start(t);
      voice.sources.push(node);
      return node;
    };
    const filter = (type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      node.Q.value = q;
      return node;
    };
    const attack = (level: number, time: number): void => {
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(level * velocity, t + time);
    };

    switch (sound) {
      case 'piano': {
        // Bright, hard-hit and slightly chorused, like the classic ROM pianos.
        const tone = filter('lowpass', 1000, 0);
        tone.frequency.setValueAtTime(Math.min(15000, f * 15 * (0.5 + velocity * 0.5)), t);
        tone.frequency.setTargetAtTime(Math.min(5000, f * 4.5), t + 0.01, 0.28);
        tone.connect(amp);
        osc(chain.waves.piano, f, -4, 0.3, tone);
        osc(chain.waves.piano, f, 5, 0.3, tone);
        const ping = context.createGain();
        ping.gain.setValueAtTime(0.16, t);
        ping.gain.setTargetAtTime(0, t, 0.05);
        ping.connect(amp);
        osc('sine', f * 7.01, 0, 1, ping);
        attack(0.5, 0.002);
        amp.gain.setTargetAtTime(0.13 * velocity, t + 0.004, 0.3);
        break;
      }
      case 'organ': {
        // Hollow drawbars with a percussive third harmonic: the organ bass.
        osc(chain.waves.organ, f, 0, 0.42, amp);
        osc('sine', f / 2, 0, 0.34, amp);
        const click = context.createGain();
        click.gain.setValueAtTime(0.5, t);
        click.gain.setTargetAtTime(0, t, 0.045);
        click.connect(amp);
        osc('sine', f * 3, 0, 1, click);
        attack(0.5, 0.003);
        amp.gain.setTargetAtTime(0.27 * velocity, t + 0.01, 0.11);
        break;
      }
      case 'stab': {
        const tone = filter('lowpass', 500, 7);
        tone.frequency.setValueAtTime(Math.min(9000, 700 + f * 7 * velocity), t);
        tone.frequency.setTargetAtTime(420, t + 0.02, 0.12);
        tone.connect(amp);
        osc('sawtooth', f, -9, 0.22, tone);
        osc('sawtooth', f, 9, 0.22, tone);
        osc('square', f / 2, 0, 0.12, tone);
        attack(0.62, 0.003);
        amp.gain.setTargetAtTime(0.1 * velocity, t + 0.05, 0.16);
        break;
      }
      case 'bass': {
        const tone = filter('lowpass', 300, 5);
        tone.frequency.setValueAtTime(260 + 900 * velocity, t);
        tone.frequency.setTargetAtTime(190, t + 0.01, 0.09);
        tone.connect(amp);
        osc('sine', f, 0, 0.62, amp);
        osc('sawtooth', f, 4, 0.34, tone);
        osc('square', f, -4, 0.2, tone);
        attack(0.85, 0.004);
        amp.gain.setTargetAtTime(0.6 * velocity, t + 0.02, 0.14);
        break;
      }
      case 'vox': {
        // Saw through vowel formants, gliding from "oo" to "ah".
        const formants = [
          [380, 760, 9, 1],
          [860, 1180, 10, 0.62],
          [2500, 2780, 13, 0.3],
        ] as const;
        const throat = context.createGain();
        for (const [from, to, q, level] of formants) {
          const band = filter('bandpass', from, q);
          band.frequency.setTargetAtTime(to, t + 0.02, 0.07);
          const gain = context.createGain();
          gain.gain.value = level * 2.1;
          throat.connect(band).connect(gain).connect(amp);
        }
        osc('sawtooth', f, -7, 0.3, throat);
        osc('sawtooth', f, 7, 0.3, throat);
        const breath = context.createBufferSource();
        breath.buffer = noise;
        breath.loop = true;
        const air = context.createGain();
        air.gain.value = 0.035;
        breath.connect(air).connect(throat);
        breath.start(t);
        voice.sources.push(breath);
        attack(0.62, 0.018);
        amp.gain.setTargetAtTime(0.42 * velocity, t + 0.06, 0.2);
        break;
      }
    }

    const [first] = voice.sources;
    first.onended = () => {
      gate.disconnect();
      const index = this.voices.indexOf(voice);
      if (index >= 0) this.voices.splice(index, 1);
    };
    for (const source of voice.sources) source.stop(t + MAX_HOLD);
    this.voices.push(voice);
    if (this.voices.length > MAX_VOICES) {
      const oldest = this.voices.find((v) => !v.ended && v !== voice);
      if (oldest) this.end(oldest, context.currentTime);
    }
    return voice;
  }

  // ---- Pads ----------------------------------------------------------------

  private playPad(chain: Chain, pad: number, velocity: number, t: number): void {
    this.hit('pad', pad, velocity, t);
    const chord = (notes: number[], sound: HouseSoundId, seconds: number): void => {
      for (const midi of notes) this.end(this.note(chain, midi, velocity, t, sound), t + seconds);
    };
    switch (pad) {
      case 0: {
        this.tone(chain, 'sine', 210, 51, 0.032, 1.15 * velocity, 0.15, t);
        this.burst(chain, 'highpass', 3000, 0.7, 0.3 * velocity, 0.004, t);
        this.duck(chain, t);
        break;
      }
      case 1:
        for (const offset of [0, 0.011, 0.022]) {
          this.burst(chain, 'bandpass', 1250, 1.1, 1.5 * velocity, 0.006, t + offset, 0.5);
        }
        this.burst(chain, 'bandpass', 1250, 0.9, 1.7 * velocity, 0.065, t + 0.031, 1);
        break;
      case 2:
        this.openHat?.gain.setTargetAtTime(0, t, 0.006);
        this.openHat = null;
        this.burst(chain, 'highpass', 8200, 1, 0.42 * velocity, 0.018, t);
        break;
      case 3:
        this.openHat?.gain.setTargetAtTime(0, t, 0.006);
        this.openHat = this.burst(chain, 'highpass', 7200, 1, 0.38 * velocity, 0.1, t);
        break;
      case 4:
        this.tone(chain, 'triangle', 260, 180, 0.02, 0.5 * velocity, 0.05, t);
        this.burst(chain, 'highpass', 1700, 0.7, 0.5 * velocity, 0.055, t, 0.6);
        break;
      case 5:
        this.burst(chain, 'bandpass', 6200, 1.4, 0.45 * velocity, 0.024, t, 0, 0.018);
        break;
      case 6:
        this.tone(chain, 'sine', 340, 215, 0.018, 0.62 * velocity, 0.075, t, 0.7);
        this.burst(chain, 'bandpass', 1800, 2, 0.25 * velocity, 0.006, t);
        break;
      case 7:
        this.tone(chain, 'square', 562, 562, 0.01, 0.11 * velocity, 0.08, t, 0.5);
        this.tone(chain, 'square', 845, 845, 0.01, 0.11 * velocity, 0.06, t, 0.5);
        break;
      case 8:
        chord([57, 60, 64, 67, 71], 'piano', 0.32);
        break;
      case 9:
        chord([53, 57, 60, 64], 'piano', 0.32);
        break;
      case 10:
        chord([50, 57, 60, 64, 65], 'piano', 0.32);
        break;
      case 11:
        chord([52, 55, 59, 62], 'piano', 0.32);
        break;
      case 12:
        chord([57, 57, 64, 69], 'vox', 0.18);
        break;
      case 13: {
        // One bar of rising noise, so it lands on the next downbeat.
        const length = this.stepLength() * 16;
        const { context, noise } = chain.bus;
        const source = context.createBufferSource();
        source.buffer = noise;
        source.loop = true;
        const band = context.createBiquadFilter();
        band.type = 'bandpass';
        band.Q.value = 3;
        band.frequency.setValueAtTime(300, t);
        band.frequency.exponentialRampToValueAtTime(9000, t + length);
        const gain = context.createGain();
        gain.gain.setValueAtTime(0.02, t);
        gain.gain.linearRampToValueAtTime(0.55 * velocity, t + length * 0.97);
        gain.gain.linearRampToValueAtTime(0, t + length);
        source.connect(band).connect(gain);
        this.route(chain, source, gain, t, t + length, 0.8);
        break;
      }
      case 14:
        this.burst(chain, 'highpass', 4200, 0.7, 0.6 * velocity, 0.42, t, 1);
        this.tone(chain, 'sine', 90, 34, 0.1, 0.8 * velocity, 0.3, t, 0.5);
        break;
      case 15:
        this.tone(chain, 'sawtooth', 2600, 130, 0.06, 0.26 * velocity, 0.11, t, 1);
        break;
    }
  }

  /** Sidechain: every kick ducks the keys and their echoes. */
  private duck(chain: Chain, t: number): void {
    const depth = this.state.knobs.pump;
    const gain = chain.pump.gain;
    gain.cancelScheduledValues(t);
    gain.setTargetAtTime(1 - depth * 0.92, t, 0.004);
    gain.setTargetAtTime(1, t + 0.05, 0.085);
  }

  private tone(
    chain: Chain,
    type: OscillatorType,
    from: number,
    to: number,
    bend: number,
    level: number,
    decay: number,
    t: number,
    send = 0,
  ): void {
    const { context } = chain.bus;
    const source = context.createOscillator();
    source.type = type;
    source.frequency.setValueAtTime(from, t);
    source.frequency.setTargetAtTime(to, t, bend);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.001);
    gain.gain.setTargetAtTime(0, t + 0.012, decay);
    source.connect(gain);
    this.route(chain, source, gain, t, t + decay * 7 + 0.02, send);
  }

  private burst(
    chain: Chain,
    type: BiquadFilterType,
    frequency: number,
    q: number,
    level: number,
    decay: number,
    t: number,
    send = 0,
    attack = 0.001,
  ): GainNode {
    const { context, noise } = chain.bus;
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + attack);
    gain.gain.setTargetAtTime(0, t + attack, decay);
    source.connect(filter).connect(gain);
    this.route(chain, source, gain, t, t + attack + decay * 7, send, Math.random() * 1.5);
    return gain;
  }

  private route(
    chain: Chain,
    source: AudioScheduledSourceNode,
    gain: GainNode,
    start: number,
    stop: number,
    send: number,
    offset?: number,
  ): void {
    gain.connect(chain.drums);
    if (send > 0) {
      const level = chain.bus.context.createGain();
      level.gain.value = send;
      gain.connect(level).connect(chain.drumSend);
    }
    source.onended = () => gain.disconnect();
    if (source instanceof AudioBufferSourceNode) source.start(start, offset ?? 0);
    else source.start(start);
    source.stop(stop);
  }
}
