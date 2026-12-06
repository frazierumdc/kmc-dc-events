# Golden hand-overs

What the `update-schedule` job hands to `send-email` (`runs/<run>/hand-over.json`) for three saved feeds, made by the code that spawned the copy as its own process (#7).
[ADR 0019](../../../../docs/adr/0019-the-update-job-runs-the-copy-and-publish-in-process.md) moves the copy in-process, and requires that the hand-over stay byte-identical. `apps/job/src/golden-hand-over.test.ts` checks it: since #12 it runs the job's in-process update path (`updateRun` in `test-golden.ts`, with `main.ts`'s wiring), and compares the hand-over byte for byte.

Made on 4 December 2026 from commit `869e08a` (`main`), for issue #7.

## The runs

Every copy runs at **2026-10-08T12:00:00Z**. When they were made, `test-freeze-clock.ts` was loaded with `node --import` and fixed `new Date()` and `Date.now()`; the in-process run is given the time. The trigger is `""` (the timer), and the publish succeeds (since #12, to a fake Hosting).

| File | Feed | Compared with | Result | Findings |
|---|---|---|---|---|
| `changed.hand-over.json` | `inputs/feed.json` | the saved site | changed | `website`, `duplicates` |
| `same.hand-over.json` | `inputs/feed-published.json` | the saved site | same | `website` |
| `failed.hand-over.json` | `inputs/feed-malformed.json` | the saved site | failed | `problem`, with `lastPublishedAt` from the site |

## The inputs

- **`feed.json`**: the 11 events of `packages/sync/fixtures/wix-events.json`, plus the weekly class entered a second time (another id and page, same title, time and place), for the Duplicate events email.
- **`feed-published.json`**: what the site had the day before: the fixture without `wishfulfilling-jewel-with-tsog-2026-10-18-17-00` (added since), and with `the-foundation-program-2026-10-18-12-00` an hour earlier (moved since).
- **`feed-malformed.json`**: `feed.json` claiming 99 events, which the copy's first check fails.
- **`site/`**: the saved published site, `feed-published.json` copied at 2026-10-07T12:00:00Z with `--published none`. The run reads its `latest.json` (a memory `PublishedSiteReader`); #7's runs served it from a local HTTP server.

## Remaking them

```sh
node apps/job/src/test-golden.ts site    # the saved site; only when the inputs change
```

The golden hand-overs themselves aren't remade: they came from the old, spawn-based code (#7), which is gone since #12. Remaking them from the new code would make the byte-identical test prove nothing. A change that means to change the hand-over edits them by hand, and says so.

## Two things the comparison allows

- **The copy reads the saved feed (`--from-file`).** On the job it reads the live feed, and `website.json` then comes from a second read of all the website's events. With a saved feed it's the feed itself. Both paths write what they read in the same way.
- **The `files` were in name order.** The old code added them in the order the work folder listed them, which depends on the file system; they were saved in name order. From #12 the job wrote them in name order itself. Since #26 there is no `files` map (below).

## Edited once, on purpose: `files` became `findings` (#26)

[ADR 0020](../../../../docs/adr/0020-the-send-email-job-runs-the-mailer-in-process.md) changes the hand-over's shape: the emails' files by name became one typed `CopyFindings` value. Each golden hand-over was converted by hand, in its own commit: `problem.json` and `duplicates.json` became the `problem` and `duplicates` values they held (each file was that value as JSON, so nothing was lost), `website.json`'s text became `website` unchanged, and a file that wasn't there became `null`. The in-process update path then wrote exactly the converted files, byte for byte.
