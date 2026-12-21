# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

A Claude Code plugin marketplace. `.claude-plugin/marketplace.json` is the catalog; each plugin lives in `plugins/<name>/` with its own `.claude-plugin/plugin.json`. A new plugin must be registered in the catalog, and the `version` in `plugin.json` and its catalog entry should stay in sync. Validate the marketplace with:

```shell
claude plugin validate .
```

The plugins are `plugins/architecture` (ADRs and architecture narratives), `plugins/review` (pre-merge code review, delivery-pipeline performance review, technical document review) and `plugins/speckit` (delivery of a Spec Kit feature's tasks.md).

## Commands (architecture plugin)

Each Deno project (`skills/adr-draft`, `skills/narrative-builder`, `tests`) has its own `deno.json` with a frozen lockfile; run commands from that folder. Deno 2 is required.

```shell
cd plugins/architecture/skills/adr-draft && deno task test
cd plugins/architecture/skills/narrative-builder && deno task test
cd plugins/architecture/tests && deno task test      # narrative-panel workflow with stubbed Workflow hooks
cd plugins/architecture && claude plugin eval .      # evals/ (narrative-builder behaviour cases)
```

## Commands (review plugin)

```shell
cd plugins/review/skills/delivery-performance-review && deno task test   # bundled ci-timings harness
cd plugins/review/tests && deno task test     # code workflow (reviewer selection, cap) with stubbed Workflow hooks
cd plugins/review && claude plugin eval .      # evals/ (delivery-performance-review and tech-doc cases)
```

The `review` plugin follows the same structure as `architecture` below: skills reference bundled files via `${CLAUDE_SKILL_DIR}` / `${CLAUDE_PLUGIN_ROOT}`, agents are namespaced (`review:skeptic`), and the `review:code` workflow is started from the skill of the same name, which also defines the by-hand path. Its reviewer set is data: the `KNOWN` and `DEFAULTS` lists in `workflows/code.js`, the reviewer table in `skills/code/SKILL.md`, the skeptic's per-reviewer *matters* table in `agents/skeptic.md` and the README must change together when a reviewer is added. `ci-timings` is a sampling-only cut of a larger harness (no baseline, trend or issue modes). Each Deno project's `test` task is discovered by `.github/scripts/find-test-suites.sh` for CI.

## Commands (speckit plugin)

```shell
cd plugins/speckit/skills/deliver && deno task test   # lib_test.ts (parser, scheduling, tracker page) and driver_test.ts, which runs tests/driver/run.sh
cd plugins/speckit/tests && deno task test            # phase workflow with stubbed Workflow hooks
```

`speckit:deliver` starts `skills/deliver/scripts/run/driver.ts` in the user's repository; the driver's decisions are pure code in `lib.ts`, and `driver.ts` holds the processes, files and git. The driver and the `speckit:phase` workflow share a contract that must change together: the request and args the driver writes (`workflow`, `featureDir`, `step`, `groups`, `rules`, `repair`, `worktree`, `env`), the workflow's header comment and return value, `workflowSummary` in `lib.ts`, and section 3 of the skill. `tests/driver/run.sh` drives real git repositories in a temp folder with stand-ins for `claude` and `gh` (it needs `jq` and `flock`); its `claude` stand-in reads the JSON the headless prompt ends with. Per-repository inputs are `.specify/deliver/gates.json` (its keys are documented in `skills/deliver/references/gates.md`, which must change with the driver) and `.specify/deliver/agent-rules.md`; nothing in the plugin may name a particular repository's commands.

From a skill folder, also: `deno fmt --check`, `deno lint`, `deno check scripts/**/*.ts tests/*_test.ts`. A single test: `deno test --no-prompt --allow-read --allow-write tests/stitch_test.ts` (copy the permission flags from that folder's `test` task; `adr-draft` also needs `--allow-run --allow-env`), optionally with `--filter "<name>"`. `fixtures/` folders are excluded from fmt/lint/test.

## Architecture plugin structure

- **Skills** (`skills/*/SKILL.md`) are the entry points: `adr-draft`, `adr-sweep`, `narrative-builder`. They are written to work in *any* user repository, so they reference bundled files via `${CLAUDE_SKILL_DIR}` / `${CLAUDE_PLUGIN_ROOT}` and invoke the Deno scripts with `deno run --config <skill>/deno.json ...` from the user's repo root. A repository's own conventions or wrapper recipes override the defaults listed in `plugins/architecture/README.md`.
- **Bundled scripts**: `adr-draft/scripts/check-adr/` (ADR validator; rules live in `adr-validator.ts`, CLI in `check-adr.ts`) and `narrative-builder/scripts/stitch/` (concatenates narrative parts into the published file). `adr-sweep` reuses `adr-draft`'s `check-adr`.
- **Workflows** (`workflows/*.js`) are Workflow-tool scripts started as `architecture:<name>`, invoked from skills (invoking the skill is the opt-in). `adr-sweep-judge` fans out `sweep-judge` agents then two `sweep-skeptic` agents per finding; `narrative-panel` runs `narrative-expert` agents in parallel plus one rebuttal round. Each skill defines a by-hand/fallback path when the Workflow tool is unavailable. Workflows never write files or post.
- **Agents** (`agents/*.md`) are the subagent types the workflows use; the sweep agents are strictly read-only and read at a given `origin/main` SHA, not the working tree.
- **Tests vs evals**: `tests/narrative-panel/` executes `workflows/narrative-panel.js` by stripping `export` from `meta` and wrapping the body in an `AsyncFunction` with stubbed `agent`/`phase`/`log` hooks — keep the workflow script compatible with that (top-level body, only those hooks). `evals/<case>/` are model-graded behaviour cases: `case.yaml` (expected outcome), `prompt.md`, `place-files.sh` (copies `files/` into the sandbox) and `graders/*.md`.
- Expert briefs for the panel live in `skills/narrative-builder/references/experts/`; narrative part templates in `references/templates/`. Changes to a skill's rules usually need matching updates to its references, the workflow argument contract (documented in the workflow's header comment), tests and evals.
