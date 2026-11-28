# architecture

Claude Code plugin for architecture work: decision records and architecture narratives.

## Install

```shell
/plugin install architecture --marketplace <owner>/<repo>
```

## Contents

| Kind | Name | Purpose |
| --- | --- | --- |
| Skill | `architecture:adr-draft` | Draft an ADR and validate it with the bundled `check-adr` tool |
| Skill | `architecture:adr-sweep` | Read-only sweep of the ADRs for stale or drifting records |
| Skill | `architecture:narrative-builder` | Interview the user and build a three-act Architecture Narrative |
| Workflow | `architecture:adr-sweep-judge` | Judges the sweep delta; two skeptics verify each finding (used by `adr-sweep`) |
| Workflow | `architecture:narrative-panel` | Runs the expert panel (used by `narrative-builder`) |
| Agent | `architecture:sweep-judge` | Judges one ADR in the sweep |
| Agent | `architecture:sweep-skeptic` | Tries to refute one sweep finding |
| Agent | `architecture:narrative-expert` | One expert on the narrative panel |

## Requirements

- [Deno](https://deno.com) 2 for the `check-adr` validator and the narrative stitcher.
- `git`, and `gh` signed in, for the PR and sweep steps.

## Repository conventions

The skills work in any git repository and assume these defaults. A repository's own conventions win.

| What | Default | Notes |
| --- | --- | --- |
| Decision records | `docs/decisions/NNNN-title.md` (MADR) | `adr-draft` offers to bootstrap the folder, template and `0000` record when missing; `--dir` names another folder |
| Architecture model | the single `docs/architecture/*.architecture.json` | Optional; its `metadata.adrs` is checked against the records |
| Story cards | `docs/stories/*.md` with an `adrs:` list | Optional |
| Sweep reports | `docs/sweeps/adr/<stamp>.md` | Written by `adr-sweep` |
| Narratives | `docs/narratives/<subject>/` parts → `docs/narratives/<subject>-narrative.md` | Written by `narrative-builder` |
| Default branch | `origin/HEAD`, else `origin/main` | |

If the repository wraps the validator or stitcher in its own task recipe, the skills use that instead.

## Development

```shell
(cd skills/adr-draft && deno task test)
(cd skills/narrative-builder && deno task test)
(cd tests && deno task test)          # narrative-panel workflow, stubbed hooks
claude plugin eval .                  # evals/ (narrative-builder cases)
```
