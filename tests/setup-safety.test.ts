import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initProjectAndIndex, installSelected, parseArgs, readStatus, runCli, runDoctor, uninstallAgent } from "../src/cli.js";
import { homePaths, profileId, readInstallState, writeInstallState } from "../src/install-home.js";
import { projectStatePath, readProjectTrackingState, setProjectTrackingState } from "../src/project-state.js";
import { readProjectIndex } from "../src/mcp/index.js";
import { ensureInstalled, verifyRelease } from "../src/install-release.js";
import * as pkg from "../src/package.js";

describe("safe setup and recovery", () => {
  let home: string;
  let paths: ReturnType<typeof homePaths>;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "bc setup "));
    paths = homePaths(path.join(home, ".breadcrumbs"));
    for (const key of ["HOME", "USERPROFILE", "AWESOME_PROGRESS_TRACKER_HOME"]) vi.stubEnv(key, home);
    for (const key of ["CODEX_HOME", "GROK_HOME", "CLAUDE_CONFIG_DIR", "HERMES_HOME"]) vi.stubEnv(key, undefined);
    vi.stubEnv("BREADCRUMBS_HOME", paths.root);
    vi.stubEnv("PATH", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  it.each([
    "uninstall codex", "uninstall --local --scope user", "install --roots --verify",
    "install --roots=", "uninstall -g codex --agent=claude", "state reset --state opted-out",
    "state list .", "state set .", "init . --project --force", "install --force",
    "uninstall --project foo", "mcp --json", "doctor -g hermes --local", "install-mcp --verify --verify"
  ])("rejects %s before touching a profile", async line => {
    expect(() => parseArgs(line.split(" "))).toThrow();
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("does not install a runtime when no hosts are available", async () => {
    const result = await installSelected({ interactive: false, all: true, commandRunner: async () => { throw Error("absent"); } });
    expect(result.results).toEqual([]);
    expect(await fs.readdir(home)).toEqual([]);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/no agents/i));
  });

  it.each(["index", "preferences"])("retries %s registration without rewriting any note", async failure => {
    const obstacle = failure === "index" ? path.join(home, ".awesome-progress-tracker") : projectStatePath({ homeDir: home });
    await fs.writeFile(obstacle, "unsupported");
    const options = { cwd: home, homeDir: home, projectName: "Project" };
    await expect(initProjectAndIndex(options)).rejects.toThrow(/registration.*retry/i);
    const dir = path.join(home, "project-progress");
    await fs.appendFile(path.join(dir, "Archive.md"), "work completed");
    const snapshot = async () => Promise.all((await fs.readdir(dir)).sort().map(f => fs.readFile(path.join(dir, f))));
    const before = await snapshot();
    await fs.unlink(obstacle);
    expect((await initProjectAndIndex(options)).createdFiles).toEqual([]);
    expect(await snapshot()).toEqual(before);
    expect((await readProjectIndex({ homeDir: home })).projects[0].project).toEqual("Project");
    expect((await readProjectTrackingState(home, { homeDir: home })).state).toBe("initialized");
    const markdown = await fs.readFile(path.join(dir, "Progress.md"), "utf8");
    expect(markdown).toContain("path: .\n");
    expect(markdown).not.toContain(home.replaceAll("\\", "/"));
  });

  it("preserves future versions of preferences", async () => {
    const file = projectStatePath({ homeDir: home });
    const original = JSON.stringify({ schemaVersion: 2, projects: { future: true } });
    await fs.writeFile(file, original);
    await expect(setProjectTrackingState(home, "opted-out", { homeDir: home })).rejects.toThrow(/unchanged/);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it("queries a single preference without sharing the whole list", async () => {
    await setProjectTrackingState("another", "initialized");
    await setProjectTrackingState(home, "opted-out");
    expect(await runCli(["state", "get", home, "--json"])).toBe(0);
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual(await readProjectTrackingState(home));
  });

  it.each([["codex", "CODEX_HOME"], ["grok", "GROK_HOME"]])("previews and uses only the selected %s profile", async (host, key) => {
    const profile = path.join(home, "separate");
    vi.stubEnv(key, profile);
    const original = path.join(home, "." + host);
    await fs.mkdir(original);
    await fs.writeFile(path.join(original, "AGENTS.md"), "saved");
    expect(await runCli(["install", "-g", host, "--dry-run"])).toBe(0);
    expect(vi.mocked(console.log).mock.calls.flat().join(" ")).toContain(path.join(profile, "config.toml"));
    expect(await fs.readdir(home)).toEqual(["." + host]);
    expect(await runCli(["install", "-g", host, "--verify"])).toBe(0);
    const markdown = await fs.readFile(path.join(profile, "AGENTS.md"), "utf8");
    expect(markdown.indexOf("state get . --json")).toBeGreaterThan(0);
    expect(markdown.indexOf("state get . --json")).toBeLessThan(markdown.indexOf("read the frontmatter"));
    expect(markdown).toContain("opted-out");
    expect(markdown).toContain("commit safeguards");
    expect(await runCli(["uninstall", "-g", host])).toBe(0);
    expect(await fs.readFile(path.join(original, "AGENTS.md"), "utf8")).toBe("saved");
  });

  it("recognizes the previous prompt-only bootstrap and upgrades it without changing unrelated instructions", async () => {
    await runCli(["install", "-g", "codex"]);
    const file = path.join(home, ".codex/AGENTS.md");
    const command = 'node "' + paths.launcher + '"';
    const current = await fs.readFile(file, "utf8");
    const previous = current.replace(/1\. .*\n2\. .*\n3\. .*ask the user before initializing:/,
      '1. Check whether `project-progress/Progress.md` exists in the current project.\n' +
      '2. If it exists, read the frontmatter and `Resume Snapshot` first, then load only the smallest extra sections needed.\n' +
      '3. If it does not exist, check `' + command + ' state get . --json` first. If opted out, continue without asking. If the command is unavailable, check `' + command + ' state list` for this project. Otherwise ask the user before initializing:');
    expect(previous).not.toEqual(current);
    await fs.writeFile(file, ("Keep my instructions.\n\n" + previous).replaceAll("\n", "\r\n"));
    expect((await runDoctor({ agent: "codex" })).ok).toBe(true);
    expect(await runCli(["install", "-g", "codex"])).toBe(0);
    expect(await fs.readFile(file, "utf8")).toEqual(("Keep my instructions.\n\n" + current).replaceAll("\n", "\r\n"));
  });

  it("rejects an unsupported separate Claude directory without touching default profiles", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, "custom"));
    await expect(runCli(["install", "-g", "claude"])).rejects.toThrow(/CLAUDE_CONFIG_DIR/);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("uses the nested Claude config with an explicit default profile and preserves the unselected home config", async () => {
    const profile = path.join(home, ".claude");
    const config = path.join(profile, ".claude.json");
    const inactive = path.join(home, ".claude.json");
    vi.stubEnv("CLAUDE_CONFIG_DIR", profile);
    await fs.mkdir(profile);
    await fs.writeFile(inactive, "do not read or edit");
    await fs.writeFile(config, '{"mcpServers":{"other":{"command":"keep"}}}');
    expect(await runCli(["install-mcp", "-g", "claude", "--dry-run"])).toBe(0);
    expect(console.log).toHaveBeenCalledWith(config);
    for (let pass = 0; pass < 2; pass++) {
      expect(await runCli(["install-mcp", "-g", "claude", "--verify"])).toBe(0);
    }
    expect(await readStatus({ agent: "claude" })).toMatchObject({ mcpConfigured: true, files: { mcpConfig: config } });
    expect((await runDoctor({ agent: "claude" })).ok).toBe(true);
    expect(await runCli(["uninstall", "-g", "claude"])).toBe(0);
    expect(JSON.parse(await fs.readFile(config, "utf8"))).toEqual({ mcpServers: { other: { command: "keep" } } });
    expect(await fs.readFile(inactive, "utf8")).toBe("do not read or edit");
  });

  it.each([false, true])("preserves shared Claude instructions across a profile switch from explicit=%s", async explicit => {
    const profile = path.join(home, ".claude");
    const instructions = path.join(profile, "CLAUDE.md");
    const first = path.join(explicit ? profile : home, ".claude.json");
    vi.stubEnv("CLAUDE_CONFIG_DIR", explicit ? profile : undefined);
    expect(await runCli(["install", "-g", "claude", "--verify"])).toBe(0);
    const saved = await fs.readFile(instructions);
    const config = await fs.readFile(first);
    const state = await readInstallState(paths.root);
    vi.stubEnv("CLAUDE_CONFIG_DIR", explicit ? undefined : profile);
    expect((await runDoctor({ agent: "claude" })).ok).toBe(false);
    expect(await runCli(["uninstall", "-g", "claude"])).toBe(0);
    expect(await readInstallState(paths.root)).toEqual(state);
    expect(await runCli(["install", "-g", "claude", "--verify"])).toBe(0);
    expect(await runCli(["uninstall", "-g", "claude"])).toBe(0);
    expect(await fs.readFile(instructions)).toEqual(saved);
    expect(await fs.readFile(first)).toEqual(config);
    expect(await readInstallState(paths.root)).toEqual(state);
    vi.stubEnv("CLAUDE_CONFIG_DIR", explicit ? profile : undefined);
    expect((await runDoctor({ agent: "claude" })).ok).toBe(true);
    expect(await runCli(["uninstall", "-g", "claude"])).toBe(0);
    expect(await fs.readFile(instructions, "utf8")).toBe("");
  });

  it.each([["disabled", false, []], ["missing", true, []], ["ambiguous", true, ["1", "2"]]] as const)(
    "distinguishes a %s Codex registration from a usable plugin", async (_, enabled, versions) => {
      const profile = path.join(home, ".codex");
      await fs.mkdir(profile);
      for (const version of versions) await fs.mkdir(path.join(profile, "plugins/cache/breadcrumbs/breadcrumbs", version), { recursive: true });
      await fs.writeFile(path.join(profile, "config.toml"), '[plugins."breadcrumbs@breadcrumbs"]\nenabled = ' + enabled);
      expect((await runDoctor({ agent: "codex" })).ok).toBe(false);
      expect(await runCli(["install", "-g", "codex"])).toBe(1);
      expect(await fs.readdir(home)).not.toContain(".breadcrumbs");
    }
  );

  it("validates the full managed config and infers enrolled MCP-only checks", async () => {
    await runCli(["install-mcp", "-g", "codex"]);
    expect((await runDoctor({ agent: "codex" })).ok).toBe(true);
    const state = projectStatePath({ homeDir: home });
    await fs.writeFile(state, "sentinel");
    const index = path.join(home, ".awesome-progress-tracker");
    await fs.writeFile(path.join(index, "projects.json"), "sentinel");
    const temp = vi.spyOn(fs, "mkdtemp");
    expect(await runCli(["doctor", "-g", "codex", "--probe", "--json"])).toBe(0);
    const checks = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]).checks;
    expect(checks).toContainEqual(expect.objectContaining({
      name: "mcp-connection", ok: true, message: expect.stringMatching(/handoff.*failing.*restart/i)
    }));
    expect(await fs.readFile(state, "utf8")).toEqual("sentinel");
    expect(await fs.readFile(path.join(index, "projects.json"), "utf8")).toEqual("sentinel");
    expect(await fs.readdir(index)).toEqual(["projects.json"]);
    expect(temp).toHaveBeenCalledOnce();
    await expect(fs.stat(await temp.mock.results[0].value)).rejects.toMatchObject({ code: "ENOENT" });
    const config = path.join(home, ".codex", "config.toml");
    await fs.writeFile(config, "# breadcrumbs:mcp:start\n");
    expect((await runDoctor({ agent: "codex", mcpOnly: true })).ok).toBe(false);
  });

  it("reports edited managed instructions and skill copies separately from the launcher", async () => {
    await runCli(["install", "-g", "codex"]);
    await fs.writeFile(path.join(home, ".codex/AGENTS.md"), "<!-- breadcrumbs:start -->\n");
    await fs.writeFile(path.join(home, ".codex/skills/breadcrumbs/SKILL.md"), "changed");
    const report = await runDoctor({ agent: "codex" });
    expect(report.checks.filter(check => !check.ok).map(check => check.name)).toEqual(["bootstrap", "skill"]);
  });

  it("distinguishes a Claude registration from an enabled and locally present runtime", async () => {
    const profile = path.join(home, ".claude");
    const plugins = path.join(profile, "plugins");
    const installPath = path.join(plugins, "cache/breadcrumbs");
    await fs.mkdir(installPath, { recursive: true });
    await fs.writeFile(path.join(plugins, "installed_plugins.json"), JSON.stringify({
      plugins: { "breadcrumbs@breadcrumbs": [{ scope: "user", installPath }] }
    }));
    expect((await runDoctor({ agent: "claude" })).ok).toBe(false);
    await fs.mkdir(path.join(installPath, "dist/src/mcp"), { recursive: true });
    await fs.writeFile(path.join(installPath, "dist/src/mcp/server.js"), "present");
    const toggle = async (enabled: boolean) => fs.writeFile(path.join(profile, "settings.json"),
      JSON.stringify({ enabledPlugins: { "breadcrumbs@breadcrumbs": enabled } }));
    await toggle(false);
    expect((await runDoctor({ agent: "claude" })).ok).toBe(false);
    await toggle(true);
    expect((await runDoctor({ agent: "claude" })).ok).toBe(true);
  });

  it("never removes an unidentified Hermes registration, including after switching profiles", async () => {
    vi.stubEnv("HERMES_HOME", path.join(home, "profile"));
    const profile = profileId("hermes", home);
    await writeInstallState(paths.root, { schema: 1, active: pkg.PACKAGE_VERSION, operationId: "test",
      integrations: [{ host: "hermes", profile, scope: "user", component: "mcp", owner: "host-registration" }] });
    const runner = vi.fn(async (_command: string, args: string[]) => ({
      stdout: args[0] === "skills" ? "NAME SOURCE\nbreadcrumbs hub" : "NAME TRANSPORT STATUS\nbreadcrumbs node other enabled", stderr: ""
    }));
    for (const selected of [profile, path.join(home, "other")]) {
      vi.stubEnv("HERMES_HOME", selected);
      await expect(uninstallAgent({ agent: "hermes", commandRunner: runner })).rejects.toThrow(/manual/i);
    }
    expect(runner.mock.calls.every(([, args]) => args[1] === "list")).toBe(true);
  });

  it("repairs a corrupt release from the external package only after preview, keeping the previous bytes", async () => {
    await ensureInstalled({ root: paths.root });
    const cli = path.join(paths.release(pkg.PACKAGE_VERSION), "dist/src/cli.js");
    await fs.writeFile(cli, "corrupt");
    const before = await readInstallState(paths.root);
    expect(await runCli(["repair", "--dry-run"])).toBe(0);
    expect(await fs.readFile(cli, "utf8")).toBe("corrupt");
    expect(await runCli(["repair"])).toBe(0);
    expect(await readInstallState(paths.root)).toEqual(before);
    await verifyRelease(paths.release(pkg.PACKAGE_VERSION), pkg.PACKAGE_VERSION);
    const [backup] = await fs.readdir(paths.backups);
    expect(await fs.readFile(path.join(paths.backups, backup, "dist/src/cli.js"), "utf8")).toBe("corrupt");
  }, 30000);

  it("restores the damaged runtime on a failed replacement and resumes safely", async () => {
    await ensureInstalled({ root: paths.root });
    const release = paths.release(pkg.PACKAGE_VERSION);
    await fs.unlink(path.join(release, "dist/src/cli.js"));
    const rename = fs.rename;
    let injected = false;
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (!injected && to === release && String(from).includes(".staging-")) {
        injected = true;
        throw new Error("interrupted");
      }
      return rename(from, to);
    });
    await expect(runCli(["repair"])).rejects.toThrow("interrupted");
    spy.mockRestore();
    expect(await fs.readFile(path.join(release, "package.json"), "utf8")).toContain(pkg.PACKAGE_VERSION);
    expect(await runCli(["repair"])).toBe(0);
    await verifyRelease(release, pkg.PACKAGE_VERSION);
  }, 30000);

  it.each(["node", process.execPath])("only removes a verified MCP-only Hermes registration using %s", async executable => {
    vi.stubEnv("HERMES_HOME", path.join(home, "profile"));
    const profile = profileId("hermes", home);
    await writeInstallState(paths.root, { schema: 1, active: pkg.PACKAGE_VERSION, operationId: "test",
      integrations: [{ host: "hermes", profile, scope: "user", component: "mcp", owner: "host-registration" }] });
    const runner = vi.fn(async (_command: string, args: string[]) => ({
      stdout: args[0] === "skills" ? "" : `│ breadcrumbs │ ${executable} ${paths.launcher} mcp │ all │ enabled │`, stderr: ""
    }));
    expect(await uninstallAgent({ agent: "hermes", commandRunner: runner })).toMatchObject({ changedFiles: ["Hermes MCP server: breadcrumbs"] });
    expect(runner.mock.calls.map(([, args]) => args[1])).toEqual(["list", "list", "remove"]);
  });

  it("reports the actual Hermes connection and the requested offline rehearsal independently", async () => {
    vi.stubEnv("HERMES_HOME", path.join(home, "hermes-profile"));
    let active = false;
    const commandRunner = vi.fn(async (_command: string, args: string[]) => {
      if (args[1] === "add") active = true;
      return { stdout: active && args[1] === "list" ? "NAME STATUS\nbreadcrumbs enabled\n" : "", stderr: "" };
    });
    const options = { agent: "hermes" as const, mcpOnly: true, commandRunner };
    const install = await installSelected({ ...options, interactive: false });
    expect(install.results).toMatchObject([{ ok: true }]);
    const rehearsal = await runDoctor({ ...options, probe: true });
    expect(rehearsal.ok).toBe(true);
    expect(rehearsal.checks).toContainEqual(expect.objectContaining({ name: "mcp-connection", ok: true }));
    expect(rehearsal.checks).toContainEqual(expect.objectContaining({
      name: "handoff-rehearsal", ok: true, message: expect.stringMatching(/handoff.*failing/i)
    }));
    vi.stubEnv("HERMES_HOME", path.join(home, "other-profile"));
    const missing = await runDoctor({ ...options, probe: true });
    expect(missing.ok).toBe(false);
    expect(missing.checks).toContainEqual(expect.objectContaining({ name: "handoff-rehearsal", ok: false }));
    expect((await runDoctor(options)).ok).toBe(true);
  });

  const skillName = "skills/breadcrumbs/SKILL.md";

  // Give each fixture a runnable CLI and different skill bytes. Exercise the
  // normal release copy and hash checks even when the checkout is a candidate.
  async function packageFixture(version: string) {
    const root = path.join(home, "package-" + version);
    const manifest = JSON.parse(await fs.readFile("package.json", "utf8"));
    const files = ["dist/src", "skills/breadcrumbs"];
    for (const name of files) await fs.cp(name, path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ ...manifest, version, files }));
    await fs.appendFile(path.join(root, skillName), "\nFixture " + version + "\n");
    return root;
  }

  async function usePackage(version: string) {
    const root = await packageFixture(version);
    vi.spyOn(pkg, "PACKAGE_ROOT", "get").mockReturnValue(root);
    vi.spyOn(pkg, "PACKAGE_VERSION", "get").mockReturnValue(version);
    return root;
  }

  const old = "0.11.0";
  const stable = "0.12.0";

  it("refuses a candidate update and leaves the active stable runtime intact", async () => {
    await ensureInstalled({ root: paths.root, version: old, packageRoot: await packageFixture(old) });
    const before = await fs.readFile(paths.state);
    await usePackage("0.12.0-rc.1");
    for (const args of [["update", "--check"], ["update", "--dry-run"], ["update"]]) {
      await expect(runCli(args)).rejects.toThrow(/stable package/);
    }
    expect(await fs.readFile(paths.state)).toEqual(before);
    expect(await fs.readdir(paths.versions)).toEqual([old]);
  });

  it("updates shared Claude instructions once and restores them if activation fails", async () => {
    await ensureInstalled({ root: paths.root, version: old, packageRoot: await packageFixture(old) });
    expect(await runCli(["install", "-g", "claude"])).toBe(0);
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
    expect(await runCli(["install", "-g", "claude"])).toBe(0);
    const file = path.join(home, ".claude/CLAUDE.md");
    const before = await fs.readFile(file);
    const state = await fs.readFile(paths.state);
    await usePackage(stable);
    const rename = fs.rename;
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === paths.state) throw Error("cannot activate");
      return rename(from, to);
    });
    await expect(runCli(["update"])).rejects.toThrow("cannot activate");
    spy.mockRestore();
    expect(await fs.readFile(file)).toEqual(before);
    expect(await fs.readFile(paths.state)).toEqual(state);
    expect(await runCli(["update"])).toBe(0);
    expect(await fs.readFile(file, "utf8")).toContain("state get . --json");
    expect(await runCli(["rollback"])).toBe(0);
    expect(await fs.readFile(file)).toEqual(before);
  });

  it("previews, activates and rolls back stable releases without replacing local edits", async () => {
    const previous = await packageFixture(old);
    await ensureInstalled({ root: paths.root, version: old, packageRoot: previous });
    expect(await runCli(["install", "-g", "codex"])).toBe(0);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/state list.*opt-outs/i));
    const installed = await readInstallState(paths.root);
    const source = await usePackage(stable);
    const instructions = path.join(home, ".codex/AGENTS.md");
    const originalBlock = await fs.readFile(instructions, "utf8");
    expect(originalBlock).not.toContain("state get");
    const oldText = "Preserve my instructions.\n\n" + originalBlock;
    await fs.writeFile(instructions, oldText);
    const copy = path.join(home, ".codex", skillName);
    const original = await fs.readFile(path.join(previous, skillName));
    const replacement = await fs.readFile(path.join(source, skillName));
    expect(original).not.toEqual(replacement);
    expect(await runCli(["update", "--dry-run"])).toBe(0);
    expect(await readInstallState(paths.root)).toEqual(installed);
    expect(await fs.readFile(instructions, "utf8")).toEqual(oldText);
    expect(await fs.readFile(copy)).toEqual(original);
    await fs.writeFile(copy, "user edits");
    await expect(runCli(["update"])).rejects.toThrow(/modified/i);
    expect(await readInstallState(paths.root)).toEqual(installed);
    expect(await fs.readFile(copy, "utf8")).toEqual("user edits");
    await fs.writeFile(copy, original);
    const edited = oldText.replace("At kickoff", "Personal edits at kickoff");
    await fs.writeFile(instructions, edited);
    await expect(runCli(["update"])).rejects.toThrow(/modified/i);
    expect(await fs.readFile(instructions, "utf8")).toEqual(edited);
    await fs.writeFile(instructions, oldText);
    expect(await runCli(["update"])).toBe(0);
    expect(await readInstallState(paths.root)).toMatchObject({ state: { active: stable, previous: old } });
    const newText = await fs.readFile(instructions, "utf8");
    expect(newText).toContain("Preserve my instructions.");
    expect(newText).toContain("state get . --json");
    expect(await fs.readFile(copy)).toEqual(replacement);
    expect((await runDoctor({ agent: "codex" })).ok).toBe(true);
    expect(await runCli(["rollback"])).toBe(0);
    expect(await readInstallState(paths.root)).toMatchObject({ state: { active: old, previous: stable } });
    expect(await fs.readFile(copy)).toEqual(original);
    expect(await fs.readFile(instructions, "utf8")).toEqual(oldText);
    expect((await runDoctor({ agent: "codex" })).ok).toBe(true);
  }, 30000);
});
