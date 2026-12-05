// The update-schedule job (D63): copies the website, publishes a changed schedule, hands
// what it found to send-email and starts it, with one run at a time per project. The only
// way a schedule is published (ADR 0017).

import type { Notice } from "@kmcdc/domain";
import type { CopyOutcome } from "@kmcdc/sync";
import type { HandOver } from "./hand-over.ts";

export type CopyResult = CopyOutcome["status"];

/** Each step, so the order and the rules can be tested without Google or the website. */
export interface UpdateScheduleSteps {
  /** Takes the project's lock, waiting for another run; returns what releases it. */
  lock(): Promise<() => Promise<void>>;
  /** Copies the website (packages/sync's runCopy), in this process (ADR 0019). */
  copy(): Promise<CopyOutcome>;
  /**
   * Puts the new schedule on the site (packages/publish's publishScheduleFiles): the copy's
   * files under /v2/feed/, by path below it. Returns the schedule's version.
   */
  publish(feedFiles: Record<string, string>): Promise<string>;
  /** Tells open apps: writes the new version to the live record (NT-1). */
  tellOpenApps(version: string): Promise<void>;
  /** Sends the notifications for cancelled and moved events (D65), once published. */
  notify(notices: readonly Notice[]): Promise<void>;
  /** Keeps the hand-over in the bucket for send-email. */
  handOver(handOver: HandOver): Promise<void>;
  /** Starts send-email for this run. */
  startEmail(): Promise<string>;
  log(line: string): void;
}

export interface UpdateScheduleOutcome {
  result: CopyResult;
  published: boolean;
  /** send-email was started. */
  emailed: boolean;
  /** The run failed: the copy did, or the publish. */
  failed: boolean;
}

/**
 * One run. A copy the check started ("wix") sends only Problem, when it fails: the timer's
 * next copy sends what else is due (D28). A publish that fails is told like a failed run,
 * and the emails still go, saying nothing was published.
 */
export async function updateSchedule(
  steps: UpdateScheduleSteps,
  trigger: string,
): Promise<UpdateScheduleOutcome> {
  const release = await steps.lock();
  try {
    const copied = await steps.copy();
    const result = copied.status;
    let published = false;
    let publishFailed = false;
    if (result === "changed" && copied.feedFiles) {
      try {
        const version = await steps.publish(copied.feedFiles);
        published = true;
        // Right after the publish, before anything else: open apps hear within seconds. A
        // write that fails is only said: they check the site every minute anyway (NT-2).
        await steps.tellOpenApps(version).catch((error: unknown) => {
          steps.log(
            `Open apps weren't told: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
        // Only once the schedule that holds the change is on the site (NT-16); a failure is
        // only said, as the schedule is the record (NT-21).
        await steps.notify(copied.notices ?? []).catch((error: unknown) => {
          steps.log(
            `Notifications weren't sent: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      } catch (error) {
        publishFailed = true;
        steps.log(`Publishing failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await steps.handOver({ result, published, trigger, files: inNameOrder(copied.mail) });
    let emailed = false;
    if (result === "failed" || trigger !== "wix") {
      steps.log(`Started ${await steps.startEmail()}`);
      emailed = true;
    }
    return { result, published, emailed, failed: result === "failed" || publishFailed };
  } finally {
    await release();
  }
}

/**
 * The emails' files in name order. When the copy wrote them to a folder, the hand-over took
 * the order the folder listed them in, which on the Mac and in the golden hand-overs (#7) is
 * name order; send-email reads them by name.
 */
function inNameOrder(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
