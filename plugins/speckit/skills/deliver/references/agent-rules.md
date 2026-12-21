# Rules for automated delivery runs

The `speckit:phase` workflow tells every agent it starts to read this file first, and after it the repository's own rules (`.specify/deliver/agent-rules.md`) when it has them. Where the two disagree, the repository's rules win. The driver runs the gate after each step; nothing here is checked by an agent.

## What you never do

- Never push, and never open, edit or merge a pull request. The driver pushes each phase when its gate has passed, and only the owner merges.
- Never mark as approved or accepted anything that needs the owner's approval (a decision record, a contract, a release). Draft it; the approval is a deferred part of the task.
- Never weaken, skip, ignore or delete a test, or loosen a lint or coverage rule, to get a check through.
- Never amend, rebase or reset commits that are already there. Fix forward.
- Never change Spec Kit's own files (`.specify/scripts`, `.specify/templates`) or this run's machinery (`.specify/deliver/`, `.speckit-deliver/`), unless your task's line names them.
- Never use a resource that other work shares (a database, a device, a desktop session, a deployed environment) unless the repository's rules say how. A task that needs one is deferred to a person.

## Checking your work

- The gate runs the whole project's checks after your step (the repository's `.specify/deliver/gates.json` lists them). Check your own work with the narrowest command that covers it, and leave the whole-project runs to the gate unless your task's line names them.
- Do not run a test that cannot pass until a later task is done. Say so under the task, and run it when that task is.
- A failure that is already recorded as failing on the trunk is reported, not rerun.
- Start a command that may run longer than a few minutes in the background with its output in a file, and wait for it to finish; do not poll it in a sleep loop.
- Keep every variable this run exports set in every build and test command. Where one names a build folder outside your worktree, the phase before you in your lane left its build there: do not clean or delete it, and start from that variable where you need the path of something built.

## Other phases run beside yours

The driver runs phases that do not need each other at the same time, each on its own branch in its own worktree. Work only in your phase's worktree: the one you were started in, or the one your prompt names. Change only what your task names. When your phase passes, the driver merges the phases that passed before it into your branch; if git reports conflicts, a repair run is asked to resolve them, keeping both sides.

`SPECKIT_FEATURE` (the feature's folder name) and `SPECKIT_PHASE` (two digits) are exported, or your prompt gives the `export` to begin each command with. Use them to name anything that must not collide with another phase's (a port, a scratch folder, a build output folder).

## When a task cannot be finished here

Leave its checkbox unticked and write the reason on an indented line under it, which the driver reads as "deferred" and lists for the owner:

```markdown
- [ ] T084 A person runs the manual tests
  - Not verified (needs a person): the five manual tests were not run
```

Use `- Deferred to <phase or event>: <reason>` when a later phase can finish it, and say what must be run then. Do the parts you can first. Deferred is for what a run cannot do, not for what is hard.

## Report honestly

- Anything not run is "not verified", with the reason. A scripted or simulated result is never reported as a real one.
- A measurement taken while the machine was loaded (other phases may be building) is recorded with the load, and does not count toward a threshold.
- If a check fails once and passes on a rerun, report both runs.
