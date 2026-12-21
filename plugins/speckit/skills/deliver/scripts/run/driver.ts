// The delivery driver of the speckit plugin's deliver skill, which starts it and keeps the tracker
// artifact current. Its decisions are in lib.ts; this file runs processes, reads and writes files,
// and keeps the clock. See HELP for what it does.
import {
  checkStep,
  deriveState,
  type Event,
  expandEnv,
  freeLane,
  overlay,
  parseLog,
  type PlannedPhase,
  planPhases,
  readyPhases,
  renderHtml,
  sleptSeconds,
  type Step,
  workflowSummary,
} from "./lib.ts";

const HELP = `Delivers a Spec Kit feature's tasks.md phase by phase (the speckit plugin's deliver skill starts
this driver and keeps the tracker artifact current). Each \`## Phase N:\` section that still has
open tasks is a phase of the run, and a phase starts once the phases it needs have passed:

  - what a phase needs is the "**Needs**: Phase 3, US2" line under its heading ("none" for
    nothing). A phase without one needs the phase before it, so a tasks.md with no Needs lines
    runs in order, one phase at a time. With --independent-stories, a phase without one follows
    Spec Kit's model instead: a story needs Foundational, and Polish needs every story;
  - up to --jobs phases run at once, each on its own branch in its own worktree, made from the
    top of the stack when the phase starts.

For each step of a phase (a phase with a "### Tests" section runs as two steps, tests first) it:

  1. has the plugin's speckit:phase workflow run in the phase's worktree ([P] tasks in parallel,
     one commit per task), in one of two ways (--agent):
       headless  starts claude -p in the worktree with a prompt that runs the workflow, and
                 waits for it;
       session   writes a request, requests/<id>.json in the state folder, and logs a
                 workflow_request line naming it; the Claude Code session that started the
                 driver (the deliver skill) runs the workflow with the Workflow tool, writes its
                 result to the request's "result" path and then creates its "done" path; the
                 driver waits for that file, however long it takes;
  2. runs the gate itself: a clean tree, every task of the step ticked with a "T0xx: " commit
     or carrying a "- Deferred: <reason>" note, then the commands of the gates file, each with
     its time in the gate output and in the log line's "times"; when the gates file has a
     "notCode" test ({trunk} is the trunk) and it passes, the gate it names runs in place of the
     phase's own, except on a tests step and after a merge; a tests step's "red" commands stop
     at the first that fails;
  3. on a failed gate, runs the workflow once more with the gate's output, and gates again.

When a phase's last step passes, the phase joins the stack, one phase at a time in the order
they pass: if phases joined since it started, the top of the stack is merged into its branch
(conflicts go to one repair run) and its gate runs again; then the phase's own commits are
replayed onto the top of the stack in place of the merge, taking each conflict's answer from the
merge, and kept only if they give the same files as the merge (otherwise the merge stays, with a
warning); then its branch is pushed as the next pull request of a native GitHub stack (gh stack
link). Once the stack's top is merged into the trunk, the trunk stands for it: a new phase starts
from the trunk, and a phase that joins takes the trunk in first. A phase that was already
finished when the run started (an earlier run stopped before it joined) is gated before it is
pushed, whether or not anything was merged into it. Every event is a line of log.jsonl and
redraws the tracker. When a phase stops, no new phase starts; the running ones finish and join,
and the run stops with the reasons. It never merges a pull request, and it is safe to run again:
ticked and deferred tasks are skipped, and a phase's branch and worktree are picked up again.

Beside all of this, the gates file's "preflight" commands run once at the start and each line
they print is logged as a "note"; its "whileRunning" commands run for as long as the driver does
(SPECKIT_DRIVER_PID is the driver's process); and a "note" is logged whenever the machine slept
or froze for a minute or more.

  driver.ts <featureDir> [options]
    --from <phase>, --until <phase>   a phase number, a story (US1) or end; default: all
    --jobs <n>            phases at once (default 2; 1 runs them one at a time)
    --independent-stories  for phases without a Needs line, Spec Kit's model (see above)
    --base <branch>       the trunk the stack starts from and targets (default: origin's default
                          branch, or main when origin does not say)
    --no-push             local branches and commits only: no gh stack, no pull requests
    --dry-run             print the phases, what each waits for, the steps and gates; change nothing
    --repairs <n>         repair runs per step after a failed gate (default 1)
    --state-dir <dir>     log.jsonl, state.json, stack.json, tracker.html
                          (default .speckit-deliver/<feature>)
    --worktree <dir>      phase worktrees are <dir>-pNN (default .speckit-deliver/worktrees/<feature>)
    --gates <file>        the gate commands (default .specify/deliver/gates.json; without that
                          file only the built-in checks of step 2 gate a step)
    --rules <file>        the repository's rules for the run's agents, read after the plugin's own
                          (default .specify/deliver/agent-rules.md, when it exists)
    --agent <mode>        headless (default) or session, as above
    --model <m>, --effort <e>   passed to claude (headless only)

Exit status: 0 every planned phase passed, 1 stopped (the reason is the last log line), 2 usage.
The default state folder ignores itself (it holds a .gitignore), so the repository's own
.gitignore needs no entry. SPECKIT_CLAUDE names the claude program (the tests use a stand-in).
Each process the driver starts gets SPECKIT_FEATURE and SPECKIT_PHASE (two digits), and the gates
file's env may use {feature}, {phase}, {lane} and {worktrees}; a session request carries the same
variables in its "env", for the workflow's agents to export. A phase holds a lane (0 to --jobs
less 1) from its start until it has joined the stack, and {worktrees} is the --worktree base, so
"{worktrees}-target-{lane}" names a build folder that the next phase in the lane finds warm.`;

class Usage extends Error {}

interface Options {
  featureDir: string;
  from?: string;
  until?: string;
  jobs: number;
  independentStories: boolean;
  base?: string;
  push: boolean;
  dry: boolean;
  repairs: number;
  state?: string;
  wt?: string;
  gates?: string;
  rules?: string;
  model?: string;
  effort?: string;
  agent: "headless" | "session";
}

/** The skill's folder: this file is <skill>/scripts/run/driver.ts. */
const skillDir = decodeURIComponent(new URL("../..", import.meta.url).pathname).replace(/\/$/, "");
/** What the workflow is started as, and where the plugin's rules for its agents are. */
const WORKFLOW = "speckit:phase";
const PLUGIN_RULES = `${skillDir}/references/agent-rules.md`;

function parseArgs(argv: string[]): Options | "help" {
  const o: Partial<Options> = {
    jobs: 2,
    independentStories: false,
    push: true,
    dry: false,
    repairs: 1,
    agent: "headless",
  };
  const value = (i: number) => {
    if (argv[i + 1] === undefined) throw new Usage(`${argv[i]} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = (): string => value(i++);
    switch (a) {
      case "--from":
        o.from = v();
        break;
      case "--until":
        o.until = v();
        break;
      case "--jobs":
        o.jobs = Number(v());
        break;
      case "--independent-stories":
        o.independentStories = true;
        break;
      case "--base":
        o.base = v();
        break;
      case "--no-push":
        o.push = false;
        break;
      case "--dry-run":
        o.dry = true;
        break;
      case "--repairs":
        o.repairs = Number(v());
        break;
      case "--state-dir":
        o.state = v();
        break;
      case "--worktree":
        o.wt = v();
        break;
      case "--gates":
        o.gates = v();
        break;
      case "--rules":
        o.rules = v();
        break;
      case "--model":
        o.model = v();
        break;
      case "--effort":
        o.effort = v();
        break;
      case "--agent": {
        const m = v();
        if (m !== "headless" && m !== "session") throw new Usage("--agent takes headless or session");
        o.agent = m;
        break;
      }
      case "-h":
      case "--help":
        return "help";
      default:
        if (a.startsWith("-")) throw new Usage(`unknown option ${a} (see --help)`);
        if (o.featureDir) throw new Usage(`one feature directory, please (got ${o.featureDir} and ${a})`);
        o.featureDir = a.replace(/\/+$/, "");
    }
  }
  if (!o.featureDir) throw new Usage("usage: driver.ts <featureDir> [options] (see --help)");
  if (!Number.isInteger(o.repairs) || o.repairs! < 0) throw new Usage("--repairs takes a number");
  if (!Number.isInteger(o.jobs) || o.jobs! < 1) throw new Usage("--jobs takes a number of 1 or more");
  return o as Options;
}

// ---- processes ----

/**
 * The children still running, so a signal can stop all of their work: process groups (negative
 * numbers) where setsid is installed, and otherwise the children themselves.
 */
const groups = new Set<number>();
let setsid: boolean | null = null;

interface Ran {
  code: number;
  out: string;
  err: string;
}

/**
 * Runs a command. With `log`, its output goes to that file (appended) instead of being returned.
 * With `group`, it runs in its own session where setsid is installed (Linux), so stopping the
 * driver stops everything it started; elsewhere only the command itself is stopped.
 */
async function sh(
  cmd: string,
  args: string[],
  o: { cwd?: string; env?: Record<string, string>; log?: string; errLog?: string; group?: boolean } = {},
): Promise<Ran> {
  const toFile = o.log !== undefined;
  if (o.group && setsid === null) setsid = await have("setsid");
  const [prog, argv] = o.group && setsid ? ["setsid", [cmd, ...args]] : [cmd, args];
  const child = new Deno.Command(prog, {
    args: argv,
    cwd: o.cwd,
    env: o.env,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const stopAt = setsid ? -child.pid : child.pid;
  if (o.group) groups.add(stopAt);
  try {
    if (toFile) {
      const out = await Deno.open(o.log!, { create: true, append: true });
      const err = o.errLog ? await Deno.open(o.errLog, { create: true, append: true }) : null;
      await Promise.all([
        child.stdout.pipeTo(out.writable),
        err ? child.stderr.pipeTo(err.writable) : child.stderr.pipeTo(
          (await Deno.open(o.log!, { create: true, append: true })).writable,
        ),
      ]);
      return { code: (await child.status).code, out: "", err: "" };
    }
    const r = await child.output();
    const dec = new TextDecoder();
    return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
  } finally {
    if (o.group) groups.delete(stopAt);
  }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await sh("git", args, { cwd });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} (in ${cwd}): ${r.err.trim() || r.out.trim()}`);
  return r.out.trim();
}

async function gitOk(cwd: string, ...args: string[]): Promise<boolean> {
  return (await sh("git", args, { cwd })).code === 0;
}

/** Whether a program is on the PATH, or with args, whether running it with them succeeds. */
async function have(cmd: string, ...args: string[]): Promise<boolean> {
  try {
    const r = args.length ? await sh(cmd, args) : await sh("bash", ["-c", 'command -v "$0"', cmd]);
    return r.code === 0;
  } catch {
    return false;
  }
}

const exists = (p: string) => {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * Replays a phase's own commits onto `onto` in place of the merge that put the phase on top of
 * the stack, so each layer is linear on the one below and a rebase of the stack has nothing to
 * resolve again (a rebase drops merge commits, and the resolutions in them).
 *
 * The merge, which passed the gate, is the answer. At each conflict, a file that no later commit
 * of the phase changes takes its version from the merge; and the replayed tree must be the
 * merge's, so the gate's result still holds. Otherwise the branch goes back to the merge, and
 * this returns why; null when the branch is linear.
 */
async function linearize(dir: string, onto: string): Promise<string | null> {
  const merged = await git(dir, "rev-parse", "HEAD");
  const tree = await git(dir, "rev-parse", "HEAD^{tree}");
  const gitDir = await git(dir, "rev-parse", "--absolute-git-dir");
  const back = async (why: string) => {
    if (exists(`${gitDir}/rebase-merge`) || exists(`${gitDir}/rebase-apply`)) {
      await sh("git", ["rebase", "--abort"], { cwd: dir });
    }
    await git(dir, "reset", "--quiet", "--hard", merged);
    return why;
  };
  const env = { GIT_EDITOR: "true" };
  let r = await sh("git", ["rebase", "--quiet", onto], { cwd: dir, env });
  for (let stops = 0; r.code !== 0; stops++) {
    if (!exists(`${gitDir}/rebase-merge`) || stops > 1000) {
      return await back(`git rebase ${onto}: ${(r.err || r.out).trim()}`);
    }
    const conflicted = (await git(dir, "diff", "--name-only", "--diff-filter=U")).split("\n").filter(Boolean);
    const later = new Set<string>();
    const todo = Deno.readTextFileSync(`${gitDir}/rebase-merge/git-rebase-todo`);
    for (const m of todo.matchAll(/^(?:p|pick)\s+([0-9a-f]+)/gm)) {
      for (const f of (await git(dir, "show", "--name-only", "--format=", m[1])).split("\n")) {
        if (f) later.add(f);
      }
    }
    const blocked = conflicted.filter((f) => later.has(f));
    if (blocked.length) {
      return await back(
        `a later commit of the phase also changes ${blocked.join(", ")}, where its replay conflicts`,
      );
    }
    for (const f of conflicted) {
      if (await gitOk(dir, "cat-file", "-e", `${merged}:${f}`)) await git(dir, "checkout", merged, "--", f);
      else await git(dir, "rm", "--quiet", "--force", "--", f);
    }
    // A commit whose changes the layers below already hold has nothing left once resolved.
    const nothing = await gitOk(dir, "diff", "--cached", "--quiet", "HEAD");
    r = await sh("git", ["rebase", nothing ? "--skip" : "--continue"], { cwd: dir, env });
  }
  if (await git(dir, "rev-parse", "HEAD^{tree}") !== tree) {
    return await back("its replayed commits do not give the files the gate passed");
  }
  return null;
}

/** `path` relative to `root`, read lexically ("." and ".." resolved); null when it is outside. */
function relativeTo(root: string, path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const abs = `/${parts.join("/")}`;
  if (abs === root) return "";
  return abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : null;
}

/** The repository's own files for a run, relative to its root. */
const GATES = ".specify/deliver/gates.json";
const RULES = ".specify/deliver/agent-rules.md";

// ---- the run ----

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed === "help") {
    console.log(HELP);
    return 0;
  }
  const o = parsed;
  const cwd = Deno.cwd();
  const top = await sh("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (top.code !== 0) throw new Usage("not in a git repository");
  const root = top.out.trim();
  const abs = o.featureDir.startsWith("/") ? o.featureDir : `${cwd}/${o.featureDir}`;
  const featureDir = relativeTo(root, abs);
  if (featureDir === null || featureDir === "") {
    throw new Usage(`${o.featureDir} is not a folder inside the repository`);
  }
  const feature = featureDir.split("/").pop()!;
  const home = `${root}/.speckit-deliver`;
  const state = o.state ?? `${home}/${feature}`;
  const wt = o.wt ?? `${home}/worktrees/${feature}`;
  // The gates file: the one named, or the repository's own when it has one. Without either, only
  // the built-in checks gate a step.
  if (o.gates && !exists(o.gates)) throw new Usage(`no gates file ${o.gates}`);
  const gatesFile = o.gates ?? (exists(`${root}/${GATES}`) ? `${root}/${GATES}` : null);
  let gatesCfg: {
    env?: Record<string, string>;
    redGate?: "warn" | "require" | "off";
    red?: string[];
    gates?: Record<string, string[]>;
    notCode?: { test: string; gate: string };
    preflight?: string[];
    whileRunning?: string[];
  } = {};
  if (gatesFile) {
    try {
      gatesCfg = JSON.parse(Deno.readTextFileSync(gatesFile));
    } catch (e) {
      throw new Usage(`${gatesFile} is not JSON: ${(e as Error).message}`);
    }
  }
  // The rules every agent of the run reads first: the plugin's, then the repository's.
  if (o.rules && !exists(o.rules)) throw new Usage(`no rules file ${o.rules}`);
  const absolute = (p: string) => (p.startsWith("/") ? p : `${cwd}/${p}`);
  const repoRules = o.rules ? absolute(o.rules) : exists(`${root}/${RULES}`) ? `${root}/${RULES}` : null;
  const rules = [PLUGIN_RULES, ...(repoRules ? [repoRules] : [])];
  let baseBranch = o.base;
  if (!baseBranch) {
    const head = await sh("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { cwd: root });
    baseBranch = head.code === 0 && head.out.trim().startsWith("origin/") ? head.out.trim().slice(7) : "main";
  }
  const baseName: string = baseBranch;
  const gateCommands = (kind: string) => gatesCfg.gates?.[kind] ?? gatesCfg.gates?.default ?? [];
  const kindOf = (s: Step) => (s.step === "tests" ? "tests" : s.kind);
  const tasksPath = `${featureDir}/tasks.md`;
  const pad = (n: number) => String(n).padStart(2, "0");
  const slug = (p: { story: string | null; kind: string }) =>
    (p.story ?? (p.kind === "other" ? "phase" : p.kind)).toLowerCase();
  const branchOf = (p: { n: number; story: string | null; kind: string }) => `${feature}-p${pad(p.n)}-${slug(p)}`;

  // ---- where the run stands: the stack, and the phases that have a branch ----
  const stackFile = `${state}/stack.json`;
  const stack: { phase: number; branch: string }[] = exists(stackFile)
    ? JSON.parse(Deno.readTextFileSync(stackFile))
    : [];
  const saveStack = () => Deno.writeTextFileSync(stackFile, JSON.stringify(stack, null, 2) + "\n");
  const trunk = o.push && !o.dry ? `origin/${baseName}` : baseName;
  const stackTop = () => stack.length ? stack[stack.length - 1].branch : trunk;
  /**
   * What a phase's branch starts from and must hold before it joins: the stack's top, or the
   * trunk once the top is merged into it (the owner merged the layers below, and the trunk may
   * have moved on since), so that a phase is never pushed without the trunk's later changes.
   * A layer merged by squash is not an ancestor of the trunk, and is not seen here.
   */
  const joinTop = async () => {
    const top = stackTop();
    return top !== trunk && (await gitOk(root, "merge-base", "--is-ancestor", top, trunk)) ? trunk : top;
  };

  const branches = new Map<number, string>(); // phase number → its local branch
  for (
    const ref of (await git(root, "for-each-ref", "--format=%(refname:short)", `refs/heads/${feature}-p*`))
      .split("\n").filter(Boolean)
  ) {
    const m = new RegExp(`^${feature.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-p(\\d+)-`).exec(ref);
    if (m) branches.set(Number(m[1]), ref);
  }
  const show = async (rev: string) => {
    const r = await sh("git", ["show", `${rev}:${tasksPath}`], { cwd: root });
    return r.code === 0 ? r.out : null;
  };

  if (o.push && !o.dry) {
    const f = await sh("git", ["fetch", "--quiet", "origin", baseName], { cwd: root });
    if (f.code !== 0) throw new Usage(`could not fetch ${baseName} from origin: ${f.err.trim()}`);
  }
  if (!(await gitOk(root, "rev-parse", "--verify", "--quiet", `${trunk}^{commit}`))) {
    throw new Usage(`no branch ${trunk}`);
  }
  let base = await show(stackTop());
  if (base === null && o.dry && exists(`${root}/${tasksPath}`)) base = Deno.readTextFileSync(`${root}/${tasksPath}`);
  if (base === null) {
    throw new Usage(
      o.dry
        ? `no ${tasksPath}: take the feature to tasks first (Spec Kit's tasks command)`
        : `${tasksPath} is not on ${trunk}: take the feature to tasks and merge that first, or pass --base <branch>`,
    );
  }
  const own = new Map<number, string>();
  for (const [n, b] of branches) {
    const md = await show(b);
    if (md !== null) own.set(n, md);
  }
  const inStack = new Set(stack.map((s) => s.branch));
  const pending = [...branches].filter(([, b]) => !inStack.has(b)).map(([n]) => n);
  const needsOpts = { independentStories: o.independentStories };
  let plan: PlannedPhase[];
  try {
    plan = planPhases(overlay(base, own), { from: o.from, until: o.until, pending, ...needsOpts });
  } catch (e) {
    throw new Usage((e as Error).message);
  }

  if (o.dry) {
    const from = stack.length ? `the stack's top, ${stackTop()}` : `${trunk}`;
    console.log(
      `Plan for ${featureDir} (tasks.md read from ${from}${
        own.size ? ", and each phase's own branch" : ""
      }), trunk ${baseName}, ` +
        `${o.push ? "one stacked pull request per phase" : "no push"}, up to ${o.jobs} phase${
          o.jobs > 1 ? "s" : ""
        } at once:`,
    );
    console.log(
      gatesFile
        ? `Gate commands from ${gatesFile}.`
        : `No gates file (${GATES}): only the built-in checks gate a step (a clean tree, every task ticked with its commit or deferred).`,
    );
    const byN = new Map(plan.map((p) => [p.n, p]));
    for (const p of plan) {
      // Only what it waits for directly: a phase its other needs already wait for is left out.
      const direct = p.waitFor.filter((q) =>
        !p.waitFor.some((x) => x !== q && (byN.get(x)?.waitFor ?? []).includes(q))
      );
      const after = direct.length ? `after phase ${direct.join(", ")}` : "starts at once";
      if (!p.steps.length) {
        console.log(`  ${`${p.n}-join`.padEnd(9)} ${branchOf(p).padEnd(34)} (finished; joins the stack)`);
      }
      for (const s of p.steps) {
        console.log(
          `  ${s.id.padEnd(9)} ${branchOf(p).padEnd(34)} ${s.groups.map((g) => g.join("+")).join(" > ")}`,
        );
        if (s === p.steps[0]) console.log(`              ${after}`);
        for (const c of gateCommands(kindOf(s))) console.log(`              gate: ${c}`);
      }
    }
    const waves: number[][] = [];
    const done = new Set<number>();
    while (done.size < plan.length) {
      const wave = plan.filter((p) => !done.has(p.n) && p.waitFor.every((q) => done.has(q))).map((p) => p.n);
      waves.push(wave);
      wave.forEach((n) => done.add(n));
    }
    if (plan.length) {
      console.log(`Waves (phases that may run at once): ${waves.map((w) => w.join(" ")).join(" | ")}`);
    }
    const here = exists(`${root}/${tasksPath}`) ? Deno.readTextFileSync(`${root}/${tasksPath}`) : null;
    if (here !== null && here !== base && !stack.length) {
      console.log(
        `Note: this checkout's ${tasksPath} differs from ${trunk}'s, and the run reads ${trunk}'s. ` +
          `Merge the change first, or pass --base <branch>.`,
      );
    }
    return 0;
  }

  if (!plan.length) {
    console.log(`speckit deliver: ${featureDir} has no open tasks in the phases asked for; nothing to do`);
    return 0;
  }
  const claude = Deno.env.get("SPECKIT_CLAUDE") ?? "claude";
  if (o.agent === "headless" && !(await have(claude))) throw new Usage(`${claude} is not installed`);
  if (o.push) {
    if (!(await have("gh"))) throw new Usage("gh is not installed (or pass --no-push)");
    if (!(await have("gh", "stack", "--help"))) {
      throw new Usage(
        "the gh stack extension is not installed: gh extension install github/gh-stack (or pass --no-push)",
      );
    }
  }

  Deno.mkdirSync(state, { recursive: true });
  // The default state folder ignores itself, so no repository has to list it in its .gitignore.
  if (!o.state || !o.wt) {
    Deno.mkdirSync(home, { recursive: true });
    if (!exists(`${home}/.gitignore`)) Deno.writeTextFileSync(`${home}/.gitignore`, "*\n");
  }
  const lock = await Deno.open(`${state}/lock`, { create: true, write: true });
  if (!(await lock.tryLock(true))) {
    throw new Usage(`another run is already delivering ${feature} (lock: ${state}/lock)`);
  }

  // ---- the log and the tracker ----
  const worktrees = new Map<number, string>(); // phase → its worktree, once it has one
  const render = async () => {
    const top = (await show(stackTop())) ?? base!;
    const live = new Map<number, string>(own);
    for (const [n, dir] of worktrees) {
      try {
        live.set(n, Deno.readTextFileSync(`${dir}/${tasksPath}`));
      } catch { /* not there yet */ }
    }
    let log: Event[] = [];
    try {
      log = parseLog(Deno.readTextFileSync(`${state}/log.jsonl`));
    } catch { /* no log yet */ }
    const s = deriveState(feature, overlay(top, live), log, needsOpts);
    Deno.mkdirSync(`${state}/artifact`, { recursive: true });
    Deno.writeTextFileSync(`${state}/state.json`, JSON.stringify(s, null, 2) + "\n");
    Deno.writeTextFileSync(`${state}/tracker.html`, renderHtml(s, { refresh: 15 }));
    Deno.writeTextFileSync(`${state}/artifact/index.html`, renderHtml(s));
  };
  // One event at a time, so lines and redraws never interleave.
  let logging = Promise.resolve();
  const log = (event: Event["event"], fields: Partial<Omit<Event, "ts" | "event">> = {}) => {
    const e: Record<string, unknown> = { ts: new Date().toISOString().replace(/\.\d+Z$/, "Z"), event };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== "") e[k] = v;
    logging = logging.then(async () => {
      Deno.writeTextFileSync(`${state}/log.jsonl`, JSON.stringify(e) + "\n", { append: true });
      await render();
      const what = [fields.step ?? (fields.phase !== undefined ? `phase ${fields.phase}` : ""), fields.detail]
        .filter(Boolean).join(": ");
      console.log(`[${new Date().toTimeString().slice(0, 8)}] ${event}${what ? ` ${what}` : ""}`);
    });
    return logging;
  };

  let signalled = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    Deno.addSignalListener(sig, () => {
      if (signalled) return;
      signalled = true;
      for (const pid of groups) {
        try {
          Deno.kill(pid, "SIGTERM");
        } catch { /* already gone */ }
      }
      log("stop", { detail: `stopped by ${sig}` }).finally(() => Deno.exit(1));
    });
  }

  // ---- one phase ----
  // phase → its lane, from its start until it has joined the stack (lib.ts freeLane).
  const lanes = new Map<number, number>();
  const envFor = (n: number): Record<string, string> => ({
    SPECKIT_FEATURE: feature,
    SPECKIT_PHASE: pad(n),
    ...expandEnv(gatesCfg.env ?? {}, {
      feature,
      phase: pad(n),
      lane: String(lanes.get(n) ?? 0),
      worktrees: wt.startsWith("/") ? wt : `${root}/${wt}`,
    }),
  });

  /**
   * Runs the speckit:phase workflow for one step, a repair or a merge repair, in the phase's
   * worktree, and waits for it to end. `id` names its files in the state folder ("3-impl",
   * "3-impl.repair-1", "3-impl.merge"). Returns the agent_done line's detail. What the agents
   * did is the gate's to judge, so a run that failed or said nothing only says so here.
   */
  const runWorkflow = async (s: Step, dir: string, id: string, repair?: string): Promise<string> => {
    const payload = { featureDir, step: s.id, groups: s.groups, rules, ...(repair ? { repair } : {}) };
    if (o.agent === "session") return await requestWorkflow(s, dir, id, payload);
    const out = `${state}/${id}.claude.json`;
    const args = [
      "-p",
      // The JSON is last, so a stand-in can read it from the first "{" on.
      `Run the ${WORKFLOW} workflow with the Workflow tool, wait until it has finished, and reply with the value ` +
      `it returned and nothing else. Do no other work, and do not fix anything yourself. Pass exactly this JSON ` +
      `object as its args (an object, not a string): ${JSON.stringify(payload)}`,
      "--output-format",
      "json",
      "--permission-mode",
      "auto",
      "--allowedTools",
      "Workflow",
    ];
    if (o.model) args.push("--model", o.model);
    if (o.effort) args.push("--effort", o.effort);
    Deno.writeTextFileSync(out, "");
    // No ceiling on the wait for the workflow: a phase can take hours.
    const r = await sh(claude, args, {
      cwd: dir,
      env: { ...envFor(s.phase), CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" },
      log: out,
      errLog: `${out}.err`,
      group: true,
    });
    if (r.code !== 0) {
      console.log(`speckit deliver: claude exited ${r.code} for step ${s.id} (see ${out}.err); the gate decides`);
    }
    try {
      const j = JSON.parse(Deno.readTextFileSync(out));
      return `cost $${Math.round((j.total_cost_usd ?? 0) * 100) / 100}`;
    } catch {
      return "no result";
    }
  };

  /**
   * --agent session: asks the session that started the driver to run the workflow, and waits
   * for its answer, however long it takes. The request is written whole before it is logged,
   * and the session creates the done file only after the result, so neither side reads a file
   * half written. A request left from an earlier run is replaced.
   */
  const requestWorkflow = async (
    s: Step,
    dir: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<string> => {
    const reqDir = `${state}/requests`;
    Deno.mkdirSync(reqDir, { recursive: true });
    const request = `${reqDir}/${id}.json`;
    const result = `${state}/${id}.workflow.json`;
    const done = `${reqDir}/${id}.done`;
    for (const f of [done, result]) {
      if (exists(f)) Deno.removeSync(f);
    }
    const body = {
      id,
      workflow: WORKFLOW,
      args: { ...payload, worktree: dir, env: envFor(s.phase) },
      result,
      done,
    };
    Deno.writeTextFileSync(`${request}.tmp`, JSON.stringify(body, null, 2) + "\n");
    Deno.renameSync(`${request}.tmp`, request);
    await log("workflow_request", { phase: s.phase, step: s.id, detail: request });
    while (!exists(done)) await new Promise((r) => setTimeout(r, 1000));
    Deno.renameSync(request, `${reqDir}/${id}.answered.json`);
    try {
      return workflowSummary(JSON.parse(Deno.readTextFileSync(result)));
    } catch {
      return "no result";
    }
  };

  /** The gate of one step, in the phase's worktree. Returns the reason it failed, or null. */
  const gate = async (
    s: Step,
    dir: string,
    out: string,
    afterMerge = false,
  ): Promise<{ reason: string | null; warning: string | null; times: string }> => {
    const g = await gateRun(s, dir, out, afterMerge);
    return { reason: g.reason, warning: g.warning, times: g.times.join("; ") };
  };
  const gateRun = async (
    s: Step,
    dir: string,
    out: string,
    afterMerge: boolean,
  ): Promise<{ reason: string | null; warning: string | null; times: string[] }> => {
    const times: string[] = [];
    Deno.writeTextFileSync(out, "");
    const write = (t: string) => Deno.writeTextFileSync(out, t + "\n", { append: true });
    const status = await git(dir, "status", "--porcelain");
    if (status) {
      write(`GATE: uncommitted changes are left in the worktree:\n${status}`);
      return { reason: `uncommitted changes left after step ${s.id}`, warning: null, times };
    }
    if (exists(`${await git(dir, "rev-parse", "--absolute-git-dir")}/MERGE_HEAD`)) {
      write("GATE: a merge is still in progress in the worktree");
      return { reason: `a merge is left unfinished after step ${s.id}`, warning: null, times };
    }
    const subjects = (await git(dir, "log", "--format=%s", `${trunk}..HEAD`)).split("\n").filter(Boolean);
    const check = checkStep(Deno.readTextFileSync(`${dir}/${tasksPath}`), s.tasks, subjects);
    if (!check.ok) {
      write(`GATE: tasks of step ${s.id} are not finished:\n${check.problems.join("\n")}`);
      return { reason: check.problems.join("; "), warning: null, times };
    }
    const env = envFor(s.phase);
    // One gate command, with its time in the gate file and in the log line.
    const run = async (cmd: string, label = "GATE") => {
      write(`${label}: $ ${cmd}`);
      const t0 = performance.now();
      const code = (await sh("bash", ["-c", cmd], { cwd: dir, env, log: out, group: true })).code;
      const secs = Math.round((performance.now() - t0) / 1000);
      write(`GATE: exit ${code} after ${secs} s: ${cmd}`);
      times.push(`${cmd} ${secs} s`);
      return code;
    };
    // A phase that changed nothing the gates file's notCode test counts as code gets the cheaper
    // gate it names. Never a tests step (its gate is already the cheap one, and the red check
    // follows), and never the gate after a merge, which runs everything.
    let kind = kindOf(s);
    const nc = gatesCfg.notCode;
    if (nc && !afterMerge && s.step !== "tests" && gatesCfg.gates?.[nc.gate]) {
      const test = nc.test.replaceAll("{trunk}", trunk);
      if ((await sh("bash", ["-c", test], { cwd: dir, env })).code === 0) {
        write(`GATE: nothing changed since ${trunk} is code (the gates file's notCode): the "${nc.gate}" gate`);
        kind = nc.gate;
      }
    }
    for (const cmd of gateCommands(kind)) {
      if ((await run(cmd)) !== 0) return { reason: `\`${cmd}\` failed`, warning: null, times };
    }
    if (s.step === "tests" && (gatesCfg.redGate ?? "warn") !== "off") {
      let red = false;
      // One failure is enough: the rest of the list is not run.
      for (const cmd of gatesCfg.red ?? []) {
        if ((await run(cmd, "GATE (expected to fail)")) !== 0) {
          red = true;
          break;
        }
      }
      if (!red) {
        if (gatesCfg.redGate === "require") {
          return {
            reason: `the new tests of step ${s.id} pass before the implementation exists`,
            warning: null,
            times,
          };
        }
        return { reason: null, warning: "no new test fails before the implementation", times };
      }
    }
    return { reason: null, warning: null, times };
  };

  /** The gate, with up to --repairs repair runs. Returns the reason the step stopped, or null. */
  const gateWithRepairs = async (s: Step, dir: string, tag = ""): Promise<string | null> => {
    const id = s.id;
    const out = `${state}/${id}${tag}.gate.txt`;
    for (let attempt = 0;; attempt++) {
      const g = await gate(s, dir, out, tag !== "");
      if (g.reason === null) {
        if (g.warning) await log("gate_warn", { phase: s.phase, step: id, detail: g.warning });
        await log("gate_pass", { phase: s.phase, step: id, times: g.times });
        return null;
      }
      await log("gate_fail", { phase: s.phase, step: id, detail: g.reason, times: g.times });
      if (attempt >= o.repairs) {
        return `step ${id}: ${g.reason} (after ${attempt} repair run${attempt === 1 ? "" : "s"})`;
      }
      const failed = `${state}/${id}${tag}.gate.failed-${attempt + 1}.txt`;
      Deno.copyFileSync(out, failed);
      await log("repair_start", { phase: s.phase, step: id, detail: `repair run ${attempt + 1}` });
      await runWorkflow(s, dir, `${id}${tag}.repair-${attempt + 1}`, failed);
    }
  };

  const runPhase = async (p: PlannedPhase, dir: string): Promise<string | null> => {
    for (const s of p.steps) {
      await log("step_start", { phase: p.n, step: s.id, branch: branchOf(p), detail: s.tasks.join(" ") });
      const detail = await runWorkflow(s, dir, s.id);
      await log("agent_done", { phase: p.n, step: s.id, detail });
      const stopped = await gateWithRepairs(s, dir);
      if (stopped) return stopped;
    }
    return null;
  };

  /** A worktree for the phase: the one its branch is checked out in, or a new one. */
  const worktreeFor = async (p: PlannedPhase): Promise<string> => {
    const branch = branchOf(p);
    await git(root, "worktree", "prune");
    const list = await git(root, "worktree", "list", "--porcelain");
    let dir: string | null = null;
    let path = "";
    for (const line of list.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice(9);
      if (line === `branch refs/heads/${branch}`) dir = path;
    }
    if (!dir) {
      dir = `${wt}-p${pad(p.n)}`;
      if (branches.has(p.n)) await git(root, "worktree", "add", "--quiet", dir, branch);
      else await git(root, "worktree", "add", "--quiet", "-b", branch, dir, await joinTop());
    }
    if (await git(dir, "status", "--porcelain")) {
      throw new Error(`the worktree ${dir} has uncommitted changes; commit or remove them, then run again`);
    }
    return dir;
  };

  /**
   * Pushes a phase's branch and gives it a pull request. Returns why it could not, or null.
   * `gh stack link` takes the whole stack, bottom to top, and refuses fewer than two branches,
   * so the bottom layer is pushed and opened as a draft against the trunk by itself; the next
   * layer's link makes the stack on GitHub.
   */
  const publish = async (branch: string, dir: string): Promise<string | null> => {
    if (!stack.length) return alone(branch, dir);
    // The layers below by pull request number: gh finds a branch's pull request among the
    // open ones only, and the owner may have merged the bottom of the stack by now. A layer
    // whose number cannot be read goes by its branch.
    const below: { ref: string; merged: boolean }[] = [];
    for (const s of stack) {
      const v = await sh("gh", [
        "pr",
        "view",
        s.branch,
        "--json",
        "number,state",
        "--jq",
        '"\\(.number) \\(.state)"',
      ], {
        cwd: dir,
      });
      const [num, st] = v.code === 0 ? v.out.trim().split(" ") : [];
      below.push({ ref: /^\d+$/.test(num ?? "") ? num : s.branch, merged: st === "MERGED" });
    }
    const link = (refs: string[]) => sh("gh", ["stack", "link", "--base", baseName, ...refs, branch], { cwd: dir });
    let linked = await link(below.map((b) => b.ref));
    if (linked.code === 0) return null;
    // A merged pull request stays in a stack it was linked into, and is named on every link
    // after, since leaving it out would remove it from the stack, which GitHub refuses. But
    // GitHub refuses to add one that was merged before it was ever linked (a bottom layer the
    // owner merged while it stood alone), and refuses merged layers that sit in an older stack
    // beside open ones in another ("PRs belong to multiple stacks"). The merged layers'
    // commits are on the trunk, so then the stack goes on with the open layers only.
    if (/has been merged|belong to multiple stacks/.test(linked.err) && below.some((b) => b.merged)) {
      const open = below.filter((b) => !b.merged).map((b) => b.ref);
      if (!open.length) return alone(branch, dir);
      linked = await link(open);
      if (linked.code === 0) return null;
    }
    return `gh stack link: ${linked.err.trim()}`;
  };

  /** Pushes a branch and opens it as a draft against the trunk, by itself. */
  const alone = async (branch: string, dir: string): Promise<string | null> => {
    const pushed = await sh("git", ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], { cwd: dir });
    if (pushed.code !== 0) return `git push: ${pushed.err.trim()}`;
    if ((await sh("gh", ["pr", "view", branch, "--json", "number"], { cwd: dir })).code === 0) return null;
    const made = await sh("gh", [
      "pr",
      "create",
      "--draft",
      "--base",
      baseName,
      "--head",
      branch,
      "--title",
      branch,
      "--body",
      "Opened by the speckit plugin's deliver skill.",
    ], { cwd: dir });
    return made.code === 0 ? null : `gh pr create: ${made.err.trim()}`;
  };

  /** Puts a phase that passed on top of the stack, and pushes it. Returns why it could not, or null. */
  const join = async (p: PlannedPhase, dir: string): Promise<string | null> => {
    const branch = branchOf(p);
    const topBranch = await joinTop();
    const last = p.steps[p.steps.length - 1] ??
      {
        id: `${p.n}-all`,
        phase: p.n,
        title: p.title,
        kind: p.kind,
        story: p.story,
        step: "all",
        tasks: [],
        groups: [],
        lastOfPhase: true,
      } as Step;
    if (!(await gitOk(dir, "merge-base", "--is-ancestor", topBranch, "HEAD"))) {
      await log("merge_start", { phase: p.n, step: last.id, detail: `merging ${topBranch} into ${branch}` });
      const m = await sh("git", [
        "merge",
        "--no-ff",
        "--no-edit",
        "-m",
        `Merge ${topBranch} into ${branch} (speckit deliver: put the phase on top of the stack)`,
        topBranch,
      ], { cwd: dir });
      if (m.code !== 0) {
        const conflicted = await git(dir, "diff", "--name-only", "--diff-filter=U");
        const note = `${state}/${last.id}.merge.gate.txt`;
        Deno.writeTextFileSync(
          note,
          `GATE: this phase ran beside others, and its branch must now sit on top of the stack.\n` +
            `The driver ran \`git merge ${topBranch}\` in this worktree, and git stopped with conflicts in:\n` +
            `${conflicted || "(git named no file)"}\n\n` +
            `The merge is still in progress. Resolve each conflict so that the work of both sides is kept ` +
            `(the other side holds phases that passed their own gates), run the checks that cover the files, ` +
            `and finish with \`git commit --no-edit\`. Do not abort the merge, rebase or reset.\n\n${m.out}${m.err}`,
        );
        await log("repair_start", {
          phase: p.n,
          step: last.id,
          detail: "resolving merge conflicts with the stack",
        });
        await runWorkflow(last, dir, `${last.id}.merge`, note);
        if (exists(`${await git(dir, "rev-parse", "--absolute-git-dir")}/MERGE_HEAD`)) {
          await sh("git", ["merge", "--abort"], { cwd: dir });
          return `phase ${p.n}: the merge of ${topBranch} into ${branch} had conflicts that were not resolved`;
        }
      }
      if (!(await gitOk(dir, "merge-base", "--is-ancestor", topBranch, "HEAD"))) {
        return `phase ${p.n}: ${branch} does not hold ${topBranch} after the merge`;
      }
      const stopped = await gateWithRepairs(last, dir, ".merged");
      if (stopped) return `phase ${p.n}, after merging the stack: ${stopped}`;
      const kept = await linearize(dir, topBranch);
      if (kept) {
        await log("gate_warn", {
          phase: p.n,
          step: last.id,
          detail: `the merge with the stack is kept, so a rebase of the stack will meet its conflicts again: ${kept}`,
        });
      }
    } else if (!p.steps.length) {
      // A phase that was finished before this run started (a run stopped between its last
      // step and its join, or its gate failed with every task ticked): no gate of this run
      // has seen the branch, so it is gated as after a merge before it is pushed.
      const stopped = await gateWithRepairs(last, dir, ".join");
      if (stopped) return `phase ${p.n}, finished before this run: ${stopped}`;
    }
    if (o.push) {
      const why = await publish(branch, dir);
      if (why) return `phase ${p.n} passed its gate, but its pull request could not be pushed (${why})`;
    }
    stack.push({ phase: p.n, branch });
    saveStack();
    if (o.push) await describePr(p, branch);
    return null;
  };

  const describePr = async (p: PlannedPhase, branch: string) => {
    const view = await sh("gh", ["pr", "view", branch, "--json", "number,url"], { cwd: root });
    if (view.code !== 0) return;
    const { number, url } = JSON.parse(view.out) as { number: number; url: string };
    await render();
    const ps = JSON.parse(Deno.readTextFileSync(`${state}/state.json`)).phases.find((x: { n: number }) => x.n === p.n);
    const summary = ps
      ? `${ps.done} of ${ps.total} tasks ticked` +
        (ps.deferred.length
          ? `; left for a person: ${
            ps.deferred.map((d: { id: string; reason: string }) => `${d.id} (${d.reason})`).join("; ")
          }`
          : "")
      : "";
    const body = `Phase ${p.n} of \`${tasksPath}\`: ${p.title}.

${summary}.

Delivered by the speckit plugin's deliver skill: each task is one commit whose subject starts with its id. The driver's gate passed on this branch before it was pushed (a clean tree, every task ticked with its commit or deferred with a reason, then ${
      gatesFile
        ? `the gate commands of \`${gatesFile.startsWith(`${root}/`) ? gatesFile.slice(root.length + 1) : gatesFile}\``
        : "no gate command, since the repository has no gates file"
    }). Phases that ran at the same time join the stack in the order they passed: the layers below were merged into this one and the gate ran again, then this phase's commits were replayed onto the layer below in place of the merge, giving the same files, so the branch is linear and a rebase of the stack has no conflicts to resolve again. When they could not be replayed exactly, a commit "Merge … into ${branch}" is kept instead.

This pull request is one layer of a stack: review and merge the layers from the bottom up.

🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
    // The REST call, not `gh pr edit`: gh's GraphQL edit fails on any repository once it reads
    // the retired Projects (classic) cards, and leaves the title and the description unset.
    const edited = await sh("gh", [
      "api",
      "--method",
      "PATCH",
      `repos/{owner}/{repo}/pulls/${number}`,
      "-f",
      `title=${feature}: Phase ${p.n}, ${p.title.replace(/ \(.*$/, "")}`,
      "-f",
      `body=${body}`,
    ], { cwd: root });
    await log("phase_pr", { phase: p.n, branch, pr: number, url });
    if (edited.code !== 0) {
      await log("gate_warn", {
        phase: p.n,
        detail: `the title and description of pull request ${number} could not be set: ${
          (edited.err || edited.out).trim()
        }`,
      });
    }
  };

  // ---- the scheduler ----
  await log("run_start", {
    detail: `${plan.length} phase${plan.length === 1 ? "" : "s"}, ${
      plan.reduce((a, p) => a + p.steps.length, 0)
    } steps, up to ${o.jobs} at once, trunk ${baseName}`,
  });
  // The gates file's preflight: each line a command prints is a note for whoever watches the run
  // (what may put the machine to sleep, in this repository). A failing command stops nothing.
  const helperEnv = { ...envFor(0), SPECKIT_DRIVER_PID: String(Deno.pid) };
  for (const cmd of gatesCfg.preflight ?? []) {
    const r = await sh("bash", ["-c", cmd], { cwd: root, env: helperEnv });
    for (const line of r.out.split("\n").map((l) => l.trim()).filter(Boolean)) {
      await log("note", { detail: line });
    }
  }
  // The gates file's whileRunning: commands that run beside the driver for as long as it does
  // (keeping the machine awake, say). Each is its own process group where setsid is installed,
  // stopped when the run ends; SPECKIT_DRIVER_PID lets a command end by itself if the driver is
  // killed outright.
  const helpers: number[] = [];
  for (const cmd of gatesCfg.whileRunning ?? []) {
    if (setsid === null) setsid = await have("setsid");
    const child = new Deno.Command(setsid ? "setsid" : "bash", {
      args: setsid ? ["bash", "-c", cmd] : ["-c", cmd],
      cwd: root,
      env: helperEnv,
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    child.unref();
    const stopAt = setsid ? -child.pid : child.pid;
    groups.add(stopAt);
    helpers.push(stopAt);
  }
  const stopHelpers = () => {
    for (const pid of helpers) {
      try {
        Deno.kill(pid, "SIGTERM");
      } catch { /* already gone */ }
      groups.delete(pid);
    }
  };
  // A sleeping machine stops the running time and not the clock: say so in the log, since
  // whatever ran across the sleep (a timing, a test that waits) is not verified by it.
  let clockAt = Date.now(), runningAt = performance.now();
  Deno.unrefTimer(setInterval(() => {
    const clock = Date.now(), running = performance.now();
    const slept = sleptSeconds(clock - clockAt, running - runningAt);
    clockAt = clock;
    runningAt = running;
    if (slept) {
      log("note", {
        detail: `the machine slept or froze for about ${
          Math.round(slept / 60)
        } min, until now: what was running across it is not verified`,
      });
    }
  }, 20_000));
  const passed = new Set<number>();
  const started = new Set<number>();
  const running = new Map<number, Promise<{ n: number; stopped: string | null }>>();
  const failures: string[] = [];
  const byN = new Map(plan.map((p) => [p.n, p]));
  const fail = async (n: number, reason: string) => {
    failures.push(reason);
    await log("phase_fail", { phase: n, detail: reason });
  };
  for (;;) {
    for (
      const n of readyPhases(plan, {
        passed,
        started,
        running: running.size,
        jobs: o.jobs,
        stopping: failures.length > 0,
      })
    ) {
      started.add(n);
      const p = byN.get(n)!;
      let dir: string;
      try {
        dir = await worktreeFor(p);
      } catch (e) {
        await fail(n, `phase ${n}: ${(e as Error).message}`);
        continue;
      }
      lanes.set(n, freeLane(lanes.values()));
      worktrees.set(n, dir);
      running.set(
        n,
        runPhase(p, dir).then(
          (stopped) => ({ n, stopped }),
          (e) => ({ n, stopped: `phase ${n}: ${(e as Error).message}` }),
        ),
      );
    }
    if (!running.size) break;
    const { n, stopped } = await Promise.race(running.values());
    running.delete(n);
    if (stopped) {
      lanes.delete(n);
      await fail(n, stopped);
      continue;
    }
    let joined: string | null;
    try {
      joined = await join(byN.get(n)!, worktrees.get(n)!);
    } catch (e) {
      joined = `phase ${n}: ${(e as Error).message}`;
    }
    lanes.delete(n);
    if (joined) await fail(n, joined);
    else passed.add(n);
  }
  const left = plan.filter((p) => !started.has(p.n)).map((p) => p.n);
  if (failures.length) {
    await log("stop", {
      detail: failures.join("; ") + (left.length ? ` (not started: phase ${left.join(", ")})` : ""),
    });
    stopHelpers();
    console.error(`speckit deliver: stopped: ${failures.join("; ")}`);
    console.error(`  log and gate output: ${state}`);
    return 1;
  }
  await log("run_end");
  stopHelpers();
  console.log(`\nspeckit deliver: every planned phase of ${featureDir} passed its gate.`);
  const s = JSON.parse(Deno.readTextFileSync(`${state}/state.json`)) as {
    phases: { deferred: { id: string; reason: string }[] }[];
  };
  const deferred = s.phases.flatMap((p) => p.deferred);
  console.log(
    deferred.length
      ? `Left for a person:\n${deferred.map((d) => `  ${d.id}: ${d.reason}`).join("\n")}`
      : "No task is deferred.",
  );
  console.log(`Stack, bottom to top: ${stack.map((x) => x.branch).join(" ") || "(empty)"}`);
  console.log(`Tracker: ${state}/tracker.html`);
  return 0;
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (e) {
    console.error(`speckit deliver: ${(e as Error).message}`);
    Deno.exit(e instanceof Usage ? 2 : 1);
  }
}
