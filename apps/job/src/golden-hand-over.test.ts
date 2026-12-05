import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { goldenFile, SCENARIOS, scenarioHandOver } from "./test-golden.ts";

// What update-schedule hands to send-email stays byte-identical (ADR 0019, issue #7): for each
// saved feed, the run, with the copy and the publish in-process (#12), writes the golden
// hand-over, as the bucket gets it.

test.each(SCENARIOS)(
  "a $name copy hands over the golden hand-over",
  async (scenario) => {
    const golden = await readFile(goldenFile(scenario), "utf8");
    expect(`${await scenarioHandOver(scenario)}\n`).toBe(golden);
  },
  60_000,
);
