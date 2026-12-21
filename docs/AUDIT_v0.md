# v0 audit (2026-12-21)

Audited commit `2841ae0` for local-only use on macOS, Windows and Android. Five independent read-only reviews (storage, security, core logic, native shells, UI), each finding checked against the code. The fixes were then reviewed separately.

## Fixed

| Severity | Problem | Now |
| :--- | :--- | :--- |
| Critical | One failed save hid everything typed after it in that note after a restart, with no warning | Failed edits are kept and stored again; a banner shows while anything is unsaved |
| High | Importing another device's backup replaced the daily note for the same date | The imported text is added to it |
| High | If the database could not open, the app stayed on "Loading vault..." | Error screen with retry and export |
| High | Android: a retry or WebView reload could fail with "Connection pebble already exists" | Leftover connections are closed first |
| High | One unreadable note hid other notes and blocked backups | It is skipped, and the backup reports how many were unreadable |
| High | Delete could not be undone in the app | Board has a Deleted list with Restore |
| High | Tasks in files with Windows line endings were not recognised or carried over | Recognised; imports are normalised |
| High | Import: undated files in `daily/` became today's note; names containing `..` were skipped | Imported as normal notes |
| High | Desktop: one damaged line blocked all quick captures | The line is moved to `capture-inbox.corrupt.jsonl` |
| High | Sync: an upload could be marked encrypted without being encrypted (not reachable through the app's own sync button) | Refused while the vault is locked |
| Medium | Board could show old titles after the app was killed; duplicate daily files overwrote each other in a backup; duplicate ids in an import | Fixed |
| Medium | Sync: edits made while turning on encryption were dropped from the upload queue | They stay queued |
| Medium | Android/iOS folder import failed on large images; Android shares with a charset were dropped; `pebble --capture` on a cold start opened no dialog | Fixed |
| Medium | Maths unstyled in desktop and mobile apps; tag filter could not be cleared; board stuck at 3 columns on a phone; search opened behind other dialogs | Fixed |
| Low | Wrong storage text per platform; console flash on Windows; toast under the gesture bar | Fixed |

## Open

| Severity | Item |
| :--- | :--- |
| Medium | Importing an older backup replaces newer text in cards and notes that have the same id. This is how restore is specified; daily notes are merged. |
| Medium | Stored edits are never compacted, so notes with very long histories open more slowly over time. `DocRepo.compact()` also has a race to fix before it is used. |
| Medium | With about 1000 notes, every keystroke refreshes the whole note index. Not measured on a phone. |
| Medium | Before using Supabase: row-level security in `sql/schema.sql` is commented out and must be enabled. |
| Medium | A zip that lies about its size can still use a lot of memory during import. Import only zips you trust. |
| Low | Encrypted sync data is not bound to its note id; a sync requested during another sync can wait for the next edit. |
| Low | Dialogs do not trap Tab; choosing Material You again replaces a custom colour until restart; the Today header can be briefly wrong at midnight. |
| Info | `zvariant`, `zvariant_derive` and `zbus_names` (Linux only) are unmaintained. No known vulnerabilities in npm or Rust dependencies. |

## Checks

Typecheck and lint pass. 194 unit tests, 9 browser tests, 16 Rust tests and the Android JVM tests pass. macOS and Android packages build.

`UNVERIFIED`: running on any phone or on Windows or Linux; the iOS change was only syntax-checked; the Windows change has not been compiled.
