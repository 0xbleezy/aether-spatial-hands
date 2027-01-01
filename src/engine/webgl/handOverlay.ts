import { HAND_CONNECTIONS, type TrackingFrame } from '../../types/spatial';
import { Effects, unproject, vec } from './glUtils';

const a = vec(),
  b = vec();
export function handOverlay(fx: Effects, frame: TrackingFrame, aspect: number, time: number) {
  for (let n = 0; n < frame.hands.length; n++) {
    const hand = frame.hands[n];
    if (!hand.active) continue;
    const base = hand.handedness === 'Left' ? 0.49 : 0.84;
    const hue = hand.isFist ? 0.01 : hand.isPinching ? (base < 0.6 ? 0.115 : 0.89) : base;
    const pulse = 0.9 + 0.1 * Math.sin(time * 7 + n);
    for (let j = 0; j < 5; j++) {
      const trail = hand.fingertipTrails[j],
        v = hand.fingertipVelocities[j];
      const speed = Math.min(1, Math.hypot(v.x, v.y, v.z) * 0.55);
      for (let i = 1; i < trail.length; i++) {
        const f = 1 - i / trail.length;
        unproject(a, trail[i - 1], aspect);
        unproject(b, trail[i], aspect);
        fx.beam(
          a.x,
          a.y,
          a.z,
          b.x,
          b.y,
          b.z,
          0.023 * f,
          hue - 0.13 * (1 - f),
          f * (0.15 + speed * 0.72),
          0.023 * (f - 1 / trail.length),
        );
      }
    }
    for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
      const edge = HAND_CONNECTIONS[i];
      unproject(a, hand.joints[edge[0]], aspect);
      unproject(b, hand.joints[edge[1]], aspect);
      fx.beam(a.x, a.y, a.z, b.x, b.y, b.z, 0.012, hue - 0.04, 0.66, 0.006);
    }
    for (let i = 0; i < 21; i++) {
      unproject(a, hand.joints[i], aspect);
      const tip = i > 0 && i % 4 === 0;
      fx.glow(a.x, a.y, a.z, (tip ? 0.053 : 0.029) * pulse, hue, tip ? 1.4 : 1);
    }
    if (hand.isPinching || hand.isFist || hand.isOpenPalm) {
      unproject(a, hand.isPinching ? hand.pinchPoint : hand.palmCenter, aspect);
      const r = (hand.isPinching ? 0.113 : hand.isFist ? 0.21 : 0.31) * pulse,
        h = hand.isOpenPalm ? 0.51 : hue;
      fx.glow(a.x, a.y, a.z, r, h, 0.68, hand.isOpenPalm ? 2 : 3);
      fx.glow(a.x, a.y, a.z, r * 1.42, hand.isFist ? 0.08 : h, 0.27);
    }
  }
}
