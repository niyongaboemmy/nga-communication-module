#!/usr/bin/env bash
# Tests for scripts/deploy-release.sh + scripts/release.sh, in a throwaway
# folder: npm, pg_dump and pm2 are stand-ins that record what they were asked
# to do, everything else (tarballs, swaps, snapshots, rollback) is real.
#
#   bash scripts/test-deploy-release.sh
set -Eeuo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SANDBOX="$(mktemp -d "${TMPDIR:-/tmp}/tupo-deploy-test.XXXXXX")"
trap 'rm -rf -- "$SANDBOX"' EXIT
ROOT="$SANDBOX/root"
export HOME="$SANDBOX/home" TUPO_ROOT="$ROOT" TUPO_RELEASES="$SANDBOX/home/tupo-releases"
export CALLS="$SANDBOX/calls.log"
PASS=0 FAIL=0
ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }
check() { local n="$1"; shift; if "$@"; then ok "$n"; else bad "$n"; fi; }
eq() { [ "$1" = "$2" ] || { echo "       expected [$2] got [$1]"; return 1; }; }
run() { set +e; out="$("$@" 2>&1)"; rc=$?; set -e; }
called() { grep -qx -- "$1" "$CALLS"; }

# Stand-ins.
mkdir -p "$SANDBOX/bin" "$HOME/.tupo"
echo pw > "$HOME/.tupo/db_password"
cat > "$SANDBOX/bin/npm" <<'EOF'
#!/usr/bin/env bash
echo "npm $*" >> "$CALLS"
case "$*" in
  "ci --no-audit --no-fund") rm -rf node_modules; mkdir -p node_modules ;;
  "run db:migrate") [ -z "${FAIL_MIGRATE:-}" ] || { echo "migration failed" >&2; exit 1; } ;;
esac
EOF
cat > "$SANDBOX/bin/pg_dump" <<'EOF'
#!/usr/bin/env bash
echo "pg_dump" >> "$CALLS"
while [ $# -gt 0 ]; do [ "$1" = -f ] && { echo dump > "$2"; }; shift; done
EOF
cat > "$SANDBOX/bin/pm2" <<'EOF'
#!/usr/bin/env bash
echo "pm2 $* release=${TUPO_RELEASE:-}" >> "$CALLS"
EOF
chmod +x "$SANDBOX/bin/"*
export PATH="$SANDBOX/bin:$PATH"

# A host tree as the old deploys left it.
mkdir -p "$ROOT/scripts" "$ROOT/apps/web/dist/assets" "$ROOT/apps/api/dist" "$ROOT/packages/shared/dist" "$ROOT/node_modules"
cp "$SRC/release.sh" "$SRC/deploy-release.sh" "$ROOT/scripts/"
# shellcheck disable=SC2016  # expands when the stand-in runs
printf '#!/usr/bin/env bash\necho "deploy-setup" >> "$CALLS"\n' > "$ROOT/scripts/deploy-setup.sh"
echo '{"lock":1}' > "$ROOT/package-lock.json"
echo "<html>v0</html>" > "$ROOT/apps/web/dist/index.html"
echo "a0" > "$ROOT/apps/web/dist/assets/a0.js"
echo "api v0" > "$ROOT/apps/api/dist/index.js"
echo "shared v0" > "$ROOT/packages/shared/dist/index.js"
SHA0="$(printf '0%.0s' {1..40})"
echo "$SHA0" > "$ROOT/.deployed-sha"

# The runner's build of version $1, as a tarball.
build() {
  local v="$1" b="$SANDBOX/build-$1"
  rm -rf "$b"; mkdir -p "$b/apps/web/dist/assets" "$b/apps/api/dist" "$b/packages/shared/dist"
  echo "<html>$v</html>" > "$b/apps/web/dist/index.html"
  echo "$v" > "$b/apps/web/dist/assets/$v.js"
  echo "api $v" > "$b/apps/api/dist/index.js"
  echo "shared $v" > "$b/packages/shared/dist/index.js"
  [ "${2:-}" = noweb ] && rm -rf "$b/apps/web"
  # shellcheck disable=SC2046  # a list of folders on purpose
  (cd "$b" && tar -czf "$ROOT/tupo-dist.tgz" $(ls -d apps/*/dist packages/*/dist))
}
release() { bash "$ROOT/scripts/deploy-release.sh" "$@"; }
sha() { printf "$1%.0s" {1..40}; }

echo "1. first deploy: dependencies unknown -> npm ci once"
: > "$CALLS"; build v1
run release "$(sha 1)" "$ROOT/tupo-dist.tgz"
check "succeeds" eq "$rc" 0
check "npm ci ran (no marker yet)" called "npm ci --no-audit --no-fund"
check "web is v1" grep -q v1 "$ROOT/apps/web/dist/index.html"
check "api is v1" grep -q "api v1" "$ROOT/apps/api/dist/index.js"
check "old chunks kept for open tabs" test -f "$ROOT/apps/web/dist/assets/a0.js"
check "migrated" called "npm run db:migrate"
check "rls checked" called "npm run --silent db:rls-check"
check "backed up first" called "pg_dump"
check "reloaded with the release id" called "pm2 reload ecosystem.config.cjs --update-env release=11111111"
check "no seed" bash -c "! grep -q 'db:seed' '$CALLS'"
check ".deployed-sha is v1" eq "$(cat "$ROOT/.deployed-sha")" "$(sha 1)"
check "snapshot records the previous commit" grep -qx "$SHA0" "$TUPO_RELEASES"/*/commit
check "tarball removed" test ! -e "$ROOT/tupo-dist.tgz"
check "no staging left" bash -c "! ls -d '$ROOT'/.incoming-dist.* 2>/dev/null | grep -q ."

echo "2. same lock file -> no npm ci"
: > "$CALLS"; build v2; sleep 1
run release "$(sha 2)" "$ROOT/tupo-dist.tgz" true
check "succeeds" eq "$rc" 0
check "npm ci skipped" bash -c "! grep -q 'npm ci' '$CALLS'"
check "seed ran when asked" called "npm run db:seed"
check "web is v2" grep -q v2 "$ROOT/apps/web/dist/index.html"

echo "3. lock file changed -> npm ci"
: > "$CALLS"; build v3; sleep 1
echo '{"lock":2}' > "$ROOT/package-lock.json"
run release "$(sha 3)" "$ROOT/tupo-dist.tgz"
check "npm ci ran" called "npm ci --no-audit --no-fund"
check "web is v3" grep -q v3 "$ROOT/apps/web/dist/index.html"

echo "4. a failed migration puts the previous build back"
: > "$CALLS"; build v4; sleep 1
FAIL_MIGRATE=1 run release "$(sha 4)" "$ROOT/tupo-dist.tgz"
check "fails" test "$rc" -ne 0
check "says it rolled back" grep -q "putting the previous release back" <<< "$out"
check "web is v3 again" grep -q v3 "$ROOT/apps/web/dist/index.html"
check "api is v3 again" grep -q "api v3" "$ROOT/apps/api/dist/index.js"
check ".deployed-sha still v3" eq "$(cat "$ROOT/.deployed-sha")" "$(sha 3)"
check "services reloaded on the old build" grep -q "pm2 reload" "$CALLS"

echo "5. a tarball without the web build is refused before anything changes"
: > "$CALLS"; build v5 noweb; sleep 1
run release "$(sha 5)" "$ROOT/tupo-dist.tgz"
check "fails" test "$rc" -ne 0
check "web still v3" grep -q v3 "$ROOT/apps/web/dist/index.html"
check "no reload" bash -c "! grep -q 'pm2 reload' '$CALLS'"
check "rejects a non-sha" bash -c "! bash '$ROOT/scripts/deploy-release.sh' 'x; rm -rf /' '$ROOT/tupo-dist.tgz' > /dev/null 2>&1"

echo "6. manual rollback restores the commit marker"
build v6; sleep 1
run release "$(sha 6)" "$ROOT/tupo-dist.tgz"
check "v6 live" grep -q v6 "$ROOT/apps/web/dist/index.html"
run bash "$ROOT/scripts/release.sh" rollback
check "rollback succeeds" eq "$rc" 0
check "web is v3 again" grep -q v3 "$ROOT/apps/web/dist/index.html"
check ".deployed-sha back to v3" eq "$(cat "$ROOT/.deployed-sha")" "$(sha 3)"
check "list shows commits" bash -c "bash '$ROOT/scripts/release.sh' list | grep -q 33333333"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
