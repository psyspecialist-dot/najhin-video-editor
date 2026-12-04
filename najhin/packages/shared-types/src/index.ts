/**
 * Najhin — Shared domain types
 * Single source of truth between the React UI, the Timeline Engine and the
 * Rust backend (mirrored with serde in src-tauri/src/model.rs).
 *
 * TIME MODEL: all positions/durations are expressed in *ticks*, not seconds.
 * 1 second = TICKS_PER_SECOND ticks. TICKS_PER_SECOND is divisible by
 * 24, 25, 30, 48, 50, 60, 1001-based NTSC rates (23.976, 29.97, 59.94) and
 * 44.1k/48k audio rates — guaranteeing frame- AND sample-accurate maths
 * with plain integers (no floating-point drift on long timelines).
 */
export const TICKS_PER_SECOND = 705_600_000; // = 2^7 * 3^2 * 5^2 * 7^2 * 500 ... LCM-friendly (same idea as AAF/OMF "edit rate")

export type Ticks = number; // integer, safe up to ~2^53 (≈ 148 days of timeline)

export type FrameRate = { num: number; den: number }; // e.g. {30000,1001} = 29.97

export type TrackKind = 'video' | 'audio' | 'overlay' | 'recording';

export interface MediaAsset {
  id: string;
  path: string;              // absolute path on disk
  name: string;
  kind: 'video' | 'audio' | 'image';
  durationTicks: Ticks;
  width?: number;
  height?: number;
  fps?: FrameRate;
  hasAudio: boolean;
  audioSampleRate?: number;
  audioChannels?: number;
  codec?: string;
  proxyPath?: string;        // low-res proxy for smooth scrubbing (4K sources)
  waveformPath?: string;     // pre-computed peaks (.bin) for audio rendering
  thumbnailSpritePath?: string;
}

export interface Transform {
  x: number; y: number;      // normalized (-1..1) relative to canvas center
  scale: number;
  rotation: number;          // degrees
  opacity: number;           // 0..1
  /** Mirror left↔right (ffmpeg `hflip`) / top↔bottom (`vflip`). Applied after rotation. */
  flipH?: boolean;
  flipV?: boolean;
}

export interface Keyframe<T = number> { atTicks: Ticks; value: T; easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' }

export interface Clip {
  id: string;
  trackId: string;
  assetId?: string;          // undefined for generated clips (text/color)
  /** Position of the clip on the timeline */
  startTicks: Ticks;
  durationTicks: Ticks;
  /** In-point inside the source asset (trim) */
  sourceInTicks: Ticks;
  speed: number;             // 1 = normal; duration on timeline = sourceLen / speed
  /** Keep audio pitch when speed ≠ 1 (ffmpeg `atempo` / HTMLMediaElement.preservesPitch). Default true. */
  preservePitch?: boolean;
  transform: Transform;
  volume: number;            // linear gain, 1 = 0 dB
  muted: boolean;
  fadeInTicks: Ticks;
  fadeOutTicks: Ticks;
  keyframes?: Record<string, Keyframe[]>;   // 'transform.x' | 'transform.y' | 'transform.scale' | 'transform.rotation' | 'transform.opacity'
  text?: TextPayload;        // for overlay tracks
  annotation?: Annotation;   // callouts / arrows / shapes / blur (overlay tracks)
  crop?: CropRect;           // normalized 0..1 inset rectangle applied before transform
  audioFx?: AudioFx;
  transitionIn?: Transition;
  transitionOut?: Transition;
  behavior?: Behavior;
  label?: string;
  visualFx?: VisualFx;
  cursorFx?: CursorFx;
  /** cursor telemetry recorded alongside a screen recording (source-time ticks, normalized 0..1) */
  cursorData?: CursorSample[];
  /** per-clip colour tag shown on the timeline */
  color?: string;
}

export interface TextPayload {
  content: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  background?: string;
  align: 'left' | 'center' | 'right';
}

export type AnnotationKind = 'callout' | 'arrow' | 'rectangle' | 'ellipse' | 'line' | 'blur' | 'pixelate' | 'highlight' | 'spotlight' | 'sketch' | 'keystroke';
export interface Annotation {
  kind: AnnotationKind;
  /** normalized box relative to canvas (0..1), origin top-left */
  x: number; y: number; w: number; h: number;
  fill: string; stroke: string; strokeWidth: number;
  text?: string; fontSize?: number; textColor?: string;
  /** for arrows/lines: direction from (x,y) → (x+w, y+h) */
  tailX?: number; tailY?: number;   // callout pointer tip (normalized)
  blurRadius?: number;              // blur radius (px) / pixelate block size
  cornerRadius?: number;
  /** sketch motion: shape that draws itself in over `sketchDurationTicks` */
  sketchShape?: 'rectangle' | 'ellipse' | 'arrow' | 'underline' | 'check';
  sketchDurationTicks?: Ticks;
  /** keystroke callout: keys rendered as key-caps, e.g. "Ctrl+Shift+S" */
  keys?: string;
}

/* ---------- Visual effects (Camtasia "Visual Effects" tab) ---------- */
export interface VisualFx {
  /** Chroma key / Remove a Color (ffmpeg `chromakey`) */
  removeColor?: { enabled: boolean; color: string; tolerance: number; softness: number; defringe: boolean };
  /** Color swap: pixels near `from` are shifted toward `to` (hue/sat/lightness delta), keeping shading. */
  replaceColor?: { enabled: boolean; from: string; to: string; tolerance: number; smoothness: number };
  /** Color adjustment (-1..1 except hue in degrees) */
  colorAdjust?: { brightness: number; contrast: number; saturation: number; temperature: number; hue: number };
  /** Color LUT / look preset id (see LUT_PRESETS in the app) */
  lut?: { id: string; intensity: number };
  border?: { enabled: boolean; width: number; color: string; radius: number };
  dropShadow?: { enabled: boolean; blur: number; offsetX: number; offsetY: number; color: string; opacity: number };
  mask?: { shape: 'none' | 'rectangle' | 'ellipse' | 'roundrect'; inset: number; feather: number; invert: boolean };
  /** Device frame / media matte */
  deviceFrame?: 'none' | 'browser' | 'laptop' | 'phone';
  /** Freeze region / interactive hotspot are desktop-only (recorded in the project, rendered by FFmpeg) */
  glow?: { enabled: boolean; color: string; strength: number };
}

/* ---------- Cursor effects (applies to recordings that carry cursor telemetry) ---------- */
export interface CursorSample { atTicks: Ticks; x: number; y: number; click?: 'left' | 'right' | 'middle'; pressed?: boolean }
export interface CursorFx {
  highlight?: { enabled: boolean; color: string; size: number; opacity: number };
  magnify?: { enabled: boolean; scale: number; size: number };
  spotlight?: { enabled: boolean; dim: number; size: number };
  clickEffect?: { kind: 'none' | 'ring' | 'ripple' | 'burst'; color: string; size: number; leftOnly: boolean };
  clickSound?: { enabled: boolean; volume: number };
  /** 1 = recorded size; 0 hides the cursor (recordings capture the cursor separately on desktop) */
  size: number;
  smoothing: number; // 0..1 path smoothing
  hidden: boolean;
}

/* ---------- Captions ---------- */
export interface Caption { id: string; startTicks: Ticks; endTicks: Ticks; text: string; speaker?: string }
export interface CaptionStyle {
  fontFamily: string; fontSize: number; color: string; background: string; outline: boolean;
  position: 'bottom' | 'top'; align: 'left' | 'center' | 'right'; maxWidth: number; // fraction of canvas width
  uppercase: boolean;
}

export interface Marker { id: string; atTicks: Ticks; label: string; color: string; clipId?: string }

export interface CropRect { left: number; top: number; right: number; bottom: number } // fractions removed from each side

export interface AudioFx {
  gainDb: number;                 // -60..+20
  noiseRemoval: boolean;          // high-pass + gate in export (afftdn)
  noiseRemovalStrength: number;   // 0..1
  normalize: boolean;             // loudnorm
  compressor: boolean;
  pitchSemitones: number;
}

export type TransitionKind = 'fade' | 'dissolve' | 'wipeleft' | 'wiperight' | 'slideup' | 'slidedown' | 'circleopen' | 'pixelize' | 'fadeblack' | 'fadewhite';
export interface Transition { kind: TransitionKind; durationTicks: Ticks }

export type BehaviorKind = 'none' | 'fadeIn' | 'popIn' | 'slideInLeft' | 'slideInRight' | 'drift' | 'pulse' | 'spin';
export interface Behavior { in: BehaviorKind; during: BehaviorKind; out: BehaviorKind; durationTicks: Ticks }

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  index: number;             // z-order: higher index renders on top
  locked: boolean;
  muted: boolean;
  hidden: boolean;
  solo: boolean;
  height: number;            // UI only (px)
}

export interface ProjectSettings {
  name: string;
  width: number;
  height: number;
  fps: FrameRate;
  audioSampleRate: 48000 | 44100;
  backgroundColor: string;
  /** free-form aspect label kept in sync with width/height for the UI (e.g. "16:9", "9:16", "custom") */
  aspect?: string;
  description?: string;
}

export interface Project {
  version: 1;
  id: string;
  settings: ProjectSettings;
  assets: Record<string, MediaAsset>;
  tracks: Record<string, Track>;
  clips: Record<string, Clip>;
  trackOrder: string[];
  markers: Marker[];
  captions?: Caption[];
  captionStyle?: CaptionStyle;
  /** absolute path (desktop) / handle name (web) the project was last saved to */
  savedPath?: string;
  modifiedAt?: number;
}

/* ---------- Export / Render ---------- */

export type HwEncoder =
  | 'auto'
  | 'software'      // libx264 / libx265
  | 'nvenc'         // NVIDIA
  | 'qsv'           // Intel QuickSync
  | 'amf'           // AMD (Windows)
  | 'videotoolbox'; // Apple Metal/VideoToolbox

export interface ExportPreset {
  container: 'mp4' | 'mov' | 'webm' | 'gif';
  videoCodec: 'h264' | 'hevc' | 'av1' | 'prores' | 'vp9';
  width: number;
  height: number;
  fps: FrameRate;
  /** 'crf' for quality-based, 'bitrate' for target size */
  rateControl: { mode: 'crf'; crf: number } | { mode: 'bitrate'; kbps: number; twoPass?: boolean };
  audioCodec: 'aac' | 'opus' | 'pcm' | 'none';
  audioKbps: number;
  hw: HwEncoder;
  rangeTicks?: { start: Ticks; end: Ticks };  // export only a region
  burnCaptions?: boolean;                      // render captions into the picture (ffmpeg `subtitles=`)
  twoPass?: boolean;
  fastStart?: boolean;                         // mp4 `-movflags +faststart`
  /** Encoder speed/quality trade-off: fast = ultrafast/p3/realtime, balanced = veryfast/p4, quality = medium/p6. Default balanced. */
  encodeSpeed?: 'fast' | 'balanced' | 'quality';
}

export interface ExportJobRequest {
  jobId: string;
  project: Project;
  preset: ExportPreset;
  outputPath: string;
}

export type ExportEvent =
  | { type: 'started'; jobId: string; totalFrames: number; encoder: string }
  | { type: 'progress'; jobId: string; frame: number; fps: number; speed: number; outTimeTicks: Ticks; percent: number }
  | { type: 'log'; jobId: string; line: string }
  | { type: 'completed'; jobId: string; outputPath: string; elapsedMs: number }
  | { type: 'failed'; jobId: string; error: string; stderrTail: string }
  | { type: 'cancelled'; jobId: string };

/* ---------- Screen recording ---------- */
/* Shared by apps/desktop (TS) and src-tauri/src/recorder (Rust, serde camelCase). Keep both sides in sync. */

export interface CaptureSource { id: string; kind: 'display' | 'window' | 'camera' | 'audio'; name: string; width: number; height: number; scaleFactor: number; /** display only: position in the virtual desktop (logical px) */ x?: number; y?: number; isPrimary?: boolean }
export interface AudioDevice { id: string; name: string; kind: 'input' | 'loopback'; isDefault: boolean }

/** Sub-rectangle of a display in LOGICAL pixels (CSS px of that display). The native side multiplies by scaleFactor and even-aligns. */
export interface CaptureRegion { x: number; y: number; width: number; height: number }
export type CaptureAspect = 'free' | '16:9' | '9:16' | '4:3' | '1:1' | '21:9';

export interface RecordingConfig {
  source: CaptureSource;
  fps: 30 | 60;
  captureCursor: boolean;
  /** record cursor positions/clicks as telemetry (enables Cursor Effects in the editor) */
  cursorTelemetry?: boolean;
  microphone?: AudioDevice;
  systemAudio: boolean;
  webcam?: { deviceId: string; pipPosition: 'tl' | 'tr' | 'bl' | 'br' };
  /** Absolute folder; the session folder `najhin-rec-<stamp>/` is created inside it. */
  outputDir: string;
  countdownSeconds?: number;
  /** Custom region of the chosen display (ignored for window sources). */
  region?: CaptureRegion;
  /** Also write a single shareable `recording.mp4` (screen + mixed audio, stream-copied video). Default true. */
  muxOutput?: boolean;
  /** Global hotkeys while recording (F9 pause/resume · F10 stop), registered by the native side. Default true. */
  hotkeys?: boolean;
}

export interface RecordingResult {
  sessionDir: string;
  /** which tracks the editor should create */
  kind: 'screen' | 'camera' | 'audio';
  /** empty for audio-only sessions */
  screenPath: string;
  micPath?: string;
  systemAudioPath?: string;
  /** screen + mixed audio in one file (when muxOutput) */
  muxedPath?: string;
  /** wall-clock time between start and stop */
  durationMs: number;
  /** recorded (non-paused) time = frames / fps — the clip length on the timeline */
  recordedMs: number;
  width: number; height: number; fps: number;
  frames: number;
  /** output ticks where no fresh frame arrived (capture slower than fps) */
  duplicated: number;
  /** captured frames overwritten before being encoded (capture faster than fps, expected on 60 Hz displays at 30 fps) */
  dropped: number;
  encoder: string;
}

export type RecordingEvent =
  | { type: 'started'; sessionDir: string; width: number; height: number; fps: number; encoder: string }
  | { type: 'stats'; elapsedMs: number; recordedMs: number; frames: number; duplicated: number; dropped: number; micLevelDb: number; sysLevelDb: number; bytes: number }
  | { type: 'paused'; recordedMs: number }
  | { type: 'resumed'; recordedMs: number }
  | { type: 'finalizing'; stage: 'flush' | 'mux' }
  | { type: 'stopped'; result: RecordingResult }
  | { type: 'error'; message: string };

export type RecorderPhaseNative = 'idle' | 'recording' | 'paused' | 'finalizing';
export interface RecorderStatus { phase: RecorderPhaseNative; sessionDir?: string; elapsedMs: number; recordedMs: number }

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'not-required' | 'unknown';
export interface CapturePermissions {
  screen: PermissionState;
  microphone: PermissionState;
  /** Windows: WGC needs Win10 1903+; macOS: ScreenCaptureKit needs 12.3+ */
  apiAvailable: boolean;
  platform: 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'web';
  /** how to fix a denial (System Settings pane / Windows privacy page) */
  hint?: string;
}

export interface HwCapabilities {
  encoders: HwEncoder[];
  decoders: string[];        // e.g. ['h264_cuvid','hevc_qsv','videotoolbox']
  ffmpegVersion: string;
  gpuName?: string;
  /** 'ffmpeg' (desktop sidecar) | 'webcodecs' (browser hardware encoder) | 'mediarecorder' (real-time fallback) */
  engine?: 'ffmpeg' | 'webcodecs' | 'mediarecorder';
  /** Codecs the engine can actually encode right now (probed, not assumed). */
  codecs?: string[];
}
