// Publishing a schedule (D63, EV-21; ADR 0019): every file it puts on the site, made from the
// copy's manifest and snapshot and the app's index.html on the site, sent to Firebase Hosting
// over the version now live. An event that hasn't changed keeps its files as they are. The
// update job calls it; publish-schedule.ts is the same, from the command line.

import { ManifestV2 } from "@kmcdc/domain";
import { hostedFile, keptFile, publishSchedule, type HostedFile, type Hosting } from "@kmcdc/sync";
import {
  fetchStoryPicture,
  fetchThumbnail,
  scheduleFiles,
  type FetchThumbnail,
  type Kept,
  type LiveSchedule,
} from "./schedule-files.ts";

/** One file the site serves now, by its path on the site. */
export type ReadSiteFile = (sitePath: string) => Promise<Uint8Array>;

/**
 * The site at `origin`, as the publish reads it: never a cached copy, and a passing error of
 * the site's (5xx) is tried again, twice. Its own rules until the site's readers are one
 * module (candidate 4).
 */
export function siteFilesOverHttp(
  origin: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): ReadSiteFile {
  const base = origin.replace(/\/+$/, "");
  return async (sitePath) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${base}${sitePath}`, {
        cache: "no-cache",
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      if (response.status < 500 || attempt === 3)
        throw new Error(`Could not read ${sitePath} (${String(response.status)})`);
      await wait(1_000 * attempt);
    }
  };
}

/** The pictures a schedule's files are drawn from; their image servers unless told. */
export interface PictureSources {
  thumbnail?: FetchThumbnail;
  story?: FetchThumbnail;
}

/** A schedule's files, ready for Hosting. */
export interface HostedSchedule {
  /** The schedule's version, from its manifest. */
  version: string;
  /** As scheduleFiles made them: content, or kept from the live version. */
  built: Map<string, string | Uint8Array | Kept>;
  /** Gzipped and hashed for Hosting; a kept file is named by its hash. */
  files: Map<string, HostedFile>;
  /** How many were kept from unchanged events. */
  kept: number;
}

/** Makes the schedule's files: every one, or (with `live`) only what an edit touched. */
export async function hostedSchedule(
  source: { manifest: Uint8Array; snapshot: Uint8Array; indexHtml: string; origin: string },
  live: LiveSchedule | null,
  pictures: PictureSources = {},
): Promise<HostedSchedule> {
  const { version } = ManifestV2.parse(JSON.parse(new TextDecoder().decode(source.manifest)));
  const built = await scheduleFiles(
    source,
    live,
    pictures.thumbnail ?? fetchThumbnail,
    pictures.story ?? fetchStoryPicture,
  );
  const files = new Map<string, HostedFile>();
  let kept = 0;
  for (const [name, content] of built) {
    if (typeof content === "object" && "kept" in content) {
      files.set(name, keptFile(content.kept));
      kept += 1;
    } else files.set(name, hostedFile(content));
  }
  return { version, built, files, kept };
}

export interface PublishInput {
  /** `manifest.json` and the snapshot it names, exactly as the copy made them. */
  manifest: Uint8Array;
  snapshot: Uint8Array;
  /** The site's public address, for links in the pages and calendar files. */
  origin: string;
  hosting: Hosting;
  /** The site now: its index.html and the schedule it has. */
  site: ReadSiteFile;
  /** The release's message; "schedule <version>" unless given. */
  message?: string;
  /**
   * Make every file, keeping none from the live version: rebuilding the schedule now on the
   * site (publish-schedule.ts without --schedule).
   */
  everyFile?: boolean;
  pictures?: PictureSources;
  log?: (line: string) => void;
}

export interface PublishedSchedule {
  /** The schedule's version. */
  schedule: string;
  /** Hosting's new version, now live. */
  version: string;
  /** Files sent, and files kept from the live version or already held by Hosting. */
  uploaded: number;
  kept: number;
}

/**
 * Puts the schedule on the site over the version now live, keeping every other file of it.
 * Nothing is live until the last call, so a failure on the way leaves the site as it was.
 */
export async function publishScheduleFiles(input: PublishInput): Promise<PublishedSchedule> {
  const { hosting, site, log = () => undefined } = input;
  const indexHtml = new TextDecoder().decode(await site("/index.html"));
  // An event that hasn't changed keeps its files on the site.
  const live = input.everyFile
    ? null
    : {
        snapshot: await site("/v2/feed/latest.json"),
        hashes: await hosting.files((await hosting.live()).version),
      };
  const made = await hostedSchedule(
    { manifest: input.manifest, snapshot: input.snapshot, indexHtml, origin: input.origin },
    live,
    input.pictures,
  );
  log(
    `Schedule ${made.version}: ${String(made.files.size - made.kept)} files made, ${String(made.kept)} kept from unchanged events.`,
  );
  const done = await publishSchedule(
    hosting,
    made.files,
    input.message ?? `schedule ${made.version}`,
  );
  log(
    `Published ${made.version} as ${done.version}: ${String(done.uploaded)} files sent, ${String(done.kept)} kept.`,
  );
  return { schedule: made.version, ...done };
}
