#!/usr/bin/env bash
# Runs on the host, from deploy.yml, once the runner has rsynced the source
# and uploaded the dist tarball it BUILT (the host no longer runs `npm run
# build`: 100 s of the old deploy, on the box every app shares).
#
#   scripts/deploy-release.sh <sha> <dist-tarball> [seed]
#
# Order: dependencies (only when the lock file changed) -> snapshot of what is
# live -> swap the prebuilt dists in -> keep old web chunks -> DB backup ->
# migrate -> RLS gate -> optional seed -> host setup -> pm2 reload. A failure
# after the swap puts the snapshot back (scripts/release.sh rollback).
set -Eeuo pipefail

ROOT="${TUPO_ROOT:-/opt/apps/nga-communication-module}"
sha="${1:?commit sha}" tarball="${2:?dist tarball}" seed="${3:-false}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "deploy: not a commit sha: $sha" >&2; exit 2; }
cd "$ROOT"
# The release id on every error row and in the web bundle (R-05);
# `pm2 reload --update-env` below hands it to the services.
export TUPO_RELEASE="${sha:0:8}"

# NOTE: deliberately no `npm prune --omit=dev`. Unlike the MIS and TaskMentor,
# Tupo needs devDependencies at deploy time: the migration runner is tsx.
# The marker lives inside node_modules, so `npm ci` (which empties it) also
# forgets it, and rsync never touches it.
hash="$({ cat package-lock.json; node -v; } | sha256sum | cut -c1-16)"
marker="node_modules/.tupo-deps-hash"
if [ -d node_modules ] && [ "$(cat "$marker" 2>/dev/null)" = "$hash" ]; then
  echo "deploy: dependencies unchanged ($hash), skipping npm ci"
else
  npm ci --no-audit --no-fund
  echo "$hash" > "$marker"
fi

# R-06: keep what is running now, so a bad release can be put back.
bash scripts/release.sh snapshot

stage="$(mktemp -d "$ROOT/.incoming-dist.XXXXXX")"
tar -xzf "$tarball" -C "$stage"
rm -f -- "$tarball"
dists="$(cd "$stage" && ls -d apps/*/dist packages/*/dist 2>/dev/null || true)"
[ -n "$dists" ] || { echo "deploy: the tarball holds no dist folders" >&2; rm -rf -- "$stage"; exit 1; }
[ -f "$stage/apps/web/dist/index.html" ] || { echo "deploy: the tarball has no web build" >&2; rm -rf -- "$stage"; exit 1; }

swapped=""
on_error() {
  local rc=$?
  trap - ERR
  rm -rf -- "$stage"
  if [ -n "$swapped" ]; then
    echo "deploy: FAILED after the new build went in; putting the previous release back" >&2
    bash scripts/release.sh rollback || echo "deploy: the rollback failed too. Run 'npm run health' and 'pm2 logs' now." >&2
  fi
  exit "$rc"
}
trap on_error ERR

# Each dist is swapped by rename, so nothing serves a half-written folder.
for d in $dists; do
  case "$d" in apps/*/dist|packages/*/dist) ;; *) echo "deploy: unexpected path $d" >&2; false ;; esac
  rm -rf -- "$d.fd-old"
  if [ -e "$d" ]; then mv -T "$d" "$d.fd-old"; fi
  swapped=1
  mv -T "$stage/$d" "$d"
  rm -rf -- "$d.fd-old"
done
rm -rf -- "$stage"

# Tabs opened before this deploy still load the chunks they know.
bash scripts/release.sh keep-assets

# A database backup before every migration run (newest 10 kept).
# Since 0046 every tenant table has FORCE ROW LEVEL SECURITY, so a
# plain dump as the owner is refused ("query would be affected by
# row-level security"). Dump as tupo_platform — whose policy on
# every tenant table is USING (true) — with row security on, which
# reads every school's rows.
mkdir -p "$HOME/tupo-backups"
PGPASSWORD="$(cat "$HOME/.tupo/db_password")" pg_dump -h 127.0.0.1 -U tupo \
  --role=tupo_platform --enable-row-security -Fc tupo_prod \
  -f "$HOME/tupo-backups/tupo_prod-$(date -u +%Y%m%dT%H%M%SZ)-deploy.dump"
# shellcheck disable=SC2012  # names are timestamps
ls -1t "$HOME"/tupo-backups/*-deploy.dump | tail -n +11 | xargs -r rm -f --

# Migrations are idempotent (each file is recorded once applied), so running
# them on every deploy is safe and means a schema change never has to be
# remembered as a manual step.
npm run db:migrate

# School isolation gate: every table and partition with tenant_id must be
# under FORCE RLS with the tenant_isolation policy (on tupo_tenant_id()), and
# every table without tenant_id must be on the global allowlist
# (packages/db/src/rlsCoverage.ts). On any offender it exits 1, which fails
# the deploy here, BEFORE pm2 reload, so the new release never goes live on it.
npm run --silent db:rls-check

# RBAC seeding is deliberately NOT run on every deploy: seedRbac REPLACES each
# system role's permission grants with DEFAULT_ROLE_PERMISSIONS from code.
# Only a manual workflow_dispatch run with "seed" checked runs it.
if [ "$seed" = "true" ]; then
  npm run db:seed
else
  echo "skipping db:seed (run workflow_dispatch with seed=true to run it)"
fi

# One-time and self-healing host setup (push keys, alert recipients, Redis
# ceiling, mail backfill, API cluster mode). Idempotent.
bash scripts/deploy-setup.sh

# reload, not restart: pm2 replaces the processes without dropping the
# listening socket, so an in-flight request is not killed.
pm2 reload ecosystem.config.cjs --update-env
pm2 save
trap - ERR
echo "$sha" > .deployed-sha
echo "deploy: released $sha"
