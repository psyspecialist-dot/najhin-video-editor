# Najhin — Blueprint technique

> Éditeur vidéo desktop haute performance + enregistreur d'écran. Windows 10 1903+ / macOS 12.3+.
> Stack : **Tauri 2 (Rust) · React 18 · FFmpeg sidecar · WGC / ScreenCaptureKit**.

---

## 1. Décisions d'architecture (et pourquoi)

| Décision | Choix | Alternative rejetée | Raison |
|---|---|---|---|
| Shell | **Tauri 2** | Electron | Binaire ~12 MB vs ~180 MB ; RAM idle ~60 MB vs ~250 MB ; Rust pour la capture/IO ; WebView natif (WebView2 / WKWebView) décode déjà H.264/HEVC en hardware. |
| Intégration FFmpeg | **Sidecar process** (`ffmpeg`/`ffprobe` embarqués) | `ffmpeg-next` (liaison libav*) | Isolation des crashs (un fichier corrompu tue le process enfant, pas Najhin) ; isolation licence GPL ; aucune toolchain C sur CI Windows ; les encodeurs HW sont déjà compilés dans les builds officiels (BtbN, evermeet). |
| Unité de temps | **Ticks entiers** (705 600 000 / s) | Secondes `float` | Divisible par 24/25/30/50/60, 23.976/29.97/59.94, 44.1k/48k → arithmétique frame- et sample-exacte sans dérive sur 10 h de timeline (testé). |
| State UI | **Store custom + Immer patches** | Redux / Zustand | Undo/redo gratuit via patches inverses ; état transitoire (playhead 60 Hz) séparé du document → zéro re-render des clips pendant le scrub. |
| Rendu timeline | **Canvas2D unique virtualisé** | DOM par clip | Un `<div>` par clip s'écroule vers 300 clips ; Canvas tient 60 fps avec des milliers. |
| Preview | **WebView `<video>` + WebGL compositor**, fallback frame-exact via ffmpeg | Décodage Rust → textures | Le WebView décode déjà en HW ; zéro aller-retour IPC pour la lecture. L'extraction ffmpeg ne sert qu'au seek exact (debounce 80 ms) avec le *même filtergraph* que l'export → WYSIWYG garanti. |
| Export | **Un seul filter_complex** par rendu | Rendu clip par clip + concat | Précision inter-pistes, transitions, mixage audio en une passe. Bascule automatique en rendu par segments au-delà de 120 inputs. |
| Capture écran | **windows-capture (WGC)** / **ScreenCaptureKit** → ffmpeg stdin | `scrap`, GDI, AVFoundation | WGC et SCK sont les seules API 60 fps à faible coût CPU ; SCK fournit l'audio système nativement (pas de driver virtuel type BlackHole). |

---

## 2. Structure du monorepo

```
najhin/
├── package.json / pnpm-workspace.yaml / tsconfig.base.json
├── scripts/fetch-ffmpeg.sh              # télécharge ffmpeg/ffprobe → sidecars nommés par target-triple
├── packages/
│   ├── shared-types/src/index.ts        # Domaine (Project, Track, Clip, ExportPreset…) — miroir de model.rs
│   └── timeline-engine/src/
│       ├── time.ts                      # ticks ↔ frames ↔ timecode (entiers)
│       ├── store.ts                     # TimelineStore : mutations, undo/redo, collisions, snap, queries
│       └── store.test.ts                # 13 tests (Vitest) — passent
├── apps/desktop/
│   ├── index.html · vite.config.ts
│   ├── src/
│   │   ├── App.tsx                      # layout + raccourcis clavier
│   │   ├── bridge/native.ts             # SEUL fichier qui importe @tauri-apps/* (mockable)
│   │   ├── hooks/useTimeline.ts         # useSyncExternalStore (doc vs transient)
│   │   ├── hooks/useExport.ts           # orchestration export + presets
│   │   └── components/
│   │       ├── Timeline/ActionBar.tsx   # Split · Cut · Copy · Paste · Delete · Undo/Redo · Zoom · Ripple · Snap
│   │       ├── Timeline/TrackHeaders.tsx# nom · 🔒 · 🔈 · 👁 · solo · redimensionnement
│   │       ├── Timeline/TimelineCanvas.tsx # lanes Canvas : marquee, move groupé, trim, Alt-stretch
│   │       ├── Timeline/peaks.ts        # caches .peaks + sprites
│   │       ├── Preview/Preview.tsx      # compositeur : vidéo + crop + keyframes + annotations + transitions
│   │       ├── Preview/CanvasControls.tsx # Edit/Crop/Pan · zoom % · transport frame-exact
│   │       ├── LeftPanel/*.tsx          # Media · Library · Annotations · Transitions · Behaviors · Animations · Audio FX
│   │       ├── Inspector/Inspector.tsx  # onglets Visual / Audio / Text-Annotation / Track
│   │       └── ExportDialog.tsx
│   └── src-tauri/
│       ├── Cargo.toml · tauri.conf.json · build.rs · capabilities/default.json
│       ├── binaries/ffmpeg-<triple>, ffprobe-<triple>   (gitignored)
│       └── src/
│           ├── main.rs                  # bootstrap, plugins, warm-up détection HW
│           ├── commands.rs              # surface IPC (13 commandes)
│           ├── model.rs                 # serde mirror des types TS
│           ├── ffmpeg/
│           │   ├── mod.rs               # résolution sidecar, cache dir
│           │   ├── capabilities.rs      # détection NVENC/QSV/AMF/VideoToolbox (smoke test réel)
│           │   ├── filtergraph.rs       # Project → filter_complex (overlay, drawtext, amix, fades, speed)
│           │   ├── export.rs            # job runner : -progress, annulation, fallback software
│           │   ├── probe.rs             # ffprobe → MediaAsset
│           │   └── waveform.rs          # peaks min/max 100/s → .peaks (1,4 MB pour 2 h)
│           ├── preview/mod.rs           # frame exacte (LRU 32), proxies 720p all-intra, sprites
│           └── recorder/
│               ├── mod.rs               # trait Recorder + factory par OS
│               ├── sink.rs              # FrameSink : BGRA → ffmpeg stdin, back-pressure, drop count
│               ├── audio.rs             # cpal (micro) + WASAPI loopback (Windows)
│               ├── windows.rs           # Windows.Graphics.Capture
│               └── macos.rs             # ScreenCaptureKit (vidéo + audio système)
└── docs/ARCHITECTURE.md
```

### Flux de données

```
 ┌──────────── WebView (React) ────────────┐      IPC (invoke / events)      ┌──────────── Rust core ────────────┐
 │ TimelineStore (doc + transient)         │ ───── start_export(project) ──▶ │ filtergraph::compile → export::run│
 │   └ useSyncExternalStore → Canvas       │ ◀──── export://event ────────── │     └ ffmpeg sidecar (-progress)  │
 │ Preview: <video> HW-decoded + WebGL     │ ───── extract_frame(ticks) ───▶ │ preview (LRU) → ffmpeg -ss        │
 │ Recorder UI (meters, sources)           │ ───── start_recording ────────▶ │ WGC/SCK ─▶ FrameSink ─▶ ffmpeg    │
 │                                         │ ◀──── recording://event ─────── │ cpal / WASAPI ─▶ .wav             │
 └─────────────────────────────────────────┘                                 └───────────────────────────────────┘
```

---

## 3. Système de timeline multi-pistes

### Modèle
* **Normalisé** : `tracks`, `clips`, `assets` en `Record<id, …>` + `trackOrder[]` (z-order). Lookups O(1), structural sharing Immer → `useSyncExternalStore` ne re-rend que les sélecteurs dont la référence change.
* **Clip** = `{ startTicks, durationTicks, sourceInTicks, speed }`. La durée source consommée = `durationTicks × speed`. Toutes les opérations (trim, split) sont exprimées en ces 4 champs et bornées par la durée de l'asset.
* **Pistes** : `locked` (toute mutation lève une erreur), `muted`, `hidden`, `solo` (filtrage dans `compositionAt()` et dans `filtergraph.rs` — même logique des deux côtés).

### Invariants garantis par le store (testés)
1. Deux clips d'une même piste ne se chevauchent jamais (`resolveOverlap` pousse au prochain gap).
2. Toute position est alignée sur une frame (`snapToFrame`).
3. Un drag complet = **un** pas d'undo (`beginBatch/endBatch`).
4. Le playhead ne pollue jamais l'historique.
5. Un clip ne peut pas changer de type de piste (vidéo → audio interdit).

### Scrubbing frame-exact
1. Pendant le drag du playhead : `seek(ticks, snap=true)` à 60 Hz → les `<video>` visibles reçoivent `currentTime` (décodage HW natif, latence ~1 frame sur proxy all-intra).
2. Au repos (debounce 80 ms) : `extract_frame(path, sourceTicks)` → JPEG binaire via IPC (`tauri::ipc::Response`, pas de base64) → dessiné sur le canvas de preview. Cache LRU 32 frames côté Rust.
3. Sources non décodables par le WebView (ProRes/Windows, MKV, 10-bit, >2560 px) → **proxy 720p H.264 all-intra** généré en arrière-plan (`-g 1`), l'original reste utilisé pour l'export.

### Waveforms
`waveform.rs` décode une fois en mono 8 kHz s8, calcule min/max par tranche de 10 ms → `.peaks` (header `NJPK` + u32 rate + i8 pairs). Le front le lit une fois (`peaks.ts`), et dessine à n'importe quel zoom sans jamais relire le média.

---

### Opérations d'édition Camtasia (TimelineStore)

| Geste UI | Méthode | Comportement |
|---|---|---|
| Bouton ✂ / touche **S** | `splitSelectionAt(playhead)` | Coupe chaque clip sélectionné traversé par la tête de lecture ; sélectionne les moitiés droites. |
| Drag bord gauche/droit | `trimClip(id, edge, Δ)` | Consomme/restaure la matière source, borné à [0, durée asset]. Avec **Ripple** : décale les clips suivants du même Δ. |
| **Alt** + drag bord | `stretchClip(id, edge, Δ)` | Conserve la matière source, change `speed = srcLen / newDur` (0.1×–16×). |
| Drag d'une sélection | `moveClips(ids, Δt, Δtrack)` | Déplace le groupe en bloc, collision résolue contre les clips *hors* groupe. |
| Drag sur une lane vide | `selectInRange(trackIds, t0, t1)` | Marquee multi-pistes (intersection stricte). |
| Suppr / Ctrl+X | `removeClips` / `cut` | Avec **Ripple** : referme le trou (traitement droite→gauche pour éviter les décalages cumulés). |
| Ctrl+C / Ctrl+V / Ctrl+D | `copy` / `paste(at)` / `duplicate` | Presse-papiers interne ; colle à la tête de lecture en conservant la disposition relative et les pistes d'origine. |
| Animations / Zoom-n-Pan | `addKeyframe(id, 'transform.scale', at, v)` | Interpolation avec easing ; `evaluateTransform()` est **partagé** par la preview et l'export → WYSIWYG. |

Toutes ces opérations sont couvertes par la suite de tests (`store.test.ts`, 21 tests).

## 4. Pipeline FFmpeg

### Compilation du filtergraph (`filtergraph.rs`)
* Chaque clip = un input `-accurate_seek -ss <in> -t <dur> -i <path>` (seek keyframe au niveau demuxer puis décodage précis → trim frame-exact sans décoder tout le fichier).
* Vidéo : `setpts (speed) → fps → scale/pad → rotate → opacity → fade alpha → setpts +offset` puis `overlay=x:y:enable='between(t,a,b)'` sur la chaîne précédente (base = `color=black`).
* Texte : `drawtext` avec `enable`, position relative au canvas.
* Audio : `aresample → atempo (chaîné 0.5–2.0) → volume → afade → adelay` puis `amix=normalize=0 → alimiter`.
* Sortie : `format=yuv420p` (obligatoire pour NVENC/QSV/VT).

### Export (`export.rs`)
* `-progress pipe:1` parsé en blocs `key=value` → événement `Progress {frame, fps, speed, percent}` toutes les 250 ms.
* **Annulation** : `watch::channel` → `child.kill()` → suppression du fichier partiel.
* **Fallback** : si l'encodeur HW meurt avant la 2ᵉ frame (driver absent, résolution non supportée, sessions NVENC épuisées), relance automatique en `libx264/libx265`.
* `-movflags +faststart`, `-tag:v hvc1` pour HEVC/MP4 (QuickTime), GOP 2 s.

### Accélération matérielle (`capabilities.rs`)

| Vendeur | Encodeur | Décodage | Rate control qualité | Notes |
|---|---|---|---|---|
| NVIDIA | `h264_nvenc` / `hevc_nvenc` / `av1_nvenc` | `-hwaccel cuda` | `-rc vbr -cq N -b:v 0 -preset p5 -tune hq -spatial_aq 1 -temporal_aq 1` | 3–8 sessions simultanées max selon GPU → un export à la fois. |
| Intel | `h264_qsv` / `hevc_qsv` / `av1_qsv` | `-hwaccel qsv` | `-global_quality N -look_ahead 1` | Nécessite iGPU activé dans le BIOS même avec GPU dédié. |
| AMD | `h264_amf` / `hevc_amf` | `-hwaccel d3d11va` | `-rc cqp -qp_i/-qp_p -quality quality` | Windows uniquement. |
| Apple | `h264_videotoolbox` / `hevc_videotoolbox` / `prores_videotoolbox` | `-hwaccel videotoolbox` | `-q:v 1..100 -allow_sw 0` | Pas de CRF ; mapping CRF→q:v dans `build_args`. |

Détection en 2 étapes : encodeur **compilé** (`-encoders`) **et** **fonctionnel** (encodage réel d'1 frame 64×64 vers `null`). Résultat mis en cache au démarrage (warm-up dans `setup`). Les filtres (`overlay`, `drawtext`) tournent sur CPU : on ne force pas `-hwaccel_output_format` pour éviter des transferts GPU→CPU→GPU inutiles ; le décodage HW seul représente déjà le gros gain sur sources 4K.

### Enregistrement
`FrameSink` : canal borné à 8 frames. Si l'encodeur est en retard, la frame la plus récente est **jetée** (compteur `dropped` exposé à l'UI) plutôt que de bloquer le callback WGC/SCK — bloquer un callback compositeur provoque du stutter système. Un seul writer sur stdin ; fermeture du canal → EOF → ffmpeg écrit l'atome `moov` → `wait()` avec timeout 10 s.

Vidéo, micro et audio système sont des **fichiers séparés** (screen.mp4, mic.wav, system.wav) → insérés sur 3 pistes alignées : l'utilisateur peut couper/ajuster chaque couche.

---

## 5. Guide de mise en place pas à pas

```bash
# Prérequis : Node 20+, pnpm 9, Rust stable (rustup), 
#   Windows : Visual Studio Build Tools (C++ workload) + WebView2 (préinstallé Win11)
#   macOS   : Xcode Command Line Tools

# 1. Cloner / extraire, installer
cd najhin && pnpm install

# 2. Récupérer FFmpeg (sidecars nommés ffmpeg-<triple>)
pnpm fetch:ffmpeg
#   → apps/desktop/src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe (ou aarch64-apple-darwin)

# 3. Icônes (une fois) 
cd apps/desktop && pnpm tauri icon ../../docs/icon.png

# 4. Vérifier le moteur
pnpm --filter @najhin/timeline-engine test      # 13 tests
pnpm typecheck

# 5. Lancer en dev (Vite 1420 + fenêtre Tauri, hot reload UI, recompile Rust à la volée)
pnpm dev

# 6. Build release (NSIS .exe / .dmg)
pnpm build
```

**macOS — permissions** : ajouter dans `Info.plist` `NSMicrophoneUsageDescription`, `NSCameraUsageDescription` ; `entitlements.plist` avec `com.apple.security.device.audio-input`. L'autorisation *Enregistrement d'écran* (TCC) est demandée par SCK au premier `start_recording`. Pour la distribution : signature Developer ID + notarisation (`tauri build` le fait via `APPLE_SIGNING_IDENTITY` / `APPLE_API_KEY`).

**Windows** : WGC exige Win10 1903+. Signature EV recommandée pour éviter SmartScreen.

**CI (GitHub Actions)** : matrice `windows-latest` / `macos-14` ; `tauri-apps/tauri-action` ; cache `~/.cargo` + `target/`. Les sidecars sont téléchargés en étape de build (jamais commités).

---

## 6. Mémoire & robustesse en 1080p / 4K

### Règles côté Rust
1. **Aucune frame vidéo décodée en mémoire Rust pendant l'export** : tout reste dans le process ffmpeg. Le seul tampon est le pipe.
2. **Caches bornés** : LRU 32 frames preview (JPEG, ≤ 1920 px → < 15 MB), stderr ffmpeg tronqué à 64 Ko glissants, canal d'enregistrement à 8 frames (4K BGRA = 33 MB/frame → 265 MB max, prévisible).
3. **Un process ffmpeg par tâche**, jamais un par frame. Spawn ~30 ms amorti.
4. **Un export HW à la fois** : NVENC limite les sessions ; deux exports en parallèle = échec aléatoire. La file d'attente est côté UI (`useExport`).
5. **`panic = "abort"` + supervision** : les threads de capture tournent dans des `std::thread` nommés ; une erreur capture est loguée, la session se termine proprement, le fichier partiel reste lisible grâce à `+faststart`… **sauf** si ffmpeg est tué — d'où le `wait()` avec timeout avant `kill()`.
6. **Écriture atomique** des projets (`.tmp` + `rename`) → jamais de `.najhin` à moitié écrit en cas de crash.
7. **Chemins avec espaces/Unicode** : les arguments passent par `argv`, jamais par une string shell.

### Règles côté WebView
1. **Max 3–4 `<video>` montés simultanément** (ceux qui intersectent le playhead) ; les autres sont `src=""` → libère les décodeurs HW (WebView2 ≈ 16 sessions max, WKWebView moins).
2. **Proxies obligatoires au-dessus de 2560 px** : décoder 4K HEVC 10-bit dans le WebView peut dépasser 1 GB.
3. Playhead à 60 Hz via `requestAnimationFrame` et le store *transient* — jamais via `setState` React.
4. `URL.revokeObjectURL` systématique après affichage d'une frame extraite.
5. Pas de `structuredClone` sur drafts Immer (utiliser `current()` — bug trouvé par les tests).

### Checklist crash-safety
- [ ] Fichier source déplacé → `probe` échoue → clip marqué *offline* (rouge), export refuse avec liste des médias manquants.
- [ ] Disque plein pendant l'export → ffmpeg sort en erreur → `Failed` avec `stderrTail` → UI propose un autre emplacement.
- [ ] GPU perdu (dock débranché sur eGPU) → fallback software automatique.
- [ ] Fermeture de l'app pendant un enregistrement → hook `on_window_event(CloseRequested)` appelle `stop()` et attend la finalisation.

---

## 7. Roadmap d'implémentation (ordre recommandé)

| Phase | Livrable | Durée indicative |
|---|---|---|
| 0 | Squelette (ce dépôt) : store testé, export bridge, détection HW | ✅ fourni |
| 1 | Import médias + bin + drag vers timeline + lecture `<video>` composite | 2 sem. |
| 2 | Export complet (dialog presets, progression, annulation) + tests d'intégration ffmpeg sur fixtures | 1–2 sem. |
| 3 | Enregistreur Windows (WGC + WASAPI) puis macOS (SCK) | 3 sem. |
| 4 | Overlays texte (drawtext), transitions (xfade), keyframes transform | 2 sem. |
| 5 | Compositor WebGL (shaders : opacity, transform, LUT) en remplacement du Canvas2D de preview | 2 sem. |
| 6 | Auto-save, récupération de crash, packaging signé, auto-update (`tauri-plugin-updater`) | 1 sem. |

Hors périmètre initial, prévu par l'architecture : plugins d'effets (filtres FFmpeg paramétrés via `keyframes`), rendu par segments distribué sur plusieurs process pour les très longs projets, export GIF (`palettegen/paletteuse`).

## v5 — Web runtime: real media, real export, mobile & PWA

```
packages/web-media/        browser engines (no mock)
  src/index.ts             probeFile · generatePeaks (NJPK, 100/s, == ffmpeg/waveform.rs) · generateSprite · importFile · persistFile/restoreFile (IndexedDB)
  src/export.ts            WebExporter: canvas.captureStream + WebAudio mix → MediaRecorder (mp4/h264 ▸ webm/vp9), saveBlob (FS Access ▸ download), shareBlob
apps/desktop/src/bridge/
  native.ts                browser NativeBridge: importFiles(File[]), importMedia(any URL), startExport → WebExporter + shared compositor, cancelExport
  native.tauri.ts          Tauri NativeBridge: importFiles → invoke('import_media') when a path is available, otherwise in-webview importFile
components/Preview/compositor.ts   drawComposition() shared by live Preview and WebExporter (WYSIWYG)
components/RecorderDialog.tsx      screen (getDisplayMedia) | camera | mic → importFiles → addAsset → addClip (track kind recording/audio)
components/InstallBanner.tsx       SW registration, beforeinstallprompt, iOS guidance
public/manifest.webmanifest, public/sw.js   served by Hono via Vite ?raw (no __STATIC_CONTENT_MANIFEST on Pages)
```

Contracts shared with the Rust desktop build: `.peaks` NJPK header (`"NJPK"` + u32 LE peaksPerSecond + i8 lo/hi pairs), `MediaAsset` shape, recorder hand-off (`najhin:media-ready`), export job progress (`ExportProgress`).

Mobile: `useIsMobile()` → `#najhin-shell.mobile.pane-*` single-pane grid with `#mobile-tabs`; TimelineCanvas handles two-pointer pinch zoom and 600 ms long-press → context menu; `(pointer: coarse)` enlarges hit targets.

Known limits of the web runtime: no system-audio or screen capture on iOS/Android browsers (camera/mic fallback with guidance), Android/iOS store assets are placeholders until CI publishes them.

## v6 — Feature-complete Camtasia surface

```
apps/desktop/src/state/
  prefs.ts        Preferences store (localStorage, useSyncExternalStore) + theme/accent application (data-theme on <html>)
  shortcuts.ts    Command registry (~60 ids, groups, default keys) · keyFor/prettyKey/comboFromEvent/resolveCommand · onCommand/runCommand bus
  project.ts      Project session: new/open/save/saveAs (Tauri dialogs | FS Access | download), serialize envelope, autosave + recovery, recents, exportFramePng
hooks/useCommands.ts   Binds every command id to store/UI actions; single keyboard listener (ignores inputs & open modals)
components/MenuBar.tsx             File/Edit/View/Help dropdowns + Record/Import/Export + project chip (dirty •) + prefs
components/Dialogs/                Modal · ProjectSettingsDialog (canvas/fps/aspect/bg/audio) · PreferencesDialog (8 tabs incl. rebindable shortcuts)
components/Inspector/              Inspector (Visual ◆keyframes / Audio / Text / Effects / Cursor / Track) · fields.tsx widgets
components/LeftPanel/              + VisualFxTab · CursorFxTab · CaptionsTab (captions + markers + style) · Annotations (pixelate/sketch/keystroke)
components/Timeline/               TimelineCanvas: markers, In/Out range handles, ruler/clip/track context menus, fx badges · TrackHeaders: ctx menu, DnD reorder · ActionBar: marker/range/loop/⋯
components/Preview/compositor.ts   + VisualFx (chroma key offscreen, CSS filters/LUTs, mask, border/shadow/glow, device frames) · CursorFx (telemetry interpolation, highlight/magnify/spotlight/click fx) · captions · sketch/keystroke/pixelate · drawHandles
components/Preview/Preview.tsx     Edit tool: move / 8 scale handles / rotate knob (Shift snaps) · crop edges · pan · dbl-click text edit · range+loop playback · preview quality pref
components/ExportDialog.tsx        preset · resolution · fps · CRF|bitrate(+2-pass) · audio · HW · range · burn captions · faststart · folder/Browse · size estimate · progress/cancel
components/RecorderDialog.tsx      surface · mic/camera device lists · system audio · fps · quality · countdown · cursor capture + telemetry · webcam PiP · meters
devtools/selftest.ts               /app?selftest=1 — 24 end-to-end UI checks logged to the console
packages/timeline-engine/src/
  store.ts        + updateSettings · markers CRUD/nav · captions CRUD/split · range (setRange/In/Out/clear/select/deleteRange) · loop · activeTrack · revision/isDirty/markSaved/replaceProject · insertTrack/duplicateTrack/clipIdsOnTrack · toggleKeyframe/hasKeyframeAt · CANVAS_PRESETS/FPS_PRESETS/aspectLabel/DEFAULT_CAPTION_STYLE
  captions.ts     parseCaptions (SRT/VTT) · toSrt · toVtt · autoChunk
packages/shared-types   + VisualFx · CursorFx/CursorSample · Caption/CaptionStyle · Marker · AnnotationKind (pixelate/sketch/keystroke) · ExportPreset.burnCaptions/twoPass/fastStart · RecordingConfig.cursorTelemetry/countdown/region
```

Rust parity notes: `Clip` gained optional `visualFx`, `cursorFx`, `cursorData`, `color`; `Project` gained `captions`, `captionStyle`, `savedPath`, `modifiedAt` — all `Option<_>` / `#[serde(default)]` on the Rust side so older files load. FFmpeg mapping for the new effects: `chromakey`/`colorkey` (removeColor), `eq`/`hue` (colorAdjust), `lut3d` (LUT), `drawbox`/`pad` (border), `alphamerge`+`geq` (mask), `subtitles=` (burnCaptions), cursor overlay rendered from telemetry via `overlay` of a generated PNG sequence.

## v7 — Deterministic export engine, clip speed, colour swap, flips

```
packages/web-media/src/
  decode.ts       DecodedSource: fetch → mp4box (ISO-BMFF demux, avcC/hvcC/vpcC/av1C description, tkhd rotation) → VideoDecoder
                  (prefer-hardware ▸ software). ensure(t): keyframe-indexed restart on backward/large jumps, feed ≤12 chunks,
                  promote frames whose pts ≤ t, blit to an offscreen canvas the compositor draws like any <video>/<img>.
                  PTS are rebased on the first sample (edit-list / composition offset) so source time 0 == first picture.
  export.ts       WebExporter.runWebCodecs(): span() → exact frame count; VideoEncoder (avc1 ▸ vp09 ▸ vp8, prefer-hardware),
                  mp4-muxer / webm-muxer, keyframe every 2 s, back-pressure on encodeQueueSize > 6; sources = DecodedSource,
                  falling back to VideoSource (<video> scanned at scanRate× with rVFC, stall-based backoff) for non-ISO files.
                  runMediaRecorder() kept only when VideoEncoder is missing. saveBlob() opens the OS picker only under a live
                  user activation (the Export dialog pre-picks the handle on click → window.__najhinSaveHandle).
  audio.ts        renderAudioMix(): decodeAudioData → OfflineAudioContext (gain, fades, mute/solo, clip speed via OLA
                  time-stretch when preservePitch, else resample) → encodeAudio(): AudioEncoder AAC ▸ Opus.
apps/desktop/src/bridge/native.ts   createWebRuntime(): probed HwCapabilities (engine, codecs, hardware), startExport emits
                                    `started.totalFrames` with the same span() formula; scanRate by encodeSpeed (2×/4×/8×).
timeline-engine/store.ts            setClipSpeed(id, speed, {ripple, preservePitch}) · setClipDuration(id, ticks) · toggleFlip(ids, 'h'|'v')
Preview/compositor.ts               colorPass(): removeColor → alpha (tolerance/softness/defringe), replaceColor → HSL hue-keyed shift;
                                    flips via ctx.scale after rotation, handles drawn un-flipped. Shared by Preview and export.
src-tauri/src/ffmpeg/filtergraph.rs chromakey+despill · split/hue/colorkey/overlay (replace) · eq/hue · hflip/vflip · atempo chain | asetrate
src-tauri/src/ffmpeg/export.rs      encode_speed → x264 ultrafast/veryfast/medium, NVENC p2/p4/p6, QSV; -tune fastdecode; +faststart opt-in
```

Why decode ourselves instead of playing a `<video>` at 8×: the media element is paced by the browser pipeline and throttles /
drops frames on GPU-less machines, so the exporter degraded to ≈1× real time. Demux + `VideoDecoder` has no clock — the loop runs
as fast as decode + composite + encode allow (measured 3.0–3.3× in the headless sandbox with software codecs only).

Rust side is kept contract-compatible (`#[serde(flatten)]` extras, camelCase) but is **not compiled in this sandbox** (no cargo).

## v8 — Exact export bounds, release config, mobile

```
packages/timeline-engine/src/exportSpan.ts
  exportSpan(project, { scope: 'timeline'|'range'|'selection', range, selection, trimGaps, fps })
    → { start, end, totalTicks, totalFrames=round(d×fps), contentTicks, gapTicks, clipCount, strayClips, warnings }
  Single source of truth for "what gets rendered". The Export dialog shows it and passes {start,end} as rangeTicks to BOTH runtimes.
packages/web-media/src/export.ts     span() validates first (ExportSpanError: empty / > 6 h) — never falls through to MediaRecorder.
src-tauri/src/ffmpeg/filtergraph.rs  per clip: vis_start=max(clip.start,range_start), vis_end=min(clip.end,range_end);
                                     -ss = source_in + (vis_start-clip.start)×speed, -t = vis×speed; trim/atrim per branch and on [vout]/[aout];
                                     fades offset by the cut head; bail on empty range or > 24 h.
src-tauri/src/ffmpeg/export.rs       -t <span> -vsync cfr on the output; total_frames = round(); CRF clamp 10..40, bitrate 300k..120M.
src/releases.ts (worker)             buildManifest(env) · isLive(url) HEAD w/ 5-min cache · withLiveness() · resolvePlatformKey() · unavailablePage()
                                     /api/releases → assets[].live ; /download/:key → 302 when live, else 200 status page (never a 404 redirect).
apps/landing/src/lib/releases.ts     ReleaseAsset.live/href/kind, assetStatus() → "Available" / "Coming soon" badges; mobile quick actions.
apps/desktop/src/components/LeftPanel/MediaBin.tsx   #mobile-import: Gallery / Camera (capture) / Audio / Files inputs bound to the gesture;
                                                     first import auto-placed on the timeline → 'najhin:mobile-pane' → preview.
apps/desktop/src/App.tsx + styles.css                mobile Export tab, bottom-sheet modals ≤ 640 px, landscape compact rows.
```

Root cause of the "2-minute edit → 3-hour file": the project end (`max(clip.start+duration)`) was used as the render bound, so any
leftover of a split/trim parked far away on the timeline (or a stray drop) was rendered as hours of black; FFmpeg inputs were trimmed to
the clip length rather than the *visible window*, with no output `-t`, and CRF 0 was allowed. All three are closed above.

## v9 — Download Manager & install flow (no dead ends)

```
apps/landing/src/lib/download.tsx     DownloadProvider (manifest + platform + arm) · resolveAction(manifest,key) → direct|web|unavailable|checking
                                      useDownloadLink(key, source) → { href, onClick } (href stays real; click goes through the verified flow)
                                      beforeinstallprompt captured at module scope → promptInstall(), useInstallPrompt()
apps/landing/src/components/InstallModal.tsx   status sheet: live/soon/checking · direct download · live alternatives · native prompt or OS steps · open editor
src/releases.ts                       store links verified too · repoLive/notesLive/liveCount · safeReleasesHref/safeNotesHref · notFoundPage()
src/index.tsx                         /install · /releases · /releases/notes · /download → /#download · app.notFound → guided page
apps/desktop/src/components/InstallBanner.tsx   prompt or #install-sheet (iOS Safari / Android / desktop steps); opened by /app?install=1
scripts/check-links.mjs               CI link audit (3 UAs × 26 paths + manifest hrefs); `npm run check:links`
```
Invariant: no anchor in the landing or editor points at a URL that can answer 404. Binaries and store listings are HEAD-checked
(5-min edge cache); anything not live opens the InstallModal / status page with working alternatives.

## v10 — Native standalone builds & release pipeline

```
apps/desktop/src-tauri/src/lib.rs        run() shared by main.rs (desktop) and the mobile entry point; plugins shell/dialog/fs/os/opener
apps/desktop/src-tauri/capabilities/      default.json (windows/macOS/linux: FFmpeg sidecar) · mobile.json (android/iOS: OS pickers, opener)
apps/desktop/src-tauri/src/commands.rs    runtime_info → { platform, native, ffmpegSidecar, arch, appVersion }
.github/workflows/release.yml            desktop matrix (win x64 nsis+msi · mac arm64/x64 dmg+zip) + android (apk arm64 + aab) → normalised names → GitHub Release → verify (HEAD each asset)
src/releases.ts                           HANDLER_VERSION v10-native-first · ReleaseAsset.tier/engine · iOS → store when NAJHIN_APPSTORE_URL set
```
Engine selection at runtime: `native.runtimeInfo()` → desktop with sidecar ⇒ Rust/FFmpeg (HW encoders, `fast` preset default);
native mobile or browser ⇒ in-WebView WebCodecs exporter. The filenames emitted by CI are the single contract shared with `assetFile(v)`.
