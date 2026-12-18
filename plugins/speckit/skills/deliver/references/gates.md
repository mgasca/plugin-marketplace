# The gates file

`.specify/deliver/gates.json` in the user's repository holds the commands the driver runs after each step of a phase, in the phase's worktree, once the built-in checks have passed (a clean tree; every task of the step ticked with a commit whose subject starts with its id, or unticked with a `- Deferred: <reason>` note). `--gates <file>` names another file. The driver reads the file from the checkout it is started in, so it works before it is committed.

```json
{
  "env": { "CI": "1", "BUILD_DIR": "out/{feature}-p{phase}" },
  "redGate": "warn",
  "red": ["npm test"],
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
| `gates` | Commands per kind of step, each run with `bash -c`; the first that exits non-zero fails the gate, and its output goes to the repair run. The kind is `tests` for the tests-first step of a phase with a "### Tests" section; otherwise the phase's kind: `setup`, `foundational`, `story`, `polish` or `other`. A kind without an entry uses `default`; with no `default` either, no command runs. |
| `red` | Commands run after a `tests` step that are expected to fail, because the implementation does not exist yet. |
| `redGate` | What happens when none of the `red` commands fails: `warn` (default) logs "no new test fails before the implementation", `require` fails the gate, `off` skips the `red` commands. |
| `env` | Variables for every command and every agent of the run. `{feature}` is the feature's folder name and `{phase}` the phase's two-digit number. `SPECKIT_FEATURE` and `SPECKIT_PHASE` are always set. |

## Choosing the commands

- Use the commands the repository already uses to check a change (its CI, its task runner), as written there.
- The `tests` gate runs before the implementation exists: keep it to checks that pass on new, failing tests (formatting, lint). Put the test commands in `red`.
- `setup` often cannot build or test yet; give it the checks that can pass on a scaffold.
- Keep every command non-interactive and safe to run in several worktrees at once: phases run side by side. Use `env` with `{feature}` and `{phase}` to keep build folders, ports and the like apart.
- Leave out what needs a person, a secret or a shared device. Those belong in tasks, which an agent defers with a reason.
