import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { CameraStatus, HandState, TrackingFrame, Vec3 } from '../../types/spatial';
import {
  HandKinematics,
  clamp,
  createHandState,
  easeFactor,
  vec3,
  type Handedness,
} from './handPoseSynth';
import { Vec3OneEuroFilter } from './oneEuroFilter';
import { OpticalFlowTracker } from './opticalFlowTracker';
import { PointerFallbackController } from './pointerFallback';

type Delegate = 'GPU' | 'CPU';

// Keep in step with the installed @mediapipe/tasks-vision version: the JS glue
// and the WASM binary must match exactly.
const WASM_BASES = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm',
  'https://unpkg.com/@mediapipe/tasks-vision@0.10.35/wasm',
] as const;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

/** Landmark depth -> tracking z (negative = nearer camera, matching spatial.ts & WebGL). */
const DEPTH_GAIN = 3;
/** Inverts DEPTH_GAIN for metric distances, damped because depth is noisy. */
const METRIC_Z = (2 / Math.abs(DEPTH_GAIN)) * 0.7;

const PINCH_ENGAGE = 0.36;
const PINCH_RELEASE = 0.48;
/** A closing fist also brings thumb and index together; require index reach. */
const PINCH_MIN_INDEX_REACH = 0.62;
const FIST_ENGAGE = 0.7;
const FIST_RELEASE = 0.45;
const FIST_COOLDOWN_MS = 700;
const FIST_MIN_AGE_MS = 200;
const OPEN_ENGAGE = 0.65;
const OPEN_RELEASE = 0.56;

const LOST_GRACE_MS = 160;
const MATCH_DISTANCE = 0.9;
const CHASE_TAU = 0.022;
const MAX_LEAD = 0.05;

interface Detection {
  joints: Vec3[];
  palmX: number;
  palmY: number;
  palmScale: number;
  handedness: Handedness;
  score: number;
}

/** One persistent camera hand: filtering, gesture state and kinematics. */
class HandTrack {
  readonly hand: HandState;
  /** Positive = right hand, negative = left; accumulated across detections. */
  handednessVote = 0;
  private readonly filters = Array.from({ length: 21 }, () => new Vec3OneEuroFilter());
  private readonly kinematics = new HandKinematics();
  private bornMs = 0;
  private lastSeenMs = -Infinity;
  private lastFistMs = -Infinity;
  private confidence = 0;

  constructor(id: number) {
    this.hand = createHandState(id, 'Right', 'mediapipe');
  }

  get active(): boolean {
    return this.hand.active;
  }

  /** Predicted palm position, so fast throws still match their own track. */
  matchCost(detection: Detection, nowMs: number): number {
    const { palmCenter, palmVelocity, handedness } = this.hand;
    const age = clamp((nowMs - this.lastSeenMs) / 1000, 0, 0.1);
    const d = Math.hypot(
      detection.palmX - (palmCenter.x + palmVelocity.x * age * 0.7),
      detection.palmY - (palmCenter.y + palmVelocity.y * age * 0.7),
    );
    return d > MATCH_DISTANCE ? Infinity : d + (handedness === detection.handedness ? 0 : 0.25);
  }

  begin(handedness: Handedness, nowMs: number): void {
    this.reset();
    this.hand.handedness = handedness;
    this.hand.active = true;
    this.handednessVote = handedness === 'Right' ? 1 : -1;
    this.bornMs = nowMs;
    this.lastSeenMs = nowMs;
  }

  observe(detection: Detection, nowMs: number): void {
    const dt = (nowMs - this.lastSeenMs) / 1000;
    const isFirst = this.lastSeenMs === this.bornMs && this.confidence === 0;
    for (let i = 0; i < 21; i++) {
      const raw = detection.joints[i];
      const filtered = this.filters[i].filter(raw.x, raw.y, raw.z, dt);
      if (isFirst) {
        const joint = this.hand.joints[i];
        joint.x = filtered.x;
        joint.y = filtered.y;
        joint.z = filtered.z;
      }
    }
    this.lastSeenMs = nowMs;
    this.confidence = clamp(detection.score, 0.3, 1);
    const weight = 0.3 + detection.score;
    this.handednessVote = clamp(
      this.handednessVote + (detection.handedness === 'Right' ? weight : -weight),
      -6,
      6,
    );
  }

  /** Runs every render frame, keeping motion fluid between camera frames. */
  advance(nowMs: number, dt: number, aspect: number): void {
    const age = (nowMs - this.lastSeenMs) / 1000;
    if (age * 1000 > LOST_GRACE_MS) {
      this.reset();
      return;
    }
    // Leading by the chase time constant cancels the lag the chase adds.
    const lead = Math.min(Math.max(age, 0) + CHASE_TAU, MAX_LEAD);
    const k = easeFactor(dt, CHASE_TAU);
    for (let i = 0; i < 21; i++) {
      const { value, velocity } = this.filters[i];
      const joint = this.hand.joints[i];
      joint.x += (value.x + velocity.x * lead - joint.x) * k;
      joint.y += (value.y + velocity.y * lead - joint.y) * k;
      joint.z = clamp(joint.z + (value.z - joint.z) * k, -1, 1);
    }
    this.hand.confidence = this.confidence * (1 - clamp((age * 1000) / LOST_GRACE_MS, 0, 1) * 0.6);
    this.kinematics.update(this.hand, aspect, nowMs, dt);
    this.updateGesture(nowMs, aspect);
  }

  reset(): void {
    const hand = this.hand;
    hand.active = false;
    hand.confidence = 0;
    hand.isPinching = hand.isFist = hand.isOpenPalm = hand.justTriggeredFist = false;
    hand.pinchStrength = hand.fistStrength = hand.openness = 0;
    hand.gesture = 'none';
    this.confidence = 0;
    this.handednessVote = 0;
    this.lastSeenMs = -Infinity;
    this.kinematics.reset(hand);
    for (const filter of this.filters) filter.reset();
  }

  private updateGesture(nowMs: number, aspect: number): void {
    const hand = this.hand;
    const j = hand.joints;
    const scale = palmScale(j, aspect);
    const palm = hand.palmCenter;

    let reachSum = 0;
    let curlSum = 0;
    let extended = 0;
    let indexReach = 0;
    let indexExtended = false;
    for (let f = 0; f < 4; f++) {
      const tip = j[8 + f * 4];
      const reach = metricDistance(tip, palm, aspect) / scale;
      // Tip-to-wrist over PIP-to-wrist: ~1.4 when straight, ~0.65 when curled.
      const curl =
        metricDistance(tip, j[0], aspect) /
        Math.max(0.01, metricDistance(j[6 + f * 4], j[0], aspect));
      reachSum += reach;
      curlSum += curl;
      const straight = curl > 1.14;
      if (straight) extended++;
      if (f === 0) {
        indexReach = reach;
        indexExtended = straight;
      }
    }
    const reach = reachSum / 4;
    const curl = curlSum / 4;

    const fistByReach = clamp((0.95 - reach) / 0.5, 0, 1);
    const fistByCurl = clamp((1.08 - curl) / 0.34, 0, 1);
    hand.fistStrength = fistByReach * 0.5 + fistByCurl * 0.5;
    const wasFist = hand.isFist;
    hand.isFist = wasFist
      ? hand.fistStrength > FIST_RELEASE
      : hand.fistStrength > FIST_ENGAGE && indexReach < 0.72;
    hand.justTriggeredFist = false;
    if (
      hand.isFist &&
      !wasFist &&
      nowMs - this.bornMs > FIST_MIN_AGE_MS &&
      nowMs - this.lastFistMs > FIST_COOLDOWN_MS
    ) {
      hand.justTriggeredFist = true;
      this.lastFistMs = nowMs;
    }

    const pinchRatio = metricDistance(j[4], j[8], aspect) / scale;
    const canPinch = !hand.isFist && indexReach > PINCH_MIN_INDEX_REACH;
    hand.isPinching =
      !hand.isFist &&
      (hand.isPinching ? pinchRatio < PINCH_RELEASE : canPinch && pinchRatio < PINCH_ENGAGE);
    hand.pinchStrength =
      canPinch || hand.isPinching ? clamp((0.85 - pinchRatio) / (0.85 - 0.22), 0, 1) : 0;

    const splay = metricDistance(j[8], j[20], aspect) / scale;
    const reachOpen = clamp((reach - 0.6) / 0.65, 0, 1);
    const splayOpen = clamp((splay - 0.45) / 0.65, 0, 1);
    hand.openness = reachOpen * (0.5 + 0.5 * splayOpen);
    hand.isOpenPalm =
      extended === 4 &&
      !hand.isPinching &&
      !hand.isFist &&
      hand.openness > (hand.isOpenPalm ? OPEN_RELEASE : OPEN_ENGAGE);

    hand.gesture = hand.isFist
      ? 'fist'
      : hand.isPinching
        ? 'pinch'
        : hand.isOpenPalm
          ? 'open_palm'
          : indexExtended && extended === 1
            ? 'point'
            : 'none';
  }
}

/**
 * Width of the camera frame in screen-height units. Landmark depth is relative
 * to the frame width, which the cover crop does not change.
 */
let depthAspect = 4 / 3;

/** Distance in aspect-corrected units, so it is identical in every direction. */
function metricDistance(a: Vec3, b: Vec3, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y, (a.z - b.z) * depthAspect * METRIC_Z);
}

/**
 * Wrist-to-middle-knuckle length. Knuckle width stands in when the palm is
 * foreshortened (fingers pointing at the camera).
 */
function palmScale(joints: Vec3[], aspect: number): number {
  return Math.max(
    metricDistance(joints[0], joints[9], aspect),
    metricDistance(joints[5], joints[17], aspect) * 1.15,
    0.02,
  );
}

function createDetection(): Detection {
  return {
    joints: Array.from({ length: 21 }, () => vec3()),
    palmX: 0,
    palmY: 0,
    palmScale: 0,
    handedness: 'Right',
    score: 0,
  };
}

function describeCameraError(error: unknown): { status: CameraStatus; message: string } {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        status: 'denied',
        message: 'Camera access was denied. Allow it in Safari settings, or play with touch.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return { status: 'unsupported', message: 'No camera was found. Touch and mouse still work.' };
    case 'SecurityError':
      return { status: 'unsupported', message: 'The camera requires a secure (HTTPS) page.' };
    default:
      // NotReadableError, AbortError, ...: usually another app; worth retrying.
      return { status: 'stopped', message: 'The camera could not start. Please try again.' };
  }
}

export class HandTrackingController {
  private status: CameraStatus = 'idle';
  private stream: MediaStream | null = null;
  /** Bumped on every start/stop; async work from older sessions is discarded. */
  private sessionToken = 0;
  private disposed = false;

  private landmarker: HandLandmarker | null = null;
  private delegate: Delegate = 'GPU';
  private landmarkerLoad: Promise<void> | null = null;
  private gpuBroken = false;
  private hasInferred = false;
  private inferenceErrors = 0;
  private lastVideoTime = -1;
  private lastTimestampMs = 0;
  private inferenceCostMs = 0;
  private nextInferenceMs = 0;
  private lastPlayAttemptMs = 0;

  private readonly tracks: readonly [HandTrack, HandTrack] = [new HandTrack(1), new HandTrack(2)];
  private readonly detections: readonly [Detection, Detection] = [
    createDetection(),
    createDetection(),
  ];
  private readonly cameraHands: HandState[] = [];
  private readonly opticalFlow = new OpticalFlowTracker();
  private readonly pointer = new PointerFallbackController();
  private hadTwoHands = false;
  private readonly frame: TrackingFrame = {
    timestamp: 0,
    dt: 0,
    hands: [],
    leftHand: null,
    rightHand: null,
    twoHandDistance: 0,
    twoHandDeltaDistance: 0,
    twoHandMidpoint: vec3(),
    twoHandAngle: 0,
    isTwoHandArcActive: false,
    trackingMode: 'idle',
  };

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onStatusChange: (status: CameraStatus, errorMessage?: string) => void,
  ) {}

  /**
   * Must be called directly from a tap / click handler. Deliberately not async:
   * Safari only honours the user activation if getUserMedia runs synchronously.
   */
  startCameraInUserGesture(): void {
    if (this.disposed || this.status === 'starting' || this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus('unsupported', 'This browser cannot open the camera. Touch still works.');
      return;
    }
    let request: Promise<MediaStream>;
    try {
      request = navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      });
    } catch (error) {
      request = Promise.reject(error);
    }
    const token = ++this.sessionToken;
    this.setStatus('starting');
    request
      .then((stream) => {
        if (token !== this.sessionToken) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        this.onStream(stream, token);
      })
      .catch((error: unknown) => {
        if (token !== this.sessionToken) return;
        this.releaseStream();
        const { status, message } = describeCameraError(error);
        this.setStatus(status, message);
      });
  }

  /** Fully releases the camera; the iOS recording indicator turns off. */
  stopCamera(): void {
    this.sessionToken++;
    this.releaseStream();
    this.resetTracking();
    this.setStatus('stopped');
  }

  /** Call once per animation frame. The returned frame is reused. */
  update(nowMs: number, dt: number): TrackingFrame {
    const step = clamp(dt, 1 / 240, 0.1);
    const running = this.stream !== null;
    if (running) {
      this.keepVideoPlaying(nowMs);
      this.runInference(nowMs);
    }

    const cameraHands = this.cameraHands;
    cameraHands.length = 0;
    const screenAspect = this.screenAspect();
    for (const track of this.tracks) {
      if (!track.active) continue;
      track.advance(nowMs, step, screenAspect);
      if (track.active) cameraHands.push(track.hand);
    }

    // Always advanced, so a virtual pulse is consumed even if unused.
    const pointerHands = this.pointer.getHands(nowMs, step);

    let hands = cameraHands;
    let mode: TrackingFrame['trackingMode'] = running ? 'mediapipe' : 'idle';
    if (cameraHands.length > 0) {
      // A virtual fist (UI button / double tap) still fires from a camera hand.
      if (pointerHands.some((hand) => hand.justTriggeredFist)) {
        cameraHands[0].justTriggeredFist = true;
      }
    } else if (pointerHands.length > 0) {
      // Deliberate touches outrank the motion estimate, which also picks up
      // the phone being jolted by those same touches.
      hands = pointerHands;
      mode = 'pointer';
    } else if (running && !this.hasInferred) {
      hands = this.opticalFlow.update(this.video, nowMs, step, screenAspect);
      mode = 'optical_flow';
    }
    return this.composeFrame(hands, mode, nowMs, dt, screenAspect);
  }

  getPointerFallback(): PointerFallbackController {
    return this.pointer;
  }

  isCameraRunning(): boolean {
    return this.stream !== null;
  }

  getStatus(): CameraStatus {
    return this.status;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; // Set first: no status callbacks into a dead UI.
    this.stopCamera();
    this.closeLandmarker();
    this.pointer.dispose();
  }

  // ---- Camera --------------------------------------------------------------

  private setStatus(status: CameraStatus, message?: string): void {
    if (status === this.status && message === undefined) return;
    this.status = status;
    if (!this.disposed) this.onStatusChange(status, message);
  }

  private onStream(stream: MediaStream, token: number): void {
    this.stream = stream;
    for (const track of stream.getTracks()) {
      // Fires when iOS revokes the camera, not on our own track.stop().
      track.addEventListener('ended', () => {
        if (token !== this.sessionToken) return;
        this.stopCamera();
        this.setStatus('stopped', 'The camera was interrupted. Tap to start it again.');
      });
    }
    const video = this.video;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    video.play().catch(() => {});
    this.resetTracking();
    this.setStatus('optical_flow');
    this.ensureLandmarker();
  }

  private releaseStream(): void {
    const stream = this.stream;
    this.stream = null;
    if (stream) for (const track of stream.getTracks()) track.stop();
    this.video.pause();
    this.video.srcObject = null;
  }

  private keepVideoPlaying(nowMs: number): void {
    // iOS pauses inline video after backgrounding and Control Centre.
    if (!this.video.paused || nowMs - this.lastPlayAttemptMs < 1000) return;
    this.lastPlayAttemptMs = nowMs;
    this.video.play().catch(() => {});
  }

  private videoAspect(): number {
    const { videoWidth, videoHeight } = this.video;
    return videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : 4 / 3;
  }

  private screenAspect(): number {
    return this.pointer.getViewportAspect() || this.videoAspect();
  }

  private resetTracking(): void {
    for (const track of this.tracks) track.reset();
    this.cameraHands.length = 0;
    this.opticalFlow.reset();
    this.hasInferred = false;
    this.inferenceErrors = 0;
    this.lastVideoTime = -1;
    this.nextInferenceMs = 0;
    this.hadTwoHands = false;
  }

  // ---- MediaPipe -----------------------------------------------------------

  private ensureLandmarker(): void {
    if (this.landmarker || this.landmarkerLoad || this.disposed) return;
    this.landmarkerLoad = this.loadLandmarker()
      .catch((error: unknown) => {
        // Optical flow and touch keep working; the next camera start retries.
        console.warn('AETHER: MediaPipe unavailable, staying on optical flow.', error);
      })
      .finally(() => {
        this.landmarkerLoad = null;
      });
  }

  private async loadLandmarker(): Promise<void> {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const delegates: Delegate[] = this.gpuBroken ? ['CPU'] : ['GPU', 'CPU'];
    let lastError: unknown = new Error('No MediaPipe CDN reachable');
    for (const base of WASM_BASES) {
      let fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
      try {
        fileset = await FilesetResolver.forVisionTasks(base);
        // Probing the loader tells a dead CDN apart from a failed delegate.
        const probe = await fetch(fileset.wasmLoaderPath);
        if (!probe.ok) throw new Error(`MediaPipe WASM HTTP ${probe.status}`);
      } catch (error) {
        lastError = error;
        continue;
      }
      for (const delegate of delegates) {
        if (this.disposed) return;
        try {
          const landmarker = await HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate },
            numHands: 2,
            runningMode: 'VIDEO',
            minHandDetectionConfidence: 0.45,
            minHandPresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
          if (this.disposed) {
            landmarker.close();
            return;
          }
          this.landmarker = landmarker;
          this.delegate = delegate;
          this.lastTimestampMs = 0;
          this.inferenceErrors = 0;
          this.inferenceCostMs = 0;
          return;
        } catch (error) {
          lastError = error;
        }
      }
    }
    throw lastError;
  }

  private closeLandmarker(): void {
    const landmarker = this.landmarker;
    this.landmarker = null;
    try {
      landmarker?.close();
    } catch {
      // A landmarker whose graph has failed may also throw on close.
    }
  }

  private runInference(nowMs: number): void {
    const { landmarker, video } = this;
    if (!landmarker || video.readyState < 2 || video.videoWidth === 0) return;
    if (video.currentTime === this.lastVideoTime || nowMs < this.nextInferenceMs) return;
    this.lastVideoTime = video.currentTime;
    // MediaPipe rejects timestamps that do not strictly increase.
    const timestamp = Math.max(this.lastTimestampMs + 1, Math.round(nowMs));
    this.lastTimestampMs = timestamp;

    const startedMs = performance.now();
    let result: HandLandmarkerResult;
    try {
      result = landmarker.detectForVideo(video, timestamp);
    } catch (error) {
      this.onInferenceError(error);
      return;
    }
    const cost = performance.now() - startedMs;
    this.inferenceErrors = 0;
    if (this.hasInferred) {
      this.inferenceCostMs += (cost - this.inferenceCostMs) * 0.15;
      // On slow devices, leave the main thread at least half of each interval.
      this.nextInferenceMs = this.inferenceCostMs > 22 ? nowMs + this.inferenceCostMs * 2 : 0;
    } else {
      // The first call compiles shaders; its cost is not representative.
      this.hasInferred = true;
      this.opticalFlow.reset();
      this.setStatus(this.delegate === 'GPU' ? 'mediapipe_gpu' : 'mediapipe_cpu');
    }
    this.ingest(result, nowMs);
  }

  private onInferenceError(error: unknown): void {
    this.inferenceErrors++;
    // Before the first success a GPU failure is final; afterwards allow a few.
    if (this.hasInferred && this.inferenceErrors < 4) return;
    console.warn(`AETHER: MediaPipe ${this.delegate} inference failed.`, error);
    const wasGpu = this.delegate === 'GPU';
    this.closeLandmarker();
    for (const track of this.tracks) track.reset();
    this.hasInferred = false;
    this.inferenceErrors = 0;
    this.setStatus('optical_flow');
    if (wasGpu) {
      this.gpuBroken = true;
      this.ensureLandmarker();
    }
  }

  /** Converts landmarks, drops duplicates and assigns detections to tracks. */
  private ingest(result: HandLandmarkerResult, nowMs: number): void {
    // The video is shown with object-fit: cover, so a phone crops its sides.
    // Apply the same crop here or joints drift away from the mirrored hand.
    const videoAspect = this.videoAspect();
    const aspect = this.screenAspect();
    const coverX = Math.max(1, videoAspect / aspect);
    const coverY = Math.max(1, aspect / videoAspect);
    depthAspect = Math.max(videoAspect, aspect);
    let count = 0;
    for (let i = 0; i < result.landmarks.length && count < 2; i++) {
      const landmarks = result.landmarks[i];
      if (landmarks.length < 21) continue;
      const detection = this.detections[count];
      for (let k = 0; k < 21; k++) {
        const lm = landmarks[k];
        const joint = detection.joints[k];
        joint.x = (0.5 - lm.x) * 2 * coverX;
        joint.y = (0.5 - lm.y) * 2 * coverY;
        joint.z = clamp(lm.z * DEPTH_GAIN, -1, 1);
      }
      const j = detection.joints;
      detection.palmX = (j[0].x + j[5].x + j[9].x + j[13].x + j[17].x) / 5;
      detection.palmY = (j[0].y + j[5].y + j[9].y + j[13].y + j[17].y) / 5;
      detection.palmScale = palmScale(j, aspect);
      // Verified against 0.10.35: for unflipped frames the Tasks API already
      // reports the person's real hand (unlike the legacy Solutions API), and
      // mirroring only moves it on screen. Swapping here would be wrong.
      const category = result.handedness[i]?.[0];
      detection.handedness = category?.categoryName === 'Left' ? 'Left' : 'Right';
      detection.score = category?.score ?? 0.5;
      if (count === 1) {
        const first = this.detections[0];
        const gap = Math.hypot(
          (detection.palmX - first.palmX) * aspect,
          detection.palmY - first.palmY,
        );
        // MediaPipe sometimes reports the same hand twice.
        if (gap < 0.4 * Math.max(detection.palmScale, first.palmScale)) continue;
      }
      count++;
    }
    this.assign(count, nowMs);
    this.settleHandedness();
  }

  /** Optimal assignment; with two slots that is a choice of two pairings. */
  private assign(count: number, nowMs: number): void {
    if (count === 0) return;
    const [a, b] = this.tracks;
    const [d0, d1] = this.detections;
    const cost = (track: HandTrack, detection: Detection): number =>
      track.active ? track.matchCost(detection, nowMs) : Infinity;
    // Any real match beats an unmatched pair, then the smaller distance wins.
    const pairCost = (x: number, y: number): number => Math.min(x, 10) + Math.min(y, 10);

    let forD0: HandTrack | null = null;
    let forD1: HandTrack | null = null;
    const a0 = cost(a, d0);
    const b0 = cost(b, d0);
    if (count === 1) {
      if (Math.min(a0, b0) < Infinity) forD0 = a0 <= b0 ? a : b;
    } else {
      const a1 = cost(a, d1);
      const b1 = cost(b, d1);
      if (pairCost(a0, b1) <= pairCost(b0, a1)) {
        if (a0 < Infinity) forD0 = a;
        if (b1 < Infinity) forD1 = b;
      } else {
        if (b0 < Infinity) forD0 = b;
        if (a1 < Infinity) forD1 = a;
      }
    }

    // Matches first, so a new hand sees the surviving hand's handedness. With
    // no free track, a new hand waits for the stale one's short grace to end.
    forD0?.observe(d0, nowMs);
    forD1?.observe(d1, nowMs);
    if (!forD0) this.birth(d0, nowMs);
    if (count === 2 && !forD1) this.birth(d1, nowMs);
  }

  private birth(detection: Detection, nowMs: number): void {
    const [a, b] = this.tracks;
    const track = !a.active ? a : !b.active ? b : null;
    if (!track) return;
    const other = track === a ? b : a;
    const handedness: Handedness = other.active
      ? other.hand.handedness === 'Right'
        ? 'Left'
        : 'Right'
      : detection.handedness;
    track.begin(handedness, nowMs);
    track.observe(detection, nowMs);
  }

  /** Changes handedness only on sustained evidence; two hands never share one. */
  private settleHandedness(): void {
    const [a, b] = this.tracks;
    if (a.active && b.active) {
      const margin = a.handednessVote - b.handednessVote;
      const aIsRight = a.hand.handedness === 'Right';
      if (aIsRight ? margin < -4 : margin > 4) {
        a.hand.handedness = aIsRight ? 'Left' : 'Right';
        b.hand.handedness = aIsRight ? 'Right' : 'Left';
      }
      return;
    }
    const track = a.active ? a : b.active ? b : null;
    if (!track) return;
    if (track.handednessVote > 2.5) track.hand.handedness = 'Right';
    else if (track.handednessVote < -2.5) track.hand.handedness = 'Left';
  }

  // ---- Frame ---------------------------------------------------------------

  private composeFrame(
    hands: HandState[],
    mode: TrackingFrame['trackingMode'],
    nowMs: number,
    dt: number,
    aspect: number,
  ): TrackingFrame {
    const frame = this.frame;
    frame.timestamp = nowMs;
    frame.dt = dt;
    frame.trackingMode = mode;
    frame.hands.length = 0;
    frame.leftHand = frame.rightHand = null;
    for (const hand of hands) {
      frame.hands.push(hand);
      if (hand.handedness === 'Left') frame.leftHand ??= hand;
      else frame.rightHand ??= hand;
    }

    const { leftHand: left, rightHand: right } = frame;
    if (!left || !right) {
      frame.twoHandDistance = frame.twoHandDeltaDistance = frame.twoHandAngle = 0;
      frame.isTwoHandArcActive = this.hadTwoHands = false;
      return frame;
    }
    const a = left.palmCenter;
    const b = right.palmCenter;
    // Aspect-corrected: lengths and angles match what is seen on screen.
    const dx = (b.x - a.x) * aspect;
    const dy = b.y - a.y;
    const distance = Math.hypot(dx, dy, b.z - a.z);
    frame.twoHandDeltaDistance = this.hadTwoHands ? distance - frame.twoHandDistance : 0;
    frame.twoHandDistance = distance;
    frame.twoHandMidpoint.x = (a.x + b.x) / 2;
    frame.twoHandMidpoint.y = (a.y + b.y) / 2;
    frame.twoHandMidpoint.z = (a.z + b.z) / 2;
    frame.twoHandAngle = Math.atan2(dy, dx);
    frame.isTwoHandArcActive = !left.isFist && !right.isFist && distance > 0.08;
    this.hadTwoHands = true;
    return frame;
  }
}
