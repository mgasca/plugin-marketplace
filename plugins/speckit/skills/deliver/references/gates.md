# The gates file

`.specify/deliver/gates.json` in the user's repository holds the commands the driver runs after each step of a phase, in the phase's worktree, once the built-in checks have passed (a clean tree; every task of the step ticked with a commit whose subject starts with its id, or unticked with a `- Deferred: <reason>` note). `--gates <file>` names another file. The driver reads the file from the checkout it is started in, so it works before it is committed.

```json
{
  "env": { "CI": "1", "BUILD_DIR": "{worktrees}-target-{lane}" },
  "preflight": ["scripts/check-power.sh"],
  "whileRunning": ["caffeinate -w $SPECKIT_DRIVER_PID"],
  "redGate": "warn",
  "red": ["npm test"],
  "notCode": { "test": "git diff --quiet {trunk}...HEAD -- src package.json", "gate": "setup" },
  "gates": {
    "tests": ["npm run lint"],
    "setup": ["npm run lint"],
    "default": ["npm run lint", "npm run typecheck", "npm test"],
    "polish": ["npm run lint", "npm run typecheck", "npm test", "npm run test:e2e"]
  }
}
```

| Key | Meaning |
| --- | --- |
| `gates` | Commands per kind of step, each run with `bash -c`; the first that exits non-zero fails the gate, and its output goes to the repair run. Each command's seconds are written to the gate output and to the `times` of the log's `gate_pass` or `gate_fail` line. The kind is `tests` for the tests-first step of a phase with a "### Tests" section; otherwise the phase's kind: `setup`, `foundational`, `story`, `polish` or `other`. A kind without an entry uses `default`; with no `default` either, no command runs. |
| `red` | Commands run after a `tests` step that are expected to fail, because the implementation does not exist yet. They stop at the first that fails, so put the quickest first. |
| `redGate` | What happens when none of the `red` commands fails: `warn` (default) logs "no new test fails before the implementation", `require` fails the gate, `off` skips the `red` commands. |
| `notCode` | `{ "test": "<command>", "gate": "<kind>" }`. When `test` exits 0 in the phase's worktree (`{trunk}` is the trunk's ref), the phase changed nothing that counts as code, and the gate named by `gate` runs in place of the phase's own. Never on a `tests` step, and never on the gate after a merge, which runs everything. |
| `env` | Variables for every command and every agent of the run. `{feature}` is the feature's folder name, `{phase}` the phase's two-digit number, `{lane}` the phase's lane and `{worktrees}` the absolute base path of the phase worktrees. `SPECKIT_FEATURE` and `SPECKIT_PHASE` are always set. |
| `preflight` | Commands run once at the start of a run, in the repository's root. Each line one prints is logged as a `note`, which the skill passes to the user. A failing command stops nothing. |
| `whileRunning` | Commands started at the start of a run and stopped at its end, such as one that keeps the machine awake. `SPECKIT_DRIVER_PID` is the driver's process, so a command can end by itself if the driver is killed. |

## Lanes and warm build folders

A phase holds a lane, a number from 0 to `--jobs` less 1, from its start until it has joined the stack; a lane runs one phase at a time. Each phase has its own worktree, so a build that writes inside the checkout starts cold in every phase. Pointing the build's output at `{worktrees}-target-{lane}` (through whatever variable the toolchain reads, such as `CARGO_TARGET_DIR`) gives the phases of a lane one folder: a phase starts with what the last phase of its lane built. The folders are in `.speckit-deliver/worktrees/` by default and stay after the run. Say in the repository's `agent-rules.md` that agents must keep the variable set and must not clean the folder.

## Choosing the commands

- Use the commands the repository already uses to check a change (its CI, its task runner), as written there.
- The `tests` gate runs before the implementation exists: keep it to checks that pass on new, failing tests (formatting, lint). Put the test commands in `red`.
- `setup` often cannot build or test yet; give it the checks that can pass on a scaffold.
- Keep every command non-interactive and safe to run in several worktrees at once: phases run side by side. Use `env` with `{feature}`, `{phase}` and `{lane}` to keep build folders, ports and the like apart.
- Use `notCode` when the full gate is slow and some phases change only documents; take its test from how the repository's CI decides whether to build.
- The agents read the gates file's commands as the gate's, and check their own work with narrower ones, so the whole-project runs belong here.
- Leave out what needs a person, a secret or a shared device. Those belong in tasks, which an agent defers with a reason.
