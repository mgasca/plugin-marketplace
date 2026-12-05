// Runs the plugin's workflows/code.js with stubbed Workflow hooks, so its reviewer selection,
// validation, cap sharing and verdicts are checked without model calls.
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";

const SCRIPT = fromFileUrl(new URL("../../../workflows/code.js", import.meta.url));

type Opts = { agentType?: string; label?: string; phase?: string; schema?: Record<string, unknown> };
type Call = { prompt: string; opts: Opts };
type Answer = (call: Call) => unknown;
// deno-lint-ignore no-explicit-any
type Result = any;
type Finding = { file: string; line: number; claim: string; severity: string; reproduced: boolean };

// pipeline(items, ...stages): each item flows through the stages on its own, a later stage getting
// (previous result, item); an item whose stage throws becomes null. parallel(thunks): all at once.
const pipeline = (items: unknown[], ...stages: ((...a: unknown[]) => unknown)[]) =>
  Promise.all(items.map(async (item) => {
    try {
      let value: unknown = await stages[0]!(item);
      for (const stage of stages.slice(1)) value = await stage(value, item);
      return value;
    } catch {
      return null;
    }
  }));
const parallel = (thunks: (() => unknown)[]) =>
  Promise.all(thunks.map(async (thunk) => {
    try {
      return await thunk();
    } catch {
      return null;
    }
  }));

async function run(args: unknown, answer: Answer): Promise<{ result: Result; calls: Call[]; logs: string[] }> {
  const source = (await Deno.readTextFile(SCRIPT)).replace(/^export const meta/m, "const meta");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const body = new AsyncFunction("args", "agent", "parallel", "pipeline", "phase", "log", source);
  const calls: Call[] = [];
  const logs: string[] = [];
  const agent = (prompt: string, opts: Opts) => {
    const call = { prompt, opts };
    calls.push(call);
    return Promise.resolve(answer(call));
  };
  const result = await body(args, agent, parallel, pipeline, () => {}, (m: string) => logs.push(m));
  return { result, calls, logs };
}

const finding = (file: string, severity = "high"): Finding => ({
  file,
  line: 1,
  claim: `claim in ${file}`,
  severity,
  reproduced: false,
});
const reviewerCalls = (calls: Call[]) => calls.filter((c) => c.opts.phase === "Review").map((c) => c.opts.agentType);
const skepticCalls = (calls: Call[]) => calls.filter((c) => c.opts.phase === "Verify");
const noFindings: Answer = ({ opts }) => opts.phase === "Review" ? { findings: [], summary: "none" } : null;
const DEFAULTS = [
  "review:correctness-reviewer",
  "review:performance-reviewer",
  "review:security-reviewer",
  "review:test-reviewer",
  "review:simplicity-reviewer",
];

Deno.test("default set: correctness, performance, security, test and simplicity", async () => {
  const { result, calls } = await run(undefined, noFindings);
  assertEquals(reviewerCalls(calls), DEFAULTS);
  assertEquals(result.cap, 60);
  assertEquals(result.agents, 5);
  assertEquals(result.reviewers.map((r: Result) => r.status), [
    "reported",
    "reported",
    "reported",
    "reported",
    "reported",
  ]);
  assertEquals([result.confirmed, result.refuted, result.unexamined], [[], [], []]);
});

Deno.test("reviewers replaces the set and accepts short, -reviewer and full names", async () => {
  const { calls } = await run(
    {
      reviewers: [
        "security",
        "arch-drift-reviewer",
        "review:decision-reviewer",
        "security",
        " docs-drift ",
        "simplicity",
      ],
    },
    noFindings,
  );
  assertEquals(reviewerCalls(calls), [
    "review:security-reviewer",
    "review:arch-drift-reviewer",
    "review:decision-reviewer",
    "review:docs-drift-reviewer",
    "review:simplicity-reviewer",
  ]);
});

Deno.test("add and remove adjust the default set; other namespaces pass through", async () => {
  const { calls, logs } = await run(
    { add: ["accessibility", "my-plugin:api-reviewer"], remove: ["performance", "compatibility"] },
    noFindings,
  );
  assertEquals(reviewerCalls(calls), [
    "review:correctness-reviewer",
    "review:security-reviewer",
    "review:test-reviewer",
    "review:simplicity-reviewer",
    "review:accessibility-reviewer",
    "my-plugin:api-reviewer",
  ]);
  assert(logs.some((l) => l.includes("review:compatibility-reviewer was not in the set")), logs.join("\n"));
});

Deno.test("invalid args return reasons and start no agent", async () => {
  const cases: [string, unknown][] = [
    ["unknown short name", { add: ["style"] }],
    ["unknown review: agent", { reviewers: ["review:skeptic"] }],
    ["bare unknown -reviewer", { reviewers: ["style-reviewer"] }],
    ["not a list", { reviewers: "security" }],
    ["empty name", { add: [""] }],
    ["empty reviewers", { reviewers: [] }],
    ["empty after remove", { reviewers: ["security"], remove: ["security"] }],
    ["cap not above reviewers", { cap: 4 }],
    ["cap not an integer", { cap: "60" }],
    // A prose or JSON-encoded string used to fall back to the default set without a word.
    ["prose string", "Review the branch. Reviewers: correctness, test, compatibility."],
    ["JSON-encoded string", '{"reviewers":["security"]}'],
    ["a list", ["security"]],
    ["unknown key", { reviewer: ["security"] }],
    ["unsupported key", { reviewers: ["security"], target: "origin/develop" }],
    ["base and range together", { base: "origin/develop", range: "a..b" }],
    ["base not a ref", { base: "origin/main; rm -rf ." }],
    ["base an option", { base: "--output=x" }],
    ["base a range", { base: "a..b" }],
    ["range without ..", { range: "ce4366e" }],
    ["range with ...", { range: "a...b" }],
    ["range from an option", { range: "--all..b" }],
  ];
  for (const [name, args] of cases) {
    const { result, calls } = await run(args, noFindings);
    assert(Array.isArray(result.invalid) && result.invalid.length > 0, `${name}: expected invalid`);
    assertEquals(calls.length, 0, `${name}: no agent should start`);
  }
});

Deno.test("base and range reach every reviewer and skeptic prompt, and the result", async () => {
  const oneFinding: Answer = ({ opts }) =>
    opts.phase === "Review" ? { findings: [finding("a.ts")], summary: "one" } : { refuted: false, reason: "holds" };
  const cases: [unknown, string[], string[]][] = [
    [undefined, ["origin/main"], ["ignore uncommitted"]],
    [{ base: "origin/develop" }, ["git merge-base HEAD origin/develop", "uncommitted and untracked"], ["origin/main"]],
    [{ range: "ce4366e..d21f935" }, ["git diff ce4366e d21f935", "ignore uncommitted", "git show d21f935:"], [
      "origin/main",
    ]],
    [{ range: "ce4366e.." }, ["git diff ce4366e HEAD", "ignore uncommitted"], ["origin/main", "git show"]],
  ];
  for (const [args, has, hasNot] of cases) {
    const { result, calls } = await run(args, oneFinding);
    const reviewer = calls.find((c) => c.opts.phase === "Review")!;
    const skeptic = skepticCalls(calls)[0]!;
    for (const text of has) {
      assert(reviewer.prompt.includes(text), `${JSON.stringify(args)} reviewer: ${text}\n${reviewer.prompt}`);
      assert(skeptic.prompt.includes(text), `${JSON.stringify(args)} skeptic: ${text}\n${skeptic.prompt}`);
      assert(result.scope.includes(text), `${JSON.stringify(args)} scope: ${text}\n${result.scope}`);
    }
    for (const text of hasNot) {
      assert(!reviewer.prompt.includes(text), `${JSON.stringify(args)} reviewer should not say: ${text}`);
    }
  }
});

Deno.test("verdicts: two declines confirm, two refutations refute, under two answers stays unexamined", async () => {
  const votes: Record<string, (boolean | null)[]> = {
    "a.ts": [false, false, true],
    "b.ts": [true, true, false],
    "c.ts": [false, null, null],
  };
  const lenses = ["true", "reproduces", "matters"];
  const { result, calls } = await run({ reviewers: ["correctness"] }, ({ opts }) => {
    if (opts.phase === "Review") {
      return { findings: [finding("a.ts"), finding("b.ts"), finding("c.ts")], summary: "three" };
    }
    const [lens, file] = opts.label!.split(":");
    const vote = votes[file!]![lenses.indexOf(lens!)];
    return vote === null ? null : { refuted: vote, reason: `${lens} on ${file}` };
  });
  assertEquals(result.confirmed.map((f: Result) => f.file), ["a.ts"]);
  assertEquals(result.refuted.map((f: Result) => f.file), ["b.ts"]);
  assertEquals(result.unexamined.map((f: Result) => f.file), ["c.ts"]);
  assertEquals(result.confirmed[0].reviewer, "review:correctness-reviewer");
  assertEquals(result.agents, 1 + 3 + 3 + 1);
  for (const c of skepticCalls(calls)) {
    assertEquals(c.opts.agentType, "review:skeptic");
    assert(c.prompt.includes("Reviewer: review:correctness-reviewer"), "the skeptic is told which reviewer");
  }
});

Deno.test("a reviewer that returns nothing is reported and does not hold the others back", async () => {
  const { result } = await run({ reviewers: ["security", "test"] }, ({ opts }) => {
    if (opts.phase === "Review") {
      return opts.agentType === "review:security-reviewer" ? null : { findings: [finding("t.ts")], summary: "one" };
    }
    return { refuted: false, reason: "holds" };
  });
  assertEquals(result.reviewers.map((r: Result) => [r.role, r.status]), [
    ["review:security-reviewer", "returned nothing"],
    ["review:test-reviewer", "reported"],
  ]);
  assertEquals(result.confirmed.map((f: Result) => f.file), ["t.ts"]);
});

Deno.test("the cap keeps a fair share for reviewers still running and passes unused shares on", async () => {
  // Four reviewers, cap 28 → 24 skeptic slots; a share is 2 findings (6 slots) per reviewer.
  const many = (prefix: string) => Array.from({ length: 10 }, (_, i) => finding(`${prefix}${i}.ts`));
  const { result, calls } = await run(
    { reviewers: ["correctness", "performance", "security", "test"], cap: 28 },
    ({ opts }) => {
      if (opts.phase === "Review") {
        const role = opts.agentType!;
        const findings = role.includes("correctness") ? many("c") : role.includes("test") ? many("t") : [];
        return { findings, summary: "" };
      }
      return { refuted: false, reason: "holds" };
    },
  );
  const byRole = Object.fromEntries(result.reviewers.map((r: Result) => [r.role, [r.count, r.judged, r.pastCap]]));
  assertEquals(byRole["review:correctness-reviewer"], [10, 2, 8]); // three reviewers still running
  assertEquals(byRole["review:performance-reviewer"], [0, 0, 0]);
  assertEquals(byRole["review:security-reviewer"], [0, 0, 0]);
  assertEquals(byRole["review:test-reviewer"], [10, 6, 4]); // last back: the unused shares
  assertEquals(skepticCalls(calls).length, 24);
  assertEquals(result.agents, 28);
  assertEquals(result.unexamined.length, 12);
});

Deno.test("findings are judged most severe first within a reviewer", async () => {
  const { result } = await run({ reviewers: ["security"], cap: 4 }, ({ opts }) => {
    if (opts.phase === "Review") {
      return { findings: [finding("low.ts", "low"), finding("crit.ts", "critical")], summary: "" };
    }
    return { refuted: false, reason: "holds" };
  });
  assertEquals(result.confirmed.map((f: Result) => f.file), ["crit.ts"]);
  assertEquals(result.unexamined.map((f: Result) => f.file), ["low.ts"]);
});
