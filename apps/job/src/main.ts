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
// has one), HOSTING_SITE, PUBLIC_BASE_URL (the site's
// address in its pages), PUBLISHED_URL (the site the copy compares with), WIX_FEED_TOKEN,
// SEND_EMAIL_JOB (all but LIVE_URL checked before the lock, config.ts), and TRIGGER=wix when
// the server's check started it (after a publish it also
// sends the copy's notifications, as feed-reader@, D65); send-email: the
// mailer's own (packages/mailer/src/cli.ts). update-schedule calls the copy and the publish
// as functions in this process (ADR 0019; update-steps.ts wires them); send-email starts the
// mailer as its own process. Exit 1 when the run failed.

import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  accessToken,
  cloudBucket,
  LIVE_SCOPES,
  runJob,
  sendMessage,
  writeLiveVersion,
} from "@kmcdc/cloud";
import { SEND_EMAIL, UPDATE_SCHEDULE } from "@kmcdc/domain";
import { siteFilesOverHttp } from "@kmcdc/publish/publish";
import { firebaseHosting, httpPublishedSiteReader, liveFeed, readSyncSettings } from "@kmcdc/sync";
import { jobConfig, readUpdateScheduleSettings } from "./config.ts";
import { writeMailFiles } from "./hand-over.ts";
import { sendEmail } from "./send-email.ts";
import { updateSchedule } from "./update-schedule.ts";
import { updateScheduleSteps } from "./update-steps.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const config = jobConfig();
const { env, need } = config;
const WORK = config.workDir;
const log = (line: string) => {
  console.log(line);
};

/** Runs one of the repository's programs, its output in this run's log; its exit code. */
function run(script: string, args: string[], extra: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, script), ...args], {
      cwd: ROOT,
      env: { ...env, ...extra },
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

/** This run's name: Cloud Run's own, or the time on the Mac. */
const runName = config.execution ?? `local-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const token = () => accessToken(env);
const timed = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
  const started = Date.now();
  try {
    return await work();
  } finally {
    log(`[${what}: ${((Date.now() - started) / 1000).toFixed(1)} s]`);
  }
};

async function main(): Promise<number> {
  const job = need("JOB");
  // Before anything else, and so before the lock: a missing setting stops every run, naming
  // each one (ADR 0019).
  const settings = job === "update-schedule" ? readUpdateScheduleSettings(env) : null;
  const bucket = cloudBucket({ bucket: need("STATE_BUCKET"), token });
  await rm(WORK, { recursive: true, force: true });
  await mkdir(WORK, { recursive: true });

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
    const mailDir = path.join(WORK, "mail");
    const read = async (name: string) => (await bucket.read(name))?.text ?? null;
    return sendEmail(
      {
        readHandOver: (name) => read(UPDATE_SCHEDULE.handOver(name)),
        earlierWebsite: () => read(SEND_EMAIL.websiteAtLastChangesEmail),
        writeFiles: (files) => writeMailFiles(mailDir, files),
        mail: (args) =>
          timed("mail", () =>
            run(
              "packages/mailer/src/cli.ts",
              args[0] === "after-copy" ? [...args, "--dir", mailDir] : args,
              {
                MAIL_STATE_BUCKET: need("STATE_BUCKET"),
                MAIL_STATE_FILE: path.join(WORK, "mail-state/state.json"),
              },
            ),
          ),
        log,
      },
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
