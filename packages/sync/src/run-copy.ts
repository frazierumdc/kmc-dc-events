// One copy of the website (ADR 0019): reads the feed and the schedule on the site, builds the
// new schedule, and returns everything a run needs, as values: whether it changed, its
// summary, the emails' inputs, the files to publish and the notifications. Nothing is written
// and the process never exits here; the update job calls it, and `pnpm copy` (copy-cli.ts)
// writes what it returns. An error nobody expected is a failed copy with a Problem email.

import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  FeaturedFile,
  FeedEnvelope,
  notifyChanges,
  SiteSettings,
  type Notice,
  type SnapshotV2,
} from "@kmcdc/domain";
import { ROOT } from "./config.ts";
import { copyWebsite, deliveryLine, failureSummary } from "./copy-website.ts";
import { FeedError, fetchFeed } from "./fetch-feed.ts";
import { mailInputs, type ProblemFile } from "./mail-inputs.ts";
import { PublishedSiteError, type PublishedSiteReader } from "./published-site-reader.ts";

/** Where the copy reads the website's events. */
export interface FeedSource {
  /** The feed; throws FeedError when it can't be read. */
  read(): Promise<FeedEnvelope>;
  /**
   * All the website's events now, whatever their status, for the Schedule changes email
   * (AN-1, D62). Absent for a saved feed, which stands in for it.
   */
  allEvents?: () => Promise<FeedEnvelope>;
  /** A saved feed: its age isn't checked, and the summary has no delivery line. */
  saved: boolean;
}

/** The live feed, with its token. */
export function liveFeed(options: {
  token: string;
  /** The feed's address; the code's own unless given. */
  url?: string;
  /** All events', beside the feed. */
  allEventsUrl: string;
}): FeedSource {
  const { token, url, allEventsUrl } = options;
  return {
    read: () => fetchFeed({ token, url }),
    allEvents: () => fetchFeed({ token, url: allEventsUrl, maxRetries: 1 }),
    saved: false,
  };
}

/** A feed saved by `pnpm feed:capture`; one that can't be read or parsed is Unreadable. */
export function savedFeed(file: string): FeedSource {
  return {
    read: async () => {
      try {
        return FeedEnvelope.parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        throw new FeedError((error as Error).message, "badResponse");
      }
    },
    saved: true,
  };
}

export interface RunCopyInput {
  feed: FeedSource;
  /** The stage's site, to compare with. */
  published: PublishedSiteReader;
  /** The site's settings; data/site.json unless given. */
  site?: SiteSettings;
  /**
   * featured.json's text, from the stage's bucket (EV-44); null without one, and then the
   * published schedule's featured events are kept.
   */
  featured: string | null;
  now: Date;
  /** Warnings that change nothing: a featured.json that can't be read, an unread record. */
  log?: (line: string) => void;
}

/** What one copy found. */
export interface CopyOutcome {
  /** "same" as published, "changed", or "failed" (nothing to publish). */
  status: "same" | "changed" | "failed";
  /** summary.md: what the run says in its log and on the job's page. */
  summary: string;
  /**
   * The emails' inputs, by file name, as the text of each file (mail-inputs.ts): problem.json
   * on a failure; after a copy that passed its checks, website.json, and duplicates.json when
   * there are any.
   */
  mail: Record<string, string>;
  /**
   * On a change, the files to publish under /v2/feed/, by path below it, as their text:
   * manifest.json, latest.json and snapshots/<version>.json. Null otherwise.
   */
  feedFiles: Record<string, string> | null;
  /** On a change: the notifications for cancelled and moved events (D65). Null otherwise. */
  notices: Notice[] | null;
}

/** A mail file's text: the value as JSON, on one line. */
const mailFile = (value: unknown) => `${JSON.stringify(value)}\n`;

/** The Problem when the copy itself fails: its code, not the website. */
export const crashProblem = (message: string) =>
  `The copy stopped because of an error in its code: ${message}. Nothing was published; the app keeps the last good schedule.`;

export async function runCopy(input: RunCopyInput): Promise<CopyOutcome> {
  const { feed: source, now, log = console.error } = input;
  let published: SnapshotV2 | null = null;
  const failed = async (problem: string): Promise<CopyOutcome> => {
    const file: ProblemFile = {
      problem,
      failedAt: now.toISOString(),
      lastPublishedAt: published ? published.publishedAt : await input.published.publishedAt(),
    };
    return {
      status: "failed",
      summary: failureSummary(problem),
      mail: { "problem.json": mailFile(file) },
      feedFiles: null,
      notices: null,
    };
  };

  try {
    // Read beside the feed, so the copy takes no longer. It has no part in the schedule: when
    // it can't be read the copy goes on, and the Schedule changes email waits.
    const allEvents = source.allEvents
      ? source.allEvents().catch((error: unknown) => {
          log(
            `Couldn't read all the website's events: no Schedule changes this time. ${(error as Error).message}`,
          );
          return null;
        })
      : null;
    let feed: FeedEnvelope;
    try {
      feed = await source.read();
    } catch (error) {
      if (!(error instanceof FeedError)) throw error;
      return await failed(`Unreadable: ${error.message}`);
    }

    try {
      published = await input.published.latest();
    } catch (error) {
      if (!(error instanceof PublishedSiteError)) throw error;
      return await failed(error.message);
    }

    const site =
      input.site ??
      SiteSettings.parse(JSON.parse(await readFile(path.join(ROOT, "data/site.json"), "utf8")));
    const result = copyWebsite({
      feed,
      site,
      published,
      now,
      checkFreshness: !source.saved,
      featured: featuredEvents(input.featured, log),
    });
    if (result.status === "failed") return await failed(result.problem);

    const mail: Record<string, string> = {};
    const record = source.saved ? feed : await allEvents;
    if (record) mail["website.json"] = mailFile(record);
    const { duplicates } = mailInputs(result.files.snapshot, now.toISOString());
    if (duplicates) mail["duplicates.json"] = mailFile(duplicates);

    const delivery = result.status === "changed" && !source.saved ? deliveryLine(feed, now) : null;
    const summary = delivery ? `${result.summary}\n${delivery}\n` : result.summary;
    if (result.status === "same")
      return { status: "same", summary, mail, feedFiles: null, notices: null };

    const { snapshot, manifest, json } = result.files;
    return {
      status: "changed",
      summary,
      mail,
      feedFiles: {
        "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
        "latest.json": json,
        [`snapshots/${snapshot.version}.json`]: json,
      },
      // Sent only after the publish, so a tapped notification finds the new schedule (NT-16).
      notices: notifyChanges(published, snapshot, now),
    };
  } catch (error) {
    // Its stack is for the log; the email says what happened to the schedule.
    log(error instanceof Error ? (error.stack ?? error.message) : String(error));
    return failed(crashProblem(error instanceof Error ? error.message : String(error)));
  }
}

/** The featured events' pages; null keeps the published ones, with a warning when unreadable. */
function featuredEvents(text: string | null, log: (line: string) => void): string[] | null {
  if (text === null) return null;
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    // Treated as a file of the wrong shape, below.
  }
  const parsed = FeaturedFile.safeParse(value);
  if (parsed.success) return parsed.data.featured;
  log('featured.json isn\'t { "featured": [links] }; the published featured events are kept.');
  return null;
}
