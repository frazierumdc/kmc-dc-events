# 0020. The send-email job runs the mailer in its own process, and the copy hands over its findings as one typed value

- **Status:** Accepted
- **Decided:** 6 December 2026, by the owner, Sean Frazier, in a design review of candidate 1 ("hand the copy's findings to the emails as one typed value") from the second `/improve-codebase-architecture` run.
- **Recorded:** Written on 6 December 2026, before the work started.
- **Source decisions:** None (new). Follows [0019](0019-the-update-job-runs-the-copy-and-publish-in-process.md), which left the mail as it was. Keeps D62 (the send-email job works out Schedule changes) and [0004](0004-one-adapter-knows-the-source.md)'s rule that only one adapter knows the source.

## Context

After 0019, the update job writes `runs/<run>/hand-over.json` with a `files` map: the text of `website.json`, `duplicates.json` and `problem.json`, keyed by file name. The send-email job (`apps/job/src/send-email.ts`) then:

1. reads the website at the last Schedule changes email from the bucket and works out the changes;
2. writes the files, plus `changes.json`, to `/tmp/job/mail`;
3. starts `packages/mailer/src/cli.ts after-copy` as a second process, with the bucket and the folders passed as arguments and environment variables.

The mailer then copies its memory from the bucket into `/tmp/job/mail-state`, reading the kept website a second time. It checks for each file with `existsSync`, reads it with an `as unknown as` cast, and copies the copy's `website.json` over the kept `website.json` after a Schedule changes email. Finally it pushes the memory back to the bucket.

That has four costs:

- **The copy and the emails agree only by file name.** Nothing checks that the files the copy writes are the ones the mailer reads, or what's inside them.
- **Two different things are called `website.json`:** the copy's read and the kept website in the memory.
- **The kept website is read from the bucket twice per run**, once by each process.
- **The send-email run can't be tested by what it passes.** Its steps see only file names and exit codes.

## Options

| Option | Trade-off |
|---|---|
| Typed findings only; the mailer stays a second process | One `findings.json` instead of three files. The second process, the folders on disk, the second read and the command-line contract stay, and the typed value is written to disk and read back |
| In-process for after-copy only | Emails by name stay on the CLI, so one job has two ways to send mail |
| In-process for every send-email run, with typed findings | One way to send mail; the memory is read once and written once; reaches the mailer's memory code and its local commands |

## Decision

The send-email job calls the mailer as functions in its own process, for every run: after a copy and for one email by name. The copy hands over what it found as one typed value.

1. **`CopyFindings`** is a type in `@kmcdc/domain`: `{ problem: ProblemFile | null; website: WebsiteRecord | null; duplicates: DuplicatesFile | null }`. Both terms are in `GLOSSARY.md`.
   - `WebsiteRecord` is the website as JSON text, exactly as the copy read it, branded so it can't be mixed up with other strings.
   - Only the send-email job parses it, into a `FeedEnvelope`. The mailer only keeps it. The domain stays free of the source's shape (0004).
2. **The hand-over** becomes `{ result, published, findings: CopyFindings }`. `runCopy` returns `findings` in place of the `mail` map.
3. **Only the new shape is accepted.** A new send-email that finds an old-shaped hand-over fails that run with a message naming the problem, and its emails are skipped once. The next copy sends them.
4. **`MailMemory`** is an interface in `@kmcdc/mailer`, read and written straight from its store. Opening it gives the mail state and the website at the last Schedule changes email. Keeping it writes back only what changed. It has three adapters:
   - **the bucket**, grown from `state-bucket.ts` on `@kmcdc/cloud`'s `Bucket`. It keeps the rule that a write fails if another run wrote first;
   - **a folder**, `.mail-state/`, for `pnpm mail` on the Mac;
   - **in-memory**, for tests.
5. **`withMailMemory(port, async (memory) => …)`** is the one function around every mail run. It opens the memory, runs the work and keeps the memory, even when an email failed, so what was sent is remembered.
6. **The send-email job works out Schedule changes** (D62). It compares `memory.websiteAtLastChangesEmail` with `findings.website` using `websiteReadChanges`, then calls `afterCopy(ctx, { result, published, findings, changes }, memory)`. `afterCopy` gets plain values, sets the kept website after a Schedule changes email, and returns its failures.
7. **The command-line programs stay, as thin wrappers.**
   - `pnpm copy` writes one `<out>/mail/findings.json` holding the `CopyFindings`.
   - `pnpm mail after-copy --findings <file> --result … [--published]` reads it and calls the same `withMailMemory` and `afterCopy`, with the folder adapter.
   - `pnpm mail <email>` calls the same functions as the job.

## Consequences

- **Behaviour is checked byte for byte.** Before the change, each golden scenario is run through today's send-email with the fake outbox, with a fixed date and MIME boundary. The emails sent and the memory afterwards are saved as golden files. After the change, the same scenarios must give the same bytes.
- **The golden hand-overs from 0019 are regenerated once**, in their own commit, because the hand-over's shape changes on purpose. The diff shows only `files` becoming `findings`.
- **One behaviour changes on purpose:** a send-email run that finds an old-shaped hand-over, during a deploy, fails and sends nothing. Before, there was no second shape.
- **The send-email job no longer uses `/tmp/job`**, so `JOB_WORK_DIR` has no use left and is removed with this change, along with `MAIL_STATE_FILE`.
- **The kept website is read once per run**, through `MailMemory`, instead of twice.
- **One process instead of two per send-email run.** A hung promise in the mailer now affects the job itself; the job's Cloud Run timeout still bounds a run.
- **`pnpm mail after-copy --dir` is replaced by `--findings <file>`**, so local habits and any notes that use `--dir` change.
