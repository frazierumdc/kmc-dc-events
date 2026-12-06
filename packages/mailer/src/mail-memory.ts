// The mail memory (ADR 0020, decisions 4 and 5): the mail state (mail-state.ts) and the website
// at the last Schedule changes email (D62), read straight from where they are kept and written
// back once, after the run, only where they changed. A write names the version it read, so
// it fails when another run wrote first, never overwriting what that run sent.
//
// Three adapters over one rule: the environment's bucket (D63, docs/architecture/storage.md),
// a folder (`.mail-state/` for `pnpm mail` on the Mac), and in-memory for tests.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { memoryBucket, WroteFirst, type Bucket, type Stored } from "@kmcdc/cloud";
import { SEND_EMAIL, type WebsiteRecord } from "@kmcdc/domain";
import { MailState } from "./mail-state.ts";

/** What one mail run reads and changes. */
export interface MailMemory {
  state: MailState;
  /** All the website's events as read at the last Schedule changes email; null before the first. */
  websiteAtLastChangesEmail: WebsiteRecord | null;
}

/** Where the mail memory is kept. */
export interface MailMemoryPort {
  /** Where, for the log. */
  readonly where: string;
  /** Reads the memory. Throws when it can't be read: sending without it would send again. */
  open(): Promise<OpenMailMemory>;
}

export interface OpenMailMemory {
  memory: MailMemory;
  /**
   * Writes back what changed since it was opened; throws WroteFirst when another run wrote
   * it since. Returns the names written.
   */
  keep(): Promise<string[]>;
}

/**
 * Opens the memory, runs `work` with it and keeps it, even when `work` failed, so what was
 * sent is remembered. Fails when another run wrote first.
 */
export async function withMailMemory<T>(
  port: MailMemoryPort,
  work: (memory: MailMemory) => Promise<T>,
  log: (line: string) => void = () => undefined,
): Promise<T> {
  const open = await port.open();
  const keep = async () => {
    const written = await open.keep();
    if (written.length > 0) log(`Mail memory kept in ${port.where}`);
  };
  let value: T;
  try {
    value = await work(open.memory);
  } catch (error) {
    await keep().catch((keepError: unknown) => {
      throw new AggregateError([error, keepError], "The mail run failed, and so did keeping it.");
    });
    throw error;
  }
  await keep();
  return value;
}

/** The text a mail state is kept as. */
export const mailStateText = (state: MailState) => `${JSON.stringify(state, null, 2)}\n`;

/** A mail state's text, read; an empty memory when there is none or it can't be read. */
function parseMailState(text: string | null): MailState {
  try {
    return MailState.parse(text === null ? {} : JSON.parse(text));
  } catch {
    return MailState.parse({});
  }
}

/** Files with versions: what each adapter gives the one rule below. */
type VersionedFiles = Pick<Bucket, "read" | "write">;

function storedMailMemory(
  files: VersionedFiles,
  names: { state: string; website: string },
  where: string,
): MailMemoryPort {
  return {
    where,
    async open() {
      const none: Stored = { text: "", generation: "0" };
      const state = (await files.read(names.state)) ?? none;
      const website = (await files.read(names.website)) ?? none;
      const memory: MailMemory = {
        state: parseMailState(state.generation === "0" ? null : state.text),
        websiteAtLastChangesEmail:
          website.generation === "0" ? null : (website.text as WebsiteRecord),
      };
      return {
        memory,
        async keep() {
          const written: string[] = [];
          const changes: [string, string | null, Stored][] = [
            [names.state, mailStateText(memory.state), state],
            [names.website, memory.websiteAtLastChangesEmail, website],
          ];
          for (const [name, text, before] of changes) {
            if (text === null || (before.generation !== "0" && text === before.text)) continue;
            await files.write(name, text, before.generation);
            written.push(name);
          }
          return written;
        },
      };
    },
  };
}

/** The bucket's names for the memory (docs/architecture/storage.md). */
const BUCKET_NAMES = { state: SEND_EMAIL.state, website: SEND_EMAIL.websiteAtLastChangesEmail };

/** The memory in the environment's bucket (D63). */
export function bucketMailMemory(bucket: Bucket, where: string): MailMemoryPort {
  return storedMailMemory(bucket, BUCKET_NAMES, where);
}

/** The memory in a folder: `state.json` and `website.json`. A file's version is its hash. */
export function folderMailMemory(dir: string): MailMemoryPort {
  const version = (text: string) => createHash("sha256").update(text).digest("hex");
  const read = async (name: string): Promise<Stored | null> => {
    const text = await readFile(path.join(dir, name), "utf8").catch(() => null);
    return text === null ? null : { text, generation: version(text) };
  };
  const files: VersionedFiles = {
    read,
    async write(name, text, generation) {
      if (((await read(name))?.generation ?? "0") !== generation) throw new WroteFirst(name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, name), text);
      return version(text);
    },
  };
  return storedMailMemory(files, { state: "state.json", website: "website.json" }, dir);
}

/** The memory in memory, under the bucket's names; for tests. */
export function inMemoryMailMemory(
  files: Record<string, Stored> = {},
): MailMemoryPort & { files: Record<string, Stored> } {
  const bucket = memoryBucket(files);
  return { ...storedMailMemory(bucket, BUCKET_NAMES, "memory"), files: bucket.files };
}
