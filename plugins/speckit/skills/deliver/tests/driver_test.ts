// Runs tests/driver/run.sh: the driver end to end in temporary repositories, with stand-ins for
// claude and gh (no model call, no network). The script prints each failed expectation.
import { assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";

Deno.test("the driver, end to end with a stand-in for claude", async () => {
  const script = fromFileUrl(new URL("./driver/run.sh", import.meta.url));
  const { code, stdout, stderr } = await new Deno.Command("bash", { args: [script] }).output();
  const out = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr);
  assertEquals(code, 0, out);
});
