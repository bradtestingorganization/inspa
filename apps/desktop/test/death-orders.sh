#!/bin/bash
# Process ownership of the desktop app, end to end (#1466): start the BUILT app, open a real Vite project through
# the launcher (the `smoke` build does that by itself), then end it in each death order and check that nothing it
# started is left running, listing processes and listening ports before and after.
#
#   apps/desktop/test/death-orders.sh <Inspa.app built with --features smoke> <vite project> [order ...]
#
# Orders (default: all): quit (AppleEvent quit, the Cmd-Q path), shell-kill9, launcher-kill9, launcher-crash
# (SIGABRT), all-kill9 (shell, launcher and project session SIGKILLed at once: the dev server survives that, and
# the NEXT start of the app must stop it), second-launch (a second start exits and leaves the first running),
# restart (SIGKILL the launcher, click Restart on the "Inspa stopped" panel: a new app with a new launcher comes up),
# quit-stuck (the launcher is SIGSTOPped, so only the 12 s deadline ends the quit; the quit event must still succeed),
# logout-quit (the quit event with the logout reason, sent to this app only; a real logout is on the manual checklist),
# planted (QA of #1654: an unrelated leaderless `sleep` group whose pgid is named by planted crashed-run records, one
# a day old and one an hour old, must survive the app's start; the app may stop only what carries its run id).
#
# Both paths must be outside any git checkout: inside the repo, Node finds the workspace's own node_modules and
# the bundled install is not what runs (the desktop-shell decision record, "A trap"). Only processes this script saw
# the app start are ever signalled, by pid.
set -u
APP=${1:?usage: death-orders.sh <Inspa.app> <vite project> [order ...]}
PROJECT=${2:?usage: death-orders.sh <Inspa.app> <vite project> [order ...]}
shift 2
ORDERS=${*:-"quit logout-quit quit-stuck shell-kill9 launcher-kill9 launcher-crash all-kill9 second-launch restart planted"}
RUNS="$HOME/Library/Application Support/app.inspa.desktop/runs"
BIN="$APP/Contents/MacOS/inspa-desktop"
BUDGET=15
WORK=$(mktemp -d "${TMPDIR:-/tmp}/inspa-death-orders.XXXXXX")
FAILED=0

for p in "$APP" "$PROJECT"; do
  if git -C "$p" rev-parse --git-dir >/dev/null 2>&1; then echo "refusing: $p is inside a git checkout; copy it out first" >&2; exit 2; fi
done
[ -x "$BIN" ] || { echo "no $BIN" >&2; exit 2; }
# One instance at a time (#1466): a running copy would take every launch below.
if pgrep -f "$BIN" >/dev/null; then echo "refusing: this app is already running (pid $(pgrep -f "$BIN" | tr '\n' ' ')); quit it first" >&2; exit 2; fi

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
fail() { log "FAIL: $*"; FAILED=1; }

# Every descendant of $1 (pid ppid pgid command), from one ps listing.
tree() {
  ps -axo pid=,ppid=,pgid=,command= | awk -v root="$1" '
    { pid[NR]=$1; ppid[NR]=$2; line[NR]=$0 }
    END { keep[root]=1; changed=1
          while (changed) { changed=0; for (i=1;i<=NR;i++) if (keep[ppid[i]] && !keep[pid[i]]) { keep[pid[i]]=1; changed=1 } }
          for (i=1;i<=NR;i++) if (keep[pid[i]]) print line[i] }'
}
alive_of() { local out=""; for p in $1; do kill -0 "$p" 2>/dev/null && out="$out $p"; done; echo "$out"; }
ports_of() { [ -n "$1" ] && lsof -nP -a -iTCP -sTCP:LISTEN -p "$(echo $1 | tr ' ' ',')" 2>/dev/null | awk 'NR>1 {print $2, $1, $9}'; }
listening() { for port in $1; do lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk 'NR>1 {print $2, $1, $9}'; done; }
wait_line() { # file pattern seconds
  local end=$(( $(date +%s) + $3 ))
  while [ "$(date +%s)" -lt "$end" ]; do grep -q "$2" "$1" 2>/dev/null && return 0; sleep 0.25; done
  return 1
}
wait_gone() { # pids seconds -> prints elapsed ms; 1 if some stayed
  local start=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000') end=$(( $(date +%s) + $2 ))
  while [ "$(date +%s)" -le "$end" ]; do
    if [ -z "$(alive_of "$1")" ]; then echo $(( $(perl -MTime::HiRes=time -e 'printf "%d", time*1000') - start )); return 0; fi
    sleep 0.1
  done
  echo -1; return 1
}

# Start the app and wait until the editor is up (project session and dev server running).
launch() { # name
  local out="$WORK/$1.log"
  INSPA_AGENT=fake INSPA_SMOKE_PROJECT="$PROJECT" INSPA_SMOKE_CLOSE=stay INSPA_SMOKE_DIED=${SMOKE_DIED:-} "$BIN" >"$out" 2>&1 &
  SHELL_PID=$!
  if ! wait_line "$out" "staying open" 120; then fail "$1: the editor never loaded (log: $out)"; tail -20 "$out"; kill -9 "$SHELL_PID" 2>/dev/null; return 1; fi
  sleep 1
  TREE=$(tree "$SHELL_PID")
  PIDS=$(echo "$TREE" | awk -v s="$SHELL_PID" '$1 != s {print $1}' | tr '\n' ' ')
  LAUNCHER=$(echo "$TREE" | awk -v s="$SHELL_PID" '$2 == s && /desktop --port 0/ {print $1}')
  SESSION=$(echo "$TREE" | awk -v l="$LAUNCHER" '$2 == l && /inspa.js --port 0/ {print $1}')
  PORTS=$(ports_of "$PIDS" | awk '{n=split($3,a,":"); print a[n]}' | sort -u | tr '\n' ' ')
  log "$1: shell $SHELL_PID, launcher $LAUNCHER, session $SESSION; started:"
  echo "$TREE" | awk -v s="$SHELL_PID" '$1 != s {printf "    %s\n", substr($0, 1, 150)}'
  log "$1: listening:"; ports_of "$PIDS" | sed 's/^/    /'
  [ -n "$LAUNCHER" ] && [ -n "$SESSION" ] || { fail "$1: no launcher or session found"; return 1; }
}

check_gone() { # name pids
  local ms; ms=$(wait_gone "$2" "$BUDGET")
  if [ "$ms" -ge 0 ]; then log "$1: everything the app started is gone after ${ms} ms"; else fail "$1: still running after ${BUDGET}s:"; fi
  for p in $(alive_of "$2"); do ps -o pid=,pgid=,command= -p "$p" | sed 's/^/    left: /'; done
  local still; still=$(listening "$PORTS")
  if [ -n "$still" ]; then fail "$1: ports still listening:"; echo "$still" | sed 's/^/    /'; else log "$1: none of the ports ($PORTS) is listening"; fi
}

quit_app() { # name [reason]: the quit AppleEvent (kAEQuitApplication), as Cmd-Q, the Dock or logout send it
  local t0 out rc ev="quit"
  # With a reason, the event loginwindow sends this app at logout ('rlgo', kAEReallyLogOut), to this app only.
  [ -n "${2:-}" ] && ev="«event aevtquit» given «class why?»:«constant ****$2»"
  t0=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')
  out=$(osascript -e "tell application \"$APP\" to $ev" 2>&1); rc=$?
  log "$1: the quit AppleEvent${2:+ (reason $2)} returned $rc after $(( $(perl -MTime::HiRes=time -e 'printf "%d", time*1000') - t0 )) ms${out:+: $out}"
  [ "$rc" = 0 ] || fail "$1: the quit AppleEvent failed (a cancelled quit would also cancel a logout or restart)"
}

plant() { # pgid age-ms -> a crashed run's folder naming that pgid
  local id now boot dir
  id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  now=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')
  boot=$(sysctl -n kern.boottime | sed -E 's/^[{] sec = ([0-9]+),.*/\1/')
  dir="$RUNS/$id"; mkdir -p "$dir"
  printf '{"pid":999990,"after":%d,"before":%d,"what":"shell","run":"%s","boot":%d}' $((now - $2)) $((now - $2 + 1)) "$id" "$boot" >"$dir/shell.json"
  printf '{"pid":%d,"after":%d,"before":%d,"what":"dev server"}' "$1" $((now - $2 + 10)) $((now - $2 + 11)) >"$dir/$1.json"
  echo "$dir"
}

for order in $ORDERS; do
  log "=== $order"
  if [ "$order" = planted ]; then
    # A group whose leader exits at once, leaving an unrelated sleep in it: as a reused pgid would look.
    VICTIM=$(python3 -I -c 'import os,subprocess,sys; os.setpgrp(); p=subprocess.Popen(["/bin/sleep","120"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); print(p.pid, os.getpgrp())')
    VPID=${VICTIM% *}; VPGID=${VICTIM#* }
    D1=$(plant "$VPGID" 86400000); D2=$(plant "$VPGID" 3600000)
    log "planted: unrelated sleep $VPID in group $VPGID (leader gone), named by a day-old and an hour-old crashed run"
    launch planted || { kill "$VPID" 2>/dev/null; continue; }
    sleep 2
    if kill -0 "$VPID" 2>/dev/null; then log "planted: the unrelated sleep survived the app's start"; else fail "planted: the app killed an unrelated process"; fi
    [ ! -e "$D1" ] && [ ! -e "$D2" ] && log "planted: both planted folders were removed" || fail "planted: a planted folder is still there"
    grep "\[shell\] \(discarding\|stopped what\|an earlier run\)" "$WORK/planted.log" | sed "s#$RUNS#<runs>#; s/^/    /"
    quit_app planted
    check_gone planted "$PIDS"
    kill "$VPID" 2>/dev/null
    continue
  fi
  SMOKE_DIED=""; [ "$order" = restart ] && SMOKE_DIED=restart
  launch "$order" || continue
  if [ "$order" = restart ]; then
    kill -9 "$LAUNCHER"
    check_gone restart "$PIDS"
    wait_line "$WORK/restart.log" "clicking Restart" 10 || fail "restart: Restart was not clicked"
    [ "$(wait_gone "$SHELL_PID" 10)" -ge 0 ] && log "restart: the old shell exited" || fail "restart: the old shell is still running"
    NEW=""; end=$(( $(date +%s) + 20 ))
    while [ -z "$NEW" ] && [ "$(date +%s)" -lt "$end" ]; do NEW=$(pgrep -f "$BIN" | head -1); sleep 0.5; done
    [ -n "$NEW" ] || { fail "restart: no new app started"; continue; }
    end=$(( $(date +%s) + 30 )); NEWL=""
    while [ -z "$NEWL" ] && [ "$(date +%s)" -lt "$end" ]; do NEWL=$(tree "$NEW" | awk -v s="$NEW" '$2 == s && /desktop --port 0/ {print $1}'); sleep 0.5; done
    [ -n "$NEWL" ] && log "restart: new app $NEW with a new launcher $NEWL, listening on $(ports_of "$NEWL" | awk '{print $3}')" || fail "restart: the new app has no launcher"
    NEWPIDS=$(tree "$NEW" | awk -v s="$NEW" '$1 != s {print $1}' | tr '\n' ' ')
    PORTS=$(ports_of "$NEWPIDS" | awk '{n=split($3,a,":"); print a[n]}' | sort -u | tr '\n' ' ')
    quit_app restart
    check_gone restart-quit "$NEWPIDS $NEW"
    continue
  fi
  case $order in
    quit)
      quit_app quit
      check_gone quit "$PIDS"
      if grep -q "QuitRequested: Running -> Quitting" "$WORK/quit.log" && grep -q "answered the pending terminate" "$WORK/quit.log" && ! grep -q "exit outside the lifecycle" "$WORK/quit.log"; then
        log "quit: went through the lifecycle (window hidden, SIGTERM, wait off the main thread):"
        grep "\[shell\] \(QuitRequested\|launcher exited\|LauncherExited\|swept\|exiting\|answered\)" "$WORK/quit.log" | sed 's/^/    /'
      else fail "quit: the quit did not go through the lifecycle"; fi
      [ "$(wait_gone "$SHELL_PID" 3)" -ge 0 ] || fail "quit: the shell is still running"
      ;;
    quit-stuck)
      kill -STOP "$LAUNCHER"
      quit_app quit-stuck
      check_gone quit-stuck "$PIDS"
      [ "$(wait_gone "$SHELL_PID" 3)" -ge 0 ] || fail "quit-stuck: the shell is still running"
      grep "\[shell\] \(StopDeadline\|answered\)" "$WORK/quit-stuck.log" | sed 's/^/    /'
      ;;
    logout-quit)
      quit_app logout-quit rlgo
      check_gone logout-quit "$PIDS"
      [ "$(wait_gone "$SHELL_PID" 3)" -ge 0 ] || fail "logout-quit: the shell is still running"
      grep -q "answered the pending terminate" "$WORK/logout-quit.log" && log "logout-quit: the app answered the system's terminate (go ahead) after stopping" || fail "logout-quit: no answer to the terminate"
      ;;
    shell-kill9)
      kill -9 "$SHELL_PID"
      check_gone shell-kill9 "$PIDS"
      ;;
    launcher-kill9 | launcher-crash)
      sig=KILL; [ "$order" = launcher-crash ] && sig=ABRT
      kill -s "$sig" "$LAUNCHER"
      check_gone "$order" "$PIDS"
      if kill -0 "$SHELL_PID" 2>/dev/null; then log "$order: the shell is still up"; else fail "$order: the shell died too"; fi
      wait_line "$WORK/$order.log" "died dialog shown" 5 && log "$order: the window shows 'Inspa stopped' with Restart / Quit" || fail "$order: no dialog"
      quit_app "$order"
      [ "$(wait_gone "$SHELL_PID" 5)" -ge 0 ] && log "$order: the shell quit" || { fail "$order: the shell did not quit"; kill -9 "$SHELL_PID"; }
      ;;
    all-kill9)
      kill -9 "$SHELL_PID" "$LAUNCHER" "$SESSION"
      sleep 3
      LEFT=$(alive_of "$PIDS")
      log "all-kill9: left running with no parent (expected: the dev server):"
      for p in $LEFT; do ps -o pid=,pgid=,command= -p "$p" | sed 's/^/    /'; done
      [ -n "$LEFT" ] || log "all-kill9: (nothing was left, so the next-start sweep has nothing to prove)"
      launch all-kill9-next || continue
      # By pid only: the new run's own dev server may take the same port again.
      NEXT_PORTS=$PORTS; PORTS=""
      check_gone "all-kill9 (at the next start)" "$LEFT"
      PORTS=$NEXT_PORTS
      grep "earlier run" "$WORK/all-kill9-next.log" | sed 's/^/    /'
      quit_app all-kill9-next
      check_gone all-kill9-next "$PIDS"
      ;;
    second-launch)
      "$BIN" >"$WORK/second.log" 2>&1 &
      second=$!
      if [ "$(wait_gone "$second" 5)" -ge 0 ]; then log "second-launch: the second start exited at once"; else fail "second-launch: a second instance kept running"; kill -9 "$second"; fi
      kill -0 "$SHELL_PID" 2>/dev/null && log "second-launch: the first is still running" || fail "second-launch: the first went away"
      [ -z "$(tree "$second")" ] || fail "second-launch: the second start left children"
      quit_app second-launch
      check_gone second-launch "$PIDS"
      ;;
    restart)
      ;; # handled below
    *) fail "unknown order $order" ;;
  esac
done

log "logs: $WORK"
[ $FAILED = 0 ] && log "ALL PASSED" || log "SOME FAILED"
exit $FAILED
