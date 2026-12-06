// Whole send-email runs after a copy, in this process (ADR 0020, #28): main.ts's wiring
// (send-email-steps.ts) with the memory in a memory bucket and the fake outbox. The golden
// emails check what one run sends; these check what the memory carries from run to run.

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryBucket, WroteFirst } from "@kmcdc/cloud";
import { SEND_EMAIL, UPDATE_SCHEDULE } from "@kmcdc/domain";
import { savedSchedule } from "@kmcdc/mailer";
import { afterEach, beforeEach, expect, test } from "vitest";
import { sendEmail } from "./send-email.ts";
import { sendEmailSteps } from "./send-email-steps.ts";
import { fixClock } from "./test-freeze-clock.ts";
import { GOLDEN } from "./test-golden.ts";
import { MAIL_NOW, mailerEnv } from "./test-golden-mail.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const RUN = "changed";

let work: string;
let restore: () => void;
beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "send-email-run-"));
  restore = fixClock(MAIL_NOW);
});
afterEach(async () => {
  restore();
  await rm(work, { recursive: true, force: true });
});

async function stage() {
  const bucket = memoryBucket({
    [UPDATE_SCHEDULE.handOver(RUN)]: {
      text: await readFile(path.join(GOLDEN, `${RUN}.hand-over.json`), "utf8"),
      generation: "1",
    },
  });
  const lines: string[] = [];
  const steps = sendEmailSteps({
    bucket,
    bucketName: "gs://test-state",
    env: mailerEnv(work, MAIL_NOW),
    root: ROOT,
    schedule: savedSchedule(path.join(GOLDEN, "inputs/site/v2/feed/latest.json")),
    mail: () => Promise.reject(new Error("no email by name in these runs")),
    log: (line) => lines.push(line),
  });
  return { bucket, steps, lines };
}

/** The emails the fake outbox wrote since last asked, by their file names less the time. */
async function outbox(): Promise<string[]> {
  const dir = path.join(work, "outbox");
  const files = (await readdir(dir).catch(() => [])).sort();
  await Promise.all(files.map((f) => rm(path.join(dir, f))));
  return files.map((f) => f.replace(/^[^-]*-[^-]*-[^-]*-[^-]*-[^-]*-[^-]*-/, ""));
}

test("a run sends what is due and keeps the memory; the next run that day reads it", async () => {
  const { bucket, steps, lines } = await stage();
  expect(await sendEmail(steps, { run: RUN })).toBe(0);
  expect(await outbox()).toEqual([
    "duplicate-events-1-listed-twice.eml",
    "fp-dates-oct-18-2026-oct-18-2026.eml",
    "ttp-dates.eml",
  ]);
  expect(bucket.files[SEND_EMAIL.state]).toBeDefined();
  expect(bucket.files[SEND_EMAIL.websiteAtLastChangesEmail]).toBeDefined();
  expect(lines).toContain("Mail memory kept in gs://test-state");

  const state = bucket.files[SEND_EMAIL.state]?.generation;
  expect(await sendEmail(steps, { run: RUN })).toBe(0);
  // The dates went out already today; Duplicate events goes after every copy that finds any.
  expect(await outbox()).toEqual(["duplicate-events-1-listed-twice.eml"]);
  // Nothing new to remember at the same moment, so nothing is written back.
  expect(bucket.files[SEND_EMAIL.state]?.generation).toBe(state);
});

test("when another run kept the memory first, this run fails rather than overwrite it", async () => {
  const { bucket, steps } = await stage();
  const afterCopy = steps.afterCopy;
  steps.afterCopy = async (copy, memory) => {
    await bucket.write(SEND_EMAIL.state, "{}\n", "0"); // the other run
    return afterCopy(copy, memory);
  };
  await expect(sendEmail(steps, { run: RUN })).rejects.toThrow(WroteFirst);
  expect(bucket.files[SEND_EMAIL.state]?.text).toBe("{}\n");
});
