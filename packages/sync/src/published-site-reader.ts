// The stage's site, as the copy reads it (ADR 0019): the schedule on it now, to compare with the
// website, and when it was published, for the Problem email. The rules are the copy's own and
// stay its own: the website check, reminders, the mailer and the publish each read the site
// their own way until they move here (candidate 4).

import { ManifestV2, SnapshotV2 } from "@kmcdc/domain";

export interface PublishedSiteReader {
  /**
   * The schedule on the site now; null when there is none, or none this code can read (it is
   * replaced, as if there were none). Throws PublishedSiteError when the site doesn't answer,
   * so the copy fails closed.
   */
  latest(): Promise<SnapshotV2 | null>;
  /** When the site's schedule was published: null for none, undefined if unknown. Never throws. */
  publishedAt(): Promise<string | null | undefined>;
}

/** The site didn't answer; the message names the address. */
export class PublishedSiteError extends Error {
  override name = "PublishedSiteError";
}

/** The site at `url`, over HTTP. */
export function httpPublishedSiteReader(
  url: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): PublishedSiteReader {
  const base = url.replace(/\/+$/, "");
  return {
    async latest() {
      const address = `${base}/v2/feed/latest.json`;
      let response: Response;
      try {
        response = await fetch(address, { signal: AbortSignal.timeout(30_000) });
      } catch (error) {
        throw new PublishedSiteError(
          `Could not read the published schedule at ${address}: ${(error as Error).message}`,
        );
      }
      if (response.status === 404) return null;
      if (!response.ok)
        throw new PublishedSiteError(
          `Could not read the published schedule at ${address} (${String(response.status)}).`,
        );
      // Hosting answers a missing file with the app's page: not a schedule, so none.
      const parsed = SnapshotV2.safeParse(await response.json().catch(() => null));
      return parsed.success ? parsed.data : null;
    },
    async publishedAt() {
      try {
        const response = await fetch(`${base}/v2/feed/manifest.json`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 404) return null;
        if (!response.ok) return undefined;
        return ManifestV2.parse(await response.json()).publishedAt;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * A site holding `latest`, or nothing; for tests. Its publishedAt is the schedule's, unless
 * given (undefined: unknown).
 */
export function memoryPublishedSiteReader(
  latest: SnapshotV2 | null,
  ...publishedAt: [string | null | undefined] | []
): PublishedSiteReader {
  const when = publishedAt.length > 0 ? publishedAt[0] : (latest?.publishedAt ?? null);
  return {
    latest: () => Promise.resolve(latest),
    publishedAt: () => Promise.resolve(when),
  };
}

/** No site to compare with (`pnpm copy --published none`): nothing was ever published. */
export const noPublishedSiteReader: PublishedSiteReader = memoryPublishedSiteReader(null, null);
