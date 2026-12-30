# @pebble/edge-api

Hono sync and device-pairing API for any recent Postgres (tested on 16). `src/node.ts` runs it on Node, `src/index.ts` on Cloudflare Workers. Tests use PGlite, plus a real Postgres when `TEST_DATABASE_URL` is set.

To set up a server, follow [docs/SELF_HOSTING.md](../../docs/SELF_HOSTING.md). It also lists every setting.

## Row level security

`sql/schema.sql` and `sql/auth.sql` turn on row level security without policies. The server connects as the owner of the tables, so it still reads them, while Supabase's public Data API does not. `sql/supabase.sql` adds the policies that direct Supabase sync needs.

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

## Live smoke check

Verify `\x` `BYTEA` round-trip and `ON CONFLICT` / `ignoreDuplicates` idempotency against a live database (using untracked `.env` credentials):

### Sync server (`POST /v1/sync/push` + `GET /v1/sync/pull` BYTEA & idempotency)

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
