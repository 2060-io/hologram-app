#!/usr/bin/env bash
set -uo pipefail
API=34
IMG="system-images;android-$API;google_apis;x86_64"
AVD=hologram_e2e
SDK=${ANDROID_HOME:?ANDROID_HOME is not set}
export PATH="$SDK/cmdline-tools/latest/bin:$SDK/emulator:$SDK/platform-tools:$PATH"
# GitHub runners set XDG_CONFIG_HOME, so avdmanager writes under ~/.config while the emulator reads ~/.android
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
OUT=${E2E_OUT:-e2e-out}
mkdir -p "$OUT"
LOG=$OUT/emulator${EMULATOR_PORT:+-$EMULATOR_PORT}.log
[[ -n ${EMULATOR_PORT:-} ]] && export ANDROID_SERIAL=emulator-$EMULATOR_PORT

start_emulator() {
  # The emulator's host-backed goldfish H.264 decoder throws CodecException at random during video compression
  nohup emulator -avd "$AVD" -no-window -no-boot-anim -accel on -gpu guest -feature -HardwareDecoder \
    ${EMULATOR_PORT:+-port "$EMULATOR_PORT" -read-only} \
    ${DNS_BIND_IP:+-dns-server "$DNS_BIND_IP"} "$@" >>"$LOG" 2>&1 &
}

wait_boot() {
  local start=$SECONDS
  if ! timeout 300 adb wait-for-device; then
    echo "no adb device after 300 s" >&2
    tail -40 "$LOG" >&2
    exit 1
  fi
  until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
    if [ $((SECONDS - start)) -gt 600 ]; then
      echo "emulator did not boot in 600 s" >&2
      tail -40 "$LOG" >&2
      exit 1
    fi
    sleep 2
  done
  echo "boot_completed after $((SECONDS - start)) s"
}

create_avd() {
  SECONDS=0
  yes 2>/dev/null | sdkmanager --licenses >/dev/null
  sdkmanager --install emulator "$IMG" >/dev/null || exit 1
  echo "sdk install took $SECONDS s"
  echo no | avdmanager create avd -n "$AVD" -k "$IMG" -d pixel_6 --force || exit 1
  cat >>"$ANDROID_AVD_HOME/$AVD.avd/config.ini" <<CFG || exit 1
hw.ramSize=4096
disk.dataPartition.size=6G
hw.keyboard=yes
hw.audioInput=yes
hw.audioOutput=yes
CFG
  start_emulator -no-snapshot-load
  wait_boot
  sleep 30
  adb emu kill
  until ! pgrep -f "qemu-system-x86_64" >/dev/null; do sleep 2; done
  echo "avd created in $SECONDS s"
}

phone_unlocked() {
  adb shell dumpsys window policy | grep -E '^ *showing=false' >/dev/null
}

# After a cold boot the keyguard comes back a few seconds after a dismiss, and a PIN set by then locks the phone
dismiss_keyguard() {
  local unlocked=0
  for _ in $(seq 1 60); do
    if phone_unlocked; then
      unlocked=$((unlocked + 1))
      ((unlocked == 6)) && return
    else
      unlocked=0
      adb shell input keyevent KEYCODE_WAKEUP
      adb shell wm dismiss-keyguard
    fi
    sleep 2
  done
  echo "the lock screen does not go away" >&2
  exit 1
}

boot_avd() {
  start_emulator -no-snapshot-save
  wait_boot
  adb shell settings put global window_animation_scale 0
  adb shell settings put global transition_animation_scale 0
  adb shell settings put global animator_duration_scale 0
  adb shell settings put secure show_ime_with_hard_keyboard 0
  # A pop-up notification of one app covers the header of the other and takes its taps
  adb shell settings put global heads_up_notifications_enabled 0
  dismiss_keyguard
  adb shell locksettings set-pin 1234
  sleep 2
  phone_unlocked || { echo "the phone is locked after the PIN was set" >&2; exit 1; }
}

case "${1:-}" in
  create) create_avd ;;
  boot) boot_avd ;;
  *) echo "usage: boot-emulator.sh create|boot" >&2; exit 2 ;;
esac
