#!/usr/bin/env bash
# Dispatcher end to end, solo flow, with fake agents in real hc terminals (needs hc; no Herdr window, no LLM, no network).
# Two features on two builders (each crashes once and is restarted), shared reviewer (one blocker → fix round),
# verify as a script → both ready for review → merge alpha locally → beta syncs → your annotator review on beta → fix round →
# back in review → merge beta. Cleanup: spaces, worktrees and merged branches gone.
set -euo pipefail
S="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/foundry-e2e.XXXX)"
export FOUNDRY_HOME="$T/home" FOUNDRY_WORKTREES="$T/wts"
P=e2eapp; R="$T/$P"
ids=(none)
cleanup() { ids+=($(jq -r '.[].terminal' "$FOUNDRY_HOME/$P/crew.json" 2>/dev/null)); for t in "${ids[@]}"; do hc kill "$t" >/dev/null 2>&1 || true; hc rm "$t" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT
B="$S/scripts/board"
D=""
state() { jq -r ".features.$1.state" "$FOUNDRY_HOME/$P/board.json"; }
until_state() { # slug state [seconds]
  for i in $(seq 1 "${3:-60}"); do [ "$(state "$1")" = "$2" ] && return 0; sleep 1; done
  echo "FAIL: $1 never reached $2 (is $(state "$1"))"; [ -n "$D" ] && hc read "$D" --lines 40 | grep -E '^[0-9]{2}:' | tail -15; exit 1
}

mkdir -p "$R" && cd "$R"
git init -q -b main && git config user.email t@t && git config user.name t
printf 'base_branch = "main"\nmax_fix_rounds = 2\n[checks]\nlint = "true"\nbuild = "test -f T1.txt"\n' > .foundry.toml
echo base > README && git add -A && git commit -qm init

$B init >/dev/null
for f in alpha beta; do
  $B feature add $f --title "Feature $f" --lane quick --state queued >/dev/null
  $B feature set $f queued_at=2026-12-02T10:00:0${#f}Z
  $B task add $f T1 --title "t1" --contract '{"acceptance":["true"]}'
done

start() { # name mode argv...
  local name=$1 mode=$2; shift 2
  local t; t=$(hc run --bg --no-parent --json --name "e2e-$name-$$" --cwd "$R" -- env FAKE_MODE="$mode" FOUNDRY_HOME="$FOUNDRY_HOME" FOUNDRY_WORKTREES="$FOUNDRY_WORKTREES" "$@" | jq -r .address)
  ids+=("$t"); echo "\"$name\": {\"terminal\": \"$t\"}"
}
{ echo '{'; start reviewer review-blocker-once node "$S/scripts/test/fake-agent.mjs"; echo '}'; } > "$FOUNDRY_HOME/$P/crew.json"
# builders are started per feature by the dispatcher (space open); here: fake agents, no Herdr window
export FOUNDRY_NO_HERDR=1 FOUNDRY_BUILDER_CMD="[\"env\",\"FAKE_MODE=die-once\",\"node\",\"$S/scripts/test/fake-agent.mjs\"]"
D=$(hc run --bg --no-parent --json --name "e2e-dispatch-$$" --cwd "$R" -- env FOUNDRY_HOME="$FOUNDRY_HOME" FOUNDRY_WORKTREES="$FOUNDRY_WORKTREES" FOUNDRY_NO_HERDR=1 FOUNDRY_BUILDER_CMD="$FOUNDRY_BUILDER_CMD" node "$S/scripts/dispatch" | jq -r .address)
ids+=("$D")

until_state alpha review; until_state beta review
for i in $(seq 1 10); do [ -f "$FOUNDRY_HOME/$P/features/alpha/runs/summary.md" ] && break; sleep 1; done
[ -f "$FOUNDRY_HOME/$P/features/alpha/runs/summary.md" ] || { echo "FAIL: no summary for alpha"; exit 1; }
[ "$(grep -c "restarted with" "$FOUNDRY_HOME/$P/dispatch.log")" = 2 ] || { echo "FAIL: expected both crashed builders to be restarted"; exit 1; }
jq -e '[.features[] | .round] | add == 1' "$FOUNDRY_HOME/$P/board.json" >/dev/null || { echo "FAIL: expected exactly one review fix round"; exit 1; }

# merge alpha (you) → its space/worktree/branch go; beta syncs and comes back for review
"$S/scripts/merge" alpha | tail -1
until_state alpha done
for i in $(seq 1 30); do grep -q "← sync beta" "$FOUNDRY_HOME/$P/dispatch.log" && break; sleep 1; done
grep -q "← sync beta" "$FOUNDRY_HOME/$P/dispatch.log" || { echo "FAIL: beta didn't sync after alpha merged"; exit 1; }
until_state beta review
for i in $(seq 1 20); do [ ! -d "$FOUNDRY_WORKTREES/$P/foundry-alpha" ] && [ -z "$(git branch --list foundry/alpha)" ] && break; sleep 1; done
[ ! -d "$FOUNDRY_WORKTREES/$P/foundry-alpha" ] || { echo "FAIL: alpha worktree not removed"; exit 1; }
[ -z "$(git branch --list foundry/alpha)" ] || { echo "FAIL: merged branch foundry/alpha not deleted"; exit 1; }
jq -e 'has("builder-alpha") | not' "$FOUNDRY_HOME/$P/crew.json" >/dev/null || { echo "FAIL: builder-alpha not stopped"; exit 1; }
git log --merges --format=%s -1 | grep -q "Feature alpha (foundry: alpha)" || { echo "FAIL: merge commit message"; exit 1; }

# your annotator review on beta → fix round → back in review → merge
# a review sent from the annotator: the builder saves it word for word and reports it (simulated here)
FB="$FOUNDRY_HOME/$P/features/beta/runs/feedback-1.md"
printf 'Human-requested review fixes\n\n## app.js:3\nrename the helper\n' > "$FB"
$B report "feedback beta $FB" --from builder-beta
until_state beta building 20
until_state beta review
"$S/scripts/merge" beta | tail -1
until_state beta done
[ "$(git log --merges --format=%s | grep -c 'foundry:')" = 2 ] || { echo "FAIL: expected two merge commits"; exit 1; }
echo "--- dispatcher"; hc read "$D" --lines 80 | grep -E '^[0-9]{2}:' | tail -14
echo "PASS"
