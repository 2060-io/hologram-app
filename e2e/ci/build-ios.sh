#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../ios"
mkdir -p ../e2e-apps
for scheme in DevE2E StagingE2E; do
  xcodebuild build \
    -workspace hologram.xcworkspace \
    -scheme "$scheme" \
    -configuration Release \
    -sdk iphonesimulator \
    -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath build \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= \
    | tail -n 200
  test "${PIPESTATUS[0]}" -eq 0
done
cp -R build/Build/Products/Release-iphonesimulator/Dev.app build/Build/Products/Release-iphonesimulator/Staging.app ../e2e-apps/
codesign -d --entitlements - ../e2e-apps/Dev.app
