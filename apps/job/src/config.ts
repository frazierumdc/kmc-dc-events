// The container job's settings, read from its environment in this one module (set by the
// job's deploy; docs/configuration.md lists each variable). main.ts takes the result.
//
// update-schedule checks its seven settings at start, before the lock (ADR 0019): each can be
// needed on any run, depending only on what the website did, so a missing one stops every run
// instead of only the run that reaches its step. send-email's settings, and LIVE_URL (a stage
// with no live record leaves it out), are checked when a step reads them.

export type Env = Record<string, string | undefined>;

/** The settings both jobs can't run without, checked when they are read. */
export type RequiredSetting = "JOB" | "STATE_BUCKET";

/** The settings update-schedule checks before it takes the lock. */
export const UPDATE_SCHEDULE_SETTINGS = [
  "PUBLISHED_URL",
  "WIX_FEED_TOKEN",
  "HOSTING_SITE",
  "PUBLIC_BASE_URL",
  "PROJECT",
  "REGION",
  "SEND_EMAIL_JOB",
] as const;

export interface UpdateScheduleSettings {
  /** PUBLISHED_URL: the site the copy compares with. */
  publishedUrl: string;
  /** WIX_FEED_TOKEN: the feed's bearer token (a secret). */
  feedToken: string;
  /** HOSTING_SITE: the Firebase Hosting site the schedule is published to. */
  hostingSite: string;
  /** PUBLIC_BASE_URL: the site's public address, in its pages and calendar files. */
  publicBaseUrl: string;
  /** PROJECT: the Google project, for notifications and starting send-email. */
  project: string;
  /** REGION: where send-email runs. */
  region: string;
  /** SEND_EMAIL_JOB: the job started after a copy. */
  sendEmailJob: string;
}

/**
 * update-schedule's settings in `env`; throws one error naming every one that is missing or
 * empty. Pure.
 */
export function readUpdateScheduleSettings(env: Env): UpdateScheduleSettings {
  const missing = UPDATE_SCHEDULE_SETTINGS.filter((name) => !env[name]);
  if (missing.length > 0)
    throw new Error(
      `The update-schedule job is missing ${missing.length === 1 ? "a setting" : "settings"}: ${missing.join(", ")}. Set ${missing.length === 1 ? "it" : "them"} on the job in Cloud Run (scripts/setup-update-job.sh).`,
    );
  const value = (name: (typeof UPDATE_SCHEDULE_SETTINGS)[number]) => env[name] ?? "";
  return {
    publishedUrl: value("PUBLISHED_URL"),
    feedToken: value("WIX_FEED_TOKEN"),
    hostingSite: value("HOSTING_SITE"),
    publicBaseUrl: value("PUBLIC_BASE_URL"),
    project: value("PROJECT"),
    region: value("REGION"),
    sendEmailJob: value("SEND_EMAIL_JOB"),
  };
}

export interface JobConfig {
  /** The whole environment: the programs each step starts inherit it, and the sign-in reads it. */
  env: Env;
  /** JOB_WORK_DIR: where a run keeps its files. */
  workDir: string;
  /** Cloud Run's own name for this run; undefined on a developer's machine. */
  execution: string | undefined;
  /** TRIGGER: "wix" when the server's check started the run; "" otherwise. */
  trigger: string;
  /** LIVE_URL: the live record open apps listen to, where the stage has one. */
  liveUrl: string | undefined;
  /** What send-email was started for. */
  email: {
    run: string | undefined;
    email: string | undefined;
    to: string | undefined;
    scheduled: boolean;
    since: string | undefined;
  };
  /** A required setting's value; throws, naming it, when it is missing or empty. */
  need: (name: RequiredSetting) => string;
}

/** The job's settings in `env`. Pure. */
export function readJobConfig(env: Env): JobConfig {
  return {
    env,
    workDir: env.JOB_WORK_DIR ?? "/tmp/job",
    execution: env.CLOUD_RUN_EXECUTION,
    trigger: env.TRIGGER ?? "",
    liveUrl: env.LIVE_URL,
    email: {
      run: env.RUN,
      email: env.EMAIL,
      to: env.TO,
      scheduled: env.SCHEDULED === "true",
      since: env.SINCE,
    },
    need: (name) => {
      const value = env[name];
      if (!value) throw new Error(`The job has no ${name} setting.`);
      return value;
    },
  };
}

/** The settings of this process. */
export function jobConfig(): JobConfig {
  return readJobConfig(process.env);
}
