mod fs_io;
mod inbox;
mod material;
mod security;

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub struct AppState {
    pub current_shortcut: Mutex<Option<String>>,
    pub pending_quick_capture: Mutex<Option<String>>,
    /// True once the UI has asked for the pending capture and listens for events itself.
    pub ui_ready: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            current_shortcut: Mutex::new(None),
            pending_quick_capture: Mutex::new(None),
            ui_ready: AtomicBool::new(false),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutInfo {
    pub current: String,
    pub default_shortcut: String,
    pub wayland: bool,
}

pub fn default_shortcut() -> &'static str {
    if cfg!(target_os = "macos") {
        "Command+Option+N"
    } else {
        "Control+Alt+N"
    }
}

fn is_wayland_session() -> bool {
    cfg!(target_os = "linux") && std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland")
}

fn is_modifier_token(token: &str) -> bool {
    matches!(
        token.to_ascii_lowercase().as_str(),
        "command"
            | "cmd"
            | "super"
            | "meta"
            | "control"
            | "ctrl"
            | "option"
            | "alt"
            | "shift"
            | "commandorcontrol"
            | "cmdorctrl"
    )
}

pub fn validate_shortcut(accel: &str) -> Result<(), String> {
    let trimmed = accel.trim();
    if trimmed.is_empty() {
        return Err("shortcut must not be empty".to_string());
    }
    let parts: Vec<&str> = trimmed.split('+').map(str::trim).collect();
    if parts.iter().any(|p| p.is_empty()) {
        return Err("shortcut contains empty key segment".to_string());
    }

    let mut modifier_count = 0usize;
    let mut key_count = 0usize;
    for part in parts {
        if is_modifier_token(part) {
            modifier_count += 1;
        } else {
            key_count += 1;
        }
    }

    if modifier_count < 1 || key_count != 1 {
        return Err(
            "shortcut must include at least one modifier and exactly one key".to_string(),
        );
    }
    Ok(())
}

fn focus_main_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The red close button hides the window, so the menu bar icon and the capture shortcut keep working.
#[cfg(target_os = "macos")]
fn hide_on_close(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        // Hiding only the window would leave an empty full-screen Space behind.
        let hidden = if window.is_fullscreen().unwrap_or(false) {
            window.app_handle().hide()
        } else {
            window.hide()
        };
        if let Err(err) = hidden {
            eprintln!("failed to hide the window on close: {err}");
        }
    }
}

fn trigger_quick_capture(app: &AppHandle, text: Option<String>) {
    let state = app.state::<AppState>();
    if let Ok(mut pending) = state.pending_quick_capture.lock() {
        // Checked under the lock, so a capture cannot be stored after the UI took over.
        if !state.ui_ready.load(Ordering::SeqCst) {
            *pending = Some(text.clone().unwrap_or_default());
        }
    }
    focus_main_window(app);
    let _ = app.emit("pebble:quick-capture", text);
}

fn handle_external_url(app: &AppHandle, raw_url: &str) {
    if let Ok(text) = inbox::parse_capture_url(raw_url) {
        trigger_quick_capture(app, Some(text));
    }
}

fn handle_cli_args(app: &AppHandle, args: &[String]) {
    let url_prefix = format!("{}://", inbox::URL_SCHEME);
    let mut i = 1usize;
    while i < args.len() {
        let arg = &args[i];
        if arg.starts_with(&url_prefix) {
            handle_external_url(app, arg);
            i += 1;
            continue;
        }
        if arg == "--capture" {
            let next_text = args
                .get(i + 1)
                .filter(|next| !next.starts_with("--") && !next.starts_with(&url_prefix))
                .map(String::as_str)
                .unwrap_or("");
            if next_text.trim().is_empty() {
                trigger_quick_capture(app, None);
            } else if let Ok(app_data_dir) = app.path().app_data_dir() {
                if inbox::append_inbox(&app_data_dir, next_text, "cli").is_ok() {
                    let _ = app.emit("pebble:inbox-updated", ());
                }
            }
            if !next_text.is_empty() {
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if let Some(inline_text) = arg.strip_prefix("--capture=") {
            if inline_text.trim().is_empty() {
                trigger_quick_capture(app, None);
            } else if let Ok(app_data_dir) = app.path().app_data_dir() {
                if inbox::append_inbox(&app_data_dir, inline_text, "cli").is_ok() {
                    let _ = app.emit("pebble:inbox-updated", ());
                }
            }
        }
        i += 1;
    }
}

fn apply_shortcut(app: &AppHandle, accel: &str) -> Result<(), String> {
    validate_shortcut(accel)?;
    if is_wayland_session() {
        return Err(
            "global shortcuts are unavailable on Wayland; use `pebble --capture` or `notesapp://capture`"
                .to_string(),
        );
    }

    let parsed: Shortcut = accel
        .parse()
        .map_err(|e| format!("invalid shortcut '{accel}': {e}"))?;

    let state = app.state::<AppState>();
    let previous = state
        .current_shortcut
        .lock()
        .map_err(|_| "shortcut state lock poisoned".to_string())?
        .clone();

    if let Some(ref prev_accel) = previous {
        if let Ok(prev_shortcut) = prev_accel.parse::<Shortcut>() {
            let _ = app.global_shortcut().unregister(prev_shortcut);
        }
    }

    if let Err(e) = app
        .global_shortcut()
        .on_shortcut(parsed, move |app_handle, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                trigger_quick_capture(app_handle, None);
            }
        })
    {
        if let Some(ref prev_accel) = previous {
            if let Ok(prev_shortcut) = prev_accel.parse::<Shortcut>() {
                let _ = app.global_shortcut().on_shortcut(
                    prev_shortcut,
                    move |app_handle, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            trigger_quick_capture(app_handle, None);
                        }
                    },
                );
            }
        }
        return Err(format!("failed to register shortcut '{accel}': {e}"));
    }

    let mut current_guard = state
        .current_shortcut
        .lock()
        .map_err(|_| "shortcut state lock poisoned".to_string())?;
    *current_guard = Some(accel.to_string());
    Ok(())
}

#[tauri::command]
fn get_global_shortcut(state: tauri::State<'_, AppState>) -> Result<ShortcutInfo, String> {
    let default = default_shortcut().to_string();
    let current = state
        .current_shortcut
        .lock()
        .map_err(|_| "shortcut state lock poisoned".to_string())?
        .clone()
        .unwrap_or_else(|| default.clone());
    Ok(ShortcutInfo {
        current,
        default_shortcut: default,
        wayland: is_wayland_session(),
    })
}

#[tauri::command]
fn set_global_shortcut(app: tauri::AppHandle, accel: String) -> Result<(), String> {
    apply_shortcut(&app, &accel)
}

#[tauri::command]
fn take_pending_quick_capture(state: tauri::State<'_, AppState>) -> Option<String> {
    let mut pending = state.pending_quick_capture.lock().ok()?;
    state.ui_ready.store(true, Ordering::SeqCst);
    pending.take()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            handle_cli_args(app, &argv);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    handle_external_url(&handle, url.as_str());
                }
            });

            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    handle_external_url(app.handle(), url.as_str());
                }
            }

            let startup_args: Vec<String> = std::env::args().collect();
            handle_cli_args(app.handle(), &startup_args);

            if !is_wayland_session() {
                let _ = apply_shortcut(app.handle(), default_shortcut());
            }

            let quick_capture_item =
                MenuItem::with_id(app, "quick-capture", "Quick Capture", true, None::<&str>)?;
            let open_item =
                MenuItem::with_id(app, "open-pebble", "Open Pebble", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let tray_menu =
                Menu::with_items(app, &[&quick_capture_item, &open_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quick-capture" => trigger_quick_capture(app, None),
                    "open-pebble" => focus_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            security::secure_get,
            security::secure_set,
            security::secure_del,
            inbox::peek_capture_inbox,
            inbox::ack_capture_inbox,
            material::set_window_material,
            material::get_system_accent_seed,
            fs_io::save_export_zip,
            fs_io::pick_import_files,
            get_global_shortcut,
            set_global_shortcut,
            take_pending_quick_capture,
        ]);

    #[cfg(target_os = "macos")]
    let builder = builder.on_window_event(hide_on_close);

    match builder.build(tauri::generate_context!()) {
        Ok(app) => app.run(|_app, _event| {
            // Clicking the Dock icon brings a closed window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = _event
            {
                focus_main_window(_app);
            }
        }),
        Err(err) => eprintln!("error while running Pebble desktop application: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcut_avoids_finder_and_browser_conflicts() {
        let shortcut = default_shortcut();
        assert_ne!(shortcut, "Command+Shift+N");
        assert_ne!(shortcut, "Control+Shift+N");
        if cfg!(target_os = "macos") {
            assert_eq!(shortcut, "Command+Option+N");
        } else {
            assert_eq!(shortcut, "Control+Alt+N");
        }
    }

    #[test]
    fn validates_shortcut_requires_modifier_and_single_key() {
        assert!(validate_shortcut("Command+Option+N").is_ok());
        assert!(validate_shortcut("Control+Alt+N").is_ok());
        assert!(validate_shortcut("Ctrl+Shift+Space").is_ok());

        assert!(validate_shortcut("").is_err());
        assert!(validate_shortcut("N").is_err());
        assert!(validate_shortcut("Command+Option").is_err());
        assert!(validate_shortcut("Command+").is_err());
        assert!(validate_shortcut("Shift").is_err());
        assert!(validate_shortcut("Control+A+B").is_err());
    }
}
