// A copy's findings as the files afterCopy reads today (problem.json, website.json,
// duplicates.json, and changes.json from the send-email job), so the emails stay byte for
// byte what they were (#25). Goes when afterCopy takes the findings as values (ADR 0020, #28).

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CopyFindings } from "@kmcdc/domain";

const asFile = (value: unknown) => `${JSON.stringify(value)}\n`;

/** Writes the files for `findings` into `dir`, with `changes` (changes.json's text) when given. */
export async function writeFindingsFiles(
  dir: string,
  findings: CopyFindings,
  changes: string | null,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const files: Record<string, string | null> = {
    "problem.json": findings.problem && asFile(findings.problem),
    "website.json": findings.website,
    "duplicates.json": findings.duplicates && asFile(findings.duplicates),
    "changes.json": changes,
  };
  for (const [name, text] of Object.entries(files))
    if (text !== null) await writeFile(path.join(dir, name), text);
}
