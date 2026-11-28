---
name: adr-draft
description: Draft a new Any Decision Record (ADR, any significant decision, not only architecture) in docs/decisions for review, following MADR conventions (decision drivers, driver × option star-rating table, driver-tagged pros/cons for every option), validate it, and open a review PR. Use when the user asks to draft, propose, write or record an ADR or architecture/tooling decision, asks "what do you recommend for X? write it up", or wants to split, revise or supersede an existing ADR.
---

# ADR draft

Write a **proposed** ADR that a reviewer can approve with confidence. The rating table shows at a glance *why* the chosen option won. The pros and cons give the detail.

## Terms

- **ADR** (Any Decision Record): a short Markdown file in `docs/decisions` that records one significant decision, the options considered and the reasons for the choice. The "A" means *any*: product, process and tooling decisions qualify, not only architecture.
- **MADR**: the Markdown ADR format this skill writes. Step 6 lists its sections; [references/conventions.md](references/conventions.md) has the conventions.
- **Decision driver**: a criterion that you judge the options against. Drivers are numbered `D1`, `D2`, and so on.
- **Validator**: the bundled script `check-adr.ts` (see "Bundled tooling"). It checks the ADR format. It does not judge whether the ratings are fair. Run it from the repository root as:

  ```sh
  deno run --config ${CLAUDE_SKILL_DIR}/deno.json --frozen --no-prompt --allow-read --allow-write --allow-run=git ${CLAUDE_SKILL_DIR}/scripts/check-adr/check-adr.ts [OPTIONS]
  ```

  Below, `check-adr [OPTIONS]` means that command. If the repository wraps it in its own task (a `just`, `make` or npm recipe), use that instead.
- **Superseded**: an old ADR that a newer ADR replaces.
- **Revisit trigger**: an event that should reopen a deferred decision.
- **Review PR**: the GitHub pull request that holds the draft until the user approves it.
- **Deno script**: a TypeScript entry point run with the skill's own `deno.json` and frozen `deno.lock`.

## Before you start

- A clone of the repo with a clean working tree, so you can create a branch in step 9.
- Deno 2 (matching the repository's runtime pin, if it has one), `git`, and `gh` (the GitHub CLI) signed in to the repo's GitHub account.
- A clear request from the user: which decision to record, or which ADR to split, revise or supersede.
- Run all commands from the repo root.

## Sources of truth

The repo holds the sources of truth. Read them at the start of every run. They win over anything restated here:

- `docs/decisions/0000-*.md`: the record that chose the format, with its conventions and star scale
- `docs/decisions/adr-template.md`: the skeleton to copy
- `docs/decisions/README.md`: the conventions page, if there is one

Records live in `docs/decisions/` by default. If the repository keeps them elsewhere, use that folder throughout and pass it to the validator with `--dir PATH`.

**No decision log yet?** If the repository has no records folder, ask the user whether to start one. On agreement, create `docs/decisions/`, copy [references/adr-template.md](references/adr-template.md) into it, and make the first record `0000-use-markdown-any-decision-records.md`, which adopts [references/conventions.md](references/conventions.md). Where the repository lacks only the template or the conventions page, use the bundled copies without adding them.

## Workflow

### 1. Ground yourself

- Read the three files above.
- Run `grep -ril <topic> docs/decisions` to find related ADRs, and read them. A new ADR must not silently contradict an accepted ADR. If it changes an earlier decision, it **supersedes** that decision (see "After review").
- Read the code and configuration that the decision touches, so the context and implementation notes are accurate.
- Get the next number with `check-adr --next-number`.

  Success: the command prints the next free number, for example `0042`. The first run downloads pinned dependencies; later runs use Deno's cache. If it fails, check `deno --version` (Deno 2 is required).

### 2. Scope: one decision per ADR

If the request covers several linked decisions, propose separate ADRs that link to each other. For example, "data store" becomes three records: engine, data access and provisioning. If older ADRs in the repository hold several tables, do not copy their shape.

### 3. Decision drivers

Derive the drivers from the user's requirements and from the project context below. Number them `D1…Dn`. Write each as `* **Dn Short name**: what matters and why`. Aim for 4–7.

**If a driver is uncertain, or the answer would change the ratings, ask before you write.** Use the AskUserQuestion tool with up to 4 questions. Give each question concrete options and mark one as recommended. Do not invent preferences about budget, team skills, hosting, platforms or risk tolerance.

Project context is not restated here to avoid staleness. Build it at run time:

- Read the repository's agent and contributor guidance (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, the README) for standing constraints, such as platform, tooling, architecture, cost and security choices.
- From `ls docs/decisions` and the front matter, read every ADR with status `accepted` that touches the topic. Skip `proposed`, `rejected` and `superseded` ones, and follow a `superseded by` link to the current ADR.
- Treat what you find as a constraint or a driver. Do not invent constraints from memory.

### 4. Research and verify facts

Do not state versions, support windows, licences or limits from memory. Check them. Success: each command returns the current value for the package, tag or page.

| Fact | How |
| --- | --- |
| JSR version | Read the package's registry metadata at `https://jsr.io/@<scope>/<name>/meta.json` |
| Crate version | `cargo search <crate> --limit 1`, or `cargo info <crate>` |
| npm version and peer deps | `npm view <pkg> version peerDependencies` |
| PyPI version | `https://pypi.org/pypi/<pkg>/json` |
| NuGet version | `https://api.nuget.org/v3-flatcontainer/<id-lowercase>/index.json` |
| GitHub Action tags | `git ls-remote --tags --refs https://github.com/<owner>/<repo>.git` |
| Container image tags | `https://hub.docker.com/v2/repositories/library/<image>/tags?name=<filter>` |
| Support policy, licence | Vendor docs via WebSearch/WebFetch, quoting the source |

Record versions "at the time of writing" under More Information. **Do not quote prices** unless you verified them on the vendor's own page. Describe cost in relative terms instead, for example "paid, per-committer". Support windows are a common error (for example, .NET STS releases get 24 months, not 18). Always verify.

### 5. Options

- List realistic alternatives, usually 3–5. Include the status quo or "do nothing" when it is a real choice.
- If the user wants an option kept as a fallback, keep it in the table. Give it its own subsection in Decision Outcome that says when the team would use it and what keeps it viable.

### 6. Write the ADR

Copy the template (the repository's `adr-template.md`, else [references/adr-template.md](references/adr-template.md)) to `docs/decisions/NNNN-lowercase-kebab-title.md`, where `NNNN` is the number from step 1. Use the Write tool, not shell heredocs: unquoted heredocs mangle backticks and `$`.

**Front matter**

- `status: proposed`
- `date:` today's absolute date
- `decision-makers:` the user's handle and `Claude (AI assistant)`. Match existing ADRs.

**Sections, in this order** (the validator enforces the order)

1. `# Title`: names the problem and the solution.
2. `## Context and Problem Statement`: 2–4 sentences that end in the question being decided. Link related ADRs.
3. `## Decision Drivers`
4. `## Considered Options`: one bullet per option.
5. `## Decision Outcome`, containing:
   - `Chosen option: "…", because …`, justified with driver IDs.
   - The **rating table**, in exactly this shape:

     ```markdown
     | Driver | **Option A (chosen)** | Option B | Option C |
     | --- | :---: | :---: | :---: |
     | D1 Short name | ★★★ | ★★☆ | ☆☆☆ |
     ```

     Rules for the table:
     - Drivers are rows and options are columns.
     - The chosen option is the **first** option column, in bold, and its name ends with `(chosen)`.
     - Every driver appears in the table.
     - Use only these ratings: `★★★` (fully meets), `★★☆` (mostly), `★☆☆` (partially) and `☆☆☆` (does not meet).
     - Ratings are relative to the other options.
   - Optional implementation plan or conventions: concrete packages, files, build targets, CI changes and security measures. Use subheadings and short bullets, not dense paragraphs.
   - `### Consequences`: Good, Bad and Neutral bullets. State the costs of the chosen option honestly.
   - `### Confirmation`: concrete enforcement that someone can check (a CI job, test, analyzer or review rule).
6. `## Pros and Cons of the Options`: a `### <Option>` subsection for **every** considered option, in the same order as in Considered Options. Write every bullet as `* Good|Bad|Neutral, because **Dn Name**: argument`. Argue every driver at least once. Justify every star rating that is not obvious with a bullet.
7. `## More Information` (optional): related ADRs, versions checked, **open questions for the reviewer**, and when to revisit.

**Cross-references**

Write every `ADR-NNNN` mention as a relative Markdown link, for example `[ADR-0014](0014-postgresql-database-engine.md)`. Step 8 shows how `--fix-links` converts bare mentions.

**Revisit triggers**

If the decision defers something until an event happens (for example "adopt Aspire when a second backing service is added"), record the trigger in the ADR **and** wherever a future contributor will look. Possible places:

- the checklist in `.github/pull_request_template.md`, if there is one
- `README.md`
- a comment in the relevant config file (for example `compose.yaml`)

Say in the ADR where the trigger is recorded.

### 7. Indexes and the architecture model

Update whatever else lists the records, following the repository's existing pattern. Skip what the repository does not have:

- an index table in `docs/decisions/README.md`;
- an architecture model (a `docs/architecture/*.architecture.json` file with `metadata.adrs`): add an entry like its neighbours (id, title equal to the H1, status, file and any site URL). The validator fails when an entry differs from the ADR file.

### 8. Validate

```sh
check-adr --fix-links
```

`--fix-links` rewrites bare `ADR-NNNN` mentions into links in the ADR files, so check `git diff` afterwards.

The validator checks every ADR, plus these repo-level rules:

- contiguous numbering
- front matter
- section order
- driver format
- table shape, the chosen column and star values
- options matched one-to-one with pros/cons subsections
- driver-tagged bullets, and every driver rated and argued
- bare or broken links
- the `adr-sweep` checks that read only the branch, each error prefixed with its catalogue id: a `superseded by` link resolves and the newer record names the old one (M3); no number is used by two files (M6); every `### Amendment, YYYY-MM-DD: …` heading is dated and has its `* **Amendment, YYYY-MM-DD:**` bullet in More Information (M7)
- when the repository has an architecture model, its `metadata.adrs` entry matches each record and the model cites no missing or superseded record (M2; a superseded record whose entry has a `note` saying what still stands may be cited). The validator finds the model as the single `*.architecture.json` in `docs/architecture/`, beside the decisions folder; `--model PATH` names another
- when the repository has story cards (`docs/stories/`, or `--stories PATH`), no `planned` card lists a superseded record in `adrs:` (J6)

`--inventory` prints the `adr-sweep` inventory as JSON instead of validating: one entry per record with its number, file, title, date, status, superseded-by, amendments, first date on the remote default branch (`origin/HEAD`, else `origin/main`, when git has that ref; `--ref REF` names another), model entry and the paths, commands and versions its Decision Outcome cites.

Success: every ADR prints `OK` and the exit code is 0. On failure, it prints `FAIL` and the file name, then the rules that failed. Fix every failure and run it again. Do not hand off an ADR that fails.

The validator cannot judge whether the ratings are fair. Read the table again against the pros and cons yourself.

### 9. Deliver for review

Assume the default branch (`main` below) is protected: deliver through a PR and its required checks, and never push to it. Write the PR body to a file first (it is the `<file>` below).

```sh
git switch main && git pull --ff-only
git switch -c docs/adr-NNNN-short-slug
git add docs/decisions .github README.md   # whatever changed
git commit                                  # follow the repo's commit conventions
git push -u origin docs/adr-NNNN-short-slug
gh pr create --base main --title "ADR-NNNN (proposed): <title>" --body-file <file>
```

Success: `gh pr create` prints the URL of the new PR. If `git pull --ff-only` fails, your local `main` has diverged. Stop and ask the user.

The PR body has:

- a summary of the recommendation
- a table of the decisions (one row per ADR when there are several)
- the open questions for the reviewer
- a checklist

Do not merge the PR. The user decides when to merge.

If `gh pr edit` fails on an old `gh` (Projects-classic error), use `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -f title=… -F body=@file`.

Then tell the user, in plain language:

- the recommendation and its main reasons
- what you verified
- the open questions, numbered so the user can answer briefly
- the PR link

## After review

If the user asked for an issue-driven handover, or the repository has a handover skill or convention, that overrides this skill's question placement: for example, each open question goes in its own PR comment, and agreed answers go in the ADR. Explicit user authorization to merge overrides the default to leave merging to the user; required checks still apply. Otherwise, use this skill's normal workflow.

- **Answers change the ADR:** update the drafts on the same branch, run the validator again, and update the PR description with what changed. If the user asks for a split, `git rm` the combined file, renumber, and fix every link and any index or architecture model entry.
- **The user approves:** set `status: accepted` in the front matter **and** in any architecture model entry, in the same PR, *before* it merges. A record that merges still marked `proposed` is a common slip: avoid it. Taking a decision is separate from delivering it. Accept as soon as the user approves the decision. Never keep `proposed` until the implementation, build or rollout exists. The implementation issues and PRs track delivery, not the ADR status.
- **Superseding an ADR:** first ask whether the drivers and their weights changed, not only the facts ([references/conventions.md](references/conventions.md), "Changing a decision"). The new ADR explains what changed. The old one becomes `status: superseded by [ADR-NNNN](NNNN-….md)`, and any architecture model entry becomes `superseded`. Do not edit the substance of the old decision.
- **Implementation:** goes in a separate PR that links to the ADR. It does not change the ADR's status. An accepted ADR with no implementation yet is normal. If the implementation shows the decision was wrong, supersede it with a new ADR. Do not leave it `proposed`.

## Bundled tooling

The validator is TypeScript on Deno. The skill folder holds everything it needs:

```text
deno.json, deno.lock                   # strict types, lint/format/test settings, pinned dependencies
scripts/check-adr/check-adr.ts         # CLI entry point
scripts/check-adr/adr-validator.ts     # record/numbering/sweep rules and inventory
tests/check-adr_test.ts                # original rule cases and inventory checks
tests/cli_test.ts                      # copied skill and CLI behavior
tests/fixtures/valid/                  # minimal valid ADR set that the tests mutate
references/adr-template.md             # MADR skeleton, for repositories without one
references/conventions.md              # the conventions the validator assumes
```

- **Requirement:** Deno 2. The skill imports no repository tooling. Run it from inside the repository so it finds the root, or pass `--dir PATH`; `--model`, `--stories` and `--ref` override the optional defaults.
- **Changing a rule:** this skill is maintained in the `architecture` plugin, not in the repository that uses it. There, edit `adr-validator.ts`, add or adjust a case in the tests, and run `deno fmt --check`, `deno lint`, `deno check scripts/check-adr/*.ts tests/*_test.ts` and `deno task test` from the skill folder.
- **Package versions** in `deno.json` are exact and `deno.lock` is committed and frozen. Update pins explicitly with `deno install --frozen=false` and rerun the checks.
