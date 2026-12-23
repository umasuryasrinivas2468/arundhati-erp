#!/usr/bin/env bash
# Per-release (run as root on the EC2 box, from the repo checkout at the commit to ship).
#
#   bash deploy/release.sh            build the checked-out web/ into a NEW folder, then switch to it
#   bash deploy/release.sh rollback   switch back to the previous folder (no rebuild)
#
# Builds never touch the live folder: each release lives in $RELEASES/<sha>-<time>/ and
# $RELEASES/current points at the live one, so a failed or half-done build can't break the site,
# and node_modules isn't deleted under the running app. node_modules is reused (hard links) when
# package-lock.json didn't change. The switch is a symlink swap + restart (~1-2 s).
# ponytail: single process, so a restart blips for a second. pm2 cluster reload if that matters.
#
# Env:
#   APP   (default /opt/arundhati-erp)   — repo checkout (source of web/ and these scripts)
#   DATA  (default /var/lib/arundhati-erp) — service state (env file)
#   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — written to the env file when provided
set -euo pipefail
APP="${APP:-/opt/arundhati-erp}"
DATA="${DATA:-/var/lib/arundhati-erp}"
RELEASES=/opt/arundhati-erp-releases
NODE=/usr/local/bin/node
NPM=/usr/local/bin/npm
mkdir -p "$RELEASES"

switch_to() { # DIR — point `current` at DIR atomically and restart
  ln -sfn "$1" "$RELEASES/current.tmp" && mv -T "$RELEASES/current.tmp" "$RELEASES/current"
  systemctl restart arundhati-erp
}

if [ "${1:-}" = rollback ]; then
  prev="$(cat "$RELEASES/previous" 2>/dev/null || true)"
  [ -n "$prev" ] && [ -d "$prev" ] || { echo "No previous release to roll back to"; exit 1; }
  echo "$(readlink -f "$RELEASES/current")" > "$RELEASES/previous"
  switch_to "$prev"
  echo "Rolled back to $prev"
  exit 0
fi

# 2 GB swap (once): the build runs next to the live app on a 2 GB box; without swap it can run out of memory.
if ! swapon --show | grep -q .; then
  [ -f /swapfile ] || { fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; }
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

id erp >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin erp
mkdir -p "$DATA"; chmod 700 "$DATA"; chown erp:erp "$DATA"
touch "$DATA/env"; chmod 600 "$DATA/env"; chown erp:erp "$DATA/env"

set_env() { # KEY VALUE — upsert into $DATA/env
  if grep -q "^$1=" "$DATA/env"; then
    sed -i "s|^$1=.*|$1=$2|" "$DATA/env"
  else
    echo "$1=$2" >> "$DATA/env"
  fi
}
[ -n "${SUPABASE_URL:-}" ] && set_env SUPABASE_URL "$SUPABASE_URL"
[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ] && set_env SUPABASE_SERVICE_ROLE_KEY "$SUPABASE_SERVICE_ROLE_KEY"
# Session-cookie signing key: made once, kept across deploys (changing it signs everyone out).
grep -q '^SESSION_SECRET=' "$DATA/env" || set_env SESSION_SECRET "$(openssl rand -hex 32)"
# Key the eSSL server's sync script sends (deploy/essl): made once, kept across deploys. Read it with:
#   sudo grep PUNCH_SYNC_KEY /var/lib/arundhati-erp/env
grep -q '^PUNCH_SYNC_KEY=' "$DATA/env" || set_env PUNCH_SYNC_KEY "$(openssl rand -hex 32)"
if ! grep -q '^SUPABASE_URL=' "$DATA/env" || ! grep -q '^SUPABASE_SERVICE_ROLE_KEY=' "$DATA/env"; then
  echo "WARNING: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing in $DATA/env — the app can't read data."
fi

# Live folder: the current release, or (first run after the old layout) the in-place build in $APP/web.
live="$(readlink -f "$RELEASES/current" 2>/dev/null || true)"
[ -n "$live" ] && [ -d "$live" ] || live="$APP/web"

sha="$(git -C "$APP" rev-parse --short HEAD)"
new="$RELEASES/$sha-$(date +%s)"
mkdir -p "$new"
git -C "$APP" archive HEAD web | tar -x --strip-components=1 -C "$new"
cd "$new"
if [ -d "$live/node_modules" ] && cmp -s "$live/package-lock.json" package-lock.json; then
  echo "package-lock.json unchanged: reusing node_modules"
  cp -al "$live/node_modules" node_modules
else
  "$NPM" ci --no-audit --no-fund
fi
"$NPM" run build
chown -R erp:erp "$new/.next"

cat > /etc/systemd/system/arundhati-erp.service <<EOF
[Unit]
Description=CampusHub AIMS (Next.js)
After=network.target
[Service]
User=erp
WorkingDirectory=$RELEASES/current
Environment=PORT=3000 NODE_ENV=production
EnvironmentFile=$DATA/env
ExecStart=$NODE $RELEASES/current/node_modules/next/dist/bin/next start -p 3000
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA $RELEASES -$APP/web/.next
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable arundhati-erp >/dev/null 2>&1 || true

echo "$live" > "$RELEASES/previous"
switch_to "$new"

# Keep only the new and previous releases; drop the old in-place build once it's no longer the fallback.
for d in "$RELEASES"/*/; do
  d="${d%/}"; [ -L "$d" ] && continue # the `current` link itself
  [ "$d" = "$new" ] || [ "$d" = "$live" ] || rm -rf "$d"
done
[ "$live" = "$APP/web" ] || rm -rf "$APP/web/node_modules" "$APP/web/.next"
echo "Released $sha ($new) — service restarted."
