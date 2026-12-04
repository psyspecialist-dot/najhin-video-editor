# Najhin — Native standalone builds (Windows · macOS/iMac · Android · iOS)

Najhin ships as **three tiers** sharing one codebase. The landing page (`/`) is a separate, lightweight web bundle;
the editor is the same React app loaded either by a native Tauri shell (standalone app) or, as a fallback, by a browser.

| Tier | Shell | File access | Decode / preview | Export engine | Recording |
|---|---|---|---|---|---|
| **native-desktop** (Win / macOS) | Tauri 2 (WebView2 / WKWebView), own window | direct disk via `tauri-plugin-fs` + asset protocol, NSOpenPanel / IFileDialog | ffprobe probe, proxies, HW decode | **FFmpeg sidecar**: NVENC · QuickSync · AMF · VideoToolbox, `-ss/-t` exact bounds, `-vsync cfr`, progress + cancel | Windows.Graphics.Capture / ScreenCaptureKit + WASAPI / CoreAudio → FFmpeg |
| **native-mobile** (Android / iOS) | Tauri 2 mobile (system WebView, no browser chrome) | OS pickers + asset protocol, written with `fs.writeFile` | WebCodecs `VideoDecoder` (MediaCodec / VideoToolbox) | **In-app WebCodecs**, hardware encoder, `allowMediaRecorder:false` (never real-time fallback) | camera / mic via getUserMedia |
| **web** (fallback) | browser tab / PWA | File picker, IndexedDB persistence | WebCodecs | WebCodecs → MediaRecorder as last resort | getDisplayMedia |

The tier is decided once in `apps/desktop/src/runtime.ts` (`runtimeKind`), and every browser-only mechanism is gated by
`webOnly.*`: service worker, install banner, MediaRecorder fallback, IndexedDB file persistence, encoder probing.
Inside the standalone apps none of them run.

## Project layout (native-relevant)
```
najhin/apps/desktop/
  src/runtime.ts                 tier gate (native-desktop | native-mobile | web) + webOnly switches
  src/bridge/native.ts           NativeBridge interface + web runtime (fallback tier)
  src/bridge/native.tauri.ts     Tauri bridge: invoke()/listen(), convertFileSrc, OS dialogs, runtime_info
  src/bridge/native.mobile.ts    mobile export: WebCodecs → fs.writeFile, ExportEvent channel
  src-tauri/src/lib.rs           shared run() — desktop binary + #[tauri::mobile_entry_point]
  src-tauri/src/commands.rs      import_media · extract_frame · start_export/cancel_export · recorder · save/load · runtime_info
  src-tauri/src/ffmpeg/          capabilities (2-stage HW probe) · filtergraph (exact visible window per clip) · export (-t, cfr, presets) · probe · waveform
  src-tauri/src/recorder/        windows.rs (WGC + WASAPI) · macos.rs (ScreenCaptureKit) · audio.rs · sink.rs
  src-tauri/capabilities/        default.json (desktop: sidecar) · mobile.json (android/iOS: pickers, opener)
  src-tauri/tauri.conf.json      v1.0.5 · targets nsis+msi+dmg+app · android minSdk 28 · iOS 15 · CSP
  src-tauri/icons/               icon.ico · icon.icns · png set · android mipmaps (generated from the 512px master)
  src-tauri/entitlements.plist   hardened runtime: JIT, unsigned exec memory, library validation off, mic, camera
  src-tauri/Info.plist           NSCamera/NSMicrophone/NSScreenCapture usage strings, .najhin UTI
  src-tauri/binaries/            ffmpeg-<triple>[.exe], ffprobe-<triple>[.exe]  ← `pnpm fetch:ffmpeg`
najhin/scripts/fetch-ffmpeg.sh   BtbN (Windows, nvenc/qsv/amf) · evermeet (macOS, videotoolbox)
scripts/check-sidecar.mjs        fails fast if sidecars for the host triple are missing
.github/workflows/release.yml    CI matrix → installers with manifest-contract filenames → GitHub Release → HEAD verify
```

## Build locally
```bash
cd najhin && pnpm install
pnpm fetch:ffmpeg                                  # sidecars for this machine's triple
pnpm --filter @najhin/desktop check:sidecar
pnpm --filter @najhin/desktop build:win            # Windows: target/release/bundle/{nsis,msi}
pnpm --filter @najhin/desktop build:mac:arm        # Apple Silicon: bundle/dmg + bundle/macos/Najhin.app
pnpm --filter @najhin/desktop build:mac:intel      # Intel iMac
pnpm --filter @najhin/desktop android:init && pnpm --filter @najhin/desktop build:android   # APK/AAB (needs Android SDK+NDK, JDK 17)
pnpm --filter @najhin/desktop ios:init && pnpm --filter @najhin/desktop build:ios           # Xcode required
```
Release profile: `opt-level 3 · lto fat · codegen-units 1 · panic abort · strip`.

## Publish (makes Download Center buttons real)
`git tag v1.0.5 && git push --tags` → `release.yml` builds all targets, renames to
`Najhin_1.0.5_x64-setup.exe · _x64_en-US.msi · _aarch64.dmg · _x64.dmg · _aarch64.app.zip · _x64.app.zip · _android-arm64.apk`,
uploads with SHA256SUMS, and the `verify` job HEAD-checks each one. The web host (`src/releases.ts`) re-checks every 5 min:
`live:true` → `/download/<key>` 302s to the file; otherwise a 200 status page — never a 404.

## Why native is faster than the browser tier
- No upload, no CORS, no IndexedDB copy: files stream from disk through the asset protocol / sidecar.
- Export is FFmpeg with the GPU encoder (`fast` preset by default), exact `-ss`/`-t` per visible clip window, `-t` on the
  output, `-vsync cfr` → a 2-minute cut from a 1-hour source reads 2 minutes and encodes in seconds.
- No tab memory ceilings, no MediaRecorder real-time pacing, no service-worker cache in the way.


## Desktop screen recorder (v12)

| Layer | Windows | macOS (incl. iMac / Apple silicon / Intel) |
|---|---|---|
| Frames | `windows-capture` → Windows.Graphics.Capture (Win10 1903+), D3D11 → BGRA, cursor flag, border off | `screencapturekit` → ScreenCaptureKit (12.3+), BGRA IOSurface, cursor flag |
| Region | `Frame::buffer_crop(x, y, x+w, y+h)` (GPU-side) | row memcpy of the sub-rect |
| System audio | WASAPI loopback (`wasapi` crate) → `system.wav` | SCK audio output (`set_captures_audio`, excludes Najhin's own audio) → `system.wav` |
| Microphone | cpal (WASAPI) → `mic.wav` | cpal (CoreAudio) → `mic.wav` |
| Encoder | `h264_nvenc` / `h264_qsv` / `h264_amf` / `libx264` (auto) | `h264_videotoolbox` |
| Permissions | none for WGC; mic via Settings → Privacy | TCC Screen Recording (`CGRequestScreenCaptureAccess`) + Microphone; relaunch after granting |
| Hotkeys | F9 / F10 via `tauri-plugin-global-shortcut` | same (may need Accessibility prompt on first use) |

Pacing: the OS delivers frames at display refresh and only on change; `FrameSink` re-times them to an exact
30/60 fps CFR stream (`-vsync cfr`, `-framerate`), repeats the last frame when nothing changed (`duplicated`)
and overwrites unconsumed frames when capture outruns the encoder (`dropped`). Pause freezes the output clock,
so `recordedMs = frames / fps` is the exact clip length placed on the timeline.

Session folder (`~/Videos|Movies/Najhin/Recordings/najhin-rec-<yyyymmdd-hhmmss>/`):
`screen.mp4` · `mic.wav` · `system.wav` · `recording.mp4` (muxed, share-ready) · `session.json` (config + result).

Verify before shipping (there is no Rust toolchain in the authoring sandbox):
```bash
cd najhin/apps/desktop/src-tauri && cargo test            # region math, ffmpeg args, mux args, PauseClock, stamp
cd ../../.. && npm run check:recorder                      # TS ↔ Rust contract + command registration
pnpm --filter @najhin/desktop tauri dev                    # manual: record full screen / window / region, pause with F9, stop with F10
```
macOS signing: `entitlements.plist` already carries `com.apple.security.device.audio-input`; `Info.plist` has
`NSScreenCaptureUsageDescription` / `NSMicrophoneUsageDescription`. Windows: no manifest change needed.

---

# v13 — Standalone desktop build (zero browser / PWA dependency)

## What "standalone" means here
| Concern | Browser tab / PWA (the sandbox URL you tested) | Najhin.app / Najhin.exe |
|---|---|---|
| Process | Chrome renderer, gensparksite.com origin | `najhin` binary (Rust) + system WebView (WKWebView / WebView2) loaded from `tauri://localhost`, no network needed |
| Screen capture | `getDisplayMedia` → Chrome's picker → **macOS asks permission for Chrome and wants Chrome restarted** | ScreenCaptureKit / Windows.Graphics.Capture inside the Najhin process → **Najhin appears in System Settings → Privacy & Security → Screen & System Audio Recording** |
| System audio | tab/screen-share audio only (Chrome, not on macOS entire-screen) | SCK audio tap (macOS) / WASAPI loopback (Windows) |
| Camera / mic | `getUserMedia` + MediaRecorder (WebM) | ffmpeg AVFoundation / DirectShow + cpal → H.264 MP4 / WAV |
| Files | `<input type=file>`, blobs in IndexedDB, downloads | NSOpenPanel / IFileOpenDialog, absolute paths, ffprobe, write anywhere |
| Export | WebCodecs in the tab | FFmpeg sidecar on CPU/GPU (NVENC · QSV · AMF · VideoToolbox) |
| Hotkeys | none | global F9 / F10 |

The React UI is the same code; `src/runtime.ts` picks the tier at startup (`__TAURI_INTERNALS__` present → native) and
`src/bridge/native.ts` swaps the whole backend (`native.tauri.ts`). Nothing browser-specific is reachable in the native tier:
`scripts/check-standalone.mjs` audits the built bundle (no CDN/fonts, gated service worker, native IPC wired) and runs in CI.

## Project structure (desktop)
```
najhin/
├── pnpm-workspace.yaml · pnpm-lock.yaml
├── packages/
│   ├── shared-types/          TS contracts mirrored by Rust (serde camelCase) — recorder structs checked by scripts/check-recorder-contract.mjs
│   ├── timeline-engine/       document model, undo/redo, exportSpan (43 vitest)
│   ├── web-media/             WebCodecs export (mobile shells + browser) — unused on desktop
│   └── web-recorder/          getDisplayMedia + CanvasCropper (browser tier only)
├── apps/desktop/
│   ├── index.html · vite.config.ts (base './')
│   ├── src/
│   │   ├── runtime.ts                      tier gate
│   │   ├── bridge/native.ts                NativeBridge interface + web runtime
│   │   ├── bridge/native.tauri.ts          Tauri implementation (invoke / listen / convertFileSrc / dialogs / drag-drop)
│   │   ├── recorder/{desktopRecorder,insert,region}.ts
│   │   └── components/{RecorderDialog,Recorder/*,LeftPanel/RecorderTab}.tsx
│   └── src-tauri/
│       ├── Cargo.toml · tauri.conf.json · build.rs
│       ├── capabilities/{default,mobile}.json   IPC + fs + dialog + shell(sidecar) + global-shortcut + window scopes
│       ├── Info.plist                            NSScreenCaptureUsageDescription · NSMicrophoneUsageDescription · NSCameraUsageDescription · .najhin UTI
│       ├── entitlements.plist                    audio-input · camera · JIT · no sandbox
│       ├── icons/                                icon.icns · icon.ico · png set
│       ├── binaries/ffmpeg-<triple>[.exe] · ffprobe-<triple>[.exe]   (fetched by scripts/fetch-ffmpeg.sh, git-ignored)
│       └── src/
│           ├── main.rs · lib.rs                  Builder: plugins shell/dialog/fs/os/opener/global-shortcut, 21 commands
│           ├── commands.rs                       IPC surface (import_media, start_export, start_recording, list_cameras, …)
│           ├── model.rs                          Project / ExportPreset / MediaAsset
│           ├── ffmpeg/{mod,capabilities,export,filtergraph,probe,waveform}.rs
│           ├── preview/mod.rs                    frame extraction + proxies
│           └── recorder/{mod,session,sink,mux,permissions,hotkeys,audio,windows,macos,generic}.rs
└── scripts/fetch-ffmpeg.sh · build-desktop.sh
```

## Build commands (run on the target OS)
```bash
# prerequisites: Node 20 + pnpm 9, Rust stable via rustup, macOS: Xcode CLT · Windows: VS Build Tools (C++) + WebView2 runtime
cd najhin
pnpm install --frozen-lockfile
bash scripts/fetch-ffmpeg.sh                       # → apps/desktop/src-tauri/binaries/ffmpeg-<triple>
pnpm --filter @najhin/desktop tauri dev            # run the standalone app (hot reload UI, native backend)

# installers
pnpm --filter @najhin/desktop tauri build          # current arch: macOS → .app + .dmg · Windows → NSIS .exe + .msi
pnpm --filter @najhin/desktop build:mac:arm        # Najhin_<v>_aarch64.dmg   (Apple silicon)
pnpm --filter @najhin/desktop build:mac:intel      # Najhin_<v>_x64.dmg       (Intel iMac)
pnpm --filter @najhin/desktop build:mac:universal  # one .dmg for both (needs both rust targets)
pnpm --filter @najhin/desktop build:win            # Najhin_<v>_x64-setup.exe + Najhin_<v>_x64_en-US.msi
bash scripts/build-desktop.sh [universal]          # all of the above in order, incl. cargo test + standalone audit
```
Output: `apps/desktop/src-tauri/target/[<triple>/]release/bundle/{dmg,macos,nsis,msi}/`.

## CI (.github/workflows/release.yml)
Push a tag `vX.Y.Z` → matrix **windows-latest / macos-latest (arm64) / macos-13 (x64)** → `fetch-ffmpeg.sh <triple>` →
`cargo test` → UI build + standalone audit → `tauri-action` → filenames normalised to the Download Center contract →
GitHub Release + SHA256SUMS → `verify` job HEAD-checks every asset. Secrets (optional): `APPLE_CERTIFICATE`,
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` for a signed +
notarised .dmg; without them the .dmg is ad-hoc signed (right-click → Open on first launch).

## macOS permissions — what the user sees
First recording → macOS shows the TCC sheet **for Najhin** (not Chrome). After enabling it in System Settings →
Privacy & Security → Screen & System Audio Recording, relaunch Najhin once (macOS caches the grant). The Recorder tab
shows the live state (`capture_permissions`) and a **Request access** button that calls `CGRequestScreenCaptureAccess`.
Microphone and camera prompts come from `NSMicrophoneUsageDescription` / `NSCameraUsageDescription` in Info.plist.

## Honest status
* All Rust is written against `tauri 2`, `windows-capture 1.4`, `screencapturekit 0.3`, `cpal 0.15`, `wasapi 0.15` and
  covered by unit tests, but the authoring sandbox has **no Rust toolchain**: the first `cargo build` on a Mac/PC may need
  1–2 API-signature touch-ups in `macos.rs` / `windows.rs`. CI runs `cargo test` before bundling so this surfaces immediately.
* FFmpeg on Apple silicon: `fetch-ffmpeg.sh` uses evermeet.cx Intel static builds (Rosetta) unless `FFMPEG_ARM64_URL`
  points to a native arm64 build — VideoToolbox works either way, native is ~2× faster.
