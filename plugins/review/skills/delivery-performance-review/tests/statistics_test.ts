import { assertEquals } from "@std/assert";
import { percentile, roundEven, summarize } from "../scripts/ci-timings/statistics.ts";

Deno.test("nearest rank summary and midpoint-to-even rounding", () => {
  assertEquals(summarize([]), { count: 0, min: 0, median: 0, p90: 0, max: 0, mean: 0 });
  assertEquals(summarize([4, 1, 3, 2]), { count: 4, min: 1, median: 2, p90: 4, max: 4, mean: 2.5 });
  assertEquals(percentile([1, 2, 3], 0), 1);
  assertEquals(percentile([1, 2, 3], 1), 3);
  assertEquals([0.5, 1.5, 2.5, -0.5, -1.5, -2.5].map((v) => roundEven(v)), [0, 2, 2, 0, -2, -2]);
  assertEquals(roundEven(55.000000000001, 6), 55);
});
Deno.test("Summarize_UsesNearestRankPercentiles_AndEvenCountTakesTheLowerMiddle", () => {
  assertEquals(summarize([5, 1, 4, 2, 3]), { count: 5, min: 1, median: 3, p90: 5, max: 5, mean: 3 });
  assertEquals(summarize([10, 20, 30, 40]).median, 20);
});
