// node apps/job/src/main.ts    the entry of both Cloud Run jobs (D63); JOB says which:
//
//   JOB=update-schedule   copy → publish → hand over → start send-email, as feed-reader@
//   JOB=send-email        after a copy (RUN=<the copy's run>) or one email (EMAIL=events,
//                         TO=list|me, SCHEDULED=true; SINCE=<time> for behind), as mail-sender@.
//                         By hand: Execute with overrides in Cloud Run, setting EMAIL (and
//                         TO=me for a preview); EMAIL=test sends the test email to DEV_EMAILS
//
// Settings come from the job's own environment and Secret Manager (set by its deploy):
// PROJECT, REGION, STATE_BUCKET; update-schedule: LIVE_URL (the live record, where the stage
// has one), HOSTING_SITE, PUBLIC_BASE_URL (the site's address in its pages), PUBLISHED_URL
// (the site the copy compares with), WIX_FEED_TOKEN, SEND_EMAIL_JOB (all but LIVE_URL checked
// before the lock, config.ts), and TRIGGER=wix when the server's check started it (after a
// publish it also sends the copy's notifications, as feed-reader@, D65); send-email: the
// mailer's own (docs/configuration.md).
//
// Each job is one process that writes no files of its own: update-schedule calls the copy and
// the publish as functions (ADR 0019; update-steps.ts wires them), and send-email calls the
// mailer's afterCopy, or one email by name, with the mail memory in the stage's bucket
// (ADR 0020; send-email-steps.ts wires them). Exit 1 when the run failed.

import path from "node:path";
import {
  accessToken,
  cloudBucket,
  LIVE_SCOPES,
  runJob,
  sendMessage,
  writeLiveVersion,
} from "@kmcdc/cloud";
import { siteFilesOverHttp } from "@kmcdc/publish/publish";
import { firebaseHosting, httpPublishedSiteReader, liveFeed, readSyncSettings } from "@kmcdc/sync";
import { jobConfig, readUpdateScheduleSettings } from "./config.ts";
import { sendEmail } from "./send-email.ts";
import { sendEmailSteps } from "./send-email-steps.ts";
import { updateSchedule } from "./update-schedule.ts";
import { updateScheduleSteps } from "./update-steps.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const config = jobConfig();
const { env, need } = config;
const log = (line: string) => {
  console.log(line);
};

/** This run's name: Cloud Run's own, or the time on the Mac. */
const runName = config.execution ?? `local-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const token = () => accessToken(env);

async function main(): Promise<number> {
  const job = need("JOB");
  // Before anything else, and so before the lock: a missing setting stops every run, naming
  // each one (ADR 0019).
  const settings = job === "update-schedule" ? readUpdateScheduleSettings(env) : null;
  const bucket = cloudBucket({ bucket: need("STATE_BUCKET"), token });

  if (settings) {
    const { trigger, liveUrl } = config;
    // The feed's and the record's addresses, as `pnpm copy` reads them (packages/sync).
    const sync = readSyncSettings(env, process.cwd());
    const origin = settings.publicBaseUrl.replace(/\/+$/, "");
    const outcome = await updateSchedule(
      updateScheduleSteps({
        runName,
        bucket,
        feed: liveFeed({
          token: settings.feedToken,
          url: sync.feedUrl,
          allEventsUrl: sync.allEventsUrl,
        }),
        published: httpPublishedSiteReader(settings.publishedUrl),
        hosting: firebaseHosting({
          site: settings.hostingSite,
          token,
          quotaProject: env.GOOGLE_CLOUD_QUOTA_PROJECT,
        }),
        site: siteFilesOverHttp(origin),
        origin,
        ...(liveUrl
          ? {
              writeLiveVersion: (version: string) =>
                writeLiveVersion({
                  url: liveUrl,
                  version,
                  token: () => accessToken(env, fetch, LIVE_SCOPES),
                }),
            }
          : {}),
        sendMessage: (body) => sendMessage({ project: settings.project, body, token }),
        startEmail: () =>
          runJob({
            project: settings.project,
            region: settings.region,
            job: settings.sendEmailJob,
            env: { RUN: runName },
            token,
          }),
        now: () => new Date(),
        log,
      }),
      trigger,
    );
    log(
      `update-schedule ${runName}${trigger ? ` (${trigger})` : ""}: ${outcome.result}${outcome.published ? ", published" : ""}${outcome.emailed ? ", send-email started" : ""}`,
    );
    return outcome.failed ? 1 : 0;
  }

  if (job === "send-email") {
    return sendEmail(
      sendEmailSteps({
        bucket,
        bucketName: need("STATE_BUCKET"),
        env,
        root: ROOT,
        log,
      }),
      config.email,
    );
  }

  throw new Error(`JOB must be update-schedule or send-email, not ${job}.`);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
