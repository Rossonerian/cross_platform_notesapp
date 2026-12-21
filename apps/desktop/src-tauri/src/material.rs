pub fn map_macos_accent_code(raw: &str) -> Option<String> {
    let code: i32 = raw.trim().parse().ok()?;
    let hex = match code {
        -1 => "#8E8E93",
        0 => "#FF3B30",
        1 => "#FF9500",
        2 => "#FFCC00",
        3 => "#34C759",
        4 => "#007AFF",
        5 => "#AF52DE",
        6 => "#FF2D55",
        _ => return None,
    };
    Some(hex.to_string())
}

pub fn parse_windows_dwm_accent(stdout: &str) -> Option<String> {
    for token in stdout.split_whitespace() {
        let hex_part = token
            .strip_prefix("0x")
            .or_else(|| token.strip_prefix("0X"));
        if let Some(hex) = hex_part {
            if let Ok(abgr) = u32::from_str_radix(hex, 16) {
                let r = abgr & 0xFF;
                let g = (abgr >> 8) & 0xFF;
                let b = (abgr >> 16) & 0xFF;
                return Some(format!("#{r:02X}{g:02X}{b:02X}"));
            }
        }
    }
    None
}

#[tauri::command]
pub fn set_window_material(window: tauri::WebviewWindow, material: String) -> Result<(), String> {
    match material.as_str() {
        "vibrancy" | "mica" | "acrylic" | "none" => {}
        _ => return Err("unsupported window material".to_string()),
    }

    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial};
        if material == "vibrancy" {
            apply_vibrancy(&window, NSVisualEffectMaterial::HudWindow, None, None)
                .map_err(|e| format!("failed to apply vibrancy: {e}"))?;
        } else {
            let _ = clear_vibrancy(&window);
        }
    }

    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{apply_acrylic, apply_mica, clear_acrylic, clear_mica};
        match material.as_str() {
            "mica" => {
                let _ = clear_acrylic(&window);
                apply_mica(&window, None)
                    .map_err(|e| format!("failed to apply mica: {e}"))?;
            }
            "acrylic" => {
                let _ = clear_mica(&window);
                apply_acrylic(&window, None)
                    .map_err(|e| format!("failed to apply acrylic: {e}"))?;
            }
            _ => {
                let _ = clear_mica(&window);
                let _ = clear_acrylic(&window);
            }
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
    }

    Ok(())
}

#[tauri::command]
pub fn get_system_accent_seed() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("/usr/bin/defaults")
            .args(["read", "-g", "AppleAccentColor"])
            .output()
            .map_err(|e| format!("failed to read macOS accent color: {e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        if output.stdout.len() > 64 {
            return Err("unexpectedly large defaults output".to_string());
        }
        let text = String::from_utf8_lossy(&output.stdout);
        Ok(map_macos_accent_code(&text))
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let output = std::process::Command::new("C:\\Windows\\System32\\reg.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "query",
                "HKCU\\Software\\Microsoft\\Windows\\DWM",
                "/v",
                "AccentColor",
            ])
            .output()
            .map_err(|e| format!("failed to query Windows accent color: {e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        if output.stdout.len() > 512 {
            return Err("unexpectedly large registry output".to_string());
        }
        let text = String::from_utf8_lossy(&output.stdout);
        Ok(parse_windows_dwm_accent(&text))
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_macos_accent_codes() {
        assert_eq!(map_macos_accent_code("-1\n").as_deref(), Some("#8E8E93"));
        assert_eq!(map_macos_accent_code("0").as_deref(), Some("#FF3B30"));
        assert_eq!(map_macos_accent_code("1").as_deref(), Some("#FF9500"));
        assert_eq!(map_macos_accent_code("2").as_deref(), Some("#FFCC00"));
        assert_eq!(map_macos_accent_code("3").as_deref(), Some("#34C759"));
        assert_eq!(map_macos_accent_code("4").as_deref(), Some("#007AFF"));
        assert_eq!(map_macos_accent_code("5").as_deref(), Some("#AF52DE"));
        assert_eq!(map_macos_accent_code("6").as_deref(), Some("#FF2D55"));
        assert_eq!(map_macos_accent_code("7"), None);
        assert_eq!(map_macos_accent_code("invalid"), None);
    }

    #[test]
    fn parses_windows_dwm_accent_abgr_to_rgb() {
        let sample = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\DWM\r\n    AccentColor    REG_DWORD    0xffd77800\r\n";
        assert_eq!(parse_windows_dwm_accent(sample).as_deref(), Some("#0078D7"));
        assert_eq!(parse_windows_dwm_accent("AccentColor REG_DWORD 0xFF112233").as_deref(), Some("#332211"));
        assert_eq!(parse_windows_dwm_accent("ERROR: The system was unable to find the specified registry key"), None);
    }
}
