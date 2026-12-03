# CampusHub AIMS

Campus ERP for Arundhati Medical College & Hospital — attendance, leave workflow and
role dashboards for students, faculty and administration.

The app is a **Next.js (App Router)** project in [`web/`](web/), deployed on an
**EC2** box (systemd running `next start` behind Caddy for automatic HTTPS) with a
**Supabase Postgres** backend (the whole ERP database stored as one `jsonb` row,
read/written through `web/app/api/[op]/route.js`).

> The previous static HTML/JS app (served by a Node `server.js` with SQLite) was retired
> in favour of this Next.js build. See git history for that earlier implementation.

## Run locally

```bash
cd web
npm install
npm run dev        # http://localhost:3000
```

Without Supabase env vars the app falls back to seeded **offline mode** (browser
`localStorage`), so it runs with no backend for local development.

## Production (EC2 + Caddy + Supabase)

- **Backend:** set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, and run
  the `web/db/NNN_*.sql` files once, in order, in Supabase → SQL Editor (a new, empty database).
- **First-time / reconfigure the box** (as root), which installs Node 22 + Caddy, writes
  the systemd unit + Caddyfile, stores the Supabase creds, builds and starts the app:

  ```bash
  cd /opt/arundhati-erp
  sudo DOMAIN=campushub.aims.ac.in \
       REPO=https://github.com/umasuryasrinivas2468/arundhati-erp.git BRANCH=main \
       SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
       bash deploy/setup.sh
  ```

- **Ongoing deploys are automatic:** every push to `main` runs
  `.github/workflows/deploy.yml` — build check → AWS SSM (GitHub OIDC role
  `arundhati-erp-deploy`, no SSH; port 22 is closed) → `git reset` + `npm ci` +
  `next build` → restart → health check that the app reads Supabase (rolls back on failure).
  No deploy secrets: Supabase creds + `SESSION_SECRET` live in `/var/lib/arundhati-erp/env` on the server.
  Shell on the box: `aws ssm start-session --target i-00cc1aa6efa0d5107` (needs the Session Manager plugin).

See [`web/README.md`](web/README.md) for the app structure.
