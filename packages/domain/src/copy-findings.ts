import { z } from "zod";
import type { Duplicates } from "./duplicates.ts";
import type { PublishedSite } from "./website.ts";

/**
 * Copy Findings (GLOSSARY.md, ADR 0020): what one copy found that the emails need. The update
 * job hands it to the send-email job inside the hand-over.
 */

/**
 * Website Record: the website's events exactly as one copy read them, as JSON text, the way
 * the mail memory keeps it (one line, ending in a newline). Branded so it is never mixed up
 * with other text. Only the send-email job parses it (ADR 0004: the domain doesn't learn the
 * source's shape); the mailer only keeps it.
 */
export const WebsiteRecord = z.string().brand<"WebsiteRecord">();
export type WebsiteRecord = z.infer<typeof WebsiteRecord>;

/** The Website Record of what a copy read. */
export const websiteRecord = (read: unknown): WebsiteRecord =>
  `${JSON.stringify(read)}\n` as WebsiteRecord;

/** The Problem email's input, when the copy failed (AN-4). */
export const ProblemFile = z.object({
  problem: z.string(),
  failedAt: z.string(),
  /** When the schedule phones have was published; null before the first, absent when unknown. */
  lastPublishedAt: z.string().nullable().optional(),
});
export type ProblemFile = z.infer<typeof ProblemFile>;

/** The Duplicate events email's input, when the schedule has any (AN-13, D51). */
export interface DuplicatesFile {
  duplicates: Duplicates;
  site: PublishedSite;
  copiedAt: string;
}

const isObject = (value: unknown) => typeof value === "object" && value !== null;

/**
 * Checked only as far as its shape: its parts are the copy's own values, passed on as they
 * are (parsing them again would fill in defaults the email never saw).
 */
export const DuplicatesFile = z.object({
  duplicates: z.custom<Duplicates>(isObject),
  site: z.custom<PublishedSite>(isObject),
  copiedAt: z.string(),
});

export const CopyFindings = z.object({
  /** Why the copy failed; null after a copy that passed its checks. */
  problem: ProblemFile.nullable(),
  /** All the website's events now, for the Schedule changes email (D62); null when not read. */
  website: WebsiteRecord.nullable(),
  /** Events listed twice or clashing; null when there are none, or the copy failed. */
  duplicates: DuplicatesFile.nullable(),
});
export type CopyFindings = z.infer<typeof CopyFindings>;
