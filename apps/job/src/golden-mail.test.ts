import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { GOLDEN_MAIL, MAIL_SCENARIOS, mailRun, mailRunFiles } from "./test-golden-mail.ts";

// ADR 0020 moves the mailer into the send-email job. Every slice must leave what a run sends
// and remembers byte-identical to the golden files, made from the code before ADR 0020 (#25).

async function goldenFiles(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, file)] = await readFile(file, "utf8");
  }
  return files;
}

describe("a send-email run sends and remembers exactly what it did before ADR 0020", () => {
  for (const scenario of MAIL_SCENARIOS) {
    test(scenario.name, { timeout: 30_000 }, async () => {
      const golden = await goldenFiles(path.join(GOLDEN_MAIL, scenario.name));
      const now = mailRunFiles(await mailRun(scenario));
      expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
      for (const [name, text] of Object.entries(golden)) expect(now[name], name).toBe(text);
    });
  }
});
