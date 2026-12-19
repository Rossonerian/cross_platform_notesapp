# @pebble/edge-api

Edge-pure Hono sync and device-pairing API backed by Postgres (Neon in production, PGlite in tests).

## Security Warning (Supabase Deployment)

> **WARNING:** Deploying `sql/schema.sql` to Supabase without uncommenting Row-Level Security (`sql/schema.sql:39-45`) exposes all tenants' notes to any holder of the `anon` key. Before applying `sql/schema.sql` to Supabase, you **must** uncomment:
>
> - `ALTER TABLE notes ENABLE ROW LEVEL SECURITY;` + `CREATE POLICY notes_owner ...`
> - `ALTER TABLE note_updates ENABLE ROW LEVEL SECURITY;` + `CREATE POLICY note_updates_owner ...`
> - `ALTER TABLE assets ENABLE ROW LEVEL SECURITY;` + `CREATE POLICY assets_owner ...`

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`) and configure:

- `DATABASE_URL` — Neon Postgres connection string.
- `EDGE_BOOTSTRAP_SECRET` — Shared secret required for unauthenticated Device-1 bootstrap (`POST /v1/pair/create`). If unset, unauthenticated bootstrap returns `503`.
- `CORS_ORIGINS` — Comma-separated allowlist of origins. When empty/unset, `Access-Control-Allow-Origin` is omitted (fail-closed, never `*`). Mobile apps require `https://localhost` (Android) and `capacitor://localhost` (iOS); the desktop app requires the Tauri origins (`tauri://localhost` on macOS/Linux, `http://tauri.localhost` on Windows).

## Device-1 Bootstrap (`curl`)

1. Create a single-use 10-minute pairing code and vault using `X-Bootstrap-Secret`:

```bash
curl -sS -X POST https://your-edge-api.example.com/v1/pair/create \
  -H "Content-Type: application/json" \
  -H "X-Bootstrap-Secret: $EDGE_BOOTSTRAP_SECRET" \
  -d '{}'
```

2. Claim the pairing code to receive a device bearer token:

```bash
curl -sS -X POST https://your-edge-api.example.com/v1/pair/claim \
  -H "Content-Type: application/json" \
  -d '{"code":"<CODE_FROM_STEP_1>","deviceName":"Device 1"}'
```

## Live Neon / Supabase Smoke Check

Verify `\x` `BYTEA` round-trip and `ON CONFLICT` / `ignoreDuplicates` idempotency against a live database (using untracked `.env` credentials):

### Neon (`POST /v1/sync/push` + `GET /v1/sync/pull` BYTEA & idempotency)

```bash
node -e '
const base = process.env.EDGE_API_URL;
const token = process.env.EDGE_DEVICE_TOKEN;
const noteId = crypto.randomUUID();
const updateId = crypto.randomUUID();
const payloadB64 = Buffer.from([1, 2, 3, 255]).toString("base64");
const body = {
  registry: [{ id: noteId, kind: "note", deletedAt: null, plainIndex: { title: "Smoke", tags: [], pinned: false, archived: false } }],
  updates: [{ clientUpdateId: updateId, noteId, clientId: "smoke", payloadB64, encrypted: false, createdAt: new Date().toISOString() }]
};
const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
const r1 = await fetch(`${base}/v1/sync/push`, { method: "POST", headers, body: JSON.stringify(body) }).then(r => r.json());
const r2 = await fetch(`${base}/v1/sync/push`, { method: "POST", headers, body: JSON.stringify(body) }).then(r => r.json());
const pulled = await fetch(`${base}/v1/sync/pull?sinceSeq=0`, { headers }).then(r => r.json());
console.log({ r1, r2, match: pulled.updates.find(u => u.clientUpdateId === updateId)?.payloadB64 === payloadB64 });
'
```

### Supabase (`\x` `BYTEA` + `ignoreDuplicates`)

```bash
node -e '
import { createClient } from "@supabase/supabase-js";
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const noteId = crypto.randomUUID();
const updateId = crypto.randomUUID();
const hex = "\\x010203ff";
await sb.from("notes").upsert({ id: noteId, user_id: "smoke-user", kind: "note" });
await sb.from("note_updates").upsert(
  { client_update_id: updateId, note_id: noteId, user_id: "smoke-user", client_id: "smoke", payload: hex, encrypted: false },
  { onConflict: "client_update_id", ignoreDuplicates: true }
);
const { data } = await sb.from("note_updates").select("payload").eq("client_update_id", updateId).single();
console.log({ roundTripOk: data?.payload === hex, payload: data?.payload });
'
```
