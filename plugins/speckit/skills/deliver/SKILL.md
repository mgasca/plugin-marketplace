---
name: deliver
description: Coordinate the delivery of a whole Spec Kit feature that has been taken to tasks. Starts a bundled driver, which plans the phases of the feature's tasks.md (phases that do not need each other run at the same time, each in its own worktree), asks this session to run the speckit:phase workflow for each step with the Workflow tool, gates each step with plain code and the repository's own gate commands, pushes one stacked pull request per phase, and keeps a delivery tracker artifact current as it goes. Use when the user asks to deliver, implement or run a whole spec, all of a feature's tasks or phases, or to coordinate or visualize a spec's delivery. For one task or one phase by hand, use Spec Kit's own implement command instead. Claude Code only.
argument-hint: "<featureDir> [--until US1] [--from <phase>] [--jobs 2] [--independent-stories] [--base <branch>] [--no-push] [--dry-run] [--headless]"
---

# Deliver a Spec Kit feature

You are the coordinator. You do none of the feature's tasks yourself. A driver script does the work between phases, a workflow does the work inside one, and you start the driver, run each workflow it asks for with the Workflow tool, keep the tracker artifact current, and tell the user what happened. Because the workflows run in this session, the user can follow each one's agents in `/workflows`.

This skill needs Claude Code's Workflow tool. If this session does not have it, say so and stop; do not do the tasks by hand in its place.

| Piece | What it does |
| --- | --- |
| The driver, `${CLAUDE_SKILL_DIR}/scripts/run/driver.ts` (Deno 2) | Reads the `## Phase N:` sections of the feature's `tasks.md` and what each phase needs, and runs up to `--jobs` phases at once, each on its own branch in its own worktree. For each step, with `--agent session`: writes a request and logs `workflow_request`, waits for you to run the workflow and answer, runs the gate, allows one repair run (another request), logs. A phase that passes joins the stack: the driver merges the phases that joined before it into its branch, gates it again, and pushes it as the next pull request of a native GitHub stack. Its decisions are in `lib.ts` beside it. Read `--help` for its options. |
| The workflow `speckit:phase` | One step's open tasks: `[P]` tasks in parallel, the rest in order, one `T0xx: ` commit per task. Its `worktree` and `env` arguments point its agents at the phase's worktree, since they start in this session's checkout. |
| `.specify/deliver/gates.json` (the repository's) | The gate commands per kind of phase, the variables every phase gets, and commands that run at the start of a run and beside it. Format: `${CLAUDE_SKILL_DIR}/references/gates.md`. |
| `${CLAUDE_SKILL_DIR}/references/agent-rules.md`, then `.specify/deliver/agent-rules.md` (the repository's, optional) | What every agent of a run must and must not do. The driver passes both to the workflow. |
| `.speckit-deliver/` (ignores itself; never committed) | `<feature>/` holds `log.jsonl`, `state.json`, `stack.json` (the phases that joined, bottom to top), `tracker.html` (reloads itself), `artifact/index.html`, `requests/` (the workflows the driver is waiting for), and each step's `<id>.workflow.json` (what the workflow returned) and gate output. `worktrees/<feature>-pNN` are the phases' checkouts; a build folder the gates file names per lane (`{worktrees}-target-{lane}`) is beside them, stays after the run, and can be deleted once the feature is delivered. |

**The driver command**, run from the user's repository (any folder inside it), is:

```shell
deno run --quiet --no-prompt --config "${CLAUDE_SKILL_DIR}/deno.json" --allow-read --allow-write --allow-run --allow-env "${CLAUDE_SKILL_DIR}/scripts/run/driver.ts" <featureDir> [options]
```

A repository's own wrapper recipe for it, when it has one, is used instead.

## What runs at the same time

A phase needs what its `**Needs**:` line names, under its heading: `**Needs**: Phase 3`, `**Needs**: US1, US2`, `**Needs**: Phases 4 to 8`, `**Needs**: Foundational`, or `**Needs**: none`. A phase without the line needs the phase before it, so a `tasks.md` with no Needs lines runs one phase at a time. `--independent-stories` applies Spec Kit's own model to phases without the line instead (every story needs Foundational only, and Polish needs every story); use it only when the feature's "Dependencies" section says its stories are independent. A phase may only need phases above it in the file.

The Needs lines are part of the plan. When a feature's `tasks.md` has none and its "Dependencies & Execution Order" section says some phases are independent, tell the user, and offer to add the lines in a pull request to the trunk before the run; never add them inside a run, and never invent a dependency the documents do not state.

Phases that run at once often change the same files. Their branches are merged as they join the stack, and conflicts go to one repair run; more phases at once means more merges. `--jobs 2` is the default; say so when the dry run shows waves wider than that.

## 1. Before starting

1. Resolve the feature directory from the argument; with none, use `feature_directory` in `.specify/feature.json`, and ask if that names nothing.
2. Check the tools, and stop with the missing one's name: `deno` (2 or later) and `git`; and unless `--no-push`, `gh` signed in, the `gh stack` extension (`gh extension install github/gh-stack`), and a remote named `origin` on GitHub.
3. Look for the gates file, `.specify/deliver/gates.json` (or the one the user names with `--gates`). When there is none, follow "When the repository has no gates file" below before going on.
4. Run the driver command with `--dry-run` and the user's other options (`--headless` is this skill's, not the driver's: leave it out), and show the user the steps, what each phase waits for, the gate commands, and the waves it prints. Stop here if it reports no open tasks, or exits 2 on a Needs line that names an unknown or a later phase.
5. Check, and stop with the reason if any fails:
   - `tasks.md` is on the trunk (`origin`'s default branch unless `--base`): each phase's worktree is made from the trunk, so an unmerged tasks branch needs `--base <that branch>`. The dry run prints a note when this checkout's `tasks.md` differs from the trunk's;
   - no other run holds `.speckit-deliver/<feature>/lock` (a second driver exits 2 and says so).
6. Starting the driver pushes branches and opens draft pull requests. The user's request to deliver the feature is the go-ahead for that, and for the workflows it asks you to run; if they asked only to plan or preview, stop after the dry run.
7. The workflows' agents run under this session's permission mode. If it is not one that lets them work unattended, tell the user that the agents' commands may ask for approval while they work.

### When the repository has no gates file

Without one, only the built-in checks gate a step: a clean tree, and every task ticked with its own commit or deferred with a reason. No build, lint or test command runs.

1. Read `${CLAUDE_SKILL_DIR}/references/gates.md`.
2. Find the commands the repository itself uses to check a change: its CI workflows, its task runner (`justfile`, `Makefile`, `package.json` scripts, `deno.json` tasks and the like), and what `CLAUDE.md`, `AGENTS.md` or the contributing guide say to run before a merge. Use those commands as they are written there; invent none.
3. Show the user a draft `gates.json` built from them, saying where each command came from and which checks you left out and why (slow, needs a secret, needs a person).
4. Ask whether to write it to `.specify/deliver/gates.json`, change it, or deliver with the built-in checks only. Write the file only on their yes. It takes effect from this checkout at once; committing it is the user's choice, and you may offer it as a pull request to the trunk.
5. If they choose the built-in checks only, go on, and say in your final report that no build or test command gated the phases.

## 2. Start the driver and the tracker

1. Start the driver command with `--agent session` and the user's options, with Bash in the background. You are woken when it exits. Never run two for one feature. Only when the user passes `--headless` (they want the run to go on without this session), use `--agent headless` instead: the driver then starts `claude -p` per step itself, there are no `workflow_request` lines, and the workflows are not visible here.
   A run takes hours, and a machine that sleeps loses them. If this session has a tool that asks the app to keep the machine awake, use it for the length of the run. Otherwise, unless the gates file has a `whileRunning` command that does it, tell the user to keep the machine awake.
2. Watch the log with Monitor, so each new line of `.speckit-deliver/<feature>/log.jsonl` wakes you (for example `tail -n0 -F` on it). Do not poll with sleeps.
3. Publish the tracker once the first log line exists: publish `.speckit-deliver/<feature>/artifact/index.html` with the artifact server's publish-from-files tool, as `index.html`, titled "<feature> delivery". Read its guide's `pages` topic first if you have not this session. Write the artifact's slug and version to `.speckit-deliver/<feature>/artifact.json`; on a later session, read them from there and republish to the same artifact rather than making a second one. When this session has no artifact tool, give the user the path of `.speckit-deliver/<feature>/tracker.html`, which reloads itself in a browser, and skip every "republish" below.

## 3. On each log event

The driver has already redrawn `artifact/index.html` before you wake. You never edit that page by hand: its content comes from `tasks.md` and the log alone.

- `workflow_request`: the driver is waiting for you; act at once, before republishing. Its `detail` is a request file, `requests/<id>.json`, holding `workflow`, `args`, `result` and `done`. Call the Workflow tool with `name` set to the request's `workflow` (`speckit:phase`) and `args` set to its `args` object as it is (a JSON object, not a string). The workflow runs in the background; go on handling the log. Several requests may be open at once (one per running phase): run each in its own Workflow call, and never two for one request.
- When a workflow you started for a request ends (its task notification), write what it returned, as JSON, to the request's `result` path with the Write tool, and only then create its `done` path (`touch`). If it failed or was stopped, write `{"error": "<why>"}` instead. The done file is what releases the driver, so never create it before the result, and never for a workflow still running. Do not read the worktree or fix anything yourself: the gate that follows decides.
- `step_start`, `agent_done`, `gate_pass`, `gate_fail`, `repair_start`, `merge_start`, `phase_fail`, `phase_pr`, `stop`, `run_end`: republish the artifact from the file (pass `slug` and the last `base_version`), and save the new version. Several events at once need one publish.
- `phase_pr`: tell the user the phase's pull request in one line.
- `phase_fail`: tell the user in one line which phase stopped and why. The run goes on with the phases already running, starts no new one, and stops when they have joined the stack.
- `stop` "stopped by SIGTERM" (or SIGINT): the driver is gone, so stop the workflows still running for its requests (TaskStop), and say so.
- `merge_start`: stay quiet; a `repair_start` "resolving merge conflicts with the stack" after it means the phase's branch conflicted with phases that joined before it.
- `note`: tell the user at once. At the start of a run, notes are what the gates file's `preflight` commands printed (a reason the run may be disturbed, such as a machine that may still sleep). A later note saying the machine slept or froze means whatever ran across it (a timing, a test that waits) is not verified: repeat it in your report.
- `gate_warn`: pass the warning on. "No new test fails before the implementation" means the tests-first step produced tests that already pass; say so, and do not treat it as a failure.
- Otherwise stay quiet. The user follows the tracker.

## 4. When the driver exits

**Picking a run up again.** After a new session, or when you are not sure every request was answered, look in `.speckit-deliver/<feature>/requests/` for `<id>.json` files with no `<id>.done` beside them (`.answered.json` files are finished). If the driver is still running (its process, or the lock held), each such request with no workflow of yours running for it gets one, as above. If the driver is not running, start it again (section 2); it writes its requests anew.

**Status 0.** Republish, then report: the stack's pull requests bottom to top, what each gate ran (a `gate_pass` line's `times` names each command with its seconds; a phase that changed no code may have run the cheaper gate the gates file's `notCode` names, and its gate output says so), and every deferred task with its reason (`state.json`, `.phases[].deferred`), each as something the user must do. Say what was not verified. Do not call the feature done while tasks are deferred.

**Status 1 (stopped).** Republish, then read the `stop` line (it names every phase that stopped, and the phases not started), each stopped step's `<step>.gate.txt` (`<step>.merged.gate.txt` for a gate after a merge, `<step>.merge.gate.txt` for the conflicts), and report each reason with the failing output's relevant lines. Then:

- If the cause is plain and small (a flaky timing check, a missing tool, a machine under load), say so and offer to rerun; a rerun resumes at the first open step. A phase whose tasks were all ticked when the run stopped is gated again before it joins the stack.
- If the gate failed twice on a real defect, do not fix it yourself and rerun silently. Describe the defect and ask whether to fix it in the phase's worktree (`.speckit-deliver/worktrees/<feature>-pNN`, on the phase's branch, with a `T0xx: ` commit) and resume, or to leave it.
- Never loosen the gates file, tick a task by hand, or add a "Deferred" note yourself to get a run through. Those are the owner's decisions.

**Status 2.** A usage or setup error; fix what the message names.

## Rules

- **Never merge a pull request**, and never mark as approved anything that waits for the owner. (The driver's own merges of the stack into a phase's branch are not merges of pull requests.) The stack is merged by the owner from the bottom up; GitHub retargets the layers above, which is why the driver uses a native stack and not hand-stacked branches (a hand-stacked pull request can merge into a stale base, and its commits never reach the trunk).
- **A task is deferred only with a reason written under it** in `tasks.md`, and every deferred task is repeated in your final report. A task that waits for a later phase says which.
- **The gate is the driver's, not an agent's.** When gates seem slow, read the `times` of the log's gate lines before suggesting a change. Report what the gate ran and what it did not: a check that is a task of the feature (a manual test, a measurement) is not a gate command.
- **Shared resources are the repository's to rule on.** Phases run side by side on one machine. When the user says something the phases share (a device, a database, a desktop session) is in use, hold the run rather than race it, and never count a timing taken under load.
- **Keep state where it survives**: the run's state is in `.speckit-deliver/`, never in a scratch folder, and the tracker is always rebuilt from `tasks.md` and the log.
- **Fixes after a push go through a workflow.** When a run's pull request fails CI or conflicts after the driver pushed it, read the failure and write it to a file in the state folder, starting with a line that says what failed and where. Then run `speckit:phase` with the `args` of that phase's last answered request (`requests/<id>.answered.json`) plus `repair` set to that file, so an agent fixes it in the phase's worktree with its own commit. Report what it changed, and ask before pushing the fix. Do not edit the branch yourself: you coordinate, and the fix is work like any task's.
- **Report honestly**: a workflow run's own summary (`<step>.workflow.json`, or `<step>.claude.json` in a headless run) is what an agent said; the gate result is what was checked. When they differ, the gate is right.
