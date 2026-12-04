import { expect, test } from "vitest";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { readJobConfig, readUpdateScheduleSettings, UPDATE_SCHEDULE_SETTINGS } from "./config.ts";

test("with nothing set: the default work directory, no trigger, nothing asked of send-email", () => {
  const config = readJobConfig({});
  expect(config.workDir).toBe("/tmp/job");
  expect(config.execution).toBeUndefined();
  expect(config.trigger).toBe("");
  expect(config.liveUrl).toBeUndefined();
  expect(config.email).toEqual({
    run: undefined,
    email: undefined,
    to: undefined,
    scheduled: false,
    since: undefined,
  });
});

test("the job's own settings are read as they are", () => {
  const env = {
    JOB_WORK_DIR: "/work",
    CLOUD_RUN_EXECUTION: "update-schedule-abc12",
    TRIGGER: "wix",
    LIVE_URL: "https://live.example.org/version.json",
    RUN: "update-schedule-abc12",
    EMAIL: "events",
    TO: "me",
    SCHEDULED: "true",
    SINCE: "2026-10-16T08:00:00Z",
  };
  const config = readJobConfig(env);
  expect(config).toMatchObject({
    workDir: "/work",
    execution: "update-schedule-abc12",
    trigger: "wix",
    liveUrl: "https://live.example.org/version.json",
    email: {
      run: "update-schedule-abc12",
      email: "events",
      to: "me",
      scheduled: true,
      since: "2026-10-16T08:00:00Z",
    },
  });
  expect(config.env).toBe(env);
});

test("only SCHEDULED=true is a scheduled send", () => {
  expect(readJobConfig({ SCHEDULED: "1" }).email.scheduled).toBe(false);
});

test("a required setting is checked when it is read, and the error names it", () => {
  const config = readJobConfig({ JOB: "send-email", STATE_BUCKET: "" });
  expect(config.need("JOB")).toBe("send-email");
  expect(() => config.need("STATE_BUCKET")).toThrow("The job has no STATE_BUCKET setting.");
  expect(() => readJobConfig({}).need("JOB")).toThrow("The job has no JOB setting.");
});

/** update-schedule's seven settings, as a stage's job has them. */
const SEVEN = {
  PUBLISHED_URL: "https://your-project-id-dev.web.app",
  WIX_FEED_TOKEN: "not-a-real-token",
  HOSTING_SITE: "your-project-id-dev",
  PUBLIC_BASE_URL: "https://events-dev.example.org",
  PROJECT: "your-project-id-dev",
  REGION: "us-east4",
  SEND_EMAIL_JOB: "send-email",
};
const without = (...names: string[]) =>
  Object.fromEntries(Object.entries(SEVEN).filter(([name]) => !names.includes(name)));

test("update-schedule's seven settings are read as they are; LIVE_URL isn't one", () => {
  expect(Object.keys(SEVEN)).toEqual([...UPDATE_SCHEDULE_SETTINGS]);
  expect(readUpdateScheduleSettings(SEVEN)).toEqual({
    publishedUrl: "https://your-project-id-dev.web.app",
    feedToken: "not-a-real-token",
    hostingSite: "your-project-id-dev",
    publicBaseUrl: "https://events-dev.example.org",
    project: "your-project-id-dev",
    region: "us-east4",
    sendEmailJob: "send-email",
  });
});

test("one missing or empty: the error names it", () => {
  expect(() => readUpdateScheduleSettings(without("HOSTING_SITE"))).toThrow(
    "The update-schedule job is missing a setting: HOSTING_SITE. Set it on the job in Cloud Run (scripts/setup-update-job.sh).",
  );
  expect(() => readUpdateScheduleSettings({ ...SEVEN, WIX_FEED_TOKEN: "" })).toThrow(
    "missing a setting: WIX_FEED_TOKEN.",
  );
});

test("several missing: one error names them all", () => {
  expect(() => readUpdateScheduleSettings(without("SEND_EMAIL_JOB", "PUBLISHED_URL"))).toThrow(
    "The update-schedule job is missing settings: PUBLISHED_URL, SEND_EMAIL_JOB. Set them on the job in Cloud Run (scripts/setup-update-job.sh).",
  );
  expect(() => readUpdateScheduleSettings({})).toThrow(
    `missing settings: ${UPDATE_SCHEDULE_SETTINGS.join(", ")}.`,
  );
});

/** Runs the job's entry with `env` only; its exit code and what it wrote to stderr. */
function runJob(env: Record<string, string>) {
  return new Promise<{ code: number; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [path.join(import.meta.dirname, "main.ts")],
      { env: { PATH: process.env.PATH ?? "", ...env }, timeout: 20_000 },
      (error, _stdout, stderr) => {
        resolve({ code: error ? Number(error.code) : 0, stderr });
      },
    );
  });
}

test("update-schedule with a setting missing stops before the lock: exit 1, the settings named", async () => {
  // No sign-in and an unreachable bucket: any step past the check would fail differently.
  const { code, stderr } = await runJob({
    JOB: "update-schedule",
    STATE_BUCKET: "no-such-bucket",
    JOB_WORK_DIR: path.join(import.meta.dirname, "no-such-dir"),
    ...without("HOSTING_SITE", "REGION"),
  });
  expect(code).toBe(1);
  // It didn't even make its work folder.
  expect(existsSync(path.join(import.meta.dirname, "no-such-dir"))).toBe(false);
  expect(stderr.trim()).toBe(
    "The update-schedule job is missing settings: HOSTING_SITE, REGION. Set them on the job in Cloud Run (scripts/setup-update-job.sh).",
  );
}, 30_000);
