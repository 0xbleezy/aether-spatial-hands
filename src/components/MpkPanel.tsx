import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Circle, Minus, Play, Plus, Repeat, Square, Trash2 } from 'lucide-react';
import {
  HOUSE_CHORDS,
  HOUSE_GROOVES,
  HOUSE_KNOBS,
  HOUSE_PADS,
  HOUSE_SOUNDS,
  type HouseKnobId,
  type HouseMpk,
} from '../engine/audio/houseMpk';
import type { TrackingFrame } from '../types/spatial';

export type MpkFrameHandler = (frame: TrackingFrame) => void;

interface MpkPanelProps {
  house: HouseMpk;
  /** Must run inside the tap, or iOS keeps audio locked. */
  unlock: () => void;
  /** The render loop calls this each frame while the panel is mounted. */
  frameRef: MutableRefObject<MpkFrameHandler | null>;
}

const WHITE = [0, 2, 4, 5, 7, 9, 11, 12] as const;
/** [semitone, white keys to its left] */
const BLACK = [[1, 1], [3, 2], [6, 4], [8, 5], [10, 6]] as const;
const NOTE_KEYS = 'awsedftgyhujk';
const KNOB_TRAVEL = 150;

/** What one finger, hand or key is holding. */
type Grip =
  | { kind: 'pad' | 'key'; target: string; element: HTMLElement }
  | { kind: 'knob'; id: HouseKnobId; startY: number; startValue: number };

export function MpkPanel({ house, unlock, frameRef }: MpkPanelProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const cursorRefs = useRef<(HTMLDivElement | null)[]>([null, null]);
  const gripsRef = useRef(new Map<string, Grip>());
  const lastKnobTapRef = useRef({ id: '', time: 0 });
  const [state, setState] = useState(() => house.getState());
  const [bank, setBank] = useState(0);
  const [octave, setOctave] = useState(0);
  const liveRef = useRef({ bank, octave });
  liveRef.current = { bank, octave };

  const setKnob = (id: HouseKnobId, value: number): void => {
    house.setKnob(id, value);
    setState(house.getState());
  };

  const grab = (key: string, target: Element | null, y: number, velocity: number): void => {
    const element = target?.closest<HTMLElement>('[data-hit]');
    if (!element || !rootRef.current?.contains(element)) return;
    const hit = element.dataset.hit ?? '';
    const [kind, id] = hit.split(':');
    if (kind === 'knob') {
      const knob = id as HouseKnobId;
      const now = performance.now();
      const last = lastKnobTapRef.current;
      if (last.id === knob && now - last.time < 320) {
        setKnob(knob, HOUSE_KNOBS.find((k) => k.id === knob)?.initial ?? 0.5);
      }
      lastKnobTapRef.current = { id: knob, time: now };
      gripsRef.current.set(key, {
        kind: 'knob',
        id: knob,
        startY: y,
        startValue: house.getState().knobs[knob],
      });
      return;
    }
    if (kind === 'pad') house.pressPad(key, Number(id) + liveRef.current.bank * 8, velocity);
    else if (kind === 'key') house.pressKey(key, 60 + Number(id) + liveRef.current.octave * 12, velocity);
    else return;
    element.dataset.on = '1';
    gripsRef.current.set(key, { kind, target: hit, element });
  };

  const drop = (key: string): void => {
    const grip = gripsRef.current.get(key);
    if (!grip) return;
    gripsRef.current.delete(key);
    if (grip.kind === 'knob') return;
    house.release(key);
    // Another finger may still be on the same key.
    for (const other of gripsRef.current.values()) {
      if (other.kind !== 'knob' && other.element === grip.element) return;
    }
    delete grip.element.dataset.on;
  };

  const drag = (key: string, x: number, y: number, velocity: number): void => {
    const grip = gripsRef.current.get(key);
    if (!grip) return;
    if (grip.kind === 'knob') {
      setKnob(grip.id, grip.startValue + (grip.startY - y) / KNOB_TRAVEL);
      return;
    }
    if (grip.kind !== 'key') return;
    // Glissando: sliding onto a neighbouring key plays it.
    const next = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-hit^="key:"]');
    if (!next || next.dataset.hit === grip.target) return;
    drop(key);
    grab(key, next, y, velocity);
  };

  // The frame loop and window listeners outlive a render; always call the latest.
  const inputRef = useRef({ grab, drag, drop });
  inputRef.current = { grab, drag, drop };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    house.onState = setState;
    house.onHit = (hit) => {
      const live = liveRef.current;
      const target =
        hit.kind === 'pad'
          ? Math.floor(hit.id / 8) === live.bank && `pad:${hit.id % 8}`
          : `key:${hit.id - 60 - live.octave * 12}`;
      if (!target) return;
      root.querySelector(`[data-hit="${target}"] > .mpk-flash`)?.animate(
        [{ opacity: 0.25 + hit.velocity * 0.65 }, { opacity: 0 }],
        { duration: 220, easing: 'ease-out' },
      );
    };

    const pinching = new Set<string>();
    frameRef.current = (frame) => {
      let sweep: number | null = null;
      let cursors = 0;
      const seen = new Set<string>();
      const { innerWidth: w, innerHeight: h } = window;
      for (const hand of frame.hands) {
        if (!hand.active) continue;
        if (hand.justTriggeredFist) house.togglePlay();
        if (hand.isOpenPalm && !hand.isFist) {
          // Centre is a dead zone, so a resting palm leaves the mix alone.
          const x = hand.palmCenter.x;
          sweep = Math.abs(x) < 0.15 ? 0.5 : 0.5 + (x - Math.sign(x) * 0.15) * 0.6;
        }
        if (hand.source !== 'mediapipe') continue;
        const key = `hand${hand.id}`;
        const x = ((hand.pinchPoint.x + 1) / 2) * w;
        const y = ((1 - hand.pinchPoint.y) / 2) * h;
        const cursor = cursorRefs.current[cursors++];
        if (cursor) {
          cursor.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${hand.isPinching ? 0.6 : 1})`;
          cursor.style.opacity = '1';
        }
        if (!hand.isPinching) continue;
        seen.add(key);
        if (pinching.has(key)) inputRef.current.drag(key, x, y, 0.9);
        else {
          pinching.add(key);
          inputRef.current.grab(key, document.elementFromPoint(x, y), y, 0.95);
        }
      }
      for (const key of pinching) {
        if (seen.has(key)) continue;
        pinching.delete(key);
        inputRef.current.drop(key);
      }
      for (; cursors < 2; cursors++) {
        const cursor = cursorRefs.current[cursors];
        if (cursor) cursor.style.opacity = '0';
      }
      house.setFilterOverride(sweep);
    };

    const abort = new AbortController();
    const { signal } = abort;
    const dropAll = (): void => {
      for (const key of [...gripsRef.current.keys()]) inputRef.current.drop(key);
    };
    const onEnd = (e: PointerEvent): void => inputRef.current.drop(`p${e.pointerId}`);
    window.addEventListener('pointerup', onEnd, { signal });
    window.addEventListener('pointercancel', onEnd, { signal });
    window.addEventListener('blur', dropAll, { signal });
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        if (document.querySelector('[role="dialog"]')) return;
        const letter = e.key.toLowerCase();
        const note = NOTE_KEYS.indexOf(letter);
        const pad = '12345678'.indexOf(letter);
        if (letter === ' ' && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          unlock();
          house.togglePlay();
        } else if (letter.length === 1 && (note >= 0 || pad >= 0)) {
          unlock();
          const target = root.querySelector(`[data-hit="${note >= 0 ? `key:${note}` : `pad:${pad}`}"]`);
          inputRef.current.grab(`k${letter}`, target, 0, 0.9);
        }
      },
      { signal },
    );
    window.addEventListener('keyup', (e) => inputRef.current.drop(`k${e.key.toLowerCase()}`), { signal });

    return () => {
      abort.abort();
      dropAll();
      frameRef.current = null;
      house.onHit = null;
      house.onState = null;
      house.halt();
    };
  }, [house, frameRef, unlock]);

  const onPointerDown = (e: ReactPointerEvent): void => {
    unlock();
    const target = e.target as Element;
    if (!target.closest('[data-hit]')) return;
    // Touch captures implicitly, which would hide the key being slid onto.
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    grab(`p${e.pointerId}`, target, e.clientY, 0.95);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent): void =>
      inputRef.current.drag(`p${e.pointerId}`, e.clientX, e.clientY, 0.85);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  const shiftOctave = (by: number): void => setOctave((o) => Math.min(2, Math.max(-2, o + by)));

  return (
    <div className="mpk" ref={rootRef} onPointerDown={onPointerDown} role="group" aria-label="House MPK">
      <div className="mpk-row mpk-transport">
        <button
          type="button"
          className={`mpk-btn mpk-play ${state.playing ? 'mpk-btn--on' : ''}`}
          onClick={() => house.togglePlay()}
          aria-label={state.playing ? 'Stop beat' : 'Play beat'}
        >
          {state.playing ? <Square size={15} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
        </button>
        <button type="button" className="mpk-btn mpk-grow" onClick={() => house.cycleGroove()} aria-label={`Groove: ${HOUSE_GROOVES[state.groove].label}. Tap for the next one`}>
          {HOUSE_GROOVES[state.groove].label}
        </button>
        <div className="mpk-bpm">
          <button type="button" className="mpk-btn" onClick={() => house.setBpm(state.bpm - 1)} aria-label="Slower">
            <Minus size={14} />
          </button>
          <output aria-label="Tempo in BPM">{state.bpm}</output>
          <button type="button" className="mpk-btn" onClick={() => house.setBpm(state.bpm + 1)} aria-label="Faster">
            <Plus size={14} />
          </button>
        </div>
        <button
          type="button"
          className={`mpk-btn ${state.recording ? 'mpk-btn--rec' : ''}`}
          onClick={() => house.toggleRecord()}
          aria-pressed={state.recording}
          aria-label="Record a loop"
        >
          <Circle size={14} fill="currentColor" />
        </button>
        <button type="button" className="mpk-btn" onClick={() => house.clearLoop()} disabled={!state.hasLoop} aria-label="Clear recorded loop">
          <Trash2 size={15} />
        </button>
      </div>

      <div className="mpk-row mpk-knobs">
        {HOUSE_KNOBS.map(({ id, label }) => {
          const value = state.knobs[id];
          return (
            <div
              key={id}
              className="mpk-knob"
              data-hit={`knob:${id}`}
              role="slider"
              tabIndex={0}
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(value * 100)}
              onKeyDown={(e) => {
                const by = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05 }[e.key];
                if (by === undefined) return;
                e.preventDefault();
                setKnob(id, value + by);
              }}
            >
              <span className="mpk-dial" style={{ '--v': value } as CSSProperties} />
              <span className="mpk-knob-label">{label}</span>
            </div>
          );
        })}
      </div>

      <div className="mpk-pads">
        {HOUSE_PADS.slice(bank * 8, bank * 8 + 8).map((pad, i) => (
          <div key={i} className="mpk-pad" data-hit={`pad:${i}`} role="button" aria-label={pad.label} style={{ '--hue': pad.hue } as CSSProperties}>
            <span className="mpk-flash" />
            <span className="mpk-pad-label">{pad.label}</span>
          </div>
        ))}
      </div>

      <div className="mpk-row mpk-padctl">
        <button type="button" className={`mpk-btn mpk-grow ${bank ? 'mpk-btn--on' : ''}`} onClick={() => setBank(bank ? 0 : 1)} aria-label={`Pad bank ${bank ? 'B: chords and effects' : 'A: drums'}`}>
          Bank {bank ? 'B' : 'A'}
        </button>
        <button type="button" className={`mpk-btn mpk-grow ${state.repeat ? 'mpk-btn--on' : ''}`} onClick={() => house.toggleRepeat()} aria-pressed={state.repeat} aria-label="Note repeat">
          <Repeat size={13} /> <span className="mpk-roomy">Roll</span>
        </button>
        <button type="button" className={`mpk-btn mpk-grow ${state.bassline ? 'mpk-btn--on' : ''}`} onClick={() => house.toggleBassline()} aria-pressed={state.bassline} aria-label="Bassline with the beat">
          <span>Bass<span className="mpk-roomy">line</span></span>
        </button>
      </div>

      <div className="mpk-row mpk-sounds">
        {HOUSE_SOUNDS.map(({ id, label }) => (
          <button key={id} type="button" className={`mpk-btn mpk-grow ${state.sound === id ? 'mpk-btn--on' : ''}`} onClick={() => house.setSound(id)} aria-pressed={state.sound === id}>
            {label}
          </button>
        ))}
      </div>

      <div className="mpk-row mpk-keyctl">
        <button type="button" className="mpk-btn mpk-grow" onClick={() => house.cycleChord()} disabled={state.sound === 'bass'} aria-label={`Chord mode: ${HOUSE_CHORDS[state.chord].label}`}>
          <span className="mpk-roomy">Chord:</span> {HOUSE_CHORDS[state.chord].label}
        </button>
        <button type="button" className="mpk-btn" onClick={() => shiftOctave(-1)} disabled={octave === -2} aria-label="Octave down">
          <Minus size={14} />
        </button>
        <output className="mpk-oct" aria-label="Octave">Oct {octave > 0 ? `+${octave}` : octave}</output>
        <button type="button" className="mpk-btn" onClick={() => shiftOctave(1)} disabled={octave === 2} aria-label="Octave up">
          <Plus size={14} />
        </button>
      </div>

      <div className="mpk-keys">
        {WHITE.map((n) => (
          <div key={n} className="mpk-white" data-hit={`key:${n}`}>
            <span className="mpk-flash" />
            {n % 12 === 0 && <span className="mpk-note">C{4 + octave + n / 12}</span>}
          </div>
        ))}
        {BLACK.map(([n, left]) => (
          <div key={n} className="mpk-black" data-hit={`key:${n}`} style={{ left: `${left * 12.5}%` }}>
            <span className="mpk-flash" />
          </div>
        ))}
      </div>

      {[0, 1].map((i) => (
        <div key={i} className="mpk-cursor" ref={(el) => { cursorRefs.current[i] = el; }} />
      ))}
    </div>
  );
}
