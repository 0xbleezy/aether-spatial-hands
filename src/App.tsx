import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioWaveform,
  Box,
  Camera,
  CameraOff,
  CircleDot,
  Download,
  Eye,
  Flame,
  Hand,
  HelpCircle,
  KeyboardMusic,
  Move3d,
  Orbit,
  PenTool,
  Radio,
  RefreshCw,
  RotateCcw,
  Snowflake,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  Waves,
  Zap,
} from 'lucide-react';
import { GestureGuideModal } from './components/GestureGuideModal';
import { MpkPanel, type MpkFrameHandler } from './components/MpkPanel';
import { SpatialAudioEngine } from './engine/audio/spatialSynth';
import { HandTrackingController, type SculptorTouchMode } from './engine/tracking';
import { createSpatialEngine } from './engine/webgl/SpatialEngine';
import type {
  BiolumStateInfo,
  BlackHoleStateInfo,
  CameraStatus,
  GhostMode,
  PolytopeId,
  PortalStateInfo,
  PrismStateInfo,
  SculptorPaletteId,
  SculptorStateInfo,
  SpatialEngineAPI,
  SynthScaleId,
  TelekinesisStateInfo,
  WorldId,
} from './types/spatial';

const WORLD_TABS: ReadonlyArray<{
  id: WorldId;
  label: string;
  hint: string;
}> = [
  {
    id: 'plasma',
    label: 'Plasma',
    hint: 'Open palm swirls · Pinch black hole · 2 hands arc · Fist supernova',
  },
  {
    id: 'sculptor',
    label: 'Sculptor',
    hint: 'Pinch or drag to draw 3D neon ribbons · 2nd hand / 2 fingers orbit',
  },
  {
    id: 'synth',
    label: 'Synth',
    hint: 'Right hand plays crystalline chords · Left hand sweeps drone & shimmer',
  },
  {
    id: 'telekinesis',
    label: 'Physics',
    hint: 'Pinch to grab & fling · 2 hands scale/explode · Open palm freezes time',
  },
  {
    id: 'portal',
    label: 'Portal',
    hint: 'Swirl to open Sling-Ring · 2 hands link wormholes · Fist implodes',
  },
  {
    id: 'blackhole',
    label: 'Gravity',
    hint: 'Palm tilts disk · Pinch fires gamma jets · 2 hands merge singularities',
  },
  {
    id: 'prism',
    label: '4D Prism',
    hint: 'Right hand spins 3D · Left / pinch rotates 4th dimension · Fist morphs',
  },
  {
    id: 'biolum',
    label: 'Swarm',
    hint: 'Palm lures manta flock · Swipe scatters · Pinch DNA helix · Fist sonar',
  },
  {
    id: 'mpk',
    label: 'House MPK',
    hint: '',
  },
];

const GHOST_CYCLE: readonly GhostMode[] = ['void', 'ghost', 'mirror'];
const GHOST_LABELS: Record<GhostMode, string> = {
  void: '0%',
  ghost: '25%',
  mirror: '100%',
};

const PALETTE_CYCLE: readonly SculptorPaletteId[] = ['plasma', 'solar', 'biolum', 'prism'];
const PALETTE_META: Record<SculptorPaletteId, { label: string; gradient: string }> = {
  plasma: { label: 'Plasma', gradient: 'linear-gradient(135deg, #5ef2ff, #a855f7)' },
  solar: { label: 'Solar', gradient: 'linear-gradient(135deg, #ff5edb, #ffb347)' },
  biolum: { label: 'Biolum', gradient: 'linear-gradient(135deg, #3df5a7, #38bdf8)' },
  prism: { label: 'Prism', gradient: 'linear-gradient(135deg, #ff5e8a, #5ef2ff, #ffe066)' },
};

const SYNTH_SCALES: ReadonlyArray<{ id: SynthScaleId; label: string }> = [
  { id: 'celestial', label: 'Celestial' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'zen', label: 'Zen' },
  { id: 'cyber', label: 'Cyber' },
];

const POLYTOPE_LABELS: Record<PolytopeId, string> = {
  tesseract: 'Tesseract',
  cell24: '24-Cell',
  hyperstar: 'Hyper-Star',
};

function statusPresentation(status: CameraStatus): { label: string; dotClass: string } {
  switch (status) {
    case 'mediapipe_gpu':
      return { label: 'GPU', dotClass: 'status-dot--ok' };
    case 'mediapipe_cpu':
      return { label: 'CPU', dotClass: 'status-dot--ok' };
    case 'optical_flow':
      return { label: 'Flow', dotClass: 'status-dot--warn' };
    case 'starting':
      return { label: 'Init…', dotClass: 'status-dot--warn' };
    case 'denied':
      return { label: 'Denied', dotClass: 'status-dot--danger' };
    case 'unsupported':
      return { label: 'Touch', dotClass: 'status-dot--touch' };
    case 'stopped':
    case 'idle':
    default:
      return { label: 'Touch', dotClass: 'status-dot--touch' };
  }
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<SpatialEngineAPI | null>(null);
  const trackerRef = useRef<HandTrackingController | null>(null);
  const audioRef = useRef<SpatialAudioEngine | null>(null);
  const mpkFrameRef = useRef<MpkFrameHandler | null>(null);
  const lastFrozenRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const [world, setWorld] = useState<WorldId>('plasma');
  const [ghostMode, setGhostMode] = useState<GhostMode>('ghost');
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [muted, setMuted] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [sculptorPalette, setSculptorPalette] = useState<SculptorPaletteId>('plasma');
  const [sculptorTouchMode, setSculptorTouchMode] = useState<SculptorTouchMode>('draw');
  const [sculptorInfo, setSculptorInfo] = useState<SculptorStateInfo>({
    strokeCount: 0,
    canUndo: false,
    palette: 'plasma',
  });
  const [telekinesisInfo, setTelekinesisInfo] = useState<TelekinesisStateInfo>({
    timeFrozen: false,
    crystalCount: 14,
    grabbedCount: 0,
  });
  const [portalInfo, setPortalInfo] = useState<PortalStateInfo>({
    activePortals: 1,
    riftEnergy: 0,
  });
  const [blackHoleInfo, setBlackHoleInfo] = useState<BlackHoleStateInfo>({
    mergerActive: false,
    binaryCount: 1,
  });
  const [prismInfo, setPrismInfo] = useState<PrismStateInfo>({
    polytope: 'tesseract',
    auto4D: true,
  });
  const [biolumInfo, setBiolumInfo] = useState<BiolumStateInfo>({
    splitColonies: false,
    flockSpeed: 0,
  });
  const [synthScale, setSynthScale] = useState<SynthScaleId>('celestial');
  const [showGuide, setShowGuide] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const showToast = useCallback((message: string, durationMs = 3400) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const isCameraActive =
    cameraStatus === 'starting' ||
    cameraStatus === 'optical_flow' ||
    cameraStatus === 'mediapipe_gpu' ||
    cameraStatus === 'mediapipe_cpu';

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    video.setAttribute('webkit-playsinline', 'true');
    video.setAttribute('playsinline', 'true');
    video.muted = true;

    const audio = new SpatialAudioEngine();
    audioRef.current = audio;

    const tracker = new HandTrackingController(video, (status, errorMessage) => {
      setCameraStatus(status);
      if (errorMessage) {
        showToast(errorMessage, 4200);
      }
    });
    trackerRef.current = tracker;

    let engine: SpatialEngineAPI | null = null;
    try {
      engine = createSpatialEngine(
        canvas,
        {
          world: 'plasma',
          ghostMode: 'ghost',
          showSkeleton: true,
          sculptorPalette: 'plasma',
        },
        {
          onSupernova: (_origin, intensity) => {
            audio.playSupernova(intensity);
          },
          onCrystalCollide: (pos, impulse, hue) => {
            audio.playCrystalCollide(impulse, hue, pos.x);
          },
          onCrystalExplode: (pos) => {
            audio.playCrystalExplode(pos.x);
          },
          onSculptorChange: (info) => {
            setSculptorInfo(info);
          },
          onTelekinesisChange: (info) => {
            if (info.timeFrozen !== lastFrozenRef.current) {
              lastFrozenRef.current = info.timeFrozen;
              audio.playTimeFreeze(info.timeFrozen);
            }
            setTelekinesisInfo(info);
          },
          onPortalEvent: (kind, pos, intensity) => {
            audio.playPortalEvent(kind, pos.x, intensity);
          },
          onGravityMerger: (pos, phase, intensity) => {
            audio.playGravityMerger(phase, pos.x, intensity);
          },
          onPolytopeMorph: (polytope) => {
            audio.playPolytopeMorph(polytope);
          },
          onSonarPulse: (origin, intensity) => {
            audio.playSonarPulse(origin.x, intensity);
          },
          onPortalChange: (info) => {
            setPortalInfo(info);
          },
          onBlackHoleChange: (info) => {
            setBlackHoleInfo(info);
          },
          onPrismChange: (info) => {
            setPrismInfo(info);
          },
          onBiolumChange: (info) => {
            setBiolumInfo(info);
          },
        },
      );
      engineRef.current = engine;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'WebGL 1.0 initialization failed.';
      setWebglError(msg);
      return () => {
        tracker.dispose();
        audio.dispose();
        trackerRef.current = null;
        audioRef.current = null;
      };
    }

    const pointer = tracker.getPointerFallback();
    pointer.setActiveWorld('plasma');
    pointer.setSculptorTouchMode('draw');
    pointer.setOrbitCallback((dx, dy, zoomDelta) => {
      engine?.sculptorOrbitDelta(dx, dy, zoomDelta);
    });
    const detachPointer = pointer.attach(canvas);

    const onCanvasInteract = () => {
      audio.unlockInUserGesture();
    };
    canvas.addEventListener('pointerdown', onCanvasInteract, { passive: true });

    const syncCanvasSize = () => {
      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      engine?.resize(w, h);
    };
    syncCanvasSize();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          engine?.resize(width, height);
        }
      });
      resizeObserver.observe(canvas);
    }
    window.addEventListener('resize', syncCanvasSize, { passive: true });
    window.addEventListener('orientationchange', syncCanvasSize, { passive: true });

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (tracker.isCameraRunning() || tracker.getStatus() === 'starting') {
          tracker.stopCamera();
        }
        audio.suspend();
      } else {
        audio.resume();
      }
    };
    const handlePageHide = () => {
      tracker.stopCamera();
      audio.suspend();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      const dt = Math.min(Math.max((now - lastTime) * 0.001, 0.001), 0.05);
      lastTime = now;
      const frame = tracker.update(now, dt);
      mpkFrameRef.current?.(frame);
      const audioSnapshot = audio.update(frame);
      engine?.updateAndRender(frame, audioSnapshot);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('resize', syncCanvasSize);
      window.removeEventListener('orientationchange', syncCanvasSize);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointerdown', onCanvasInteract);
      detachPointer();
      pointer.setOrbitCallback(null);
      tracker.dispose();
      audio.dispose();
      engine?.dispose();
      trackerRef.current = null;
      audioRef.current = null;
      engineRef.current = null;
    };
  }, [showToast]);

  const handleSelectWorld = useCallback((nextWorld: WorldId) => {
    audioRef.current?.unlockInUserGesture();
    setWorld(nextWorld);
    engineRef.current?.setWorld(nextWorld);
    audioRef.current?.setWorld(nextWorld);
    trackerRef.current?.getPointerFallback().setActiveWorld(nextWorld);
  }, []);

  const unlockAudio = useCallback(() => audioRef.current?.unlockInUserGesture(), []);

  const handleToggleCamera = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    const tracker = trackerRef.current;
    if (!tracker) return;
    if (tracker.isCameraRunning() || tracker.getStatus() === 'starting') {
      tracker.stopCamera();
      showToast('Camera stopped & tracks released', 2000);
    } else {
      tracker.startCameraInUserGesture();
    }
  }, [showToast]);

  const handleCycleGhost = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    setGhostMode((prev) => {
      const next = GHOST_CYCLE[(GHOST_CYCLE.indexOf(prev) + 1) % GHOST_CYCLE.length];
      engineRef.current?.setGhostMode(next);
      return next;
    });
  }, []);

  const handleToggleSkeleton = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    setShowSkeleton((prev) => {
      const next = !prev;
      engineRef.current?.setShowSkeleton(next);
      return next;
    });
  }, []);

  const handleToggleMute = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.unlockInUserGesture();
    setMuted((prev) => {
      const next = !prev;
      audio.setMuted(next);
      return next;
    });
  }, []);

  const handleSupernova = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.triggerSupernova({ x: 0, y: 0, z: 0 });
  }, []);

  const handleCyclePalette = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    setSculptorPalette((prev) => {
      const next = PALETTE_CYCLE[(PALETTE_CYCLE.indexOf(prev) + 1) % PALETTE_CYCLE.length];
      engineRef.current?.setSculptorPalette(next);
      return next;
    });
  }, []);

  const handleToggleSculptorMode = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    setSculptorTouchMode((prev) => {
      const next: SculptorTouchMode = prev === 'draw' ? 'orbit' : 'draw';
      trackerRef.current?.getPointerFallback().setSculptorTouchMode(next);
      return next;
    });
  }, []);

  const handleSculptorUndo = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.sculptorUndo();
  }, []);

  const handleSculptorClear = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.sculptorClear();
  }, []);

  const handleExportPNG = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    const dataUrl = engineRef.current?.exportPNG();
    if (!dataUrl) {
      showToast('Unable to export PNG right now');
      return;
    }
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `aether-sculpture-${Date.now()}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast('Sculpture PNG exported', 2200);
  }, [showToast]);

  const handleSelectScale = useCallback((scale: SynthScaleId) => {
    audioRef.current?.unlockInUserGesture();
    setSynthScale(scale);
    audioRef.current?.setScale(scale);
  }, []);

  const handleToggleFreeze = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.telekinesisToggleFreeze();
  }, []);

  const handleResetCrystals = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.telekinesisReset();
  }, []);

  const handlePortalConjure = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.portalConjureDemo();
  }, []);

  const handlePortalImplode = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.portalImplode();
  }, []);

  const handleBlackHoleMerger = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.blackHoleTriggerMerger();
  }, []);

  const handlePrismMorph = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.prismCyclePolytope();
  }, []);

  const handlePrismAuto4D = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.prismToggleAuto4D();
  }, []);

  const handleBiolumSonar = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.biolumSonarPulse();
  }, []);

  const handleBiolumColonies = useCallback(() => {
    audioRef.current?.unlockInUserGesture();
    engineRef.current?.biolumToggleColonies();
  }, []);

  const statusUI = statusPresentation(cameraStatus);
  const activeTabMeta = WORLD_TABS.find((t) => t.id === world) ?? WORLD_TABS[0];

  const videoClassName = isCameraActive
    ? `camera-video camera-video--${ghostMode}`
    : 'camera-video camera-video--inactive';

  return (
    <div className="spatial-shell">
      {/* Always-mounted iOS Safari video feed */}
      <video
        ref={videoRef}
        className={videoClassName}
        playsInline
        muted
        autoPlay
        aria-hidden="true"
      />

      {/* Single WebGL 1.0 Canvas */}
      <canvas ref={canvasRef} className="spatial-canvas" aria-label="AETHER 3D Spatial Playground" />

      {/* Minimal Floating Glass HUD */}
      <div className="hud-layer">
        <div>
          <header className="hud-top">
            <div className="glass-pill brand-pill" role="status" aria-live="polite">
              <span className={`status-dot ${statusUI.dotClass}`} />
              <span className="brand-name">AETHER</span>
              <span className="status-sep" />
              <span className="status-label">{statusUI.label}</span>
            </div>

            <div className="hud-group">
              <button
                type="button"
                className={`glass-pill ${
                  isCameraActive ? 'glass-pill--camera-stop' : 'glass-pill--camera-start'
                }`}
                onClick={handleToggleCamera}
                aria-label={isCameraActive ? 'Stop camera immediately' : 'Enable hand tracking camera'}
              >
                {isCameraActive ? (
                  <>
                    <span className="live-rec-dot" />
                    <CameraOff size={14} />
                    <span>Stop</span>
                  </>
                ) : (
                  <>
                    <Camera size={14} />
                    <span>Camera</span>
                  </>
                )}
              </button>

              <button
                type="button"
                className={`glass-pill ${ghostMode !== 'void' ? 'glass-pill--active' : ''}`}
                onClick={handleCycleGhost}
                aria-label={`Ghost camera overlay: ${ghostMode} (${GHOST_LABELS[ghostMode]})`}
                title={`Overlay: ${ghostMode} (${GHOST_LABELS[ghostMode]})`}
              >
                <Eye size={14} />
                <span className="ghost-badge">{GHOST_LABELS[ghostMode]}</span>
              </button>

              <button
                type="button"
                className={`glass-pill glass-pill--icon ${showSkeleton ? 'glass-pill--active' : ''}`}
                onClick={handleToggleSkeleton}
                aria-label={showSkeleton ? 'Hide 21-joint hand skeleton' : 'Show 21-joint hand skeleton'}
                aria-pressed={showSkeleton}
                title="Toggle 21-joint skeleton"
              >
                <Hand size={15} />
              </button>

              <button
                type="button"
                className={`glass-pill glass-pill--icon ${!muted ? 'glass-pill--active' : ''}`}
                onClick={handleToggleMute}
                aria-label={muted ? 'Unmute spatial audio' : 'Mute spatial audio'}
                aria-pressed={!muted}
                title={muted ? 'Unmute audio' : 'Mute audio'}
              >
                {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>

              <button
                type="button"
                className="glass-pill glass-pill--icon"
                onClick={() => {
                  audioRef.current?.unlockInUserGesture();
                  setShowGuide(true);
                }}
                aria-label="Open gesture controls guide"
                title="Gesture guide"
              >
                <HelpCircle size={15} />
              </button>
            </div>
          </header>

          {webglError && (
            <div className="hud-toast" role="alert">
              WebGL Error: {webglError}
            </div>
          )}

          {toast && !webglError && (
            <div className="hud-toast" role="status">
              {toast}
            </div>
          )}
        </div>

        <footer className={`hud-bottom ${world === 'mpk' ? 'hud-bottom--mpk' : ''}`}>
          {world === 'mpk' && audioRef.current && (
            <MpkPanel house={audioRef.current.house} unlock={unlockAudio} frameRef={mpkFrameRef} />
          )}

          {/* World-specific quick controls */}
          <div className="world-actions">
            {world === 'plasma' && (
              <button
                type="button"
                className="action-chip"
                onClick={handleSupernova}
                aria-label="Trigger plasma supernova shockwave"
              >
                <Zap size={13} />
                <span>Supernova</span>
              </button>
            )}

            {world === 'sculptor' && (
              <>
                <button
                  type="button"
                  className={`action-chip ${sculptorTouchMode === 'orbit' ? 'action-chip--active' : ''}`}
                  onClick={handleToggleSculptorMode}
                  aria-label={`Switch touch mode to ${sculptorTouchMode === 'draw' ? 'orbit' : 'draw'}`}
                >
                  {sculptorTouchMode === 'draw' ? <PenTool size={13} /> : <Move3d size={13} />}
                  <span>{sculptorTouchMode === 'draw' ? 'Draw' : 'Orbit'}</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleCyclePalette}
                  aria-label={`Sculptor palette: ${PALETTE_META[sculptorPalette].label}`}
                >
                  <span
                    className="palette-swatch"
                    style={{ background: PALETTE_META[sculptorPalette].gradient }}
                  />
                  <span>{PALETTE_META[sculptorPalette].label}</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleSculptorUndo}
                  disabled={!sculptorInfo.canUndo}
                  aria-label="Undo last 3D ribbon stroke"
                >
                  <Undo2 size={13} />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleSculptorClear}
                  disabled={sculptorInfo.strokeCount === 0}
                  aria-label="Clear 3D sculpture"
                >
                  <Trash2 size={13} />
                  <span>Clear</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleExportPNG}
                  aria-label="Export sculpture as PNG"
                >
                  <Download size={13} />
                  <span>PNG</span>
                </button>
              </>
            )}

            {world === 'synth' &&
              SYNTH_SCALES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`action-chip ${synthScale === item.id ? 'action-chip--active' : ''}`}
                  onClick={() => handleSelectScale(item.id)}
                  aria-pressed={synthScale === item.id}
                >
                  <span>{item.label}</span>
                </button>
              ))}

            {world === 'telekinesis' && (
              <>
                <button
                  type="button"
                  className={`action-chip ${telekinesisInfo.timeFrozen ? 'action-chip--frozen' : ''}`}
                  onClick={handleToggleFreeze}
                  aria-pressed={telekinesisInfo.timeFrozen}
                >
                  <Snowflake size={13} />
                  <span>{telekinesisInfo.timeFrozen ? 'Frozen' : 'Freeze'}</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleResetCrystals}
                  aria-label="Respawn all crystals"
                >
                  <RotateCcw size={13} />
                  <span>Respawn</span>
                </button>
              </>
            )}

            {world === 'portal' && (
              <>
                <button
                  type="button"
                  className={`action-chip ${portalInfo.activePortals >= 2 ? 'action-chip--active' : ''}`}
                  onClick={handlePortalConjure}
                  aria-label="Conjure dual linked Eldritch portals"
                >
                  <Flame size={13} />
                  <span>Dual Portals</span>
                </button>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handlePortalImplode}
                  aria-label="Implode active portals"
                >
                  <Zap size={13} />
                  <span>Implode</span>
                </button>
              </>
            )}

            {world === 'blackhole' && (
              <button
                type="button"
                className={`action-chip ${blackHoleInfo.mergerActive ? 'action-chip--active' : ''}`}
                onClick={handleBlackHoleMerger}
                aria-label="Trigger binary black hole merger"
              >
                <CircleDot size={13} />
                <span>{blackHoleInfo.mergerActive ? 'Merging…' : 'Binary Merger'}</span>
              </button>
            )}

            {world === 'prism' && (
              <>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handlePrismMorph}
                  aria-label={`Morph 4D polytope, current: ${POLYTOPE_LABELS[prismInfo.polytope]}`}
                >
                  <Box size={13} />
                  <span>{POLYTOPE_LABELS[prismInfo.polytope]}</span>
                </button>
                <button
                  type="button"
                  className={`action-chip ${prismInfo.auto4D ? 'action-chip--active' : ''}`}
                  onClick={handlePrismAuto4D}
                  aria-pressed={prismInfo.auto4D}
                >
                  <RefreshCw size={13} />
                  <span>Auto 4D</span>
                </button>
              </>
            )}

            {world === 'biolum' && (
              <>
                <button
                  type="button"
                  className="action-chip"
                  onClick={handleBiolumSonar}
                  aria-label="Emit bioluminescent sonar wave"
                >
                  <Radio size={13} />
                  <span>Sonar</span>
                </button>
                <button
                  type="button"
                  className={`action-chip ${biolumInfo.splitColonies ? 'action-chip--active' : ''}`}
                  onClick={handleBiolumColonies}
                  aria-pressed={biolumInfo.splitColonies}
                >
                  <Waves size={13} />
                  <span>{biolumInfo.splitColonies ? 'Rivals On' : 'Split Colonies'}</span>
                </button>
              </>
            )}
          </div>

          {activeTabMeta.hint && <div className="gesture-hint-bar">{activeTabMeta.hint}</div>}

          {/* Floating 9-world glass dock: two rows upright, one in landscape */}
          <nav className="world-dock" aria-label="Spatial Worlds">
            {WORLD_TABS.map((tab) => {
              const active = world === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-world={tab.id}
                  className={`world-tab ${active ? 'world-tab--active' : ''}`}
                  onClick={() => handleSelectWorld(tab.id)}
                  aria-current={active ? 'page' : undefined}
                >
                  {tab.id === 'plasma' && <Sparkles size={13} />}
                  {tab.id === 'sculptor' && <PenTool size={13} />}
                  {tab.id === 'synth' && <AudioWaveform size={13} />}
                  {tab.id === 'telekinesis' && <Orbit size={13} />}
                  {tab.id === 'portal' && <Flame size={13} />}
                  {tab.id === 'blackhole' && <CircleDot size={13} />}
                  {tab.id === 'prism' && <Box size={13} />}
                  {tab.id === 'biolum' && <Waves size={13} />}
                  {tab.id === 'mpk' && <KeyboardMusic size={13} />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </footer>
      </div>

      {showGuide && <GestureGuideModal world={world} onClose={() => setShowGuide(false)} />}
    </div>
  );
}
