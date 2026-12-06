// The send-email job (D63): after a copy, everything that is due (D51), from what the copy
// handed over; or one email by name, as its timer or a person asks. After a copy it runs the
// mailer's afterCopy in this process, inside the mail memory (ADR 0020). It works out the
// Schedule changes itself, from all the website's events as the copy read them and the read
// kept at the last Schedule changes email (D62), so the copy never reads the mail memory.

import {
  FeedEnvelope,
  hasReadChanges,
  type WebsiteReadChanges,
  type WebsiteRecord,
} from "@kmcdc/domain";
import {
  withMailMemory,
  type AfterCopy,
  type MailMemory,
  type MailMemoryPort,
} from "@kmcdc/mailer";
import { websiteReadChanges } from "@kmcdc/sync";
import { parseHandOver } from "./hand-over.ts";

/**
 * The Schedule changes to tell, or null when there is nothing to tell: no read kept yet (the
 * first day), no read this time, or nothing changed on the website since the one kept.
 */
export function scheduleChanges(
  record: WebsiteRecord | null,
  earlierWebsite: WebsiteRecord | null,
): WebsiteReadChanges | null {
  const website = parseFeed(record);
  if (!website) return null;
  const changes = websiteReadChanges(parseFeed(earlierWebsite), website);
  return changes && hasReadChanges(changes) ? changes : null;
}

function parseFeed(text: string | null): FeedEnvelope | null {
  if (!text) return null;
  const parsed = FeedEnvelope.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
}

export interface SendEmailSteps {
  /** The hand-over of a run, from the bucket; null when there is none. */
  readHandOver: (run: string) => Promise<string | null>;
  /** Where the mail memory is kept: the stage's bucket. */
  memory: MailMemoryPort;
  /** Everything due after a copy (the mailer's afterCopy), with the memory; its failures. */
  afterCopy: (copy: Omit<AfterCopy, "settings">, memory: MailMemory) => Promise<string[]>;
  /** Runs the mailer with these arguments, for one email by name; its exit code. */
  mail: (args: string[]) => Promise<number>;
  log: (line: string) => void;
}

/** What a run of the job is asked: after a copy (`run`), or one email by name. */
export interface SendEmailAsk {
  run?: string;
  email?: string;
  to?: string;
  scheduled?: boolean;
  /** For `behind`: since when the app has differed from the website (NT-8). */
  since?: string;
}

/** One run; returns its exit code: 1 when an email failed. */
export async function sendEmail(steps: SendEmailSteps, ask: SendEmailAsk): Promise<number> {
  if (ask.run) {
    const text = await steps.readHandOver(ask.run);
    if (text === null) throw new Error(`No hand-over for the run ${ask.run}`);
    // An old-shaped hand-over throws here, before anything is sent (ADR 0020, decision 3).
    const { result, published, findings } = parseHandOver(ask.run, text);
    const run = ask.run;
    const failures = await withMailMemory(
      steps.memory,
      (memory) => {
        // The kept website, read once with the rest of the memory.
        const changes =
          result === "failed"
            ? null
            : scheduleChanges(findings.website, memory.websiteAtLastChangesEmail);
        steps.log(
          `After the copy ${run}: ${result}${published ? ", published" : ""}${changes ? ", with Schedule changes" : ""}`,
        );
        return steps.afterCopy({ result, published, findings, changes }, memory);
      },
      steps.log,
    );
    for (const failure of failures) steps.log(failure);
    return failures.length > 0 ? 1 : 0;
  }
  if (!ask.email) throw new Error("Nothing asked: set RUN (after a copy) or EMAIL (one email).");
  return steps.mail([
    ask.email,
    "--to",
    ask.to === "me" ? "me" : "list",
    ...(ask.scheduled ? ["--scheduled"] : []),
    ...(ask.since ? ["--since", ask.since] : []),
  ]);
}
