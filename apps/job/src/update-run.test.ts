import path from "node:path";
import { UPDATE_SCHEDULE } from "@kmcdc/domain";
import { savedFeed, type FeedSource } from "@kmcdc/sync";
import { describe, expect, test } from "vitest";
import type { HandOver } from "./hand-over.ts";
import { GOLDEN, NOW, savedSite, updateRun } from "./test-golden.ts";

// Whole update-schedule runs (ADR 0019): the copy and the publish in this process, through
// main.ts's wiring (update-steps.ts), with a memory bucket, a saved feed, the saved site and a
// fake Hosting.

const feed = (name: string) => savedFeed(path.join(GOLDEN, "inputs", name));
const handOver = (text: string | null) => JSON.parse(text ?? "null") as HandOver;
const problem = (h: HandOver) =>
  JSON.parse(h.files["problem.json"] ?? "null") as {
    problem: string;
    failedAt: string;
    lastPublishedAt?: string | null;
  };

// Each run publishes and draws the share pictures: seconds apiece, more under coverage on CI.
describe("a whole run", { timeout: 30_000 }, () => {
  test("changed: published to Hosting, open apps told, handed over, send-email started", async () => {
    const run = await updateRun({
      feed: feed("feed.json"),
      published: await savedSite(),
      live: true,
    });
    expect(run.outcome).toEqual({
      result: "changed",
      published: true,
      emailed: true,
      failed: false,
    });
    // The schedule went to Hosting, under its own version, and was released.
    const paths = [...run.hosting.populated.keys()];
    expect(paths).toContain("/v2/feed/manifest.json");
    expect(paths).toContain("/v2/feed/latest.json");
    const snapshot = paths.find((p) => p.startsWith("/v2/feed/snapshots/"));
    expect(snapshot).toMatch(/^\/v2\/feed\/snapshots\/20261008T120000Z-[0-9a-f]{8}\.json$/);
    const scheduleVersion = snapshot?.replace(/^.*\/|\.json$/g, "");
    expect(run.hosting.released).toEqual([`schedule ${scheduleVersion ?? ""}`]);
    // Open apps hear the same version.
    expect(run.told).toEqual([scheduleVersion]);
    // The foundation program moved since the site's schedule: its notifications went.
    expect(run.sent.length).toBeGreaterThan(0);
    expect(run.started).toBe(1);
    expect(handOver(run.handOver)).toMatchObject({ result: "changed", published: true });
    // The lock is taken and given back.
    expect(run.bucket[UPDATE_SCHEDULE.lock]).toBeUndefined();
  });

  test("same: nothing published, nobody told, the emails still get their turn", async () => {
    const run = await updateRun({
      feed: feed("feed-published.json"),
      published: await savedSite(),
      live: true,
    });
    expect(run.outcome).toEqual({ result: "same", published: false, emailed: true, failed: false });
    expect(run.hosting.released).toEqual([]);
    expect(run.told).toEqual([]);
    expect(run.sent).toEqual([]);
    expect(Object.keys(handOver(run.handOver).files)).toEqual(["website.json"]);
  });

  test("a failed copy: nothing published, Problem handed over, send-email started", async () => {
    const site = await savedSite();
    const run = await updateRun({
      feed: feed("feed-malformed.json"),
      published: site,
      trigger: "wix",
    });
    expect(run.outcome).toEqual({
      result: "failed",
      published: false,
      emailed: true,
      failed: true,
    });
    expect(run.hosting.released).toEqual([]);
    const h = handOver(run.handOver);
    expect(Object.keys(h.files)).toEqual(["problem.json"]);
    expect(problem(h)).toEqual({
      problem: "Malformed: the source says 99 events but sent 12.",
      failedAt: NOW,
      lastPublishedAt: site.publishedAt,
    });
  });

  test("a crash in the copy: a failed run, and the agreed Problem in the hand-over", async () => {
    const broken: FeedSource = {
      read: () =>
        Promise.reject(new TypeError("Cannot read properties of undefined (reading 'start')")),
      saved: true,
    };
    const site = await savedSite();
    const run = await updateRun({ feed: broken, published: site });
    expect(run.outcome).toMatchObject({ result: "failed", published: false, failed: true });
    expect(run.started).toBe(1);
    expect(problem(handOver(run.handOver))).toEqual({
      problem:
        "The copy stopped because of an error in its code: Cannot read properties of undefined (reading 'start'). Nothing was published; the app keeps the last good schedule.",
      failedAt: NOW,
      lastPublishedAt: site.publishedAt,
    });
    // The stack is in the run's log, not the email.
    expect(run.log.some((line) => line.startsWith("TypeError: Cannot read properties"))).toBe(true);
  });

  test("a publish that fails: the run fails, the site is as it was, the hand-over says so", async () => {
    const run = await updateRun({
      feed: feed("feed.json"),
      published: await savedSite(),
      hostingFails: "finalize",
      live: true,
    });
    expect(run.outcome).toMatchObject({ result: "changed", published: false, failed: true });
    expect(run.hosting.released).toEqual([]);
    expect(run.told).toEqual([]);
    expect(run.sent).toEqual([]);
    expect(handOver(run.handOver).published).toBe(false);
    expect(run.log).toContain("Publishing failed: Hosting finalize answered 503");
  });

  test("featured.json in the bucket reaches the copy", async () => {
    const page = "https://www.example.org/event-details/the-foundation-program-2026-10-18-12-00";
    const site = await savedSite();
    const plain = await updateRun({ feed: feed("feed.json"), published: site });
    const featured = await updateRun({
      feed: feed("feed.json"),
      published: site,
      featured: JSON.stringify({ featured: [page] }),
    });
    // Another schedule, so another snapshot's hash on Hosting.
    const latest = (run: typeof plain) => run.hosting.populated.get("/v2/feed/latest.json");
    expect(latest(plain)).toBeDefined();
    expect(latest(featured)).not.toBe(latest(plain));
    expect(featured.log.some((line) => line.startsWith("featured.json isn't"))).toBe(false);
  });
});
