import type { AudioVisualSnapshot, TrackingFrame } from '../../../types/spatial';
import { Effects, TAU, clamp, unproject, vec } from '../glUtils';

const p = vec();

/** Club light rig behind the MPK panel; everything moves to the audio. */
export class HouseClub {
  private ripples = Array.from({ length: 24 }, () => ({ origin: vec(), age: 9, hue: 0, power: 0 }));
  private cursor = 0;
  private kick = 0;
  private sweep = 0;

  update(fx: Effects, frame: TrackingFrame, audio: AudioVisualSnapshot, aspect: number, t: number, dt: number) {
    for (const event of audio.newRipples) {
      // noteIndex 0 is the kick: it drives the whole rig.
      if (event.noteIndex === 0) {
        this.kick = 1;
        this.sweep += 0.35;
      }
      const wave = this.ripples[this.cursor++ % this.ripples.length];
      unproject(wave.origin, event, aspect);
      wave.age = 0;
      wave.hue = event.hue;
      wave.power = event.intensity;
    }
    this.kick *= Math.exp(-6 * dt);
    this.sweep += dt * 0.25;

    const wide = Math.min(aspect, 1.3);
    const cy = aspect < 1 ? 0.6 : 0.42;
    const radius = Math.min(0.21, wide * 0.36) * (1 + 0.16 * this.kick);
    const hue = 0.93 + 0.07 * Math.sin(t * 0.3);

    // Lasers fan from a truss above the frame.
    for (let i = 0; i < 10; i++) {
      const side = i % 2 ? 1 : -1;
      const rank = Math.floor(i / 2);
      const angle = Math.sin(this.sweep + rank * 0.55) * 0.75;
      const level = audio.spectrum[4 + i * 2];
      fx.beam(
        side * wide * (0.25 + rank * 0.2), 1.12, 0.4,
        side * wide * (0.25 + rank * 0.2) - side * Math.sin(angle) * 2.3, -1.2, 1.4,
        0.006, hue + rank * 0.045, 0.16 + level * 0.5 + this.kick * 0.2, 0.05,
      );
    }

    // Speaker cone: cabinet rings plus a mirrored spectrum crown.
    fx.glow(0, cy, 0.3, radius * 3.2, hue, 0.16 + this.kick * 0.4);
    for (let i = 0; i < 3; i++) {
      fx.glow(0, cy, 0.1 * i, radius * (1.3 - i * 0.34) * (1 + this.kick * 0.1 * i), hue + i * 0.05, 0.6 + this.kick * 0.5, 2);
    }
    for (let i = 0; i < 64; i++) {
      const band = i < 32 ? i : 63 - i;
      const level = audio.spectrum[band];
      const a = (i / 64) * TAU - Math.PI / 2 + t * 0.06;
      const x = Math.cos(a), y = Math.sin(a);
      const r = radius * 1.12, length = 0.012 + level * 0.15;
      fx.beam(r * x, cy + r * y, 0, (r + length) * x, cy + (r + length) * y, 0, 0.01, hue + band * 0.011, 0.5 + level, 0.006);
    }

    // Dance floor.
    for (let i = -7; i <= 7; i++) {
      fx.beam(i * 0.13 * wide, -0.5, 2.4, i * 0.34 * wide, -1.1, -0.4, 0.004, 0.72, 0.2 + this.kick * 0.25);
    }
    for (let i = 0; i < 9; i++) {
      const f = ((i + t * 0.5) % 9) / 9;
      const y = -0.5 - 0.6 * f * f, z = 2.4 - 2.8 * f;
      fx.beam(-1.6 * wide, y, z, 1.6 * wide, y, z, 0.004, 0.72, (0.1 + 0.25 * f) * (1 + this.kick));
    }

    // An open palm is riding the filter: show its crossfader.
    for (const hand of frame.hands) {
      if (!hand.active || !hand.isOpenPalm) continue;
      unproject(p, hand.palmCenter, aspect);
      const amount = clamp(Math.abs(hand.palmCenter.x));
      fx.beam(0, p.y, p.z, p.x, p.y, p.z, 0.02, hand.palmCenter.x < 0 ? 0.55 : 0.08, 0.5 + amount, 0.045);
    }

    for (const wave of this.ripples) {
      if (wave.age > 0.9) continue;
      wave.age += dt;
      const fade = clamp(1 - wave.age / 0.9);
      const size = 0.04 + wave.age * 0.5;
      fx.glow(wave.origin.x, wave.origin.y, wave.origin.z, size, wave.hue, wave.power * fade * fade, 2);
      fx.glow(wave.origin.x, wave.origin.y, wave.origin.z, 0.09 * fade, wave.hue, wave.power * fade);
    }
  }
}
