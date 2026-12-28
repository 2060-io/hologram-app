#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p certs/generated
openssl req -new -newkey rsa:2048 -nodes -keyout certs/generated/server.key \
  -subj "/O=Hologram E2E/CN=mediator.hologram.test" -out certs/generated/server.csr
openssl x509 -req -in certs/generated/server.csr -CA certs/test-ca.crt -CAkey certs/test-ca.key -CAcreateserial \
  -days 30 -sha256 \
  -extfile <(printf 'subjectAltName=DNS:mediator.hologram.test,DNS:s3.hologram.test\nextendedKeyUsage=serverAuth\n') \
  -out certs/generated/server.crt
chmod 644 certs/generated/server.key

[ -f .env ] || echo "MINIO_ROOT_PASSWORD=$(openssl rand -hex 16)" > .env
