#!/usr/bin/env bash
# Tests of the delivery driver (scripts/run/driver.ts) with a stand-in for claude; tests/driver_test.ts
# runs this file. The driver runs in a temporary repository with --no-push, and the stand-in ticks
# and commits the tasks it is handed, or misbehaves as STUB_MODE says. Nothing here calls claude,
# gh or the network. Needs bash, git, jq, flock and deno.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
skill=$(cd "$here/../.." && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# The driver as the skill starts it: from the repository, with the skill's own deno.json.
driver=$tmp/driver
cat >"$driver" <<DRIVER
#!/usr/bin/env bash
exec deno run --quiet --no-prompt --config "$skill/deno.json" --allow-read --allow-write --allow-run --allow-env "$skill/scripts/run/driver.ts" "\$@"
DRIVER
chmod +x "$driver"
passed=0
failed=0
ok() { passed=$((passed + 1)); }
bad() {
  failed=$((failed + 1))
  echo "FAIL: $*"
}
expect_eq() { # <name> <expected> <actual>
  if [[ $2 == "$3" ]]; then ok; else bad "$1: expected [$2], got [$3]"; fi
}
expect_has() { # <name> <needle> <haystack>
  if [[ $3 == *"$2"* ]]; then ok; else bad "$1: [$2] not in [$3]"; fi
}

# The stand-in: reads the payload, the JSON its prompt ends with, then acts on the tasks of its groups.
#   ok           tick each task and commit it as "T0xx: stub"
#   no-commit    tick every task in one commit with a wrong subject; a repair run adds the commits
#   never        do nothing, on first runs and repairs alike
#   dirty        as ok, but leave an untracked file behind; a repair run removes it
#   conflict     as ok, and each task also writes its id to shared.txt, so phases run side by
#                side conflict when they join the stack; a repair run resolves the merge
# STUB_SLEEP=<s> sleeps before acting, and STUB_TIMES gets a "start"/"end" line per call;
# STUB_NEVER="T003 T009" names tasks the stub never does, whatever the mode.
cat >"$tmp/claude" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
payload="{${2#*\{}"
echo "$payload" >>"$STUB_CALLS"
dir=$(jq -r .featureDir <<<"$payload")
repair=$(jq -r '.repair // ""' <<<"$payload")
mapfile -t ids < <(jq -r '.groups[][]' <<<"$payload")
[[ -n ${STUB_TIMES:-} ]] && echo "start ${ids[*]} $(date +%s%N)" >>"$STUB_TIMES"
sleep "${STUB_SLEEP:-0}"
tick() { sed -i "s/^- \[ \] $1 /- [x] $1 /" "$dir/tasks.md"; }
skip=()
for id in "${ids[@]}"; do [[ " ${STUB_NEVER:-} " == *" $id "* ]] || skip+=("$id"); done
ids=("${skip[@]}")
if [[ -n $repair ]] && grep -q 'The merge is still in progress' "$repair"; then
  echo resolved >shared.txt
  git add shared.txt
  git commit -q --no-edit
  echo '{"result":"stub","total_cost_usd":0}'
  exit 0
fi
case ${STUB_MODE:-ok} in
  never) ;;
  no-commit)
    if [[ -z $repair ]]; then
      for id in "${ids[@]}"; do tick "$id"; done
      git commit -qam "did some things"
    else
      grep -q 'no commit subject starts with' "$repair"
      for id in "${ids[@]}"; do git commit -q --allow-empty -m "$id: see the commit before"; done
    fi
    ;;
  dirty)
    if [[ -z $repair ]]; then
      for id in "${ids[@]}"; do tick "$id" && git commit -qam "$id: stub"; done
      echo scratch >left-behind.txt
    else
      rm -f left-behind.txt
    fi
    ;;
  conflict)
    for id in "${ids[@]}"; do echo "$id" >shared.txt && git add shared.txt && tick "$id" && git commit -qam "$id: stub"; done
    ;;
  *)
    for id in "${ids[@]}"; do tick "$id" && git commit -qam "$id: stub"; done
    ;;
esac
[[ -n ${STUB_TIMES:-} ]] && echo "end ${ids[*]} $(date +%s%N)" >>"$STUB_TIMES"
echo '{"result":"stub","total_cost_usd":0.125}'
STUB
chmod +x "$tmp/claude"

# new_repo <name>: a repository with a three-phase tasks.md on main; prints its path.
new_repo() {
  local r=$tmp/$1
  mkdir -p "$r/specs/001-sample"
  cat >"$r/specs/001-sample/tasks.md" <<'MD'
# Tasks

## Phase 1: Setup

- [ ] T001 [P] One
- [ ] T002 [P] Two
- [ ] T003 Three

## Phase 2: User Story 1 - Sign in (Priority: P1)

### Tests for User Story 1

- [ ] T004 [US1] A test

### Implementation for User Story 1

- [ ] T005 [US1] The code
- [ ] T006 [US1] A person looks at it
  - Not verified (needs a person): nobody here

## Phase 3: Polish

- [ ] T007 Docs
MD
  cat >"$r/gates.json" <<'JSON'
{ "env": { "STUB_FEATURE": "{feature}" }, "redGate": "warn", "red": ["true"],
  "gates": { "default": ["test \"$STUB_FEATURE\" = 001-sample"], "polish": ["test ! -e fail-polish"] } }
JSON
  git -C "$r" init -q -b main
  git -C "$r" -c user.name=t -c user.email=t@example.test add -A
  git -C "$r" -c user.name=t -c user.email=t@example.test commit -qm "tasks"
  echo "$r"
}
# drive <repo> [driver options]: runs the driver there; output in $out, status in $status.
drive() {
  local r=$1
  shift
  out=$(cd "$r" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
    SPECKIT_CLAUDE=$tmp/claude STUB_CALLS=$r/calls.txt "$driver" specs/001-sample --no-push --gates "$r/gates.json" "$@" 2>&1)
  status=$?
}
events() { jq -r '[.event, (.step // "")] | join(" ") | sub(" $"; "")' "$1/.speckit-deliver/001-sample/log.jsonl" | paste -sd, -; }
wt() { echo "$1/.speckit-deliver/worktrees/001-sample-p$2"; }

# ---- usage ----
r=$(new_repo usage)
drive "$r" --bogus
expect_eq "unknown option status" 2 "$status"
out=$(cd "$r" && "$driver" 2>&1)
expect_eq "no feature status" 2 $?
out=$(cd "$r" && "$driver" specs/none --dry-run 2>&1)
expect_eq "missing tasks.md status" 2 $?
expect_has "missing tasks.md message" "take the feature to tasks first" "$out"

# ---- dry run ----
drive "$r" --dry-run
expect_eq "dry run status" 0 "$status"
expect_has "dry run parallel group" "T001+T002 > T003" "$out"
expect_has "dry run splits the story" "2-tests" "$out"
expect_has "dry run branch" "001-sample-p02-us1" "$out"
expect_has "dry run gate" 'gate: test ! -e fail-polish' "$out"
expect_has "dry run names the gates file" "Gate commands from $r/gates.json" "$out"
[[ ! -e $r/.speckit-deliver ]] && ok || bad "dry run wrote something"

# ---- a whole run ----
r=$(new_repo whole)
drive "$r"
expect_eq "whole run status" 0 "$status"
expect_eq "whole run events" \
  "run_start,step_start 1-all,agent_done 1-all,gate_pass 1-all,step_start 2-tests,agent_done 2-tests,gate_warn 2-tests,gate_pass 2-tests,step_start 2-impl,agent_done 2-impl,gate_pass 2-impl,step_start 3-all,agent_done 3-all,gate_pass 3-all,run_end" \
  "$(events "$r")"
expect_eq "one call per step" 4 "$(wc -l <"$r/calls.txt")"
expect_eq "the payload carries the groups" '[["T001","T002"],["T003"]]' "$(head -1 "$r/calls.txt" | jq -c .groups)"
expect_eq "the payload carries the plugin's rules" "$skill/references/agent-rules.md" "$(head -1 "$r/calls.txt" | jq -r '.rules | join(" ")')"
[[ -f $skill/references/agent-rules.md ]] && ok || bad "the plugin's rules file is missing"
expect_eq "the state folder ignores itself" "" "$(git -C "$r" status --porcelain -- .speckit-deliver)"
expect_eq "the deferred task is not handed out" '[["T005"]]' "$(sed -n 3p "$r/calls.txt" | jq -c .groups)"
expect_eq "a branch per phase, stacked" "001-sample-p01-setup 001-sample-p02-us1 001-sample-p03-polish" \
  "$(git -C "$r" branch --format='%(refname:short)' --list '001-sample-*' | paste -sd' ' -)"
expect_eq "phase 2 holds phase 1" 0 "$(git -C "$r" rev-list --count 001-sample-p02-us1..001-sample-p01-setup)"
expect_eq "main is untouched" "tasks" "$(git -C "$r" log -1 --format=%s main)"
expect_has "deferred task reported" "T006: nobody here" "$out"
state=$r/.speckit-deliver/001-sample
expect_eq "state: finished" "finished" "$(jq -r .run "$state/state.json")"
expect_eq "state: every phase done" "done done done" "$(jq -r '[.phases[].status] | join(" ")' "$state/state.json")"
grep -q '<!DOCTYPE html>' "$state/artifact/index.html" && ! grep -q 'http-equiv' "$state/artifact/index.html" && ok || bad "artifact page"
grep -q 'http-equiv="refresh"' "$state/tracker.html" && ok || bad "local tracker reloads"

expect_has "each gate command is timed in the log" 'test "$STUB_FEATURE" = 001-sample ' \
  "$(jq -r 'select(.event == "gate_pass" and .step == "1-all") | .times' "$state/log.jsonl")"
grep -q '^GATE: exit 0 after [0-9]* s: ' "$state/1-all.gate.txt" && ok || bad "gate file has no time line"

# ---- a rerun has nothing to do ----
drive "$r"
expect_eq "rerun status" 0 "$status"
expect_has "rerun message" "nothing to do" "$out"
expect_eq "rerun made no call" 4 "$(wc -l <"$r/calls.txt")"

# ---- --until stops early; the next run resumes on top ----
r=$(new_repo until)
drive "$r" --until 1
expect_eq "until status" 0 "$status"
expect_eq "until ran one step" 1 "$(wc -l <"$r/calls.txt")"
drive "$r" --from US1 --until US1
expect_eq "resume status" 0 "$status"
expect_eq "resume branch" "001-sample-p02-us1" "$(git -C "$(wt "$r" 02)" branch --show-current)"
expect_eq "resume left polish open" "todo" "$(jq -r '.phases[2].status' "$r/.speckit-deliver/001-sample/state.json")"

# ---- a failed gate, repaired once ----
r=$(new_repo repair)
STUB_MODE=no-commit drive "$r" --until 1
expect_eq "repair status" 0 "$status"
expect_eq "repair events" "run_start,step_start 1-all,agent_done 1-all,gate_fail 1-all,repair_start 1-all,gate_pass 1-all,run_end" "$(events "$r")"
expect_has "repair is handed the gate output" "1-all.gate.failed-1.txt" "$(sed -n 2p "$r/calls.txt" | jq -r .repair)"

r=$(new_repo dirty)
STUB_MODE=dirty drive "$r" --until 1
expect_eq "dirty tree repaired" 0 "$status"
expect_has "dirty tree reason" "uncommitted changes left after step 1-all" "$(jq -r 'select(.event == "gate_fail") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl")"

# ---- a gate that fails twice stops the run, and the next run resumes there ----
r=$(new_repo stop)
STUB_MODE=never drive "$r"
expect_eq "stop status" 1 "$status"
expect_eq "stop events" "run_start,step_start 1-all,agent_done 1-all,gate_fail 1-all,repair_start 1-all,gate_fail 1-all,phase_fail,stop" "$(events "$r")"
expect_has "stop reason" "T001: not ticked" "$out"
expect_eq "stop state" "failed" "$(jq -r '.phases[0].status' "$r/.speckit-deliver/001-sample/state.json")"
STUB_MODE=never drive "$r" --repairs 0
expect_eq "no repairs: status" 1 "$status"
expect_eq "no repairs: one more call" 3 "$(wc -l <"$r/calls.txt")"
drive "$r"
expect_eq "resume after stop" 0 "$status"

# ---- a failing gate command stops at its phase, with earlier phases kept ----
r=$(new_repo command)
touch "$r/fail-polish" && git -C "$r" add fail-polish && git -C "$r" -c user.name=t -c user.email=t@example.test commit -qm "a failing gate"
drive "$r"
expect_eq "command gate status" 1 "$status"
expect_has "command gate reason" 'step 3-all: `test ! -e fail-polish` failed (after 1 repair run)' "$out"
expect_eq "command gate state" "done done failed" "$(jq -r '[.phases[].status] | join(" ")' "$r/.speckit-deliver/001-sample/state.json")"

# ---- a finished phase that joins on a later run is gated first ----
# The polish gate failed above with T007 ticked and committed, so the phase has no step left.
drive "$r"
expect_eq "finished phase, gate still failing: status" 1 "$status"
expect_has "finished phase, gate still failing: reason" 'step 3-all: `test ! -e fail-polish` failed' "$out"
expect_eq "finished phase, gate still failing: not in the stack" "001-sample-p01-setup 001-sample-p02-us1" "$(jq -r '[.[].branch] | join(" ")' "$r/.speckit-deliver/001-sample/stack.json")"
git -C "$(wt "$r" 03)" rm -q fail-polish
git -C "$(wt "$r" 03)" -c user.name=t -c user.email=t@example.test commit -qm "the gate can pass"
drive "$r"
expect_eq "finished phase, gate passing: status" 0 "$status"
expect_has "finished phase, gate passing: gated before it joined" "gate_pass 3-all,run_end" "$(events "$r")"
expect_eq "finished phase, gate passing: in the stack" "001-sample-p03-polish" "$(jq -r '.[-1].branch' "$r/.speckit-deliver/001-sample/stack.json")"

# ---- phases that need only Setup run at the same time, and join the stack one by one ----
# new_par_repo <name>: Setup, two stories that need only Setup, and Polish that needs both.
new_par_repo() {
  local r
  r=$(new_repo "$1")
  cat >"$r/specs/001-sample/tasks.md" <<'MD'
# Tasks

## Phase 1: Setup

- [ ] T001 One

## Phase 2: User Story 1 - Sign in (Priority: P1)

**Needs**: Phase 1

- [ ] T002 [US1] The form

## Phase 3: User Story 2 - Sign out (Priority: P2)

**Needs**: Setup

- [ ] T003 [US2] The button

## Phase 4: Polish

**Needs**: US1, US2

- [ ] T004 Docs
MD
  git -C "$r" -c user.name=t -c user.email=t@example.test commit -qam "needs"
  echo "$r"
}
r=$(new_par_repo par)
drive "$r" --dry-run --jobs 3
expect_has "dry run: what a phase waits for" "after phase 1" "$out"
expect_has "dry run: waves" "Waves (phases that may run at once): 1 | 2 3 | 4" "$out"
STUB_SLEEP=2 STUB_TIMES=$r/times.txt drive "$r" --jobs 2
expect_eq "parallel run status" 0 "$status"
t2s=$(awk '$1 == "start" && $2 == "T002" {print $3}' "$r/times.txt")
t3s=$(awk '$1 == "start" && $2 == "T003" {print $3}' "$r/times.txt")
t2e=$(awk '$1 == "end" && $2 == "T002" {print $3}' "$r/times.txt")
t3e=$(awk '$1 == "end" && $2 == "T003" {print $3}' "$r/times.txt")
((t2s < t3e && t3s < t2e)) && ok || bad "the two stories did not run at the same time: $(paste -sd' ' "$r/times.txt")"
stack=$(jq -r 'map(.branch) | join(" ")' "$r/.speckit-deliver/001-sample/stack.json")
expect_has "stack starts with setup" "001-sample-p01-setup " "$stack"
expect_has "stack ends with polish" " 001-sample-p04-polish" "$stack"
for b in 001-sample-p02-us1 001-sample-p03-us2; do
  git -C "$r" merge-base --is-ancestor "$b" 001-sample-p04-polish && ok || bad "polish does not hold $b"
done
second=$(jq -r '.[2].branch' "$r/.speckit-deliver/001-sample/stack.json")
first=$(jq -r '.[1].branch' "$r/.speckit-deliver/001-sample/stack.json")
git -C "$r" merge-base --is-ancestor "$first" "$second" && ok || bad "the second story to pass does not sit on the first"
expect_eq "the second story is linear on the first, with no merge left" "" "$(git -C "$r" log --merges --format=%s "$first..$second")"
expect_eq "its own commit was replayed on the first" "$first" \
  "$(git -C "$r" branch --format='%(refname:short)' --points-at "$second~1" --list '001-sample-*' | paste -sd' ' -)"
expect_has "the merge is logged" "merge_start" "$(events "$r")"
expect_eq "every phase done" "done done done done" "$(jq -r '[.phases[].status] | join(" ")' "$r/.speckit-deliver/001-sample/state.json")"

# ---- a phase holds a lane from its start until it has joined; gates.json's env may name it ----
r=$(new_par_repo lanes)
cat >"$tmp/lanes.json" <<JSON
{ "env": { "LANE_DIR": "{worktrees}-target-{lane}", "LANE": "{lane}" }, "redGate": "warn", "red": ["true"],
  "gates": { "default": ["echo \"\$SPECKIT_PHASE \$LANE \$LANE_DIR\" >>$r/lanes.txt"],
             "polish": ["echo \"\$SPECKIT_PHASE \$LANE \$LANE_DIR\" >>$r/lanes.txt"] } }
JSON
STUB_SLEEP=2 drive "$r" --jobs 2 --gates "$tmp/lanes.json"
expect_eq "lanes run status" 0 "$status"
lane_of() { awk -v p="$1" '$1 == p {print $2}' "$r/lanes.txt" | sort -u | paste -sd' ' -; }
expect_eq "the first phase runs alone, in lane 0" "0" "$(lane_of 01)"
expect_eq "two phases at once hold lanes 0 and 1" "0 1" "$({ lane_of 02; lane_of 03; } | sort | paste -sd' ' -)"
expect_eq "the phase after them takes lane 0 again" "0" "$(lane_of 04)"
expect_eq "the lane's folder is beside the phase worktrees" "$r/.speckit-deliver/worktrees/001-sample-target-0" \
  "$(awk '$1 == "01" {print $3}' "$r/lanes.txt" | sort -u)"
r=$(new_par_repo lanes-one)
sed "s|$tmp/lanes/|$tmp/lanes-one/|g" "$tmp/lanes.json" >"$tmp/lanes-one.json"
drive "$r" --jobs 1 --worktree wt/phase --gates "$tmp/lanes-one.json"
expect_eq "lanes with one job: run status" 0 "$status"
expect_eq "one phase at a time: every phase in lane 0" "0" "$(awk '{print $2}' "$r/lanes.txt" | sort -u | paste -sd' ' -)"
expect_eq "a relative --worktree gives an absolute folder" "$r/wt/phase-target-0" "$(awk '{print $3}' "$r/lanes.txt" | sort -u)"

# ---- --jobs 1 runs the same phases one at a time ----
r=$(new_par_repo serial)
STUB_TIMES=$r/times.txt drive "$r" --jobs 1
expect_eq "one at a time status" 0 "$status"
expect_eq "one at a time order" "T001 T001 T002 T002 T003 T003 T004 T004" "$(awk '{print $2}' "$r/times.txt" | paste -sd' ' -)"
[[ -z $(git -C "$r" log --merges --format=%s 001-sample-p04-polish) ]] && ok || bad "a run of one at a time made a merge"

# ---- a conflict when a phase joins the stack goes to one repair run ----
r=$(new_par_repo conflict)
STUB_MODE=conflict drive "$r" --jobs 2
expect_eq "conflict status" 0 "$status"
expect_has "conflict repair" "resolving merge conflicts with the stack" "$(jq -r '.detail // empty' "$r/.speckit-deliver/001-sample/log.jsonl" | paste -sd' ' -)"
second=$(jq -r '.[2].branch' "$r/.speckit-deliver/001-sample/stack.json")
expect_eq "conflict resolved on the second story" "resolved" "$(git -C "$r" show "$second":shared.txt 2>/dev/null || true)"
expect_eq "the conflict's answer came from the merge, and no merge is left" "" "$(git -C "$r" log --merges --format=%s "$second")"
[[ $(git -C "$r" log -1 --format=%s "$second") =~ ^T00[23]:\ stub$ ]] && ok || bad "the replayed commit lost its task: $(git -C "$r" log -1 --format=%s "$second")"
[[ -z $(jq -r 'select(.event == "gate_warn") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl" | grep 'merge with the stack is kept') ]] &&
  ok || bad "a replay that could be exact kept the merge"

# ---- a conflict that a later commit of the phase changes again keeps the merge, with a warning ----
r=$(new_par_repo conflict-kept)
sed -i -e 's/^- \[ \] T002 \[US1\] The form$/- [ ] T002 [US1] The form\n- [ ] T006 [US1] Its hint/' \
  -e 's/^- \[ \] T003 \[US2\] The button$/- [ ] T003 [US2] The button\n- [ ] T005 [US2] Its label/' "$r/specs/001-sample/tasks.md"
git -C "$r" -c user.name=t -c user.email=t@example.test commit -qam "two tasks in each story"
STUB_MODE=conflict drive "$r" --jobs 2
expect_eq "kept merge status" 0 "$status"
second=$(jq -r '.[2].branch' "$r/.speckit-deliver/001-sample/stack.json")
expect_has "kept merge: the merge stays on the branch" "Merge" "$(git -C "$r" log --merges --format=%s "$second")"
expect_has "kept merge: warned with the file" "shared.txt" \
  "$(jq -r 'select(.event == "gate_warn") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl" | grep 'merge with the stack is kept')"
expect_eq "kept merge: the gated files" "resolved" "$(git -C "$r" show "$second":shared.txt 2>/dev/null || true)"

# ---- when one phase stops, the running ones finish and join, and no new one starts ----
r=$(new_par_repo partial)
STUB_NEVER=T003 STUB_SLEEP=1 drive "$r" --jobs 2
expect_eq "partial status" 1 "$status"
expect_eq "partial stack" "001-sample-p01-setup 001-sample-p02-us1" "$(jq -r 'map(.branch) | join(" ")' "$r/.speckit-deliver/001-sample/stack.json")"
expect_has "partial: polish not started" "not started: phase 4" "$(jq -r 'select(.event == "stop") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl")"
expect_eq "partial state" "done done failed todo" "$(jq -r '[.phases[].status] | join(" ")' "$r/.speckit-deliver/001-sample/state.json")"
drive "$r" --jobs 2
expect_eq "partial resume" 0 "$status"
expect_eq "partial resume stack" "4" "$(jq length "$r/.speckit-deliver/001-sample/stack.json")"

# ---- a Needs line that names a later or an unknown phase is refused before anything runs ----
r=$(new_par_repo badneeds)
sed -i 's/^\*\*Needs\*\*: Phase 1$/**Needs**: Phase 4/' "$r/specs/001-sample/tasks.md"
git -C "$r" -c user.name=t -c user.email=t@example.test commit -qam "bad needs"
drive "$r" --dry-run
expect_eq "bad needs status" 2 "$status"
expect_has "bad needs message" "does not come before it" "$out"

# ---- pushing: the bottom layer is pushed and opened alone, the layers above are linked ----
# A stand-in gh on PATH: like the real one, `stack link` refuses fewer than two branches, pushes
# the branches it is given and opens the pull requests they lack; `pr view` knows the opened ones,
# `pr edit` fails as the real one does on the retired Projects (classic) cards, and `api` keeps
# each pull request's title, failing for the one GH_API_FAIL names. With GH_MERGE_BOTTOM=1 the
# first pull request `pr create` opens is merged at once, as an owner who merges the stack from the
# bottom does. Like the real gh, `stack link` refuses a merged pull request that was never in a
# stack ("cannot be added to a stack: it has been merged"), and needs one that already was
# ("would remove #N from the stack"); `pr view` reports OPEN or MERGED. With GH_OLD_STACK=1 the
# bottom pull request that GH_MERGE_BOTTOM merges is also in an older stack, of another run, so
# `stack link` refuses it beside any other branch or pull request ("PRs belong to multiple stacks").
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$GH_CALLS"
# branch_of <number>: the branch of a pull request the stand-in opened.
branch_of() { for f in "$GH_PRS"/*; do [[ ${f##*/} != *.* && $(cat "$f") == "$1" ]] && echo "${f##*/}" && return; done; return 1; }
pr() { [[ -f $GH_PRS/$1 ]] || echo "$(($(find "$GH_PRS" -type f -not -name '*.*' | wc -l) + 1))" >"$GH_PRS/$1"; }
case "$1 $2" in
  "stack --help") exit 0 ;;
  "stack link")
    shift 4
    (($# >= 2)) || {
      echo "requires at least 2 arg(s), only received $#" >&2
      exit 1
    }
    for b in "$@"; do
      if grep -qx "$b" "$GH_PRS/old.list" 2>/dev/null; then
        echo "✗ PRs belong to multiple stacks — unstack them first, then re-link" >&2
        exit 1
      fi
    done
    for b in "$@"; do
      if [[ $b =~ ^[0-9]+$ ]]; then
        f=$(branch_of "$b") || exit 1
        if [[ -f $GH_PRS/$f.merged ]] && ! grep -qx "$b" "$GH_PRS/stack.list" 2>/dev/null; then
          echo "✗ PR #$b (https://example.test/pull/$b) cannot be added to a stack: it has been merged" >&2
          exit 1
        fi
      elif [[ -f $GH_PRS/$b.merged ]]; then
        echo "✗ Cannot update stack: this would remove #$(cat "$GH_PRS/$b") from the stack" >&2
        exit 1
      fi
    done
    for s in $(cat "$GH_PRS/stack.list" 2>/dev/null); do
      [[ -f $GH_PRS/$(branch_of "$s").merged ]] || continue
      [[ " $* " == *" $s "* ]] || {
        echo "✗ Cannot update stack: this would remove #$s from the stack" >&2
        exit 1
      }
    done
    for b in "$@"; do [[ $b =~ ^[0-9]+$ ]] || { git push --quiet origin "$b" && pr "$b"; }; done
    for b in "$@"; do if [[ $b =~ ^[0-9]+$ ]]; then echo "$b"; else cat "$GH_PRS/$b"; fi; done >"$GH_PRS/stack.list"
    ;;
  "pr view")
    [[ -f $GH_PRS/$3 ]] || exit 1
    st=OPEN
    [[ ! -f $GH_PRS/$3.merged ]] || st=MERGED
    json="{\"number\":$(cat "$GH_PRS/$3"),\"state\":\"$st\",\"url\":\"https://example.test/pull/$(cat "$GH_PRS/$3")\"}"
    all="$*"
    if [[ $all == *"--jq "* ]]; then jq -r "${all##*--jq }" <<<"$json"; else echo "$json"; fi
    ;;
  "pr create")
    b=$(sed 's/.*--head \([^ ]*\).*/\1/' <<<"$*")
    pr "$b"
    [[ -z ${GH_MERGE_BOTTOM:-} || $(cat "$GH_PRS/$b") != 1 ]] || {
      touch "$GH_PRS/$b.merged"
      [[ -z ${GH_OLD_STACK:-} ]] || echo 1 >"$GH_PRS/old.list"
    }
    ;;
  "pr edit")
    echo "GraphQL: Projects (classic) is being deprecated (repository.pullRequest.projectCards)" >&2
    exit 1
    ;;
  "api --method")
    n=${4##*/}
    [[ $n != "${GH_API_FAIL:-}" ]] || {
      echo "HTTP 422" >&2
      exit 1
    }
    echo "${6#title=}" >"$GH_PRS/$n.title"
    ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"
r=$(new_repo push)
git init -q --bare "$tmp/push-origin.git"
git -C "$r" remote add origin "$tmp/push-origin.git"
git -C "$r" push -q origin main
mkdir -p "$r/prs"
out=$(cd "$r" && PATH=$tmp/bin:$PATH GH_CALLS=$r/gh.txt GH_PRS=$r/prs GH_API_FAIL=3 GH_MERGE_BOTTOM=1 \
  GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
  SPECKIT_CLAUDE=$tmp/claude STUB_CALLS=$r/calls.txt "$driver" specs/001-sample --gates "$r/gates.json" 2>&1)
expect_eq "push status" 0 $?
expect_eq "push: bottom layer opened alone" "1" "$(grep -c '^gh pr create --draft --base main --head 001-sample-p01-setup ' "$r/gh.txt")"
expect_eq "push: a bottom layer merged before it was linked is left out of the stack" \
  "gh stack link --base main 1 001-sample-p02-us1,gh stack link --base main 1 2 001-sample-p03-polish,gh stack link --base main 2 001-sample-p03-polish" \
  "$(grep '^gh stack link' "$r/gh.txt" | paste -sd, -)"
expect_eq "push: the layer above it opened alone against the trunk" "1" "$(grep -c '^gh pr create --draft --base main --head 001-sample-p02-us1 ' "$r/gh.txt")"
expect_eq "push: branches on origin" "001-sample-p01-setup 001-sample-p02-us1 001-sample-p03-polish" \
  "$(git -C "$tmp/push-origin.git" for-each-ref --format='%(refname:short)' 'refs/heads/001-*' | paste -sd' ' -)"
expect_eq "push: a pull request per phase" "1 2 3" "$(jq -r 'select(.event == "phase_pr") | .pr' "$r/.speckit-deliver/001-sample/log.jsonl" | paste -sd' ' -)"
expect_eq "push: titles set" "001-sample: Phase 1, Setup,001-sample: Phase 2, User Story 1 - Sign in" "$(cat "$r/prs/1.title" "$r/prs/2.title" | paste -sd, -)"
expect_has "push: a title that could not be set is a warning" "pull request 3 could not be set: HTTP 422" \
  "$(jq -r 'select(.event == "gate_warn" and .phase == 3) | .detail' "$r/.speckit-deliver/001-sample/log.jsonl")"

# ---- pushing: merged layers in an older stack are left out, and the open ones are linked ----
# gh refuses merged pull requests of an older stack together with open ones of another.
r=$(new_repo push-old)
git init -q --bare "$tmp/push-old-origin.git"
git -C "$r" remote add origin "$tmp/push-old-origin.git"
git -C "$r" push -q origin main
mkdir -p "$r/prs"
out=$(cd "$r" && PATH=$tmp/bin:$PATH GH_CALLS=$r/gh.txt GH_PRS=$r/prs GH_MERGE_BOTTOM=1 GH_OLD_STACK=1 \
  GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
  SPECKIT_CLAUDE=$tmp/claude STUB_CALLS=$r/calls.txt "$driver" specs/001-sample --gates "$r/gates.json" 2>&1)
expect_eq "old stack status" 0 $?
expect_eq "old stack: the merged layer is left out, then the open ones are linked" \
  "gh stack link --base main 1 001-sample-p02-us1,gh stack link --base main 1 2 001-sample-p03-polish,gh stack link --base main 2 001-sample-p03-polish" \
  "$(grep '^gh stack link' "$r/gh.txt" | paste -sd, -)"
expect_eq "old stack: with no open layer below, the layer is opened alone" "1" \
  "$(grep -c '^gh pr create --draft --base main --head 001-sample-p02-us1 ' "$r/gh.txt")"
expect_eq "old stack: the open layers make one stack" "2 3" "$(paste -sd' ' "$r/prs/stack.list")"
expect_eq "old stack: a pull request per phase" "1 2 3" "$(jq -r 'select(.event == "phase_pr") | .pr' "$r/.speckit-deliver/001-sample/log.jsonl" | paste -sd' ' -)"

# ---- --agent session: the driver writes requests, and the session runs the workflows ----
# respond <state dir>: a stand-in for the Claude Code session. It answers each request that has
# no done file, each in the background as the session's Workflow calls run side by side: it
# runs the claude stand-in in the request's worktree with the request's env, writes a result
# the way the speckit:phase workflow returns one, then creates the done file. It stops when
# <state dir>/.stop exists. RESPOND_ERROR=1 answers every request with an error instead.
respond() {
  local st=$1 req id
  mkdir -p "$st/requests"
  while [[ ! -e $st/.stop ]]; do
    for req in "$st"/requests/*.json; do
      [[ -e $req && $req != *.answered.json ]] || continue
      id=$(jq -r .id "$req")
      [[ ! -e $st/requests/$id.done ]] && mkdir "$st/requests/$id.taken" 2>/dev/null || continue
      (
        args=$(jq -c '.args | del(.worktree, .env)' "$req")
        result=$(jq -r .result "$req")
        if [[ -n ${RESPOND_ERROR:-} ]]; then
          echo '{"error": "stopped by the user"}' >"$result"
        else
          echo "$(jq -r '.args.env.SPECKIT_PHASE' "$req") $(jq -r '.args.worktree' "$req") $(jq -r '.workflow' "$req")" >>"$st/../requests-seen.txt"
          mapfile -t vars < <(jq -r '.args.env | to_entries[] | "\(.key)=\(.value)"' "$req")
          (cd "$(jq -r .args.worktree "$req")" && env "${vars[@]}" "$tmp/claude" -p "run $args" >/dev/null)
          jq -c '{passed: [.groups[][]], deferred: [], failed: []}' <<<"$args" >"$result"
        fi
        touch "$(jq -r .done "$req")"
        rmdir "$st/requests/$id.taken"
      ) &
    done
    sleep 0.2
  done
  wait
}
# drive_session <repo> [driver options]: drive with --agent session and a responder.
drive_session() {
  local r=$1 st=$1/.speckit-deliver/001-sample
  shift
  mkdir -p "$st"
  rm -f "$st/.stop"
  (cd "$r" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
    STUB_CALLS=$r/calls.txt respond "$st") &
  local responder=$!
  out=$(cd "$r" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
    SPECKIT_CLAUDE=$tmp/no-such-claude "$driver" specs/001-sample --agent session --no-push --gates "$r/gates.json" "$@" 2>&1)
  status=$?
  touch "$st/.stop"
  wait "$responder"
}

r=$(new_repo usage-agent)
drive "$r" --agent sometimes
expect_eq "--agent takes two modes" 2 "$status"

r=$(new_repo session)
drive_session "$r"
expect_eq "session run status" 0 "$status"
expect_eq "session run events" \
  "run_start,step_start 1-all,workflow_request 1-all,agent_done 1-all,gate_pass 1-all,step_start 2-tests,workflow_request 2-tests,agent_done 2-tests,gate_warn 2-tests,gate_pass 2-tests,step_start 2-impl,workflow_request 2-impl,agent_done 2-impl,gate_pass 2-impl,step_start 3-all,workflow_request 3-all,agent_done 3-all,gate_pass 3-all,run_end" \
  "$(events "$r")"
expect_eq "session run: one workflow per step" 4 "$(wc -l <"$r/calls.txt")"
expect_eq "session run: the request names the phase, its worktree and the workflow" "01 $(wt "$r" 01) speckit:phase" "$(head -1 "$r/.speckit-deliver/requests-seen.txt")"
expect_eq "session run: the workflow's report is logged" "the workflow reports 3 done, 0 deferred, 0 failed" \
  "$(jq -r 'select(.event == "agent_done" and .step == "1-all") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl")"
expect_eq "session run: every request answered" "4 0" \
  "$(find "$r/.speckit-deliver/001-sample/requests" -name '*.answered.json' | wc -l) $(find "$r/.speckit-deliver/001-sample/requests" -name '*.json' -not -name '*.answered.json' | wc -l)"
expect_eq "session run: the stack" "done done done" "$(jq -r '[.phases[].status] | join(" ")' "$r/.speckit-deliver/001-sample/state.json")"

r=$(new_repo session-repair)
STUB_MODE=no-commit drive_session "$r" --until 1
expect_eq "session repair status" 0 "$status"
expect_eq "session repair events" \
  "run_start,step_start 1-all,workflow_request 1-all,agent_done 1-all,gate_fail 1-all,repair_start 1-all,workflow_request 1-all,gate_pass 1-all,run_end" "$(events "$r")"
expect_has "session repair: the request hands over the gate output" "1-all.gate.failed-1.txt" \
  "$(jq -r .args.repair "$r/.speckit-deliver/001-sample/requests/1-all.repair-1.answered.json")"

r=$(new_repo session-error)
RESPOND_ERROR=1 drive_session "$r" --until 1 --repairs 0
expect_eq "session error: the gate decides" 1 "$status"
expect_eq "session error: logged" "the workflow did not finish: stopped by the user" \
  "$(jq -r 'select(.event == "agent_done") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl")"

r=$(new_par_repo session-conflict)
STUB_MODE=conflict drive_session "$r" --jobs 2
expect_eq "session conflict status" 0 "$status"
expect_has "session conflict: the merge repair is a request" "merge.answered.json" \
  "$(find "$r/.speckit-deliver/001-sample/requests" -name '*.merge.answered.json')"
expect_eq "session conflict: every phase done" "done done done done" "$(jq -r '[.phases[].status] | join(" ")' "$r/.speckit-deliver/001-sample/state.json")"

# ---- the red check stops at the first command that fails ----
r=$(new_repo red-break)
cat >"$tmp/red-break.json" <<JSON
{ "redGate": "require", "red": ["true", "false", "touch $tmp/red-break.ran"], "gates": { "default": ["true"] } }
JSON
drive "$r" --from US1 --until US1 --gates "$tmp/red-break.json"
expect_eq "red break status" 0 "$status"
[[ ! -e $tmp/red-break.ran ]] && ok || bad "a red command ran after one had failed"

# ---- a phase that changed no code gets the gate notCode names; a tests step and others do not ----
r=$(new_repo not-code)
cat >"$tmp/not-code.json" <<'JSON'
{ "redGate": "off", "gates": { "default": ["false"], "setup": ["false"], "docs": ["true"], "tests": ["true"] },
  "notCode": { "test": "test {trunk} = main", "gate": "docs" } }
JSON
drive "$r" --until 1 --gates "$tmp/not-code.json"
expect_eq "not code: the named gate ran" 0 "$status"
grep -q 'the "docs" gate' "$r/.speckit-deliver/001-sample/1-all.gate.txt" && ok || bad "not code: the gate file does not say so"
r=$(new_repo is-code)
sed 's/test {trunk} = main/false/' "$tmp/not-code.json" >"$tmp/is-code.json"
drive "$r" --until 1 --repairs 0 --gates "$tmp/is-code.json"
expect_eq "code: the phase's own gate ran" 1 "$status"

# ---- preflight lines are notes, and a whileRunning command lives as long as the driver ----
r=$(new_repo helpers)
cat >"$tmp/helpers.json" <<JSON
{ "redGate": "off", "gates": { "default": ["test -e $tmp/helper.up && ! test -e $tmp/helper.down"] },
  "preflight": ["echo on battery; echo; echo the lid sleeps", "false"],
  "whileRunning": ["trap 'touch $tmp/helper.down; exit' TERM; echo \$SPECKIT_DRIVER_PID >$tmp/helper.up; while :; do sleep 0.2; done"] }
JSON
drive "$r" --until 1 --gates "$tmp/helpers.json"
expect_eq "helpers status" 0 "$status"
expect_eq "preflight lines are notes" "on battery,the lid sleeps" \
  "$(jq -r 'select(.event == "note") | .detail' "$r/.speckit-deliver/001-sample/log.jsonl" | paste -sd, -)"
sleep 0.5
[[ -e $tmp/helper.down ]] && ok || bad "the whileRunning command was not stopped at the end of the run"
[[ $(<"$tmp/helper.up") =~ ^[0-9]+$ ]] && ok || bad "the whileRunning command did not get SPECKIT_DRIVER_PID"
expect_eq "a note does not change a phase" "done" "$(jq -r '.phases[0].status' "$r/.speckit-deliver/001-sample/state.json")"

# ---- layers already merged into the trunk: the next phase starts from the trunk ----
merge_stack_into_main() { # <repo> <branch>: the owner merges the layer, and the trunk moves on
  git -C "$1" -c user.name=t -c user.email=t@example.test merge -q --no-ff --no-edit "$2"
  echo later >"$1/later.txt"
  git -C "$1" add later.txt
  git -C "$1" -c user.name=t -c user.email=t@example.test commit -qm "a later change on the trunk"
}
r=$(new_repo trunk-start)
drive "$r" --until 1
expect_eq "trunk start: first phase" 0 "$status"
merge_stack_into_main "$r" 001-sample-p01-setup
drive "$r" --from US1 --until US1
expect_eq "trunk start: status" 0 "$status"
expect_eq "trunk start: the new phase holds the trunk" "later" "$(cat "$(wt "$r" 02)/later.txt" 2>&1)"

# ---- layers already merged into the trunk: a finished phase takes the trunk in, and is gated ----
r=$(new_repo trunk-join)
touch "$r/fail-polish" && git -C "$r" add fail-polish && git -C "$r" -c user.name=t -c user.email=t@example.test commit -qm "a failing gate"
drive "$r"
expect_eq "trunk join: the phase stopped at its gate" 1 "$status"
git -C "$r" rm -q fail-polish && git -C "$r" -c user.name=t -c user.email=t@example.test commit -qm "the gate can pass"
merge_stack_into_main "$r" 001-sample-p02-us1
drive "$r"
expect_eq "trunk join: status" 0 "$status"
expect_eq "trunk join: the phase holds the trunk" "later" "$(cat "$(wt "$r" 03)/later.txt" 2>&1)"
expect_has "trunk join: merged, then gated" "merge_start 3-all,gate_pass 3-all,run_end" "$(events "$r")"
expect_eq "trunk join: its commits sit on the trunk" 0 "$(git -C "$(wt "$r" 03)" merge-base --is-ancestor main HEAD; echo $?)"

# ---- two drivers on one feature ----
r=$(new_repo lock)
mkdir -p "$r/.speckit-deliver/001-sample"
(
  flock 8
  failed=0
  drive "$r"
  expect_eq "second driver status" 2 "$status"
  expect_has "second driver message" "already delivering" "$out"
  exit $failed
) 8>"$r/.speckit-deliver/001-sample/lock"
failed=$((failed + $?))

# ---- the repository's own files: .specify/deliver/gates.json and agent-rules.md ----
r=$(new_repo own)
mkdir -p "$r/.specify/deliver"
echo '{ "gates": { "default": ["test -e specs"], "polish": ["test ! -e fail-polish"] } }' >"$r/.specify/deliver/gates.json"
echo "# Rules here" >"$r/.specify/deliver/agent-rules.md"
out=$(cd "$r" && "$driver" specs/001-sample --dry-run 2>&1)
expect_has "own gates: found without --gates" "Gate commands from $r/.specify/deliver/gates.json" "$out"
expect_has "own gates: their commands" "gate: test -e specs" "$out"
out=$(cd "$r" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
  SPECKIT_CLAUDE=$tmp/claude STUB_CALLS=$r/calls.txt "$driver" specs/001-sample --no-push --until 1 2>&1)
expect_eq "own gates: status" 0 $?
expect_eq "own rules: read after the plugin's" "$skill/references/agent-rules.md $r/.specify/deliver/agent-rules.md" \
  "$(head -1 "$r/calls.txt" | jq -r '.rules | join(" ")')"

# ---- no gates file: the built-in checks alone gate a step ----
r=$(new_repo nogates)
out=$(cd "$r" && "$driver" specs/001-sample --dry-run 2>&1)
expect_has "no gates: the dry run says so" "No gates file (.specify/deliver/gates.json)" "$out"
out=$(cd "$r" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test \
  SPECKIT_CLAUDE=$tmp/claude STUB_CALLS=$r/calls.txt STUB_MODE=never "$driver" specs/001-sample --no-push --until 1 --repairs 0 2>&1)
expect_eq "no gates: an unticked task still stops the run" 1 $?
out=$(cd "$r" && "$driver" specs/001-sample --dry-run --gates "$r/none.json" 2>&1)
expect_eq "a named gates file that is missing is refused" 2 $?

# ---- the feature directory is read from where the driver is started, inside the repository ----
r=$(new_repo paths)
out=$(cd "$r/specs" && "$driver" ./001-sample/ --dry-run --gates "$r/gates.json" 2>&1)
expect_has "a relative feature directory" "Plan for specs/001-sample " "$out"
out=$(cd "$r" && "$driver" ../elsewhere --dry-run --gates "$r/gates.json" 2>&1)
expect_eq "a feature directory outside the repository" 2 $?

echo "driver tests: $passed passed, $failed failed"
[[ $failed -eq 0 ]]
