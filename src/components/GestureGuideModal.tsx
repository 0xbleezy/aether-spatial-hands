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
  portal: {
    title: 'Eldritch Sling-Ring Portals',
    subtitle: '7,500 ballistic sparks & linked cosmic wormholes',
    items: [
      { gesture: 'Swirl Hand / Drag', effect: 'Charges & widens a blazing golden Sling-Ring portal with parallax mirror-dimension interior.' },
      { gesture: 'Pinch / Hold', effect: 'Grabs, moves, and tilts the Eldritch portal & sacred mandala runes in 3D.' },
      { gesture: 'Two Hands / 2 Fingers', effect: 'Conjures dual linked Golden + Astral portals — sparks teleport from one ring out the other!' },
      { gesture: 'Close Fist / Double-Tap', effect: 'Implodes the portal in a collapsing arcane shockwave.' },
    ],
  },
  blackhole: {
    title: 'Relativistic Singularity Lens',
    subtitle: 'Real-time GLSL gravitational lensing & binary merger',
    items: [
      { gesture: 'Open Palm / Drag', effect: 'Positions the singularity and tilts the Doppler-beamed accretion disk in 3D.' },
      { gesture: 'Pinch / Hold', effect: 'Amplifies mass & Schwarzschild radius, firing relativistic polar gamma-ray jets.' },
      { gesture: 'Bring Two Hands Together / 2 Fingers', effect: 'Triggers a Binary Black Hole Merger with LIGO chirp, gravitational waves & Hawking flash!' },
      { gesture: 'Close Fist / Merge Pill', effect: 'Launches an autonomous binary black-hole inspiral & merger right at center.' },
    ],
  },
  prism: {
    title: '4D Hypercube Tesseract',
    subtitle: 'True 4-dimensional polytopes & thin-film iridescence',
    items: [
      { gesture: 'Right Hand / 1-Finger Drag', effect: 'Rotates the 4D polytope in 3D space (XY, YZ, XZ) with silky inertia.' },
      { gesture: 'Left Hand / Pinch / 2nd Finger', effect: 'Rotates through the 4TH DIMENSION (XW, YW, ZW) — turning the hypercube inside-out!' },
      { gesture: 'Two Hands Stretch', effect: 'Warps 4D stereographic focal depth, hyper-inverting the geometry through infinity.' },
      { gesture: 'Close Fist / Morph Pill', effect: 'Morphs smoothly between Tesseract (8-cell), 24-Cell, and Hyper-Star.' },
    ],
  },
  mpk: {
    title: 'House MPK',
    subtitle: 'Pads, keys and a groovebox, all synthesized live',
    items: [
      { gesture: 'Play', effect: 'Starts the beat. Tap its name to switch between Classic, Deep, Garage and Jackin.' },
      { gesture: 'Pads & Keys', effect: 'Tap to play, or slide across the keys. Chord mode plays full house chords from one key.' },
      { gesture: 'Record', effect: 'Plays your pads and keys back as a two-bar loop, snapped to the beat. Keep adding layers.' },
      { gesture: 'Knobs', effect: 'Drag up or down. Double-tap to reset. Pump sets how hard the kick ducks the keys.' },
      { gesture: 'Pinch in the Air', effect: 'With the camera on, pinch over any pad, key or knob to play it.' },
      { gesture: 'Open Palm (Camera)', effect: 'Sweeps a DJ filter: left cuts the highs, right cuts the lows. Without the camera, use the Filter knob.' },
      { gesture: 'Close Fist (Camera)', effect: 'Starts or stops the beat.' },
    ],
  },
  biolum: {
    title: 'Bioluminescent Swarm',
    subtitle: '2,400 living 3D flocking boids & neural tendrils',
    items: [
      { gesture: 'Open Palm / Gentle Drag', effect: 'Lures glowing manta organisms into flowing 3D murmuration ribbons around all 5 fingertips.' },
      { gesture: 'Fast Hand Swipe', effect: 'Sends a cascading predator scatter & dinoflagellate flash wave through the flock.' },
      { gesture: 'Pinch / Hold', effect: 'Locks the swarm into a shimmering 3D DNA double-helix vortex nest.' },
      { gesture: 'Two Hands / Rival Pill', effect: 'Splits into rival Cyan vs. Coral colonies woven with 10-fingertip neural synapse tendrils.' },
      { gesture: 'Close Fist / Sonar Pill', effect: 'Emits a deep-ocean bioluminescent sonar wave lighting up every organism.' },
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
          Tap <strong>Camera</strong> for 2-hand 21-joint tracking (instant optical-flow warmup while MediaPipe GPU/CPU loads). All 9 worlds also work seamlessly with 1-finger and 2-finger touch.
        </p>
      </div>
    </div>
  );
}
