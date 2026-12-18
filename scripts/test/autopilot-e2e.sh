#!/usr/bin/env bash
# Autopilot end to end with fake agents in real hc terminals (needs hc; no Herdr window, no LLM, no network).
# Two approved specs and [autopilot] on, until = "merged": the dispatcher plans both (one asks for research first),
# the plan critic approves them, they start, build, pass review and verify, and merge by themselves. Nobody types.
set -euo pipefail
S="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/foundry-ap.XXXX)"
export FOUNDRY_HOME="$T/home" FOUNDRY_WORKTREES="$T/wts"
P=apapp; R="$T/$P"
ids=(none)
cleanup() { ids+=($(jq -r '.[].terminal' "$FOUNDRY_HOME/$P/crew.json" 2>/dev/null)); for t in "${ids[@]}"; do hc kill "$t" >/dev/null 2>&1 || true; hc rm "$t" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT
B="$S/scripts/board"
D=""
state() { jq -r ".features[\"$1\"].state" "$FOUNDRY_HOME/$P/board.json"; }
until_state() { # slug state [seconds]
  for i in $(seq 1 "${3:-90}"); do [ "$(state "$1")" = "$2" ] && return 0; sleep 1; done
  echo "FAIL: $1 never reached $2 (is $(state "$1"))"; [ -n "$D" ] && hc read "$D" --lines 40 | grep -E '^[0-9]{2}:' | tail -20; exit 1
}

mkdir -p "$R" && cd "$R"
git init -q -b main && git config user.email t@t && git config user.name t
printf 'base_branch = "main"\n[checks]\nlint = "true"\n[autopilot]\non = true\nuntil = "merged"\n' > .foundry.toml
echo base > README && git add -A && git commit -qm init

$B init >/dev/null
for f in alpha beta; do
  $B feature add $f --title "Feature $f" --lane standard --state specced >/dev/null
  echo "# spec $f" > "$($B path $f)/spec.md"
done

export FOUNDRY_NO_HERDR=1 FOUNDRY_CREW_CMD="[\"env\",\"FAKE_MODE=needs-research-once\",\"node\",\"$S/scripts/test/fake-agent.mjs\"]"
D=$(hc run --bg --no-parent --json --name "e2e-autopilot-$$" --cwd "$R" -- env FOUNDRY_HOME="$FOUNDRY_HOME" FOUNDRY_WORKTREES="$FOUNDRY_WORKTREES" FOUNDRY_NO_HERDR=1 FOUNDRY_CREW_CMD="$FOUNDRY_CREW_CMD" node "$S/scripts/dispatch" | jq -r .address)
ids+=("$D")

until_state alpha done; until_state beta done
L="$FOUNDRY_HOME/$P/dispatch.log"
for f in alpha beta; do
  grep -q "researcher-$f ← research $f" "$L" || { echo "FAIL: no research for $f"; exit 1; }
  grep -q "reviewer-$f ← plan-review $f" "$L" || { echo "FAIL: no plan critic for $f"; exit 1; }
  grep -q "$f: plan approved by autopilot" "$L" || { echo "FAIL: plan of $f not approved by autopilot"; exit 1; }
  grep -q "$f auto-merged" "$L" || { echo "FAIL: $f not auto-merged"; exit 1; }
  [ -f "$FOUNDRY_HOME/$P/features/$f/plan.md" ] || { echo "FAIL: no plan.md for $f"; exit 1; }
done
[ "$(git log --merges --format=%s | grep -c 'foundry:')" = 2 ] || { echo "FAIL: expected two merge commits"; exit 1; }
echo "--- dispatcher"; hc read "$D" --lines 80 | grep -E '^[0-9]{2}:' | tail -16
echo "PASS"
