import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryBucket, WroteFirst } from "@kmcdc/cloud";
import { SEND_EMAIL, websiteRecord } from "@kmcdc/domain";
import { describe, expect, test } from "vitest";
import {
  bucketMailMemory,
  folderMailMemory,
  inMemoryMailMemory,
  mailStateText,
  withMailMemory,
  type MailMemoryPort,
} from "./mail-memory.ts";
import { MailState } from "./mail-state.ts";

// The mail memory (ADR 0020, decisions 4 and 5): one contract, three places it is kept.

interface Kept {
  port: MailMemoryPort;
  /** Writes the state's text straight into the store, as another program might. */
  putState: (text: string) => Promise<void>;
  /** The state and website as stored; null where there is none. */
  stored: () => Promise<{ state: string | null; website: string | null }>;
}

const ADAPTERS: Record<string, () => Promise<Kept>> = {
  bucket: () => {
    const bucket = memoryBucket();
    return Promise.resolve({
      port: bucketMailMemory(bucket, "gs://example-state"),
      putState: async (text) => {
        await bucket.write(
          SEND_EMAIL.state,
          text,
          bucket.files[SEND_EMAIL.state]?.generation ?? "0",
        );
      },
      stored: () =>
        Promise.resolve({
          state: bucket.files[SEND_EMAIL.state]?.text ?? null,
          website: bucket.files[SEND_EMAIL.websiteAtLastChangesEmail]?.text ?? null,
        }),
    });
  },
  folder: async () => {
    const dir = path.join(await mkdtemp(path.join(tmpdir(), "mail-memory-")), ".mail-state");
    const read = (name: string) => readFile(path.join(dir, name), "utf8").catch(() => null);
    return {
      port: folderMailMemory(dir),
      putState: async (text) => {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, "state.json"), text);
      },
      stored: async () => ({
        state: await read("state.json"),
        website: await read("website.json"),
      }),
    };
  },
  "in-memory": () => {
    const port = inMemoryMailMemory();
    return Promise.resolve({
      port,
      putState: (text) => {
        const generation = String(Number(port.files[SEND_EMAIL.state]?.generation ?? "0") + 1);
        port.files[SEND_EMAIL.state] = { text, generation };
        return Promise.resolve();
      },
      stored: () =>
        Promise.resolve({
          state: port.files[SEND_EMAIL.state]?.text ?? null,
          website: port.files[SEND_EMAIL.websiteAtLastChangesEmail]?.text ?? null,
        }),
    });
  },
};

const WEBSITE = websiteRecord({ events: [{ id: "e1" }] });

describe.each(Object.keys(ADAPTERS))("MailMemory in the %s", (name) => {
  const make = () => (ADAPTERS[name] as () => Promise<Kept>)();

  test("none kept yet: an empty memory; keeping it writes the state only", async () => {
    const { port, stored } = await make();
    const open = await port.open();
    expect(open.memory).toEqual({ state: MailState.parse({}), websiteAtLastChangesEmail: null });
    expect(await open.keep()).toHaveLength(1);
    expect(await stored()).toEqual({ state: mailStateText(MailState.parse({})), website: null });
  });

  test("what a run changes is kept, as the next run reads it", async () => {
    const { port, stored } = await make();
    const first = await port.open();
    first.memory.state.eventsSent = "2026-10-12T12:00:00.000Z";
    first.memory.websiteAtLastChangesEmail = WEBSITE;
    expect(await first.keep()).toHaveLength(2);

    const next = await port.open();
    expect(next.memory.state.eventsSent).toBe("2026-10-12T12:00:00.000Z");
    expect(next.memory.websiteAtLastChangesEmail).toBe(WEBSITE);
    expect(await stored()).toEqual({ state: mailStateText(next.memory.state), website: WEBSITE });
  });

  test("nothing changed: nothing written", async () => {
    const { port } = await make();
    const first = await port.open();
    first.memory.websiteAtLastChangesEmail = WEBSITE;
    await first.keep();
    expect(await (await port.open()).keep()).toEqual([]);
  });

  test("another run wrote first: keeping fails, and what it wrote stays", async () => {
    const { port, stored } = await make();
    await (await port.open()).keep();
    const mine = await port.open();
    const theirs = await port.open();
    theirs.memory.state.eventsSent = "theirs";
    await theirs.keep();
    mine.memory.state.eventsSent = "mine";
    await expect(mine.keep()).rejects.toThrow(WroteFirst);
    expect((await stored()).state).toContain('"theirs"');
  });

  test("a state that can't be read is an empty one", async () => {
    const { port, putState } = await make();
    await putState("not json");
    expect((await port.open()).memory.state).toEqual(MailState.parse({}));
  });
});

describe("withMailMemory", () => {
  test("keeps the memory after the work, and returns what it returned", async () => {
    const port = inMemoryMailMemory();
    const lines: string[] = [];
    const value = await withMailMemory(
      port,
      (memory) => {
        memory.state.copiedAt = "2026-10-12T12:00:00.000Z";
        return Promise.resolve(42);
      },
      (line) => lines.push(line),
    );
    expect(value).toBe(42);
    expect(port.files[SEND_EMAIL.state]?.text).toContain("2026-10-12T12:00:00.000Z");
    expect(lines).toEqual(["Mail memory kept in memory"]);
  });

  test("an email that failed: what was sent is still remembered, and the failure goes on", async () => {
    const port = inMemoryMailMemory();
    const work = withMailMemory(port, (memory) => {
      memory.state.eventsSent = "2026-10-12T12:00:00.000Z";
      return Promise.reject(new Error("Gmail said no"));
    });
    await expect(work).rejects.toThrow("Gmail said no");
    expect(port.files[SEND_EMAIL.state]?.text).toContain(
      '"eventsSent": "2026-10-12T12:00:00.000Z"',
    );
  });

  test("another run wrote first: it fails, naming the file", async () => {
    const port = inMemoryMailMemory();
    const run = withMailMemory(port, async (memory) => {
      await withMailMemory(port, (other) => {
        other.state.eventsSent = "theirs";
        return Promise.resolve();
      });
      memory.state.eventsSent = "mine";
    });
    await expect(run).rejects.toThrow(`Another run wrote ${SEND_EMAIL.state} first.`);
    expect(port.files[SEND_EMAIL.state]?.text).toContain('"theirs"');
  });

  test("a memory that can't be opened: the work never runs", async () => {
    const port: MailMemoryPort = {
      where: "gs://unreachable",
      open: () => Promise.reject(new Error("Could not read send-email/state.json (503)")),
    };
    let ran = false;
    await expect(
      withMailMemory(port, () => {
        ran = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow("(503)");
    expect(ran).toBe(false);
  });
});
