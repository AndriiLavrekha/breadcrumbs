import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256 } from "../src/hash.js";
import { runWorkflow } from "../src/workflow-cli.js";

const homes: string[] = [];
async function project() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bc-local-"));
  homes.push(root);
  await fs.cp("templates/project-progress", path.join(root, "project-progress"), { recursive: true });
  return root;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function invoke(...argv: string[]) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await runWorkflow([...argv, "--json"]);
    return { code, result: JSON.parse(log.mock.calls.at(-1)![0] as string) };
  } finally {
    log.mockRestore();
  }
}

describe("offline workflows", () => {
  it("shows revision, interruption, evidence, remaining work and full sections without writes", async () => {
    const root = await project();
    const file = path.join(root, "project-progress", "Progress.md");
    const text = (await fs.readFile(file, "utf8")).replace("status: active",
      'status: active\nhandoff: interrupted\ngate_tests: done\ngate_tests_evidence: {"label":"unit","at":"2026-01-01","revision":"' + "a".repeat(40) + '"}');
    await fs.writeFile(file, text);
    const { result } = await invoke("resume", root, "--section", "Remaining Work");
    expect(result).toMatchObject({ revision: sha256(text), handoff: "interrupted",
      evidence: { tests: { stale: true } }, sectionContent: "- [ ] Define the next project task." });
    expect(result.warnings.join(" ")).toMatch(/template/i);
    expect(await fs.readFile(file, "utf8")).toEqual(text);
    expect((await invoke("check", root)).code).toBe(1);
    expect(JSON.stringify((await invoke("resume", root, "--share")).result)).not.toContain("Define the next");
  });

  it("shows a status exception in local resume output and omits it from shared summaries", async () => {
    const root = await project();
    const file = path.join(root, "project-progress", "Progress.md");
    const reason = "Private exception tracked in ticket 45";
    await fs.writeFile(file, (await fs.readFile(file, "utf8"))
      .replace("status: active", "status: done\nstatus_exception: " + reason));
    expect((await invoke("resume", root)).result.statusException).toBe(reason);
    expect(JSON.stringify((await invoke("resume", root, "--share")).result)).not.toContain(reason);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runWorkflow(["resume", root]);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining(reason));
    await runWorkflow(["resume", root, "--share"]);
    expect(log).toHaveBeenLastCalledWith(expect.not.stringContaining(reason));
  });

  it("finds decisions by heading, keeps history opt-in and skips examples", async () => {
    const root = await project();
    const dir = path.join(root, "project-progress");
    await fs.writeFile(path.join(dir, "Decisions.md"), "# Decisions\n## 2026-10-12 Timeouts\nLegacy stays.\n~~~\nLegacy example\n~~~\n");
    await fs.writeFile(path.join(dir, "Archive.md"), "## Legacy notes\nLegacy older.\n");
    const found = (await invoke("search", root, "--query", "Legacy")).result;
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({ file: "Decisions.md", heading: "2026-10-12 Timeouts", line: 3 });
    expect((await invoke("search", root, "--query", "Legacy", "--archive")).result.items.length).toBeGreaterThan(1);
  });

  it("prevents double claims, respects dependencies, preserves worker results and permits release", async () => {
    const root = await project();
    const cmd = (...args: string[]) => runWorkflow(["task", ...args, root]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await cmd("add", "--id", "A", "--title", "Implement", "--link", "https://example.org/1");
    await cmd("add", "--id", "B", "--title", "Verify", "--after", "A");
    await expect(cmd("claim", "--id", "B", "--owner", "lead")).rejects.toThrow(/depend/i);
    const claims = await Promise.allSettled(["alpha", "beta"].map(owner => cmd("claim", "--id", "A", "--owner", owner)));
    expect(claims.filter(c => c.status === "fulfilled")).toHaveLength(1);
    const owner = claims[0].status === "fulfilled" ? "alpha" : "beta";
    for (let i = 0; i < 2; i++) await cmd("report", "--id", "A", "--owner", owner, "--result", "Unit checks passed", "--files", "src/a.ts");
    await cmd("finish", "--id", "A", "--owner", owner);
    expect((await invoke("tasks", root, "--ready")).result.items.map((item:{id:string}) => item.id)).toEqual(["B"]);
    await cmd("claim", "--id", "B", "--owner", "lead");
    await cmd("release", "--id", "B", "--owner", "lead");
    const text = await fs.readFile(path.join(root, "project-progress", "Tasks.md"), "utf8");
    expect(text.match(/Unit checks passed/g)).toHaveLength(1);
    expect(text).toContain("src/a.ts");
    expect(text).toContain("- [ ] Define the next project task.");
    expect(text).toContain("https://example.org/1");
    await expect(cmd("add", "--id", "A", "--title", "duplicate")).rejects.toThrow(/already/);
    await expect(cmd("add", "--id", "C", "--title", "first\n## Next")).rejects.toThrow();
  });

  it("keeps a held task off the ready list until explicitly unblocked", async () => {
    const root = await project();
    await invoke("task", "add", root, "--id", "task1", "--title", "Ship", "--until", "Review approval");
    expect((await invoke("tasks", root, "--ready")).result.items).toEqual([]);
    await expect(invoke("task", "claim", root, "--id", "task1", "--owner", "worker")).rejects.toThrow(/hold/i);
    await invoke("task", "unblock", root, "--id", "task1");
    expect((await invoke("tasks", root, "--ready")).result.items).toHaveLength(1);
  });

  it("prevents a worked-on task being accidentally closed by another owner", async () => {
    const root = await project();
    await invoke("task", "add", root, "--id", "A", "--title", "Fix");
    await invoke("task", "claim", root, "--id", "A", "--owner", "lead");
    await expect(invoke("task", "finish", root, "--id", "A", "--owner", "other")).rejects.toThrow(/lead/);
    await expect(invoke("task", "claim", root, "--id", "A")).rejects.toThrow();
    await expect(invoke("transfer", root, "--write", "--section", "Next Action")).rejects.toThrow();
  });

  it("does not print sensitive material in shared summaries or check diagnostics", async () => {
    const root = await project();
    const file = path.join(root, "project-progress", "Progress.md");
    const text = (await fs.readFile(file, "utf8")).replace("Example Project", "PRIVATE_TEST_LABEL")
      .replace("sensitivity: normal", "sensitivity: sensitive").replace("Replace this sentence", "password = fake_fixture_value");
    await fs.writeFile(file, text);
    const check = await invoke("check", root);
    expect(check.code).toBe(1);
    expect(JSON.stringify(check.result)).toMatch(/secret-like/);
    expect(JSON.stringify(check.result)).not.toContain("fake_fixture_value");
    expect((await invoke("resume", root, "--share")).result.markdown).not.toMatch(/PRIVATE_TEST_LABEL|fake_fixture_value/);
  });

  it("keeps a readable handoff when a managed task has broken dependencies", async () => {
    const root = await project();
    await fs.writeFile(path.join(root, "project-progress", "Tasks.md"), "- [ ] [B] Verify <!-- bc after=A -->\n");
    expect((await invoke("resume", root)).result.warnings.join(" ")).toMatch(/dependency/);
    expect((await invoke("check", root)).result.issues.join(" ")).toMatch(/dependency/);
    await fs.writeFile(path.join(root, "project-progress", "Tasks.md"), "- [ ] [B] Verify <!-- bc after=B -->\n");
    expect((await invoke("resume", root)).result.warnings.join(" ")).toMatch(/cycle/);
  });

  it("rejects typos and privacy downgrades before transferring or claiming", async () => {
    const left = await project(), right = await project();
    const src = path.join(right, "project-progress", "Progress.md");
    await fs.writeFile(src, (await fs.readFile(src, "utf8")).replace("status: active", "index_progress: false\nstatus: active"));
    await expect(invoke("transfer", left, "--section", "Next Action", "--from", right)).rejects.toThrow(/privacy/);
    await expect(invoke("task", "add", path.join(left, "missing"), "--id", "A", "--title", "Fix")).rejects.toThrow();
  });

  it("keeps the recovery receipt valid across task and MCP requests", async () => {
    const { saveProgress } = await import("../src/mcp/server.js");
    const root = await project();
    const dir = path.join(root, "project-progress");
    await fs.writeFile(path.join(dir, ".breadcrumbs-compact.json"), "{}");
    const file = path.join(dir, "Progress.md");
    const before = await fs.readFile(file, "utf8");
    const result = await saveProgress({ project: root, section: "Blockers", content: "Waiting." });
    expect(result.isError).toBe(true);
    expect(await fs.readFile(file, "utf8")).toBe(before);
    await expect(invoke("task", "add", root, "--id", "A", "--title", "Fix")).rejects.toThrow(/compact/);
  });

  it("does not instruct a client to duplicate an append after failed archival", async () => {
    const { saveProgress } = await import("../src/mcp/server.js");
    const root = await project();
    const dir = path.join(root, "project-progress");
    await fs.writeFile(path.join(dir, "Archive.md"), "~~~\n");
    const before = await fs.readFile(path.join(dir, "Progress.md"), "utf8");
    const result = await saveProgress({ project: root, section: "Done", mode: "append",
      expectedRevision: sha256(before), content: "- [x] " + "x".repeat(2800) });
    expect(result.structuredContent).toMatchObject({ archiveHint: expect.stringMatching(/do not append/i) });
  });

  it("refuses a forced reinitialization during archive recovery", async () => {
    const { initProject } = await import("../src/cli.js");
    const root = await project();
    const dir = path.join(root, "project-progress");
    await fs.writeFile(path.join(dir, ".breadcrumbs-compact.json"), "{}");
    const file = path.join(dir, "Tasks.md");
    await fs.writeFile(file, "Pending archive");
    await expect(initProject({targetDir: root, force: true})).rejects.toThrow(/compact/);
    expect(await fs.readFile(file, "utf8")).toBe("Pending archive");
  });

  it("round trips quoted project names and refuses unknown schema writes", async () => {
    const { initProject } = await import("../src/cli.js");
    const { saveProgress } = await import("../src/mcp/server.js");
    const root = await project();
    const label = '"Quoted"';
    await initProject({targetDir: root, force: true, projectName: label});
    expect((await invoke("resume", root)).result.project).toBe(label);
    const file = path.join(root, "project-progress", "Progress.md");
    const original = (await fs.readFile(file, "utf8")).replace("progress_schema_version: 1", "progress_schema_version: 2");
    await fs.writeFile(file, original);
    expect((await saveProgress({project: root, section: "Done", content: "Changed"})).isError).toBe(true);
    await expect(invoke("task", "add", root, "--id", "A", "--title", "Fix")).rejects.toThrow(/schema/);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it("rejects a transfer through a directory alias to the same checkout", async () => {
    const root = await project();
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "bc-alias-"));
    homes.push(parent);
    const alias = path.join(parent, "alias");
    await fs.symlink(root, alias, "junction");
    await expect(invoke("transfer", root, "--from", alias, "--section", "Next Action"))
      .rejects.toThrow(/different source/i);
  });

  it("previews differences across checkouts and refuses writes based on stale content", async () => {
    const left = await project(), right = await project();
    const file = (root: string) => path.join(root, "project-progress", "Progress.md");
    const other = (await fs.readFile(file(right), "utf8")).replace("Replace this sentence with the single best next action.", "Take new action.");
    await fs.writeFile(file(right), other);
    const argv = ["transfer", left, "--from", right, "--section", "Next Action"];
    const { result } = await invoke(...argv);
    expect(result.after).toBe("Take new action.");
    expect(await fs.readFile(file(left), "utf8")).not.toContain("Take new action.");
    const write = [...argv, "--write", "--revision", result.revision, "--source-revision", result.sourceRevision];
    await invoke(...write);
    expect(await fs.readFile(file(left), "utf8")).toContain("Take new action.");
    await expect(invoke(...write)).rejects.toThrow(/changed|stale/i);
  });
});
