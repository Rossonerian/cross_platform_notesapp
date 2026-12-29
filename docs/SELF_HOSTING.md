# Set up your own sync server

Pebble works without a server. Your notes stay on the device until you turn on sync.
Set up a server when you want the same notes on several devices.

You need two things:

1. **A Postgres database**, which keeps the notes.
2. **The Pebble sync server**, a small program between your devices and the database.

Any recent Postgres works. We tested version 16. The hosts below are examples, not requirements.

## Pick a setup

| Setup | Cost | Good for | What to know |
|---|---|---|---|
| [A. Neon + Render](#a-neon--render-free-no-terminal) | Free | Most people. No terminal needed | The server sleeps after 15 minutes without use. The next sync takes about a minute |
| [B. Your own computer or server](#b-your-own-computer-or-server-docker) | Free on a machine you own | Keeping everything at home | You look after the machine, HTTPS and backups |
| [C. An always-on paid host](#c-always-on-paid-hosts) | From about $5 to $7 a month | Quick sync at any time | Same steps as A |
| [D. Supabase as the database](#d-supabase-as-the-database) | Free, or from $25 a month | People who already use Supabase | A free project is paused after about a week of low use |
| [E. Supabase without a sync server](#e-supabase-without-a-sync-server) | Free, or from $25 a month | People who do not want to run a server | More setup, and one known sync limit |
| [F. Cloudflare Workers + Neon](#f-cloudflare-workers--neon) | Free for normal use | People who use the terminal | No sleeping server |

If you are not sure, choose A.

**Which of these did we test?** We ran setup B from start to finish with Docker, without the HTTPS part. We also tested a database with its own certificate, and the server in Cloudflare's local test runtime.
We have not tested the steps for the other hosts on live accounts. They come from each host's documentation.

### Database plans

Prices were checked on 29 December 2026 and can change. Check the linked page before you pay.

| Host | Free plan | Paid plan |
|---|---|---|
| [Neon](https://neon.com/pricing) | 1 GB per project, no card, does not expire | Pay for what you use |
| [Supabase](https://supabase.com/pricing) | 500 MB, two projects, paused after about a week of low use | From $25 a month |
| [Aiven](https://aiven.io/pricing) | 1 GB, may be powered off when unused | From $5 a month |
| [Render Postgres](https://render.com/pricing) | **Do not use for notes.** It expires after 30 days and is then deleted | From $6 a month, plus storage |

### Your server needs HTTPS

The apps only connect to an address that starts with `https://`. The one exception is a server on the same device, such as `http://localhost:8787`.
Render, Railway, Fly and Cloudflare give you an `https://` address. For a server at home, see [HTTPS at home](#https-at-home).

## A. Neon + Render (free, no terminal)

1. Create an account at [neon.com](https://neon.com) and create a project.
2. In Neon, select **Connect** and copy the connection string. It starts with `postgresql://`. Treat it like a password.
3. On GitHub, fork the Pebble repository to your account.
4. Create an account at [render.com](https://render.com). Select **New > Blueprint** and choose your fork. Render reads `render.yaml` from it.
5. Render asks for `DATABASE_URL`. Paste the connection string from step 2.
6. Start the deploy and wait until the service is live. The server creates its tables by itself.
7. Open your service in Render. Copy its address, for example `https://pebble-sync-abcd.onrender.com`.
8. On the **Environment** page, show and copy `EDGE_BOOTSTRAP_SECRET`. Render made it for you.
9. Go to [Connect your devices](#connect-your-devices).

To check the server, open its address with `/v1/health` at the end. You should see `ok`.

## B. Your own computer or server (Docker)

You need [Docker](https://docs.docker.com/get-docker/), Node.js 22 or newer, and pnpm 10.

1. Get the code and install it:

   ```bash
   git clone https://github.com/Rossonerian/cross_platform_notesapp.git
   ```

   ```bash
   cd cross_platform_notesapp
   ```

   ```bash
   pnpm install --frozen-lockfile
   ```

2. Create the settings. This makes the passwords for you and writes them to `apps/edge-api/.env`:

   ```bash
   pnpm selfhost setup --docker
   ```

3. Start the database and the server:

   ```bash
   docker compose --env-file apps/edge-api/.env up -d --build
   ```

4. Open <http://localhost:8787/v1/health>. You should see `ok`.

The server now answers on this computer only. Other devices need HTTPS.

Always keep `--env-file apps/edge-api/.env` in `docker compose` commands. The passwords are in that file.
The database password is fixed when the database is first created, so do not change `POSTGRES_PASSWORD` later.

### HTTPS at home

Choose one:

- **Tailscale.** Good when only your own devices need access. Install [Tailscale](https://tailscale.com) on the server and on your devices, then run `tailscale serve --bg 8787` on the server. Use the `https://…ts.net` address it prints. You do not need a domain or an open port.
- **Your own domain.** Point the domain to your server and open ports 80 and 443. Add `PEBBLE_DOMAIN=sync.example.com` with your own domain to `apps/edge-api/.env`. Then start the included Caddy web server, which gets the certificate:

  ```bash
  docker compose --env-file apps/edge-api/.env --profile https up -d --build
  ```

### Without Docker

Use this with a hosted database, or with Postgres that you already run.

```bash
pnpm selfhost setup
```

This asks for the database address, tests it, creates the tables and makes the bootstrap secret. Then start the server:

```bash
pnpm --filter @pebble/edge-api start
```

## C. Always-on paid hosts

These hosts run the same `apps/edge-api/Dockerfile`. Build it from the top folder of the repository, not from `apps/edge-api`.

| Host | Price | How |
|---|---|---|
| [Render](https://render.com/pricing) | From $7 a month | Follow setup A, then change the service from Free to a paid instance |
| [Railway](https://railway.com/pricing) | Hobby plan, $5 a month | Create a project from your fork, set the Dockerfile path to `apps/edge-api/Dockerfile`, and add a Postgres database or use Neon |
| [Fly.io](https://fly.io/docs/about/pricing/) | Pay for what you use, card required | `fly launch --dockerfile apps/edge-api/Dockerfile`, internal port 8787 |
| Any virtual server | Depends on the host | Follow setup B with your own domain |

Set `DATABASE_URL` and `EDGE_BOOTSTRAP_SECRET` in the host's settings page. For the secret, use a random value of at least 32 characters. This command makes one:

```bash
openssl rand -hex 32
```

## D. Supabase as the database

Your devices talk to your sync server, and the server keeps the notes in Supabase. Do the steps of A, B (without Docker) or C with these differences:

1. In Supabase, select **Connect** and copy the **Session pooler** address, with port 5432. The "Direct connection" address often fails because it needs IPv6.
2. Replace `[YOUR-PASSWORD]` in it with your database password.
3. In **Database settings > SSL configuration**, download the certificate.
   - With `pnpm selfhost setup`: add `DATABASE_CA_FILE=/path/to/the-certificate.crt` to `apps/edge-api/.env` before you run it.
   - On a host such as Render: open the file in a text editor, add a setting named `DATABASE_CA_CERT`, and paste the whole text into it.

The tables are closed to Supabase's public API, so only your server can read them.

Aiven also uses its own certificate. Download **CA certificate** from the service's overview page and use it in the same way.

## E. Supabase without a sync server

The app signs in to your Supabase project directly. Choose this **or** a sync server, not both on one database.

> **Known limit.** If two devices save at the same moment, a third device can miss one of the edits until that note changes again. A sync server does not have this problem.

1. Create a Supabase project. In the **SQL Editor**, run all of [`sql/schema.sql`](../sql/schema.sql).
2. Then run all of [`sql/supabase.sql`](../sql/supabase.sql). It lets each signed-in person reach only their own notes. Sync does not work without it.
3. Set up sign-in emails. The app needs a **code**, but Supabase sends a link by default.
   - In **Authentication > Emails**, add `{{ .Token }}` to both the "Magic link or OTP" and "Confirm sign up" templates.
   - Free projects created on or after 3 June 2026 cannot edit the templates until you connect your own email service (custom SMTP) or move to a paid plan.
   - Supabase's built-in email only sends to members of your project team, and only two emails an hour.
4. Create your own user, then turn off new sign-ups in the authentication settings so that strangers cannot use your project.
5. In **Project settings > API keys**, copy the project URL and the publishable key (`sb_publishable_…`). An older `anon` key also works. **Never put the secret or `service_role` key in the app.**
6. In Pebble, open **Settings > Sync > Supabase**. Enter the URL, the key and your email. Select **Send OTP**, type the code, and select **Verify OTP**.
7. Do step 6 on each device with the same email.

## F. Cloudflare Workers + Neon

Use Neon here. We have not checked that a database with its own certificate, such as Supabase or Aiven, works on Workers.

1. Create the Neon database and copy its connection string, as in setup A.
2. On your computer, run `pnpm install --frozen-lockfile` and `pnpm selfhost setup`. This creates the tables and the secret.
3. Deploy, then add the two settings. Copy the values from `apps/edge-api/.env` when asked:

   ```bash
   cd apps/edge-api
   ```

   ```bash
   npx wrangler deploy
   ```

   ```bash
   npx wrangler secret put DATABASE_URL
   ```

   ```bash
   npx wrangler secret put EDGE_BOOTSTRAP_SECRET
   ```

After an update, run `pnpm --filter @pebble/edge-api migrate` before you deploy. Workers do not update the tables by themselves.

## Connect your devices

**First device**

1. Open **Settings > Sync** and choose **Edge API**.
2. Enter the server address in **Edge URL** and give the device a name.
3. Enter the bootstrap secret and select **First-device setup**.

Do this **once only**. Doing it on a second device creates a second, separate set of notes.

**Every other device**

1. On a connected device, select **Generate pairing code**. The code works once, for 10 minutes.
2. On the new device, enter the same address and the code, then select **Pair with code**.

**Encryption.** Without it, the server and the database host can read your notes. With **Turn on encryption**, the note text is encrypted on your device first.
Save the recovery file somewhere safe. Nobody can restore encrypted notes without the passphrase or that file.

## Settings

The server reads these from its environment, or from `apps/edge-api/.env` when you start it by hand. Never commit that file.

| Name | Needed | Meaning |
|---|---|---|
| `DATABASE_URL` | Yes | Postgres address. Put special characters in the password in percent form, for example `@` as `%40` |
| `EDGE_BOOTSTRAP_SECRET` | Yes | Lets the first device connect. At least 32 characters |
| `DATABASE_CA_CERT` | Supabase, Aiven | The host's certificate |
| `CORS_ORIGINS` | No | Leave empty for the Pebble apps. If you host the web app yourself, list its address **and** the default ones: `https://localhost,capacitor://localhost,tauri://localhost,http://tauri.localhost` |
| `HOST`, `PORT` | No | Where the server listens. Default `127.0.0.1` and `8787`; `0.0.0.0` in Docker |
| `POSTGRES_PASSWORD`, `PEBBLE_PORT`, `PEBBLE_DOMAIN` | Docker only | Database password, local port, and your domain |

## Look after it

**Check it**

```bash
pnpm selfhost check
```

This reports whether the settings, the database, the tables and their protection are in order. With Docker, run it inside the server:

```bash
docker compose --env-file apps/edge-api/.env exec api node apps/edge-api/dist/selfhost.js check
```

**Back up**

- In the app: **Settings > Export Backup (.zip)**. Do this now and then even if you have a server.
- Docker database:

  ```bash
  docker compose --env-file apps/edge-api/.env exec -T db pg_dump -U pebble pebble > pebble-backup.sql
  ```

- Hosted database: use the host's backups, or run `pg_dump "$DATABASE_URL" > pebble-backup.sql`.

A backup of the database contains your notes. Keep it as safe as the notes. Restore one into an empty database at least once, so that you know it works:

```bash
psql "$NEW_DATABASE_URL" < pebble-backup.sql
```

**Update.** Make a backup, get the new version, then update the server before the apps. With Docker:

```bash
git pull
```

```bash
docker compose --env-file apps/edge-api/.env up -d --build
```

**Go back to an older version.** Check out the older version and start it again. Database changes so far do not get in its way. If an older server suddenly sees no notes, it is not using the database user that created the tables. Use that user.

**Move to another host.** Back up the old database, restore it into the new one, and start the server there with the new `DATABASE_URL`. If the server address stays the same, you are done. If it changes, disconnect each device and pair it again: use `pnpm selfhost recover` to get the first code. Do not use **First-device setup**.

**You lost every device.** Your notes are still in the database. Run this where the server's settings are:

```bash
pnpm selfhost recover
```

It prints a pairing code for your existing notes. With Docker, run it inside the server:

```bash
docker compose --env-file apps/edge-api/.env exec api node apps/edge-api/dist/selfhost.js recover
```

For a hosted server, put the same `DATABASE_URL` in `apps/edge-api/.env` on your computer and run `pnpm selfhost recover` there.

## If something does not work

| What you see | What to do |
|---|---|
| The first sync takes a minute | A free server was asleep. Wait and try again |
| `Invalid bootstrap secret` | Copy the secret again, without spaces. It must match the server's `EDGE_BOOTSTRAP_SECRET` |
| `EDGE_BOOTSTRAP_SECRET must be at least 32 characters` | Set a longer secret and restart the server |
| `Too many failed pairing attempts` | Wait one minute |
| `Invalid or expired pairing code` | Make a new code. Each one works once, for 10 minutes |
| `DATABASE_URL is not configured` | Add it in the host's settings and deploy again |
| A certificate error | See [Supabase as the database](#d-supabase-as-the-database), step 3 |
| "Host not found" or "network unreachable" with Supabase | Use the **Session pooler** address |
| Wrong password, but you are sure it is right | Put special characters in percent form |
| The app refuses the address | It must start with `https://` |
| A new device shows no notes | It was set up with **First-device setup**. Disconnect it and use a pairing code |

## Before you rely on it

- [ ] You have restored one backup into an empty database.
- [ ] `/v1/health` opens over `https://`, and a free uptime monitor watches it.
- [ ] A spending limit is set on paid hosts.
- [ ] Two-step sign-in is on for the database and server hosts.
- [ ] Your recovery file is saved if you use encryption.
- [ ] If you run your own proxy, it sends `Strict-Transport-Security` and limits requests per address. The included Caddy file sends the header but does not limit requests.
- [ ] If you host the web app, its server also sends `X-Frame-Options: DENY`.
