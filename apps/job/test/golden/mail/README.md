# Golden emails and mail memory

What one `send-email` run sends and remembers, for a known hand-over, mail memory and schedule, at a fixed time.
[ADR 0020](../../../../../docs/adr/0020-the-send-email-job-runs-the-mailer-in-process.md) moves the mailer into the send-email job, and requires that what a run sends and remembers stay byte-identical. `apps/job/src/golden-mail.test.ts` checks it: it runs each scenario through `mailRun` in `apps/job/src/test-golden-mail.ts` and compares every file here byte for byte.

Made on 6 December 2026 from commit `08c3d37` (branch `refactor/mail-in-process`), whose send-email and mailer code is that of `main` at `7dbbcab`, for issue #25. That is the path before ADR 0020: `send-email.ts` with `main.ts`'s wiring, starting `packages/mailer/src/cli.ts` as its own process with `MAIL_ENV=fake`.

## Do not remake them during ADR 0020

They came from the spawn-based mailer. Every slice of ADR 0020 (#24: #26 to #29) must keep them as they are; remaking them from the new code would make the byte-identical test prove nothing. Only `mailRun` changes from slice to slice, so that it runs the path as it is now. A change that means to change an email edits these files by hand, and says so.

They can no longer be remade: since #28 the after-copy runs call the mailer's `afterCopy` in the test's own process, through `send-email-steps.ts` (`main.ts`'s wiring), with the memory in a memory bucket, and the code that wrote them is gone. `events` still starts the mailer as its own process, until #29.

## The scenarios

Every run happens at **2026-10-12T12:00:00Z** (`MAIL_NOW`: Monday 8 AM in Washington, so the program dates and KMC DC Events emails are due) against the saved site's schedule, unless the table says otherwise. The hand-overs are the golden ones in `apps/job/test/golden/` (see its README).

| Folder | Run | Memory before | Emails |
|---|---|---|---|
| `changed` | after a `changed` copy | `inputs/state-failing.json`, website `feed-published.json` | Works again, Schedule changes, Duplicate events, FP dates, TTP dates |
| `changed-first` | after a `changed` copy | none (the first run of all) | Duplicate events, FP dates, TTP dates; the website is kept, but no Schedule changes |
| `same` | after a `same` copy | `inputs/state-sent-today.json`, website `feed-published.json` | none: everything already went out today |
| `failed` | after a `failed` copy | none | Problem |
| `events` | `EMAIL=events`, to the list, by its timer | none | KMC DC Events |
| `reminder` | after a `same` copy, at 2026-11-27T09:07:30Z, schedule `packages/domain/fixtures/schedule-2026-10-17.json` | none | the Foundation Program's No class reminder for Sunday 29 November |

Each folder holds:

- **`emails/`**: every email the fake outbox wrote, in the order sent, named `NN-<subject>.eml`.
- **`memory/`**: the mail memory afterwards (`state.json`, and `website.json` when kept), exactly as the mailer leaves it to push to the bucket.
- **`exit-code.txt`**: the run's exit code (0 in every scenario).

## The inputs

- **`inputs/state-failing.json`**: the memory the day after copying failed: a problem emailed on 11 October, nothing else sent.
- **`inputs/state-sent-today.json`**: the memory after this morning's emails all went out, so a later run sends nothing.

## What the comparison allows

No production code changed to make these repeatable:

- **The time.** `test-freeze-clock.ts` fixes `new Date()` and `Date.now()`: for the whole process when the mailer is started with `node --import` and `GOLDEN_NOW`, or with `fixClock` around an in-process run. That fixes each email's `Date:` header and every time the memory records.
- **The MIME boundary.** It is random in a real run (`kmcdc-<uuid>`); each email's boundary is replaced with `kmcdc-golden-boundary` after it is written.
- **The file names.** The outbox names each file by the real time and subject; the run's log says which files it wrote, in order, and they are saved as `NN-<subject>.eml`. Content is compared in that order.
- **Nothing from this machine.** The mailer's environment has every list secret, `MAIL_FROM`, `MAIL_SETTINGS` and `PUBLISHED_URL` set empty, and placeholder project, region, repository and run URL. The memory before a run is seeded into a memory bucket (after a copy) or a folder (`events`), and read back from there.
