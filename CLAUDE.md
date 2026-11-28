# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

A Claude Code plugin marketplace. `.claude-plugin/marketplace.json` is the catalog; each plugin lives in `plugins/<name>/` with its own `.claude-plugin/plugin.json`. A new plugin must be registered in the catalog, and the `version` in `plugin.json` and its catalog entry should stay in sync. Validate the marketplace with:

```shell
claude plugin validate .
```

Currently the only plugin is `plugins/architecture` (ADRs and architecture narratives).

## Commands (architecture plugin)

Each Deno project (`skills/adr-draft`, `skills/narrative-builder`, `tests`) has its own `deno.json` with a frozen lockfile; run commands from that folder. Deno 2 is required.

```shell
cd plugins/architecture/skills/adr-draft && deno task test
cd plugins/architecture/skills/narrative-builder && deno task test
cd plugins/architecture/tests && deno task test      # narrative-panel workflow with stubbed Workflow hooks
cd plugins/architecture && claude plugin eval .      # evals/ (narrative-builder behaviour cases)
```

From a skill folder, also: `deno fmt --check`, `deno lint`, `deno check scripts/**/*.ts tests/*_test.ts`. A single test: `deno test --no-prompt --allow-read --allow-write tests/stitch_test.ts` (copy the permission flags from that folder's `test` task; `adr-draft` also needs `--allow-run --allow-env`), optionally with `--filter "<name>"`. `fixtures/` folders are excluded from fmt/lint/test.

## Architecture plugin structure

- **Skills** (`skills/*/SKILL.md`) are the entry points: `adr-draft`, `adr-sweep`, `narrative-builder`. They are written to work in *any* user repository, so they reference bundled files via `${CLAUDE_SKILL_DIR}` / `${CLAUDE_PLUGIN_ROOT}` and invoke the Deno scripts with `deno run --config <skill>/deno.json ...` from the user's repo root. A repository's own conventions or wrapper recipes override the defaults listed in `plugins/architecture/README.md`.
- **Bundled scripts**: `adr-draft/scripts/check-adr/` (ADR validator; rules live in `adr-validator.ts`, CLI in `check-adr.ts`) and `narrative-builder/scripts/stitch/` (concatenates narrative parts into the published file). `adr-sweep` reuses `adr-draft`'s `check-adr`.
- **Workflows** (`workflows/*.js`) are Workflow-tool scripts started as `architecture:<name>`, invoked from skills (invoking the skill is the opt-in). `adr-sweep-judge` fans out `sweep-judge` agents then two `sweep-skeptic` agents per finding; `narrative-panel` runs `narrative-expert` agents in parallel plus one rebuttal round. Each skill defines a by-hand/fallback path when the Workflow tool is unavailable. Workflows never write files or post.
- **Agents** (`agents/*.md`) are the subagent types the workflows use; the sweep agents are strictly read-only and read at a given `origin/main` SHA, not the working tree.
- **Tests vs evals**: `tests/narrative-panel/` executes `workflows/narrative-panel.js` by stripping `export` from `meta` and wrapping the body in an `AsyncFunction` with stubbed `agent`/`phase`/`log` hooks — keep the workflow script compatible with that (top-level body, only those hooks). `evals/<case>/` are model-graded behaviour cases: `case.yaml` (expected outcome), `prompt.md`, `place-files.sh` (copies `files/` into the sandbox) and `graders/*.md`.
- Expert briefs for the panel live in `skills/narrative-builder/references/experts/`; narrative part templates in `references/templates/`. Changes to a skill's rules usually need matching updates to its references, the workflow argument contract (documented in the workflow's header comment), tests and evals.
