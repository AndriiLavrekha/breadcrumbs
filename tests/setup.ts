import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// Hooks and the CLI write project-state.json and the MCP index under this home; without it tests
// fill the developer's real ~/.awesome-progress-tracker with temp repos. Child processes inherit it.
const home = mkdtempSync(path.join(os.tmpdir(), "breadcrumbs-test-home-"));
const previousInstallHome = process.env.BREADCRUMBS_HOME;
process.env.BREADCRUMBS_HOME = path.join(home, ".breadcrumbs");
const previous = process.env.AWESOME_PROGRESS_TRACKER_HOME;
process.env.AWESOME_PROGRESS_TRACKER_HOME = home;

afterAll(() => {
  if (previous === undefined) delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
  else process.env.AWESOME_PROGRESS_TRACKER_HOME = previous;
  if (previousInstallHome === undefined) delete process.env.BREADCRUMBS_HOME;
  else process.env.BREADCRUMBS_HOME = previousInstallHome;
  rmSync(home, { recursive: true, force: true });
});
