import { expect, test } from "vitest";
import { readPublishSettings } from "./config.ts";

test("with nothing set: the process's directory, the job's own sign-in, no quota project", () => {
  expect(readPublishSettings({}, "/work")).toEqual({
    cwd: "/work",
    quotaProject: undefined,
  });
});

test("relative paths start where pnpm was run", () => {
  expect(readPublishSettings({ INIT_CWD: "/repo" }, "/work").cwd).toBe("/repo");
});

test("a supplied quota project is read as it is", () => {
  expect(
    readPublishSettings({ GOOGLE_CLOUD_QUOTA_PROJECT: "your-project-id-dev" }, "/").quotaProject,
  ).toBe("your-project-id-dev");
});
