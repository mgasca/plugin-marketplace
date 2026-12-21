// The decisions of the delivery driver (driver.ts, which the deliver skill starts) as pure code:
// reading a Spec Kit tasks.md, the phases each phase needs, planning the steps of a run, choosing
// which phases may start, checking a step's tasks against the commits, and deriving the state
// the tracker page shows from the run's log. No file, process or clock access here: driver.ts
// and cli.ts have it.

export type Section = "tests" | "impl" | null;
export type PhaseKind = "setup" | "foundational" | "story" | "polish" | "other";

export interface Task {
  id: string;
  done: boolean;
  parallel: boolean;
  section: Section;
  /** The reason from a "- Deferred…" or "- Not verified…" note under an unticked task. */
  deferred: string | null;
  text: string;
}

export interface Phase {
  n: number;
  title: string;
  kind: PhaseKind;
  /** "US1" for a story phase. */
  story: string | null;
  /**
   * What the phase's "**Needs**:" line names, normalised ("3", "US2", "foundational"); an
   * empty list for "none"; null when the phase has no such line.
   */
  needs: string[] | null;
  tasks: Task[];
}

const PHASE = /^## Phase (\d+)\s*[:.\-]?\s*(.*)$/;
const TASK = /^- \[([ xX])\] (T\d+)\b\s*(.*)$/;
const NOTE = /^\s+[-*] (deferred|not verified)\b[^:]*:\s*(.*)$/i;
/** "**Needs**: Phase 3, US2" or "Depends on: Phases 4 to 8", anywhere in a phase before its tasks. */
const NEEDS = /^\s*(?:[-*]\s+)?\*{0,2}(?:needs|depends on)\*{0,2}\s*:\s*(?:\*{0,2}\s*)?(.*)$/i;

/**
 * Reads what a "Needs" line names. Numbers count as phases until "User Story" or "US" says
 * otherwise, so "Phases 3, 4" and "User Stories 2 and 3" both read as meant. "none" or "nothing"
 * gives an empty list.
 */
export function parseNeeds(text: string): string[] {
  const out: string[] = [];
  let mode: "phase" | "story" = "phase";
  const tokens = text.match(
    /US\s*\d+|user stor(?:y|ies)|phases?|\d+\s*(?:to|–|-)\s*\d+|\d+|setup|foundational|polish|none|nothing/gi,
  ) ?? [];
  for (const raw of tokens) {
    const t = raw.toLowerCase();
    if (/^user stor/.test(t)) mode = "story";
    else if (/^phases?$/.test(t)) mode = "phase";
    else if (/^us\s*\d+$/.test(t)) out.push(`US${t.replace(/\D/g, "")}`);
    else if (/^(setup|foundational|polish)$/.test(t)) out.push(t);
    else if (/^(none|nothing)$/.test(t)) continue;
    else {
      const range = /^(\d+)\s*(?:to|–|-)\s*(\d+)$/.exec(t);
      const [a, b] = range ? [Number(range[1]), Number(range[2])] : [Number(t), Number(t)];
      for (let i = a; i <= b; i++) out.push(mode === "story" ? `US${i}` : String(i));
    }
  }
  return [...new Set(out)];
}

function kindOf(title: string): { kind: PhaseKind; story: string | null } {
  const story = /^User Story (\d+)\b/i.exec(title);
  if (story) return { kind: "story", story: `US${story[1]}` };
  if (/^Setup\b/i.test(title)) return { kind: "setup", story: null };
  if (/^Foundational\b/i.test(title)) return { kind: "foundational", story: null };
  if (/^Polish\b/i.test(title)) return { kind: "polish", story: null };
  return { kind: "other", story: null };
}

/** Reads the `## Phase N:` sections of a tasks.md. Tasks outside a phase are ignored. */
export function parseTasks(md: string): Phase[] {
  const phases: Phase[] = [];
  let phase: Phase | null = null;
  let section: Section = null;
  let last: Task | null = null;
  for (const line of md.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      const m = PHASE.exec(line);
      last = null;
      section = null;
      if (!m) {
        phase = null;
        continue;
      }
      const title = m[2].trim();
      phase = { n: Number(m[1]), title, ...kindOf(title), needs: null, tasks: [] };
      phases.push(phase);
      continue;
    }
    if (!phase) continue;
    if (line.startsWith("### ")) {
      const h = line.slice(4).trim();
      section = /^Tests?\b/i.test(h) ? "tests" : /^Implementation\b/i.test(h) ? "impl" : null;
      last = null;
      continue;
    }
    const needs = NEEDS.exec(line);
    if (needs && phase.needs === null) {
      phase.needs = parseNeeds(needs[1]);
      continue;
    }
    const t = TASK.exec(line);
    if (t) {
      const rest = t[3];
      last = {
        id: t[2],
        done: t[1] !== " ",
        parallel: /^\[P\]/.test(rest),
        section,
        deferred: null,
        text: rest.replace(/^(\[[^\]]+\]\s*)+/, ""),
      };
      phase.tasks.push(last);
      continue;
    }
    const note = NOTE.exec(line);
    if (note && last && !last.done) last.deferred = note[2].trim() || note[1];
  }
  return phases;
}

export type StepKind = "tests" | "impl" | "all";

export interface Step {
  /** "3-tests", "3-impl" or "1-all". */
  id: string;
  phase: number;
  title: string;
  kind: PhaseKind;
  story: string | null;
  step: StepKind;
  /** The open tasks of the step, in file order. */
  tasks: string[];
  /** The same tasks, with each run of consecutive [P] tasks as one group run in parallel. */
  groups: string[][];
  /** Whether this is the last step of its phase that has open tasks. */
  lastOfPhase: boolean;
}

const open = (t: Task) => !t.done && t.deferred === null;

function groupsOf(tasks: Task[]): string[][] {
  const groups: string[][] = [];
  let run: string[] | null = null;
  for (const t of tasks) {
    if (t.parallel) {
      if (!run) groups.push(run = []);
      run.push(t.id);
    } else {
      run = null;
      groups.push([t.id]);
    }
  }
  return groups;
}

/** Finds a phase by its number ("3"), its story ("US1") or "end". Returns its number. */
export function resolvePhase(phases: Phase[], ref: string): number {
  if (/^end$/i.test(ref)) return Math.max(0, ...phases.map((p) => p.n));
  const story = /^US(\d+)$/i.exec(ref);
  const found = story
    ? phases.find((p) => p.story === `US${story[1]}`)
    : phases.find((p) => String(p.n) === ref.replace(/^phase\s*/i, ""));
  if (!found) {
    throw new Error(`no phase "${ref}" in tasks.md (phases: ${phases.map((p) => p.story ?? p.n).join(", ")})`);
  }
  return found.n;
}

/**
 * The steps a run takes: one per phase, or two (tests, then implementation) for a phase with a
 * "### Tests" section, leaving out a step whose tasks are all ticked or deferred.
 */
export function planSteps(phases: Phase[], opts: { from?: string; until?: string } = {}): Step[] {
  const from = opts.from ? resolvePhase(phases, opts.from) : -Infinity;
  const until = opts.until ? resolvePhase(phases, opts.until) : Infinity;
  const steps: Step[] = [];
  for (const p of phases) {
    if (p.n < from || p.n > until) continue;
    const split = p.tasks.some((t) => t.section === "tests");
    const parts: [StepKind, Task[]][] = split
      ? [["tests", p.tasks.filter((t) => t.section === "tests")], [
        "impl",
        p.tasks.filter((t) => t.section !== "tests"),
      ]]
      : [["all", p.tasks]];
    const mine: Step[] = [];
    for (const [step, all] of parts) {
      const todo = all.filter(open);
      if (!todo.length) continue;
      mine.push({
        id: `${p.n}-${step}`,
        phase: p.n,
        title: p.title,
        kind: p.kind,
        story: p.story,
        step,
        tasks: todo.map((t) => t.id),
        groups: groupsOf(todo),
        lastOfPhase: false,
      });
    }
    if (mine.length) mine[mine.length - 1].lastOfPhase = true;
    steps.push(...mine);
  }
  return steps;
}

// ---- what each phase needs, and which phases may run at once ----

export interface NeedsOptions {
  /**
   * For a phase with no "Needs" line, follow Spec Kit's own model instead of the file order: a
   * story needs the last phase before it that is not a story (Foundational), and a phase that
   * is not a story needs every story since the last such phase.
   */
  independentStories?: boolean;
}

/**
 * The phases each phase needs directly, by number. A "Needs" line wins. Without one, a phase
 * needs the phase before it (or, with independentStories, Spec Kit's model). A phase may only
 * need phases that come before it in the file, so the result has no cycle.
 */
export function resolveNeeds(phases: Phase[], opts: NeedsOptions = {}): Map<number, number[]> {
  const out = new Map<number, number[]>();
  phases.forEach((p, i) => {
    let needs: number[];
    if (p.needs !== null) {
      needs = [];
      for (const ref of p.needs) {
        const kind = /^(setup|foundational|polish)$/.test(ref) ? ref : null;
        const found = kind
          ? phases.filter((q) => q.kind === kind)
          : [phases.find((q) => (/^US/.test(ref) ? q.story === ref : String(q.n) === ref))].filter(
            (q): q is Phase => q !== undefined,
          );
        if (!found.length) throw new Error(`Phase ${p.n} needs "${ref}", which is not a phase of tasks.md`);
        for (const q of found) {
          if (phases.indexOf(q) >= i) {
            throw new Error(
              `Phase ${p.n} needs Phase ${q.n}, which does not come before it in tasks.md`,
            );
          }
          needs.push(q.n);
        }
      }
    } else if (i === 0) {
      needs = [];
    } else if (!opts.independentStories) {
      needs = [phases[i - 1].n];
    } else {
      let last = i - 1;
      while (last >= 0 && phases[last].kind === "story") last--;
      if (p.kind === "story") needs = last >= 0 ? [phases[last].n] : [];
      else {
        const between = phases.slice(last + 1, i).map((q) => q.n);
        needs = between.length ? between : last >= 0 ? [phases[last].n] : [];
      }
    }
    out.set(p.n, [...new Set(needs)]);
  });
  return out;
}

/** Every phase a phase needs, directly or through others. */
export function allNeeds(needs: Map<number, number[]>, n: number): Set<number> {
  const seen = new Set<number>();
  const visit = (m: number) => {
    for (const q of needs.get(m) ?? []) {
      if (!seen.has(q)) {
        seen.add(q);
        visit(q);
      }
    }
  };
  visit(n);
  return seen;
}

/** The needs without those implied by another need: what the tracker draws as arrows. */
export function directNeeds(needs: Map<number, number[]>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const [n, list] of needs) {
    out.set(n, list.filter((q) => !list.some((o) => o !== q && allNeeds(needs, o).has(q))));
  }
  return out;
}

/** Each phase's level: 0 for a phase that needs nothing, otherwise one more than its deepest need. */
export function levels(needs: Map<number, number[]>): Map<number, number> {
  const out = new Map<number, number>();
  const level = (n: number): number => {
    if (out.has(n)) return out.get(n)!;
    const l = Math.max(-1, ...(needs.get(n) ?? []).map(level)) + 1;
    out.set(n, l);
    return l;
  };
  for (const n of needs.keys()) level(n);
  return out;
}

export interface PlannedPhase {
  n: number;
  title: string;
  kind: PhaseKind;
  story: string | null;
  /** The phases of this plan it must wait for: its needs, through phases outside the plan too. */
  waitFor: number[];
  /** Its open steps; none for a phase that is finished but still has to join the stack. */
  steps: Step[];
}

/**
 * The phases a run takes, in file order. A phase is in the plan when it has open steps within
 * --from and --until, or is named in `pending` (its branch exists but has not joined the stack).
 * A phase waits only for phases of the plan: one that is finished, or outside --from and
 * --until, counts as done, as it does for a sequential run.
 */
export function planPhases(
  phases: Phase[],
  opts: { from?: string; until?: string; pending?: Iterable<number> } & NeedsOptions = {},
): PlannedPhase[] {
  const needs = resolveNeeds(phases, opts);
  const steps = planSteps(phases, opts);
  const from = opts.from ? resolvePhase(phases, opts.from) : -Infinity;
  const until = opts.until ? resolvePhase(phases, opts.until) : Infinity;
  const pending = new Set(opts.pending ?? []);
  const chosen = phases.filter((p) =>
    steps.some((s) => s.phase === p.n) || (pending.has(p.n) && p.n >= from && p.n <= until)
  );
  const inPlan = new Set(chosen.map((p) => p.n));
  return chosen.map((p) => ({
    n: p.n,
    title: p.title,
    kind: p.kind,
    story: p.story,
    waitFor: [...allNeeds(needs, p.n)].filter((q) => inPlan.has(q)).sort((a, b) => a - b),
    steps: steps.filter((s) => s.phase === p.n),
  }));
}

/**
 * The phases to start now, in file order: not started, everything they wait for has passed, at
 * most `jobs` running at once, and none once the run is stopping.
 */
export function readyPhases(
  plan: PlannedPhase[],
  s: { passed: Set<number>; started: Set<number>; running: number; jobs: number; stopping: boolean },
): number[] {
  if (s.stopping) return [];
  const room = Math.max(0, s.jobs - s.running);
  return plan
    .filter((p) => !s.started.has(p.n) && p.waitFor.every((q) => s.passed.has(q)))
    .slice(0, room)
    .map((p) => p.n);
}

/**
 * The lane a phase that starts now takes: the lowest number from 0 that no running phase holds.
 * At most `jobs` phases run at once, so lanes stay below `jobs`. A phase keeps its lane until it
 * has joined the stack, and what it leaves there (a build folder named by the lane) is found by
 * the next phase to take it.
 */
export function freeLane(busy: Iterable<number>): number {
  const held = new Set(busy);
  let lane = 0;
  while (held.has(lane)) lane++;
  return lane;
}

/** `env` with each `{name}` of `vars` in its values replaced; other braces are left as they are. */
export function expandEnv(env: Record<string, string>, vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    out[k] = v.replace(/\{([a-z]+)\}/g, (whole, name: string) => vars[name] ?? whole);
  }
  return out;
}

/**
 * tasks.md as the run sees it: the stack's copy, with each phase that has its own branch or
 * worktree read from that copy instead, since its ticks are there.
 */
export function overlay(base: string, own: Map<number, string>): Phase[] {
  const phases = parseTasks(base);
  return phases.map((p) => {
    const mine = own.get(p.n);
    const theirs = mine === undefined ? undefined : parseTasks(mine).find((q) => q.n === p.n);
    return theirs ? { ...p, tasks: theirs.tasks } : p;
  });
}

export interface Check {
  ok: boolean;
  problems: string[];
  deferred: { id: string; reason: string }[];
}

/**
 * The part of a gate that reads tasks.md and the commits: every task of the step is ticked and
 * has a commit whose subject starts with its id, or is unticked with a deferred note.
 */
export function checkStep(md: string, ids: string[], subjects: string[]): Check {
  const byId = new Map(parseTasks(md).flatMap((p) => p.tasks).map((t) => [t.id, t]));
  const problems: string[] = [];
  const deferred: { id: string; reason: string }[] = [];
  for (const id of ids) {
    const t = byId.get(id);
    if (!t) {
      problems.push(`${id}: no longer in tasks.md`);
    } else if (t.deferred !== null) {
      deferred.push({ id, reason: t.deferred });
    } else if (!t.done) {
      problems.push(`${id}: not ticked, and no "- Deferred: <reason>" note under it`);
    } else if (!subjects.some((s) => new RegExp(`^${id}\\b`).test(s))) {
      problems.push(`${id}: ticked, but no commit subject starts with "${id}"`);
    }
  }
  return { ok: problems.length === 0, problems, deferred };
}

/**
 * The agent_done line for a workflow the session ran (--agent session): what the speckit:phase
 * workflow said it did, from the value it returned, or why there is nothing to read. It is
 * what the agents said; the gate that follows is what was checked.
 */
export function workflowSummary(result: unknown): string {
  if (!result || typeof result !== "object") return "no result";
  const r = result as Record<string, unknown>;
  if (typeof r.error === "string") return `the workflow did not finish: ${r.error}`;
  const count = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).length : 0);
  if (!["passed", "deferred", "failed"].some((k) => Array.isArray(r[k]))) return "no result";
  return `the workflow reports ${count("passed")} done, ${count("deferred")} deferred, ${count("failed")} failed`;
}

// ---- the run's log and the state derived from it ----

export interface Event {
  ts: string;
  event:
    | "run_start"
    | "step_start"
    | "workflow_request"
    | "agent_done"
    | "gate_pass"
    | "gate_fail"
    | "gate_warn"
    | "repair_start"
    | "merge_start"
    | "phase_fail"
    | "phase_pr"
    | "stop"
    | "note"
    | "run_end";
  phase?: number;
  step?: string;
  detail?: string;
  /** On gate_pass and gate_fail: each gate command that ran, with its seconds. */
  times?: string;
  branch?: string;
  pr?: number;
  url?: string;
}

/**
 * How many seconds the machine slept or froze over an interval, from how far the clock moved
 * and how far the running time did (which stands still while the machine sleeps); 0 under a
 * minute, which is noise.
 */
export function sleptSeconds(clockMs: number, runningMs: number): number {
  const s = Math.round((clockMs - runningMs) / 1000);
  return s >= 60 ? s : 0;
}

export type Status = "done" | "running" | "failed" | "todo";

export interface PhaseState {
  n: number;
  title: string;
  kind: PhaseKind;
  story: string | null;
  /** The phases it needs, without those implied by another: the tracker's arrows. */
  needs: number[];
  status: Status;
  /** "tests", "impl" or "all" while the phase runs. */
  step: string | null;
  total: number;
  done: number;
  deferred: { id: string; reason: string }[];
  branch: string | null;
  pr: number | null;
  url: string | null;
  note: string | null;
}

export interface State {
  feature: string;
  updated: string;
  /** "running", "stopped: <reason>", "finished" or "not started". */
  run: string;
  phases: PhaseState[];
  log: Event[];
}

export function parseLog(jsonl: string): Event[] {
  return jsonl.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Event);
}

/**
 * What the tracker shows: tasks.md says what is ticked, the log says what the run is doing. `md`
 * is a tasks.md, or the phases already read (with overlay) when phases tick on several branches.
 */
export function deriveState(feature: string, md: string | Phase[], log: Event[], opts: NeedsOptions = {}): State {
  const parsed = typeof md === "string" ? parseTasks(md) : md;
  let arrows: Map<number, number[]>;
  try {
    arrows = directNeeds(resolveNeeds(parsed, opts));
  } catch {
    arrows = new Map();
  }
  const phases: PhaseState[] = parsed.map((p) => {
    const deferred = p.tasks.filter((t) => t.deferred !== null).map((t) => ({ id: t.id, reason: t.deferred! }));
    const done = p.tasks.filter((t) => t.done).length;
    const complete = p.tasks.length > 0 && done + deferred.length === p.tasks.length;
    return {
      n: p.n,
      title: p.title,
      kind: p.kind,
      story: p.story,
      needs: arrows.get(p.n) ?? [],
      status: complete ? "done" : "todo",
      step: null,
      total: p.tasks.length,
      done,
      deferred,
      branch: null,
      pr: null,
      url: null,
      note: null,
    };
  });
  const byN = new Map(phases.map((p) => [p.n, p]));
  const complete = new Map(phases.map((p) => [p.n, p.status === "done"]));
  let run = "not started";
  // The log wins over the ticks: a phase whose tasks are all ticked but whose gate failed is
  // not done.
  for (const e of log) {
    const p = e.phase === undefined ? undefined : byN.get(e.phase);
    if (e.event === "run_start") run = "running";
    if (e.event === "run_end") run = "finished";
    if (e.event === "stop") run = `stopped: ${e.detail ?? "no reason given"}`;
    if (!p) continue;
    if (e.branch) p.branch = e.branch;
    if (e.pr) p.pr = e.pr;
    if (e.url) p.url = e.url;
    if (e.event === "step_start" || e.event === "repair_start") {
      p.step = e.step ? e.step.replace(/^\d+-/, "") : null;
      p.note = e.event === "repair_start" ? (e.detail ?? "repair run after a failed gate") : null;
      p.status = "running";
    }
    if (e.event === "merge_start") {
      p.note = e.detail ?? "joining the stack";
      p.status = "running";
    }
    if (e.event === "phase_fail") {
      p.note = e.detail ?? "the phase stopped";
      p.status = "failed";
    }
    if (e.event === "gate_fail") {
      p.note = e.detail ?? "gate failed";
      p.status = "failed";
    }
    if (e.event === "gate_warn") p.note = e.detail ?? null;
    if (e.event === "gate_pass") {
      p.step = null;
      // Between a story's two steps the phase stays in progress.
      p.status = complete.get(p.n) ? "done" : "running";
    }
    // A pull request is logged once the phase is on the stack, which a later run can do for a
    // phase that passed its gate but could not be pushed, or whose run was killed in the
    // middle of a step (its `stop` names no phase, so it still counts as running here): that
    // ends the earlier stop.
    if (e.event === "phase_pr" && complete.get(p.n) && p.status !== "done") {
      p.status = "done";
      p.step = null;
      p.note = null;
    }
    if (e.event === "stop" && p.status === "running") p.status = "failed";
  }
  // A phase the log calls running is only running while the run is.
  if (run !== "running") { for (const p of phases) if (p.status === "running") p.status = "failed"; }
  return { feature, updated: log.length ? log[log.length - 1].ts : "", run, phases, log: log.slice(-40) };
}

// ---- the tracker page ----

const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const LABEL: Record<Status, string> = {
  done: "Completed",
  running: "In progress",
  failed: "Stopped",
  todo: "Not started",
};

const short = (p: PhaseState) =>
  p.story ?? (p.kind === "other" ? `Phase ${p.n}` : p.kind[0].toUpperCase() + p.kind.slice(1));

/**
 * The dependency drawing: one row per level, so phases that may run at once sit side by side,
 * with an arrow from each phase to every phase that needs it, and each box coloured by status.
 */
export function renderGraph(phases: PhaseState[]): string {
  const W = 190, H = 74, GAPX = 26, GAPY = 46, PAD = 6;
  const needs = new Map(phases.map((p) => [p.n, p.needs.filter((q) => phases.some((x) => x.n === q))]));
  const level = levels(needs);
  const rows: PhaseState[][] = [];
  for (const p of phases) (rows[level.get(p.n) ?? 0] ??= []).push(p);
  const filled = rows.filter((r) => r && r.length);
  const per = Math.max(1, ...filled.map((r) => r.length));
  const width = PAD * 2 + per * W + (per - 1) * GAPX;
  const height = PAD * 2 + filled.length * H + (filled.length - 1) * GAPY;
  const pos = new Map<number, { x: number; y: number }>();
  filled.forEach((row, r) => {
    // Each row is centred, so a lone phase sits under the middle of the row above it.
    const offset = ((per - row.length) * (W + GAPX)) / 2;
    row.forEach((p, c) => pos.set(p.n, { x: PAD + offset + c * (W + GAPX), y: PAD + r * (H + GAPY) }));
  });
  let out = "";
  for (const p of phases) {
    const b = pos.get(p.n)!;
    for (const q of needs.get(p.n) ?? []) {
      const a = pos.get(q)!;
      const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y - 3;
      const bend = Math.min(GAPY, (y2 - y1) / 2);
      out += `<path d="M${x1},${y1}C${x1},${y1 + bend} ${x2},${
        y2 - bend
      } ${x2},${y2}" class="edge" marker-end="url(#arrow)"/>`;
    }
  }
  for (const p of phases) {
    const { x, y } = pos.get(p.n)!;
    const third = p.status === "running" && p.step && p.step !== "all"
      ? `${p.step === "tests" ? "writing tests" : "implementing"}, ${p.done} of ${p.total}`
      : `${p.done} of ${p.total} tasks${p.deferred.length ? `, ${p.deferred.length} deferred` : ""}`;
    const title = p.title.replace(/^User Story \d+\s*-\s*/i, "").replace(/\s*\(.*$/, "");
    out += `<g class="n ${p.status}"><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="6"/>` +
      `<text x="${x + 12}" y="${y + 23}" class="t1">${esc(short(p))}${p.pr ? ` · #${p.pr}` : ""}</text>` +
      `<text x="${x + 12}" y="${y + 43}" class="t2">${
        esc(title.length > 25 ? title.slice(0, 24) + "…" : title)
      }</text>` +
      `<text x="${x + 12}" y="${y + 62}" class="t3">${esc(third)}</text></g>`;
  }
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="The phases by what they need, side by side where they may run at once, coloured by status">` +
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" class="head"/></marker></defs>${out}</svg>`;
}

/** One self-contained page. `refresh` makes a local copy reload itself; a published one must not. */
export function renderHtml(s: State, opts: { refresh?: number } = {}): string {
  const total = s.phases.reduce((a, p) => a + p.total, 0);
  const done = s.phases.reduce((a, p) => a + p.done, 0);
  const deferred = s.phases.flatMap((p) => p.deferred.map((d) => ({ ...d, phase: short(p) })));
  const now = s.phases.filter((p) => p.status === "running");
  const what = (p: PhaseState) =>
    `${short(p)}${p.step && p.step !== "all" ? ` (${p.step === "tests" ? "tests first" : "implementation"})` : ""}`;
  const list = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  const lede = s.run === "running" && now.length
    ? `Running ${list(now.map(what))}.`
    : s.run === "finished"
    ? "The run finished: every phase passed its gate."
    : s.run.startsWith("stopped")
    ? `The run ${s.run}.`
    : "The run has not started.";
  const rows = s.phases.map((p) =>
    `<tr><td data-l="Phase">${esc(short(p))}: ${
      esc(p.title)
    }</td><td class="num" data-l="Tasks">${p.done} of ${p.total}</td>` +
    `<td data-l="Branch">${p.branch ? `<code>${esc(p.branch)}</code>` : "—"}</td>` +
    `<td data-l="Pull request">${p.url ? `<a href="${esc(p.url)}">#${p.pr}</a>` : "—"}</td>` +
    `<td data-l="Status"><span class="pill ${p.status}">${LABEL[p.status]}</span>${
      p.note ? `<div class="note">${esc(p.note)}</div>` : ""
    }</td></tr>`
  ).join("");
  const log = s.log.slice().reverse().map((e) =>
    `<li><time>${esc(e.ts.replace("T", " ").replace(/\..*$|Z$/, ""))}</time> ${esc(e.event.replace(/_/g, " "))}` +
    `${e.step ? ` ${esc(e.step)}` : e.phase !== undefined ? ` phase ${e.phase}` : ""}${
      e.detail ? `: ${esc(e.detail)}` : ""
    }</li>`
  ).join("");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(s.feature)} delivery</title>
<meta name="claude:search" content="A delivery tracker for one software feature, drawn by phase. Boxes for setup, foundational work, each user story and polish are joined by arrows from each phase to the phases that need it, side by side where they may run at once, and coloured by whether each is not started, in progress, stopped or completed. Below it a table lists each phase's branch, pull request and status, then the tasks left for a person and the run's log. Also called a progress board, roadmap or pipeline status page.">
${opts.refresh ? `<meta http-equiv="refresh" content="${opts.refresh}">` : ""}
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff,#0a0d18);--ink:light-dark(#0b0d12,#e9ecf5);--mute:light-dark(#545b6b,#a3aabb);--line:light-dark(#d4d8e2,#2a3042);--strip:light-dark(#1240e0,#13246e);--link:light-dark(#1240e0,#7d9bff);
--done:light-dark(#dff3e6,#10301d);--doneE:light-dark(#1f8a4c,#4cc884);--run:light-dark(#fff0c2,#3a2c06);--runE:light-dark(#b37a00,#f0b93a);--fail:light-dark(#fde2e0,#3a1210);--failE:light-dark(#c0392b,#f0776a);--todo:light-dark(#fff,#0f1322);--todoE:light-dark(#8d95a8,#6b738a)}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
.band{padding:clamp(20px,3vw,40px) max(5vw,16px)}.wrap{max-width:1180px;margin:0 auto}
header{background:var(--strip);color:#fff}
h1{font:600 clamp(28px,4vw,42px)/1.1 system-ui,sans-serif;letter-spacing:-.02em;margin:0 0 10px}
h2{font:600 21px/1.2 system-ui,sans-serif;margin:28px 0 10px}
.lede{margin:0;font-size:17px;color:#e6ebff;max-width:70ch}
.figs{display:flex;flex-wrap:wrap;gap:12px 36px;margin-top:18px}
.figs b{display:block;font:600 30px/1.1 system-ui,sans-serif;white-space:nowrap}.figs span{font-size:13.5px;color:#dfe5ff}
.keys{display:flex;flex-wrap:wrap;gap:8px 20px;font-size:14px;color:var(--mute);margin-bottom:12px}
.sw{display:inline-block;width:20px;height:13px;border-radius:3px;border:1.5px solid;vertical-align:-1px;margin-right:6px}
.scroll{overflow-x:auto}
svg{display:block;font-family:inherit}
.edge{fill:none;stroke:var(--todoE);stroke-width:2}.head{fill:var(--todoE)}
.n rect{stroke-width:2}.t1{font-size:14px;font-weight:600;fill:var(--ink)}.t2{font-size:13px;fill:var(--ink)}.t3{font-size:13px;fill:var(--mute)}
.done rect,.pill.done,.sw.done{fill:var(--done);background:var(--done);stroke:var(--doneE);border-color:var(--doneE)}
.running rect,.pill.running,.sw.running{fill:var(--run);background:var(--run);stroke:var(--runE);border-color:var(--runE)}
.failed rect,.pill.failed,.sw.failed{fill:var(--fail);background:var(--fail);stroke:var(--failE);border-color:var(--failE)}
.todo rect,.pill.todo,.sw.todo{fill:var(--todo);background:var(--todo);stroke:var(--todoE);border-color:var(--todoE)}
table{border-collapse:collapse;width:100%;font-size:14.5px}
th{text-align:left;font-weight:600;border-bottom:1.5px solid var(--ink);padding:8px 10px}
td{border-bottom:1px solid var(--line);padding:9px 10px;vertical-align:top}
td.num{white-space:nowrap;font-variant-numeric:tabular-nums}
a{color:var(--link)}
.pill{display:inline-block;padding:1px 9px;border-radius:10px;border:1.5px solid;font-size:13px;white-space:nowrap}
.note{font-size:13px;color:var(--mute);margin-top:4px;overflow-wrap:anywhere}
ul{margin:0;padding-left:1.1em}li{margin:3px 0;overflow-wrap:anywhere}
.log{list-style:none;padding:0;font-size:13.5px;color:var(--mute);max-height:340px;overflow-y:auto}
.log time{font-variant-numeric:tabular-nums;color:var(--ink)}
.empty{color:var(--mute)}
@media(max-width:640px){thead{display:none}tr{display:block;padding:8px 0;border-bottom:1px solid var(--line)}td{display:flex;justify-content:space-between;gap:12px;border:0;padding:3px 0}td::before{content:attr(data-l);color:var(--mute)}}
</style></head><body>
<header class="band"><div class="wrap">
<h1>${esc(s.feature)} delivery, by phase</h1>
<p class="lede">${esc(lede)}</p>
<div class="figs"><div><b>${done} of ${total}</b><span>tasks ticked</span></div><div><b>${
    s.phases.filter((p) => p.status === "done").length
  } of ${s.phases.length}</b><span>phases completed</span></div><div><b>${deferred.length}</b><span>tasks left for a person</span></div></div>
</div></header>
<main class="band"><div class="wrap">
<div class="keys"><span><i class="sw done"></i>Completed</span><span><i class="sw running"></i>In progress</span><span><i class="sw failed"></i>Stopped</span><span><i class="sw todo"></i>Not started</span></div>
<div class="scroll">${renderGraph(s.phases)}</div>
<h2>Each phase, its branch and its pull request</h2>
<div class="scroll"><table><thead><tr><th>Phase</th><th>Tasks</th><th>Branch</th><th>Pull request</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
<h2>Left for a person</h2>
${
    deferred.length
      ? `<ul>${deferred.map((d) => `<li><b>${esc(d.id)}</b> (${esc(d.phase)}): ${esc(d.reason)}</li>`).join("")}</ul>`
      : `<p class="empty">No task is deferred.</p>`
  }
<h2>Log</h2>
${log ? `<ul class="log">${log}</ul>` : `<p class="empty">Nothing has run yet.</p>`}
<p class="note">Status as of ${
    esc(s.updated || "no run yet")
  }. A phase starts once the phases it needs have passed their gates; each gate is run by the driver script, not judged by an agent.</p>
</div></main></body></html>
`;
}
