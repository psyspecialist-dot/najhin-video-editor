//! Shared application entry — used by `main.rs` (Windows/macOS/Linux binary) and by the
//! Tauri mobile loaders (Android `JNI_OnLoad`, iOS `start_app`) through `#[tauri::mobile_entry_point]`.
//! Everything native (FFmpeg sidecar, capture, dialogs) is wired here once.
mod commands;
mod ffmpeg;
mod model;
mod preview;
mod recorder;

use commands::AppState;
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState {
            caps: Default::default(),
            exports: Arc::new(Default::default()),
            frames: Default::default(),
            recorder: recorder::platform_recorder(),
        })
        .setup(|app| {
            // Desktop: warm up HW encoder detection so the export dialog opens instantly.
            // Mobile: there is no FFmpeg sidecar — detection resolves to the WebCodecs path handled by the UI.
            #[cfg(desktop)]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(caps) = ffmpeg::capabilities::detect(&handle).await {
                        let st = handle.state::<AppState>();
                        *st.caps.write().await = Some(caps);
                    }
                });
            }
            #[cfg(mobile)]
            { let _ = app; }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_hw_capabilities,
            commands::import_media,
            commands::extract_frame,
            commands::start_export,
            commands::cancel_export,
            commands::reveal_in_folder,
            commands::list_capture_sources,
            commands::list_audio_devices,
            commands::start_recording,
            commands::pause_recording,
            commands::resume_recording,
            commands::stop_recording,
            commands::recording_status,
            commands::capture_permissions,
            commands::request_capture_permissions,
            commands::default_recording_dir,
            commands::list_cameras,
            commands::set_window_hidden,
            commands::save_project,
            commands::load_project,
            commands::runtime_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Najhin");
}
