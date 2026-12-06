import { SnapshotV2, type FeedEnvelope, type ProblemFile } from "@kmcdc/domain";
import { describe, expect, test } from "vitest";
import fixtures from "@kmcdc/sync/fixtures/wix-events.json" with { type: "json" };
import { FeedError } from "./fetch-feed.ts";
import {
  memoryPublishedSiteReader,
  noPublishedSiteReader,
  PublishedSiteError,
  type PublishedSiteReader,
} from "./published-site-reader.ts";
import { crashProblem, runCopy, type CopyOutcome, type FeedSource } from "./run-copy.ts";

// One copy, as values (ADR 0019): a feed and the schedule on the site in, the outcome out.
// copy-cli.test.ts checks that `pnpm copy` writes it.

const NOW = new Date("2026-10-08T12:00:00Z");
const events = Object.values(fixtures);

function envelope(list: unknown[] = events, changes: Partial<FeedEnvelope> = {}): FeedEnvelope {
  return {
    generatedAt: NOW.toISOString(),
    window: { from: "2026-10-08T04:00:00Z", to: "2027-11-13T04:00:00Z" },
    access: "visitor",
    count: list.length,
    events: list,
    ...changes,
  };
}

/** A saved feed of `feed`. */
const saved = (feed: FeedEnvelope): FeedSource => ({
  read: () => Promise.resolve(feed),
  saved: true,
});

function copy(feed: FeedSource, published: PublishedSiteReader, featured: string | null = null) {
  const lines: string[] = [];
  const outcome = runCopy({ feed, published, featured, now: NOW, log: (l) => lines.push(l) });
  return outcome.then((o) => ({ ...o, lines }));
}

/** The schedule a copy of `feed` would publish, as the site would then hold it. */
async function publishedFrom(feed: FeedEnvelope): Promise<SnapshotV2> {
  const first = await copy(saved(feed), noPublishedSiteReader);
  return SnapshotV2.parse(JSON.parse(first.feedFiles?.["latest.json"] ?? "null"));
}

describe("a copy that passes its checks", () => {
  test("a first schedule: changed, the files to publish, no notifications", async () => {
    const feed = envelope();
    const outcome = await copy(saved(feed), noPublishedSiteReader);
    expect(outcome.status).toBe("changed");
    const manifest = JSON.parse(outcome.feedFiles?.["manifest.json"] ?? "") as {
      version: string;
    };
    expect(Object.keys(outcome.feedFiles ?? {})).toEqual([
      "manifest.json",
      "latest.json",
      `snapshots/${manifest.version}.json`,
    ]);
    expect(outcome.feedFiles?.[`snapshots/${manifest.version}.json`]).toBe(
      outcome.feedFiles?.["latest.json"],
    );
    expect(outcome.notices).toEqual([]);
    // A saved feed stands in for the website's record.
    expect(outcome.findings.website).toBe(`${JSON.stringify(feed)}\n`);
    expect(outcome.summary).toContain("## Update schedule: published");
  });

  test("the same as on the site: nothing to publish, no notifications", async () => {
    const published = memoryPublishedSiteReader(await publishedFrom(envelope()));
    const outcome = await copy(saved(envelope()), published);
    expect(outcome).toMatchObject({ status: "same", feedFiles: null, notices: null });
    expect(outcome.findings).toEqual({
      problem: null,
      website: expect.any(String) as unknown,
      duplicates: null,
    });
  });

  test("an event moved since the site's schedule: changed, with its notification", async () => {
    const earlier = structuredClone(events);
    const moved = earlier[1] as { dateAndTimeSettings: { startDate: string; endDate: string } };
    const hourEarlier = (s: string) => new Date(Date.parse(s) - 3_600_000).toISOString();
    moved.dateAndTimeSettings.startDate = hourEarlier(moved.dateAndTimeSettings.startDate);
    moved.dateAndTimeSettings.endDate = hourEarlier(moved.dateAndTimeSettings.endDate);
    const published = memoryPublishedSiteReader(await publishedFrom(envelope(earlier)));

    const outcome = await copy(saved(envelope()), published);
    expect(outcome.status).toBe("changed");
    expect(outcome.notices?.length).toBeGreaterThan(0);
  });

  test("an event entered twice: the Duplicate events email's input", async () => {
    const twice = structuredClone(fixtures["weekly-class"]);
    twice.id = twice.id.replace(/.$/, "1");
    twice.slug += "-copy";
    twice.eventPageUrl.path += "-copy";
    const outcome = await copy(saved(envelope([...events, twice])), noPublishedSiteReader);
    expect(outcome.findings.duplicates?.copiedAt).toBe(NOW.toISOString());
    expect(outcome.findings.duplicates?.duplicates.duplicates).toHaveLength(1);
  });
});

describe("the live feed", () => {
  const live = (allEvents: () => Promise<FeedEnvelope>): FeedSource => ({
    read: () => Promise.resolve(envelope()),
    allEvents,
    saved: false,
  });

  test("the website's record is read beside it, for the Schedule changes email", async () => {
    const record = envelope(events.slice(0, 3));
    const outcome = await copy(
      live(() => Promise.resolve(record)),
      noPublishedSiteReader,
    );
    expect(outcome.findings.website).toBe(`${JSON.stringify(record)}\n`);
  });

  test("a record that can't be read: said, and the copy goes on without it", async () => {
    const outcome = await copy(
      live(() => Promise.reject(new FeedError("timed out", "network"))),
      noPublishedSiteReader,
    );
    expect(outcome.status).toBe("changed");
    expect(outcome.findings.website).toBeNull();
    expect(outcome.lines).toEqual([
      "Couldn't read all the website's events: no Schedule changes this time. timed out",
    ]);
  });

  test("a feed from the past is Malformed: its age is checked", async () => {
    const old = {
      read: () => Promise.resolve(envelope(events, { generatedAt: "2026-10-01T00:00:00Z" })),
      saved: false,
    };
    const outcome = await copy(old, noPublishedSiteReader);
    expect(outcome.status).toBe("failed");
    expect(problem(outcome).problem).toMatch(/^Malformed: the source's answer is from /);
  });
});

/** The Problem, as the send-email job reads it from the hand-over (JSON). */
const problem = (outcome: CopyOutcome) =>
  JSON.parse(JSON.stringify(outcome.findings.problem)) as ProblemFile;

describe("a failed copy: nothing to publish, and the Problem email's input", () => {
  test("a feed that can't be read: Unreadable, and when the site's schedule was published", async () => {
    const feed = {
      read: () => Promise.reject(new FeedError("401 from the feed", "auth")),
      saved: false,
    };
    const outcome = await copy(feed, memoryPublishedSiteReader(null, "2026-10-07T12:00:00Z"));
    expect(outcome).toMatchObject({ status: "failed", feedFiles: null, notices: null });
    expect(outcome.findings).toMatchObject({ website: null, duplicates: null });
    expect(problem(outcome)).toEqual({
      problem: "Unreadable: 401 from the feed",
      failedAt: NOW.toISOString(),
      lastPublishedAt: "2026-10-07T12:00:00Z",
    });
    expect(outcome.summary).toContain("The app keeps the last published schedule.");
  });

  test("a site that doesn't answer: fails closed, naming it", async () => {
    const down: PublishedSiteReader = {
      latest: () =>
        Promise.reject(new PublishedSiteError("Could not read the published schedule at x (503).")),
      publishedAt: () => Promise.resolve(undefined),
    };
    const outcome = await copy(saved(envelope()), down);
    expect(problem(outcome)).toMatchObject({
      problem: "Could not read the published schedule at x (503).",
    });
    // Unknown: absent, as the Problem email reads it.
    expect(problem(outcome)).not.toHaveProperty("lastPublishedAt");
  });

  test("a check that fails: lastPublishedAt is the schedule's on the site", async () => {
    const schedule = await publishedFrom(envelope());
    const outcome = await copy(
      saved(envelope(events, { count: 99 })),
      memoryPublishedSiteReader(schedule),
    );
    expect(problem(outcome)).toEqual({
      problem: "Malformed: the source says 99 events but sent 11.",
      failedAt: NOW.toISOString(),
      lastPublishedAt: schedule.publishedAt,
    });
  });

  test("an error in the copy's own code: a Problem in plain words, the stack only in the log", async () => {
    const broken: FeedSource = {
      read: () =>
        Promise.reject(new TypeError("Cannot read properties of undefined (reading 'start')")),
      saved: true,
    };
    const outcome = await copy(broken, memoryPublishedSiteReader(null, "2026-10-07T12:00:00Z"));
    expect(outcome.status).toBe("failed");
    expect(problem(outcome)).toEqual({
      problem:
        "The copy stopped because of an error in its code: Cannot read properties of undefined (reading 'start'). Nothing was published; the app keeps the last good schedule.",
      failedAt: NOW.toISOString(),
      lastPublishedAt: "2026-10-07T12:00:00Z",
    });
    expect(problem(outcome).problem).toBe(
      crashProblem("Cannot read properties of undefined (reading 'start')"),
    );
    expect(outcome.lines[0]).toMatch(/^TypeError: Cannot read properties/);
    expect(outcome.lines[0]).toContain("\n    at ");
  });
});

describe("featured.json", () => {
  test("its pages are featured", async () => {
    const page = "https://www.example.org/event-details/the-foundation-program-2026-10-18-12-00";
    const plain = await copy(saved(envelope()), noPublishedSiteReader);
    const featured = await copy(
      saved(envelope()),
      noPublishedSiteReader,
      JSON.stringify({ featured: [page] }),
    );
    expect(featured.feedFiles?.["latest.json"]).not.toBe(plain.feedFiles?.["latest.json"]);
    expect(featured.lines).toEqual([]);
  });

  test("not JSON, or the wrong shape: said, and the published featured events are kept", async () => {
    for (const text of ["not json", '{"pages":[]}', "null"]) {
      const outcome = await copy(saved(envelope()), noPublishedSiteReader, text);
      expect(outcome.status).toBe("changed");
      expect(outcome.lines).toEqual([
        'featured.json isn\'t { "featured": [links] }; the published featured events are kept.',
      ]);
    }
  });
});
