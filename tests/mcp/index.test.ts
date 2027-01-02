import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  indexJsonPath,
  indexMarkdownPath,
  matchesProgressPath,
  purgeProjectIndex,
  renderProjectsMarkdown,
  readProjectIndex,
  refreshProjectIndex,
  upsertIndexedProject
} from "../../src/mcp/index.js";
import type { ProjectSummary } from "../../src/mcp/schema.js";

function summary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    progressPath: "C:/repo/project-progress/Progress.md",
    project: "Demo",
    status: "active",
    path: "C:/repo",
    updated: "2026-06-27",
    lastMilestone: "created",
    deployed: false,
    deploymentUrl: "",
    sensitivity: "normal",
    commitProgress: true,
    resumeSnapshot: "Summary",
    nextAction: "Continue",
    blockers: "None",
    lastRuntime: "",
    ...overrides
  };
}

describe("project index", () => {
  it("scrubs legacy sensitive copies during refresh without creating an unwanted Markdown index", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-legacy-private-"));
    const options = { homeDir, writeMarkdown: false };
    await refreshProjectIndex([], [], options);
    await expect(fs.access(indexMarkdownPath(homeDir))).rejects.toThrow();
    const old = summary({ sensitivity: "sensitive", nextAction: "old private action" });
    await fs.writeFile(indexJsonPath(homeDir), JSON.stringify({ projects: [old] }));
    await fs.writeFile(indexMarkdownPath(homeDir), "# Breadcrumbs Projects\n\nold private action\n");
    await refreshProjectIndex([], [], options);
    for (const index of [indexJsonPath(homeDir), indexMarkdownPath(homeDir)]) {
      expect(await fs.readFile(index, "utf8")).not.toContain("old private action");
    }
  });

  it.each([
    { policy: "sensitivity: sensitive", explicitRoots: false, standalone: false },
    { policy: "index_progress: false", explicitRoots: false, standalone: true },
    { policy: "sensitivity: sensitive", explicitRoots: true, standalone: true },
    { policy: "index_progress: false", explicitRoots: true, standalone: false }
  ])("evicts a previously registered project after changing $policy with roots=$explicitRoots", async ({ policy, explicitRoots, standalone }) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-registered-"));
    const dir = path.join(homeDir, "registered");
    const roots = explicitRoots ? [path.join(homeDir, "other")] : [];
    if (explicitRoots) await fs.mkdir(roots[0]);
    const file = path.join(dir, standalone ? "" : "project-progress", "Progress.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const cached = summary({ path: dir, progressPath: file, nextAction: "withdraw from local indexes" });
    await upsertIndexedProject(cached, { homeDir, writeMarkdown: true });
    await fs.writeFile(file, "---\nproject: Demo\n" + policy + "\n---\n\n## Next Action\n\nnew private text\n");
    const refreshed = await refreshProjectIndex(roots, [], { homeDir });
    expect(refreshed.projects).toEqual([]);
    expect(refreshed.diagnostics).toBeUndefined();
    for (const index of [indexJsonPath(homeDir), indexMarkdownPath(homeDir)]) {
      expect(await fs.readFile(index, "utf8")).not.toMatch(/withdraw from local indexes|new private text/);
    }
  });

  it.runIf(process.platform === "win32")("accepts a short Windows directory spelling but refuses a junction beneath it", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-short-"));
    const long = path.join(homeDir, "Registered project with spaces");
    await fs.mkdir(long);
    // Keep the command constant. Windows can return the long spelling on
    // volumes where creating 8.3 names is disabled.
    const short = execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], {
      cwd: long, encoding: "utf8", windowsHide: true
    }).trim();
    expect(await fs.realpath(short)).toBe(await fs.realpath(long));
    const file = path.join(short, "Progress.md");
    const linked = path.join(short, "link");
    await fs.writeFile(file, "---\nproject: Live\n---\n");
    const target = path.join(homeDir, "other");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "Progress.md"), "---\nproject: Alias\n---\n");
    await fs.symlink(target, linked, "junction");
    try {
      await upsertIndexedProject(summary({ project: "Live", path: short, progressPath: file }), { homeDir });
      await upsertIndexedProject(summary({ project: "Alias", path: linked, progressPath: path.join(linked, "Progress.md") }), { homeDir });
      const result = await refreshProjectIndex([], [], { homeDir });
      expect(result.projects.map(project => project.project)).toEqual(["Live"]);
      expect(result.diagnostics).toBeUndefined();

      await fs.writeFile(file, Buffer.from([0xe9]));
      const invalid = await refreshProjectIndex([], [], { homeDir });
      expect(invalid.projects).toEqual([]);
      expect(invalid.diagnostics?.unreadableFiles).toContain(file);
    } finally {
      await fs.unlink(linked);
    }
  });

  it("reports an unreadable registered file as a partial check without re-publishing its previous action", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-unreadable-"));
    const before = await refreshProjectIndex([], [], { homeDir, now: new Date("2020-01-01") });
    const file = path.join(homeDir, "Progress.md");
    await upsertIndexedProject(summary({ path: homeDir, progressPath: file }), { homeDir });
    await fs.writeFile(file, Buffer.from([0xe9]));
    const refreshed = await refreshProjectIndex([], [], { homeDir });
    expect(refreshed.diagnostics?.unreadableFiles).toContain(file);
    expect(refreshed.projects).toEqual([]);
    expect(refreshed.lastFullScanAt).toBe(before.lastFullScanAt);
    expect(refreshed.scannedRoots).toBeUndefined();
  });

  it("accepts only matching absolute checkout and progress paths in cached entries", () => {
    expect(matchesProgressPath(summary())).toBe(true);
    expect(matchesProgressPath({ path: "C:/Repo", progressPath: "c:\\repo\\Progress.md" })).toBe(true);
    expect(matchesProgressPath({ path: "/left", progressPath: "/right/project-progress/Progress.md" })).toBe(false);
    expect(matchesProgressPath({ path: ".", progressPath: "./Progress.md" })).toBe(false);
  });

  it("discards mismatched cache paths and symlinked folders without reading their content", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-untrusted-"));
    const real = path.join(homeDir, "actual");
    const linked = path.join(homeDir, "linked");
    await fs.mkdir(real);
    await fs.symlink(real, linked, "junction");
    const files = [path.join(real, "Progress.md"), path.join(real, "other.md"), path.join(linked, "Progress.md")];
    for (const file of files.slice(0, 2)) await fs.writeFile(file, "unrelated");
    for (const [index, progressPath] of files.entries()) {
      const dir = [homeDir, real, linked][index];
      await upsertIndexedProject(summary({ path: dir, progressPath }), { homeDir });
    }
    const reads = vi.spyOn(fs, "readFile");
    try {
      const refreshed = await refreshProjectIndex([], [], { homeDir });
      expect(reads.mock.calls.some(([file]) => files.includes(String(file)))).toBe(false);
      expect(refreshed.projects).toEqual([]);
    } finally {
      reads.mockRestore();
    }
  });

  it("removes existing summaries from both caches when a project stops indexing", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-privacy-"));
    const project = summary({ nextAction: "withdraw this action" });
    for (const change of [{ sensitivity: "sensitive" as const }, { indexProgress: false }]) {
      await upsertIndexedProject(project, { homeDir, writeMarkdown: true });
      await upsertIndexedProject({ ...project, ...change }, { homeDir });
      expect((await readProjectIndex({ homeDir })).projects).toEqual([]);
      for (const file of [indexJsonPath(homeDir), indexMarkdownPath(homeDir)]) {
        expect(await fs.readFile(file, "utf8")).not.toContain("withdraw this action");
      }
    }
  });

  it("hides older sensitive records before a refresh and purges only the named checkout", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-purge-"));
    const first = summary();
    const second = summary({ path: "C:/second", progressPath: "C:/second/project-progress/Progress.md" });
    const hidden = summary({ sensitivity: "sensitive", nextAction: "old private action", progressPath: "C:/private/Progress.md" });
    await upsertIndexedProject(first, { homeDir, writeMarkdown: true });
    await fs.writeFile(indexJsonPath(homeDir), JSON.stringify({ projects: [first, second, hidden] }));
    expect((await readProjectIndex({ homeDir })).projects).toEqual([first, second]);
    expect(await purgeProjectIndex(first.path, { homeDir })).toBe(1);
    expect((await readProjectIndex({ homeDir })).projects).toEqual([second]);
    expect(await fs.readFile(indexMarkdownPath(homeDir), "utf8")).not.toContain("C:/repo");
    expect(await fs.readFile(indexJsonPath(homeDir), "utf8")).not.toContain("old private action");
    expect(await purgeProjectIndex(undefined, { homeDir })).toBe(1);
    expect((await readProjectIndex({ homeDir })).projects).toEqual([]);
  });

  it("preserves pagination and the last-write date on an unchanged summary", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-same-"));
    await upsertIndexedProject(summary(), { homeDir, now: new Date("2020-01-01") });
    const before = await readProjectIndex({ homeDir });
    await upsertIndexedProject(summary(), { homeDir });
    expect(await readProjectIndex({ homeDir })).toEqual(before);
  });

  it("keeps pipes and newlines in one Markdown table cell", () => {
    const markdown = renderProjectsMarkdown({
      schemaVersion: 1, updatedAt: "", projects: [summary({ path: "/repo|a\nb", updated: "x|y" })]
    });
    expect(markdown).toContain("| x\\|y | Continue | /repo\\|a b |");
  });

  it("preserves simultaneous upserts and updates an existing Markdown index", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-race-"));
    await refreshProjectIndex([], [], { homeDir });
    await Promise.all(["Alpha", "Beta", "Gamma"].map((project) =>
      upsertIndexedProject(summary({ project, progressPath: path.join(homeDir, project, "Progress.md") }), { homeDir })
    ));
    expect((await readProjectIndex({ homeDir })).projects.map((p) => p.project)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(await fs.readFile(indexMarkdownPath(homeDir), "utf-8")).toContain("| Gamma |");
  });

  it("preserves a concurrent upsert that lands while refreshProjectIndex is scanning", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-concurrent-"));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-scan-root-"));
    const concurrent = summary({
      project: "DuringScan",
      progressPath: path.join(homeDir, "during", "project-progress", "Progress.md"),
      path: path.join(homeDir, "during")
    });
    await refreshProjectIndex([], [], { homeDir });

    const readdir = fs.readdir.bind(fs);
    let injected = false;
    const origReaddir = fs.readdir;
    (fs as { readdir: typeof fs.readdir }).readdir = (async (dir: unknown, options?: unknown) => {
      if (!injected && String(dir) === path.resolve(root)) {
        injected = true;
        await upsertIndexedProject(concurrent, { homeDir });
      }
      return readdir(dir as never, options as never);
    }) as typeof fs.readdir;
    try {
      const refreshed = await refreshProjectIndex([root], [".git", "node_modules"], {
        homeDir,
        now: new Date("2020-01-01T00:00:00Z")
      });
      expect(refreshed.projects.map((p) => p.project)).toContain("DuringScan");
    } finally {
      (fs as { readdir: typeof fs.readdir }).readdir = origReaddir;
    }
  });

  it("merges relative and absolute references to the same progress file", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-path-"));
    const file = path.join("demo", "project-progress", "Progress.md");
    await upsertIndexedProject(summary({ progressPath: file }), { homeDir });
    await upsertIndexedProject(summary({ progressPath: path.resolve(file) }), { homeDir });
    expect((await readProjectIndex({ homeDir })).projects).toHaveLength(1);
  });

  it("discards malformed rows without losing valid cached projects", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-row-"));
    await upsertIndexedProject(summary(), { homeDir });
    await fs.writeFile(indexJsonPath(homeDir), JSON.stringify({ projects: [null, {}, summary(), { ...summary(), nextAction: 42 }] }));
    expect((await readProjectIndex({ homeDir })).projects).toEqual([summary()]);
  });

  it("refreshes JSON and Markdown indexes from discovered projects", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-index-"));

    const index = await refreshProjectIndex(["tests/fixtures"], [".git", "node_modules"], {
      homeDir,
      now: new Date("2026-06-27T12:00:00Z")
    });

    expect(index.projects.map((project) => project.project)).toContain("Valid Fixture");
    expect(await readProjectIndex({ homeDir })).toEqual(index);
    expect(await fs.readFile(indexJsonPath(homeDir), "utf-8")).toContain("Valid Fixture");
    expect(await fs.readFile(indexMarkdownPath(homeDir), "utf-8")).toContain("| Valid Fixture | active |");
    expect(await fs.readFile(indexMarkdownPath(homeDir), "utf-8")).toMatch(/^# Breadcrumbs Projects\n/);
  });

  it("upserts projects by progress path", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-index-"));

    await upsertIndexedProject(summary({ nextAction: "First" }), { homeDir, now: new Date("2026-06-27T12:00:00Z") });
    await upsertIndexedProject(summary({ nextAction: "Second" }), { homeDir, now: new Date("2026-06-27T12:01:00Z") });

    const index = await readProjectIndex({ homeDir });
    expect(index.projects).toHaveLength(1);
    expect(index.projects[0].nextAction).toBe("Second");
    await expect(fs.access(indexMarkdownPath(homeDir))).rejects.toThrow();
  });

  it("treats backslash and forward-slash spellings of one progress path as one project", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-index-"));

    await upsertIndexedProject(summary({ progressPath: "C:\\repo\\project-progress\\Progress.md" }), { homeDir });
    await upsertIndexedProject(summary({ nextAction: "Second" }), { homeDir });

    const index = await readProjectIndex({ homeDir });
    expect(index.projects).toHaveLength(1);
    expect(index.projects[0].nextAction).toBe("Second");
  });

  it("prunes projects deleted from a scanned root on refresh", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-index-"));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-root-"));
    const projectDir = path.join(root, "demo");
    await fs.mkdir(path.join(projectDir, "project-progress"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "project-progress", "Progress.md"),
      `---\nproject: Ephemeral\npath: ${projectDir}\nstatus: active\n---\n\n## Next Action\n\nGo\n`,
      "utf-8"
    );

    const first = await refreshProjectIndex([root], [".git", "node_modules"], { homeDir });
    expect(first.projects.map((project) => project.project)).toContain("Ephemeral");

    await fs.rm(projectDir, { recursive: true, force: true });

    const second = await refreshProjectIndex([root], [".git", "node_modules"], { homeDir });
    expect(second.projects.map((project) => project.project)).not.toContain("Ephemeral");
  });

  it("keeps out-of-root projects that still exist but prunes ones whose file is gone", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-index-"));
    const liveDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-live-"));
    const liveProgress = path.join(liveDir, "project-progress", "Progress.md");
    await fs.mkdir(path.dirname(liveProgress), { recursive: true });
    await fs.writeFile(liveProgress, "live", "utf-8");

    await upsertIndexedProject(summary({ project: "Live", progressPath: liveProgress, path: liveDir }), {
      homeDir,
      now: new Date("2026-06-27T12:00:00Z")
    });
    await upsertIndexedProject(
      summary({ project: "Ghost", progressPath: "C:/gone/project-progress/Progress.md", path: "C:/gone" }),
      { homeDir, now: new Date("2026-06-27T12:01:00Z") }
    );

    const emptyRoot = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-empty-"));
    const refreshed = await refreshProjectIndex([emptyRoot], [".git", "node_modules"], { homeDir });

    const names = refreshed.projects.map((project) => project.project);
    expect(names).toContain("Live");
    expect(names).not.toContain("Ghost");
  });
});

describe("project index file safety", () => {
  it("returns an empty index when projects.json is truncated", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-corrupt-"));
    await fs.mkdir(path.dirname(indexJsonPath(homeDir)), { recursive: true });
    await fs.writeFile(indexJsonPath(homeDir), '{"schemaVersion":1,"proj', "utf-8");

    const index = await readProjectIndex({ homeDir });

    expect(index.projects).toEqual([]);
  });

  it.each(["null", "42", '"text"', "[]"])("returns an empty index when projects.json holds %s", async (content) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-shape-"));
    await fs.mkdir(path.dirname(indexJsonPath(homeDir)), { recursive: true });
    await fs.writeFile(indexJsonPath(homeDir), content, "utf-8");

    const index = await readProjectIndex({ homeDir });

    expect(index).toEqual({ schemaVersion: 1, updatedAt: "", projects: [] });
  });

  it("recovers from a truncated index on the next write and leaves no temp files", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-index-recover-"));
    await fs.mkdir(path.dirname(indexJsonPath(homeDir)), { recursive: true });
    await fs.writeFile(indexJsonPath(homeDir), "{", "utf-8");

    await upsertIndexedProject(summary(), { homeDir });

    expect((await readProjectIndex({ homeDir })).projects).toHaveLength(1);
    expect((await fs.readdir(path.dirname(indexJsonPath(homeDir)))).sort()).toEqual(["projects.json"]);
  });
});
