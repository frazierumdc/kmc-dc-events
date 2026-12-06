// pnpm copy  reads the website's events and builds the schedule phones download
//            (docs/architecture/data-pipeline.md). Publishes nothing itself: on a change it
//            writes <out>/v2/feed/ for the publish (run-copy.ts does the copy; this writes it).
//
// Options:
//   --from-file <file>  a saved feed (pnpm feed:capture) instead of the live one
//   --published <url>   the site to compare with (default PUBLISHED_URL, from the environment
//                       or the gitignored .env at the repository root; nothing is read from
//                       GitHub, D57); "none" compares
//                       with nothing
//   --out <dir>         where to write (default .copy/)
//   --featured <file>   featured.json from the stage's bucket (EV-44); without it, the
//                       published schedule's featured events are kept
//
// Writes <out>/summary.md every run, and <out>/mail/findings.json, what the copy found for the
// emails (CopyFindings, ADR 0020): the Problem on a failure, an error in the copy's own code
// included; after a copy that passed its checks, the website as read (all the website's
// events now, whatever their status: what the send-email job compares for the Schedule
// changes email, D62; null when that read failed), and the Duplicate events when there are
// any. `pnpm mail after-copy --findings <out>/mail/findings.json` sends what is due.
// On a change, <out>/notify.json: the notifications for cancelled and moved events, against
// the published schedule (D65), sent by the update job after its publish. Exit codes: 0 the
// same as published, 10 changed, 1 failed (nothing to publish), 2 usage. The token comes from
// WIX_FEED_TOKEN or the dev project's Secret Manager (feed-token.ts, D61); WIX_FEED_URL
// overrides the feed's address and WIX_ALL_EVENTS_URL the record's (by default allEvents
// beside the feed).

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadDotEnv, ROOT, syncSettings } from "./config.ts";
import { feedToken } from "./feed-token.ts";
import { httpPublishedSiteReader, noPublishedSiteReader } from "./published-site-reader.ts";
import { liveFeed, runCopy, savedFeed } from "./run-copy.ts";

const { values } = parseArgs({
  options: {
    "from-file": { type: "string" },
    published: { type: "string" },
    out: { type: "string" },
    featured: { type: "string" },
  },
});
const { cwd } = syncSettings();
const outDir = values.out ? path.resolve(cwd, values.out) : path.join(ROOT, ".copy");
if (!values.published && !syncSettings().publishedUrl) loadDotEnv();
const publishedFrom: string =
  values.published ||
  syncSettings().publishedUrl ||
  usage(
    "Set PUBLISHED_URL (the site the schedule is published to) in the shell or in .env, or pass --published <url>.",
  );

function usage(message: string): never {
  console.error(message);
  process.exit(2);
}

const mailDir = path.join(outDir, "mail");
await rm(outDir, { recursive: true, force: true });
await mkdir(mailDir, { recursive: true });

const fromFile = values["from-file"];
const outcome = await runCopy({
  feed: fromFile
    ? savedFeed(path.resolve(cwd, fromFile))
    : liveFeed({
        // Exits 2 when there is none.
        token: feedToken(),
        url: syncSettings().feedUrl,
        allEventsUrl: syncSettings().allEventsUrl,
      }),
  published:
    publishedFrom === "none" ? noPublishedSiteReader : httpPublishedSiteReader(publishedFrom),
  // A file that can't be read keeps the published featured events, as one of the wrong shape.
  featured: values.featured
    ? await readFile(path.resolve(cwd, values.featured), "utf8").catch(() => "null")
    : null,
  now: new Date(),
});

await writeFile(path.join(mailDir, "findings.json"), `${JSON.stringify(outcome.findings)}\n`);
if (outcome.feedFiles) {
  const feedDir = path.join(outDir, "v2/feed");
  await mkdir(path.join(feedDir, "snapshots"), { recursive: true });
  for (const [name, text] of Object.entries(outcome.feedFiles))
    await writeFile(path.join(feedDir, name), text);
}
if (outcome.notices)
  await writeFile(path.join(outDir, "notify.json"), `${JSON.stringify(outcome.notices)}\n`);
await writeFile(path.join(outDir, "summary.md"), outcome.summary);
console.log(outcome.summary);
process.exit(outcome.status === "changed" ? 10 : outcome.status === "same" ? 0 : 1);
