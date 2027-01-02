import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { handlePreCommit, handlePreEdit, handleSessionStart, handleStop, handleUserPromptSubmit, providerFromArgv, runHook, sessionStateDir } from "../../src/hook/cc-adapter.js";
import { validateProgressFile } from "../../src/hook/validator.js";
import { parseFrontmatter, parseProjectSummary } from "../../src/mcp/markdown.js";
import { replaceFrontmatterValue } from "../../src/mcp/writer.js";
import { indexJsonPath, indexMarkdownPath, readProjectIndex, upsertIndexedProject } from "../../src/mcp/index.js";
import { sha256 } from "../../src/hash.js";
import { normalizeProjectPath, readProjectTrackingState, setProjectTrackingState } from "../../src/project-state.js";

async function withTrackerHome(run: (home: string) => Promise<void>): Promise<void> {
  const previous = process.env.AWESOME_PROGRESS_TRACKER_HOME;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
  process.env.AWESOME_PROGRESS_TRACKER_HOME = home;
  try {
    await run(home);
  } finally {
    if (previous === undefined) delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
    else process.env.AWESOME_PROGRESS_TRACKER_HOME = previous;
  }
}

async function makeRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function progressDoc(fields: Record<string, string>, blockers = "None."): string {
  const fm = Object.entries({
    project: "Demo",
    progress_schema_version: "1",
    status: "active",
    path: "demo",
    // "unknown" keeps renderLastRuntime output unchanged for the runtime-memo tests.
    agent_last_used: "unknown",
    updated: "2026-10-20",
    last_milestone: "started",
    deployed: "false",
    deployment_url: "",
    sensitivity: "normal",
    commit_progress: "true",
    ...fields
  })
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  return (
    `---\n${fm}\n---\n\n## Resume Snapshot\n\nWorking on the widget.\n\n## Current State\n\nIn progress.\n\n` +
    `## Last Session\n\nStarted.\n\n## Next Action\n\nWire the widget.\n\n## Remaining Work\n\n- [ ] Finish the widget.\n\n` +
    `## Done\n\n- [x] Planned.\n\n## Blockers\n\n${blockers}\n\n## Deployment\n\nNot deployed.\n\n` +
    `## Completion Criteria\n\n- [ ] Widget wired.\n\n## Resume Instructions\n\nRead Next Action.\n`
  );
}

async function writeProgress(dir: string, content: string): Promise<string> {
  const pdir = path.join(dir, "project-progress");
  await fs.mkdir(pdir, { recursive: true });
  const file = path.join(pdir, "Progress.md");
  await fs.writeFile(file, content, "utf-8");
  return file;
}

describe("cc-adapter session-start", () => {
  it("shows a deliberate status exception alongside the outstanding warning", async () => {
    const cwd = await makeRepo();
    await writeProgress(cwd, progressDoc({
      status: "done", gate_tests: "failing", status_exception: "Failure is tracked separately."
    }));
    const context = (await handleSessionStart({ cwd })).stdout;
    expect(context).toContain("Status exception: Failure is tracked separately.");
    expect(context).toContain("tests is failing");
  });

  it("keeps the next action and risks but skips an unchanged acknowledged snapshot after compaction", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({ gate_tests: "failing" }, "Waiting for review."));
    const event = { cwd, session_id: "compact-summary" };
    await handleSessionStart(event);
    await fs.writeFile(path.join(cwd, "app.txt"), "change");
    await fs.appendFile(file, "\nCheckpoint recorded.\n");
    expect((await handleStop(event)).code).toBe(0);
    const context = (await handleSessionStart({ ...event, source: "compact" })).stdout;
    expect(context).toContain("Wire the widget.");
    expect(context).toContain("Waiting for review.");
    expect(context).toContain("failing");
    expect(context).not.toContain("Working on the widget.");
    const changed = (await fs.readFile(file, "utf8")).replace("Working on the widget.", "Second snapshot.");
    await fs.writeFile(file, changed);
    expect((await handleSessionStart({ ...event, source: "compact" })).stdout).toContain("Second snapshot.");
  });

  it("suppresses untouched template prose without hiding the next step reminder", async () => {
    const cwd = await makeRepo();
    await writeProgress(cwd, await fs.readFile("templates/project-progress/Progress.md", "utf8"));
    const context = (await handleSessionStart({ cwd })).stdout;
    expect(context).toContain("Template text remains");
    expect(context).not.toContain("Replace this paragraph");
    expect(context).not.toContain("Replace this sentence");
  });

  it("uses a progress fixture the validator accepts", async () => {
    const dir = await makeRepo();
    const file = await writeProgress(dir, progressDoc({}));
    expect(await validateProgressFile(file)).toEqual([]);
  });

  it("leaves an existing index entry untouched when the session uses an equivalent path", async () => {
    await withTrackerHome(async (home) => {
      const dir = await makeRepo();
      const markdown = progressDoc({});
      const file = await writeProgress(dir, markdown);
      const alternate = process.platform === "win32"
        ? file.toLowerCase().replace(/\\/g, "/")
        : `${dir}/./project-progress/Progress.md`;
      await upsertIndexedProject(parseProjectSummary(markdown, alternate), { homeDir: home, now: new Date("2020-01-01") });
      const before = await readProjectIndex({ homeDir: home });

      await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });

      expect(await readProjectIndex({ homeDir: home })).toEqual(before);
    });
  });

  it("adds a tracked project to the MCP index so it is listed without PROJECT_PROGRESS_ROOTS", async () => {
    await withTrackerHome(async (home) => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({}));
      expect((await readProjectIndex({ homeDir: home })).projects).toEqual([]);

      await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });

      const indexed = (await readProjectIndex({ homeDir: home })).projects;
      expect(indexed.map((project) => project.progressPath)).toEqual([file]);
    });
  });

  it("emits initialization guidance when there is no progress file and state is unknown", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-empty-"));
      const result = await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });
      expect(result.code).toBe(0);
      const payload = JSON.parse(result.stdout!);
      const context = payload.hookSpecificOutput.additionalContext;
      expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(context).toContain("This project is not initialized with Breadcrumbs");
      expect(context).toContain("Do you want me to create `project-progress/` here?");
      expect(context).toContain("Do not ask for trivial one-off or read-only tasks");
      expect(context).toMatch(/node "[^"]+cli\.js" state set/);
      await expect(fs.access(path.join(dir, "project-progress"))).rejects.toThrow();
    });
  });

  it("stays silent when a missing-progress project is opted out", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-optout-"));
      await setProjectTrackingState(dir, "opted-out");

      const result = await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });

      expect(result.code).toBe(0);
      expect(result.stdout).toBeUndefined();
    });
  });

  it("repeats initialization guidance for an opted-in project until files exist", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-optin-"));
      await setProjectTrackingState(dir, "opted-in");

      const result = await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });

      expect(result.code).toBe(0);
      const payload = JSON.parse(result.stdout!);
      expect(payload.hookSpecificOutput.additionalContext).toContain("previously opted in");
      await expect(fs.access(path.join(dir, "project-progress"))).rejects.toThrow();
    });
  });

  it("injects resume context when a progress file exists", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-ss-"));
      await writeProgress(dir, progressDoc({ project: "Acme" }));

      const result = await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });
      expect(result.code).toBe(0);
      const payload = JSON.parse(result.stdout!);
      expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(payload.hookSpecificOutput.additionalContext).toContain("Acme");
      expect(payload.hookSpecificOutput.additionalContext).toContain("Resume Snapshot");
      expect(payload.hookSpecificOutput.additionalContext).toContain("Wire the widget");
      expect((await readProjectTrackingState(dir)).state).toBe("initialized");
    });
  });

  it("bounds an oversized resume snapshot in session context", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-long-resume-"));
      await writeProgress(dir, progressDoc({ project: "Acme" }).replace("Working on the widget.", "x".repeat(4000)));

      const result = await handleSessionStart({ cwd: dir, session_id: `s-${Date.now()}` });
      const payload = JSON.parse(result.stdout!);
      const context = payload.hookSpecificOutput.additionalContext as string;

      expect(context).toContain("[truncated]");
      expect(context).toContain("Wire the widget");
      expect(context.length).toBeLessThanOrEqual(1600);
    });
  });

  it("adds a progress health line when compact would move history", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, `${progressDoc({})}\n## Historical Notes\n\nold\n`);
      const result = await handleSessionStart({ cwd: dir, session_id: `health-${Date.now()}` });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("Progress health: compact would move Progress.md 1 blocks — run node ");
      expect(context).toContain(" compact ");
    });
  });

  it("omits the health line for a healthy progress folder", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({}));
      const result = await handleSessionStart({ cwd: dir, session_id: `healthy-${Date.now()}` });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).not.toContain("Progress health");
    });
  });

  it("keeps the resume context when the health check fails", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({}));
      await fs.mkdir(path.join(dir, "project-progress", "Tasks.md"));
      const result = await handleSessionStart({ cwd: dir, session_id: `health-fail-${Date.now()}` });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("Resume Snapshot:");
      expect(context).not.toContain("Progress health");
    });
  });

  it("reports a non-UTF-8 progress file instead of hiding the health check", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({}));
      await fs.writeFile(path.join(dir, "project-progress", "Session Log.md"), Buffer.from([0x23, 0x20, 0x4c, 0xe9, 0x0a]));
      const result = await handleSessionStart({ cwd: dir, session_id: `health-utf8-${Date.now()}` });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("Progress health:");
      expect(context).toContain("not valid UTF-8");
      expect(context).toContain("Resume Snapshot:");
    });
  });

  it("reports invalid Progress.md bytes without replacing them during handoff", async () => {
    await withTrackerHome(async () => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({}));
      await fs.appendFile(file, Buffer.from([0xe9]));
      const before = await fs.readFile(file);
      const result = await handleSessionStart({ cwd, session_id: `invalid-${Date.now()}` });
      expect(result.stdout).toContain("not valid UTF-8");
      expect(await fs.readFile(file)).toEqual(before);
    });
  });

  it("quotes the compact target without a trailing separator", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, `${progressDoc({})}\n## Historical Notes\n\nold\n`);
      const result = await handleSessionStart({ cwd: `${dir}${path.sep}`, session_id: `health-sep-${Date.now()}` });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain(` compact "${dir}"`);
    });
  });
});

describe("cc-adapter user-prompt-submit", () => {
  it("recognizes a previously initialized project when Progress.md disappears mid-session", async () => {
    await withTrackerHome(async () => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({}));
      const event = { cwd, session_id: `missing-${Date.now()}` };
      await handleSessionStart(event);
      await fs.rename(file, file + ".bak");
      const result = await handleUserPromptSubmit(event);
      expect(result.stdout).toContain("previously opted in");
      expect(result.stdout).toContain("is missing");
      await expect(fs.access(file)).rejects.toThrow();
    });
  });

  it("emits initialization guidance for an uninitialized project", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-prompt-empty-"));
      const result = await handleUserPromptSubmit({ cwd: dir, session_id: `s-${Date.now()}` });
      expect(result.code).toBe(0);
      const payload = JSON.parse(result.stdout!);
      expect(payload.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
      expect(payload.hookSpecificOutput.additionalContext).toContain("Do you want me to create `project-progress/` here?");
      await expect(fs.access(path.join(dir, "project-progress"))).rejects.toThrow();
    });
  });

  it("stays silent for initialized and opted-out projects", async () => {
    await withTrackerHome(async () => {
      const initialized = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-prompt-initialized-"));
      await writeProgress(initialized, progressDoc({ project: "Initialized" }));
      const initializedResult = await handleUserPromptSubmit({ cwd: initialized, session_id: `s-${Date.now()}` });
      expect(initializedResult.stdout).toBeUndefined();

      const optedOut = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-prompt-optout-"));
      await setProjectTrackingState(optedOut, "opted-out");
      const optedOutResult = await handleUserPromptSubmit({ cwd: optedOut, session_id: `s-${Date.now()}` });
      expect(optedOutResult.stdout).toBeUndefined();
    });
  });
});

describe("cc-adapter pre-commit guard", () => {
  it("allows non-commit commands", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "false" }));
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git status" } });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("denies committing staged progress when commit_progress is false", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "false" }));
    execFileSync("git", ["add", "project-progress/Progress.md"], { cwd: dir, stdio: "ignore" });

    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m wip" } });
    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout!);
    expect(payload.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(payload.hookSpecificOutput.permissionDecisionReason).toContain("commit_progress: false");
  });

  it("denies committing staged progress when sensitivity is sensitive", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    execFileSync("git", ["add", "project-progress/Progress.md"], { cwd: dir, stdio: "ignore" });

    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m wip" } });
    const payload = JSON.parse(result.stdout!);
    expect(payload.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(payload.hookSpecificOutput.permissionDecisionReason).toContain("sensitivity: sensitive");
  });

  it("allows committing progress when policy permits it", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "true" }));
    execFileSync("git", ["add", "project-progress/Progress.md"], { cwd: dir, stdio: "ignore" });

    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m ok" } });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("allows the commit when no progress files are staged", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "false" }));
    await fs.writeFile(path.join(dir, "app.txt"), "code", "utf-8");
    execFileSync("git", ["add", "app.txt"], { cwd: dir, stdio: "ignore" });

    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m feat" } });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  async function restrictedRepoWithDirtyProgress(): Promise<string> {
    const dir = await makeRepo();
    const file = await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    await commitAll(dir, "init");
    await fs.appendFile(file, "\nedited after commit\n", "utf-8");
    return dir;
  }

  function decision(result: { stdout?: string }): string | undefined {
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : undefined;
  }

  it("denies git commit -am when restricted progress has tracked changes", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: 'git commit -am "x"' } });
    expect(decision(result)).toBe("deny");
    expect(JSON.parse(result.stdout!).hookSpecificOutput.permissionDecisionReason).toContain("instead of -a");
  });

  it("denies git add -A && git commit when restricted progress is dirty", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git add -A && git commit -m x" } });
    expect(decision(result)).toBe("deny");
  });

  it("denies git add . && git commit when restricted progress is untracked", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "false" }));
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git add . && git commit -m x" } });
    expect(decision(result)).toBe("deny");
  });

  it("checks directory adds against the affected nested trackers before anything is staged", async () => {
    const cwd = await makeRepo();
    await writeProgress(path.join(cwd, "local"), progressDoc({ sensitivity: "sensitive" }));
    await writeProgress(path.join(cwd, "local-public"), progressDoc({}));
    await fs.writeFile(path.join(cwd, "local", "app.ts"), "code");
    const check = (args: string) => handlePreCommit({ cwd, tool_input: { command: `${args} && git commit -m work` } });
    for (const add of ["git add local", "git add -- ./local/", "git -C local-public add ../local", "git add local-public local"]) {
      expect(decision(await check(add)), add).toBe("deny");
    }
    for (const add of ["git add local-public", "git add local/app.ts", "git -C local-public add .", "git add local-public/project-progress"]) {
      expect(decision(await check(add)), add).toBeUndefined();
    }
  });

  it("checks tracked pathspecs relative to each Git target and ignores additions in other repositories", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(path.join(cwd, "Private Notes"), progressDoc({ commit_progress: "false" }));
    await writeProgress(path.join(cwd, "public"), progressDoc({}));
    await commitAll(cwd, "init");
    await fs.appendFile(file, "\nChanged privately.\n");
    const other = await makeRepo();
    await writeProgress(other, progressDoc({}));
    const check = (command: string) => handlePreCommit({ cwd, tool_input: { command } });
    expect(decision(await check('git -C public commit -m work -- "../Private Notes"'))).toBe("deny");
    expect(decision(await check("git -C public commit -m work -- ."))).toBeUndefined();
    expect(decision(await check(`git -C "${other}" add -A && git commit -m work`))).toBeUndefined();
  });

  it("includes ignored private notes only when a matching add uses force", async () => {
    const cwd = await makeRepo();
    await writeProgress(path.join(cwd, "local"), progressDoc({ commit_progress: "false" }));
    await writeProgress(path.join(cwd, "public"), progressDoc({}));
    await fs.writeFile(path.join(cwd, ".gitignore"), "**/project-progress/\n");
    const check = (args: string) => handlePreCommit({ cwd, tool_input: { command: `git add ${args} && git commit -m work` } });
    expect(decision(await check("-f local"))).toBe("deny");
    expect(decision(await check("--force -- local/project-progress/Progress.md"))).toBe("deny");
    expect(decision(await check("-f public"))).toBeUndefined();
    expect(decision(await check("."))).toBeUndefined();
  });

  it("denies git commit with an explicit project-progress path", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({
      cwd: dir,
      tool_input: { command: "git commit project-progress/Progress.md -m x" }
    });
    expect(decision(result)).toBe("deny");
  });

  it("allows git add of a specific file then commit while restricted progress is dirty", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({
      cwd: dir,
      tool_input: { command: "git add src/x.ts && git commit -m y" }
    });
    expect(result.stdout).toBeUndefined();
  });

  it("allows git commit -m with the letter a in the message", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: 'git commit -m "fix a bug"' } });
    expect(result.stdout).toBeUndefined();
  });

  it("does not treat --amend as -a", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit --amend -m x" } });
    expect(result.stdout).toBeUndefined();
  });

  it("examines every git add in the command, not only the first", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({
      cwd: dir,
      tool_input: { command: "git add src/x.ts && git add -A && git commit -m x" }
    });
    expect(decision(result)).toBe("deny");
  });

  it("keeps quoted text together so a semicolon in the message does not hide -a", async () => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: 'git commit -m "wip; more" -a' } });
    expect(decision(result)).toBe("deny");
  });

  it.each([
    "if git commit -am x; then echo ok; fi",
    "time git commit -am x",
    "sudo git commit -am x",
    'git -C "C:/My Dir" commit -a -m x',
    "GIT_AUTHOR_NAME=me git commit --all -m x",
    "git add src && git commit -m x .",
    'git add "*.md" && git commit -m x'
  ])("denies the wrapped or unusual form: %s", async (command) => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command } });
    expect(decision(result), command).toBe("deny");
  });

  it.each([
    "git commit -mrefactor",
    "git commit -ma",
    "git commit -m 'feat: add -a support'",
    "git commit -m 'notes about project-progress handling'",
    "git commit -m \"$(cat <<'EOF'\nsubject\n\ngit add .\nthen git add -A\nEOF\n)\""
  ])("does not deny the ordinary commit: %s", async (command) => {
    const dir = await restrictedRepoWithDirtyProgress();
    const result = await handlePreCommit({ cwd: dir, tool_input: { command } });
    expect(result.stdout, command).toBeUndefined();
  });

  it("still denies a staged restricted progress file for forms the strict classifier does not recognise", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    execFileSync("git", ["add", "project-progress/Progress.md"], { cwd: dir, stdio: "ignore" });
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: 'bash -c "git commit -m x"' } });
    expect(decision(result)).toBe("deny");
  });

  it("does not deny an unrecognised form when git cannot be inspected", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-nogit-"));
    await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: 'bash -c "git commit -m x"' } });
    expect(result.stdout).toBeUndefined();
  });

  it("allows git commit -a when only untracked progress exists", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({ commit_progress: "false" }));
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -am x" } });
    expect(result.stdout).toBeUndefined();
  });

  it("denies a commit when git cannot be inspected", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-nogit-"));
    await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m x" } });
    expect(decision(result)).toBe("deny");
  });

  it("denies a commit when Progress.md cannot be read", async () => {
    const dir = await makeRepo();
    await fs.mkdir(path.join(dir, "project-progress", "Progress.md"), { recursive: true });
    const result = await handlePreCommit({ cwd: dir, tool_input: { command: "git commit -m x" } });
    expect(decision(result)).toBe("deny");
  });

  it("does not deny commands that only mention commit when git cannot be inspected", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-cc-nogit-"));
    await writeProgress(dir, progressDoc({ sensitivity: "sensitive" }));
    for (const command of ["git log --grep commit", 'echo "git commit later"', "git commit-graph write"]) {
      const result = await handlePreCommit({ cwd: dir, tool_input: { command } });
      expect(result.stdout, command).toBeUndefined();
    }
  });
});

describe("cc-adapter pre-edit reminder", () => {
  it("stays silent without a progress file", async () => {
    const dir = await makeRepo();
    const result = await handlePreEdit({
      cwd: dir,
      session_id: `s-${Date.now()}`,
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, "app.txt") }
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("stays silent when the edited file is inside project-progress/", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    const result = await handlePreEdit({
      cwd: dir,
      session_id: `s-${Date.now()}`,
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, "project-progress", "Tasks.md") }
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("reminds once per session when editing project files with a progress file present", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    const sessionId = `s-${Date.now()}`;
    const result = await handlePreEdit({
      cwd: dir,
      session_id: sessionId,
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, "app.txt") }
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[project-progress]");
    expect(result.stdout).toContain("Tasks.md");
  });

  it("does not repeat the reminder within the same session", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    const sessionId = `s-${Date.now()}`;
    await handlePreEdit({
      cwd: dir,
      session_id: sessionId,
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, "app.txt") }
    });
    const second = await handlePreEdit({
      cwd: dir,
      session_id: sessionId,
      tool_name: "Write",
      tool_input: { file_path: path.join(dir, "other.txt") }
    });
    expect(second.code).toBe(0);
    expect(second.stdout).toBeUndefined();
  });
});

describe("cc-adapter stop reminder", () => {
  it("stays silent without a progress file", async () => {
    const dir = await makeRepo();
    await fs.writeFile(path.join(dir, "app.txt"), "x", "utf-8");
    const result = await handleStop({ cwd: dir, session_id: `s-${Date.now()}` });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("stays silent when the working tree is clean", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const result = await handleStop({ cwd: dir, session_id: `s-${Date.now()}` });
    expect(result.code).toBe(0);
    expect(result.stdout).toBeUndefined();
  });

  it("blocks the first stop on stale progress when the tree changed this session", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    await fs.writeFile(path.join(dir, "app.txt"), "new work", "utf-8");

    const result = await handleStop({ cwd: dir, session_id: `no-state-${Date.now()}` });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("[project-progress]");
    expect(result.stderr).toContain("not updated");
    expect(result.stdout).toBeUndefined();
  });

  it("falls back to a soft warning once the hard block already fired this session", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    await fs.writeFile(path.join(dir, "app.txt"), "new work", "utf-8");
    const sessionId = `stop-twice-${Date.now()}`;

    const first = await handleStop({ cwd: dir, session_id: sessionId });
    expect(first.code).toBe(2);

    const second = await handleStop({ cwd: dir, session_id: sessionId });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("[project-progress]");
    expect(second.stdout).toContain("not updated");
    expect(second.stderr).toBeUndefined();
  });

  it("only soft-warns, never hard-blocks, when hard blocking is disabled", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}));
    await fs.writeFile(path.join(dir, "app.txt"), "new work", "utf-8");

    const result = await handleStop({ cwd: dir, session_id: `no-state-${Date.now()}` }, { allowBlock: false });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[project-progress]");
    expect(result.stdout).toContain("not updated");
    expect(result.stderr).toBeUndefined();
  });

  it("warns without blocking or changing handoff when no session id can track the block", async () => {
    const cwd = await makeRepo();
    const previous = progressDoc({ handoff: "clean", session_id: "previous" });
    const file = await writeProgress(cwd, previous);
    await fs.writeFile(path.join(cwd, "app.txt"), "work");
    const result = await handleStop({ cwd });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("not updated");
    expect(await fs.readFile(file, "utf-8")).toBe(previous);
  });

  it("includes secret-like value warnings in the block message", async () => {
    const dir = await makeRepo();
    await writeProgress(dir, progressDoc({}).replace("Wire the widget.", "token sk-abcdefghijklmnop0123456789"));
    await fs.writeFile(path.join(dir, "app.txt"), "new work", "utf-8");

    const result = await handleStop({ cwd: dir, session_id: `no-state-${Date.now()}` });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("secrets");
  });
});

// Mirrors sessionStatePath()'s sanitization in src/hook/cc-adapter.ts (not
// exported). Used only to let tests read/rewrite session state directly, to
// simulate degraded states (e.g. a missing bodyHash) that the adapter itself
// never produces through its public entry points.
function sessionStatePathFor(cwd: string, sessionId: string): string {
  const safe = sha256(JSON.stringify([normalizeProjectPath(cwd), sessionId]));
  return path.join(sessionStateDir(), `${safe}.json`);
}

async function dropSessionBodyHash(cwd: string, sessionId: string): Promise<string> {
  const statePath = sessionStatePathFor(cwd, sessionId);
  const state = JSON.parse(await fs.readFile(statePath, "utf-8")) as {
    startedAt?: string;
    bodyHash?: string;
    [key: string]: unknown;
  };
  const startedAt = state.startedAt;
  if (!startedAt) throw new Error("expected startedAt to be recorded by handleSessionStart");
  delete state.bodyHash;
  await fs.writeFile(statePath, JSON.stringify(state), "utf-8");
  return startedAt;
}

async function commitAll(dir: string, message: string): Promise<string> {
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir, stdio: "ignore" });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf-8" }).trim();
}

describe("cc-adapter checkpoint stamping", () => {
  it("stamps checkpoint fields when Progress.md was updated this session", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Stamp" }));
      const sha = await commitAll(dir, "init");

      // Dirty the tree so the meaningful-work predicate passes.

      const sessionId = `s-stamp-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      // Touch Progress.md after session start so freshness sees it as fresh.
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- edited -->\n`, "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(0);
      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.base_commit).toBe(sha);
      expect(frontmatter.base_branch).toBe("main");
      expect(frontmatter.worktree_dirty).toBe(true);
      expect(String(frontmatter.checkpoint_at)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
      );
    });
  });

  it("does not stamp when Progress.md is stale", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "NoStamp" }));
      await commitAll(dir, "init");

      const sessionId = `s-nostamp-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      await handleStop({ cwd: dir, session_id: sessionId });

      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.base_commit).toBeUndefined();
    });
  });

  it("does not fail a stop outside a git repository", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-nogit-stop-"));
      await writeProgress(dir, progressDoc({ project: "NoRepo" }));

      const result = await handleStop({ cwd: dir, session_id: `s-norepo-${Date.now()}` });

      expect(result.code).toBe(0);
    });
  });

  it("overwrites a previously stamped checkpoint with the new values", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(
        dir,
        progressDoc({
          project: "Overwrite",
          base_commit: "deadbeef",
          base_branch: "old-branch",
          worktree_dirty: "false",
          checkpoint_at: "2020-01-01T00:00:00Z"
        })
      );
      const sha = await commitAll(dir, "init");

      const sessionId = `s-overwrite-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- edited -->\n`, "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(0);
      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.base_commit).toBe(sha);
      expect(frontmatter.base_commit).not.toBe("deadbeef");
      expect(frontmatter.base_branch).toBe("main");
      expect(frontmatter.base_branch).not.toBe("old-branch");
      expect(frontmatter.worktree_dirty).toBe(true);
      expect(frontmatter.checkpoint_at).not.toBe("2020-01-01T00:00:00Z");
    });
  });

  it("leaves Progress.md untouched and the session unbroken when the stamp write fails", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "StampFail" }));
      await commitAll(dir, "init");

      const sessionId = `s-stampfail-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- edited -->\n`, "utf-8");
      const before = await fs.readFile(file, "utf-8");

      const spy = vi.spyOn(fs, "writeFile").mockImplementationOnce(() => {
        const error = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        return Promise.reject(error);
      });

      try {
        const result = await handleStop({ cwd: dir, session_id: sessionId });
        expect(result.code).toBe(0);
      } finally {
        spy.mockRestore();
      }

      const after = await fs.readFile(file, "utf-8");
      expect(after).toBe(before);
    });
  });

  it("stamps checkpoint_at using the exact injected timestamp", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Exact" }));
      await commitAll(dir, "init");

      const sessionId = `s-exact-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- edited -->\n`, "utf-8");

      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-03-15T09:30:00.000Z"));
      try {
        const result = await handleStop({ cwd: dir, session_id: sessionId });
        expect(result.code).toBe(0);
      } finally {
        vi.useRealTimers();
      }

      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.checkpoint_at).toBe("2024-03-15T09:30:00Z");
    });
  });
});

describe("cc-adapter session-start drift", () => {
  it("reports commits behind and changed files", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Drift" }));
      const base = await commitAll(dir, "init");

      await fs.writeFile(path.join(dir, "src.txt"), "one", "utf-8");
      await commitAll(dir, "one");
      await fs.writeFile(path.join(dir, "other.txt"), "two", "utf-8");
      await commitAll(dir, "two");

      await writeProgress(dir, progressDoc({ project: "Drift", base_commit: base }));

      const result = await handleSessionStart({ cwd: dir, session_id: `s-drift-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).toContain("Checkpoint drift");
      expect(context).toContain("2 commits behind");
      expect(context).toContain("src.txt");
    });
  });

  it("stays silent when the checkpoint is HEAD", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "NoDrift" }));
      const head = await commitAll(dir, "init");
      await writeProgress(dir, progressDoc({ project: "NoDrift", base_commit: head }));

      const result = await handleSessionStart({ cwd: dir, session_id: `s-nodrift-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).not.toContain("Checkpoint drift");
    });
  });

  it("stays silent when there is no base_commit", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "NoBase" }));
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: `s-nobase-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).not.toContain("Checkpoint drift");
    });
  });

  it("reports gates that are not done", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(
        dir,
        progressDoc({ project: "Gates", gate_implementation: "done", gate_tests: "failing" })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: `s-gates-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).toContain("Gates at checkpoint: tests=failing");
      expect(context).not.toContain("implementation=");
    });
  });

  it("preserves the closing instruction on a large drift", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "BigDrift" }));
      const base = await commitAll(dir, "init");

      // Enough changed files that the drift block must trim its own list.
      for (let index = 0; index < 20; index += 1) {
        await fs.writeFile(path.join(dir, `file-${index}-with-a-long-name.txt`), "x", "utf-8");
      }
      await commitAll(dir, "many");

      await writeProgress(dir, progressDoc({ project: "BigDrift", base_commit: base }));

      const result = await handleSessionStart({ cwd: dir, session_id: `s-big-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      // The drift block is pushed before Resume Snapshot/Next Action/Blockers,
      // so it is no longer the tail of the whole context. Locate the block by
      // its own start ("Checkpoint drift") and end (the next block's header,
      // "Resume Snapshot:", which progressDoc always emits) and assert the
      // closing instruction lands at the tail of THAT slice. This survives
      // future blocks being appended or reordered around it.
      const driftStart = context.indexOf("Checkpoint drift");
      expect(driftStart).toBeGreaterThanOrEqual(0);
      const driftEnd = context.indexOf("\n\nResume Snapshot:", driftStart);
      expect(driftEnd).toBeGreaterThan(driftStart);
      const driftBlock = context.slice(driftStart, driftEnd);
      expect(driftBlock.trimEnd().endsWith("Verify Next Action still applies before acting.")).toBe(true);
      expect(driftBlock).toContain("more)");
      // boundedContext appends "[truncated]" when it cuts a string. renderDrift
      // self-bounds to MAX_DRIFT_LENGTH, so wrapping its output in
      // boundedContext(drift, 400) is a silent no-op that no other assertion
      // here can detect. Asserting the marker's absence is what actually
      // proves the drift block reached the agent whole.
      expect(driftBlock).not.toContain("[truncated]");
    });
  });

  it("orders drift before resume state and gates after", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Combined" }));
      const base = await commitAll(dir, "init");

      await fs.writeFile(path.join(dir, "src.txt"), "one", "utf-8");
      await commitAll(dir, "one");

      await writeProgress(
        dir,
        progressDoc({
          project: "Combined",
          base_commit: base,
          gate_implementation: "done",
          gate_tests: "failing"
        })
      );

      const result = await handleSessionStart({ cwd: dir, session_id: `s-combined-${Date.now()}` });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).toContain("Checkpoint drift");
      expect(context).toContain("Gates at checkpoint: tests=failing");
      expect(context).not.toContain("implementation=");

      const driftIndex = context.indexOf("Checkpoint drift");
      const gatesIndex = context.indexOf("Gates at checkpoint:");
      const resumeIndex = context.indexOf("Resume Snapshot:");
      expect(driftIndex).toBeGreaterThanOrEqual(0);
      // Regression guard for the ordering change: drift must precede both the
      // resume state (so the agent is warned before absorbing possibly-stale
      // state) and the trailing gates summary.
      expect(resumeIndex).toBeGreaterThan(driftIndex);
      expect(gatesIndex).toBeGreaterThan(driftIndex);
    });
  });
});

describe("cc-adapter body-hash freshness", () => {
  it("does not satisfy freshness by creating handoff metadata in a file without frontmatter", async () => {
    await withTrackerHome(async () => {
      const cwd = await makeRepo();
      const body = "## Resume Snapshot\n\nNeeds repair.\n";
      const file = await writeProgress(cwd, body);
      const event = { cwd, session_id: `no-frontmatter-${Date.now()}` };
      await handleSessionStart(event);
      await fs.writeFile(path.join(cwd, "app.txt"), "work");
      expect((await handleStop(event)).code).toBe(2);
      expect(await fs.readFile(file, "utf-8")).toBe(body);
    });
  });

  it("blocks a stop when only frontmatter changed since session start", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "BodyHash" }));
      await commitAll(dir, "init");

      const sessionId = `s-body-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      // A frontmatter-only edit must NOT satisfy the gate.
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("status: active", "status: paused"), "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(2);
      expect(result.stderr).toContain("was not updated this session");
    });
  });

  it("allows a stop when a section body changed", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "BodyHash2" }));
      await commitAll(dir, "init");

      const sessionId = `s-body2-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(0);
    });
  });

  it("reports validator problems once per session and secrets on every stop", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ status: "in_progress" }));
      await commitAll(dir, "init");

      const sessionId = `s-problems-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(
        file,
        current.replace("Wire the widget.", "Ship the widget. token sk-abcdefghijklmnop0123456789"),
        "utf-8"
      );

      const first = await handleStop({ cwd: dir, session_id: sessionId });
      expect(first.code).toBe(0);
      expect(first.stdout).toContain("Progress file problems");
      expect(first.stdout).toContain("status");
      expect(first.stdout).toContain("secrets");

      const second = await handleStop({ cwd: dir, session_id: sessionId });
      expect(second.stdout).toContain("secrets");
      expect(second.stdout).not.toContain("Progress file problems");
    });
  });

  it("names the compact command once when compact would move history", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, `${progressDoc({})}\n## Historical Notes\n\nold\n`);
      await commitAll(dir, "init");

      const sessionId = `s-compact-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");

      const first = await handleStop({ cwd: dir, session_id: sessionId });
      expect(first.stdout).toContain("compact would move Progress.md 1 blocks");
      expect(first.stdout).toContain("Preview the cleanup with `node ");

      const second = await handleStop({ cwd: dir, session_id: sessionId });
      expect(second.stdout ?? "").not.toContain("compact would move");
    });
  });

  it("keeps the compact finding visible when validator errors would crowd it out", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, `${progressDoc({ status: "in_progress", sensitivity: "bogus", deployed: "maybe" })}\n## Historical Notes\n\nold\n`);
      await commitAll(dir, "init");

      const sessionId = `s-crowd-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");

      const first = await handleStop({ cwd: dir, session_id: sessionId });
      expect(first.stdout).toContain("compact would move Progress.md 1 blocks");
    });
  });

  it("falls back to mtime and still blocks when session bodyHash is unavailable and the file is untouched", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "BodyHashFallbackBlock" }));
      await commitAll(dir, "init");

      const sessionId = `s-fallback-block-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const startedAt = await dropSessionBodyHash(dir, sessionId);

      // Body genuinely unchanged; force mtime to predate session start so the
      // mtime fallback (not the hash path, which is now unavailable) is what
      // decides freshness.
      const past = new Date(Date.parse(startedAt) - 60_000);
      await fs.utimes(file, past, past);

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(2);
      expect(result.stderr).toContain("was not updated this session");
    });
  });

  it("falls back to mtime and allows a stop when session bodyHash is unavailable but the file was modified after session start", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "BodyHashFallbackAllow" }));
      await commitAll(dir, "init");

      const sessionId = `s-fallback-allow-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const startedAt = await dropSessionBodyHash(dir, sessionId);

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");
      const future = new Date(Date.parse(startedAt) + 60_000);
      await fs.utimes(file, future, future);

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(0);
    });
  });

  it("blocks once per session then degrades to an advisory systemMessage on the next stop", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "OnceCap" }));
      await commitAll(dir, "init");

      const sessionId = `s-once-cap-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("status: active", "status: paused"), "utf-8");

      const first = await handleStop({ cwd: dir, session_id: sessionId });
      expect(first.code).toBe(2);
      expect(first.stderr).toContain("was not updated this session");

      // ADR 0017's fail-closed gate blocks once per session (via stopBlocked),
      // then degrades to advisory so a session that genuinely cannot update
      // Progress.md is not wedged forever.
      const second = await handleStop({ cwd: dir, session_id: sessionId });
      expect(second.code).toBe(0);
      expect(second.stderr).toBeUndefined();
      const message = JSON.parse(second.stdout!).systemMessage as string;
      expect(message).toContain("was not updated this session");
    });
  });
});

describe("cc-adapter meaningful-work predicate", () => {
  it("stays silent when only progress files are dirty", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "OnlyProgress" }));
      await commitAll(dir, "init");

      // Dirty ONLY the progress file, as SessionStart and stamping now do.
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- touched -->\n`, "utf-8");

      const result = await handleStop({ cwd: dir, session_id: `s-onlyprog-${Date.now()}` });

      expect(result.code).toBe(0);
      expect(result.stdout).toBeUndefined();
    });
  });

  it("still fires when a non-progress file is dirty", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "RealWork" }));
      await commitAll(dir, "init");

      const sessionId = `s-realwork-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(2);
    });
  });

  it("fires when both progress and non-progress files are dirty", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Both" }));
      await commitAll(dir, "init");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, `${current}\n<!-- touched -->\n`, "utf-8");

      const sessionId = `s-both-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const result = await handleStop({ cwd: dir, session_id: sessionId });

      expect(result.code).toBe(2);
    });
  });

  it("ignores a progress file in a nested directory", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Nested" }));
      await commitAll(dir, "init");

      // A porcelain path like "sub/project-progress/Notes.md" must also be ignored.
      const nested = path.join(dir, "sub", "project-progress");
      await fs.mkdir(nested, { recursive: true });
      await fs.writeFile(path.join(nested, "Notes.md"), "note", "utf-8");

      const result = await handleStop({ cwd: dir, session_id: `s-nested-${Date.now()}` });

      expect(result.code).toBe(0);
    });
  });

  it("ignores a tracked file staged-renamed into project-progress/", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "RenameIn" }));
      await fs.writeFile(path.join(dir, "notes.txt"), "some notes", "utf-8");
      await commitAll(dir, "init");

      execFileSync("git", ["mv", "notes.txt", "project-progress/notes.txt"], { cwd: dir, stdio: "ignore" });
      const porcelain = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
        cwd: dir,
        encoding: "utf-8"
      });
      // Confirm we actually produced a rename entry, not a separate add/delete pair.
      expect(porcelain).toContain("notes.txt -> project-progress/notes.txt");

      const result = await handleStop({ cwd: dir, session_id: `s-renamein-${Date.now()}` });

      expect(result.code).toBe(0);
    });
  });

  it("fires for a tracked file staged-renamed out of project-progress/", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "RenameOut" }));
      await fs.mkdir(path.join(dir, "project-progress"), { recursive: true });
      await fs.writeFile(path.join(dir, "project-progress", "extra.txt"), "extra notes", "utf-8");
      await commitAll(dir, "init");

      execFileSync("git", ["mv", "project-progress/extra.txt", "extra.txt"], { cwd: dir, stdio: "ignore" });
      const porcelain = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
        cwd: dir,
        encoding: "utf-8"
      });
      expect(porcelain).toContain("project-progress/extra.txt -> extra.txt");

      const result = await handleStop({ cwd: dir, session_id: `s-renameout-${Date.now()}` });

      expect(result.code).toBe(2);
    });
  });

  it("fires for an untracked file whose name contains a space", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "SpacePath" }));
      await commitAll(dir, "init");

      await fs.writeFile(path.join(dir, "my notes.txt"), "work", "utf-8");

      const result = await handleStop({ cwd: dir, session_id: `s-space-${Date.now()}` });

      expect(result.code).toBe(2);
    });
  });
});

describe("cc-adapter session handoff", () => {
  it("marks a session interrupted at start", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff" }));
      await commitAll(dir, "init");

      await handleSessionStart({ cwd: dir, session_id: "sess-one" });

      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.handoff).toBe("interrupted");
      expect(frontmatter.session_id).toBe("sess-one");
    });
  });

  it("reports a previous unclean handoff before overwriting it", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(
        dir,
        progressDoc({ project: "Handoff2", handoff: "interrupted", session_id: "sess-dead" })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "sess-two" });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).toContain("Previous session sess-dead ended without a clean handoff");
    });
  });

  it("stays silent when the previous handoff was clean", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(
        dir,
        progressDoc({ project: "Handoff3", handoff: "clean", session_id: "sess-old" })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "sess-three" });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).not.toContain("without a clean handoff");
    });
  });

  it("reports an unknown previous session when session_id is absent", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Handoff4", handoff: "interrupted" }));
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "sess-four" });

      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext;
      expect(context).toContain("Previous session (unknown) ended without a clean handoff");
    });
  });

  it("flips handoff to clean when the stop gate passes", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff5" }));
      await commitAll(dir, "init");

      const sessionId = "sess-five";
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");

      await handleStop({ cwd: dir, session_id: sessionId });

      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("leaves handoff interrupted when the stop gate finds the file stale", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff6" }));
      await commitAll(dir, "init");

      const sessionId = "sess-six";
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");

      await handleStop({ cwd: dir, session_id: sessionId });

      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");
    });
  });

  it("records a clean handoff outside a git repository after Progress.md is updated", async () => {
    await withTrackerHome(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-handoff-nogit-"));
      const file = await writeProgress(dir, progressDoc({ project: "Handoff7" }));
      const sessionId = `sess-seven-${Date.now()}`;

      await handleSessionStart({ cwd: dir, session_id: sessionId });
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");

      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Wire the gadget."), "utf-8");
      await handleStop({ cwd: dir, session_id: sessionId });

      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("treats a moved HEAD as work even when the tree is clean", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Handoff8" }));
      await commitAll(dir, "init");
      const sessionId = `sess-eight-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      await commitAll(dir, "work");

      const stop = await handleStop({ cwd: dir, session_id: sessionId });
      expect(stop.code).toBe(2);
      expect(stop.stderr).toContain("was not updated");
    });
  });

  it("restores the handoff recorded at start when the session did no work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff9", handoff: "clean" }));
      await commitAll(dir, "init");
      const sessionId = `sess-nine-${Date.now()}`;

      await handleSessionStart({ cwd: dir, session_id: sessionId });
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");

      const stop = await handleStop({ cwd: dir, session_id: sessionId });
      expect(stop.code).toBe(0);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("restores the original bytes with absent handoff keys and CRLF", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const original = progressDoc({ project: "Handoff11" }).replace(/\n/g, "\r\n");
      const file = await writeProgress(dir, original);
      await commitAll(dir, "init");
      const sessionId = `sess-eleven-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await handleStop({ cwd: dir, session_id: sessionId });

      expect(await fs.readFile(file, "utf-8")).toBe(original);
    });
  });

  it("marks the handoff interrupted again when unrecorded work follows a read-only turn", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff12", handoff: "clean" }));
      await commitAll(dir, "init");
      const sessionId = `sess-twelve-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await handleStop({ cwd: dir, session_id: sessionId });
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");

      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      const second = await handleStop({ cwd: dir, session_id: sessionId });

      expect(second.code).toBe(2);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");
    });
  });

  it("does not overwrite a clean handoff another session recorded in the meantime", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "Handoff10", handoff: "interrupted" }));
      await commitAll(dir, "init");
      const sessionId = `sess-ten-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      const markdown = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, replaceFrontmatterValue(markdown, "handoff", "clean"), "utf-8");

      await handleStop({ cwd: dir, session_id: sessionId });
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("does not count switching branches, a fast-forward merge or a reset as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "ReadOnlyMoves", handoff: "clean" }));
      await commitAll(dir, "init");
      execFileSync("git", ["switch", "-q", "-c", "other"], { cwd: dir, stdio: "ignore" });
      await fs.writeFile(path.join(dir, "upstream.txt"), "theirs", "utf-8");
      await commitAll(dir, "upstream work");
      execFileSync("git", ["switch", "-q", "main"], { cwd: dir, stdio: "ignore" });
      const sessionId = `sess-moves-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      execFileSync("git", ["switch", "-q", "other"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["switch", "-q", "main"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["merge", "-q", "--ff-only", "other"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["reset", "-q", "--hard", "HEAD~1"], { cwd: dir, stdio: "ignore" });
      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(0);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("counts an amended commit as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Amend" }));
      await commitAll(dir, "init");
      const sessionId = `sess-amend-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      execFileSync("git", ["add", "src.txt"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "--amend", "--no-edit"], { cwd: dir, stdio: "ignore" });
      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(2);
    });
  });

  it("takes the git work snapshots only in a project with Progress.md", async () => {
    await withTrackerHome(async () => {
      const bare = await makeRepo();
      const tracked = await makeRepo();
      await writeProgress(tracked, progressDoc({ project: "Snapshots" }));
      const bareId = `sess-snap-bare-${Date.now()}`;
      const trackedId = `sess-snap-tracked-${Date.now()}`;

      await handleSessionStart({ cwd: bare, session_id: bareId });
      await handleSessionStart({ cwd: tracked, session_id: trackedId });

      const bareState = JSON.parse(await fs.readFile(sessionStatePathFor(bare, bareId), "utf-8"));
      const trackedState = JSON.parse(await fs.readFile(sessionStatePathFor(tracked, trackedId), "utf-8"));
      expect(bareState.treeAtStart).toBeUndefined();
      expect(bareState.reflogBytesAtStart).toBeUndefined();
      expect(trackedState.treeAtStart).toEqual(expect.any(String));
      expect(trackedState.reflogBytesAtStart).toEqual(expect.any(Number));
    });
  });

  it("counts finishing a conflicted cherry-pick with git commit as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "CherryPick" }));
      await fs.writeFile(path.join(dir, "f.txt"), "base", "utf-8");
      await commitAll(dir, "init");
      execFileSync("git", ["switch", "-q", "-c", "side"], { cwd: dir, stdio: "ignore" });
      await fs.writeFile(path.join(dir, "f.txt"), "side", "utf-8");
      await commitAll(dir, "side");
      execFileSync("git", ["switch", "-q", "main"], { cwd: dir, stdio: "ignore" });
      await fs.writeFile(path.join(dir, "f.txt"), "mine", "utf-8");
      await commitAll(dir, "mine");
      const sessionId = `sess-cherry-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      try {
        execFileSync("git", ["cherry-pick", "side"], { cwd: dir, stdio: "ignore" });
      } catch {
        // conflict expected
      }
      await fs.writeFile(path.join(dir, "f.txt"), "resolved", "utf-8");
      execFileSync("git", ["add", "f.txt"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "--no-edit"], { cwd: dir, stdio: "ignore" });
      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(2);
    });
  });

  it("counts the first commit of a repository with no commits as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Unborn" }));
      const sessionId = `sess-unborn-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
      await commitAll(dir, "first");
      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(2);
      expect(stop.stderr).toContain("was not updated");
    });
  });

  it("does not count edits that were already in the tree at start as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "DirtyStart", handoff: "clean" }));
      await commitAll(dir, "init");
      await fs.writeFile(path.join(dir, "leftover.txt"), "from an earlier session", "utf-8");
      const sessionId = `sess-dirty-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(0);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("counts a further edit to a file that was already dirty at start as work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "DirtyEdit" }));
      await fs.writeFile(path.join(dir, "app.txt"), "v1", "utf-8");
      await commitAll(dir, "init");
      await fs.writeFile(path.join(dir, "app.txt"), "v2", "utf-8");
      const sessionId = `sess-dirty-edit-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });

      await fs.writeFile(path.join(dir, "app.txt"), "v3", "utf-8");
      const stop = await handleStop({ cwd: dir, session_id: sessionId });

      expect(stop.code).toBe(2);
    });
  });

  it("restores the previous session_id along with the handoff when the session did no work", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(
        dir,
        progressDoc({ project: "SessionIdRestore", handoff: "clean", session_id: "earlier-session" })
      );
      await commitAll(dir, "init");
      const sessionId = `sess-id-restore-${Date.now()}`;
      await handleSessionStart({ cwd: dir, session_id: sessionId });
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).session_id).toBe(sessionId);

      await handleStop({ cwd: dir, session_id: sessionId });

      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.handoff).toBe("clean");
      expect(frontmatter.session_id).toBe("earlier-session");
    });
  });

  it("keeps the previous interrupted session's identity across a read-only session", async () => {
    await withTrackerHome(async () => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({ handoff: "interrupted", session_id: "previous" }));
      const event = { cwd, session_id: `read-only-${Date.now()}` };
      await handleSessionStart(event);
      await handleStop(event);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8"))).toMatchObject({
        handoff: "interrupted", session_id: "previous"
      });
    });
  });

  it("attributes a fresh checkpoint after a read-only turn to the current session", async () => {
    await withTrackerHome(async () => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({ handoff: "clean", session_id: "previous" }));
      const event = { cwd, session_id: `multi-turn-${Date.now()}` };
      await handleSessionStart(event);
      await handleStop(event);
      await fs.writeFile(path.join(cwd, "app.txt"), "work");
      await fs.appendFile(file, "\nRecorded work.\n");
      await handleStop(event);
      expect(parseFrontmatter(await fs.readFile(file, "utf-8"))).toMatchObject({
        handoff: "clean", session_id: event.session_id
      });
    });
  });

  it("detects further edits to a dirty file when the tracked project is a Git subdirectory", async () => {
    await withTrackerHome(async () => {
      const cwd = path.join(await makeRepo(), "packages", "widget");
      await writeProgress(cwd, progressDoc({}));
      const dirty = path.join(cwd, "app.txt");
      await fs.writeFile(dirty, "existing");
      const event = { cwd, session_id: `nested-${Date.now()}` };
      await handleSessionStart(event);
      await fs.appendFile(dirty, " plus new changes");
      expect((await handleStop(event)).code).toBe(2);
    });
  });
});

describe("cc-adapter project state writes", () => {
  it("does not rewrite project-state.json when the project is already initialized", async () => {
    await withTrackerHome(async (home) => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "StateOnce" }));
      await handleSessionStart({ cwd: dir, session_id: `sess-state-a-${Date.now()}`, source: "startup" });
      const statePath = path.join(home, "project-state.json");
      const past = new Date(Date.now() - 60_000);
      await fs.utimes(statePath, past, past);
      const before = (await fs.stat(statePath)).mtimeMs;

      await handleSessionStart({ cwd: dir, session_id: `sess-state-b-${Date.now()}`, source: "startup" });

      expect((await fs.stat(statePath)).mtimeMs).toBe(before);
    });
  });
});

describe("cc-adapter session state cleanup", () => {
  it("removes session state files older than 30 days at SessionStart", async () => {
    await withTrackerHome(async () => {
      const sessionsDir = sessionStateDir();
      await fs.mkdir(sessionsDir, { recursive: true });
      await fs.rm(path.join(sessionsDir, ".last-prune"), { force: true });
      const oldFile = path.join(sessionsDir, `old-${Date.now()}.json`);
      const recentFile = path.join(sessionsDir, `recent-${Date.now()}.json`);
      await fs.writeFile(oldFile, "{}", "utf-8");
      await fs.writeFile(recentFile, "{}", "utf-8");
      const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
      await fs.utimes(oldFile, longAgo, longAgo);

      const dir = await makeRepo();
      await handleSessionStart({ cwd: dir, session_id: `sess-prune-${Date.now()}`, source: "startup" });
      await handleSessionStart({ cwd: dir, session_id: `sess-prune-b-${Date.now()}`, source: "compact" });

      await expect(fs.access(oldFile)).rejects.toThrow();
      await expect(fs.access(recentFile)).resolves.toBeUndefined();
    });
  });

  it("skips scanning when the prune marker is fresh", async () => {
    await withTrackerHome(async () => {
      const sessionsDir = sessionStateDir();
      await fs.mkdir(sessionsDir, { recursive: true });
      await fs.writeFile(path.join(sessionsDir, ".last-prune"), String(Date.now()), "utf-8");
      const oldFile = path.join(sessionsDir, `throttled-${Date.now()}.json`);
      await fs.writeFile(oldFile, "{}", "utf-8");
      const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
      await fs.utimes(oldFile, longAgo, longAgo);

      const dir = await makeRepo();
      await handleSessionStart({ cwd: dir, session_id: `sess-throttle-${Date.now()}`, source: "startup" });

      await expect(fs.access(oldFile)).resolves.toBeUndefined();
      await fs.rm(oldFile, { force: true });
    });
  });
});

describe("cc-adapter session baseline", () => {
  it("keeps resume context and exact note revisions during interrupted compaction", async () => {
    const cwd = await makeRepo();
    const original = progressDoc({});
    const file = await writeProgress(cwd, original);
    const receipt = path.join(path.dirname(file), ".breadcrumbs-compact.json");
    const expected = JSON.stringify({ sources: { "Progress.md": { before: sha256(original) } } });
    await fs.writeFile(receipt, expected);
    const event = { cwd, session_id: "resume-compaction" };
    const start = await handleSessionStart(event);
    expect(start.stdout).toContain("Unfinished archive move");
    expect(start.stdout).toContain("Wire the widget.");
    expect(start.stdout).not.toContain("update Progress.md");
    expect((await handlePreEdit(event)).stdout ?? "").not.toContain("update Progress.md");
    expect(await fs.readFile(file, "utf-8")).toBe(original);
    await handleUserPromptSubmit(event);
    await fs.writeFile(path.join(cwd, "app.txt"), "work");
    const result = await handleStop(event);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Unfinished archive move");
    expect(await fs.readFile(file, "utf-8")).toBe(original);
    expect(await fs.readFile(receipt, "utf-8")).toBe(expected);
  });

  it("does not solicit a fresh init while compaction recovery is pending", async () => {
    const cwd = await makeRepo();
    const dir = path.join(cwd, "project-progress");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, ".breadcrumbs-compact.json"), "{}");
    for (const handler of [handleSessionStart, handleUserPromptSubmit]) {
      const { stdout } = await handler({ cwd, session_id: "missing-during-recovery" });
      expect(stdout).toContain("Unfinished archive move");
      expect(stdout).not.toContain("Do you want me to create");
    }
  });

  it.each(["read-only", "updated"])("preserves a pending receipt created mid-turn on %s Stop", async (turn) => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    const event = { cwd, session_id: "mid-turn" };
    await handleSessionStart(event);
    if (turn === "updated") {
      await fs.writeFile(path.join(cwd, "app.txt"), "work");
      await fs.appendFile(file, "\nRecorded.\n");
    }
    const original = await fs.readFile(file, "utf-8");
    await fs.writeFile(path.join(path.dirname(file), ".breadcrumbs-compact.json"), "{}");
    expect((await handleStop(event)).stdout).toContain("Unfinished archive move");
    expect(await fs.readFile(file, "utf-8")).toBe(original);
  });

  it("keeps an unchanged marker byte-identical across compaction, repeated prompts and stale stops", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    const event = { cwd, session_id: "unchanged" };
    await handleSessionStart(event);
    const marked = await fs.readFile(file, "utf-8");
    const past = new Date(Date.now() - 60_000);
    await fs.utimes(file, past, past);
    const mtime = (await fs.stat(file)).mtimeMs;
    await handleSessionStart({ ...event, source: "compact" });
    await handleUserPromptSubmit(event);
    await fs.writeFile(path.join(cwd, "app.txt"), "work");
    expect((await handleStop(event)).code).toBe(2);
    expect(await fs.readFile(file, "utf-8")).toBe(marked);
    expect((await fs.stat(file)).mtimeMs).toBe(mtime);
  });

  it("re-arms the interruption marker on the next prompt until a read-only turn restores it", async () => {
    const { dir: cwd, file } = await startedRepoWithEdit("turn-two");
    const event = { cwd, session_id: "turn-two" };
    await handleStop(event);
    const first = await fs.readFile(file, "utf-8");
    expect(parseFrontmatter(first).handoff).toBe("clean");
    expect(await handleUserPromptSubmit(event)).toEqual({ code: 0 });
    expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");
    await handleStop(event);
    expect(await fs.readFile(file, "utf-8")).toBe(first);
  });

  it("reports new validation issues after earlier ones during a notes-only session", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    await commitAll(cwd, "seed");
    const event = { cwd, session_id: "new-finding" };
    await handleSessionStart(event);
    await fs.writeFile(file, (await fs.readFile(file, "utf-8")).replace("## Next Action", ""));
    expect((await handleStop(event)).stdout).toContain("Missing required section: Next Action");
    await fs.writeFile(file, (await fs.readFile(file, "utf-8")).replace("## Blockers", ""));
    expect((await handleStop(event)).stdout).toContain("Missing required section: Blockers");
    expect(await handleStop(event)).toEqual({ code: 0 });
  });

  it("does not adopt an unrelated parent tracker outside Git", async () => {
    const outer = await fs.mkdtemp(path.join(os.tmpdir(), "pp-unrelated-"));
    const file = await writeProgress(outer, progressDoc({}));
    const cwd = path.join(outer, "scratch");
    await fs.mkdir(cwd);
    expect((await handleSessionStart({ cwd, session_id: "ordinary" })).stdout).toContain("not initialized");
    expect(await fs.readFile(file, "utf-8")).toBe(progressDoc({}));
  });

  it("inspects sibling project policies when committing from the repository root", async () => {
    const cwd = await makeRepo();
    await writeProgress(path.join(cwd, "public"), progressDoc({}));
    await writeProgress(path.join(cwd, "local"), progressDoc({ sensitivity: "sensitive" }));
    const event = { cwd, tool_input: { command: "git commit -m work" } };
    execFileSync("git", ["add", "public"], { cwd, stdio: "ignore" });
    expect(await handlePreCommit(event)).toEqual({ code: 0 });
    execFileSync("git", ["add", "local"], { cwd, stdio: "ignore" });
    expect((await handlePreCommit(event)).stdout).toContain("sensitivity: sensitive");
  });

  it("stays quiet until damaged preferences can be read", async () => {
    await withTrackerHome(async (home) => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({}));
      const event = { cwd, session_id: "damaged" };
      await fs.writeFile(path.join(home, "project-state.json"), '{"schemaVersion": 99}');
      expect(await handleSessionStart(event)).toEqual({ code: 0 });
      expect(await fs.readFile(file, "utf-8")).toBe(progressDoc({}));
    });
  });

  it("only credits a body edit to the work acknowledged at that stop", async () => {
    const session_id = "ack";
    const { dir: cwd, file } = await startedRepoWithEdit(session_id);
    const event = { cwd, session_id };
    expect(await handleStop(event)).toEqual({ code: 0 });
    const saved = await fs.readFile(file, "utf-8");
    expect(parseFrontmatter(saved).handoff).toBe("clean");
    expect(await handleStop(event)).toEqual({ code: 0 });
    expect(await fs.readFile(file, "utf-8")).toBe(saved);
    await fs.appendFile(path.join(cwd, "src.txt"), " additional work");
    await handleSessionStart({ ...event, source: "compact" });
    expect((await handleStop(event)).code).toBe(2);
    expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("interrupted");
    await fs.appendFile(file, "\nRecorded second change.\n");
    expect(await handleStop(event)).toEqual({ code: 0 });
    await fs.appendFile(path.join(cwd, "src.txt"), " third change");
    expect((await handleStop(event)).stdout).toContain("was not updated");
  });

  it("does not grant credit for a progress-only turn on the next code change", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    await commitAll(cwd, "seed");
    const event = { cwd, session_id: "notes" };
    await handleSessionStart(event);
    await fs.appendFile(file, "\nChanged plan.\n");
    expect(await handleStop(event)).toEqual({ code: 0 });
    await fs.writeFile(path.join(cwd, "src.txt"), "work");
    expect((await handleStop(event)).code).toBe(2);
  });

  it("does not credit a different session's note from before the next prompt", async () => {
    const { dir: cwd, file } = await startedRepoWithEdit("lead");
    const lead = { cwd, session_id: "lead" };
    const worker = { cwd, session_id: "worker" };
    expect(await handleStop(lead)).toEqual({ code: 0 });
    await handleSessionStart(worker);
    await fs.appendFile(file, "\nWorker changed the plan.\n");
    expect(await handleStop(worker)).toEqual({ code: 0 });
    expect(parseFrontmatter(await fs.readFile(file, "utf8"))).toMatchObject({ handoff: "clean", session_id: "lead" });
    await handleUserPromptSubmit(lead);
    await fs.appendFile(path.join(cwd, "src.txt"), "new work");
    expect((await handleStop(lead)).code).toBe(2);
    expect(parseFrontmatter(await fs.readFile(file, "utf8")).handoff).toBe("interrupted");
    await fs.appendFile(file, "\nLead updated the plan.\n");
    await handleSessionStart({ ...lead, source: "compact" });
    await handleUserPromptSubmit(lead);
    expect(await handleStop(lead)).toEqual({ code: 0 });
    expect(parseFrontmatter(await fs.readFile(file, "utf8")).handoff).toBe("clean");
  });

  it.each([
    ["sensitivity", "sensitive", false],
    ["index_progress", "false", true]
  ] as const)("removes previous summaries from both indexes on Stop after changing %s", async (key, value, work) => {
    await withTrackerHome(async (home) => {
      const cwd = await makeRepo();
      const markdown = progressDoc({});
      const file = await writeProgress(cwd, markdown);
      await commitAll(cwd, "seed");
      await upsertIndexedProject(parseProjectSummary(markdown, file), { homeDir: home, writeMarkdown: true });
      const event = { cwd, session_id: "visibility" };
      await handleSessionStart(event);
      const indexes = [indexJsonPath(home), indexMarkdownPath(home)];
      for (const index of indexes) expect(await fs.readFile(index, "utf8")).toContain("Wire the widget.");
      await fs.writeFile(file, replaceFrontmatterValue(await fs.readFile(file, "utf8"), key, value));
      if (work) await fs.writeFile(path.join(cwd, "work.txt"), "code");
      expect((await handleStop(event)).code).toBe(work ? 2 : 0);
      for (const index of indexes) expect(await fs.readFile(index, "utf8")).not.toContain("Wire the widget.");
    });
  });

  it("indexes the restored handoff and changed notes without rewriting an unchanged index", async () => {
    await withTrackerHome(async (home) => {
      const cwd = await makeRepo();
      const file = await writeProgress(cwd, progressDoc({}));
      await commitAll(cwd, "seed");
      const event = { cwd, session_id: "cache" };
      await handleSessionStart(event);
      await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace("Wire the widget.", "Test the widget."));
      expect(await handleStop(event)).toEqual({ code: 0 });
      const [project] = (await readProjectIndex({ homeDir: home })).projects;
      expect(project.nextAction).toBe("Test the widget.");
      expect(project.handoff).toBeUndefined();
      const index = indexJsonPath(home);
      const past = new Date(Date.now() - 60_000);
      await fs.utimes(index, past, past);
      const mtime = (await fs.stat(index)).mtimeMs;
      await handleUserPromptSubmit(event);
      expect(await handleStop(event)).toEqual({ code: 0 });
      expect((await fs.stat(index)).mtimeMs).toBe(mtime);
      await handleUserPromptSubmit(event);
      await fs.writeFile(path.join(cwd, "work.txt"), "code");
      expect((await handleStop(event)).code).toBe(2);
      expect((await readProjectIndex({ homeDir: home })).projects[0].handoff).toBe("interrupted");
    });
  });

  it.each([true, false])("preserves another host's handoff with the same id, owner stops first=%s", async (ownerFirst) => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    await commitAll(cwd, "seed");
    const event = { cwd, session_id: "shared" };
    const a = { provider: "claude-code" };
    const b = { provider: "codex" };
    await runHook("session-start", event, a);
    const result = await runHook("session-start", event, b);
    expect(result.stdout).toContain("may still be active");
    expect(result.stdout).not.toContain("ended without a clean handoff");
    await fs.writeFile(path.join(cwd, "src.txt"), "work");
    await fs.appendFile(file, "\nRecorded by B.\n");
    if (ownerFirst) await runHook("stop-soft", event, b);
    const before = await fs.readFile(file, "utf-8");
    expect((await runHook("stop", event, a)).stdout).toContain("another session");
    expect(await fs.readFile(file, "utf-8")).toBe(before);
    if (!ownerFirst) await runHook("stop-soft", event, b);
    expect(parseFrontmatter(await fs.readFile(file, "utf-8"))).toMatchObject({
      handoff: "clean", session_id: "codex:shared"
    });
  });

  it("isolates two worktrees that share a session ID", async () => {
    const { dir, file } = await startedRepoWithEdit("two-roots");
    const sibling = path.join(path.dirname(dir), path.basename(dir) + "-worktree");
    execFileSync("git", ["worktree", "add", "-q", "--detach", sibling], { cwd: dir });
    await handleSessionStart({ cwd: sibling, session_id: "two-roots" });
    expect(await handleStop({ cwd: dir, session_id: "two-roots" })).toEqual({ code: 0 });
    expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    await fs.writeFile(path.join(sibling, "src.txt"), "different");
    expect((await handleStop({ cwd: sibling, session_id: "two-roots" })).code).toBe(2);
  });

  it("detects dirty-to-different-dirty and branch drift at the same commit", async () => {
    const { dir: cwd } = await startedRepoWithEdit("drift-1");
    await handleStop({ cwd, session_id: "drift-1" });
    await fs.appendFile(path.join(cwd, "src.txt"), "after checkpoint");
    execFileSync("git", ["switch", "-q", "-c", "next"], { cwd });
    const start = await handleSessionStart({ cwd, session_id: "drift-2" });
    expect(start.stdout).toContain("Branch changed");
    expect(start.stdout).toContain("Working tree changed");
  });

  it("validates note-only edits without invoking stale-work blocking", async () => {
    const cwd = await makeRepo();
    const file = await writeProgress(cwd, progressDoc({}));
    await commitAll(cwd, "seed");
    const event = { cwd, session_id: "note-health" };
    await handleSessionStart(event);
    await fs.writeFile(file, (await fs.readFile(file, "utf-8")).replace("## Next Action", "## Elsewhere"));
    await fs.writeFile(path.join(cwd, "project-progress", "Tasks.md"), "password = accidental");
    const result = await handleStop(event);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Missing required section: Next Action");
    expect(result.stdout).toContain("Tasks.md");
    expect(result.stdout).not.toContain("accidental");
    expect(result.stdout).not.toContain("was not updated");
  });

  it("honors tracked opt-out on later turns without disabling commit checks", async () => {
    const cwd = await makeRepo();
    const original = progressDoc({ sensitivity: "sensitive" });
    const file = await writeProgress(cwd, original);
    await setProjectTrackingState(cwd, "opted-out");
    for (const session_id of ["first", "second"]) {
      const event = { cwd, session_id };
      expect(await handleSessionStart(event)).toEqual({ code: 0 });
      expect(await handlePreEdit(event)).toEqual({ code: 0 });
      await fs.writeFile(path.join(cwd, "work.txt"), session_id);
      expect(await handleStop(event)).toEqual({ code: 0 });
      expect(await fs.readFile(file, "utf-8")).toBe(original);
      expect((await readProjectTrackingState(cwd)).state).toBe("opted-out");
    }
    execFileSync("git", ["add", "project-progress"], { cwd });
    expect((await handlePreCommit({ cwd, tool_input: { command: "git commit -m work" } })).stdout).toContain("deny");
  });

  it("finds the nearest tracked ancestor, stopping at a nested repo", async () => {
    const cwd = await makeRepo();
    await writeProgress(cwd, progressDoc({ project: "Outer" }));
    const inner = path.join(cwd, "inner");
    const sub = path.join(inner, "src");
    await fs.mkdir(sub, { recursive: true });
    expect(await handleUserPromptSubmit({ cwd: sub })).toEqual({ code: 0 });
    expect((await handleSessionStart({ cwd: sub })).stdout).toContain("Outer");
    execFileSync("git", ["init", "-q"], { cwd: inner });
    expect((await handleSessionStart({ cwd: sub })).stdout).toContain("not initialized");
    await writeProgress(inner, progressDoc({ project: "Inner" }));
    expect((await handleSessionStart({ cwd: sub })).stdout).toContain("Inner");
  });

  it("uses the effective git target's policy, including chained -C options", async () => {
    const cwd = await makeRepo();
    const other = await makeRepo();
    await writeProgress(cwd, progressDoc({}));
    await writeProgress(other, progressDoc({ commit_progress: "false" }));
    await fs.mkdir(path.join(other, "src"));
    execFileSync("git", ["add", "project-progress"], { cwd: other });
    const command = 'git -C "' + other.replace(/\\/g, "/") + '" -C src commit -m work';
    expect((await handlePreCommit({ cwd, tool_input: { command } })).stdout).toContain("deny");
    const reverse = 'git -C "' + cwd.replace(/\\/g, "/") + '" commit -m work';
    expect((await handlePreCommit({ cwd: other, tool_input: { command: reverse } })).stdout).toBeUndefined();
    const nested = path.join("Packages", "UI Kit");
    await fs.mkdir(path.join(cwd, nested), { recursive: true });
    const native = 'git -C "' + cwd + '" -C "' + nested + '" commit -m work';
    expect(await handlePreCommit({ cwd: other, tool_input: { command: native } })).toEqual({ code: 0 });
  });

  async function startedRepoWithEdit(sessionId: string): Promise<{ dir: string; file: string }> {
    const dir = await makeRepo();
    const file = await writeProgress(dir, progressDoc({ project: "Baseline" }));
    await commitAll(dir, "init");
    await handleSessionStart({ cwd: dir, session_id: sessionId, source: "startup" });
    await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
    const current = await fs.readFile(file, "utf-8");
    await fs.writeFile(file, current.replace("Wire the widget.", "Wire the gadget."), "utf-8");
    return { dir, file };
  }

  it("keeps the first baseline when SessionStart fires again after compaction", async () => {
    await withTrackerHome(async () => {
      const sessionId = `sess-compact-${Date.now()}`;
      const { dir, file } = await startedRepoWithEdit(sessionId);

      const restart = await handleSessionStart({ cwd: dir, session_id: sessionId, source: "compact" });
      expect(restart.stdout).toContain("Wire the gadget.");
      expect(restart.stdout).not.toContain("ended without a clean handoff");

      const stop = await handleStop({ cwd: dir, session_id: sessionId });
      expect(stop.code).toBe(0);
      expect(stop.stdout ?? "").not.toContain("was not updated");
      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).handoff).toBe("clean");
    });
  });

  it("starts a fresh baseline when the session is resumed, not compacted", async () => {
    await withTrackerHome(async () => {
      const sessionId = `sess-resume-${Date.now()}`;
      const { dir } = await startedRepoWithEdit(sessionId);

      await handleSessionStart({ cwd: dir, session_id: sessionId, source: "resume" });
      await fs.writeFile(path.join(dir, "more.txt"), "work after resume", "utf-8");

      const stop = await handleStop({ cwd: dir, session_id: sessionId });
      expect(stop.code).toBe(2);
      expect(stop.stderr).toContain("was not updated");
    });
  });
});

describe("cc-adapter last runtime", () => {
  it("injects the runtime line after the project status and before the snapshot", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const model = "m".repeat(81);
      const file = await writeProgress(
        dir,
        progressDoc({
          project: "Runtime",
          provider_last_used: "grok",
          agent_last_used: "grok",
          model_last_used: model,
          effort_last_used: "unknown",
          updated: "2026-10-06"
        })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "runtime-one" });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      const line = `Last runtime: provider grok · agent grok · model ${"m".repeat(79)}… · updated 2026-10-06`;
      expect(context).toContain(line);
      expect(context.indexOf(line)).toBeGreaterThan(context.indexOf("Project:"));
      expect(context.indexOf(line)).toBeLessThan(context.indexOf("Resume Snapshot:"));

      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.provider_last_used).toBe("grok");
      expect(frontmatter.model_last_used).toBe(model);
      expect(frontmatter.effort_last_used).toBe("unknown");
    });
  });

  it("stays quiet for a legacy file and for unknown runtime fields", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(dir, progressDoc({ project: "Legacy", agent_last_used: "claude", updated: "2026-08-20" }));
      await commitAll(dir, "init");

      const legacy = await handleSessionStart({ cwd: dir, session_id: "runtime-legacy" });
      expect(JSON.parse(legacy.stdout!).hookSpecificOutput.additionalContext).not.toContain("Last runtime:");
    });
  });

  it("shows a model-only line and a boolean provider without rewriting them", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(
        dir,
        progressDoc({ project: "Scalars", provider_last_used: "false", model_last_used: "grok-4.7" })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "runtime-bool" });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("Last runtime: provider false · model grok-4.7");
      const frontmatter = parseFrontmatter(await fs.readFile(file, "utf-8"));
      expect(frontmatter.provider_last_used).toBe(false);
      expect(frontmatter.model_last_used).toBe("grok-4.7");
    });
  });

  it("shows a model-only line and omits an unknown provider", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      await writeProgress(
        dir,
        progressDoc({
          project: "ModelOnly",
          provider_last_used: "unknown",
          model_last_used: "grok-4.7",
          effort_last_used: "unknown"
        })
      );
      await commitAll(dir, "init");

      const result = await handleSessionStart({ cwd: dir, session_id: "runtime-model" });
      const context = JSON.parse(result.stdout!).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("Last runtime: model grok-4.7");
      expect(context).not.toContain("provider unknown");
    });
  });

  async function freshStop(
    fields: Record<string, string>,
    provider: string | undefined,
    changeBody: boolean,
    extraFile: boolean
  ): Promise<{ frontmatter: Record<string, string | boolean | number>; code: number }> {
    const dir = await makeRepo();
    const file = await writeProgress(dir, progressDoc({ project: "Fill", ...fields }));
    await commitAll(dir, "init");
    const sessionId = `fill-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await handleSessionStart({ cwd: dir, session_id: sessionId });
    if (extraFile) await fs.writeFile(path.join(dir, "src.txt"), "work", "utf-8");
    if (changeBody) {
      const current = await fs.readFile(file, "utf-8");
      await fs.writeFile(file, current.replace("Wire the widget.", "Ship the widget."), "utf-8");
    }
    const result = await handleStop(
      { cwd: dir, session_id: sessionId },
      provider === undefined ? {} : { provider }
    );
    return { frontmatter: parseFrontmatter(await fs.readFile(file, "utf-8")), code: result.code };
  }

  it("fills an unknown provider on a fresh stop and leaves the other runtime fields", async () => {
    await withTrackerHome(async () => {
      const filled = await freshStop(
        {
          provider_last_used: "unknown",
          agent_last_used: "grok",
          model_last_used: "grok-4.7",
          effort_last_used: "high",
          updated: "2026-10-06"
        },
        "claude-code",
        true,
        true
      );
      expect(filled.frontmatter.handoff).toBe("clean");
      expect(filled.frontmatter.provider_last_used).toBe("claude-code");
      expect(filled.frontmatter.agent_last_used).toBe("grok");
      expect(filled.frontmatter.model_last_used).toBe("grok-4.7");
      expect(filled.frontmatter.effort_last_used).toBe("high");
      expect(filled.frontmatter.updated).toBe("2026-10-06");
    });
  });

  it.each(["", "UNKNOWN", '"unknown"', "'unknown'", '"   "', undefined])("fills an unknown or missing provider %j", async (provider) => {
    await withTrackerHome(async () => {
      const fields: Record<string, string> = provider === undefined ? {} : { provider_last_used: provider };
      const filled = await freshStop(fields, "codex", true, true);
      expect(filled.frontmatter.provider_last_used).toBe("codex");
    });
  });

  it("keeps a known provider and its model", async () => {
    await withTrackerHome(async () => {
      const kept = await freshStop(
        {
          provider_last_used: "grok",
          model_last_used: "grok-4.7",
          effort_last_used: "high",
          agent_last_used: "grok",
          updated: "2026-10-06"
        },
        "claude-code",
        true,
        true
      );
      expect(kept.frontmatter.provider_last_used).toBe("grok");
      expect(kept.frontmatter.model_last_used).toBe("grok-4.7");
    });
  });

  it.each([false, 0, 10])("preserves a provider parsed as %j", async (provider) => {
    await withTrackerHome(async () => {
      const kept = await freshStop({ provider_last_used: String(provider) }, "claude-code", true, true);
      expect(kept.frontmatter.provider_last_used).toBe(provider);
    });
  });

  it("ignores an invalid provider slug", async () => {
    await withTrackerHome(async () => {
      const invalid = await freshStop({ provider_last_used: "unknown" }, "Claude Code", true, true);
      expect(invalid.frontmatter.provider_last_used).toBe("unknown");
    });
  });

  it("does not fill when the body is stale or when only progress files changed", async () => {
    await withTrackerHome(async () => {
      const stale = await freshStop({ provider_last_used: "unknown" }, "claude-code", false, true);
      expect(stale.frontmatter.handoff).toBe("interrupted");
      expect(stale.frontmatter.provider_last_used).toBe("unknown");

      const progressOnly = await freshStop({ provider_last_used: "unknown" }, "claude-code", true, false);
      // No work beyond progress files: nothing to stamp, and the start-of-session interrupted mark is put back.
      expect(progressOnly.frontmatter.handoff).toBeUndefined();
      expect(progressOnly.frontmatter.provider_last_used).toBe("unknown");
    });
  });

  it("ignores a provider flag on session start", async () => {
    await withTrackerHome(async () => {
      const dir = await makeRepo();
      const file = await writeProgress(dir, progressDoc({ project: "NoStartWrite" }));
      await commitAll(dir, "init");

      await runHook("session-start", { cwd: dir, session_id: "runtime-start" }, { provider: "claude-code" });

      expect(parseFrontmatter(await fs.readFile(file, "utf-8")).provider_last_used).toBeUndefined();
      expect(providerFromArgv(["--provider", "claude-code"])).toBe("claude-code");
      expect(providerFromArgv(["--provider", "Claude Code"])).toBeUndefined();
      expect(providerFromArgv(["--provider"])).toBeUndefined();
      expect(providerFromArgv([])).toBeUndefined();
    });
  });
});
