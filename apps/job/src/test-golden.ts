// The golden hand-overs (issue #7, ADR 0019): what the update-schedule job hands to send-email
// for a saved feed, at a fixed time, against a saved published site. They were made (#7) when
// each step was its own process; the job now calls the copy and the publish in-process (#12)
// and must hand over the same. `updateRun` is a whole run of the update path, main.ts's
// wiring (update-steps.ts) included, with the cloud in memory: a memory bucket, a saved feed,
// the saved site, and a fake Hosting.
//
//   node apps/job/src/test-golden.ts site   remakes the saved published site (rarely)
//
// The golden hand-overs aren't remade: see apps/job/test/golden/README.md.
//
// The fixtures and how they were made: apps/job/test/golden/README.md.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, cp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryBucket, type Stored } from "@kmcdc/cloud";
import { FEATURED_FILE, SnapshotV2, UPDATE_SCHEDULE, type FcmSend } from "@kmcdc/domain";
import {
  memoryPublishedSiteReader,
  noPublishedSiteReader,
  savedFeed,
  type FeedSource,
  type Hosting,
} from "@kmcdc/sync";
import { updateSchedule, type CopyResult, type UpdateScheduleOutcome } from "./update-schedule.ts";
import { updateScheduleSteps } from "./update-steps.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
export const GOLDEN = path.join(ROOT, "apps/job/test/golden");
const CLI = path.join(ROOT, "packages/sync/src/copy-cli.ts");
const CLOCK = path.join(import.meta.dirname, "test-freeze-clock.ts");

/** The time every golden copy runs at; the saved site was published the day before. */
export const NOW = "2026-10-08T12:00:00.000Z";
const SITE_PUBLISHED = "2026-10-07T12:00:00.000Z";

export interface Scenario {
  name: string;
  /** The feed, in apps/job/test/golden/inputs/. */
  feed: string;
  /** Compare with the saved published site, or with none. */
  site: "saved" | "none";
  expect: CopyResult;
}

export const SCENARIOS: Scenario[] = [
  { name: "changed", feed: "feed.json", site: "saved", expect: "changed" },
  { name: "same", feed: "feed-published.json", site: "saved", expect: "same" },
  { name: "failed", feed: "feed-malformed.json", site: "saved", expect: "failed" },
];

/** Runs copy-cli.ts at `now`, as its own process; its exit code. */
function copyCli(args: string[], now: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", CLOCK, CLI, ...args],
      { cwd: ROOT, env: { ...process.env, GOLDEN_NOW: now } },
      (error, _stdout, stderr) => {
        const code = error ? Number(error.code) : 0;
        if (code !== 0 && code !== 10 && code !== 1) console.error(stderr);
        resolve(code);
      },
    );
  });
}

/** The saved published site's schedule. */
export async function savedSite(): Promise<SnapshotV2> {
  const file = path.join(GOLDEN, "inputs/site/v2/feed/latest.json");
  return SnapshotV2.parse(JSON.parse(await readFile(file, "utf8")));
}

/** A Hosting with a live version of `liveFiles`; records what a publish sends and releases. */
export function fakeHosting(
  liveFiles: Map<string, string> = new Map(),
  fail?: keyof Hosting,
): Hosting & { populated: Map<string, string>; released: string[] } {
  const step = <T>(name: keyof Hosting, value: T) =>
    fail === name
      ? Promise.reject(new Error(`Hosting ${name} answered 503`))
      : Promise.resolve(value);
  const record = {
    populated: new Map<string, string>(),
    released: [] as string[],
  };
  return Object.assign(record, {
    live: () => step("live", { version: "sites/s/versions/live", config: {} }),
    files: () => step("files", liveFiles),
    createVersion: () => step("createVersion", "sites/s/versions/new"),
    populate: (_version: string, files: ReadonlyMap<string, string>) => {
      record.populated = new Map(files);
      return step("populate", { uploadUrl: "https://upload", required: [...files.values()] });
    },
    upload: () => step("upload", undefined),
    finalize: () => step("finalize", undefined),
    release: (_version: string, message: string) => {
      record.released.push(message);
      return step("release", undefined);
    },
  });
}

export interface RunInput {
  /** The website's events. */
  feed: FeedSource;
  /** The schedule on the site, or none. */
  published: SnapshotV2 | null;
  /** What the server's check says, "wix", or "" for the timer. */
  trigger?: string;
  /** featured.json in the bucket. */
  featured?: string;
  /** A Hosting step that fails. */
  hostingFails?: keyof Hosting;
  /** The stage has a live record. */
  live?: boolean;
}

export interface Run {
  outcome: UpdateScheduleOutcome;
  /** The hand-over as the bucket holds it; null when none was written. */
  handOver: string | null;
  bucket: Record<string, Stored>;
  hosting: ReturnType<typeof fakeHosting>;
  /** Versions written to the live record. */
  told: string[];
  /** Notifications sent. */
  sent: FcmSend[];
  started: number;
  log: string[];
}

const INDEX = '<html><head><title>x</title><meta name="description" content="x" /></head></html>';
const noPictures = { thumbnail: () => Promise.resolve(null), story: () => Promise.resolve(null) };

/** One whole update-schedule run at NOW, main.ts's wiring included, with the cloud in memory. */
export async function updateRun(input: RunInput): Promise<Run> {
  const bucket = memoryBucket(
    input.featured === undefined
      ? {}
      : { [FEATURED_FILE]: { text: input.featured, generation: "1", updated: NOW } },
  );
  const hosting = fakeHosting(new Map(), input.hostingFails);
  const siteFiles = new Map<string, string>([["/index.html", INDEX]]);
  if (input.published)
    siteFiles.set("/v2/feed/latest.json", `${JSON.stringify(input.published)}\n`);
  const run: Omit<Run, "outcome" | "handOver"> = {
    bucket: bucket.files,
    hosting,
    told: [],
    sent: [],
    started: 0,
    log: [],
  };
  const outcome = await updateSchedule(
    updateScheduleSteps({
      runName: "update-schedule-golden",
      bucket,
      feed: input.feed,
      published: input.published
        ? memoryPublishedSiteReader(input.published)
        : noPublishedSiteReader,
      hosting,
      site: (sitePath) => {
        const text = siteFiles.get(sitePath);
        return text === undefined
          ? Promise.reject(new Error(`Could not read ${sitePath} (404)`))
          : Promise.resolve(new TextEncoder().encode(text));
      },
      origin: "https://example.org",
      pictures: noPictures,
      ...(input.live
        ? {
            writeLiveVersion: (version: string) => {
              run.told.push(version);
              return Promise.resolve();
            },
          }
        : {}),
      sendMessage: (body) => {
        run.sent.push(body);
        return Promise.resolve(`projects/p/messages/${String(run.sent.length)}`);
      },
      startEmail: () => {
        run.started++;
        return Promise.resolve("send-email-golden");
      },
      now: () => new Date(NOW),
      log: (line) => run.log.push(line),
    }),
    input.trigger ?? "",
  );
  const handOver = bucket.files[UPDATE_SCHEDULE.handOver("update-schedule-golden")]?.text ?? null;
  return { ...run, outcome, handOver };
}

/** The hand-over the update path writes for `scenario`, as the bucket gets it. */
export async function scenarioHandOver(scenario: Scenario): Promise<string> {
  const { handOver } = await updateRun({
    feed: savedFeed(path.join(GOLDEN, "inputs", scenario.feed)),
    published: scenario.site === "saved" ? await savedSite() : null,
  });
  if (handOver === null) throw new Error(`${scenario.name}: no hand-over was written.`);
  return handOver;
}

export const goldenFile = (scenario: Scenario) =>
  path.join(GOLDEN, `${scenario.name}.hand-over.json`);

/** Remakes the saved published site: the copy of feed-published.json, published a day before. */
async function makeSite(): Promise<void> {
  const out = await mkdtemp(path.join(tmpdir(), "golden-site-"));
  try {
    const code = await copyCli(
      [
        "--from-file",
        path.join(GOLDEN, "inputs/feed-published.json"),
        "--published",
        "none",
        "--out",
        out,
      ],
      SITE_PUBLISHED,
    );
    if (code !== 10) throw new Error(`The site's copy exited ${String(code)}, not 10.`);
    const site = path.join(GOLDEN, "inputs/site");
    await rm(site, { recursive: true, force: true });
    await mkdir(site, { recursive: true });
    await cp(path.join(out, "v2"), path.join(site, "v2"), { recursive: true });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

if (import.meta.filename === process.argv[1]) {
  const what = process.argv[2];
  if (what === "site") await makeSite();
  else {
    console.error("Usage: node apps/job/src/test-golden.ts site");
    process.exit(2);
  }
}
