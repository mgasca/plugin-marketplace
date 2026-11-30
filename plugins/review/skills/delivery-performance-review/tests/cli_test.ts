import { assertEquals } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { parseOptions, usage } from "../scripts/ci-timings/ci-timings.ts";

const config = fromFileUrl(new URL("../deno.json", import.meta.url));
const script = fromFileUrl(new URL("../scripts/ci-timings/ci-timings.ts", import.meta.url));

Deno.test("CLI defaults and every argument", () => {
  assertEquals(parseOptions([]).options, { workflow: "ci.yml", runs: 40, superseded: false, jobNames: [] });
  const parsed = parseOptions([
    "--workflow",
    "x.yml",
    "--runs",
    "20",
    "--repo",
    "o/r",
    "--branch",
    "feature",
    "--created",
    "RANGE",
    "--job",
    "Frontend",
    "--job",
    "Backend",
    "--superseded",
  ]);
  assertEquals(parsed.options, {
    workflow: "x.yml",
    runs: 20,
    repo: "o/r",
    branch: "feature",
    created: "RANGE",
    jobNames: ["Frontend", "Backend"],
    superseded: true,
  });
});

Deno.test("CLI rejects unknown, missing and malformed arguments with the flag", () => {
  for (
    const args of [
      ["--unknown"],
      ["--runs"],
      ["--runs", "-1"],
      ["--runs", "1.5"],
      ["--runs", "2147483648"],
      ["--baseline"],
      ["--trend"],
    ]
  ) assertEquals(parseOptions(args).error, args[0]);
});

Deno.test("CLI exits 2 with the usage on a bad argument", async () => {
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["run", "--no-prompt", "--config", config, script, "--runs", "x"],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(result.code, 2);
  assertEquals(new TextDecoder().decode(result.stdout), "");
  assertEquals(new TextDecoder().decode(result.stderr), `unknown argument: --runs\n${usage}\n`);
});

Deno.test("CLI samples successful runs through gh and prints the job and step tables", async () => {
  const directory = await Deno.makeTempDir({ prefix: "ci-timings-cli-" });
  try {
    const gh = join(directory, "gh");
    await Deno.copyFile(new URL("fixtures/mock-gh.ts", import.meta.url), gh);
    await Deno.chmod(gh, 0o755);
    const result = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--no-prompt",
        "--config",
        config,
        "--allow-read",
        "--allow-write",
        "--allow-run",
        "--allow-env",
        script,
        "--repo",
        "o/r",
        "--runs",
        "2",
        "--job",
        "Frontend",
      ],
      env: {
        PATH: directory + ":" + dirname(Deno.execPath()) + ":" + (Deno.env.get("PATH") ?? ""),
        CI_TIMINGS_RESPONSES: fromFileUrl(new URL("fixtures/cli-responses.json", import.meta.url)),
      },
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(new TextDecoder().decode(result.stderr), "");
    assertEquals(result.code, 0);
    assertEquals(
      new TextDecoder().decode(result.stdout),
      await Deno.readTextFile(new URL("fixtures/sample-output.txt", import.meta.url)),
    );
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
