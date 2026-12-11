#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

STACK=$PWD
NATIVE=$STACK/.native
LOGS=${E2E_OUT:-$STACK/../../e2e-out}/stack
MEDIATOR_REF=v2.0.0
SERVER_REF=v1.1.0
mkdir -p "$NATIVE" "$LOGS"

./gen-certs.sh
# shellcheck disable=SC1091
source .env

build() {
  local repo=$1 ref=$2 dir=$NATIVE/$1
  [ -f "$dir/.built-$ref" ] && return
  rm -rf "$dir"
  git clone -q --depth 1 --branch "$ref" "https://github.com/2060-io/$repo.git" "$dir"
  (cd "$dir" && npx -y pnpm@9.15.3 install --ignore-workspace --frozen-lockfile && npx -y pnpm@9.15.3 --ignore-workspace build) >"$LOGS/build-$repo.log" 2>&1 || {
    tail -40 "$LOGS/build-$repo.log"
    echo "could not build $repo $ref" >&2
    exit 1
  }
  touch "$dir/.built-$ref"
}

start() {
  local name=$1
  shift
  nohup "$@" >"$LOGS/$name.log" 2>&1 &
  echo $! >"$NATIVE/$name.pid"
}

running() {
  kill -0 "$(cat "$NATIVE/$1.pid")" 2>/dev/null
}

build didcomm-mediator "$MEDIATOR_REF"
build hologram-server "$SERVER_REF"

grep -q 'mediator.hologram.test' /etc/hosts ||
  echo '127.0.0.1 mediator.hologram.test s3.hologram.test' | sudo tee -a /etc/hosts >/dev/null
sudo dscacheutil -flushcache

cd "$NATIVE/hologram-server"
start hologram-server env APP_PORT=3000 BUCKET_SERVER=http://127.0.0.1:9000 BUCKET_REGION=us-east-1 \
  FIREBASE_CFG_FILE=/nonexistent/firebase.json FIREBASE_PROJECT_ID=hologram-51078 MAX_VALIDITY_SECONDS=900 \
  node dist/main.js

cd "$NATIVE"
mkdir -p minio-data
start minio env MINIO_ROOT_USER=minioadmin MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD" \
  MINIO_IDENTITY_PLUGIN_URL=http://127.0.0.1:3000/auth MINIO_IDENTITY_PLUGIN_ROLE_ID=mobile-app \
  MINIO_IDENTITY_PLUGIN_ROLE_POLICY=readwrite \
  minio server --address 127.0.0.1:9000 --console-address 127.0.0.1:9001 "$NATIVE/minio-data"

PG=$(brew --prefix postgresql@17)/bin
PGDATA=$(mktemp -d)
"$PG/initdb" -D "$PGDATA" -U postgres -A trust >/dev/null
"$PG/pg_ctl" -D "$PGDATA" -l "$LOGS/postgres.log" -o "-h 127.0.0.1 -k $PGDATA" -w start >/dev/null

# The in-memory queue never retries a live delivery that failed on a socket iOS left half-open, the Postgres one does
cd "$NATIVE/didcomm-mediator"
start mediator env AGENT_NAME='Hologram E2E Mediator' AGENT_PUBLIC_DID=did:web:mediator.hologram.test \
  AGENT_ENDPOINTS=wss://mediator.hologram.test SHORTEN_INVITATION_BASE_URL=https://mediator.hologram.test \
  FIREBASE_CFG_FILE=/nonexistent/firebase.json AGENT_LOG_LEVEL=3 \
  POSTGRES_HOST=127.0.0.1 POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres \
  node build/index.js

cd "$STACK"
start caddy sudo env CERTS_DIR="$STACK/certs/generated" MEDIATOR_UPSTREAM=127.0.0.1:4000 MINIO_UPSTREAM=127.0.0.1:9000 \
  caddy run --config Caddyfile --adapter caddyfile

for i in $(seq 1 60); do
  mc alias set e2e http://127.0.0.1:9000 minioadmin "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1 && break
  [ "$i" -lt 60 ] || { tail -40 "$LOGS/minio.log"; echo "MinIO did not start" >&2; exit 1; }
  sleep 2
done
# MinIO gives the auth plugin 5 s, and the first App Check verification on a loaded runner exceeds it while it fetches the public keys
WARMUP_TOKEN=$(node -p 'const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  ;[b({ alg: "RS256", kid: "warmup" }), b({ iss: "https://firebaseappcheck.googleapis.com/0", aud: ["projects/hologram-51078"], sub: "warmup", exp: 4102444800 }), "x"].join(".")')
curl -sS --retry 30 --retry-connrefused --retry-delay 2 --max-time 60 -o /dev/null -w 'first App Check verification: %{time_total} s, HTTP %{http_code}\n' \
  -X POST "http://127.0.0.1:3000/auth?token=$WARMUP_TOKEN"

mc mb --ignore-existing e2e/hologram-media-sharing >/dev/null
mc anonymous set download e2e/hologram-media-sharing >/dev/null

# FIXME: remove when didcomm-mediator#73 is fixed (https://github.com/2060-io/didcomm-mediator/issues/73)
# did.json requested while the mediator provisions its store crashes it, so nothing may reach it before this line
for i in $(seq 1 90); do
  grep -q 'initialized OK' "$LOGS/mediator.log" && break
  [ "$i" -lt 90 ] || { tail -40 "$LOGS/mediator.log"; echo "mediator did not initialize" >&2; exit 1; }
  sleep 2
done

CURL=(curl -sS --cacert certs/test-ca.crt)

websocket_status() {
  "${CURL[@]}" --http1.1 --max-time 3 -o /dev/null -w '%{http_code}' \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: ZTJlLXN0YWNrLWNoZWNrIQ==' https://mediator.hologram.test 2>/dev/null || true
}

did_document() {
  "${CURL[@]}" -f https://mediator.hologram.test/.well-known/did.json 2>/dev/null | grep '"did:web:mediator.hologram.test"' >/dev/null
}

minio_ready() {
  "${CURL[@]}" -f -o /dev/null https://s3.hologram.test/minio/health/ready 2>/dev/null
}

all_running() {
  running hologram-server && running minio && running mediator && running caddy
}

for i in $(seq 1 90); do
  if did_document && minio_ready && [ "$(websocket_status)" = "101" ] && all_running; then
    echo "stack ready after ${i} tries"
    exit 0
  fi
  sleep 2
done

did_document || echo "the mediator does not serve its DID document" >&2
minio_ready || echo "MinIO is not ready" >&2
[ "$(websocket_status)" = "101" ] || echo "the mediator refuses the WebSocket upgrade" >&2
for name in hologram-server minio mediator caddy; do
  running "$name" || echo "$name is not running" >&2
  tail -30 "$LOGS/$name.log"
done
echo "stack did not become ready" >&2
exit 1
