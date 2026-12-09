#!/bin/sh
# Install a signed T4 Code build into /Applications, then relaunch it.
# Usage: install-t4.sh [build.zip|build.dmg] [--no-relaunch]
# Default build: the newest T4-Code-*-arm64.zip in $T4_RELEASE_DIR/signed
# (default ~/Dev/t3code-privacy-release), where backups also go.
# Safe from an agent inside T4 Code: the build is verified and staged here, and
# relaunch-t4.sh quits the app, swaps it in and reopens it from a launchd job.
set -eu
ROOT="${T4_RELEASE_DIR:-$HOME/Dev/t3code-privacy-release}"
APP="/Applications/T4 Code.app"
BUILD=""
RELAUNCH=1
for arg in "$@"; do
  case "$arg" in
    --no-relaunch) RELAUNCH=0 ;;
    *) BUILD="$arg" ;;
  esac
done
[ -n "$BUILD" ] || BUILD="$(ls -t "$ROOT"/signed/T4-Code-*-arm64.zip 2>/dev/null | head -n 1)"
[ -f "$BUILD" ] || { echo "No build found (pass a .zip or .dmg)." >&2; exit 1; }

mkdir -p "$ROOT"
STAGE="$(mktemp -d "$ROOT/.install-XXXXXX")"
MOUNT=""
KEEP_STAGE=0
cleanup() {
  if [ -n "$MOUNT" ]; then hdiutil detach -quiet "$MOUNT" || true; rmdir "$MOUNT" 2>/dev/null || true; fi
  [ "$KEEP_STAGE" = 1 ] || rm -rf "$STAGE"
}
trap cleanup EXIT
case "$BUILD" in
  *.zip) ditto -x -k "$BUILD" "$STAGE" ;;
  *.dmg)
    MOUNT="$(mktemp -d "$ROOT/.mount-XXXXXX")"
    hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MOUNT" "$BUILD"
    ditto "$MOUNT/T4 Code.app" "$STAGE/T4 Code.app" ;;
  *) echo "Expected a .zip or .dmg: $BUILD" >&2; exit 1 ;;
esac
NEW="$STAGE/T4 Code.app"
VERSION="$(defaults read "$NEW/Contents/Info.plist" CFBundleShortVersionString)"
codesign --verify --deep --strict "$NEW"
spctl -a "$NEW"
echo "Verified T4 Code $VERSION (signed, Gatekeeper accepts it)."

if [ "$RELAUNCH" = 1 ]; then
  KEEP_STAGE=1
  T4_SWAP_FROM="$NEW" "$(dirname "$0")/relaunch-t4.sh"
  echo "T4 Code quits in a few seconds; $VERSION is swapped in once it has exited."
  exit 0
fi

if [ -d "$APP" ]; then
  OLD="$(defaults read "$APP/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || echo unknown)"
  BACKUP="$ROOT/installed-backup-$(date +%Y%m%d)-$OLD"
  n=2; while [ -e "$BACKUP" ]; do BACKUP="$ROOT/installed-backup-$(date +%Y%m%d)-$OLD-$n"; n=$((n + 1)); done
  mkdir -p "$BACKUP"
  mv "$APP" "$BACKUP/"
  echo "Moved $OLD to $BACKUP"
fi
mv "$NEW" "$APP"
echo "Installed $VERSION. A running T4 Code keeps the old build until you quit it by hand"
echo "(relaunch-t4.sh can't quit an app whose bundle has moved)."
