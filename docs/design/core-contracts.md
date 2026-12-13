# packages/core — module contracts (v0)

Binding API for `@pebble/core`. Workers implement exactly these signatures; anything extra stays module-private.
Spec: `context.md` (v2). Deviations from the spec are listed at the end.

All dates are `YYYY-MM-DD` strings in the device's local time zone. All timestamps are ISO-8601 UTC strings.
No React/DOM imports. No `window`/`document`/`localStorage`. `globalThis.crypto` and `globalThis.indexedDB` are allowed.

## types.ts
Exactly the types in context.md §5.2 (`NoteKind`, `NoteMeta`, `SyncDelta`, `NoteRegistryEntry`, `SyncAdapter`), plus:
```ts
export interface CaptureItem { id: string; text: string; capturedAt: string; source: string } // id = UUIDv4
export interface Task { line: number; from: number; to: number; indent: number; checked: boolean; text: string; raw: string }
export interface VaultFile { path: string; content: string }
```

## ids.ts
```ts
newId(): string                                   // UUIDv4
dailyNoteId(vaultId: string, date: string): string // UUIDv5(namespace=vaultId, name=`daily:${date}`); throws on bad date / bad uuid
isIsoDate(s: string): boolean                     // strict YYYY-MM-DD and a real calendar date
localDateString(d: Date): string                  // local tz
addDays(date: string, n: number): string          // calendar math, DST-safe (use UTC internally)
```

## sync/codec.ts
```ts
bytesToBase64(b: Uint8Array): string;  base64ToBytes(s: string): Uint8Array   // pure TS, no Buffer/atob
bytesToPgHex(b: Uint8Array): string                 // "\\x" + lowercase hex
pgHexToBytes(s: string): Uint8Array                 // accepts \x prefix, any case; throws on odd length / bad char
makeDelta(a: { noteId: string; clientId: string; update: Uint8Array; encrypted: boolean; now?: Date }): SyncDelta
deltaBytes(d: SyncDelta): Uint8Array
```

## crypto.ts (WebCrypto)
```ts
PBKDF2_ITERATIONS = 600_000
class DecryptError extends Error {}
generateSalt(): Uint8Array                                                    // 16 random bytes
deriveKey(passphrase: string, salt: Uint8Array, iterations?: number): Promise<CryptoKey> // AES-GCM-256, extractable
encrypt(key: CryptoKey, plain: Uint8Array): Promise<Uint8Array>               // nonce(12) || ciphertext+tag
decrypt(key: CryptoKey, payload: Uint8Array): Promise<Uint8Array>             // throws DecryptError on any failure
exportRecoveryFile(key: CryptoKey, salt: Uint8Array, iterations: number): Promise<string> // JSON {v:1,kdf,iterations,salt,key} (b64)
importRecoveryFile(json: string): Promise<{ key: CryptoKey; salt: Uint8Array; iterations: number }>
makeKeyCheck(key: CryptoKey): Promise<string>       // b64 of encrypt("pebble-key-check")
verifyKeyCheck(key: CryptoKey, check: string): Promise<boolean> // false on wrong key, never throws
```

## registry.ts
```ts
toRegistryEntry(meta: NoteMeta, encrypted: boolean): NoteRegistryEntry
// encrypted → NO plainIndex key at all (not undefined-valued). Only id, kind, dailyDate, deletedAt.
```

## markdown.ts
Fences (``` and ~~~, any length ≥3, matching closer) and inline code spans are excluded from tags, links and tasks.
```ts
extractTitle(body: string): string      // first ATX H1 text, else first non-empty line stripped of md markers; ≤120 chars; '' if empty
extractExcerpt(body: string, max = 200): string // plain text after the title line, whitespace collapsed, md markers stripped
extractTags(body: string): string[]     // '#tag' / '#parent/child'; lowercased, deduped, sorted.
   // Needs start-of-line or whitespace or '(' before '#'. Chars: \p{L}\p{N}_- and '/' between segments.
   // Must contain ≥1 non-digit. Not headings ('# x', '##x' at line start), not URL fragments, not in code.
extractLinks(body: string): string[]    // [[target]], [[target|alias]], [[target#h]] → 'target' (trimmed); dedup, first-seen order
extractTasks(body: string): Task[]      // /^(\s*)[-*+] \[( |x|X)\] (.*)$/ outside fences; line 0-based; from/to = char offsets of the line;
                                        // indent = leading width (tab = 4)
toggleTaskAt(body: string, line: number): string // flips [ ]↔[x] on that line; returns body unchanged if not a task
```

## frontmatter.ts
```ts
interface Frontmatter { id: string; kind: NoteKind; dailyDate?: string; tags: string[]; pinned: boolean; archived: boolean;
                        accentColor?: string; createdAt: string; updatedAt: string }
serializeFrontmatter(f: Frontmatter): string  // "---\n" + keys in the order above, omit undefined optionals,
                                              // strings JSON-quoted, tags as ["a", "b/c"], booleans bare + "---\n"
parseFrontmatter(text: string): { data: Partial<Frontmatter>; body: string }
   // Reads our output AND Obsidian forms: bare/single/double-quoted scalars, `tags: [a, b]`, block lists (`tags:\n  - a`),
   // `tags: a, b`, leading '#' stripped. Unknown keys ignored. No frontmatter → { data: {}, body: text }.
```

## crdt.ts (Yjs)
Y.Doc layout: `Y.Text('body')`, `Y.Map('meta')`, `Y.Map('rollover')`, `Y.Map('captures')`.
meta keys: kind, dailyDate?, pinned, archived, accentColor?, createdAt, updatedAt, deletedAt (null), seed?, fmTags (string[] — frontmatter-only tags from import).
```ts
createNoteDoc(init: { kind: NoteKind; createdAt: string; dailyDate?: string; body?: string; seed?: boolean; accentColor?: string }): Y.Doc
   // kind 'daily' NEVER inserts body text (throws if body given for daily)
getBody(doc): string
getDocMeta(doc): { kind; dailyDate?; pinned; archived; accentColor?; createdAt; updatedAt; deletedAt: string|null; seed: boolean; fmTags: string[] }
setDocMeta(doc, patch: Partial<{ pinned; archived; accentColor: string|null; deletedAt: string|null; updatedAt; fmTags }>): void // one transaction
deriveNoteMeta(doc, id: string): NoteMeta   // tags = sorted union(extractTags(body + carried md), fmTags)
getRollover(doc): Array<{ sourceDate: string; markdown: string }>   // sorted by sourceDate asc
setRolloverEntry(doc, sourceDate: string, markdown: string): void
toggleCarriedTask(doc, sourceDate: string, line: number): void
encodeDoc(doc): Uint8Array;  applyUpdate(doc, u: Uint8Array, origin?: unknown): void;  mergeUpdates(us: Uint8Array[]): Uint8Array
```

## rollover.ts
```ts
ROLLOVER_LOOKBACK_DAYS = 60
buildCarriedMarkdown(source: Y.Doc): string  // unchecked tasks from body AND the source's own carried blocks, in that order
   // (carried first, by date). Relative indentation kept, min indent normalised to 0, lines joined with '\n', no trailing newline.
   // Tasks in fences ignored. '' if none.
rollover(today: Y.Doc, todayDate: string, getDaily: (date: string) => Promise<Y.Doc | null>, lookback = 60)
  : Promise<{ status: 'rolled' | 'already' | 'no-source'; sourceDate?: string }>
   // 1. today has ANY rollover key → 'already' (no write).
   // 2. scan todayDate-1 … todayDate-lookback (inclusive); first doc with buildCarriedMarkdown(doc) !== '' is the source.
   // 3. setRolloverEntry(today, sourceDate, md). Source is never modified.
```

## inbox.ts
```ts
drainCapturesInto(today: Y.Doc, items: CaptureItem[]): { applied: string[]; skipped: string[] }
   // For each item not in Y.Map('captures'): in ONE transaction append to body ("\n\n" separator if body non-empty, then text)
   // and captures.set(id, capturedAt). Already-present ids are skipped. Order: capturedAt asc, then id.
```

## store/
```ts
// docstore.ts: DocStore interface exactly as context.md §4.1, plus:
class DocRepo { constructor(store: DocStore, opts?: { compactAfter?: number /*100*/ })
  open(docId: string): Promise<Y.Doc>        // cached; applies stored updates with origin 'load'; persists every later update
  flush(): Promise<void>                      // resolves when all pending appendUpdate calls resolved
  compact(docId: string): Promise<boolean>    // if stored update count > compactAfter → replaceWithSnapshot(encodeDoc)
  close(docId: string): void }
// memory.ts: MemoryDocStore implements DocStore
// indexeddb.ts: IndexedDbDocStore implements DocStore (db 'pebble', stores 'updates' {docId, seq auto} + 'kv');
//   appendUpdate resolves on transaction 'complete'. requestPersistentStorage(): Promise<boolean> wraps navigator.storage.persist via globalThis.
```

## export.ts / import.ts
```ts
exportVault(docs: Array<{ id: string; doc: Y.Doc }>): VaultFile[]
   // skip deletedAt != null. Paths: daily/YYYY/YYYY-MM-DD.md, notes/<slug>.md, cards/<slug>.md.
   // slug: NFKD, strip diacritics, lowercase, non [a-z0-9] → '-', collapse/trim '-', ≤60 chars, '' → 'untitled'.
   // Dedupe: sort by (createdAt, id); 2nd+ duplicates get '-2', '-3' …
   // content = serializeFrontmatter(...) + for each carried block "## Carried from <date>\n\n<md>\n\n"
   //           + (if any carried) "<!-- pebble:end-carried -->\n\n" + body
importVault(files: VaultFile[], vaultId: string): Array<{ id: string; doc: Y.Doc }>
   // only *.md. kind: frontmatter > folder (daily/notes/cards) > filename YYYY-MM-DD.md → daily > 'note'.
   // daily id ALWAYS = dailyNoteId(vaultId, date). other ids: frontmatter id if valid UUID else newId().
   // Leading carried sections (up to the end marker) → rollover map. fmTags = frontmatter tags.
   // createdAt/updatedAt from frontmatter, else now. Body = rest, byte-exact.
zipVault(files: VaultFile[]): Uint8Array;  unzipVault(bytes: Uint8Array): VaultFile[]   // fflate
```
Invariant: `exportVault(importVault(exportVault(x)))` is byte-identical to `exportVault(x)`.

## Deviations from spec (record in PROGRESS)
1. `CaptureItem.id` added (spec §8.1 requires a capture UUID; §8 bridge signature lacked it).
2. `meta.updatedAt` and `meta.fmTags` live in the Y.Doc so export→import→export is byte-identical.
3. Export adds `<!-- pebble:end-carried -->` after carried sections so import can split them from a body that starts with `##`.
4. Rollover source includes the source day's own carried blocks, so unchecked tasks keep moving forward.
5. Known limit: two offline devices that pick DIFFERENT source dates (one missed a sync) produce two blocks with different keys. Rule 1 stops it once either has synced.
