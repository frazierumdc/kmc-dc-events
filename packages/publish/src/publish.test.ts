// @vitest-environment node
import { execFile } from "node:child_process";
import path from "node:path";
import type { HostedFile, Hosting } from "@kmcdc/sync";
import { expect, test } from "vitest";
import { editedSchedule, golden } from "../test/schedule.ts";
import { publishScheduleFiles, siteFilesOverHttp } from "./publish.ts";
import { eventFiles } from "./schedule-files.ts";

// Publishing a schedule (ADR 0019): made from the copy's files and the site now, sent to a
// fake Hosting over its live version.

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const INDEX = '<html><head><title>x</title><meta name="description" content="x" /></head></html>';
const ORIGIN = "https://example.org";
const noPictures = { thumbnail: () => Promise.resolve(null), story: () => Promise.resolve(null) };

/** The site with `golden` published: its pages, and every golden event's files on Hosting. */
function goldenSite() {
  const served = new Map<string, Uint8Array>([
    ["/index.html", new TextEncoder().encode(INDEX)],
    ["/v2/feed/latest.json", bytes(golden.snapshot)],
  ]);
  const reads: string[] = [];
  const site = (sitePath: string) => {
    reads.push(sitePath);
    const file = served.get(sitePath);
    return file ? Promise.resolve(file) : Promise.reject(new Error(`Could not read ${sitePath}`));
  };
  return { site, reads };
}

/** A Hosting holding the live version's files; records what a publish does. */
function fakeHosting(fail?: keyof Hosting) {
  const liveFiles = new Map<string, string>([
    ["/index.html", "hash-of-the-app's-page"],
    ["/assets/app.js", "hash-of-the-app's-code"],
    ...golden.snapshot.events.flatMap((e) =>
      eventFiles(e.id).map((f): [string, string] => [f, `live hash of ${f}`]),
    ),
  ]);
  const held = new Set(liveFiles.values());
  const done = {
    populated: new Map<string, string>(),
    uploaded: [] as string[],
    released: null as { version: string; message: string } | null,
  };
  const step = <T>(name: keyof Hosting, value: T) =>
    fail === name
      ? Promise.reject(new Error(`Hosting ${name} answered 503`))
      : Promise.resolve(value);
  const hosting: Hosting = {
    live: () => step("live", { version: "sites/s/versions/live", config: { headers: [] } }),
    files: () => step("files", liveFiles),
    createVersion: () => step("createVersion", "sites/s/versions/new"),
    populate: (_version, files) => {
      done.populated = new Map(files);
      const required = [...new Set(files.values())].filter((hash) => !held.has(hash));
      return step("populate", { uploadUrl: "https://upload", required });
    },
    upload: (_url, file: Required<HostedFile>) => {
      done.uploaded.push(file.hash);
      return step("upload", undefined);
    },
    finalize: () => step("finalize", undefined),
    release: (version, message) => {
      done.released = { version, message };
      return step("release", undefined);
    },
  };
  return { hosting, done, liveFiles };
}

const moved = editedSchedule((events) =>
  events.map((e) =>
    e.title === "Tuesday Rest and Reflect"
      ? { ...e, start: "2026-10-13T18:30:00-04:00", end: "2026-10-13T19:00:00-04:00" }
      : e,
  ),
);
const movedId =
  golden.snapshot.events.find((e) => e.title === "Tuesday Rest and Reflect")?.id ?? "";

test("a new schedule: an edited event's files are sent, the rest of the site is kept", async () => {
  const { site, reads } = goldenSite();
  const { hosting, done, liveFiles } = fakeHosting();
  const lines: string[] = [];
  const published = await publishScheduleFiles({
    manifest: bytes(moved.manifest),
    snapshot: bytes(moved.snapshot),
    origin: ORIGIN,
    hosting,
    site,
    pictures: noPictures,
    log: (line) => lines.push(line),
  });

  expect(reads).toEqual(["/index.html", "/v2/feed/latest.json"]);
  expect(published).toMatchObject({
    schedule: moved.manifest.version,
    version: "sites/s/versions/new",
  });
  expect(done.released).toEqual({
    version: "sites/s/versions/new",
    message: `schedule ${moved.manifest.version}`,
  });
  // The app's own files and every unchanged event's files are kept as the live version has them.
  expect(done.populated.get("/assets/app.js")).toBe("hash-of-the-app's-code");
  for (const event of golden.snapshot.events.filter((e) => e.id !== movedId))
    for (const file of eventFiles(event.id))
      expect(done.populated.get(file)).toBe(liveFiles.get(file));
  // The moved event's page and calendar file are made again, and sent.
  const [ics = "", page = ""] = eventFiles(movedId);
  expect(done.populated.get(ics)).not.toBe(liveFiles.get(ics));
  expect(done.uploaded).toContain(done.populated.get(page));
  expect(done.populated.has(`/v2/feed/snapshots/${moved.manifest.version}.json`)).toBe(true);
  expect(lines[0]).toMatch(/^Schedule \S+: \d+ files made, \d+ kept from unchanged events\.$/);
  expect(lines[1]).toBe(
    `Published ${moved.manifest.version} as sites/s/versions/new: ${String(published.uploaded)} files sent, ${String(published.kept)} kept.`,
  );
});

test("every file: the schedule on the site isn't read, and nothing is kept from it", async () => {
  const { site, reads } = goldenSite();
  const { hosting, liveFiles, done } = fakeHosting();
  await publishScheduleFiles({
    manifest: bytes(golden.manifest),
    snapshot: bytes(golden.snapshot),
    origin: ORIGIN,
    hosting,
    site,
    message: "rebuilt",
    everyFile: true,
    pictures: noPictures,
  });
  expect(reads).toEqual(["/index.html"]);
  expect(done.released?.message).toBe("rebuilt");
  const [ics = ""] = eventFiles(golden.snapshot.events[0]?.id ?? "");
  expect(done.populated.get(ics)).not.toBe(liveFiles.get(ics));
});

test("a failure on the way releases nothing: the site stays as it was", async () => {
  const { site } = goldenSite();
  const { hosting, done } = fakeHosting("finalize");
  await expect(
    publishScheduleFiles({
      manifest: bytes(moved.manifest),
      snapshot: bytes(moved.snapshot),
      origin: ORIGIN,
      hosting,
      site,
      pictures: noPictures,
    }),
  ).rejects.toThrow("Hosting finalize answered 503");
  expect(done.released).toBeNull();
});

test("the site over HTTP: never a cached copy; a 5xx tried twice more, a 404 not", async () => {
  const calls: { url: string; cache: RequestInit["cache"] }[] = [];
  const waits: number[] = [];
  const answers = [503, 502, 200];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      cache: init?.cache,
    });
    return Promise.resolve(new Response("ok", { status: answers.shift() ?? 404 }));
  };
  const wait = (ms: number) => {
    waits.push(ms);
    return Promise.resolve();
  };
  const read = siteFilesOverHttp(`${ORIGIN}/`, fetch, wait);
  expect(new TextDecoder().decode(await read("/index.html"))).toBe("ok");
  expect(calls.map((c) => c.url)).toEqual(Array(3).fill(`${ORIGIN}/index.html`));
  expect(calls.every((c) => c.cache === "no-cache")).toBe(true);
  expect(waits).toEqual([1_000, 2_000]);

  answers.push(503, 503, 503);
  await expect(read("/v2/feed/latest.json")).rejects.toThrow(
    "Could not read /v2/feed/latest.json (503)",
  );
  calls.length = 0;
  await expect(read("/missing")).rejects.toThrow("Could not read /missing (404)");
  expect(calls).toHaveLength(1);
});

test("publish-schedule.ts without --site and --origin: exit 2, as the image check expects", async () => {
  const cli = path.join(import.meta.dirname, "../publish-schedule.ts");
  const code = await new Promise<number>((resolve) => {
    execFile(process.execPath, [cli], (error) => {
      resolve(error ? Number(error.code) : 0);
    });
  });
  expect(code).toBe(2);
});
