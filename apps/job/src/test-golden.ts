// The golden hand-overs (issue #7, ADR 0019): what the update-schedule job hands to send-email
// for a saved feed, made by the job's own `updateSchedule` with the copy step main.ts runs
// (packages/sync/src/copy-cli.ts as its own process), at a fixed time, against a saved
// published site. When the copy runs in-process (#12), the new code must hand over the same.
//
//   node apps/job/src/test-golden.ts site   remakes the saved published site (rarely)
//   node apps/job/src/test-golden.ts write  remakes the golden hand-overs
//
// The fixtures and how they were made: apps/job/test/golden/README.md.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, cp, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { readMailFiles, type HandOver } from "./hand-over.ts";
import { updateSchedule, type CopyResult } from "./update-schedule.ts";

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

/** Serves the saved published site for `work`; the site's address. */
async function withSite<T>(work: (url: string) => Promise<T>): Promise<T> {
  const root = path.join(GOLDEN, "inputs/site");
  const server = createServer((req, res) => {
    const file = path.join(root, new URL(req.url ?? "/", "http://x").pathname);
    readFile(file)
      .then((body) => res.end(body))
      .catch(() => res.writeHead(404).end());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  try {
    return await work(`http://127.0.0.1:${String(address.port)}`);
  } finally {
    server.close();
  }
}

/**
 * The hand-over today's update-schedule path writes for `scenario`, as the bucket gets it
 * (main.ts: `JSON.stringify(handOver)`). The copy step is main.ts's; the publish succeeds, and
 * the other steps do nothing.
 */
export async function todaysHandOver(scenario: Scenario): Promise<string> {
  const work = await mkdtemp(path.join(tmpdir(), "golden-"));
  try {
    const copy = async (site: string) => {
      const copyDir = path.join(work, "copy");
      const code = await copyCli(
        [
          "--from-file",
          path.join(GOLDEN, "inputs", scenario.feed),
          "--published",
          site,
          "--out",
          copyDir,
        ],
        NOW,
      );
      // main.ts's copy step, from here on.
      if (code !== 0 && code !== 10 && code !== 1)
        throw new Error(`The copy stopped with exit code ${String(code)}.`);
      const result: CopyResult = code === 10 ? "changed" : code === 0 ? "same" : "failed";
      return { result, files: await readMailFiles(path.join(copyDir, "mail")) };
    };
    const run = async (site: string) => {
      let written = "";
      await updateSchedule(
        {
          lock: () => Promise.resolve(() => Promise.resolve()),
          copy: () => copy(site),
          publish: () => Promise.resolve(),
          tellOpenApps: () => Promise.resolve(),
          notify: () => Promise.resolve(),
          handOver: (handOver: HandOver) => {
            written = JSON.stringify(handOver);
            return Promise.resolve();
          },
          startEmail: () => Promise.resolve("send-email"),
          log: () => undefined,
        },
        "",
      );
      return written;
    };
    return scenario.site === "none" ? await run("none") : await withSite(run);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * The hand-over with its `files` in name order. Today their order is the order the work
 * folder lists them in, which depends on the file system; send-email reads them by name.
 */
export function inNameOrder(handOver: string): string {
  const parsed = JSON.parse(handOver) as HandOver;
  const files = Object.fromEntries(
    Object.entries(parsed.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return JSON.stringify({ ...parsed, files });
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
  else if (what === "write")
    for (const scenario of SCENARIOS) {
      const handOver = inNameOrder(await todaysHandOver(scenario));
      const { result } = JSON.parse(handOver) as HandOver;
      if (result !== scenario.expect)
        throw new Error(
          `${scenario.name}: the copy's result is ${result}, not ${scenario.expect}.`,
        );
      await writeFile(goldenFile(scenario), `${handOver}\n`);
      console.log(
        `${scenario.name}: ${result}, files ${Object.keys((JSON.parse(handOver) as HandOver).files).join(", ")}`,
      );
    }
  else {
    console.error("Usage: node apps/job/src/test-golden.ts site|write");
    process.exit(2);
  }
}
