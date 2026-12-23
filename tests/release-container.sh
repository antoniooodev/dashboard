#!/usr/bin/env bash
set -euo pipefail

image=${1:?Provide the release image tag}
name="forma-release-qa-$(openssl rand -hex 5)"
network="$name-net"
database="$name-db"
app="$name-app"
gateway="$name-gateway"
umask 077
settings=$(mktemp -d)
cleanup() {
  docker rm -f "$gateway" "$app" "$database" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$settings"
}
trap cleanup EXIT

admin=$(openssl rand -hex 32)
runtime=$(openssl rand -hex 32)
chat=$(openssl rand -hex 32)
cat > "$settings/db.env" <<ENV
POSTGRES_USER=release_owner
POSTGRES_PASSWORD=$admin
POSTGRES_DB=forma
ENV
cat > "$settings/migrate.env" <<ENV
MIGRATIONS_DATABASE_URL=postgresql://release_owner:$admin@db:5432/forma
ENV
cat > "$settings/app.env" <<ENV
DATABASE_URL=postgresql://dashboard_runtime:$runtime@db:5432/forma
CHAT_DATABASE_URL=postgresql://dashboard_chat_runtime:$chat@db:5432/forma
PUBLIC_ORIGIN=https://forma.example.invalid
OIDC_ISSUER=https://identity.example.invalid/realm
OIDC_CLIENT_ID=synthetic-forma
CHAT_SERVICE_ENABLED=1
CHAT_PRESENCE_ENABLED=1
ENV

docker network create "$network" >/dev/null
docker run -d --rm --name "$database" --network "$network" --network-alias db \
  --env-file "$settings/db.env" postgres:18.6-bookworm@sha256:f1ea2a1a4fb7b68d4836be1fdcb8a6466a89b072158bf9d97663600538c294c5 >/dev/null
for attempt in {1..60}; do
  if docker exec "$database" pg_isready -h 127.0.0.1 -U release_owner -d forma >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec -i "$database" psql -v ON_ERROR_STOP=1 -U release_owner -d forma <<SQL
CREATE ROLE dashboard_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$runtime';
CREATE ROLE dashboard_chat_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$chat';
SQL
for attempt in 1 2; do
  docker run --rm --network "$network" --env-file "$settings/migrate.env" "$image" node backend/scripts/migrate-release.mjs
done
docker exec -i "$database" psql -v ON_ERROR_STOP=1 -U release_owner -d forma < backend/scripts/release-chat-grants.sql
docker run -d --rm --name "$app" --network "$network" --network-alias application --network-alias identity --env-file "$settings/app.env" "$image" >/dev/null

docker exec -i "$app" node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

const web = "http://127.0.0.1:8080";
const origin = "https://forma.example.invalid";
async function request(path, options) {
  return fetch(path, { ...options, signal: AbortSignal.timeout(2000), redirect: "manual" });
}
let mode;
for (let attempt = 0; attempt < 120; attempt++) {
  try {
    const response = await request(web + "/api/v1/auth/mode");
    if (response.ok) {
      mode = await response.json();
      break;
    }
  } catch {
    // Wait for Core, Chat and Web to start.
  }
  await wait(250);
}
assert.equal(mode?.local, false);
assert.equal((await request(web + "/")).status, 200);
assert.equal((await request(web + "/api/v1/auth/local", { method: "POST", headers: { Origin: origin } })).status, 404);
for (const service of [4311, 4331]) {
  for (const probe of ["live", "ready"]) {
    const response = await request(`http://127.0.0.1:${service}/internal/health/${probe}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    for (const prefix of ["", "/api/v1", "/api/chat/v1"]) {
      const denied = await request(`${web}${prefix}/internal/health/${probe}`);
      assert.equal(denied.status, 404);
    }
  }
}
assert.equal(process.getuid(), 1000);
console.log("PASS production container: restricted Core and Chat logins, protected health probes, non-root runtime and local sign-in disabled.");
JS

# SEC-01. Exercise both virtual hosts against the image's inherited log settings.
docker run -d --rm --name "$gateway" --network "$network" \
  -e PUBLIC_HOST=forma.example.invalid \
  -v "$PWD/infrastructure/staging/gateway.conf.template:/etc/nginx/templates/default.conf.template:ro" \
  nginx:1.28.0-alpine@sha256:30f1c0d78e0ad60901648be663a710bdadf19e4c10ac6782c235200619158284 >/dev/null
docker exec -i "$app" node --input-type=module - "$gateway" <<'JS'
import assert from "node:assert/strict";
import { get } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

function probe(host, path) {
  return new Promise((resolve, reject) => {
    get({ hostname: process.argv[2], port: 8080, headers: { host }, path, signal: AbortSignal.timeout(2000) }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    }).on("error", reject);
  });
}
let status;
for (let attempt = 0; attempt < 30; attempt++) {
  status = await probe("forma.example.invalid", "/api/v1/auth/mode?code=synthetic-code").catch(() => null);
  if (status !== null) break;
  await wait(250);
}
assert.equal(status, 200);
assert.equal(await probe("unknown.example.invalid", "/denied?access_token=synthetic-token"), 404);
JS
logs=$(docker logs "$gateway" 2>&1)
if [[ "$logs" == *synthetic-code* || "$logs" == *synthetic-token* ]]; then
  echo "FAIL staging gateway logged query parameters." >&2
  exit 1
fi
grep -q 'GET /api/v1/auth/mode 200$' <<<"$logs"
grep -q 'GET /denied 404$' <<<"$logs"
echo "PASS staging gateway logs request paths without query parameters."
