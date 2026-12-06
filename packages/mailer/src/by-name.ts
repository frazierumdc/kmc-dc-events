// One email by name (D55), as `pnpm mail <name>` and the send-email job with EMAIL=<name> send
// it (ADR 0020, decision 7). Takes values: the command line reads any file it is given and
// passes what is in it; the job gives none.

import path from "node:path";
import type { DuplicatesFile, MailSettings, ProblemFile, WebsiteReadChanges } from "@kmcdc/domain";
import { mailConfig } from "./config.ts";
import {
  findProgram,
  resendScheduleChanges,
  sendBehind,
  sendDuplicates,
  sendEvents,
  sendNextReminders,
  sendProblem,
  sendProgramDates,
  sendScheduleChanges,
  sendWorking,
  type SendContext,
} from "./send.ts";

/** The emails that can be sent by name, but for `test`, which needs no memory. */
export const EMAIL_NAMES = [
  "schedule-changes",
  "changes",
  "duplicates",
  "events",
  "program-fp",
  "program-ttp",
  "reminders",
  "problem",
  "behind",
  "working",
] as const;
export type EmailName = (typeof EMAIL_NAMES)[number];

export const isEmailName = (name: string): name is EmailName =>
  (EMAIL_NAMES as readonly string[]).includes(name);

export interface EmailByName {
  name: EmailName;
  /** MAIL_SETTINGS, for an email its timer sends (`events` with `scheduled`). */
  settings: MailSettings;
  /** As its timer sends it (`events`): only when due and switched on, remembered (D51). */
  scheduled?: boolean;
  /** For `behind`: since when the app has differed from the website (NT-8). */
  since?: string;
  /** For `changes`: the Schedule changes to tell. */
  changes?: WebsiteReadChanges;
  /** For `duplicates`: what a copy found; otherwise found in the schedule. */
  duplicates?: DuplicatesFile;
  /** For `problem`: what failed; without it, only a preview to `--to me`. */
  problem?: ProblemFile;
}

/** Sends one email by name; throws when it couldn't be sent. */
export async function sendByName(ctx: SendContext, ask: EmailByName): Promise<void> {
  switch (ask.name) {
    case "schedule-changes":
      return resendScheduleChanges(ctx);
    case "changes":
      if (!ask.changes) throw new Error("changes needs the Schedule changes to tell");
      return sendScheduleChanges(ctx, ask.changes);
    case "duplicates":
      return sendDuplicates(ctx, ask.duplicates);
    case "events":
      if (ask.scheduled && !ask.settings.events) {
        ctx.log("KMC DC Events: switched off in MAIL_SETTINGS; not sent.");
        return;
      }
      return sendEvents(ctx, { scheduled: ask.scheduled ?? false });
    case "program-fp":
    case "program-ttp":
      return sendProgramDates(ctx, findProgram(ctx.site, ask.name.slice(8)));
    case "reminders":
      return sendNextReminders(ctx);
    case "problem":
      if (!ask.problem && ctx.to !== "me")
        throw new Error("problem needs a file, or --to me for a preview");
      return sendProblem(ctx, ask.problem);
    case "behind":
      return sendBehind(ctx, ask.since || undefined);
    case "working":
      return sendWorking(ctx);
  }
}

/** "Test from the KMC DC App" to the dev list (DEV_EMAILS); a line saying where it went. */
export async function sendTestEmail(
  env: NodeJS.ProcessEnv,
  outboxDir: string,
  root: string,
): Promise<string> {
  const config = mailConfig(env, { outboxDir, list: "dev" });
  const sentAt = new Date().toISOString();
  const sent = await config.send({
    from: config.from,
    to: config.recipients,
    subject: "Test from the KMC DC App",
    text: `This is a test from the KMC DC app, sent ${sentAt} (MAIL_ENV=${config.env}).\n\nIf you got it, emails can reach this list.\n`,
    html: `<p>This is a test from the KMC DC app, sent ${sentAt} (MAIL_ENV=${config.env}).</p><p>If you got it, emails can reach this list.</p>`,
  });
  const recipients = `${String(sent.recipients)} recipient${sent.recipients === 1 ? "" : "s"}`;
  return config.env === "fake"
    ? `Wrote ${path.relative(root, sent.id)} (${recipients})`
    : `Sent to ${recipients} (Gmail message ${sent.id})`;
}
