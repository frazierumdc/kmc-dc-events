// The golden emails and mail memory (issue #25, ADR 0020): what one send-email run sends and
// remembers, for a known hand-over, memory and schedule, at a fixed time. They were made from
// the send-email path as it was before ADR 0020 (send-email.ts with main.ts's wiring, starting
// packages/mailer/src/cli.ts as its own process). Every slice of ADR 0020 must keep them byte
// for byte; this module runs the path as it is now, and only it changes from slice to slice.
// Since #29 every run is in this process, through main.ts's wiring (send-email-steps.ts), with
// the memory in a memory bucket, as the job runs now (ADR 0020). They can no longer be
// remade: the code that made them is gone. The fixtures and how they were made: apps/job/test/golden/mail/README.md.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryBucket, type Stored } from "@kmcdc/cloud";
import { SEND_EMAIL, UPDATE_SCHEDULE } from "@kmcdc/domain";
import { LIST_SECRETS, savedSchedule } from "@kmcdc/mailer";
import { sendEmail, type SendEmailAsk } from "./send-email.ts";
import { sendEmailSteps } from "./send-email-steps.ts";
import { fixClock } from "./test-freeze-clock.ts";
import { GOLDEN } from "./test-golden.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
export const GOLDEN_MAIL = path.join(GOLDEN, "mail");
const INPUTS = path.join(GOLDEN_MAIL, "inputs");

/**
 * When every golden send-email run happens: Monday 12 October 2026, 8 AM in Washington, so
 * the program dates and KMC DC Events emails are due, and every email's "from 4 AM" has passed.
 */
export const MAIL_NOW = "2026-10-12T12:00:00.000Z";

/** Every multipart email's boundary, which is random in a real run. */
const BOUNDARY = "kmcdc-golden-boundary";

export interface MailScenario {
  name: string;
  /** After a copy: the golden hand-over (apps/job/test/golden/<handOver>.hand-over.json). */
  handOver?: "changed" | "same" | "failed";
  /** One email by name. */
  ask?: Omit<SendEmailAsk, "run">;
  /** The mail memory before the run, in apps/job/test/golden/mail/inputs/; none when absent. */
  state?: string;
  /** The website at the last Schedule changes email, in apps/job/test/golden/inputs/. */
  keptWebsite?: string;
  /** When the run happens; MAIL_NOW unless given. */
  now?: string;
  /** The published schedule, from the repository's root; the saved site's unless given. */
  schedule?: string;
}

export const MAIL_SCENARIOS: MailScenario[] = [
  // A changed copy, published, the day after copying failed: Works again, Schedule changes,
  // Duplicate events, both programs' dates, and any reminder due.
  {
    name: "changed",
    handOver: "changed",
    state: "state-failing.json",
    keptWebsite: "feed-published.json",
  },
  // The first run of all: no memory, so no Schedule changes, but this read is kept.
  { name: "changed-first", handOver: "changed" },
  // A same copy later the same morning: everything already went out today; nothing is sent.
  {
    name: "same",
    handOver: "same",
    state: "state-sent-today.json",
    keptWebsite: "feed-published.json",
  },
  // A failed copy: the Problem email, remembered.
  { name: "failed", handOver: "failed" },
  // KMC DC Events by its timer.
  { name: "events", ask: { email: "events", to: "list", scheduled: true } },
  // Friday 27 November, 4:07 AM, on the dev schedule of 17 October: the Foundation
  // Program's No class reminder for Sunday 29 November (as in packages/mailer's send.test.ts).
  {
    name: "reminder",
    handOver: "same",
    now: "2026-11-27T09:07:30.000Z",
    schedule: "packages/domain/fixtures/schedule-2026-10-17.json",
  },
];

export interface MailRun {
  /** The mailer's exit code. */
  code: number;
  /** Each email as the fake outbox wrote it, in the order sent, with the fixed boundary. */
  emails: { file: string; text: string }[];
  /** The mail memory after the run: its files and their text. */
  memory: Record<string, string>;
}

/** The send-email job's environment for the mailer, with nothing from this machine's .env. */
export function mailerEnv(work: string): Record<string, string> {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k, v]) => v !== undefined && !k.startsWith("MAIL") && !k.startsWith("GITHUB_"),
    ),
  ) as Record<string, string>;
  // Set, even when empty, so a .env at the repository root can't fill them in.
  const blank = Object.fromEntries(
    [...Object.values(LIST_SECRETS).flat(), "MAIL_FROM", "MAIL_SETTINGS", "PUBLISHED_URL"].map(
      (k) => [k, ""],
    ),
  );
  return {
    ...clean,
    ...blank,
    MAIL_ENV: "fake",
    MAIL_OUTBOX: path.join(work, "outbox"),
    // A placeholder, so the checkout's git remote is never read.
    GITHUB_REPOSITORY: "example-org/events-app",
    PROJECT: "example-project",
    REGION: "us-east4",
    RUN_URL: "https://console.cloud.google.com/run/jobs/executions/details/us-east4/send-email-x",
    INIT_CWD: ROOT,
  };
}

/** The memory's files, by their names in the golden folders. */
const MEMORY_FILES = [
  { name: "state.json", stored: SEND_EMAIL.state },
  { name: "website.json", stored: SEND_EMAIL.websiteAtLastChangesEmail },
] as const;

/**
 * One send-email run, as the job makes it now: in this process at the fixed time, through
 * main.ts's wiring, with the memory in a memory bucket.
 */
export async function mailRun(scenario: MailScenario): Promise<MailRun> {
  const work = await mkdtemp(path.join(tmpdir(), "golden-mail-"));
  try {
    const now = scenario.now ?? MAIL_NOW;
    // The memory before the run, in the bucket.
    const before: Record<string, string> = {};
    if (scenario.state)
      before["state.json"] = await readFile(path.join(INPUTS, scenario.state), "utf8");
    if (scenario.keptWebsite)
      before["website.json"] = await readFile(
        path.join(GOLDEN, "inputs", scenario.keptWebsite),
        "utf8",
      );
    const files: Record<string, Stored> = {};
    for (const { name, stored } of MEMORY_FILES) {
      const text = before[name];
      if (text === undefined) continue;
      files[stored] = { text, generation: "1" };
    }
    const run = scenario.handOver;
    if (run)
      files[UPDATE_SCHEDULE.handOver(run)] = {
        text: await readFile(path.join(GOLDEN, `${run}.hand-over.json`), "utf8"),
        generation: "1",
      };
    const bucket = memoryBucket(files);

    const env = mailerEnv(work);
    const schedule = scenario.schedule
      ? path.join(ROOT, scenario.schedule)
      : path.join(GOLDEN, "inputs/site/v2/feed/latest.json");
    const lines: string[] = [];
    const steps = sendEmailSteps({
      bucket,
      bucketName: "gs://golden-state",
      env,
      root: ROOT,
      schedule: savedSchedule(schedule),
      log: (line) => lines.push(line),
    });
    const ask: SendEmailAsk = run ? { run } : (scenario.ask ?? {});
    const restore = fixClock(now);
    let code: number;
    try {
      code = await sendEmail(steps, ask);
    } finally {
      restore();
    }

    // The outbox names each file by the time and subject; the log says which, in order.
    const written = lines.flatMap((line) => /: wrote (\S+\.eml) \(/.exec(line)?.[1] ?? []);
    if (new Set(written).size !== written.length)
      throw new Error(`Two emails were written to one file: ${written.join(", ")}`);
    const emails = await Promise.all(
      written.map(async (file, i) => ({
        file: `${String(i + 1).padStart(2, "0")}-${file.replace(/^[^-]*-[^-]*-[^-]*-[^-]*-[^-]*-[^-]*-/, "")}`,
        text: (await readFile(path.join(work, "outbox", file), "utf8")).replace(
          /kmcdc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
          BOUNDARY,
        ),
      })),
    );
    const memory: Record<string, string> = {};
    for (const { name, stored } of MEMORY_FILES) {
      const text = bucket.files[stored]?.text;
      if (text !== undefined) memory[name] = text;
    }
    return { code, emails, memory };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The run as files: each email, the memory, and the exit code. */
export function mailRunFiles(run: MailRun): Record<string, string> {
  const files: Record<string, string> = { "exit-code.txt": `${String(run.code)}\n` };
  for (const e of run.emails) files[`emails/${e.file}`] = e.text;
  for (const [name, text] of Object.entries(run.memory)) files[`memory/${name}`] = text;
  return files;
}
