import { X } from 'lucide-react';
import type { WorldId } from '../types/spatial';

interface GestureItem {
  gesture: string;
  effect: string;
}

const WORLD_GUIDES: Record<WorldId, { title: string; subtitle: string; items: GestureItem[] }> = {
  plasma: {
    title: 'Plasma Galaxy',
    subtitle: '30,000 real-time WebGL 1.0 GPU particles',
    items: [
      { gesture: 'Open Palm / Drag', effect: 'Swirls & repels glowing plasma filaments across all 21 joints.' },
      { gesture: 'Pinch (Thumb + Index) / Hold', effect: 'Forms a blazing black-hole gravity well with accretion lensing.' },
      { gesture: 'Two Hands Apart / 2 Fingers', effect: 'Stretches a live crackling 3D plasma energy arc between your palms.' },
      { gesture: 'Close Fist / Double-Tap', effect: 'Triggers a shockwave supernova blast across the galaxy.' },
    ],
  },
  sculptor: {
    title: '3D Air Sculptor',
    subtitle: 'Volumetric mid-air neon ribbons',
    items: [
      { gesture: 'Pinch (Thumb + Index) / 1-Finger Draw', effect: 'Extrudes glowing 3D volumetric neon ribbons through space.' },
      { gesture: 'Second Hand / 2-Finger Drag (or Orbit Mode)', effect: 'Grabs, orbits, zooms, and spins your 3D sculpture in real time.' },
      { gesture: 'Undo / Clear / Export PNG', effect: 'Refine strokes, cycle neon palettes, and save a crisp PNG snapshot.' },
    ],
  },
  synth: {
    title: 'Spatial Holo-Synth',
    subtitle: '3D stereo WebAudio harmonic instrument',
    items: [
      { gesture: 'Right Hand Height & Motion / 1st Finger', effect: 'Plays crystalline pentatonic chords with acoustic ripples per fingertip.' },
      { gesture: 'Right Pinch', effect: 'Bends pitch smoothly and opens bright harmonic overtones.' },
      { gesture: 'Left Hand Spread / 2nd Finger', effect: 'Sculpts sub-bass drone, resonant filter sweep, and shimmer reverb.' },
    ],
  },
  telekinesis: {
    title: 'Telekinesis Physics Lab',
    subtitle: 'Zero-G crystalline rigid-body chamber',
    items: [
      { gesture: 'Pinch Near Crystal / Drag & Release', effect: 'Tethers with a tractor beam — lift, orbit, and fling with real velocity.' },
      { gesture: 'Two Hands / 2 Fingers', effect: 'Scales a crystal up/down — pull wide to shatter-explode into shards.' },
      { gesture: 'Open Palm / Freeze Pill', effect: 'Engages cryo Time-Freeze across the entire physics chamber.' },
    ],
  },
};

interface GestureGuideModalProps {
  world: WorldId;
  onClose: () => void;
}

export function GestureGuideModal({ world, onClose }: GestureGuideModalProps) {
  const guide = WORLD_GUIDES[world];

  return (
    <div
      className="guide-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${guide.title} controls`}
      onClick={onClose}
    >
      <div className="guide-card" onClick={(e) => e.stopPropagation()}>
        <div className="guide-header">
          <div>
            <h2 className="guide-title">{guide.title}</h2>
            <p className="guide-subtitle">{guide.subtitle}</p>
          </div>
          <button
            type="button"
            className="glass-pill glass-pill--icon"
            onClick={onClose}
            aria-label="Close gesture guide"
          >
            <X size={16} />
          </button>
        </div>

        <div className="guide-list">
          {guide.items.map((item) => (
            <div className="guide-row" key={item.gesture}>
              <span className="guide-gesture">{item.gesture}</span>
              <span className="guide-desc">{item.effect}</span>
            </div>
          ))}
        </div>

        <p className="guide-footer">
          Tap <strong>Camera</strong> for 2-hand 21-joint tracking (instant optical-flow warmup while MediaPipe GPU/CPU loads). Every world also works seamlessly with 1-finger and 2-finger touch.
        </p>
      </div>
    </div>
  );
}
