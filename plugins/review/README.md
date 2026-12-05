# review

Claude Code plugin for reviews: code before merge, the delivery pipeline's speed, and technical documents.

## Install

```shell
/plugin install review --marketplace <owner>/<repo>
```

## Contents

| Kind | Name | Purpose |
| --- | --- | --- |
| Skill | `review:code` | Review of a branch by a chosen set of reviewer agents, with three skeptics per finding |
| Skill | `review:delivery-performance-review` | Where CI and delivery time goes, from measured history; reports, then files issues on request |
| Skill | `review:tech-doc` | Clear, simple and combined drafts of a runbook or guide, published as a review PR |
| Workflow | `review:code` | Runs the selected reviewers in parallel, then the skeptics (used by `review:code`) |
| Agent | `review:correctness-reviewer` | Code review, default: bugs, edge cases, broken contracts |
| Agent | `review:performance-reviewer` | Code review, default: performance regressions |
| Agent | `review:security-reviewer` | Code review, default: security and privacy defects |
| Agent | `review:test-reviewer` | Code review, default: whether the change is proven by tests |
| Agent | `review:simplicity-reviewer` | Code review, default: complexity the change does not need |
| Agent | `review:compatibility-reviewer` | Code review, opt-in: breaking changes to APIs, schemas, migrations, config |
| Agent | `review:decision-reviewer` | Code review, opt-in: fit with decision records and conventions |
| Agent | `review:accessibility-reviewer` | Code review, opt-in: WCAG 2.2 AA in UI changes |
| Agent | `review:docs-drift-reviewer` | Code review, opt-in: documentation the change leaves stale |
| Agent | `review:arch-drift-reviewer` | Code review, opt-in: drift from architecture as code |
| Agent | `review:skeptic` | Tries to refute one finding through one lens |
| Agent | `review:delivery-performance-reviewer` | Static pass over CI workflows, recipes and test configuration |

## Choosing reviewers

`review:code` runs `correctness`, `performance`, `security`, `test` and `simplicity` unless asked otherwise. Say "also check accessibility", "only security" or "skip performance", and the skill passes `add`, `reviewers` or `remove` to the workflow. A repository's own reviewer agent (`my-plugin:api-reviewer`) can be added by its full name, provided it returns the same findings shape.

## Requirements

- [Deno](https://deno.com) 2 for the bundled `ci-timings` harness.
- `git`, and `gh` signed in, for CI sampling, PRs and issues.
- Optional: a `simple-english` skill; `review:tech-doc` carries its main rules inline when it is missing.

## Repository conventions

The skills work in any git repository hosted on GitHub and assume these defaults. A repository's own conventions win.

| What | Default | Notes |
| --- | --- | --- |
| Base for branch reviews | `origin/main` | Name another base, or a commit range to review only those commits (`review:code` args `base` / `range`) |
| Agent guidance | `AGENTS.md` / `CLAUDE.md` | The reviewers read the guidance nearest each changed path, including its test commands |
| Security design | decision records on auth, ownership, secrets, hosting | `security-reviewer` judges against them, and says when none exist |
| Decision records | `docs/decisions/`, `docs/adr/` and similar | `decision-reviewer` judges against them, and stops when none exist |
| Architecture as code | Structurizr, C4-PlantUML, PlantUML, Mermaid, D2, LikeC4, `*.architecture.json`, Backstage catalogues, dependency-cruiser, ArchUnit, import-linter | `arch-drift-reviewer` stops when none exist |
| Main CI workflow | `.github/workflows/ci.yml` | `ci-timings --workflow` names another |
| Benchmark records | `docs/benchmarks/` when present | Otherwise a record is a section in the PR or issue |
| Doc-review branches | `doc-review-<slug>` in a `../wt-<slug>` worktree | Written by `review:tech-doc` |

If the repository wraps `ci-timings` in its own task recipe, the skills use that instead.

## Development

```shell
(cd skills/delivery-performance-review && deno task test)
(cd tests && deno task test)          # code workflow, stubbed hooks
claude plugin eval .                  # evals/ (delivery-performance-review and tech-doc cases)
```
