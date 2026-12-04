//! Global recording hotkeys (work while Najhin is minimised and another app has focus):
//!   F9  → pause / resume          F10 → stop
//! Implemented with `tauri-plugin-global-shortcut`; the handler only emits `recording://hotkey` and the
//! UI (RecorderDialog) dispatches the actual command — keeps the native layer free of UI state.
//! Registration is best-effort: if another app owns F9/F10 we log and continue without hotkeys.

use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const EVENT: &str = "recording://hotkey";
pub const PAUSE_KEY: &str = "F9";
pub const STOP_KEY: &str = "F10";

pub struct Registration { app: AppHandle, keys: Vec<Shortcut> }

pub fn register(app: &AppHandle) -> anyhow::Result<Registration> {
    let mut keys = vec![];
    for (combo, action) in [(PAUSE_KEY, "pauseResume"), (STOP_KEY, "stop")] {
        let sc: Shortcut = combo.parse().map_err(|e| anyhow::anyhow!("bad shortcut {combo}: {e:?}"))?;
        let app2 = app.clone();
        match app.global_shortcut().on_shortcut(sc, move |_app, _sc, ev| { if ev.state() == ShortcutState::Pressed { let _ = app2.emit(EVENT, action); } }) {
            Ok(()) => keys.push(sc),
            Err(e) => log::warn!("hotkey {combo} unavailable: {e}"),
        }
    }
    Ok(Registration { app: app.clone(), keys })
}

impl Registration {
    pub fn unregister(self) { for k in &self.keys { let _ = self.app.global_shortcut().unregister(*k); } }
}
