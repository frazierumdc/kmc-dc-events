# 0019. The update job runs the copy and the publish in its own process, as functions

- **Status:** Accepted
- **Decided:** 4 December 2026, by the owner, Sean Frazier, in a design review of candidate 1 ("running the copy") from `/improve-codebase-architecture`.
- **Recorded:** Written on 4 December 2026, before the work started.
- **Source decisions:** None (new). Builds on [0014](0014-pipeline-jobs-on-the-cloud-ci-on-github.md) and [0017](0017-the-pipeline-runs-only-on-the-cloud.md).

## Context

The `update-schedule` job (`apps/job/src/main.ts`) runs each step as one of the repository's command-line programs, started as its own process (the comment at the top of `main.ts`).
The copy is `packages/sync/src/copy-cli.ts`, and the publish is `packages/publish/publish-schedule.ts`. They talk to the job through exit codes (0 same, 10 changed, 1 failed, 2 usage) and through files under `/tmp/job/copy`: `summary.md`, `mail/*.json`, `v2/feed/*` and `notify.json`.

That has four costs:

- **The job's steps can't be tested by what they pass.** `updateSchedule`'s tests (`apps/job/src/jobs.test.ts`) see only that a step was called. The wiring in `main.ts`, which reads the files back and builds every argument, has no tests.
- **A crash in the copy sends no Problem email.** An unexpected error exits 1 without writing `problem.json`, and the send-email job sends a Problem email only when that file exists.
- **Settings are found missing halfway through a run.** Each is read where a step needs it. A missing `HOSTING_SITE` breaks the publish only after a copy that found changes, and passes every quiet day before that. A missing `SEND_EMAIL_JOB` passes every run started by the website check.
- **The publish program has its own token code** instead of `packages/cloud`'s.

## Options

| Option | Trade-off |
|---|---|
| Keep separate processes | No change; the costs above stay |
| Run the copy and the publish in-process; the mail stays as it is | The steps become functions with typed results and fakes. The hand-over to the send-email job and the send-email job don't change. The mail waits for candidate 2 |
| Run the copy, the publish and the mail in-process at once | One change for the whole pipeline; reaches the send-email job, its service account and its settings, a much larger change to check |

## Decision

The update job calls the copy and the publish as functions in its own process. The command-line programs stay, as thin wrappers around the same functions.

1. **The copy** is a function in `packages/sync`, with `copyWebsite` inside it.
   - The feed, the published site and the clock are passed in.
   - It writes nothing to disk and never calls `process.exit`.
   - It returns a typed `CopyOutcome`. Its `mail` field holds the same text today's mail files hold.
2. **The published site** is read through a `PublishedSiteReader` in `packages/sync`. (`PublishedSite` is taken: in `@kmcdc/domain` it is the site settings each snapshot carries.)
   - It has two methods: `latest()` (the schedule on the site now) and `publishedAt()` (when it was published).
   - Its rules are today's copy rules, unchanged: 30 and 10 second timeouts, a 404 or the app's page means "none", and a site that doesn't answer fails the copy, closed.
   - It has three adapters: HTTP for the job, in-memory for tests, and none for `pnpm copy --published none`.
   - The website check, reminders, the mailer and the publish keep their own reading code; moving them is candidate 4.
3. **The publish** is a function in `packages/publish`. It takes the schedule's files and a `Hosting` adapter, and gets its access token from `packages/cloud`.
4. **`pnpm copy` and `publish-schedule.ts` stay.**
   - `pnpm copy` keeps its options, its `.copy` folder and its exit codes (0, 10, 1, 2).
   - `publish-schedule.ts` keeps `--dry-run`, the rebuild check and its exit codes.
   - The image check in `apps/job/Dockerfile` still passes unchanged.
5. **The job's steps take and return values.** In `UpdateScheduleSteps`, `copy()` returns a `CopyOutcome`, and `publish(files)`, `tellOpenApps(version)` and `notify(notices)` take their inputs as arguments, so tests check what each step was given.
6. **An unexpected error in the copy is a failed run with a Problem email.**
   - The email says: "The copy stopped because of an error in its code: <message>. Nothing was published; the app keeps the last good schedule."
   - The stack trace goes only to the Cloud Run log.
   - `pnpm copy` writes `problem.json` and exits 1 in the same case.
7. **The update job checks its settings before it takes the lock.**
   - It checks seven: `PUBLISHED_URL`, `WIX_FEED_TOKEN`, `HOSTING_SITE`, `PUBLIC_BASE_URL`, `PROJECT`, `REGION` and `SEND_EMAIL_JOB`.
   - When any are missing, it stops with exit 1 and one message naming every missing one. Nothing is copied or published.
   - `LIVE_URL` and `WIX_FEED_URL` stay optional.
   - The send-email job's settings are not changed.
8. **The hand-over to the send-email job stays byte-identical.** `runs/<run>/hand-over.json` holds the same fields and the same file text for the same feed. The send-email job's code doesn't change.

## Consequences

- The comment at the top of `apps/job/src/main.ts` ("Each step is one of the repository's programs, started as its own process") no longer holds for the copy and the publish, and is rewritten with this change.
- **The job's whole update path can be tested without a cloud.** The test uses `memoryBucket`, a saved feed, an in-memory published site and a fake Hosting. A separate test checks that the hand-over is byte-identical to what the old code wrote for the same feed. A few process-level tests keep the command-line programs' exit codes.
- **Two behaviours change on purpose:**
  - A crash in the copy now sends a Problem email; before, it sent none.
  - An update job with a missing setting now fails every run, before the lock; before, it could pass on quiet days.
- **`/tmp/job` is no longer used by the update job.** `JOB_WORK_DIR` stays for the send-email job.
- **One process instead of three per run.** A memory leak or a hung promise in the copy now affects the job itself. The job's 15-minute Cloud Run timeout still bounds a run.
- **The site is read by four sets of rules until candidate 4.** The website check, the mailer and the publish differ from the copy on caching, retries and what a missing schedule means.
- **The mail still runs as separate programs in the send-email job.** Bringing it in-process is candidate 2, and would need its own decision.
