import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  checkStep,
  deriveState,
  directNeeds,
  type Event,
  expandEnv,
  freeLane,
  levels,
  overlay,
  parseNeeds,
  parseTasks,
  planPhases,
  planSteps,
  readyPhases,
  renderGraph,
  renderHtml,
  resolveNeeds,
  resolvePhase,
  sleptSeconds,
  workflowSummary,
} from "../scripts/run/lib.ts";

const MD = `# Tasks: sample

## Format: \`[ID] [P?] [Story] Description\`

- [ ] T000 not in a phase, so ignored

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Make the folder
- [ ] T002 [P] Add the linter
- [ ] T003 [P] Add the formatter
- [ ] T004 Wire both into CI

## Phase 2: Foundational (Blocking Prerequisites)

- [ ] T005 The schema

## Phase 3: User Story 1 - Sign in (Priority: P1) 🎯 MVP

### Tests for User Story 1 ⚠️

- [ ] T006 [P] [US1] Test the form
- [ ] T007 [P] [US1] Test the session

### Implementation for User Story 1

- [ ] T008 [US1] The form
- [ ] T009 [US1] A person checks it with a screen reader
  - Not verified (needs a person): no screen reader here

## Phase 4: Polish & Cross-Cutting Concerns

- [X] T010 Docs
- [ ] T011 Measure it
  - Deferred to a quiet machine: the numbers do not count under load

## Dependencies & Execution Order

- [ ] T099 a list item under a later heading, ignored
`;

Deno.test("parseTasks reads phases, kinds, sections, [P] and deferred notes", () => {
  const p = parseTasks(MD);
  assertEquals(p.map((x) => [x.n, x.kind, x.story, x.tasks.length]), [
    [1, "setup", null, 4],
    [2, "foundational", null, 1],
    [3, "story", "US1", 4],
    [4, "polish", null, 2],
  ]);
  assertEquals(p[0].tasks.map((t) => [t.id, t.done, t.parallel]), [
    ["T001", true, false],
    ["T002", false, true],
    ["T003", false, true],
    ["T004", false, false],
  ]);
  assertEquals(p[2].tasks.map((t) => t.section), ["tests", "tests", "impl", "impl"]);
  assertEquals(p[2].tasks[0].text, "Test the form");
  assertEquals(p[2].tasks[3].deferred, "no screen reader here");
  assertEquals(p[3].tasks[1].deferred, "the numbers do not count under load");
  assertEquals(p[3].tasks[0].done, true);
});

Deno.test("a note under a ticked task does not defer it", () => {
  const p = parseTasks("## Phase 1: Setup\n- [x] T001 Done\n  - Deferred to later: part of it\n");
  assertEquals(p[0].tasks[0].deferred, null);
});

Deno.test("planSteps groups [P] runs, splits tests from implementation and skips closed work", () => {
  const steps = planSteps(parseTasks(MD));
  assertEquals(steps.map((s) => [s.id, s.groups, s.lastOfPhase]), [
    ["1-all", [["T002", "T003"], ["T004"]], true],
    ["2-all", [["T005"]], true],
    ["3-tests", [["T006", "T007"]], false],
    ["3-impl", [["T008"]], true],
  ]);
});

Deno.test("planSteps honours --from and --until by number, story or end", () => {
  const p = parseTasks(MD);
  assertEquals(planSteps(p, { until: "US1" }).map((s) => s.id), ["1-all", "2-all", "3-tests", "3-impl"]);
  assertEquals(planSteps(p, { from: "2", until: "2" }).map((s) => s.id), ["2-all"]);
  assertEquals(planSteps(p, { from: "US1", until: "end" }).map((s) => s.id), ["3-tests", "3-impl"]);
  assertEquals(resolvePhase(p, "Phase 4"), 4);
  assertThrows(() => resolvePhase(p, "US9"), Error, 'no phase "US9"');
});

Deno.test("a phase whose tests are all ticked runs only its implementation, as the last step", () => {
  const md = MD.replace("- [ ] T006", "- [x] T006").replace("- [ ] T007", "- [x] T007");
  const s = planSteps(parseTasks(md)).filter((x) => x.phase === 3);
  assertEquals(s.map((x) => [x.id, x.lastOfPhase]), [["3-impl", true]]);
});

Deno.test("checkStep wants a tick and a commit per task, or a deferred note", () => {
  const ticked = MD.replace("- [ ] T008", "- [x] T008");
  assertEquals(checkStep(ticked, ["T008", "T009"], ["T008: the form", "chore: tidy"]), {
    ok: true,
    problems: [],
    deferred: [{ id: "T009", reason: "no screen reader here" }],
  });
  const noCommit = checkStep(ticked, ["T008"], ["T0081: another task", "fix T008"]);
  assertEquals(noCommit.ok, false);
  assert(noCommit.problems[0].includes('no commit subject starts with "T008"'));
  const unticked = checkStep(MD, ["T008", "T777"], ["T008: the form"]);
  assertEquals(unticked.problems.map((x) => x.slice(0, 4)), ["T008", "T777"]);
});

Deno.test("workflowSummary reads what a session-run workflow returned", () => {
  assertEquals(
    workflowSummary({ passed: ["T001", "T002"], deferred: ["T003"], failed: [] }),
    "the workflow reports 2 done, 1 deferred, 0 failed",
  );
  assertEquals(workflowSummary({ error: "stopped by the user" }), "the workflow did not finish: stopped by the user");
  assertEquals(workflowSummary(null), "no result");
  assertEquals(workflowSummary("done"), "no result");
  assertEquals(workflowSummary({ summary: "all fine" }), "no result");
});

const ev = (event: Event["event"], more: Partial<Event> = {}): Event => ({
  ts: "2026-01-02T03:04:05Z",
  event,
  ...more,
});

Deno.test("deriveState reads ticks from tasks.md and the run from the log", () => {
  const s = deriveState("001-sample", MD, [
    ev("run_start"),
    ev("step_start", { phase: 1, step: "1-all", branch: "001-sample-p1-setup" }),
  ]);
  assertEquals(s.run, "running");
  assertEquals(s.phases.map((p) => p.status), ["running", "todo", "todo", "done"]);
  assertEquals([s.phases[0].done, s.phases[0].total, s.phases[0].branch], [1, 4, "001-sample-p1-setup"]);
  assertEquals(s.phases[3].deferred.length, 1);
});

Deno.test("deriveState shows a failed gate and a stop, and a pull request once opened", () => {
  const s = deriveState("001-sample", MD, [
    ev("run_start"),
    ev("step_start", { phase: 1, step: "1-all" }),
    ev("gate_fail", { phase: 1, step: "1-all", detail: "the tests failed" }),
    ev("repair_start", { phase: 1, step: "1-all" }),
    ev("gate_fail", { phase: 1, step: "1-all", detail: "the tests failed again" }),
    ev("phase_pr", { phase: 1, pr: 12, url: "https://example.test/pull/12" }),
    ev("stop", { phase: 1, detail: "phase 1: gate failed twice" }),
  ]);
  assertEquals(s.run, "stopped: phase 1: gate failed twice");
  assertEquals([s.phases[0].status, s.phases[0].note, s.phases[0].pr], ["failed", "the tests failed again", 12]);
});

Deno.test("a phase with every task ticked or deferred is done without a log", () => {
  const md = MD.replace("- [ ] T005", "- [x] T005");
  const s = deriveState("001-sample", md, []);
  assertEquals([s.run, s.phases[1].status, s.phases[3].status], ["not started", "done", "done"]);
});

Deno.test("a failed gate wins over the ticks, and a passed one restores them", () => {
  const md = MD.replace("- [ ] T005", "- [x] T005");
  const failed = [
    ev("run_start"),
    ev("step_start", { phase: 2, step: "2-all" }),
    ev("gate_fail", { phase: 2, detail: "x" }),
  ];
  assertEquals(deriveState("f", md, failed).phases[1].status, "failed");
  assertEquals(deriveState("f", md, [...failed, ev("gate_pass", { phase: 2 })]).phases[1].status, "done");
  const between = [ev("run_start"), ev("step_start", { phase: 3, step: "3-tests" }), ev("gate_pass", { phase: 3 })];
  assertEquals(deriveState("f", MD, between).phases[2].status, "running");
});

Deno.test("a finished phase whose push failed is done once a later run puts it on the stack", () => {
  const md = MD.replace("- [ ] T005", "- [x] T005");
  const s = deriveState("f", md, [
    ev("run_start"),
    ev("step_start", { phase: 2, step: "2-all" }),
    ev("gate_pass", { phase: 2 }),
    ev("phase_fail", { phase: 2, detail: "could not be pushed" }),
    ev("stop", { detail: "could not be pushed" }),
    ev("run_start"),
    ev("phase_pr", { phase: 2, pr: 7, url: "https://example.test/pull/7" }),
    ev("step_start", { phase: 3, step: "3-tests" }),
  ]);
  assertEquals([s.phases[1].status, s.phases[1].note, s.phases[1].pr], ["done", null, 7]);
});

Deno.test("a finished phase whose run was killed mid-step is done once a later run opens its pull request", () => {
  const md = MD.replace("- [ ] T005", "- [x] T005");
  const log = [
    ev("run_start"),
    ev("step_start", { phase: 2, step: "2-all" }),
    ev("stop", { detail: "stopped by SIGTERM" }),
    ev("run_start"),
    ev("phase_pr", { phase: 2, pr: 7, url: "https://example.test/pull/7" }),
  ];
  const s = deriveState("f", md, log);
  assertEquals([s.phases[1].status, s.phases[1].step, s.phases[1].pr], ["done", null, 7]);
  assertEquals(deriveState("f", md, [...log, ev("run_end")]).phases[1].status, "done");
  // With a task still open, the pull request alone does not complete the phase.
  assertEquals(deriveState("f", MD, log).phases[1].status, "running");
});

Deno.test("a phase left running by a run that ended is shown as stopped", () => {
  const s = deriveState("001-sample", MD, [ev("step_start", { phase: 2, step: "2-all" })]);
  assertEquals(s.phases[1].status, "failed");
});

Deno.test("renderHtml is one escaped document, and only the local copy reloads itself", () => {
  const s = deriveState("001-<sample>", MD, [
    ev("run_start"),
    ev("step_start", { phase: 3, step: "3-tests", detail: "<b>" }),
  ]);
  const page = renderHtml(s);
  assert(page.startsWith("<!DOCTYPE html>"));
  assert(page.includes("001-&lt;sample&gt; delivery"));
  assert(!page.includes("<b>:") && page.includes("&lt;b&gt;"));
  assert(page.includes("Running US1 (tests first)."));
  assert(page.includes("writing tests, 0 of 4"));
  assert(!page.includes("http-equiv"));
  assert(renderHtml(s, { refresh: 15 }).includes('http-equiv="refresh" content="15"'));
  assert(!/src=|@import|url\(http/.test(page), "loads nothing from outside");
});

// ---- what phases need, and which may run at once ----

const STORIES = `# Tasks

## Phase 1: Setup

- [ ] T001 One

## Phase 2: Foundational

- [ ] T002 Base

## Phase 3: User Story 1 - A (Priority: P1)

- [ ] T003 [US1] a

## Phase 4: User Story 2 - B (Priority: P2)

- [ ] T004 [US2] b

## Phase 5: User Story 3 - C (Priority: P3)

- [ ] T005 [US3] c

## Phase 6: Polish

- [ ] T006 Docs
`;

const needsOf = (md: string, opts = {}) => Object.fromEntries(resolveNeeds(parseTasks(md), opts));

Deno.test("parseNeeds reads phases, stories, ranges, kinds and none", () => {
  assertEquals(parseNeeds("Phase 3"), ["3"]);
  assertEquals(parseNeeds("Phases 4 to 6, and 8"), ["4", "5", "6", "8"]);
  assertEquals(parseNeeds("User Stories 2 and 3; Phase 1"), ["US2", "US3", "1"]);
  assertEquals(parseNeeds("US1, us4"), ["US1", "US4"]);
  assertEquals(parseNeeds("Foundational"), ["foundational"]);
  assertEquals(parseNeeds("none"), []);
});

Deno.test("parseTasks reads a Needs line, in bold or not, and only the first", () => {
  const md = STORIES.replace("- [ ] T004", "**Needs**: Phase 2\nDepends on: Phase 1\n- [ ] T004")
    .replace("- [ ] T005", "Needs: none\n- [ ] T005");
  const p = parseTasks(md);
  assertEquals(p.map((x) => x.needs), [null, null, null, ["2"], [], null]);
  assertEquals(p[3].tasks.length, 1);
});

Deno.test("without Needs lines, each phase needs the one before it", () => {
  assertEquals(needsOf(STORIES), { 1: [], 2: [1], 3: [2], 4: [3], 5: [4], 6: [5] });
});

Deno.test("with independentStories, stories need Foundational and Polish needs every story", () => {
  assertEquals(needsOf(STORIES, { independentStories: true }), {
    1: [],
    2: [1],
    3: [2],
    4: [2],
    5: [2],
    6: [3, 4, 5],
  });
});

Deno.test("a Needs line wins over either default, and may name a kind", () => {
  const md = STORIES.replace("- [ ] T005", "**Needs**: US1, Foundational\n- [ ] T005");
  assertEquals(needsOf(md)[5], [3, 2]);
  assertEquals(needsOf(md, { independentStories: true })[5], [3, 2]);
});

Deno.test("a Needs line naming a later or an unknown phase is refused", () => {
  assertThrows(
    () => needsOf(STORIES.replace("- [ ] T003", "**Needs**: Phase 5\n- [ ] T003")),
    Error,
    "does not come before it",
  );
  assertThrows(() => needsOf(STORIES.replace("- [ ] T003", "**Needs**: US9\n- [ ] T003")), Error, '"US9"');
});

Deno.test("directNeeds drops needs implied by another, and levels count the longest chain", () => {
  const needs = new Map([[1, []], [2, [1]], [3, [1, 2]], [4, [2]], [5, [3, 4, 1]]]);
  assertEquals(Object.fromEntries(directNeeds(needs)), { 1: [], 2: [1], 3: [2], 4: [2], 5: [3, 4] });
  assertEquals(Object.fromEntries(levels(needs)), { 1: 0, 2: 1, 3: 2, 4: 2, 5: 3 });
});

Deno.test("planPhases waits only for phases of the plan, through phases outside it", () => {
  const md = STORIES.replace("- [ ] T002", "- [x] T002").replace("- [ ] T003", "- [x] T003");
  const plan = planPhases(parseTasks(md), { independentStories: true });
  // Foundational and US1 are finished: the other stories wait for nothing, Polish for them.
  assertEquals(plan.map((p) => [p.n, p.waitFor]), [[1, []], [4, [1]], [5, [1]], [6, [1, 4, 5]]]);
  const later = planPhases(parseTasks(md), { from: "US2", independentStories: true });
  assertEquals(later.map((p) => [p.n, p.waitFor]), [[4, []], [5, []], [6, [4, 5]]]);
});

Deno.test("planPhases keeps a finished phase that has not joined the stack, with no steps", () => {
  const md = STORIES.replace("- [ ] T001", "- [x] T001");
  const plan = planPhases(parseTasks(md), { pending: [1], until: "2" });
  assertEquals(plan.map((p) => [p.n, p.steps.length, p.waitFor]), [[1, 0, []], [2, 1, [1]]]);
});

Deno.test("readyPhases starts what may start, up to the jobs, and nothing while stopping", () => {
  const plan = planPhases(parseTasks(STORIES), { independentStories: true });
  const at = (passed: number[], started: number[], running: number, jobs = 2, stopping = false) =>
    readyPhases(plan, { passed: new Set(passed), started: new Set(started), running, jobs, stopping });
  assertEquals(at([], [], 0), [1]);
  assertEquals(at([1, 2], [1, 2], 0), [3, 4]);
  assertEquals(at([1, 2], [1, 2, 3], 1), [4]);
  assertEquals(at([1, 2], [1, 2], 0, 3), [3, 4, 5]);
  assertEquals(at([1, 2, 3, 4], [1, 2, 3, 4, 5], 1, 4), []);
  assertEquals(at([1, 2, 3, 4, 5], [1, 2, 3, 4, 5], 0), [6]);
  assertEquals(at([1, 2], [1, 2], 0, 2, true), []);
});

Deno.test("overlay reads each phase's ticks from its own copy of tasks.md", () => {
  const mine = STORIES.replace("- [ ] T004", "- [x] T004").replace("- [ ] T003", "- [x] T003");
  const p = overlay(STORIES, new Map([[4, mine]]));
  assertEquals(p.map((x) => x.tasks[0].done), [false, false, false, true, false, false]);
});

Deno.test("the tracker shows phases running side by side, a merge and a stopped phase", () => {
  const md = STORIES;
  const s = deriveState("f", md, [
    ev("run_start"),
    ev("step_start", { phase: 3, step: "3-all" }),
    ev("step_start", { phase: 4, step: "4-all" }),
    ev("merge_start", { phase: 5, detail: "merging p03 into p05" }),
    ev("phase_fail", { phase: 6, detail: "step 6-all: the tests failed" }),
  ], { independentStories: true });
  assertEquals(s.phases.map((p) => p.status), ["todo", "todo", "running", "running", "running", "failed"]);
  assertEquals(s.phases.map((p) => p.needs), [[], [1], [2], [2], [2], [3, 4, 5]]);
  assertEquals(s.phases[4].note, "merging p03 into p05");
  assert(renderHtml(s).includes("Running US1, US2 and US3."));
  const svg = renderGraph(s.phases);
  // Four levels; the three stories share one, so five arrows run into and out of them.
  assertEquals((svg.match(/class="edge"/g) ?? []).length, 1 + 3 + 3);
  const ys = [...svg.matchAll(/<rect x="[\d.]+" y="([\d.]+)"/g)].map((m) => Number(m[1]));
  assertEquals(new Set(ys).size, 4);
  assertEquals(ys[2], ys[3]);
});

Deno.test("sleptSeconds counts a clock that ran ahead of the running time, from a minute", () => {
  assertEquals(sleptSeconds(20_000, 20_000), 0);
  assertEquals(sleptSeconds(65_000, 20_000), 0);
  assertEquals(sleptSeconds(80_500, 20_000), 61);
  assertEquals(sleptSeconds(6 * 3600_000, 20_000), 21580);
});

Deno.test("freeLane is the lowest lane no running phase holds", () => {
  assertEquals(freeLane([]), 0);
  assertEquals(freeLane([0]), 1);
  assertEquals(freeLane([1]), 0);
  assertEquals(freeLane([0, 1, 3]), 2);
  assertEquals(freeLane(new Map([[7, 0], [9, 2]]).values()), 1);
});

Deno.test("expandEnv replaces the names it is given and leaves the rest", () => {
  assertEquals(
    expandEnv(
      { A: "{feature}-p{phase}", B: "{worktrees}-target-{lane}", C: "plain", D: "{other} ${HOME} {}" },
      { feature: "001-sample", phase: "03", lane: "1", worktrees: "/w/speckit-001-sample" },
    ),
    { A: "001-sample-p03", B: "/w/speckit-001-sample-target-1", C: "plain", D: "{other} ${HOME} {}" },
  );
});
