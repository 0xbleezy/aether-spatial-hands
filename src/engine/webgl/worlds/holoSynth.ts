import type { TrackingFrame, AudioVisualSnapshot } from '../../../types/spatial';
import { Effects, vec, unproject, clamp } from '../glUtils';

const p = vec(),
  bass = vec();
export class HoloSynth {
  private ripples = Array.from({ length: 48 }, () => ({
    origin: vec(),
    age: 5,
    hue: 0,
    power: 0,
    frequency: 0,
  }));
  private cursor = 0;
  private lastEvent = -1;
  update(
    fx: Effects,
    frame: TrackingFrame,
    audio: AudioVisualSnapshot,
    aspect: number,
    t: number,
    dt: number,
  ) {
    const left = frame.leftHand,
      right = frame.rightHand;
    const b = audio.bassLevel,
      s = audio.shimmerAmount,
      cut = audio.filterCutoffNorm;
    if (left?.active) unproject(bass, left.palmCenter, aspect);
    else {
      bass.x = -0.43 * aspect;
      bass.y = 0.12 + 0.04 * Math.sin(t);
      bass.z = 0.32;
    }
    const radius = Math.min(0.34, aspect * 0.38) * (1 + 0.5 * b + 0.14 * audio.droneIntensity);
    const h = 0.72 - cut * 0.24;
    fx.glow(bass.x, bass.y, bass.z, radius * 2.8, h, 0.29 + b * 0.36);
    fx.glow(bass.x, bass.y, bass.z, radius * 1.4, h, 0.56, 2);
    for (let i = 0; i < 385; i++) {
      const v = 1 - i / 192,
        u = Math.sqrt(Math.max(0, 1 - v * v)),
        a = i * 2.4 + t * (0.42 + cut) + v * 2;
      const r = radius * (1 + 0.07 * Math.sin(t * 3 + v * 14) * (1 + s));
      fx.glow(
        bass.x + u * r * Math.cos(a),
        bass.y + r * v,
        bass.z + u * r * Math.sin(a),
        0.011 + 0.014 * s,
        h + 0.13 * v,
        0.52 + 0.28 * Math.sin(t * 4 + i),
      );
    }
    // Curved stage, with strings rooted at the front edge of the floor.
    for (let j = 0; j < 12; j++) {
      const z = j * 0.28 - 0.65;
      for (let i = -16; i < 16; i++) {
        const x = i / 16,
          X = (i + 1) / 16;
        fx.beam(
          x * aspect * 1.7,
          -0.77 + x * x * 0.16,
          z,
          X * aspect * 1.7,
          -0.77 + X * X * 0.16,
          z,
          0.005,
          0.57,
          0.24,
        );
      }
    }
    for (let i = 0; i < 16; i++) {
      const x = ((i / 15) * 2 - 1) * aspect,
        level = audio.spectrum[i * 2],
        z = 0.37 * x * x - 0.2;
      const active = audio.activeNoteIndices.includes(i);
      const hue = 0.5 + i * 0.019;
      fx.beam(x, -0.77, z, x, -0.77, 2.6, 0.005, hue, 0.24);
      fx.beam(
        x,
        -0.77,
        z,
        x + 0.018 * Math.sin(i + t) * level,
        1.15,
        z + 0.32,
        active ? 0.027 : 0.006,
        hue,
        (active ? 0.87 : i % 5 ? 0.24 : 0.48) + level * 0.3,
      );
      fx.glow(x, -0.77, z, 0.048 + level * 0.04, hue, 0.65 + level);
    }
    const r = Math.min(0.62, aspect * 0.73);
    for (let i = 0; i < 32; i++) {
      const a = (i / 31 - 0.5) * 4.85,
        level = audio.spectrum[i];
      const x = Math.sin(a),
        y = Math.cos(a),
        z = 0.14 - 0.29 * y;
      const length = 0.052 + 0.038 * Math.sin(i * 2 + t * 2) + level * r * 0.56;
      const hue = 0.49 + (0.34 * i) / 32;
      fx.beam(
        r * x,
        r * y,
        z,
        (r + length) * x,
        (r + length) * y,
        z + 0.05,
        0.022,
        hue,
        0.63 + 0.86 * level,
        0.012,
      );
      fx.glow(x * (r + length), y * (r + length), z + 0.05, 0.027, hue, 0.55 + level);
    }
    if (right?.active)
      for (let i = 0; i < 5; i++) {
        const tip = right.fingertips[i];
        unproject(p, tip, aspect);
        const note = audio.activeNoteIndices[i] ?? Math.round(clamp((tip.x + 1) / 2) * 15);
        const x = (((note % 16) / 15) * 2 - 1) * aspect,
          hue = 0.51 + note * 0.019;
        const gain = audio.activeNoteIndices.includes(note) ? 1 : 0.34;
        fx.beam(p.x, p.y, p.z, x, -0.77, -0.2, 0.018, hue, gain, 0.05);
        fx.beam(p.x, p.y, p.z, bass.x, bass.y, bass.z, 0.009, hue, gain * 0.56, 0.003);
        fx.glow(p.x, p.y, p.z, 0.1, hue, gain);
      }
    const events = audio.newRipples;
    if (events.length && events[events.length - 1].id !== this.lastEvent) {
      for (let i = 0; i < events.length; i++) {
        const e = events[i],
          wave = this.ripples[this.cursor++ % this.ripples.length];
        unproject(wave.origin, e, aspect);
        wave.age = 0;
        wave.power = e.intensity;
        wave.frequency = e.frequency;
        wave.hue = e.hue > 1 ? e.hue / 360 : e.hue;
        this.lastEvent = e.id;
      }
    }
    for (let i = 0; i < this.ripples.length; i++) {
      const wave = this.ripples[i],
        o = wave.origin;
      if (wave.age >= 1.3) continue;
      wave.age += dt;
      for (let j = 0; j < 3; j++) {
        const age = wave.age - j * 0.093;
        if (age <= 0) continue;
        const radius = age * 0.56 + 0.018;
        fx.glow(
          o.x,
          o.y,
          o.z,
          radius,
          wave.hue + 0.047 * j,
          wave.power * (1 - age / 1.3) ** 2 * (0.88 + 0.12 * Math.sin(age * wave.frequency * 0.09)),
          2,
          radius * 0.69,
          radius * 0.63,
        );
      }
    }
  }
}
