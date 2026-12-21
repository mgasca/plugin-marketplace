# speckit

Claude Code plugin for delivering [Spec Kit](https://github.com/github/spec-kit) features: a whole `tasks.md`, phase by phase.

## Install

```shell
/plugin install speckit --marketplace <owner>/<repo>
```

## Contents

| Kind | Name | Purpose |
| --- | --- | --- |
| Skill | `speckit:deliver` | Coordinates the delivery of one feature: starts the driver, runs the workflow it asks for, keeps the tracker artifact current, reports |
| Workflow | `speckit:phase` | One step of a phase: `[P]` tasks in parallel, the rest in order, one commit per task; or a repair after a failed gate (used by `speckit:deliver`) |

Invoke the skill as `/speckit:deliver specs/<feature>` (add `--dry-run` to see the plan only). Claude Code only: it needs the Workflow tool.

## How a delivery runs

1. The driver (`skills/deliver/scripts/run/driver.ts`) reads the `## Phase N:` sections of the feature's `tasks.md`. A phase starts once the phases it needs have passed; up to `--jobs` (default 2) run at once, each on its own branch in its own worktree.
2. For each step of a phase (a phase with a "### Tests" section runs tests first, then implementation), the session runs `speckit:phase` in the phase's worktree.
3. The driver gates the step with plain code: a clean tree, every task ticked with a commit that starts with its id or deferred with a reason, then the repository's gate commands, each timed in the log. A phase that changed no code can run a cheaper gate. A failed gate gets one repair run.
4. A phase that passes joins the stack. Phases that joined before it (or the trunk, once the owner has merged them) are merged into its branch, the gate runs again, its commits are replayed so the branch is linear, and it is pushed as the next draft pull request of a native GitHub stack.
5. Every event redraws a tracker page: the phases as a dependency graph coloured by status, each phase's branch and pull request, the tasks left for a person, and the log. The skill publishes it as an artifact.

The driver never merges a pull request, and a run can be started again: ticked and deferred tasks are skipped, and a phase that was finished but had not joined is gated again first.

The gates file can also give the phases of a lane one warm build folder, run commands beside the driver (to keep the machine awake), and print notes at the start of a run. The driver logs a note when the machine slept during a run.

### What runs at the same time

A phase needs what a `**Needs**:` line under its heading names (`**Needs**: Phase 3`, `**Needs**: US1, US2`, `**Needs**: Foundational`, `**Needs**: none`). Without the line it needs the phase before it, so a plain Spec Kit `tasks.md` runs one phase at a time. `--independent-stories` applies Spec Kit's own model instead: every story needs Foundational only, and Polish needs every story.

## What a repository provides

| File | Purpose |
| --- | --- |
| `specs/<feature>/tasks.md` on the trunk | The plan, from Spec Kit's tasks command |
| `.specify/deliver/gates.json` (optional) | The gate commands per kind of phase: see [`skills/deliver/references/gates.md`](skills/deliver/references/gates.md). Without it only the built-in checks gate a step; the skill offers to draft one from the repository's CI and task runner |
| `.specify/deliver/agent-rules.md` (optional) | The repository's rules for the run's agents, read after the plugin's own [`agent-rules.md`](skills/deliver/references/agent-rules.md) |

A run keeps its state and worktrees in `.speckit-deliver/`, which ignores itself: the repository's `.gitignore` needs no entry.

## Requirements

- [Deno](https://deno.com) 2 for the bundled driver; `bash` and `git`.
- `gh` signed in and the [`gh stack`](https://github.com/github/gh-stack) extension, unless the run uses `--no-push`.
- Linux or macOS. On Linux the driver stops everything it started when it is interrupted; elsewhere (no `setsid`) only the commands it started directly.

## Development

```shell
cd plugins/speckit/skills/deliver && deno task test   # task parser, scheduling, tracker page; the driver end to end with stand-ins for claude and gh
cd plugins/speckit/tests && deno task test            # the speckit:phase workflow with stubbed Workflow hooks
```

The end-to-end driver tests (`skills/deliver/tests/driver/run.sh`) need `jq` and `flock`.
