import { SnapshotV2 } from "@kmcdc/domain";
import { describe, expect, test } from "vitest";
import golden from "@kmcdc/domain/golden/snapshot-v2.json" with { type: "json" };
import {
  httpPublishedSiteReader,
  memoryPublishedSiteReader,
  noPublishedSiteReader,
  PublishedSiteError,
} from "./published-site-reader.ts";

// The copy's two reads of the stage's site (ADR 0019): the rules copy-cli.ts had, unchanged.

const SITE = "https://stage.example.web.app";
const snapshot = SnapshotV2.parse(golden);

/** A fake fetch that gives `answer` and records each call's address and timeout. */
function fakeFetch(answer: Response | Error) {
  const calls: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      signal: init?.signal,
    });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const APP_PAGE = () => new Response("<!doctype html><title>KMC DC Events</title>", { status: 200 });

async function siteError(promise: Promise<unknown>): Promise<PublishedSiteError> {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PublishedSiteError);
  return error as PublishedSiteError;
}

describe("latest", () => {
  test("reads /v2/feed/latest.json, a trailing slash or not, with a timeout", async () => {
    const { fetch, calls } = fakeFetch(json(golden));
    expect(await httpPublishedSiteReader(`${SITE}//`, fetch).latest()).toEqual(snapshot);
    expect(calls[0]?.url).toBe(`${SITE}/v2/feed/latest.json`);
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  test("404: nothing published", async () => {
    const { fetch } = fakeFetch(new Response("Not found", { status: 404 }));
    expect(await httpPublishedSiteReader(SITE, fetch).latest()).toBeNull();
  });

  test("the app's page, or a schedule this code can't read: replaced, as if none", async () => {
    for (const answer of [APP_PAGE(), json({ schema: 99 })]) {
      const { fetch } = fakeFetch(answer);
      expect(await httpPublishedSiteReader(SITE, fetch).latest()).toBeNull();
    }
  });

  test("another error status: the copy fails closed, naming the address and status", async () => {
    const { fetch } = fakeFetch(new Response("down", { status: 503 }));
    const error = await siteError(httpPublishedSiteReader(SITE, fetch).latest());
    expect(error.message).toBe(
      `Could not read the published schedule at ${SITE}/v2/feed/latest.json (503).`,
    );
  });

  test("no answer: the copy fails closed, naming the address and why", async () => {
    const { fetch } = fakeFetch(new TypeError("fetch failed"));
    const error = await siteError(httpPublishedSiteReader(SITE, fetch).latest());
    expect(error.message).toBe(
      `Could not read the published schedule at ${SITE}/v2/feed/latest.json: fetch failed`,
    );
  });
});

describe("publishedAt", () => {
  const manifest = {
    schema: 2,
    version: snapshot.version,
    publishedAt: "2026-10-07T12:00:00Z",
    snapshots: { "2": `/v2/feed/snapshots/${snapshot.version}.json` },
    minAppBuild: null,
    message: null,
  };

  test("the manifest's publishedAt", async () => {
    const { fetch, calls } = fakeFetch(json(manifest));
    expect(await httpPublishedSiteReader(SITE, fetch).publishedAt()).toBe("2026-10-07T12:00:00Z");
    expect(calls[0]?.url).toBe(`${SITE}/v2/feed/manifest.json`);
  });

  test("404: never published", async () => {
    const { fetch } = fakeFetch(new Response("", { status: 404 }));
    expect(await httpPublishedSiteReader(SITE, fetch).publishedAt()).toBeNull();
  });

  test("an error status, the app's page or no answer: unknown, never an error", async () => {
    for (const answer of [new Response("", { status: 500 }), APP_PAGE(), new Error("timeout")]) {
      const { fetch } = fakeFetch(answer);
      expect(await httpPublishedSiteReader(SITE, fetch).publishedAt()).toBeUndefined();
    }
  });
});

describe("the other adapters", () => {
  test("memory: the schedule it holds, and its publishedAt unless told otherwise", async () => {
    const site = memoryPublishedSiteReader(snapshot);
    expect(await site.latest()).toBe(snapshot);
    expect(await site.publishedAt()).toBe(snapshot.publishedAt);
    expect(await memoryPublishedSiteReader(null, undefined).publishedAt()).toBeUndefined();
  });

  test("none: nothing published, ever", async () => {
    expect(await noPublishedSiteReader.latest()).toBeNull();
    expect(await noPublishedSiteReader.publishedAt()).toBeNull();
  });
});
