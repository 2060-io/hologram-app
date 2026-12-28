# E2E tests

Black-box tests with [Maestro](https://maestro.dev). See [the test plan](../doc/E2ETestPlan.md).

## Run on a laptop (Android)

You need an emulator with API 34 (`google_apis`), Maestro 2.12.1 and JDK 17.

```sh
ENVFILE=.env.e2e-local ./android/gradlew -p android assembleDevE2e assembleStagingE2e -PreactNativeArchitectures=x86_64
adb install -r android/app/build/outputs/apk/dev/e2e/app-dev-e2e.apk
adb install -r android/app/build/outputs/apk/staging/e2e/app-staging-e2e.apk
adb shell locksettings set-pin 1234
maestro test -e APP_A=io.twentysixty.mobileagent.dev -e APP_B=io.twentysixty.mobileagent.st --include-tags smoke e2e/maestro
```

The flows type the PIN `1234` at the screen lock prompt, and they find some system dialogs by their English text, so the device must be in English.

On Apple Silicon the emulator is `arm64-v8a`, so build with `-PreactNativeArchitectures=arm64-v8a`.

Use a `google_apis` image: `e2e/ci/run-flows.sh` pulls the app logs with `adb root`, which `google_play` images refuse.

## Local stack

`e2e/stack` runs the mediator, Postgres, MinIO, hologram-server, Caddy and dnsmasq in Docker, for the flows
with the `local` tag. Start it, then start the emulator with the stack as its DNS server, before you
install the apps:

```sh
DNS_BIND_IP="$(ipconfig getifaddr en0)" e2e/stack/start.sh
emulator -avd <your avd> -dns-server "$(ipconfig getifaddr en0)"
node e2e/ci/adb-helper.mjs &
maestro test -e APP_A=io.twentysixty.mobileagent.dev -e APP_B=io.twentysixty.mobileagent.st --include-tags local e2e/maestro
```

Maestro cannot send an Android intent, so L12 and L15 call `e2e/ci/adb-helper.mjs` from a `runScript`
to run `am start` (share intents, and a link opened in a given app).

`ipconfig getifaddr en0` is the Wi-Fi address on a Mac. On Linux use the first address of
`hostname -I`.

`start.sh` waits for the DID document, a WebSocket upgrade, MinIO and dnsmasq. Stop the stack with
`docker compose -f e2e/stack/docker-compose.yml down -v`.

Two limits on a Mac:

- The mediator and hologram-server images have no arm64 build, so on Apple Silicon also set
  `DOCKER_DEFAULT_PLATFORM=linux/amd64`.
- dnsmasq needs port 53, and Colima and Lima hold it. Use another Docker runtime, or stop it.

We run the stack in CI. We have not run it end to end on a laptop.

The test CA in `e2e/stack/certs` is for tests only. Its key is public, so never trust it anywhere
else. It can only sign DNS names under `hologram.test`, and only the `e2e` build type trusts it.

## Run on a Mac (iOS simulator)

You need Xcode 26, Maestro 2.12.1, JDK 17 and
`brew install minio minio-mc caddy zbar postgresql@17`.

```sh
export HOLOGRAM_E2E=1
(cd ios && pod install)
e2e/ci/build-ios.sh
e2e/stack/start-native.sh
```

`HOLOGRAM_E2E=1` builds the apps without MLKit, which has no arm64 simulator build. **It also makes
`pod install` rewrite the committed `ios/Podfile.lock` without MLKit, so do not commit that change:**
run `git checkout ios/Podfile.lock`, then `pod install` again without the variable.

`start-native.sh` runs the stack without Docker. It asks for `sudo`, to add the `hologram.test` names
to `/etc/hosts` and to start Caddy on port 443. To stop the stack, kill the processes of
`e2e/stack/.native/*.pid` (Caddy needs `sudo`).

Boot a simulator, trust the test CA, enroll Face ID, load the media and install the apps:

```sh
export UDID=<your simulator>
xcrun simctl boot "$UDID" && xcrun simctl bootstatus "$UDID" -b
xcrun simctl keychain "$UDID" add-root-cert e2e/stack/certs/test-ca.crt
xcrun simctl spawn "$UDID" notifyutil -s com.apple.BiometricKit.enrollmentChanged 1
xcrun simctl spawn "$UDID" notifyutil -p com.apple.BiometricKit.enrollmentChanged
xcrun simctl addmedia "$UDID" e2e/maestro/fixtures/{avatar.png,image.jpg,video.mp4}
xcrun simctl install "$UDID" e2e-apps/Dev.app
xcrun simctl install "$UDID" e2e-apps/Staging.app
for app in io.2060.mobileagent.dev io.2060.mobileagent.st; do
  for service in camera microphone photos; do xcrun simctl privacy "$UDID" grant "$service" "$app"; done
done
FLOW_FILTER=l05 e2e/ci/run-flows-ios.sh local
```

`run-flows-ios.sh` passes the iOS app ids and starts `e2e/ci/sim-helper.mjs`, which sends the Face ID
match, opens links and puts the QR code of an invitation in the pasteboard. To run a flow with
Maestro alone, start `node e2e/ci/sim-helper.mjs &` and pass
`-e APP_A=io.2060.mobileagent.dev -e APP_B=io.2060.mobileagent.st`.

We run these steps in CI. We have not run them on a laptop.

## External suite

The flows in `maestro/external` (tag `external`) run against the deployed demo services: the 2060
demo chatbot on devnet and the Verana playground "demo" cast on testnet. `services.json` is the
catalogue that the preflight checks: for each service the network, the expected trust status and
minimum age, and the URLs of its DID document and health. The flows hold the expected accreditation
of each service. CI runs the suite from `.github/workflows/e2e-external.yml`, on request
or with the `e2e-external` label on a PR.

The suite needs no local stack. Build the apps with `.env.e2e-dev`, then run the preflight and the
flows:

```sh
ENVFILE=.env.e2e-dev ./android/gradlew -p android assembleDevE2e assembleStagingE2e -PreactNativeArchitectures=x86_64
# install the two APKs and set the PIN as above
node e2e/preflight/preflight.mjs
e2e/ci/run-flows.sh external
```

The preflight checks the chatbot `/health`, the `/.well-known/did.json` of each service and its trust
verdict from the Verana indexers (`POST /v4/verifiable-trust/resolve`, like the app). It does not ask
the playground API for anything, because each request creates an exchange on the testnet agents. It
writes the versions to the job summary and the unhealthy services to `e2e-out/skipped-services.txt`,
and it does not fail when a service is down. In CI it runs once, before the shards, which all get the
same skip list. `run-flows.sh` then does not run a flow that has the
`svc-<id>` tag of a skipped service, and the summary lists it as `skipped: infra`, apart from the
failed flows. Delete the file to run every flow.

Each external flow names the services that it needs, with the ids of `services.json`:
`tags: [external, svc-chatbot]`. A flow that needs the minimum age of `services.json` also has the
tag `svc-<id>-minimum-age`: when the age that the indexer reports is different, the preflight skips
only these flows.

A flow that always fails because of a known bug has the tag `known-issue` and a comment with the link
to the issue. `run-flows.sh` does not run these flows unless `known-issue` is one of the requested
tags, and the summary lists them apart. `e2e/ci/run-flows.sh known-issue` runs only them. The fix of
the issue removes the tag.

`run-flows.sh` passes `CHATBOT_BACKEND` and `PLAYGROUND_API` from `services.json`, and a `RUN_ID`, to
Maestro. To run one flow with Maestro alone, pass them yourself:

```sh
maestro test -e RUN_ID=my-run \
  -e APP_A=io.twentysixty.mobileagent.dev -e APP_B=io.twentysixty.mobileagent.st \
  -e CHATBOT_BACKEND=https://demo-chatbot-backend.dev.2060.io \
  -e PLAYGROUND_API=https://playground.testnet.verana.network/api/demo \
  e2e/maestro/external/<flow>.yaml
```

The `runScript` helpers:

- `chatbot-invitation.js` gets a one-time invitation from `${CHATBOT_BACKEND}/invitation?label=${RUN_ID}`.
  It sets `output.chatbot.link`, a `didcomm://invite?_url=` link for `openLink`, and
  `output.chatbot.invitationId`.
- `service-did.js` (`DID_DOCUMENT`) reads a `did.json` and sets `output.serviceDid` to its `did:webvh`
  alias, or to its id when it has none.
- `playground-offer.js` (`SERVICE`, and `ACTION: request` for a verifier) gets a credential offer or a
  proof request from the playground. It sets `output.playground.link` and
  `output.playground.exchangeId`, which is empty for `demo-untrusted` (a plain invitation).
- `playground-state.js` (`SERVICE`, `KIND: credential|proof`, `EXCHANGE_ID`, `EXPECT`, and `TIMEOUT_S`,
  60 by default) asks the playground for the state every 2 s until it matches. `EXPECT` is a regex
  for the whole state (`offer-sent`, `done`, `abandoned`, ...), and it also matches the outcomes
  `done` and `declined` that the playground reports. The script fails at once on another final state,
  or at the timeout. It sets `output.playgroundState` to the last answer: `{state, done, declined, error}`
  for a credential, `{state, verified, claims}` for a proof.
- `audio.js` (`APP_ID`, `STEP: arm` then `STEP: played`) asks `e2e/ci/adb-helper.mjs` whether the app
  started an audio player since `arm`. The helper reads the player events of `dumpsys audio`, which stay
  after a short sound has ended, and it waits up to 15 s for the start. X03 uses it because a tap can
  last longer than the 3 s voice note. With Maestro alone, start the helper first.

Maestro scripts have no timers, so `playground-state.js` waits inside one `runScript` and the flow
needs no `repeat`:

```yaml
- runScript:
    file: ../scripts/playground-state.js
    env:
      SERVICE: demo-issuer-accredited
      KIND: credential
      EXCHANGE_ID: ${output.playground.exchangeId}
      EXPECT: done
```

## Add a flow

1. Put the file in the directory of its suite, with the next id of the test plan as prefix:
   `maestro/local/l18-<name>.yaml` or `maestro/external/x19-<name>.yaml` (L17 is reserved for the
   upgrade flow, #545). Add a row to the table of the suite in
   [the test plan](../doc/E2ETestPlan.md#7-test-suites).
2. Set `appId` and the tags: `local` or `external`, and for an external flow the `svc-<id>` of each
   service that it needs. Add `svc-<id>-minimum-age` when the flow needs the minimum age of the
   catalogue, and `known-issue` when it always fails because of a bug with a linked issue.
   [External suite](#external-suite) explains these tags.
3. Start from a fresh app with the shared subflows: `signup.yaml` or `signup-both.yaml`, then
   `connect-peers.yaml` for two apps, or `chatbot-connect.yaml` for the chatbot.
4. Find elements by `testID` (`id:` in Maestro). Add a `testID` to the app when an element has none.
   Text is for system dialogs and for the names that the flow typed.
5. Wait with `extendedWaitUntil` and a timeout rather than a fixed wait. Use `scrollUntilVisible`
   for anything below the fold of a small screen.
6. Check the syntax, then run the flow alone three times before you push it:

```sh
maestro check-syntax e2e/maestro/local/l18-<name>.yaml
for i in 1 2 3; do FLOW_FILTER=l18 e2e/ci/run-flows.sh local || break; done
```

## Flake rate

The local suite becomes a required check when its flake rate is below about 2%.
`e2e/ci/flake-rate.sh [runs]` reads the last runs of `e2e-local.yml` (200 by default, any event) and
groups them by commit. A commit is flaky when it has a failed attempt and a passed attempt, in one
run or in several. Cancelled and skipped attempts do not count. The script prints the commits that
it measured, the flaky ones with their share, and the ones that only failed. It warns below 50
commits, because the rate means little with so few. It needs a logged-in `gh`.

To test the fix of a flow, run only that flow. Each of the four shards runs it once, so one run
repeats it four times. Use `e2e-local.yml` for Android:

```sh
gh workflow run e2e-local-ios.yml --ref <branch> -f flows='l05|l08'
```

Add `-f debug_logs=true` to look for a bug. It turns on the debug logs of both apps in the flows
that sign up two, and keeps the recordings, screens and logs of the flows that pass too.

A flaky flow gets a fix, or we remove it. The `known-issue` tag is not for flaky flows: it is only
for a flow that always fails because of a bug with a linked issue.

## Layout

- `maestro/smoke`: checks that the two apps open. It needs no backend.
- `maestro/local`: flows that need the local stack.
- `maestro/external`: flows that need the deployed demo services.
- `maestro/scripts`: `runScript` files that call the adb helper, the chatbot and the playground.
- `maestro/subflows`: shared steps. `APP_ID`, `PEER_APP_ID`, `NAME`, `LINK`, `APP_LABEL` and `MS` are their parameters.
- `maestro/fixtures`: media for the flows. `SHA256SUMS` has their hashes. Maestro only reads media inside the directory that it runs, so they are under `maestro`.
- `ci`: scripts for the CI job in `.github/workflows/e2e-android.yml`. `run-flows.sh` runs each flow on its own, with its screen recording and app logs, and splits the flows between the shards of the job. `FLOW_FILTER=<regex>` limits it to the matching flow files.
- `services.json` and `preflight`: the catalogue of the external services, and the check that runs before their flows.
- `stack`: the local stack.

## The `e2e` build type

It is a release build with debug signing that also trusts the test CA in
`android/app/src/e2e`, only for `hologram.test`. The prod flavor has no `e2e` variant, and the CI
job checks that a release build has no test CA.
