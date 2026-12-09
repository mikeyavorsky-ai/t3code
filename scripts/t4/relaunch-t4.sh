#!/bin/sh
# Quit T4 Code and start it again, safe to run from inside T4 Code itself.
# The work runs as a one-shot launchd job, so it outlives the app it quits.
# With T4_SWAP_FROM=<staged T4 Code.app>, the job swaps that build in after the
# old app has quit (install-t4.sh uses this): moving a running bundle first
# sends the bundle-ID quit to the new copy instead of the running one.
# T4 Code is single-instance: a launch while any old process (server, helpers)
# still holds the lock quits silently, so wait for all of them, then confirm a
# new main process started and retry if not.
set -eu
APP="/Applications/T4 Code.app"
MAIN="$APP/Contents/MacOS/T4 Code"
BUNDLE_ID="com.yavorsky.t3code"
LABEL="local.t4code.relaunch"
RELEASE_DIR="${T4_RELEASE_DIR:-$HOME/Dev/t3code-privacy-release}"
SWAP_FROM="${T4_SWAP_FROM:-}"
LOG_DIR="$RELEASE_DIR/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/relaunch.log"

if [ "${RELAUNCH_T4_IN_JOB:-}" != 1 ]; then
  SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  PLIST="$LOG_DIR/$LABEL.plist"
  cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$LABEL</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>$SELF</string></array>
<key>EnvironmentVariables</key><dict>
<key>RELAUNCH_T4_IN_JOB</key><string>1</string>
<key>T4_RELEASE_DIR</key><string>$RELEASE_DIR</string>
<key>T4_SWAP_FROM</key><string>$SWAP_FROM</string>
</dict>
<key>RunAtLoad</key><true/>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Relaunch scheduled; log: $LOG"
  exit 0
fi

log() { echo "$(date '+%F %T') $*" >>"$LOG"; }
finish() { launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; }
trap finish EXIT

main_pids() { ps -axo pid=,args= | awk -v m="$MAIN" '{ pid=$1; sub(/^ *[0-9]+ /, ""); if ($0 == m) print pid }'; }
app_pids() { ps -axo pid=,args= | awk -v a="$APP/" '{ pid=$1; sub(/^ *[0-9]+ /, ""); if (index($0, a) == 1) print pid }'; }
alive() { for p in $1; do kill -0 "$p" 2>/dev/null && printf '%s ' "$p"; done; return 0; }

log "---- relaunch requested${SWAP_FROM:+ (installing $SWAP_FROM)}"
sleep 3 # let the caller finish its reply before the app goes away
OLD_MAIN="$(main_pids | tr '\n' ' ')"
OLD_ALL="$(app_pids | tr '\n' ' ')"
if [ -n "$OLD_MAIN" ]; then
  log "quitting main $OLD_MAIN (all: $OLD_ALL)"
  # In the background: an Apple Event to an app that never answers blocks osascript.
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >>"$LOG" 2>&1 &
  QUIT_PID=$!
  i=0
  while [ -n "$(alive "$OLD_MAIN")" ] && [ $i -lt 120 ]; do sleep 1; i=$((i + 1)); done
  kill "$QUIT_PID" 2>/dev/null || true
  if [ -n "$(alive "$OLD_MAIN")" ]; then
    log "main still running after 120s (a quit prompt?); not relaunching${SWAP_FROM:+, $SWAP_FROM not installed}"
    exit 1
  fi
  log "main exited after ${i}s"
  i=0
  while [ -n "$(alive "$OLD_ALL")" ] && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
  LEFT="$(alive "$OLD_ALL")"
  [ -z "$LEFT" ] && log "all old processes gone after ${i}s more" || log "still alive after 60s, continuing anyway: $LEFT"
  sleep 2
else
  log "T4 Code was not running"
fi

if [ -n "$SWAP_FROM" ]; then
  NEW_VERSION="$(defaults read "$SWAP_FROM/Contents/Info.plist" CFBundleShortVersionString)"
  if [ -d "$APP" ]; then
    OLD="$(defaults read "$APP/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || echo unknown)"
    BACKUP="$RELEASE_DIR/installed-backup-$(date +%Y%m%d)-$OLD"
    n=2; while [ -e "$BACKUP" ]; do BACKUP="$RELEASE_DIR/installed-backup-$(date +%Y%m%d)-$OLD-$n"; n=$((n + 1)); done
    mkdir -p "$BACKUP"
    mv "$APP" "$BACKUP/"
    log "moved $OLD to $BACKUP"
  fi
  if mv "$SWAP_FROM" "$APP"; then
    log "installed $NEW_VERSION"
    rm -rf "$(dirname "$SWAP_FROM")"
  else
    log "could not move $SWAP_FROM into place; restoring the previous app"
    [ -n "${BACKUP:-}" ] && mv "$BACKUP/T4 Code.app" "$APP"
  fi
fi

for attempt in 1 2 3 4 5; do
  open -a "$APP" >>"$LOG" 2>&1 || true
  i=0
  while [ $i -lt 20 ]; do
    sleep 1; i=$((i + 1))
    for p in $(main_pids); do
      case " $OLD_MAIN " in *" $p "*) ;; *) log "started PID $p (attempt $attempt)"; exit 0 ;; esac
    done
  done
  log "attempt $attempt: no new instance after 20s, retrying"
done
log "gave up: T4 Code did not start"
exit 1
