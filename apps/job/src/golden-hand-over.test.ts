import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { goldenFile, inNameOrder, SCENARIOS, todaysHandOver } from "./test-golden.ts";

// What update-schedule hands to send-email stays byte-identical (ADR 0019, issue #7): for each
// saved feed, the run writes the golden hand-over. #12 points this at the in-process copy.

test.each(SCENARIOS)(
  "a $name copy hands over the golden hand-over",
  async (scenario) => {
    const golden = await readFile(goldenFile(scenario), "utf8");
    expect(`${inNameOrder(await todaysHandOver(scenario))}\n`).toBe(golden);
  },
  60_000,
);
