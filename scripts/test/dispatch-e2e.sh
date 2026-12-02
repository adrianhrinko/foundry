#!/usr/bin/env bash
# Dispatcher end to end with fake agents in real hc terminals (needs hc; no Herdr window, no LLM, no network).
# Two features on two builders (each crashes once and is restarted), shared reviewer, verify as a script, one review blocker → fix round, then PR ready for both.
set -euo pipefail
S="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/foundry-e2e.XXXX)"
export FOUNDRY_HOME="$T/home" FOUNDRY_WORKTREES="$T/wts"
P=e2eapp; R="$T/$P"
ids=(none)
cleanup() { ids+=($(jq -r '.[].terminal' "$FOUNDRY_HOME/$P/crew.json" 2>/dev/null)); for t in "${ids[@]}"; do hc kill "$t" >/dev/null 2>&1 || true; hc rm "$t" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT

mkdir -p "$R" && cd "$R"
git init -q -b main && git config user.email t@t && git config user.name t
printf 'base_branch = "main"\nmax_fix_rounds = 2\npr_poll_seconds = 3600\n[checks]\nlint = "true"\nbuild = "test -f T1.txt"\n' > .foundry.toml
echo base > README && git add -A && git commit -qm init

B="$S/scripts/board"
$B init >/dev/null
for f in alpha beta; do
  $B feature add $f --title "Feature $f" --lane quick --state queued >/dev/null
  $B feature set $f queued_at=2026-12-02T10:00:0${#f}Z
  $B task add $f T1 --title "t1" --contract '{"acceptance":["true"]}'
done

start() { # name, mode, argv...
  local name=$1 mode=$2; shift 2
  local t; t=$(hc run --bg --no-parent --json --name "e2e-$name-$$" --cwd "$R" -- env FAKE_MODE="$mode" FOUNDRY_HOME="$FOUNDRY_HOME" FOUNDRY_WORKTREES="$FOUNDRY_WORKTREES" "$@" | jq -r .address)
  ids+=("$t"); echo "\"$name\": {\"terminal\": \"$t\"}"
}
{
  echo '{'
  start reviewer review-blocker-once node "$S/scripts/test/fake-agent.mjs"
  echo '}'
} > "$FOUNDRY_HOME/$P/crew.json"
# builders are started per feature by the dispatcher (space open); here: fake agents, no Herdr window
export FOUNDRY_NO_HERDR=1 FOUNDRY_BUILDER_CMD="[\"env\",\"FAKE_MODE=die-once\",\"node\",\"$S/scripts/test/fake-agent.mjs\"]"
D=$(hc run --bg --no-parent --json --name "e2e-dispatch-$$" --cwd "$R" -- env FOUNDRY_HOME="$FOUNDRY_HOME" FOUNDRY_WORKTREES="$FOUNDRY_WORKTREES" FOUNDRY_NO_HERDR=1 FOUNDRY_BUILDER_CMD="$FOUNDRY_BUILDER_CMD" node "$S/scripts/dispatch" | jq -r .address)
ids+=("$D")

ci() { # the test repo has no GitHub remote: report CI results for features waiting on it
  for s in $(jq -r '.features[] | select(.phase=="ci") | .slug' "$FOUNDRY_HOME/$P/board.json"); do
    (cd "$R" && $B report "ci $s none" --from test); done; }
for i in $(seq 1 60); do
  ci
  states=$(jq -r '[.features[] | .state] | join(",")' "$FOUNDRY_HOME/$P/board.json")
  [ "$states" = "review,review" ] && break
  sleep 1
done
echo "--- dispatcher"; hc read "$D" --lines 40 | grep -E '^[0-9]{2}:' || true
echo "--- board"; (cd "$R" && $B show)
jq -e '[.features[] | select(.state=="review" and .pr==99)] | length == 2' "$FOUNDRY_HOME/$P/board.json" >/dev/null || { echo "FAIL: features not in review"; exit 1; }
grep -c "restarted with" "$FOUNDRY_HOME/$P/dispatch.log" | grep -qx 2 || { echo "FAIL: expected both crashed builders to be restarted"; exit 1; }
jq -e '[.features[] | .round] | add == 1' "$FOUNDRY_HOME/$P/board.json" >/dev/null || { echo "FAIL: expected exactly one fix round"; exit 1; }

# merging alpha syncs beta
(cd "$R" && $B report "merged alpha" --from test)
for i in $(seq 1 30); do
  ci
  s=$(jq -r '.features.alpha.state + "," + .features.beta.state + "," + (.features.beta.needs_sync|tostring)' "$FOUNDRY_HOME/$P/board.json")
  [ "$s" = "done,review,false" ] && grep -q "← sync beta" "$FOUNDRY_HOME/$P/dispatch.log" && break
  sleep 1
done
grep -q "← sync beta" "$FOUNDRY_HOME/$P/dispatch.log" || { echo "FAIL: no sync after merge"; exit 1; }
[ ! -d "$FOUNDRY_WORKTREES/$P/foundry-alpha" ] || { echo "FAIL: alpha worktree not removed"; exit 1; }
jq -e 'has("builder-alpha") | not' "$FOUNDRY_HOME/$P/crew.json" >/dev/null || { echo "FAIL: builder-alpha not stopped"; exit 1; }
jq -e 'has("builder-beta")' "$FOUNDRY_HOME/$P/crew.json" >/dev/null || { echo "FAIL: builder-beta missing"; exit 1; }
echo "PASS"
