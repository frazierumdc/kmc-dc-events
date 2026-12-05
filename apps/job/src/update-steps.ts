// The update-schedule job's steps, wired (ADR 0019): the copy and the publish are functions
// called in this process, not programs started beside it. main.ts gives the real pieces (the
// bucket, the live feed, the stage's site over HTTP, Firebase Hosting, Google's APIs); the
// tests give memory ones, so a whole run is tested with main.ts's wiring included.

import { takeLock, type Bucket } from "@kmcdc/cloud";
import { FEATURED_FILE, ManifestV2, UPDATE_SCHEDULE, type FcmSend } from "@kmcdc/domain";
import {
  publishScheduleFiles,
  type PictureSources,
  type ReadSiteFile,
} from "@kmcdc/publish/publish";
import { runCopy, type FeedSource, type Hosting, type PublishedSiteReader } from "@kmcdc/sync";
import { sendNotices } from "./notify.ts";
import type { UpdateScheduleSteps } from "./update-schedule.ts";

export interface UpdateStepsInput {
  /** This run's name, for the lock and the hand-over. */
  runName: string;
  /** The stage's bucket: the lock, featured.json and the hand-over. */
  bucket: Bucket;
  /** The website's events. */
  feed: FeedSource;
  /** The stage's site as the copy compares with it (PUBLISHED_URL). */
  published: PublishedSiteReader;
  /** Firebase Hosting, for the publish. */
  hosting: Hosting;
  /** The site's files now, for the publish: its index.html and the schedule it has. */
  site: ReadSiteFile;
  /** The site's address in its pages (PUBLIC_BASE_URL). */
  origin: string;
  /** Where the events' pictures come from; their image servers unless given (tests). */
  pictures?: PictureSources;
  /** Writes the new version to the live record; absent where the stage has none (NT-1). */
  writeLiveVersion?: (version: string) => Promise<void>;
  /** Sends one notification (D65). */
  sendMessage: (body: FcmSend) => Promise<string>;
  /** Starts send-email for this run; the execution's name. */
  startEmail: () => Promise<string>;
  now: () => Date;
  log: (line: string) => void;
}

export function updateScheduleSteps(input: UpdateStepsInput): UpdateScheduleSteps {
  const { bucket, log } = input;
  const timed = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await work();
    } finally {
      log(`[${what}: ${((Date.now() - started) / 1000).toFixed(1)} s]`);
    }
  };
  return {
    lock: () => takeLock({ bucket, name: UPDATE_SCHEDULE.lock, holder: input.runName, log }),
    copy: () =>
      timed("copy", async () => {
        // The featured events (EV-44): featured.json in the bucket, when it is there.
        const featured = await bucket.read(FEATURED_FILE);
        const outcome = await runCopy({
          feed: input.feed,
          published: input.published,
          featured: featured?.text ?? null,
          now: input.now(),
          log,
        });
        // What `pnpm copy` printed in the run's log.
        log(outcome.summary);
        return outcome;
      }),
    publish: (feedFiles) =>
      timed("publish", async () => {
        const text = (name: string) => {
          const file = feedFiles[name];
          if (file === undefined) throw new Error(`The copy made no ${name}.`);
          return file;
        };
        const manifestText = text("manifest.json");
        const manifest = ManifestV2.parse(JSON.parse(manifestText));
        const snapshotText = text(manifest.snapshots["2"].replace("/v2/feed/", ""));
        const encode = (s: string) => new TextEncoder().encode(s);
        const done = await publishScheduleFiles({
          manifest: encode(manifestText),
          snapshot: encode(snapshotText),
          origin: input.origin,
          hosting: input.hosting,
          site: input.site,
          ...(input.pictures ? { pictures: input.pictures } : {}),
          log,
        });
        return done.schedule;
      }),
    tellOpenApps: (version) =>
      timed("live record", async () => {
        // A stage with no live record has nothing to tell.
        await input.writeLiveVersion?.(version);
      }),
    notify: (notices) =>
      timed("notifications", async () => {
        await sendNotices(notices, input.sendMessage, log);
      }),
    handOver: async (handOver) => {
      await bucket.write(UPDATE_SCHEDULE.handOver(input.runName), JSON.stringify(handOver), "0");
    },
    startEmail: input.startEmail,
    log,
  };
}
