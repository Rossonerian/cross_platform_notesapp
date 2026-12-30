use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

pub const MAX_EXPORT_BYTES: usize = 100 * 1024 * 1024;
pub const MAX_IMPORT_FILE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_IMPORT_FILES: usize = 5_000;
pub const MAX_IMPORT_TOTAL_BYTES: usize = 50 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type")]
pub enum ImportedFile {
    Md { path: String, content: String },
    Zip { path: String, bytes_b64: String },
}

pub fn sanitize_basename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_start_matches('.');
    if trimmed.is_empty() {
        "pebble-export.zip".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn decode_b64_char(b: u8) -> Result<u8, String> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err("invalid base64 character".to_string()),
    }
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if !filtered.len().is_multiple_of(4) {
        return Err("invalid base64 length".to_string());
    }
    let max_encoded_len = (MAX_EXPORT_BYTES / 3 + 1) * 4;
    if filtered.len() > max_encoded_len {
        return Err(format!(
            "export payload exceeds maximum size of {MAX_EXPORT_BYTES} bytes"
        ));
    }

    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    let num_quads = filtered.len() / 4;
    for (idx, quad) in filtered.chunks_exact(4).enumerate() {
        let is_last = idx + 1 == num_quads;
        if quad[0] == b'=' || quad[1] == b'=' {
            return Err("invalid base64 padding".to_string());
        }
        let v0 = decode_b64_char(quad[0])? as u32;
        let v1 = decode_b64_char(quad[1])? as u32;
        let pad2 = quad[2] == b'=';
        let pad3 = quad[3] == b'=';
        if (pad2 || pad3) && !is_last {
            return Err("unexpected base64 padding before end".to_string());
        }
        if pad2 && !pad3 {
            return Err("invalid base64 padding".to_string());
        }

        let v2 = if pad2 { 0 } else { decode_b64_char(quad[2])? as u32 };
        let v3 = if pad3 { 0 } else { decode_b64_char(quad[3])? as u32 };
        let triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;

        out.push(((triple >> 16) & 0xFF) as u8);
        if !pad2 {
            out.push(((triple >> 8) & 0xFF) as u8);
        }
        if !pad3 {
            out.push((triple & 0xFF) as u8);
        }
    }

    if out.len() > MAX_EXPORT_BYTES {
        return Err(format!(
            "export payload exceeds maximum size of {MAX_EXPORT_BYTES} bytes"
        ));
    }
    Ok(out)
}

fn read_bounded_file(path: &Path, total_bytes: &mut usize) -> Result<Vec<u8>, String> {
    let sym_meta = fs::symlink_metadata(path)
        .map_err(|e| format!("failed to inspect import file: {e}"))?;
    if sym_meta.file_type().is_symlink() {
        return Err("refusing to follow symlink during import".to_string());
    }
    if !sym_meta.file_type().is_file() {
        return Err("import target is not a regular file".to_string());
    }
    if sym_meta.len() > MAX_IMPORT_FILE_BYTES as u64 {
        return Err(format!(
            "import file exceeds per-file limit of {MAX_IMPORT_FILE_BYTES} bytes"
        ));
    }

    let mut file = fs::File::open(path).map_err(|e| format!("failed to open import file: {e}"))?;
    let mut buf = Vec::with_capacity(sym_meta.len() as usize);
    let mut limited = (&mut file).take((MAX_IMPORT_FILE_BYTES + 1) as u64);
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("failed to read import file: {e}"))?;
    if buf.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "import file exceeds per-file limit of {MAX_IMPORT_FILE_BYTES} bytes"
        ));
    }

    *total_bytes = total_bytes.saturating_add(buf.len());
    if *total_bytes > MAX_IMPORT_TOTAL_BYTES {
        return Err(format!(
            "import aggregate size exceeds limit of {MAX_IMPORT_TOTAL_BYTES} bytes"
        ));
    }

    Ok(buf)
}

fn classify_and_read(
    path: &Path,
    display_path: String,
    total_bytes: &mut usize,
) -> Result<Option<ImportedFile>, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("md") | Some("markdown") => {
            let bytes = read_bounded_file(path, total_bytes)?;
            let content = String::from_utf8(bytes)
                .map_err(|_| "markdown file is not valid UTF-8".to_string())?;
            Ok(Some(ImportedFile::Md {
                path: display_path,
                content,
            }))
        }
        Some("zip") => {
            let bytes = read_bounded_file(path, total_bytes)?;
            Ok(Some(ImportedFile::Zip {
                path: display_path,
                bytes_b64: encode_base64(&bytes),
            }))
        }
        _ => Ok(None),
    }
}

pub fn collect_import_from_dir(root: &Path) -> Result<Vec<ImportedFile>, String> {
    let root_meta = fs::symlink_metadata(root)
        .map_err(|e| format!("failed to inspect import directory: {e}"))?;
    if root_meta.file_type().is_symlink() {
        return Err("refusing to follow symlink root directory".to_string());
    }
    if !root_meta.file_type().is_dir() {
        return Err("import root is not a directory".to_string());
    }

    let canonical_root = fs::canonicalize(root)
        .map_err(|e| format!("failed to canonicalize import root: {e}"))?;
    let mut stack: Vec<PathBuf> = vec![canonical_root.clone()];
    let mut out = Vec::new();
    let mut total_bytes = 0usize;

    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|e| format!("failed to read import directory: {e}"))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("failed to read directory entry: {e}"))?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)
                .map_err(|e| format!("failed to inspect entry: {e}"))?;
            if meta.file_type().is_symlink() {
                return Err("refusing to follow symlink in import directory".to_string());
            }
            let canonical_entry = fs::canonicalize(&path)
                .map_err(|e| format!("failed to canonicalize entry: {e}"))?;
            if !canonical_entry.starts_with(&canonical_root) {
                return Err("import entry escapes selected root directory".to_string());
            }

            if meta.file_type().is_dir() {
                stack.push(canonical_entry);
            } else if meta.file_type().is_file() {
                if out.len() >= MAX_IMPORT_FILES {
                    return Err(format!(
                        "import file count exceeds limit of {MAX_IMPORT_FILES}"
                    ));
                }
                let rel = canonical_entry
                    .strip_prefix(&canonical_root)
                    .map_err(|_| "import entry escapes selected root directory".to_string())?;
                let display = rel.to_string_lossy().replace('\\', "/");
                if let Some(item) = classify_and_read(&canonical_entry, display, &mut total_bytes)?
                {
                    out.push(item);
                }
            }
        }
    }

    Ok(out)
}

pub fn collect_import_from_files(paths: &[PathBuf]) -> Result<Vec<ImportedFile>, String> {
    if paths.len() > MAX_IMPORT_FILES {
        return Err(format!(
            "import file count exceeds limit of {MAX_IMPORT_FILES}"
        ));
    }
    let mut out = Vec::new();
    let mut total_bytes = 0usize;
    for path in paths {
        let meta = fs::symlink_metadata(path)
            .map_err(|e| format!("failed to inspect picked file: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err("refusing to follow symlink during import".to_string());
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "import".to_string());
        if let Some(item) = classify_and_read(path, name, &mut total_bytes)? {
            out.push(item);
        }
    }
    Ok(out)
}

fn write_temp_and_sync(temp_path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp_path)?;
    let res = (|| {
        file.write_all(bytes)?;
        file.sync_all()
    })();
    drop(file);
    if let Err(err) = res {
        let _ = fs::remove_file(temp_path);
        return Err(err);
    }
    Ok(())
}

pub fn write_file_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("export");
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!(".{file_name}.tmp.{pid}.{nanos}.{seq}"));

    write_temp_and_sync(&temp_path, bytes)?;
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }

    // On macOS, opening the folder asks for access to all of it (Documents, Desktop) and
    // blocks the export until the user answers. The save dialog only grants the chosen file.
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Ok(dir) = fs::File::open(parent) {
        let _ = dir.sync_all();
    }

    Ok(())
}

#[tauri::command]
pub async fn save_export_zip(
    window: tauri::Window,
    bytes_b64: String,
    suggested_name: String,
) -> Result<bool, String> {
    let bytes = decode_base64(&bytes_b64)?;
    let safe_name = sanitize_basename(&suggested_name);
    let app = window.app_handle().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(&safe_name)
            .add_filter("Pebble Backup", &["zip"])
            .blocking_save_file();

        let Some(file_path) = picked else {
            return Ok(false);
        };
        let path = file_path
            .into_path()
            .map_err(|e| format!("invalid export path: {e}"))?;
        write_file_atomic(&path, &bytes)
            .map_err(|e| format!("failed to write export zip: {e}"))?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("export dialog task failed: {e}"))?
}

#[tauri::command]
pub async fn pick_import_files(
    window: tauri::Window,
    directory: bool,
) -> Result<Option<Vec<ImportedFile>>, String> {
    let app = window.app_handle().clone();

    tauri::async_runtime::spawn_blocking(move || {
        if directory {
            let picked = app
                .dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_folder();
            let Some(dir_path) = picked else {
                return Ok(None);
            };
            let root = dir_path
                .into_path()
                .map_err(|e| format!("invalid directory path: {e}"))?;
            collect_import_from_dir(&root).map(Some)
        } else {
            let picked = app
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("Markdown or Zip", &["md", "markdown", "zip"])
                .blocking_pick_files();
            let Some(file_paths) = picked else {
                return Ok(None);
            };
            let mut paths = Vec::with_capacity(file_paths.len());
            for fp in file_paths {
                paths.push(
                    fp.into_path()
                        .map_err(|e| format!("invalid import file path: {e}"))?,
                );
            }
            collect_import_from_files(&paths).map(Some)
        }
    })
    .await
    .map_err(|e| format!("import dialog task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pebble-fs-test-{name}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn sanitizes_export_basenames() {
        assert_eq!(sanitize_basename("../../evil/my backup!.zip"), "my_backup_.zip");
        assert_eq!(sanitize_basename(".."), "pebble-export.zip");
        assert_eq!(sanitize_basename(".hidden"), "hidden");
        assert_eq!(sanitize_basename(""), "pebble-export.zip");
        assert_eq!(sanitize_basename("pebble-2026.zip"), "pebble-2026.zip");
    }

    #[test]
    fn base64_round_trips_and_rejects_invalid_input() {
        for sample in [
            b"".as_slice(),
            b"a",
            b"ab",
            b"abc",
            b"hello pebble world!\x00\xff",
        ] {
            let enc = encode_base64(sample);
            let dec = decode_base64(&enc).expect("decode valid base64");
            assert_eq!(dec, sample);
        }
        assert!(decode_base64("abc").is_err());
        assert!(decode_base64("ab=d").is_err());
        assert!(decode_base64("a==d").is_err());
        assert!(decode_base64("a!bc").is_err());
    }

    #[test]
    fn enforces_50mib_aggregate_cap_and_containment() {
        let dir = temp_test_dir("cap");
        let chunk = "a".repeat(9 * 1024 * 1024);
        for i in 0..6 {
            fs::write(dir.join(format!("note-{i}.md")), &chunk).expect("write note");
        }
        let err = collect_import_from_dir(&dir).expect_err("54 MiB must exceed 50 MiB cap");
        assert!(err.contains("52428800"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_in_import_dir() {
        use std::os::unix::fs::symlink;

        let dir = temp_test_dir("sym");
        let outside = temp_test_dir("outside");
        let secret = outside.join("secret.md");
        fs::write(&secret, "secret").expect("write outside");
        symlink(&secret, dir.join("link.md")).expect("create symlink");

        let err = collect_import_from_dir(&dir).expect_err("symlink must be rejected");
        assert!(err.contains("symlink"));

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn write_file_atomic_replaces_existing_without_leaving_temp_files() {
        let dir = temp_test_dir("atomic-replace");
        let target = dir.join("backup.zip");
        fs::write(&target, b"old-backup").expect("write old backup");

        write_file_atomic(&target, b"new-backup").expect("atomic write");
        assert_eq!(fs::read(&target).expect("read replaced file"), b"new-backup");

        let entries: Vec<_> = fs::read_dir(&dir)
            .expect("read dir")
            .map(|e| e.expect("dir entry").file_name())
            .collect();
        assert_eq!(entries, vec![std::ffi::OsString::from("backup.zip")]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_file_atomic_failure_keeps_target_and_cleans_temp_file() {
        let dir = temp_test_dir("atomic-fail");
        let target = dir.join("existing-dir");
        fs::create_dir_all(&target).expect("create target dir");
        fs::write(target.join("keep.txt"), b"keep").expect("write file inside target dir");

        write_file_atomic(&target, b"new-bytes").expect_err("renaming over non-empty dir must fail");
        assert_eq!(
            fs::read(target.join("keep.txt")).expect("target dir contents intact"),
            b"keep"
        );

        let entries: Vec<_> = fs::read_dir(&dir)
            .expect("read dir")
            .map(|e| e.expect("dir entry").file_name())
            .collect();
        assert_eq!(entries, vec![std::ffi::OsString::from("existing-dir")]);

        let _ = fs::remove_dir_all(&dir);
    }
}
