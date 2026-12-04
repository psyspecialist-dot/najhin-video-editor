# Najhin

Éditeur vidéo desktop haute performance + enregistreur d'écran (Windows / macOS).
**Tauri 2 · Rust · React 18 · FFmpeg sidecar · NVENC / QuickSync / AMF / VideoToolbox.**

- 📐 Architecture complète : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- 🧠 Moteur de timeline (TS pur, 13 tests) : `packages/timeline-engine`
- ⚙️ Cœur Rust (export, détection GPU, preview, capture) : `apps/desktop/src-tauri/src`

```bash
pnpm install && pnpm fetch:ffmpeg
pnpm --filter @najhin/timeline-engine test
pnpm dev        # Tauri + Vite
pnpm build      # .exe NSIS / .dmg
```

> État : squelette d'architecture production-ready. Le moteur de timeline est testé et typé ;
> le code Rust est écrit pour Tauri 2 / tokio et doit être compilé sur Windows/macOS
> (les crates `windows-capture` / `screencapturekit` sont spécifiques à l'OS).
