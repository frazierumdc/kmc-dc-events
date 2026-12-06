// What one copy hands to Send email (D63): its result and what it found for the emails
// (CopyFindings, ADR 0020), in one file in the bucket, so each job reads one name and nothing
// has to be listed.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CopyFindings } from "@kmcdc/domain";
import { z } from "zod";

export const HandOver = z.object({
  /** The copy's result. */
  result: z.enum(["same", "changed", "failed"]),
  /** The new schedule is on the site. */
  published: z.boolean(),
  /** "wix" when the server's check started the copy; "" for the timer or a person. */
  trigger: z.string(),
  /** What the copy found for the emails (CopyOutcome's `findings`). */
  findings: CopyFindings,
});
export type HandOver = z.infer<typeof HandOver>;

/**
 * A hand-over's text, read. Only today's shape is accepted (ADR 0020, decision 3): one
 * written before it, with the emails' files by name, fails the run, which sends nothing;
 * the next copy hands over what is due.
 */
export function parseHandOver(run: string, text: string): HandOver {
  const value: unknown = JSON.parse(text);
  if (typeof value === "object" && value !== null && "files" in value && !("findings" in value))
    throw new Error(
      `The hand-over of ${run} has the old shape (the emails' files by name, from before ADR 0020), which this send-email no longer reads. No email was sent; the next copy's run sends what is due.`,
    );
  const parsed = HandOver.safeParse(value);
  if (!parsed.success)
    throw new Error(
      `The hand-over of ${run} isn't one this send-email reads: ${z.prettifyError(parsed.error)}`,
    );
  return parsed.data;
}

/** Writes the files into `dir`, which it returns; only plain names, never a path. */
export async function writeMailFiles(dir: string, files: Record<string, string>): Promise<string> {
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    if (name !== path.basename(name)) throw new Error(`Not a file name: ${name}`);
    await writeFile(path.join(dir, name), text);
  }
  return dir;
}
