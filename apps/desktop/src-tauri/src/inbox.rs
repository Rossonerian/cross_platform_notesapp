use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const URL_SCHEME: &str = "notesapp";
pub const MAX_CAPTURE_TEXT_BYTES: usize = 16 * 1024;
pub const MAX_INBOX_ENTRIES: usize = 500;
pub const MAX_INBOX_BYTES: usize = 1024 * 1024;
const INBOX_DIR_NAME: &str = "inbox";
const INBOX_FILE_NAME: &str = "capture-inbox.jsonl";
const CORRUPT_FILE_NAME: &str = "capture-inbox.corrupt.jsonl";

static INBOX_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureItem {
    pub id: String,
    pub text: String,
    pub captured_at: String,
    pub source: String,
}

#[cfg(target_os = "macos")]
const O_NOFOLLOW_FLAG: i32 = 0x0100;
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "x86")))]
const O_NOFOLLOW_FLAG: i32 = 0o400000;
#[cfg(all(target_os = "linux", any(target_arch = "aarch64", target_arch = "arm")))]
const O_NOFOLLOW_FLAG: i32 = 0o100000;
#[cfg(all(
    unix,
    not(any(
        target_os = "macos",
        all(
            target_os = "linux",
            any(
                target_arch = "x86_64",
                target_arch = "x86",
                target_arch = "aarch64",
                target_arch = "arm"
            )
        )
    ))
))]
const O_NOFOLLOW_FLAG: i32 = 0;

fn format_rfc3339_utc_now() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = duration.as_secs() as i64;
    let millis = duration.subsec_millis();

    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil-from-days algorithm (UTC proleptic Gregorian)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err("invalid percent-encoding in capture URL".to_string());
                }
                let hi = (bytes[i + 1] as char)
                    .to_digit(16)
                    .ok_or_else(|| "invalid hex digit in capture URL".to_string())?;
                let lo = (bytes[i + 2] as char)
                    .to_digit(16)
                    .ok_or_else(|| "invalid hex digit in capture URL".to_string())?;
                out.push(((hi << 4) | lo) as u8);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| "capture text is not valid UTF-8".to_string())
}

fn sanitize_capture_text(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            let code = c as u32;
            code >= 0x20 || c == '\n' || c == '\t'
        })
        .collect();
    if cleaned.len() > MAX_CAPTURE_TEXT_BYTES {
        return Err(format!(
            "capture text exceeds maximum size of {MAX_CAPTURE_TEXT_BYTES} bytes"
        ));
    }
    Ok(cleaned)
}

pub fn parse_capture_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let expected_prefix = format!("{URL_SCHEME}://capture");
    let rest = trimmed
        .strip_prefix(&expected_prefix)
        .ok_or_else(|| "unsupported capture URL".to_string())?;

    let query = if rest.is_empty() || rest == "/" {
        return Ok(String::new());
    } else if let Some(q) = rest.strip_prefix('?') {
        q
    } else if let Some(q) = rest.strip_prefix("/?") {
        q
    } else {
        return Err("invalid capture URL path".to_string());
    };

    let query = query.split('#').next().unwrap_or("");
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        if k == "text" {
            if v.len() > MAX_CAPTURE_TEXT_BYTES * 3 {
                return Err("capture URL text parameter is too large".to_string());
            }
            let decoded = percent_decode(v)?;
            return sanitize_capture_text(&decoded);
        }
    }

    Ok(String::new())
}

fn inbox_paths(app_data_dir: &Path) -> (PathBuf, PathBuf) {
    let dir = app_data_dir.join(INBOX_DIR_NAME);
    let file = dir.join(INBOX_FILE_NAME);
    (dir, file)
}

fn reject_if_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("refusing to follow symlink in capture inbox".to_string());
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("failed to inspect inbox path: {e}")),
    }
}

fn ensure_inbox_dir(inbox_dir: &Path) -> Result<(), String> {
    reject_if_symlink(inbox_dir)?;
    if !inbox_dir.exists() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(inbox_dir)
                .map_err(|e| format!("failed to create inbox dir: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(inbox_dir)
                .map_err(|e| format!("failed to create inbox dir: {e}"))?;
        }
    } else {
        let meta = fs::symlink_metadata(inbox_dir)
            .map_err(|e| format!("failed to stat inbox dir: {e}"))?;
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return Err("inbox path is not a regular directory".to_string());
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(inbox_dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("failed to set inbox dir permissions: {e}"))?;
    }

    Ok(())
}

fn open_inbox_file(path: &Path, write: bool, append: bool, create: bool) -> Result<File, String> {
    reject_if_symlink(path)?;

    let mut opts = OpenOptions::new();
    opts.read(true);
    if write {
        opts.write(true);
    }
    if append {
        opts.append(true);
    }
    if create {
        opts.create(true);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        if create {
            opts.mode(0o600);
        }
        if O_NOFOLLOW_FLAG != 0 {
            opts.custom_flags(O_NOFOLLOW_FLAG);
        }
    }

    let file = opts
        .open(path)
        .map_err(|e| format!("failed to open capture inbox: {e}"))?;

    let meta = file
        .metadata()
        .map_err(|e| format!("failed to inspect opened capture inbox: {e}"))?;
    if !meta.file_type().is_file() {
        return Err("capture inbox is not a regular file".to_string());
    }

    #[cfg(unix)]
    if create {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("failed to enforce inbox file permissions: {e}"))?;
    }

    Ok(file)
}

struct InboxContents {
    items: Vec<CaptureItem>,
    /// Lines that are not valid entries, for example after a crash mid-write.
    corrupt: Vec<Vec<u8>>,
    total_bytes: usize,
    ends_with_newline: bool,
}

fn read_items_from_file(file: &mut File) -> Result<InboxContents, String> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read capture inbox: {e}"))?;
    let mut items = Vec::new();
    let mut corrupt = Vec::new();
    for line in bytes.split(|b| *b == b'\n') {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice::<CaptureItem>(line) {
            Ok(item) => items.push(item),
            Err(_) => corrupt.push(line.to_vec()),
        }
    }
    Ok(InboxContents {
        items,
        corrupt,
        total_bytes: bytes.len(),
        ends_with_newline: bytes.last().is_none_or(|b| *b == b'\n'),
    })
}

fn quarantine_lines(inbox_dir: &Path, lines: &[Vec<u8>]) -> Result<(), String> {
    if lines.is_empty() {
        return Ok(());
    }
    let mut file = open_inbox_file(&inbox_dir.join(CORRUPT_FILE_NAME), true, true, true)?;
    for line in lines {
        file.write_all(line)
            .and_then(|()| file.write_all(b"\n"))
            .map_err(|e| format!("failed to set aside corrupt inbox entry: {e}"))?;
    }
    file.sync_all()
        .map_err(|e| format!("failed to flush corrupt inbox entries: {e}"))
}

pub fn append_inbox(app_data_dir: &Path, text: &str, source: &str) -> Result<CaptureItem, String> {
    let clean_text = sanitize_capture_text(text)?;
    if clean_text.trim().is_empty() {
        return Err("capture text must not be empty".to_string());
    }
    let clean_source = sanitize_capture_text(source)?;

    let _guard = INBOX_LOCK
        .lock()
        .map_err(|_| "inbox lock poisoned".to_string())?;

    let (inbox_dir, inbox_file) = inbox_paths(app_data_dir);
    ensure_inbox_dir(&inbox_dir)?;

    let (existing_count, existing_bytes, ends_with_newline) = if inbox_file.exists() {
        let mut f = open_inbox_file(&inbox_file, false, false, false)?;
        let contents = read_items_from_file(&mut f)?;
        (
            contents.items.len() + contents.corrupt.len(),
            contents.total_bytes,
            contents.ends_with_newline,
        )
    } else {
        (0, 0, true)
    };

    if existing_count >= MAX_INBOX_ENTRIES {
        return Err(format!(
            "capture inbox entry limit ({MAX_INBOX_ENTRIES}) reached"
        ));
    }

    let item = CaptureItem {
        id: Uuid::new_v4().to_string(),
        text: clean_text,
        captured_at: format_rfc3339_utc_now(),
        source: clean_source,
    };
    let mut line = serde_json::to_string(&item)
        .map_err(|e| format!("failed to serialize capture item: {e}"))?;
    line.push('\n');
    if !ends_with_newline {
        // Do not join this entry onto a line that was cut off mid-write.
        line.insert(0, '\n');
    }

    if existing_bytes.saturating_add(line.len()) > MAX_INBOX_BYTES {
        return Err(format!(
            "capture inbox size limit ({MAX_INBOX_BYTES} bytes) reached"
        ));
    }

    let mut file = open_inbox_file(&inbox_file, true, true, true)?;
    file.write_all(line.as_bytes())
        .map_err(|e| format!("failed to append capture item: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("failed to flush capture item: {e}"))?;

    Ok(item)
}

pub fn peek_inbox(app_data_dir: &Path) -> Result<Vec<CaptureItem>, String> {
    let _guard = INBOX_LOCK
        .lock()
        .map_err(|_| "inbox lock poisoned".to_string())?;

    let (inbox_dir, inbox_file) = inbox_paths(app_data_dir);
    reject_if_symlink(&inbox_dir)?;
    if !inbox_file.exists() {
        return Ok(Vec::new());
    }
    let mut file = open_inbox_file(&inbox_file, false, false, false)?;
    Ok(read_items_from_file(&mut file)?.items)
}

pub fn ack_inbox(app_data_dir: &Path, ids: &[String]) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }

    let _guard = INBOX_LOCK
        .lock()
        .map_err(|_| "inbox lock poisoned".to_string())?;

    let (inbox_dir, inbox_file) = inbox_paths(app_data_dir);
    reject_if_symlink(&inbox_dir)?;
    if !inbox_file.exists() {
        return Ok(());
    }

    let mut file = open_inbox_file(&inbox_file, false, false, false)?;
    let contents = read_items_from_file(&mut file)?;
    drop(file);
    // Before the rewrite below removes them from the inbox.
    quarantine_lines(&inbox_dir, &contents.corrupt)?;

    let ack_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let remaining: Vec<CaptureItem> = contents
        .items
        .into_iter()
        .filter(|item| !ack_set.contains(item.id.as_str()))
        .collect();

    let tmp_path = inbox_dir.join(format!(".capture-inbox-{}.tmp", Uuid::new_v4()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
        if O_NOFOLLOW_FLAG != 0 {
            opts.custom_flags(O_NOFOLLOW_FLAG);
        }
    }

    let mut tmp_file = opts
        .open(&tmp_path)
        .map_err(|e| format!("failed to create temp inbox file: {e}"))?;

    for item in &remaining {
        let mut line = serde_json::to_string(item)
            .map_err(|e| format!("failed to serialize remaining item: {e}"))?;
        line.push('\n');
        tmp_file
            .write_all(line.as_bytes())
            .map_err(|e| format!("failed to write temp inbox file: {e}"))?;
    }
    tmp_file
        .sync_all()
        .map_err(|e| format!("failed to sync temp inbox file: {e}"))?;
    drop(tmp_file);

    fs::rename(&tmp_path, &inbox_file)
        .map_err(|e| format!("failed to replace capture inbox: {e}"))?;

    Ok(())
}

#[tauri::command]
pub fn peek_capture_inbox(app: tauri::AppHandle) -> Result<Vec<CaptureItem>, String> {
    use tauri::Manager;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?;
    peek_inbox(&app_data_dir)
}

#[tauri::command]
pub fn ack_capture_inbox(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    use tauri::Manager;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?;
    ack_inbox(&app_data_dir, &ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pebble-inbox-test-{name}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parses_capture_url_decodes_before_stripping_c0_and_enforces_cap() {
        let empty = parse_capture_url("notesapp://capture").expect("empty capture url");
        assert_eq!(empty, "");

        let parsed = parse_capture_url("notesapp://capture?text=hello%00%01world%0Aline2%09tab")
            .expect("valid capture url");
        assert_eq!(parsed, "helloworld\nline2\ttab");

        assert!(parse_capture_url("pebble://capture?text=hi").is_err());
        assert!(parse_capture_url("notesapp://other?text=hi").is_err());

        let oversized = format!(
            "notesapp://capture?text={}",
            "a".repeat(MAX_CAPTURE_TEXT_BYTES + 1)
        );
        assert!(parse_capture_url(&oversized).is_err());
    }

    #[test]
    fn append_peek_and_ack_preserve_concurrent_appends() {
        let dir = temp_test_dir("concurrent");
        let first = append_inbox(&dir, "first note", "cli").expect("append first");
        let peeked = peek_inbox(&dir).expect("peek");
        assert_eq!(peeked.len(), 1);
        assert_eq!(peeked[0].id, first.id);

        // Simulate a concurrent append after peek and before ack
        let second = append_inbox(&dir, "second note", "cli").expect("append second");
        ack_inbox(&dir, &[first.id]).expect("ack first only");

        let remaining = peek_inbox(&dir).expect("peek remaining");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, second.id);
        assert_eq!(remaining[0].text, "second note");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_500_entry_and_1mib_caps() {
        let dir_entries = temp_test_dir("cap-entries");
        for i in 0..MAX_INBOX_ENTRIES {
            append_inbox(&dir_entries, &format!("item {i}"), "cli").expect("append within cap");
        }
        let err = append_inbox(&dir_entries, "overflow", "cli")
            .expect_err("501st entry must be rejected");
        assert!(err.contains("500"));
        let _ = fs::remove_dir_all(&dir_entries);

        let dir_bytes = temp_test_dir("cap-bytes");
        let chunk = "x".repeat(16 * 1024);
        for _ in 0..63 {
            append_inbox(&dir_bytes, &chunk, "cli").expect("append chunk");
        }
        let err_bytes = append_inbox(&dir_bytes, &chunk, "cli")
            .expect_err("exceeding 1 MiB must be rejected");
        assert!(err_bytes.contains("1048576"));
        let _ = fs::remove_dir_all(&dir_bytes);
    }

    #[cfg(unix)]
    #[test]
    fn creates_inbox_with_0700_dir_and_0600_file_and_rejects_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let dir = temp_test_dir("perms");
        append_inbox(&dir, "secret capture", "cli").expect("append");

        let inbox_dir = dir.join(INBOX_DIR_NAME);
        let inbox_file = inbox_dir.join(INBOX_FILE_NAME);
        let dir_mode = fs::metadata(&inbox_dir).expect("dir meta").permissions().mode() & 0o777;
        let file_mode = fs::metadata(&inbox_file).expect("file meta").permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700);
        assert_eq!(file_mode, 0o600);

        let sym_dir = temp_test_dir("symlink");
        let target = sym_dir.join("outside.jsonl");
        fs::write(&target, "").expect("write target");
        let inbox_sub = sym_dir.join(INBOX_DIR_NAME);
        fs::create_dir_all(&inbox_sub).expect("create inbox sub");
        symlink(&target, inbox_sub.join(INBOX_FILE_NAME)).expect("create symlink");

        let err = append_inbox(&sym_dir, "blocked", "cli").expect_err("symlink must be rejected");
        assert!(err.contains("symlink"));

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&sym_dir);
    }

    #[test]
    fn corrupt_line_does_not_block_or_lose_captures() {
        let dir = std::env::temp_dir().join(format!("pebble-corrupt-{}", Uuid::new_v4()));
        let first = append_inbox(&dir, "first", "cli").unwrap();
        let (inbox_dir, inbox_file) = inbox_paths(&dir);
        // A write cut off mid-entry, with invalid UTF-8 and no trailing newline.
        let mut file = OpenOptions::new().append(true).open(&inbox_file).unwrap();
        file.write_all(b"{\"id\":\"cut \xff").unwrap();
        drop(file);

        let second = append_inbox(&dir, "second", "cli").unwrap();
        let ids: Vec<String> = peek_inbox(&dir).unwrap().into_iter().map(|i| i.id).collect();
        assert_eq!(ids, vec![first.id.clone(), second.id.clone()]);

        ack_inbox(&dir, std::slice::from_ref(&first.id)).unwrap();
        let left = peek_inbox(&dir).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, second.id);
        let aside = fs::read(inbox_dir.join(CORRUPT_FILE_NAME)).unwrap();
        assert_eq!(aside, b"{\"id\":\"cut \xff\n");
        fs::remove_dir_all(&dir).unwrap();
    }
}
