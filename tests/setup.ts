import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// Hooks and the CLI write project-state.json and the MCP index under this home; without it tests
// fill the developer's real ~/.awesome-progress-tracker with temp repos. Child processes inherit it.
const home = mkdtempSync(path.join(os.tmpdir(), "breadcrumbs-test-home-"));
// A developer may run the suite from a host with a custom live profile.
const profileOverrides = ["CODEX_HOME", "GROK_HOME", "CLAUDE_CONFIG_DIR", "HERMES_HOME"] as const;
const saved = profileOverrides.map(key => process.env[key]);
for (const key of profileOverrides) delete process.env[key];
const previousInstallHome = process.env.BREADCRUMBS_HOME;
process.env.BREADCRUMBS_HOME = path.join(home, ".breadcrumbs");
const previous = process.env.AWESOME_PROGRESS_TRACKER_HOME;
process.env.AWESOME_PROGRESS_TRACKER_HOME = home;

afterAll(() => {
  profileOverrides.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  });
  if (previous === undefined) delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
  else process.env.AWESOME_PROGRESS_TRACKER_HOME = previous;
  if (previousInstallHome === undefined) delete process.env.BREADCRUMBS_HOME;
  else process.env.BREADCRUMBS_HOME = previousInstallHome;
  rmSync(home, { recursive: true, force: true });
});
