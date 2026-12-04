# Golden hand-overs

What the `update-schedule` job hands to `send-email` (`runs/<run>/hand-over.json`) for three saved feeds, made by the code that spawns the copy as its own process.
[ADR 0019](../../../../docs/adr/0019-the-update-job-runs-the-copy-and-publish-in-process.md) moves the copy in-process, and requires that the hand-over stay byte-identical. `apps/job/src/golden-hand-over.test.ts` checks it.

Made on 4 December 2026 from commit `869e08a` (`main`), for issue #7.

## The runs

Every copy runs at **2026-10-08T12:00:00Z**: `test-freeze-clock.ts` is loaded with `node --import` and fixes `new Date()` and `Date.now()`. The trigger is `""` (the timer), and the publish succeeds.

| File | Feed | Compared with | Result | Mail files |
|---|---|---|---|---|
| `changed.hand-over.json` | `inputs/feed.json` | the saved site | changed | `website.json`, `duplicates.json` |
| `same.hand-over.json` | `inputs/feed-published.json` | the saved site | same | `website.json` |
| `failed.hand-over.json` | `inputs/feed-malformed.json` | the saved site | failed | `problem.json`, with `lastPublishedAt` from the site |

## The inputs

- **`feed.json`**: the 11 events of `packages/sync/fixtures/wix-events.json`, plus the weekly class entered a second time (another id and page, same title, time and place), for the Duplicate events email.
- **`feed-published.json`**: what the site had the day before: the fixture without `wishfulfilling-jewel-with-tsog-2026-10-18-17-00` (added since), and with `the-foundation-program-2026-10-18-12-00` an hour earlier (moved since).
- **`feed-malformed.json`**: `feed.json` claiming 99 events, which the copy's first check fails.
- **`site/`**: the saved published site, `feed-published.json` copied at 2026-10-07T12:00:00Z with `--published none`. It's served from a local HTTP server during the run.

## Remaking them

```sh
node apps/job/src/test-golden.ts site    # the saved site; only when the inputs change
node apps/job/src/test-golden.ts write   # the golden hand-overs
```

Remake them only from the old, spawn-based code. Remaking them from the new code would make the byte-identical test prove nothing.

## Two things the comparison allows

- **The copy reads the saved feed (`--from-file`).** On the job it reads the live feed, and `website.json` then comes from a second read of all the website's events. With a saved feed it's the feed itself. Both paths write what they read in the same way.
- **The `files` are compared in name order.** Today they're added in the order the work folder lists them, which depends on the file system. `send-email` reads them by name.
