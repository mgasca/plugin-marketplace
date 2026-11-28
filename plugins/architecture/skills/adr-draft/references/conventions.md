# ADR conventions

The conventions this skill and its validator assume. A repository's own `docs/decisions/README.md` and `0000-*.md` record win over this page; use it when the repository has none, and as the content of the `0000` record when bootstrapping one.

## Format

- Records are [MADR 4.0](https://adr.github.io/madr/) Markdown files named `NNNN-lowercase-kebab-title.md` in `docs/decisions/`, numbered contiguously from `0000`. `adr-template.md` and `README.md` may sit beside them.
- The "A" means **any**: product, process and tooling decisions qualify, not only architecture.
- Every record lists **Decision Drivers** with short ids (`D1`, `D2`, …), written `* **Dn Short name**: what matters and why`.
- Every considered option has **pros and cons**, each stated in terms of a driver: `* Good|Bad|Neutral, because **Dn Name**: argument`.
- The Decision Outcome contains a **rating table**: drivers as rows, options as columns, the chosen option first, in bold and marked `(chosen)`.
- Star scale: `★★★` fully meets · `★★☆` mostly meets · `★☆☆` partially meets · `☆☆☆` does not meet. Ratings are relative to the other options considered, not absolute.
- Cross-references to other records are relative links: `[ADR-0014](0014-some-title.md)`.

## Status

- `proposed` while the decision is under review; `accepted` as soon as the owner approves it, set in the same PR before it merges; `rejected` if it is turned down; `superseded by [ADR-NNNN](NNNN-….md)` when a newer record replaces it.
- Status records whether a decision was **taken**, not whether it was **delivered**. Never wait for the implementation before accepting; track delivery in issues and PRs.

## Changing a decision

- **Reopening:** before re-rating an accepted record, ask whether its drivers and their weights changed, not only the facts.
- **Superseding:** a changed chosen option is a new record that names the old one in its Context or More Information. The old record's status becomes `superseded by …`; its substance is not edited.
- **Amending:** a change that leaves the chosen option intact is a dated `### Amendment, YYYY-MM-DD: …` section with a matching `* **Amendment, YYYY-MM-DD:** …` bullet in More Information. A bullet alone is valid when the text was corrected in place.

## Optional companions

The validator checks these only when they exist:

- **Architecture model**: a single `docs/architecture/*.architecture.json` file (FINOS CALM or similar) whose `metadata.adrs` array lists each record with `id`, `title` (equal to the H1), `status` and file. Nodes, flows and controls may cite records as `ADR-NNNN`.
- **Story cards**: `docs/stories/*.md` with front matter `status` and an `adrs:` list. A `planned` card must not cite a superseded record.
