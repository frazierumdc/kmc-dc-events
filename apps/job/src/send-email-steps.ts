// The send-email job's steps, wired (ADR 0020): the mailer's afterCopy, or one email by name,
// called in this process, with the mail memory read straight from the stage's bucket. main.ts gives
// the real bucket and environment; the tests give a memory bucket and the fake outbox, so a
// whole run is tested with main.ts's wiring included.

import type { Bucket } from "@kmcdc/cloud";
import { parseMailSettings, UPDATE_SCHEDULE, type SnapshotV2 } from "@kmcdc/domain";
import {
  afterCopy,
  bucketMailMemory,
  mailContext,
  readCliSettings,
  sendByName,
  sendTestEmail,
  type MailMemory,
} from "@kmcdc/mailer";
import type { SendEmailSteps } from "./send-email.ts";

export interface SendEmailStepsInput {
  /** The stage's bucket: the hand-over and the mail memory. */
  bucket: Bucket;
  /** Its name, for the log. */
  bucketName: string;
  /**
   * The mailer's settings (docs/configuration.md): MAIL_ENV, the sign-in and the lists,
   * MAIL_SETTINGS, PUBLISHED_URL, RUN_URL, PROJECT and REGION.
   */
  env: NodeJS.ProcessEnv;
  /** The repository's root: data/site.json. */
  root: string;
  /** The schedule the emails list; the published one (PUBLISHED_URL) unless given. */
  schedule?: () => Promise<SnapshotV2>;
  log: (line: string) => void;
}

export function sendEmailSteps(input: SendEmailStepsInput): SendEmailSteps {
  const { bucket, env, root, log } = input;
  const context = (to: "list" | "me", memory: MailMemory) =>
    mailContext({
      env,
      root,
      settings: readCliSettings(env, root, root),
      to,
      memory,
      ...(input.schedule ? { schedule: input.schedule } : {}),
      log,
    });
  return {
    readHandOver: async (run) => (await bucket.read(UPDATE_SCHEDULE.handOver(run)))?.text ?? null,
    memory: bucketMailMemory(bucket, input.bucketName),
    async afterCopy(copy, memory) {
      const { settings, warning } = parseMailSettings(env.MAIL_SETTINGS);
      if (warning) log(warning);
      const ctx = await context("list", memory);
      return afterCopy(ctx, { ...copy, settings }, memory);
    },
    async emailByName(one, memory) {
      const { settings, warning } = parseMailSettings(env.MAIL_SETTINGS);
      if (warning && one.name === "events") log(warning);
      await sendByName(await context(one.to, memory), { ...one, settings });
    },
    testEmail: () => sendTestEmail(env, readCliSettings(env, root, root).outboxDir, root),
    log,
  };
}
