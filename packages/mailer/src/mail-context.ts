// What every email is sent with (SendContext), built the same way for `pnpm mail` (cli.ts) and
// the send-email job (apps/job, ADR 0020): the settings from the environment (cli-settings.ts),
// the site's settings, the repository's address and the published schedule.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { SiteSettings, SnapshotV2 } from "@kmcdc/domain";
import type { CliSettings } from "./cli-settings.ts";
import type { MailMemory } from "./mail-memory.ts";
import { repositoryUrl } from "./repository.ts";
import type { SendContext } from "./send.ts";

export interface MailContextInput {
  env: NodeJS.ProcessEnv;
  /** The repository's root: data/site.json, and its address when GITHUB_REPOSITORY is unset. */
  root: string;
  settings: CliSettings;
  /** Its list, or a preview to DEV_EMAILS. */
  to: "list" | "me";
  memory: MailMemory;
  /** The schedule the emails list; the published one (PUBLISHED_URL) unless given. */
  schedule?: () => Promise<SnapshotV2>;
  log: (line: string) => void;
}

export async function mailContext(input: MailContextInput): Promise<SendContext> {
  const { env, root, settings } = input;
  return {
    env,
    outboxDir: settings.outboxDir,
    to: input.to,
    now: new Date(),
    // The run's own log when it names one; otherwise the Update schedule job's page.
    runUrl: settings.runUrl ?? settings.updateJobUrl,
    updateJobUrl: settings.updateJobUrl,
    repositoryUrl: repositoryUrl(env, root),
    site: SiteSettings.parse(JSON.parse(await readFile(path.join(root, "data/site.json"), "utf8"))),
    schedule: input.schedule ?? publishedSchedule(settings.publishedUrl),
    state: input.memory.state,
    log: input.log,
  };
}

/** The published schedule (`/v2/feed/latest.json` on PUBLISHED_URL), read once when first asked. */
export function publishedSchedule(publishedUrl: string | undefined): () => Promise<SnapshotV2> {
  let read: Promise<SnapshotV2> | null = null;
  return () => {
    read ??= (async () => {
      if (!publishedUrl)
        throw new Error(
          "Set PUBLISHED_URL (the site whose schedule the emails list), or pass --schedule <file>.",
        );
      const url = `${publishedUrl.replace(/\/+$/, "")}/v2/feed/latest.json`;
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok)
        throw new Error(`Could not read the schedule at ${url} (${String(response.status)})`);
      return SnapshotV2.parse(await response.json());
    })();
    return read;
  };
}

/** A schedule saved in a file (`--schedule`), read once when first asked. */
export function savedSchedule(file: string): () => Promise<SnapshotV2> {
  let read: Promise<SnapshotV2> | null = null;
  return () => {
    read ??= readFile(file, "utf8").then((text) => SnapshotV2.parse(JSON.parse(text)));
    return read;
  };
}
