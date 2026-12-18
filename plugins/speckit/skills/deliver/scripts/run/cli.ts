// The file and clock side of lib.ts, for use by hand (the deliver skill reads one step's groups with it). The
// driver (driver.ts) uses lib.ts directly.
//
//   cli.ts plan <tasks.md> [--from <phase>] [--until <phase>]   the steps of a run, as JSON
//   cli.ts step <tasks.md> <step-id>                            one step ("3-tests"), as JSON
//   cli.ts check <tasks.md> <ids,comma,separated>               reads commit subjects on stdin
//   cli.ts event <state-dir> <event> [key=value ...]            appends one line to log.jsonl
//   cli.ts render <state-dir> <tasks.md> <feature>              writes state.json, tracker.html
//                                                               and artifact/index.html
import { checkStep, deriveState, type Event, parseLog, parseTasks, planSteps, renderHtml } from "./lib.ts";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
}

async function stdin(): Promise<string> {
  return await new Response(Deno.stdin.readable).text();
}

function readLog(dir: string): Event[] {
  try {
    return parseLog(Deno.readTextFileSync(`${dir}/log.jsonl`));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
}

async function main(args: string[]): Promise<number> {
  const [cmd, a, b, c] = args;
  switch (cmd) {
    case "plan": {
      const steps = planSteps(parseTasks(Deno.readTextFileSync(a)), {
        from: flag(args, "--from"),
        until: flag(args, "--until"),
      });
      console.log(JSON.stringify(steps));
      return 0;
    }
    case "step": {
      const step = planSteps(parseTasks(Deno.readTextFileSync(a))).find((s) => s.id === b);
      if (!step) {
        console.error(`no open step "${b}" in ${a}`);
        return 1;
      }
      console.log(JSON.stringify(step));
      return 0;
    }
    case "check": {
      const subjects = (await stdin()).split("\n").filter(Boolean);
      const result = checkStep(Deno.readTextFileSync(a), b.split(",").filter(Boolean), subjects);
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }
    case "event": {
      const e: Record<string, unknown> = { ts: new Date().toISOString().replace(/\.\d+Z$/, "Z"), event: b };
      for (const kv of args.slice(3)) {
        const i = kv.indexOf("=");
        const key = kv.slice(0, i), value = kv.slice(i + 1);
        if (value === "") continue;
        e[key] = key === "phase" || key === "pr" ? Number(value) : value;
      }
      Deno.mkdirSync(a, { recursive: true });
      Deno.writeTextFileSync(`${a}/log.jsonl`, JSON.stringify(e) + "\n", { append: true });
      return 0;
    }
    case "render": {
      const state = deriveState(c, Deno.readTextFileSync(b), readLog(a));
      Deno.mkdirSync(`${a}/artifact`, { recursive: true });
      Deno.writeTextFileSync(`${a}/state.json`, JSON.stringify(state, null, 2) + "\n");
      Deno.writeTextFileSync(`${a}/tracker.html`, renderHtml(state, { refresh: 15 }));
      Deno.writeTextFileSync(`${a}/artifact/index.html`, renderHtml(state));
      return 0;
    }
    default:
      console.error("usage: cli.ts plan|step|check|event|render ... (see the header of cli.ts)");
      return 2;
  }
}

if (import.meta.main) Deno.exit(await main(Deno.args));
