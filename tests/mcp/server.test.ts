import { describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  archiveFoldedItems,
  boundProjectSummaries,
  conflictPayload,
  compactProjectListItem,
  createServer,
  errorResult,
  lastMilestoneSchema,
  projectSelectorSchema,
  projectsJson,
  progressSectionSchema,
  gateFrontmatterUpdates,
  refreshProjectsJson,
  resolveProject,
  rootsFromEnv,
  sectionContentSchema,
  successResult,
  toolDefinitions
} from "../../src/mcp/server.js";
import { readProjectIndex, refreshProjectIndex, upsertIndexedProject, writeProjectIndex } from "../../src/mcp/index.js";
import type { ProjectSummary } from "../../src/mcp/schema.js";
import { replaceFrontmatterValue } from "../../src/mcp/writer.js";
import { parseFrontmatter } from "../../src/mcp/markdown.js";

function indexSummary(overrides: Partial<ProjectSummary>): ProjectSummary {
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

async function withIndex(
  projects: ProjectSummary[],
  run: () => Promise<void>
): Promise<void> {
  const previousHome = process.env.AWESOME_PROGRESS_TRACKER_HOME;
  const previousRoots = process.env.PROJECT_PROGRESS_ROOTS;
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
  process.env.AWESOME_PROGRESS_TRACKER_HOME = homeDir;
  delete process.env.PROJECT_PROGRESS_ROOTS;
  await writeProjectIndex({ schemaVersion: 1, updatedAt: "2026-06-27T00:00:00Z", projects }, { homeDir });
  try {
    await run();
  } finally {
    if (previousHome === undefined) delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
    else process.env.AWESOME_PROGRESS_TRACKER_HOME = previousHome;
    if (previousRoots === undefined) delete process.env.PROJECT_PROGRESS_ROOTS;
    else process.env.PROJECT_PROGRESS_ROOTS = previousRoots;
  }
}

describe("MCP server tools", () => {
  it("advertises the package version under the Breadcrumbs protocol identity", async () => {
    const pkg = JSON.parse(await fs.readFile("package.json", "utf-8"));
    const server = createServer();
    const client = new Client({ name: "rename-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getServerVersion()).toEqual({ name: "breadcrumbs", version: pkg.version });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns typed success and actionable error envelopes", () => {
    expect(successResult({ updated: true }, "Progress updated.")).toMatchObject({
      structuredContent: { updated: true },
      isError: false
    });
    expect(errorResult("project_not_found", "Project not found.", "Refresh projects and retry.")).toMatchObject({
      structuredContent: { error: { code: "project_not_found" } },
      isError: true
    });
  });

  it("rejects invalid write input at the MCP schema boundary", () => {
    expect(projectSelectorSchema.safeParse("  ").success).toBe(false);
    expect(progressSectionSchema.safeParse("Not A Real Section").success).toBe(false);
    expect(sectionContentSchema.safeParse("x".repeat(4001)).success).toBe(false);
    expect(lastMilestoneSchema.safeParse("x".repeat(241)).success).toBe(false);
  });

  it("marks individually truncated compact fields", () => {
    expect(compactProjectListItem(indexSummary({ nextAction: "x".repeat(1001) }))).toMatchObject({
      nextAction: `${"x".repeat(997)}...`,
      truncatedFields: ["nextAction"]
    });
  });

  it("defines compact progress tools", () => {
    expect(toolDefinitions.map((tool) => tool.name)).toEqual([
      "list_projects",
      "refresh_projects",
      "read_project_progress",
      "update_project_progress",
      "mark_project_status",
      "set_project_gates"
    ]);
  });

  it("does not scan the launch cwd when PROJECT_PROGRESS_ROOTS is unset or blank", () => {
    expect(rootsFromEnv(undefined)).toEqual([]);
    expect(rootsFromEnv(" ;  ")).toEqual([]);
  });

  it("returns no projects when PROJECT_PROGRESS_ROOTS is unset", async () => {
    const previousRoots = process.env.PROJECT_PROGRESS_ROOTS;
    const previousHome = process.env.AWESOME_PROGRESS_TRACKER_HOME;
    process.env.AWESOME_PROGRESS_TRACKER_HOME = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    delete process.env.PROJECT_PROGRESS_ROOTS;

    try {
      expect(JSON.parse(await projectsJson())).toEqual({
        items: [],
        total: 0,
        returned: 0,
        truncated: false,
        indexUpdatedAt: "",
        indexAgeMs: null,
        refreshRecommended: true,
        rootsConfigured: [],
        hint: expect.stringContaining("PROJECT_PROGRESS_ROOTS is not set")
      });
    } finally {
      if (previousHome === undefined) {
        delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
      } else {
        process.env.AWESOME_PROGRESS_TRACKER_HOME = previousHome;
      }
      if (previousRoots === undefined) {
        delete process.env.PROJECT_PROGRESS_ROOTS;
      } else {
        process.env.PROJECT_PROGRESS_ROOTS = previousRoots;
      }
    }
  });

  it("returns a bounded summary envelope for the default project list", async () => {
    await withIndex(
      [
        indexSummary({ project: "First", resumeSnapshot: "Long private resume context.", blockers: "None." }),
        indexSummary({ project: "Second", progressPath: "C:/second/project-progress/Progress.md", path: "C:/second" })
      ],
      async () => {
        expect(JSON.parse(await projectsJson())).toEqual({
          items: [
            { project: "First", status: "active", updated: "2026-06-27", nextAction: "Continue", path: "C:/repo", truncatedFields: [] },
            { project: "Second", status: "active", updated: "2026-06-27", nextAction: "Continue", path: "C:/second", truncatedFields: [] }
          ],
          total: 2,
          returned: 2,
          truncated: false,
          indexUpdatedAt: "2026-06-27T00:00:00Z",
          indexAgeMs: expect.any(Number),
          refreshRecommended: true,
          rootsConfigured: [],
          hint: expect.stringContaining("PROJECT_PROGRESS_ROOTS is not set")
        });
      }
    );
  });

  it("tells the caller to restart the session after changing roots when none are set", async () => {
    await withIndex([], async () => {
      const list = JSON.parse(await projectsJson());
      const refresh = JSON.parse(await refreshProjectsJson());
      for (const result of [list, refresh]) {
        expect(result.rootsConfigured).toEqual([]);
        expect(result.hint).toContain("exact path");
        expect(result.hint).toContain("restart");
      }
    });
  });

  it("names indexed projects outside the configured roots and stays quiet when all are covered", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-roots-"));
    const inside = path.join(root, "inside", "project-progress", "Progress.md");
    await withIndex(
      [
        indexSummary({ project: "Inside", progressPath: inside, path: path.dirname(path.dirname(inside)) }),
        indexSummary({ project: "Outside", progressPath: "C:/elsewhere/project-progress/Progress.md", path: "C:/elsewhere" })
      ],
      async () => {
        process.env.PROJECT_PROGRESS_ROOTS = root;
        const list = JSON.parse(await projectsJson());
        expect(list.rootsConfigured).toEqual([root]);
        expect(list.hint).toContain("1 indexed project(s) are outside PROJECT_PROGRESS_ROOTS");
        expect(list.hint).toContain("C:/elsewhere/project-progress/Progress.md");
        expect(list.hint).not.toContain(inside);

        process.env.PROJECT_PROGRESS_ROOTS = "C:/elsewhere;" + root;
        expect(JSON.parse(await projectsJson()).hint).toBeUndefined();
      }
    );
  });

  it("returns refresh statistics without repeating the full project list", async () => {
    await withIndex([indexSummary({ project: "First" })], async () => {
      const result = JSON.parse(await refreshProjectsJson());
      expect(result).toMatchObject({ refreshed: true, total: 0 });
      expect(result.projects).toBeUndefined();
    });
  });

  it("keeps a stale full scan stale after a single-project write", async () => {
    await withIndex([], async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-roots-"));
      process.env.PROJECT_PROGRESS_ROOTS = root;
      const now = new Date("2020-01-01");
      await refreshProjectIndex([root], [], { now });
      await upsertIndexedProject(indexSummary({}));
      const result = JSON.parse(await projectsJson());
      expect(result.refreshRecommended).toBe(true);
      expect(result.lastFullScanAt).toBe(now.toISOString());
      expect(result.indexUpdatedAt).not.toBe(result.lastFullScanAt);
      await refreshProjectIndex([root], []);
      expect(JSON.parse(await projectsJson()).refreshRecommended).toBe(false);
      process.env.PROJECT_PROGRESS_ROOTS = path.join(root, "other");
      expect(JSON.parse(await projectsJson()).refreshRecommended).toBe(true);
    });
  });

  it("splits configured roots on semicolons", () => {
    expect(rootsFromEnv("C:/one; C:/two ;")).toEqual(["C:/one", "C:/two"]);
  });

  it("caps project summaries and truncates long compact fields", () => {
    const longText = "abcdefghijklmnopqrstuvwxyz";
    const summaries: ProjectSummary[] = Array.from({ length: 3 }, (_, index) => ({
      progressPath: longText,
      project: longText,
      status: "active",
      path: longText,
      updated: longText,
      lastMilestone: longText,
      deployed: false,
      deploymentUrl: longText,
      sensitivity: "normal",
      commitProgress: true,
      resumeSnapshot: longText,
      nextAction: longText,
      blockers: longText,
      lastRuntime: longText
    }));

    const bounded = boundProjectSummaries(summaries, { maxProjects: 2, maxStringLength: 12 });

    expect(bounded).toHaveLength(2);
    expect(bounded[0].progressPath).toBe("abcdefghi...");
    expect(bounded[0].project).toBe("abcdefghi...");
    expect(bounded[0].path).toBe("abcdefghi...");
    expect(bounded[0].updated).toBe("abcdefghi...");
    expect(bounded[0].lastMilestone).toBe("abcdefghi...");
    expect(bounded[0].deploymentUrl).toBe("abcdefghi...");
    expect(bounded[0].resumeSnapshot).toBe("abcdefghi...");
    expect(bounded[0].nextAction).toBe("abcdefghi...");
    expect(bounded[0].blockers).toBe("abcdefghi...");
    expect(bounded[0].lastRuntime).toBe("abcdefghi...");
    expect("lastRuntime" in compactProjectListItem(indexSummary({}))).toBe(false);
    const missingRuntime = boundProjectSummaries([
      { ...indexSummary({}), lastRuntime: undefined as never }
    ]);
    expect(missingRuntime[0].lastRuntime).toBe("");
  });

  it("can resolve an organization/project name", async () => {
    await withIndex([indexSummary({ project: "org/demo" })], async () => {
      expect((await resolveProject("org/demo")).project?.project).toBe("org/demo");
    });
  });

  it("resolves a unique project by name", async () => {
    await withIndex([indexSummary({ project: "Solo", progressPath: "C:/solo/project-progress/Progress.md", path: "C:/solo" })], async () => {
      const resolution = await resolveProject("Solo");
      expect(resolution.error).toBeUndefined();
      expect(resolution.project?.path).toBe("C:/solo");
    });
  });

  it("errors on an ambiguous name instead of editing the first match", async () => {
    await withIndex(
      [
        indexSummary({ project: "Dup", progressPath: "C:/one/project-progress/Progress.md", path: "C:/one" }),
        indexSummary({ project: "Dup", progressPath: "C:/two/project-progress/Progress.md", path: "C:/two" })
      ],
      async () => {
        const resolution = await resolveProject("Dup");
        expect(resolution.project).toBeUndefined();
        expect(resolution.error).toContain("ambiguous");
        expect(resolution.error).toContain("C:/one");
        expect(resolution.error).toContain("C:/two");
      }
    );
  });

  it("disambiguates duplicate names by exact path selector", async () => {
    await withIndex(
      [
        indexSummary({ project: "Dup", progressPath: "C:/one/project-progress/Progress.md", path: "C:/one" }),
        indexSummary({ project: "Dup", progressPath: "C:/two/project-progress/Progress.md", path: "C:/two" })
      ],
      async () => {
        const resolution = await resolveProject("C:/two");
        expect(resolution.error).toBeUndefined();
        expect(resolution.project?.path).toBe("C:/two");
      }
    );
  });

  it("resolves a Progress.md outside PROJECT_PROGRESS_ROOTS when the caller names its exact path", async () => {
    await withIndex([], async () => {
      const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-outside-root-"));
      const progressDir = path.join(projectDir, "project-progress");
      await fs.mkdir(progressDir, { recursive: true });
      const progressPath = path.join(progressDir, "Progress.md");
      await fs.writeFile(
        progressPath,
        [
          "---",
          "project: Outside Root",
          "status: active",
          "updated: 2026-06-27",
          "---",
          "",
          "## Resume Snapshot",
          "",
          "Fresh checkout, never scanned.",
          "",
          "## Next Action",
          "",
          "Do the thing.",
          "",
          "## Blockers",
          "",
          "None."
        ].join("\n"),
        "utf-8"
      );

      try {
        const byProjectDir = await resolveProject(projectDir);
        expect(byProjectDir.error).toBeUndefined();
        expect(byProjectDir.project?.project).toBe("Outside Root");

        const byExactFile = await resolveProject(progressPath);
        expect(byExactFile.error).toBeUndefined();
        expect(byExactFile.project?.nextAction).toBe("Do the thing.");
      } finally {
        await fs.rm(projectDir, { recursive: true, force: true });
      }
    });
  });

  it("returns bounded selector suggestions when a project is not found", async () => {
    await withIndex([indexSummary({ project: "Solo" })], async () => {
      const resolution = await resolveProject("sol");
      expect(resolution.error).toBe("project not found");
      expect(resolution.suggestions).toEqual([expect.objectContaining({ project: "Solo", path: "C:/repo" })]);
    });
  });

  it("points the package mcp script at the emitted server path", async () => {
    const packageJson = JSON.parse(await fs.readFile(path.join(process.cwd(), "package.json"), "utf-8"));

    expect(packageJson.scripts.mcp).toBe("node dist/src/mcp/server.js");
  });

});

describe("set_project_gates", () => {
  it("is registered in the tool list", () => {
    expect(toolDefinitions.map((tool) => tool.name)).toContain("set_project_gates");
  });
});

describe("gateFrontmatterUpdates", () => {
  it("maps only supplied gates to prefixed frontmatter keys", () => {
    expect(gateFrontmatterUpdates({ tests: "failing", deploy: "not-started" })).toEqual([
      ["gate_tests", "failing"],
      ["gate_deploy", "not-started"]
    ]);
  });

  it("returns an empty list when no gates are supplied", () => {
    expect(gateFrontmatterUpdates({})).toEqual([]);
  });

  it("preserves canonical key order regardless of input order", () => {
    expect(gateFrontmatterUpdates({ deploy: "done", implementation: "done" })).toEqual([
      ["gate_implementation", "done"],
      ["gate_deploy", "done"]
    ]);
  });

  // These two cover the handler's transform composition (gateFrontmatterUpdates
  // feeding replaceFrontmatterValue over a real document) — not the MCP
  // transport layer, which has no handler-level tests anywhere in this codebase.
  it("leaves unsupplied gates untouched when applied to a document", () => {
    const doc = [
      "---",
      "project: Demo",
      "status: active",
      "gate_implementation: done",
      "gate_tests: not-started",
      "gate_review: pending",
      "gate_deploy: blocked",
      "---",
      "",
      "## Next Action",
      "",
      "Do the thing.",
      ""
    ].join("\n");

    let updated = doc;
    for (const [key, value] of gateFrontmatterUpdates({ tests: "failing" })) {
      updated = replaceFrontmatterValue(updated, key, value);
    }

    const frontmatter = parseFrontmatter(updated);
    expect(frontmatter.gate_tests).toBe("failing");
    expect(frontmatter.gate_implementation).toBe("done");
    expect(frontmatter.gate_review).toBe("pending");
    expect(frontmatter.gate_deploy).toBe("blocked");
  });

  it("does not disturb the document body when writing a gate", () => {
    const doc = [
      "---",
      "project: Demo",
      "status: active",
      "gate_implementation: done",
      "gate_tests: not-started",
      "gate_review: pending",
      "gate_deploy: blocked",
      "---",
      "",
      "## Next Action",
      "",
      "Do the thing.",
      ""
    ].join("\n");

    let updated = doc;
    for (const [key, value] of gateFrontmatterUpdates({ tests: "failing" })) {
      updated = replaceFrontmatterValue(updated, key, value);
    }

    expect(updated).toContain("## Next Action");
    expect(updated).toContain("Do the thing.");
  });

  it("inserts gates into a document that has none", () => {
    const doc = [
      "---",
      "project: Demo",
      "status: active",
      "---",
      "",
      "## Next Action",
      "",
      "Do the thing.",
      ""
    ].join("\n");

    let updated = doc;
    for (const [key, value] of gateFrontmatterUpdates({ implementation: "done", tests: "failing" })) {
      updated = replaceFrontmatterValue(updated, key, value);
    }

    // Key order after insert is not part of the contract — readers go
    // through GATE_KEYS and are order-independent — so we assert on
    // parsed values, not on line order.
    const frontmatter = parseFrontmatter(updated);
    expect(frontmatter.gate_implementation).toBe("done");
    expect(frontmatter.gate_tests).toBe("failing");
    expect(frontmatter.project).toBe("Demo");
    expect(frontmatter.status).toBe("active");
    expect(updated).toContain("## Next Action");
  });
});

const CONFLICT_DOC = [
  "---",
  "project: Demo",
  "status: active",
  "gate_tests: failing",
  "---",
  "",
  "## Next Action",
  "",
  "Someone else wrote this.",
  "",
  "## Blockers",
  "",
  "None.",
  ""
].join("\n");

describe("conflictPayload", () => {
  it("returns the current content of the requested section", () => {
    const payload = conflictPayload(CONFLICT_DOC, { section: "Next Action" });

    expect(payload).toMatchObject({
      error: "conflict",
      section: "Next Action",
      currentContent: "Someone else wrote this."
    });
    expect(String(payload.hint)).toContain("retry");
  });

  it("returns current values for the requested frontmatter keys", () => {
    const payload = conflictPayload(CONFLICT_DOC, { keys: ["status", "gate_tests"] });

    expect(payload).toMatchObject({
      error: "conflict",
      currentFrontmatter: { status: "active", gate_tests: "failing" }
    });
  });

  it("reports a requested key that is absent as null", () => {
    const payload = conflictPayload(CONFLICT_DOC, { keys: ["gate_deploy"] });

    expect(payload).toMatchObject({ currentFrontmatter: { gate_deploy: null } });
  });

  it("omits section fields when no section was requested", () => {
    const payload = conflictPayload(CONFLICT_DOC, { keys: ["status"] });

    expect(payload.section).toBeUndefined();
    expect(payload.currentContent).toBeUndefined();
  });
});

describe("ambiguity reporting", () => {
  it("distinguishes candidates that share one project directory", async () => {
    // A worktree checkout puts a second Progress.md under the same project.
    // Listing the project directory would print the same string twice and
    // tell the caller nothing about how to pick one.
    await withIndex(
      [
        indexSummary({
          project: "Dup",
          progressPath: "C:/repo/.worktrees/wt/project-progress/Progress.md",
          path: "C:/repo"
        }),
        indexSummary({
          project: "Dup",
          progressPath: "C:/repo/project-progress/Progress.md",
          path: "C:/repo"
        })
      ],
      async () => {
        const resolution = await resolveProject("Dup");

        expect(resolution.error).toContain("ambiguous");
        expect(resolution.error).toContain("C:/repo/.worktrees/wt/project-progress/Progress.md");
        expect(resolution.error).toContain("C:/repo/project-progress/Progress.md");
      }
    );
  });
});

describe("archiveFoldedItems", () => {
  it("archives folded Done items", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-fold-"));
    const progressPath = path.join(dir, "Progress.md");
    expect(await archiveFoldedItems(progressPath, ["- [x] old"])).toEqual({});
    expect(await fs.readFile(path.join(dir, "Archive.md"), "utf-8")).toContain("- [x] old");
  });

  it("hands folded items back when the archive cannot be written", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-fold-"));
    await fs.mkdir(path.join(dir, "Archive.md"));
    const result = await archiveFoldedItems(path.join(dir, "Progress.md"), ["- [x] old"]);
    expect(result.unarchivedItems).toEqual(["- [x] old"]);
    expect(result.archiveError).toBeTruthy();
    expect(result.archiveHint).toContain("Progress.md is saved");
  });
});

describe("MCP server file-backed tools", () => {
  const today = () => new Date().toISOString().slice(0, 10);

  async function callTool(name: string, args: Record<string, unknown>) {
    const server = createServer();
    const client = new Client({ name: "file-backed-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      return await client.callTool({ name, arguments: args });
    } finally {
      await client.close();
      await server.close();
    }
  }

  async function projectOnDisk(root?: string): Promise<{ dir: string; file: string; summary: ProjectSummary }> {
    const dir = await fs.mkdtemp(path.join(root ?? os.tmpdir(), "pp-mcp-file-"));
    const file = path.join(dir, "project-progress", "Progress.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const sections = ["Resume Snapshot", "Current State", "Last Session", "Next Action", "Remaining Work", "Done", "Blockers", "Deployment", "Completion Criteria", "Resume Instructions"];
    const body = sections.map((section) => `## ${section}\n\n${section === "Next Action" ? "Old action" : "None."}\n`).join("\n");
    const frontmatter = ["project: FileDemo", "progress_schema_version: 1", "status: active", `path: ${dir.replace(/\\/g, "/")}`, "updated: 2020-01-01", "last_milestone: started", "deployed: false", "deployment_url: ", "sensitivity: normal", "commit_progress: true"].join("\n");
    await fs.writeFile(file, `---\n${frontmatter}\n---\n\n${body}`, "utf-8");
    return { dir, file, summary: indexSummary({ project: "FileDemo", path: dir, progressPath: file, nextAction: "Old action" }) };
  }

  it("refuses a lossy rewrite of a non-UTF-8 Progress.md", async () => {
    const { file, summary } = await projectOnDisk();
    const bytes = Buffer.concat([await fs.readFile(file), Buffer.from([0xe9])]);
    await fs.writeFile(file, bytes);
    await withIndex([summary], async () => {
      const result = await callTool("set_project_gates", { project: "FileDemo", tests: "done" });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("UTF-8");
      expect(await fs.readFile(file)).toEqual(bytes);
    });
  });

  it("can resume a Done write interrupted between the archive and final replacement", async () => {
    const { file, summary } = await projectOnDisk();
    const request = { project: "FileDemo", section: "Done", content: "- once\n" + "x".repeat(2800) };
    await withIndex([summary], async () => {
      const rename = fs.rename;
      let writes = 0;
      const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (to === file && ++writes === 2) throw new Error("interrupted");
        return rename(from, to);
      });
      try {
        expect((await callTool("update_project_progress", request)).isError).toBe(true);
      } finally {
        spy.mockRestore();
      }
      expect(await fs.readFile(file, "utf8")).toContain("- once");
      expect((await callTool("update_project_progress", request)).isError).toBe(false);
      expect(await fs.readFile(file, "utf8")).not.toContain("- once");
      const archive = await fs.readFile(path.join(path.dirname(file), "Archive.md"), "utf8");
      expect(archive.match(/- once/g)).toHaveLength(1);
    });
  });

  it("does not archive the same Done submission twice after a client retries", async () => {
    const { file, summary } = await projectOnDisk();
    await withIndex([summary], async () => {
      const request = { project: "FileDemo", section: "Done", content: "- once\n" + "x".repeat(2800) };
      for (let i = 0; i < 2; i++) {
        expect((await callTool("update_project_progress", request)).isError).toBe(false);
      }
      const archive = await fs.readFile(path.join(path.dirname(file), "Archive.md"), "utf8");
      expect(archive.match(/- once/g)).toHaveLength(1);
    });
  });

  it("reports a cache failure without losing the successful write or folded items", async () => {
    const { file, dir } = await projectOnDisk();
    await withIndex([], async () => {
      const cache = path.join(process.env.AWESOME_PROGRESS_TRACKER_HOME!, ".awesome-progress-tracker", "projects.json");
      await fs.unlink(cache);
      await fs.mkdir(cache);
      await fs.mkdir(path.join(path.dirname(file), "Archive.md"));
      const content = "- old\n" + "x".repeat(2800);
      const result = await callTool("update_project_progress", { project: dir, section: "Done", content });
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({ updated: true, unarchivedItems: ["- old"], indexError: expect.any(String) });
      expect(await fs.readFile(file, "utf-8")).toContain("x".repeat(2800));
      expect(await fs.readFile(file, "utf-8")).toContain("- old");
    });
  });

  it("read_project_progress returns the current file, not the indexed copy", async () => {
    const { file, summary } = await projectOnDisk();
    await withIndex([summary], async () => {
      const markdown = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, markdown.replace("Old action", "New action"), "utf-8");

      const result = await callTool("read_project_progress", { project: "FileDemo" });

      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({ nextAction: "New action" });
    });
  });

  it("update_project_progress, mark_project_status and set_project_gates set updated to today", async () => {
    const { file, summary } = await projectOnDisk();
    await withIndex([summary], async () => {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["update_project_progress", { project: "FileDemo", section: "Next Action", content: "Next." }],
        ["mark_project_status", { project: "FileDemo", status: "paused", last_milestone: "paused for now" }],
        ["set_project_gates", { project: "FileDemo", implementation: "done" }]
      ];
      for (const [name, args] of calls) {
        const markdown = await fs.readFile(file, "utf-8");
        await fs.writeFile(file, replaceFrontmatterValue(markdown, "updated", "2020-01-01"), "utf-8");

        const result = await callTool(name, args);

        expect(result.isError, name).toBe(false);
        expect(parseFrontmatter(await fs.readFile(file, "utf-8")).updated, name).toBe(today());
      }
    });
  });

  it("set_project_gates refreshes the indexed summary", async () => {
    const { summary } = await projectOnDisk();
    await withIndex([summary], async () => {
      const result = await callTool("set_project_gates", { project: "FileDemo", tests: "done" });

      expect(result.isError).toBe(false);
      const indexed = (await readProjectIndex()).projects.find((project) => project.project === "FileDemo");
      expect(indexed?.updated).toBe(today());
    });
  });

  it("resolveProject finds a bare name by scanning roots, not as a folder under the server cwd", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-mcp-root-"));
    const { file } = await projectOnDisk(root);
    // A same-named folder in the server's working directory must not shadow the project the caller named.
    const decoy = await fs.mkdtemp(path.join(process.cwd(), "pp-decoy-"));
    try {
      await fs.mkdir(path.join(decoy, "project-progress"), { recursive: true });
      await fs.writeFile(
        path.join(decoy, "project-progress", "Progress.md"),
        (await fs.readFile(file, "utf-8")).replace("project: FileDemo", `project: ${path.basename(decoy)}`),
        "utf-8"
      );
      await fs.writeFile(file, (await fs.readFile(file, "utf-8")).replace("project: FileDemo", `project: ${path.basename(decoy)}`), "utf-8");
      await withIndex([], async () => {
        process.env.PROJECT_PROGRESS_ROOTS = root;

        const resolution = await resolveProject(path.basename(decoy));

        expect(resolution.error).toBeUndefined();
        expect(resolution.project?.progressPath).toBe(file);
      });
    } finally {
      await fs.rm(decoy, { recursive: true, force: true });
    }
  });

  it("resolveProject still resolves a bare folder name under the server cwd when nothing else matches", async () => {
    const decoy = await fs.mkdtemp(path.join(process.cwd(), "pp-bare-"));
    try {
      await fs.mkdir(path.join(decoy, "project-progress"), { recursive: true });
      const { file } = await projectOnDisk();
      await fs.copyFile(file, path.join(decoy, "project-progress", "Progress.md"));
      await withIndex([], async () => {
        const resolution = await resolveProject(path.basename(decoy));

        expect(resolution.error).toBeUndefined();
        expect(resolution.project?.progressPath).toBe(path.join(decoy, "project-progress", "Progress.md"));
      });
    } finally {
      await fs.rm(decoy, { recursive: true, force: true });
    }
  });

  it("keeps the previous summary when a refresh cannot decode the progress file", async () => {
    const { dir, file, summary } = await projectOnDisk();
    await withIndex([summary], async () => {
      process.env.PROJECT_PROGRESS_ROOTS = dir;
      await fs.writeFile(file, Buffer.from([0xe9]));
      expect(JSON.parse(await refreshProjectsJson()).diagnostics.unreadableFiles).toContain(file);
      expect((await readProjectIndex()).projects).toEqual([summary]);
    });
  });

  it("does not resolve a missing file path to a project of that name under another root", async () => {
    const { dir, file } = await projectOnDisk();
    const missing = path.join(dir, "missing", "Progress.md");
    await fs.writeFile(file, `---\nproject: ${missing}\n---\n`);
    await withIndex([], async () => {
      process.env.PROJECT_PROGRESS_ROOTS = dir;
      expect((await resolveProject(missing)).error).toBe("project not found");
      await refreshProjectsJson();
      expect((await resolveProject(missing)).error).toBe("project not found");
    });
  });

  it("refreshes readable projects once and reports unreadable files and roots", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-partial-"));
    const { dir, file } = await projectOnDisk(root);
    const bad = await projectOnDisk(root);
    await fs.writeFile(bad.file, Buffer.from([0xe9]));
    const missing = path.join(root, "missing");
    await withIndex([], async () => {
      process.env.PROJECT_PROGRESS_ROOTS = [root, dir, missing].join(";");
      const result = JSON.parse(await refreshProjectsJson());
      expect(result.total).toBe(1);
      expect(result.diagnostics.skippedRoots).toContain(missing);
      expect(result.diagnostics.unreadableFiles).toContain(bad.file);
      expect((await readProjectIndex()).projects.map((p) => p.progressPath)).toEqual([file]);
    });
  });

  it("resolveProject saves projects found by scanning roots", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-mcp-root-"));
    const { summary } = await projectOnDisk(root);
    await withIndex([], async () => {
      process.env.PROJECT_PROGRESS_ROOTS = root;

      const resolution = await resolveProject(summary.project);

      expect(resolution.error).toBeUndefined();
      expect((await readProjectIndex()).projects.map((project) => project.progressPath)).toContain(resolution.project!.progressPath);
    });
  });
});
