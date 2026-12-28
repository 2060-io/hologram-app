#!/usr/bin/env bash
set -euo pipefail
TAG=${1:?usage: build-last-release.sh <tag>}
ROOT=$(git rev-parse --show-toplevel)
SRC=${RUNNER_TEMP:-/tmp}/last-release

git worktree add --detach --force "$SRC" "$TAG"
cd "$SRC"
# A release older than the E2E groundwork has no e2e build type and no test IDs
if [[ -f $ROOT/e2e/upgrade/$TAG.patch ]]; then
  git apply "$ROOT/e2e/upgrade/$TAG.patch"
fi
pnpm install --frozen-lockfile
cd android
./gradlew generateCodegenSchemaFromJavaScript generateCodegenArtifactsFromSchema -PreactNativeArchitectures=x86_64
ENVFILE=.env.e2e-local ./gradlew assembleDevE2e assembleStagingE2e -PreactNativeArchitectures=x86_64
mkdir -p "$ROOT/e2e-apks-previous"
cp app/build/outputs/apk/dev/e2e/app-dev-e2e.apk "$ROOT/e2e-apks-previous/dev.apk"
cp app/build/outputs/apk/staging/e2e/app-staging-e2e.apk "$ROOT/e2e-apks-previous/staging.apk"
