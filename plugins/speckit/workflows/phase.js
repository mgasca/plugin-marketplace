export const meta = {
  name: 'phase',
  description: "Run the open tasks of one step of a Spec Kit feature's tasks.md: [P] tasks in parallel, the rest in order, one commit per task",
  whenToUse: 'From the speckit:deliver skill, with the args of a request its driver wrote; from the driver headless; or by hand with { featureDir, step, groups }, where a step is "3-tests", "3-impl" or "1-all".',
  phases: [
    { title: 'Implement', detail: 'one agent per task; [P] runs in parallel' },
    { title: 'Commit', detail: 'tick and commit the tasks of a parallel group, one commit each' },
    { title: 'Repair', detail: "fix what the driver's gate reported" },
  ],
}

// Claude Code only: a Workflow tool script, shipped in the speckit plugin and started as
// speckit:phase. Invoking the speckit:deliver skill is the opt-in; its driver
// (skills/deliver/scripts/run/driver.ts) writes the args of every run.
//
// args: an object, or the same as a JSON string:
//   { featureDir, step, groups: string[][], repair?: '<file with the failed gate output>',
//     rules?: string[], worktree?: '<absolute path>', env?: { NAME: value } }
// featureDir is the feature's folder, repository-relative; step is "3-tests", "3-impl" or "1-all".
// groups are the step's open tasks in order, each run of [P] tasks as one group. The driver passes
// them, so no agent decides what the step holds; by hand, take them from
// `skills/deliver/scripts/run/cli.ts step <tasks.md> <step>`. A repair needs none.
// rules are files every agent reads first and is bound by: the plugin's rules for automated runs,
// then the repository's own. Without them, the repository's .specify/deliver/agent-rules.md is
// read when it exists.
// worktree is the phase's checkout when it is not the directory the agents start in (the
// session that started the driver runs this workflow from its own checkout): every agent is
// told to work there, and to export env in every shell command, as the driver's own processes
// get it.
// Returns { featureDir, step, passed, deferred, failed, commits, tasks, notRun }.

function readArgs(a) {
  if (a && typeof a === 'object') return a
  const s = String(a ?? '').trim()
  return s.startsWith('{') ? JSON.parse(s) : {}
}

const input = readArgs(args)
if (typeof input.featureDir !== 'string' || !input.featureDir || !/^\d+-(tests|impl|all)$/.test(input.step ?? '')) {
  throw new Error('speckit:phase needs args { featureDir, step, groups }, with a step such as 3-tests, 3-impl or 1-all')
}
const wt = input.worktree ? String(input.worktree).replace(/\/+$/, '') : null
if (wt && !wt.startsWith('/')) throw new Error('worktree must be an absolute path')
const env = input.env && typeof input.env === 'object' ? input.env : {}
for (const k of Object.keys(env)) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`env: ${k} is not a variable name`)
}
// A repository path as the agents must write it: absolute under the worktree when there is one.
const at = (p) => (wt ? `${wt}/${p}` : p)
const oneLine = (v) => typeof v === 'string' && v.length > 0 && !/[\r\n]/.test(v)
if (!oneLine(input.featureDir) || input.featureDir.startsWith('/') || input.featureDir.split('/').includes('..')) {
  throw new Error('featureDir must be a path inside the repository')
}
if (input.rules !== undefined && !(Array.isArray(input.rules) && input.rules.every(oneLine))) {
  throw new Error('rules must be a list of file paths')
}
if (input.repair !== undefined && !oneLine(input.repair)) throw new Error('repair must be a file path')
if (!input.repair && !Array.isArray(input.groups)) {
  throw new Error('groups is missing: pass the step\'s task groups, as the deliver skill\'s driver does')
}
const ruleFiles = input.rules?.length ? input.rules : [at('.specify/deliver/agent-rules.md')]
const READ_RULES = `First read ${ruleFiles.length > 1 ? 'each of these files that exists, in this order' : 'this file if it exists'}: ${ruleFiles.join(', ')}. ${ruleFiles.length > 1 ? 'They hold' : 'It holds'} the rules for automated delivery runs in this repository, and they bind you; where two disagree, the later file wins.`
const featureDir = String(input.featureDir).replace(/\/+$/, '')
const dir = at(featureDir)
const tasksMd = `${dir}/tasks.md`
const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`
const exports = Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')
const shellPrefix = [wt ? `cd ${quote(wt)}` : '', exports ? `export ${exports}` : ''].filter(Boolean).join(' && ')
const where = wt || exports
  ? `${wt ? `Your checkout is ${wt}, which is not the directory you start in. Work only there: every repository path in these instructions is under it, give file tools absolute paths under it, and never change a file outside it. ` : ''}Begin every shell command with \`${shellPrefix} && \`, so that ${wt ? 'git, builds and tests run in that checkout' : 'they run'} with the variables this run's rules expect${exports ? ` (${Object.keys(env).join(', ')})` : ''}.\n`
  : ''
const kind = input.step.split('-')[1]

const TASK_RESULT = {
  type: 'object',
  properties: {
    task: { type: 'string' },
    status: { type: 'string', enum: ['done', 'deferred', 'failed'] },
    summary: { type: 'string', description: 'One or two sentences: what was done, or why not.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Every file created, changed or deleted, repository-relative.' },
    commit: { type: 'string', description: 'The commit made for this task, or empty.' },
    checks: { type: 'array', items: { type: 'string' }, description: 'Each command run to check the work, with its result.' },
    notRun: { type: 'array', items: { type: 'string' }, description: 'Each check that was not run or not verified, with the reason.' },
  },
  required: ['task', 'status', 'summary', 'files'],
}

const STEP = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    groups: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
  },
  required: ['groups'],
}

const COMMITS = {
  type: 'object',
  properties: {
    commits: {
      type: 'array',
      items: {
        type: 'object',
        properties: { task: { type: 'string' }, commit: { type: 'string' }, subject: { type: 'string' } },
        required: ['task', 'commit'],
      },
    },
    problems: { type: 'array', items: { type: 'string' } },
  },
  required: ['commits'],
}

const common = `${where}You are delivering one task of a Spec Kit feature. The feature's documents are in ${dir}/ (spec.md, plan.md, tasks.md, and where present research.md, data-model.md, contracts/ and quickstart.md).
${READ_RULES}
Read the task's own line in ${tasksMd} and any notes under it, the "Conventions" section of that file if it has one, and only the parts of the other documents the task needs.`

const stepNote = kind === 'tests'
  ? `This is the "tests first" step of its phase. Write the tests the task names and nothing of the implementation. They are expected to fail (or not to compile) until the implementation step, so a failing new test is the right result here: say which tests fail and why in your summary. Do not make them pass by stubbing the behaviour, and do not mark them ignored.`
  : kind === 'impl'
  ? `This is the implementation step of its phase: the phase's tests were written in the step before. Make them pass by implementing the task. Never weaken, skip or delete a test to make it pass.`
  : `Where the task asks for tests, write them before the code they test.`

const outcome = (id) => `Outcomes:
- done: the task is finished as its line describes, and what you could check passes.
- deferred: the task, or a part without which it cannot be ticked, needs a person, the owner's approval, or something this run is not allowed to do. Do every part you can, then report deferred with the reason in one sentence.
- failed: you could not finish it. Say exactly what stopped you.
Never report done for work you did not do or could not check; list each check you did not run under notRun, with the reason. Return task "${id}".`

function soloPrompt(id) {
  return `${common}

Your task is ${id}, and only ${id}. Other tasks are done by other runs before or after you: leave their checkboxes and their code alone, except where ${id} itself says to change them.
${stepNote}

When the task is done:
1. Tick its checkbox in ${tasksMd} (\`- [ ]\` to \`- [x]\`), and add an indented note line under it only if a reader needs to know something the task line does not say (a check not run, a number measured).
2. Commit everything the task changed, tasks.md included, in one commit whose subject starts with "${id}: " and says what changed. Follow the repository's commit conventions otherwise. Do not push.
If the task is deferred: leave the checkbox unticked, add an indented line under it of the form "  - Deferred: <reason>" (or "  - Not verified (needs a person): <reason>"), and commit that with the subject "${id}: deferred, <reason in a few words>", together with any part of the work you did complete.
If the task failed: commit nothing half-done; leave the working tree as you found it, or say exactly what you left.

${outcome(id)}`
}

function groupPrompt(id, group) {
  return `${common}

Your task is ${id}, and only ${id}. It is marked [P]: ${group.filter((g) => g !== id).join(', ')} ${group.length > 2 ? 'are' : 'is'} being done at the same moment by other agents in this same checkout, on other files.
${stepNote}

Because you share the checkout:
- Do not run any git command that writes (add, commit, stash, checkout, restore, reset, switch), and do not edit ${tasksMd}. A later step ticks and commits your task from the list of files you return.
- Touch only the files ${id} needs. If you find you must change a file another of those tasks plainly owns, stop and report failed with the reason.
- A build or test run may see the other agents' half-written files. If a failure is in a file you did not write, rerun the narrowest command that covers your own work, and report what you saw.

Return every file you created, changed or deleted under files: the commit is made from that list, so a file you leave out is not committed.

${outcome(id)}`
}

function commitPrompt(results) {
  const lines = results.map((r) =>
    `- ${r.task} (${r.status}): ${r.summary}\n  files: ${r.files.length ? r.files.join(', ') : '(none)'}${r.status === 'deferred' ? '\n  It is deferred: leave its checkbox unticked and add the note described below.' : ''}`
  ).join('\n')
  return `${where}Several tasks of ${tasksMd} were just done in parallel in this checkout, and none is ticked or committed yet. ${READ_RULES} Then, for each task below, in the order given, make exactly one commit:

${lines}

For a done task: tick its checkbox in ${tasksMd} (\`- [ ]\` to \`- [x]\`), stage that hunk and the task's files only (git add of the named paths; deleted files too), and commit with a subject that starts with "<task id>: " and says what changed, taken from the summary.
For a deferred task: leave the checkbox unticked, add an indented line under it "  - Deferred: <reason>", and commit that line with any files listed, with the subject "<task id>: deferred, <reason in a few words>".
Stage tasks.md one task at a time (git add -p, or edit, add and commit one task before editing the next), so each commit holds one task's tick.
Do not change any other file's content, do not amend or rebase, and do not push. If \`git status\` still shows changes after the last commit, list each leftover path under problems rather than committing it to a task it does not belong to.
Return one entry per task with its commit hash and subject.`
}

// ---- repair: the driver's gate failed, and it hands back the output ----
if (input.repair) {
  phase('Repair')
  const r = await agent(
    `${where}The gate that follows step ${input.step} of ${tasksMd} failed. The driver script runs the gate, not an agent, and it will run it again after you. Its output is in ${input.repair}: read it first. ${READ_RULES}

Fix what the gate reports:
- a failing build, lint or test: fix the code. Never weaken, skip, ignore or delete a test, and never loosen a lint or coverage rule, to get the gate through. If a test is itself wrong, say so and why, and fix the test to say what the task's line asks.
- "not ticked": the task was not finished. Finish it, tick it and commit it with a subject starting with its id; or, if it needs a person, add "  - Deferred: <reason>" under it and commit that.
- "no commit subject starts with": the work is there but its commit is not named for the task. Do not rewrite history; if the work is uncommitted, commit it with the right subject, and otherwise make an empty commit "<task id>: see <hash>" naming the commit that holds it.
- uncommitted changes: commit each to the task it belongs to, or remove what is scratch.
- "The merge is still in progress": this phase ran beside others, and the driver merged the top of the stack into its branch, where git stopped with conflicts. Resolve each conflicted file so that both sides' work is kept (the other side holds phases that passed their own gates; read their tasks in ${tasksMd} to see what they meant), run the checks that cover those files, and finish with \`git commit --no-edit\`. Never abort the merge, rebase or reset, and never drop either side's change to make a conflict go away; if the two sides cannot both be kept, report failed and say what a person must decide.
${kind === 'tests' ? 'This is a "tests first" step: new tests failing because the implementation does not exist yet is expected and is not what the gate reports.' : ''}
Commit each fix with a subject that starts with the id of the task it belongs to, or with "Phase ${input.step.split('-')[0]} gate: " when it belongs to none. Do not push.
Return task "gate", status done when you believe the gate will pass, failed when it cannot be made to pass without a person (say what they must decide), and every command you ran under checks.`,
    { label: `repair:${input.step}`, phase: 'Repair', schema: TASK_RESULT },
  )
  return {
    featureDir,
    step: input.step,
    repair: true,
    passed: r && r.status === 'done' ? ['gate'] : [],
    deferred: [],
    failed: r && r.status === 'done' ? [] : ['gate'],
    commits: r && r.commit ? [r.commit] : [],
    tasks: r ? [r] : [],
    notRun: r ? (r.notRun ?? []) : ['the repair agent returned nothing'],
  }
}

// ---- the step's task groups ----
let groups = input.groups
groups = groups.filter((g) => Array.isArray(g) && g.length && g.every((id) => /^T\d+$/.test(id)))
if (!groups.length) {
  return { featureDir, step: input.step, passed: [], deferred: [], failed: [], commits: [], tasks: [], notRun: ['the step has no open tasks'] }
}

const tasks = []
const commits = []
const notRun = []
let stopped = null

for (const group of groups) {
  if (stopped) {
    notRun.push(...group.map((id) => `${id}: not started, because ${stopped} failed before it`))
    continue
  }
  if (group.length === 1) {
    const id = group[0]
    const r = await agent(soloPrompt(id), { label: id, phase: 'Implement', schema: TASK_RESULT })
    const res = r ?? { task: id, status: 'failed', summary: 'the agent returned nothing', files: [] }
    res.task = id
    tasks.push(res)
    if (res.commit) commits.push(res.commit)
    if (res.status === 'failed') stopped = id
    log(`${id}: ${res.status}`)
    continue
  }
  const results = (await parallel(group.map((id) => () =>
    agent(groupPrompt(id, group), { label: id, phase: 'Implement', schema: TASK_RESULT })
      .then((r) => ({ ...(r ?? { status: 'failed', summary: 'the agent returned nothing', files: [] }), task: id }))
  ))).map((r, i) => r ?? { task: group[i], status: 'failed', summary: 'the agent failed', files: [] })
  tasks.push(...results)
  const toCommit = results.filter((r) => r.status !== 'failed')
  if (toCommit.length) {
    const c = await agent(commitPrompt(toCommit), { label: `commit:${group.join('+')}`, phase: 'Commit', schema: COMMITS, effort: 'low' })
    for (const made of c?.commits ?? []) {
      commits.push(made.commit)
      const t = results.find((r) => r.task === made.task)
      if (t) t.commit = made.commit
    }
    for (const p of c?.problems ?? []) notRun.push(`commit of ${group.join(', ')}: ${p}`)
    if (!c) notRun.push(`commit of ${group.join(', ')}: the commit agent returned nothing`)
  }
  const bad = results.filter((r) => r.status === 'failed').map((r) => r.task)
  if (bad.length) stopped = bad.join(', ')
  log(`${group.join(', ')}: ${results.map((r) => r.status).join(', ')}`)
}

for (const t of tasks) for (const n of t.notRun ?? []) notRun.push(`${t.task}: ${n}`)

return {
  featureDir,
  step: input.step,
  passed: tasks.filter((t) => t.status === 'done').map((t) => t.task),
  deferred: tasks.filter((t) => t.status === 'deferred').map((t) => t.task),
  failed: tasks.filter((t) => t.status === 'failed').map((t) => t.task),
  commits,
  tasks,
  notRun,
}
