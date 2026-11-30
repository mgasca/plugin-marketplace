#!/usr/bin/env -S deno run --no-prompt --allow-read --allow-write --allow-run --allow-env
/** Sample GitHub Actions job and step durations, and the wait that superseded pull request runs cause. */
import { gh } from "./gh.ts";
import {
  firstJobsStarted,
  isSuccessful,
  jobsTable,
  type JobTiming,
  measurePair,
  minute,
  ordinal,
  pairRuns,
  parseJobs,
  parseRuns,
  stepsTable,
  type SupersededPair,
  supersededTable,
  supersessionSummary,
} from "./timings.ts";
export const usage =
  "usage: ci-timings [--workflow FILE] [--runs N] [--repo OWNER/NAME] [--branch NAME] [--created RANGE] [--job NAME]... [--superseded]";
export interface Options {
  workflow: string;
  runs: number;
  repo?: string;
  branch?: string;
  created?: string;
  superseded: boolean;
  jobNames: string[];
}
export function parseOptions(
  args: readonly string[],
): { options: Options; error?: never } | { options?: never; error: string } {
  const options: Options = { workflow: "ci.yml", runs: 40, superseded: false, jobNames: [] };
  const integer = (s: string) => /^\d+$/.test(s) && Number(s) <= 2147483647;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!, value = args[i + 1];
    if (arg === "--superseded") {
      options.superseded = true;
      continue;
    }
    if (value === undefined) return { error: arg };
    switch (arg) {
      case "--workflow":
        options.workflow = value;
        break;
      case "--repo":
        options.repo = value;
        break;
      case "--branch":
        options.branch = value;
        break;
      case "--created":
        options.created = value;
        break;
      case "--job":
        options.jobNames.push(value);
        break;
      case "--runs":
        if (!integer(value)) return { error: arg };
        options.runs = Number(value);
        break;
      default:
        return { error: arg };
    }
    i++;
  }
  return { options };
}
const print = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  while (offset < bytes.length) offset += await Deno.stdout.write(bytes.subarray(offset));
};
export async function main(args: readonly string[]): Promise<number> {
  const parsed = parseOptions(args);
  if (parsed.error !== undefined) {
    console.error("unknown argument: " + parsed.error);
    console.error(usage);
    return 2;
  }
  const o = parsed.options;
  const repoName = async () =>
    o.repo ?? (await gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim();
  const list = parseRuns(
    await gh([
      "run",
      "list",
      "--workflow",
      o.workflow,
      "--limit",
      String(o.runs * (o.superseded ? 5 : 2)),
      "--json",
      "databaseId,status,conclusion,createdAt,event,headBranch",
      ...(o.repo === undefined ? [] : ["--repo", o.repo]),
      ...(o.branch === undefined ? [] : ["--branch", o.branch]),
      ...(o.created === undefined ? [] : ["--created", o.created]),
    ]),
  );
  const repo = await repoName(),
    scope = (o.branch === undefined ? "" : ` on branch \`${o.branch}\``) +
      (o.created === undefined ? "" : ` created ${o.created}`);
  const cache = new Map<number, JobTiming[]>();
  const jobsOf = async (id: number) => {
    let jobs = cache.get(id);
    if (!jobs) {
      jobs = parseJobs(id, await gh(["api", `repos/${repo}/actions/runs/${id}/jobs?per_page=50`]));
      cache.set(id, jobs);
    }
    return jobs;
  };
  if (o.superseded) {
    const pairs: SupersededPair[] = [];
    for (const { cancelled, superseding } of pairRuns(list)) {
      if (pairs.length === o.runs) break;
      const pair = measurePair(cancelled, superseding, await jobsOf(cancelled.id), await jobsOf(superseding.id));
      if (pair) pairs.push(pair);
    }
    if (!pairs.length) {
      console.error(`no superseded pull request runs of ${o.workflow} in the last ${o.runs * 5} runs${scope}`);
      return 1;
    }
    const supersedingIds = new Set(pairs.map((pair) => pair.supersedingRunId)),
      first: number[] = [],
      all: number[] = [];
    for (
      const run of list.filter((run) =>
        run.event === "pull_request" && run.conclusion === "success" && !supersedingIds.has(run.id)
      ).slice(0, o.runs)
    ) {
      const jobs = await jobsOf(run.id);
      if (jobs.length) first.push((Math.min(...jobs.map((job) => job.startedAt)) - run.createdAt) / 1000);
      const started = firstJobsStarted(jobs);
      if (started !== null) all.push((started - run.createdAt) / 1000);
    }
    await print(
      `Sample: ${pairs.length} superseded pull request runs of \`${o.workflow}\` in ${repo}${scope}, superseded ${
        minute(pairs.at(-1)!.supersededAt)
      } to ${minute(pairs[0]!.supersededAt)}, and ${first.length} pull request runs that superseded nothing.\n\n` +
        supersessionSummary(pairs, first, all) + "\n" + supersededTable(pairs),
    );
    return 0;
  }
  const sample = list.filter(isSuccessful).slice(0, o.runs);
  if (!sample.length) {
    console.error(`no successful runs of ${o.workflow} in the last ${o.runs * 2} runs`);
    return 1;
  }
  const jobs: JobTiming[] = [];
  for (const run of sample) jobs.push(...await jobsOf(run.id));
  const events = [...new Set(sample.map((run) => run.event))].sort(ordinal);
  let output =
    `Sample: ${sample.length} successful runs of \`${o.workflow}\` in ${repo}${scope}, ${
      minute(sample.at(-1)!.createdAt)
    } to ${minute(sample[0]!.createdAt)} (events: ${events.join(", ")}).\n\n` + jobsTable(jobs);
  for (const name of o.jobNames) output += `\nSteps of \`${name}\`:\n\n` + stepsTable(jobs, name);
  await print(output);
  return 0;
}
if (import.meta.main) Deno.exit(await main(Deno.args));
