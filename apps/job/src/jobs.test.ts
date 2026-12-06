import {
  SEND_EMAIL,
  websiteRecord,
  type CopyFindings,
  type FeedEnvelope,
  type Notice,
} from "@kmcdc/domain";
import { inMemoryMailMemory, type AfterCopy } from "@kmcdc/mailer";
import { expect, test } from "vitest";
import fixtures from "@kmcdc/sync/fixtures/wix-events.json" with { type: "json" };
import { HandOver } from "./hand-over.ts";
import { scheduleChanges, sendEmail, type OneEmail, type SendEmailSteps } from "./send-email.ts";
import { updateSchedule, type CopyResult, type UpdateScheduleSteps } from "./update-schedule.ts";

// The two jobs' rules (D63), with every step faked: what runs, in which order, for each
// result of the copy and each way of starting it.

const FEED_FILES = { "manifest.json": "{}", "latest.json": "{}" };
const FINDINGS: CopyFindings = { problem: null, website: websiteRecord({}), duplicates: null };
const NOTICES = [{ kind: "moved", title: "Tuesday Rest and Reflect" }] as unknown as Notice[];

function steps(
  result: CopyResult,
  options: { publishFails?: boolean; tellFails?: boolean; notifyFails?: boolean } = {},
) {
  const calls: string[] = [];
  let handedOver: HandOver | null = null;
  const given: { published?: Record<string, string>; told?: string; notices?: readonly Notice[] } =
    {};
  const fake: UpdateScheduleSteps = {
    lock: () => {
      calls.push("lock");
      return Promise.resolve(() => {
        calls.push("release");
        return Promise.resolve();
      });
    },
    copy: () => {
      calls.push("copy");
      const changed = result === "changed";
      return Promise.resolve({
        status: result,
        summary: "## Update schedule",
        findings: FINDINGS,
        feedFiles: changed ? FEED_FILES : null,
        notices: changed ? NOTICES : null,
      });
    },
    publish: (files) => {
      calls.push("publish");
      given.published = files;
      return options.publishFails
        ? Promise.reject(new Error("Hosting said no"))
        : Promise.resolve("20261008T120000Z-f9b33cd7");
    },
    tellOpenApps: (version) => {
      calls.push("tell open apps");
      given.told = version;
      return options.tellFails ? Promise.reject(new Error("no record")) : Promise.resolve();
    },
    notify: (notices) => {
      calls.push("notify");
      given.notices = notices;
      return options.notifyFails ? Promise.reject(new Error("no messaging")) : Promise.resolve();
    },
    handOver: (h) => {
      calls.push("hand over");
      handedOver = h;
      return Promise.resolve();
    },
    startEmail: () => {
      calls.push("start send-email");
      return Promise.resolve("send-email-abc");
    },
    log: () => undefined,
  };
  return { fake, calls, given, handedOver: () => handedOver };
}

test("a changed copy: published, handed over, send-email started, the lock released last", async () => {
  const s = steps("changed");
  expect(await updateSchedule(s.fake, "")).toEqual({
    result: "changed",
    published: true,
    emailed: true,
    failed: false,
  });
  expect(s.calls).toEqual([
    "lock",
    "copy",
    "publish",
    "tell open apps",
    "notify",
    "hand over",
    "start send-email",
    "release",
  ]);
  expect(s.given).toEqual({
    published: FEED_FILES,
    told: "20261008T120000Z-f9b33cd7",
    notices: NOTICES,
  });
  const handedOver = s.handedOver();
  expect(handedOver).toEqual({
    result: "changed",
    published: true,
    trigger: "",
    findings: FINDINGS,
  });
});

test("the same schedule: nothing published, the emails still get their turn", async () => {
  const s = steps("same");
  expect((await updateSchedule(s.fake, "")).published).toBe(false);
  expect(s.calls).toEqual(["lock", "copy", "hand over", "start send-email", "release"]);
});

test("a copy the check started sends no email when it works (D28)", async () => {
  const s = steps("changed");
  expect(await updateSchedule(s.fake, "wix")).toMatchObject({ published: true, emailed: false });
  expect(s.calls).toEqual([
    "lock",
    "copy",
    "publish",
    "tell open apps",
    "notify",
    "hand over",
    "release",
  ]);
  expect(s.handedOver()?.trigger).toBe("wix");
});

test("a failed copy publishes nothing and always starts send-email, for Problem", async () => {
  for (const trigger of ["", "wix"]) {
    const s = steps("failed");
    expect(await updateSchedule(s.fake, trigger)).toMatchObject({ emailed: true, failed: true });
    expect(s.calls).toEqual(["lock", "copy", "hand over", "start send-email", "release"]);
  }
});

test("a publish that fails: the run fails, and the hand-over says nothing was published", async () => {
  const s = steps("changed", { publishFails: true });
  expect(await updateSchedule(s.fake, "")).toMatchObject({ published: false, failed: true });
  expect(s.handedOver()?.published).toBe(false);
  expect(s.calls.at(-1)).toBe("release");
});

test("open apps are told right after a publish; a record that can't be written fails nothing", async () => {
  const s = steps("changed", { tellFails: true });
  expect(await updateSchedule(s.fake, "wix")).toMatchObject({ published: true, failed: false });
  expect(s.calls.slice(2, 4)).toEqual(["publish", "tell open apps"]);
  const none = steps("changed", { publishFails: true });
  await updateSchedule(none.fake, "");
  expect(none.calls).not.toContain("tell open apps");
});

test("notifications go after the publish; failing to send fails nothing (NT-16, NT-21)", async () => {
  const s = steps("changed", { notifyFails: true });
  expect(await updateSchedule(s.fake, "wix")).toMatchObject({ published: true, failed: false });
  expect(s.calls.slice(2, 5)).toEqual(["publish", "tell open apps", "notify"]);
  const none = steps("changed", { publishFails: true });
  await updateSchedule(none.fake, "");
  expect(none.calls).not.toContain("notify");
  const same = steps("same");
  await updateSchedule(same.fake, "");
  expect(same.calls).not.toContain("notify");
});

test("the lock is released when a step throws", async () => {
  const s = steps("changed");
  s.fake.handOver = () => Promise.reject(new Error("bucket down"));
  await expect(updateSchedule(s.fake, "")).rejects.toThrow("bucket down");
  expect(s.calls.at(-1)).toBe("release");
});

// ---- send-email ----

const events: unknown[] = Object.values(fixtures);
const feed = (list: unknown[] = events): FeedEnvelope => ({
  generatedAt: "2026-10-09T14:58:00Z",
  window: { from: "2026-10-08T04:00:00Z", to: "2027-11-13T04:00:00Z" },
  access: "visitor",
  count: list.length,
  events: list,
});

/** The copy's findings for the website as `list`. */
const found = (list: unknown[] = events): CopyFindings => ({
  problem: null,
  website: websiteRecord(feed(list)),
  duplicates: null,
});

test("Schedule changes: none before a read is kept, none for the same website", () => {
  expect(scheduleChanges(found().website, null)).toBeNull();
  expect(scheduleChanges(found().website, websiteRecord(feed()))).toBeNull();
  expect(scheduleChanges(null, websiteRecord(feed()))).toBeNull();
});

test("Schedule changes: worked out here, from the website now and the read kept (D62)", () => {
  const earlier = websiteRecord(feed(events.slice(1)));
  const changes = scheduleChanges(found().website, earlier);
  expect(changes?.added).toHaveLength(1);
  expect(changes?.readAt).toBe("2026-10-09T14:58:00Z");
});

function mailSteps(handOver: unknown, earlier: string | null = null) {
  const seen: {
    copy?: Omit<AfterCopy, "settings">;
    one?: OneEmail;
    test?: boolean;
    read?: string;
  } = {};
  const memory = inMemoryMailMemory(
    earlier === null
      ? {}
      : { [SEND_EMAIL.websiteAtLastChangesEmail]: { text: earlier, generation: "1" } },
  );
  let failures: string[] = [];
  let sendFails = false;
  const logged: string[] = [];
  const fake: SendEmailSteps = {
    readHandOver: (run) => {
      seen.read = run;
      return Promise.resolve(handOver === null ? null : JSON.stringify(handOver));
    },
    memory,
    afterCopy: (copy, mem) => {
      seen.copy = copy;
      // What the mailer's afterCopy does with the website after a Schedule changes email.
      if (copy.changes) mem.websiteAtLastChangesEmail = copy.findings.website;
      return Promise.resolve(failures);
    },
    emailByName: (one, mem) => {
      seen.one = one;
      if (one.name === "events") mem.state.eventsSent = "2026-10-12";
      return sendFails ? Promise.reject(new Error("Gmail refused it")) : Promise.resolve();
    },
    testEmail: () => {
      seen.test = true;
      return Promise.resolve("Wrote .outbox/test.eml (1 recipient)");
    },
    log: (line) => logged.push(line),
  };
  return {
    fake,
    seen,
    memory,
    logged,
    failWith: (f: string[]) => {
      failures = f;
      sendFails = true;
    },
  };
}

test("after a copy: afterCopy gets the copy's findings and this job's Schedule changes", async () => {
  const handOver: HandOver = { result: "changed", published: true, trigger: "", findings: found() };
  const m = mailSteps(handOver, JSON.stringify(feed(events.slice(1))));
  expect(await sendEmail(m.fake, { run: "update-schedule-xyz" })).toBe(0);
  expect(m.seen.read).toBe("update-schedule-xyz");
  expect(m.seen.one).toBeUndefined();
  expect(m.seen.copy?.result).toBe("changed");
  expect(m.seen.copy?.published).toBe(true);
  expect(m.seen.copy?.findings).toEqual(found());
  expect(m.seen.copy?.changes?.added).toHaveLength(1);
  // The memory is kept after the run: the website the Schedule changes were told from.
  expect(m.memory.files[SEND_EMAIL.websiteAtLastChangesEmail]?.text).toBe(found().website);
});

test("after a failed copy: the Problem as found, no Schedule changes", async () => {
  const findings: CopyFindings = {
    problem: { problem: "Unreadable", failedAt: "2026-10-09T15:00:00.000Z" },
    website: null,
    duplicates: null,
  };
  const m = mailSteps(
    { result: "failed", published: false, trigger: "wix", findings },
    JSON.stringify(feed()),
  );
  expect(await sendEmail(m.fake, { run: "r" })).toBe(0);
  expect(m.seen.copy).toEqual({ result: "failed", published: false, findings, changes: null });
});

test("after a copy, an email that failed fails the run", async () => {
  const m = mailSteps({ result: "same", published: false, trigger: "", findings: found() });
  m.failWith(["Duplicate events: refused"]);
  expect(await sendEmail(m.fake, { run: "r" })).toBe(1);
});

test("an old-shaped hand-over (before ADR 0020): the run fails, naming it, and sends nothing", async () => {
  const old = {
    result: "changed",
    published: true,
    trigger: "",
    files: { "website.json": JSON.stringify(feed()) },
  };
  const m = mailSteps(old, JSON.stringify(feed()));
  await expect(sendEmail(m.fake, { run: "update-schedule-old" })).rejects.toThrow(
    "The hand-over of update-schedule-old has the old shape",
  );
  expect(m.seen.copy).toBeUndefined();
});

test("a hand-over of another shape fails the run, saying what is wrong, and sends nothing", async () => {
  const m = mailSteps({
    result: "changed",
    published: true,
    trigger: "",
    findings: { problem: null },
  });
  await expect(sendEmail(m.fake, { run: "r" })).rejects.toThrow(
    /isn't one this send-email reads: .*website/s,
  );
  expect(m.seen.one).toBeUndefined();
});

test("one email by name, as its timer or a person asks", async () => {
  const timer = mailSteps(null);
  expect(await sendEmail(timer.fake, { email: "events", scheduled: true })).toBe(0);
  expect(timer.seen.one).toEqual({ name: "events", to: "list", scheduled: true });
  // What it sent is remembered: the memory is kept after the email.
  expect(timer.memory.files[SEND_EMAIL.state]?.text).toContain('"eventsSent": "2026-10-12"');
  const alarm = mailSteps(null);
  await sendEmail(alarm.fake, { email: "behind", since: "2026-11-12T01:45:00Z" });
  expect(alarm.seen.one).toEqual({
    name: "behind",
    to: "list",
    scheduled: false,
    since: "2026-11-12T01:45:00Z",
  });
  const person = mailSteps(null);
  await sendEmail(person.fake, { email: "duplicates", to: "me" });
  expect(person.seen.one).toEqual({ name: "duplicates", to: "me", scheduled: false });
});

test("one email by name that couldn't be sent fails the run, naming it", async () => {
  const m = mailSteps(null);
  m.failWith([]);
  expect(await sendEmail(m.fake, { email: "reminders" })).toBe(1);
  expect(m.logged).toContain("reminders: Gmail refused it");
});

test("an email by a name the mailer doesn't know fails the run and sends nothing", async () => {
  const m = mailSteps(null);
  await expect(sendEmail(m.fake, { email: "weekly" })).rejects.toThrow(
    "EMAIL must be test or one of schedule-changes",
  );
  expect(m.seen.one).toBeUndefined();
});

test("a test email: the job run with EMAIL=test runs the mailer's test (the only way to send a real one)", async () => {
  const m = mailSteps(null);
  expect(await sendEmail(m.fake, { email: "test" })).toBe(0);
  expect(m.seen.test).toBe(true);
  expect(m.seen.one).toBeUndefined();
  expect(m.logged).toEqual(["Wrote .outbox/test.eml (1 recipient)"]);
});

test("a run with no hand-over, or nothing asked, fails and sends nothing", async () => {
  const m = mailSteps(null);
  await expect(sendEmail(m.fake, { run: "missing" })).rejects.toThrow("No hand-over");
  await expect(sendEmail(m.fake, {})).rejects.toThrow("Nothing asked");
  expect(m.seen.one).toBeUndefined();
});
