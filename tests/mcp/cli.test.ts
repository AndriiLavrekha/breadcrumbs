import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CommandRunner,
  helpText,
  initProject,
  initProjectAndIndex,
  installAgent,
  installSelected,
  listStateEntries,
  parseArgs,
  readStatus,
  resetProjectState,
  runCli,
  runDoctor,
  setProjectState,
  uninstallAgent
} from "../../src/cli.js";
import { homePaths, profileId, readInstallState, writeInstallState, type Integration } from "../../src/install-home.js";
import { ensureInstalled, SHIM_NAMES } from "../../src/install-release.js";
import * as pkg from "../../src/package.js";
import { sha256 } from "../../src/hash.js";
import { readProjectIndex } from "../../src/mcp/index.js";
import { projectStatePath, readProjectTrackingState, setProjectTrackingState } from "../../src/project-state.js";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

const launcher = homePaths(process.env.BREADCRUMBS_HOME!).launcher;

beforeEach(() => {
  const home = path.dirname(process.env.BREADCRUMBS_HOME!);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});
afterEach(() => vi.unstubAllEnvs());

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const pinned = `https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v${version}/andriilavrekha-breadcrumbs-${version}.tgz`;
const expectedSkillUrl =
  `https://raw.githubusercontent.com/AndriiLavrekha/breadcrumbs/v${
    (JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf-8")) as { version: string })
      .version
  }/skills/breadcrumbs/SKILL.md`;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: spawnMock };
});

function mockHermesLifecycle(options: { installed?: boolean; failAdd?: boolean } = {}): void {
  let mcpInstalled = options.installed ?? false;
  spawnMock.mockImplementation((_command: string, args: string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      stdin: PassThrough;
      kill: () => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => true;

    queueMicrotask(() => {
      let stdout = "";
      if (args[0] === "skills" && args[1] === "list") {
        stdout = options.installed ? "NAME SOURCE\nbreadcrumbs hub\n" : "No skills installed.\n";
      } else if (args[0] === "mcp" && args[1] === "list") {
        stdout = mcpInstalled ? "NAME STATUS\nbreadcrumbs enabled\n" : "No MCP servers configured.\n";
      } else if (args[0] === "mcp" && args[1] === "add") {
        mcpInstalled = true;
      } else if (args[0] === "mcp" && args[1] === "remove") {
        mcpInstalled = false;
      }
      child.stdout.end(stdout);
      child.stderr.end();
      child.emit("close", options.failAdd && args[1] === "add" ? 1 : 0, null);
    });

    return child;
  });
}

describe("guided install", () => {
  let homeDir: string;
  let paths: ReturnType<typeof homePaths>;
  const commandRunner = vi.fn<CommandRunner>();
  const output = () => vi.mocked(console.log).mock.calls.flat().join("\n");
  const integrations = async () => JSON.parse(await fs.readFile(paths.state, "utf8")).integrations;

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "guided install "));
    paths = homePaths(path.join(homeDir, ".breadcrumbs"));
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("USERPROFILE", homeDir);
    vi.stubEnv("BREADCRUMBS_HOME", paths.root);
    vi.stubEnv("PATH", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
    commandRunner.mockReset().mockRejectedValue(new Error("not installed"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    spawnMock.mockReset();
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it("only sets --all when requested and rejects conflicts", () => {
    expect(parseArgs(["install", "--all"]).all).toBe(true);
    expect(parseArgs(["install"])).not.toHaveProperty("all");
    for (const flags of [["-g", "codex"], ["--local"], ["--scope=project"]]) {
      expect(() => parseArgs(["install", "--all", ...flags])).toThrow(/--all/);
    }
  });

  it("defaults to Claude without prompting or probing other hosts and keeps state stable", async () => {
    const options = { interactive: false, homeDir, commandRunner };
    const { results } = await installSelected(options);
    expect(results).toMatchObject([{ host: "claude", ok: true }]);
    expect(await integrations()).toMatchObject(["bootstrap", "mcp"].map(component =>
      ({ host: "claude", component, owner: "managed-file" })));
    const before = (await fs.stat(paths.state)).mtimeMs;
    await installSelected({ ...options, agent: "claude" });
    expect((await fs.stat(paths.state)).mtimeMs).toBe(before);
    expect(commandRunner).not.toHaveBeenCalled();
  });

  it("enrolls the native Claude plugin even for explicit installs", async () => {
    const plugins = path.join(homeDir, ".claude", "plugins");
    await fs.mkdir(path.join(plugins, "dist/src/mcp"), { recursive: true });
    await fs.writeFile(path.join(plugins, "dist/src/mcp/server.js"), "present");
    await fs.writeFile(path.join(homeDir, ".claude/settings.json"), '{"enabledPlugins":{"breadcrumbs@breadcrumbs":true}}');
    await fs.writeFile(path.join(plugins, "installed_plugins.json"), JSON.stringify({
      plugins: { "breadcrumbs@breadcrumbs": [{ scope: "user", installPath: plugins }] }
    }));
    await installSelected({ homeDir, commandRunner, interactive: false, agent: "claude" });
    expect(await integrations()).toMatchObject([{ host: "claude", component: "plugin", owner: "native-plugin" }]);
    expect((await fs.readdir(path.dirname(plugins))).sort()).toEqual(["plugins", "settings.json"]);
    expect(await fs.readdir(homeDir)).not.toContain(".claude.json");
    expect(commandRunner).not.toHaveBeenCalled();
  });

  it("leaves a native Codex profile untouched during MCP-only installation", async () => {
    const profile = path.join(homeDir, ".codex");
    await fs.mkdir(profile);
    const runtime = path.join(profile, "plugins/cache/breadcrumbs/breadcrumbs", version, "dist/src/mcp");
    await fs.mkdir(runtime, { recursive: true });
    await fs.writeFile(path.join(runtime, "server.js"), "");
    const config = '[plugins."breadcrumbs@breadcrumbs"]\nenabled = true\n';
    await fs.writeFile(path.join(profile, "config.toml"), config);
    expect(await runCli(["install-mcp", "-g", "codex"])).toBe(0);
    expect(await integrations()).toMatchObject([{ host: "codex", component: "plugin", owner: "native-plugin" }]);
    expect(await fs.readFile(path.join(profile, "config.toml"), "utf8")).toBe(config);
    expect(await runCli(["install", "-g", "codex", "--verify"])).toBe(0);
    expect((await fs.readdir(profile)).sort()).toEqual(["config.toml", "plugins"]);
  });

  it("ends native coordination without deleting a duplicate managed copy", async () => {
    await runCli(["install", "-g", "codex"]);
    const runtime = path.join(homeDir, ".codex/plugins/cache/breadcrumbs/breadcrumbs", version, "dist/src/mcp");
    await fs.mkdir(runtime, { recursive: true });
    await fs.writeFile(path.join(runtime, "server.js"), "");
    const managed = await integrations();
    const config = path.join(homeDir, ".codex/config.toml");
    await fs.appendFile(config, '\n[plugins."breadcrumbs@breadcrumbs"]\nenabled = true\n');
    const before = await fs.readFile(config, "utf8");
    await runCli(["install", "-g", "codex"]);
    expect(await integrations()).toHaveLength(4);
    expect(await runCli(["uninstall", "-g", "codex"])).toBe(0);
    expect(await runCli(["uninstall", "-g", "codex"])).toBe(0);
    expect(await integrations()).toEqual(managed);
    expect(await fs.readFile(config, "utf8")).toBe(before);
  });

  it("omits install home information for project status", async () => {
    await runCli(["status", "--local"]);
    expect(output()).not.toContain("install_home:");
  });

  async function pick(keys: string) {
    const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: vi.fn() });
    const screen = new PassThrough();
    let text = "";
    screen.on("data", chunk => { text += chunk.toString(); });
    vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
    vi.spyOn(process, "stdout", "get").mockReturnValue(screen as unknown as typeof process.stdout);
    input.end(keys);
    const result = await installSelected({ homeDir, commandRunner, interactive: true });
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(input.listenerCount("keypress")).toBe(0);
    return { ...result, text };
  }

  it("accepts checked defaults on Enter and ignores number keys", async () => {
    await fs.mkdir(path.join(homeDir, ".claude"));
    const { results, text } = await pick("2\r");
    expect(results).toMatchObject([{ host: "claude", ok: true }]);
    expect(text).toContain("Breadcrumbs setup");
    expect(text).toContain("Space");
    expect(text).not.toContain("1. [");
  });

  it("redraws toggles immediately, skips disabled rows and installs only checked hosts", async () => {
    await fs.mkdir(path.join(homeDir, ".claude"));
    commandRunner.mockResolvedValue({ stdout: "breadcrumbs enabled", stderr: "" });
    const { results, text } = await pick(" \x1b[A\x1b[B\x1b[B \r");
    expect(text).toContain("> [x] Claude Code");
    expect(text).toContain("> [ ] Claude Code");
    expect(text).toContain("> [x] Codex");
    expect(text).toContain("[-] Hermes");
    expect(text).not.toContain("> [-]");
    expect(results).toMatchObject([{ host: "codex", ok: true }]);
    expect(await fs.readdir(homeDir)).not.toContain(".claude.json");
  });

  it("confirms multiple agents with Space and Enter", async () => {
    const { results } = await pick(" \x1b[B \r");
    expect(results.map(result => result.host)).toEqual(["claude", "codex"]);
  });

  it.each(["q", "\x1b", "\x03", "\x04", "\r", "", " \x1b[B q"])("writes nothing on cancellation or empty selection %j", async keys => {
    expect((await pick(keys)).results).toEqual([]);
    expect(output()).toContain("No changes made.");
    expect(await fs.readdir(homeDir)).toEqual([]);
  });

  it.each(["agy", "grok"] as const)("installs, verifies and removes only managed %s files", async agent => {
    const agy = agent === "agy";
    const profile = path.join(homeDir, agy ? ".gemini/antigravity-cli" : ".grok");
    const config = agy ? path.join(homeDir, ".gemini/config/mcp_config.json") : path.join(profile, "config.toml");
    const skill = path.join(profile, "skills/breadcrumbs/SKILL.md");
    const other = agy ? '{"mcpServers":{"other":{"command":"keep"}}}' : '[other]\nname = "keep"\n';
    await fs.mkdir(path.dirname(config), { recursive: true });
    await fs.writeFile(config, other);
    const roots = "C:/Jane Doe/project";
    expect(parseArgs(["install", "--agent=" + agent]).agent).toBe(agent);
    expect(() => parseArgs(["install", "-g", agent, "--local"])).toThrow(/user scope/);
    expect(await runCli(["install", "-g", agent, "--roots", roots, "--verify"])).toBe(0);
    const content = await fs.readFile(config, "utf8");
    expect(content).toContain(JSON.stringify(paths.launcher));
    expect(content).toContain(roots);
    expect(content).toContain("keep");
    if (agy) {
      expect(JSON.parse(content).mcpServers.breadcrumbs).toEqual({
        command: "node", args: [paths.launcher, "mcp"], env: { PROJECT_PROGRESS_ROOTS: roots }
      });
      expect((await fs.readdir(path.join(homeDir, ".gemini"))).sort()).toEqual(["antigravity-cli", "config"]);
    } else {
      expect(content).toContain("[mcp_servers.breadcrumbs]");
      expect(await fs.readFile(path.join(profile, "AGENTS.md"), "utf8")).toContain("Grok Build");
    }
    const installed = await fs.readFile(skill, "utf8");
    expect(await readStatus({ agent, homeDir })).toMatchObject({ skillInstalled: true, mcpConfigured: true });
    const enrolled = await readInstallState(paths.root);
    expect(enrolled.kind === "ok" && enrolled.state.integrations).toContainEqual({
      host: agent, profile: profile.replaceAll("\\", "/"), component: "skill", scope: "user", owner: "managed-file",
      digest: sha256(installed)
    });
    const state = await fs.readFile(paths.state, "utf8");
    expect(await runCli(["install", "-g", agent])).toBe(0);
    expect(await fs.readFile(paths.state, "utf8")).toBe(state);
    expect(await fs.readFile(config, "utf8")).toBe(content);
    expect(await runCli(["uninstall", "-g", agent])).toBe(0);
    expect(await fs.readFile(config, "utf8")).toContain("keep");
    expect(await fs.readFile(config, "utf8")).not.toContain("breadcrumbs");
    await expect(fs.stat(skill)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readInstallState(paths.root)).toMatchObject({ state: { integrations: [] } });
    expect(await runCli(["install-mcp", "-g", agent, "--verify"])).toBe(0);
    expect(await readStatus({ agent, homeDir })).toMatchObject({ skillInstalled: false, mcpConfigured: true });
    const edited = (await fs.readFile(config, "utf8")).replace('"node"', '"custom"');
    await fs.writeFile(config, edited);
    expect(await runCli(["install", "-g", agent])).toBe(1);
    await expect(runCli(["uninstall", "-g", agent])).rejects.toThrow(/modified/);
    expect(await fs.readFile(config, "utf8")).toBe(edited);
    await expect(fs.stat(skill)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("protects an unmarked Grok registration written with dotted TOML keys", async () => {
    const profile = path.join(homeDir, ".grok");
    await fs.mkdir(profile);
    const config = path.join(profile, "config.toml");
    const previous = 'mcp_servers."breadcrumbs".command = "custom"\n';
    await fs.writeFile(config, previous);
    expect(await runCli(["install", "-g", "grok"])).toBe(1);
    expect(await fs.readFile(config, "utf8")).toBe(previous);
    expect(await fs.readdir(profile)).toEqual(["config.toml"]);
  });

  it("selects Gemini (agy) and Grok Build together without a Gemini CLI row", async () => {
    const { results, text } = await pick("\x1b[B\x1b[B \x1b[B \r");
    expect(text).toContain("Gemini (agy)");
    expect(text).toContain("Grok Build");
    expect(text).not.toContain("Gemini CLI");
    expect(results).toEqual([expect.objectContaining({ host: "agy", ok: true }), expect.objectContaining({ host: "grok", ok: true })]);
  });

  it("fails an unavailable target and reports skipped probes with --all", async () => {
    await fs.writeFile(path.join(homeDir, ".claude.json"), "{");
    await fs.mkdir(path.join(homeDir, ".codex"));
    const stdin = Object.create(process.stdin, { isTTY: { value: false } });
    vi.spyOn(process, "stdin", "get").mockReturnValue(stdin);
    expect(await runCli(["install"])).toBe(1);
    expect(await fs.readdir(homeDir)).not.toContain(".breadcrumbs");
    vi.mocked(console.log).mockClear();
    const { results } = await installSelected({ homeDir, commandRunner, interactive: false, all: true });
    expect(results).toMatchObject([{ host: "codex", ok: true }]);
    expect(output()).toContain("Invalid JSON");
  });

  it("continues after Hermes add fails and returns a failing exit code", async () => {
    await fs.mkdir(path.join(homeDir, ".claude"));
    commandRunner.mockImplementation(async (_, args) => {
      if (args.slice(0, 2).join(" ") === "mcp add") throw new Error("add failed");
      return { stdout: "", stderr: "" };
    });
    const { results } = await installSelected({ homeDir, commandRunner, all: true, interactive: false });
    expect(results).toMatchObject([{ host: "claude", ok: true }, { host: "hermes", ok: false }]);
    mockHermesLifecycle({ failAdd: true });
    expect(await runCli(["install", "--all", "--verify"])).toBe(1);
    expect(output()).toContain("doctor_ok: true");
    expect((await integrations()).map((entry: Integration) => entry.host)).toEqual(["claude", "claude"]);
  });

  it("names collisions and shows PATH guidance only when needed", async () => {
    for (const name of SHIM_NAMES) await fs.writeFile(path.join(homeDir, name), "other");
    vi.stubEnv("PATH", homeDir);
    expect(await runCli(["install-mcp", "-g", "claude"])).toBe(0);
    expect(await integrations()).toMatchObject([{ component: "mcp" }]);
    for (const name of SHIM_NAMES) {
      expect(output()).toContain(path.join(homeDir, name));
      expect(await fs.readFile(path.join(homeDir, name), "utf8")).toBe("other");
    }
    expect(output()).toContain("left unchanged");
    expect(output()).toContain(process.platform === "win32"
      ? `[Environment]::SetEnvironmentVariable("Path", "${paths.bin};" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")`
      : `export PATH="${paths.bin}:$PATH"`);
    vi.stubEnv("PATH", process.platform === "win32" ? paths.bin.toUpperCase() : paths.bin);
    vi.mocked(console.log).mockClear();
    await runCli(["install", "-g", "claude"]);
    expect(output()).not.toMatch(/PATH|SetEnvironmentVariable|left unchanged/);
  });

  it.each(["none", "foreign", "installed"])("skips npx shims before checking PATH for %s shims", async next => {
    const bin = path.join(homeDir, "node_modules", ".bin");
    await fs.mkdir(bin, { recursive: true });
    for (const name of SHIM_NAMES) {
      await fs.writeFile(path.join(bin, name), "npx");
      if (next === "foreign") await fs.writeFile(path.join(homeDir, name), "other");
    }
    const dirs = [bin];
    if (next !== "none") dirs.push(next === "foreign" ? homeDir : paths.bin);
    vi.stubEnv("PATH", dirs.map(dir => process.platform === "win32" ? `"${dir}"` : dir).join(path.delimiter));
    await ensureInstalled({ root: paths.root });
    const scoped = path.join(homeDir, "node_modules/@scope/breadcrumbs");
    await fs.mkdir(path.join(scoped, "dist/src"), { recursive: true });
    await fs.copyFile(paths.launcher, path.join(scoped, "dist/src/launcher.js"));
    vi.spyOn(pkg, "PACKAGE_ROOT", "get").mockReturnValue(scoped);
    await installSelected({ homeDir, commandRunner, interactive: false });
    expect(output()).not.toContain(bin);
    if (next === "foreign") {
      for (const name of SHIM_NAMES) expect(output()).toContain(path.join(homeDir, name) + " was left unchanged.");
    } else {
      expect(output()).not.toContain("left unchanged");
    }
    if (next === "installed") expect(output()).not.toMatch(/PATH|SetEnvironmentVariable/);
    else expect(output()).toMatch(/PATH|SetEnvironmentVariable/);
  });

  it("copies and hashes the active skill, reports enrollments and removes only Codex", async () => {
    const active = "1.2.3";
    const packageRoot = path.join(homeDir, "other-release");
    const skill = path.join("skills", "breadcrumbs", "SKILL.md");
    await fs.mkdir(path.join(packageRoot, "dist/src"), { recursive: true });
    for (const file of ["cli.js", "launcher.js"]) {
      await fs.copyFile(path.join("dist/src", file), path.join(packageRoot, "dist/src", file));
    }
    await fs.mkdir(path.join(packageRoot, path.dirname(skill)), { recursive: true });
    await fs.writeFile(path.join(packageRoot, skill), "active skill");
    await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({
      name: "@andriilavrekha/breadcrumbs", version: active, files: ["dist/src", "skills"]
    }));
    await ensureInstalled({ root: paths.root, packageRoot, version: active });
    await installSelected({ homeDir, commandRunner, agent: "codex", interactive: false });
    expect(output()).toContain(`Breadcrumbs ${active} is already installed; integrations use it.`);
    expect(await fs.readFile(path.join(homeDir, ".codex", skill), "utf8")).toBe("active skill");
    expect(await integrations()).toContainEqual(expect.objectContaining({ component: "skill", digest: sha256("active skill") }));
    await runCli(["status", "-g", "codex"]);
    expect(output()).toContain("install_home: " + paths.root);
    expect(output()).toContain("active_version: " + active);
    for (const component of ["bootstrap", "skill", "mcp"]) expect(output()).toContain("enrolled: codex " + component + " managed-file");
    await runCli(["install-mcp", "-g", "claude"]);
    expect(await runCli(["uninstall", "-g", "codex"])).toBe(0);
    expect(await integrations()).toMatchObject([{ host: "claude" }]);
    expect(await fs.readdir(paths.root)).toEqual(expect.arrayContaining(["bin", "versions"]));
  });

  it("checks launcher and release integrity only for user scope and preserves unreadable state", async () => {
    await runCli(["status"]);
    expect(output()).toContain("active_version: none");
    const check = async () => (await runDoctor({ homeDir, commandRunner })).checks[0];
    expect(await check()).toEqual({ name: "launcher", ok: false, message: "Breadcrumbs home is not installed" });
    const project = await runDoctor({ homeDir, commandRunner, scope: "project" });
    expect(project.checks[0].name).toBe("npx");
    expect(project.checks.some(c => c.name === "launcher")).toBe(false);
    await runCli(["install", "-g", "codex"]);
    expect(await check()).toMatchObject({ name: "launcher", ok: true });
    await fs.appendFile(path.join(paths.release(version), "package.json"), " ");
    expect(await check()).toMatchObject({ name: "launcher", ok: false });
    await fs.writeFile(paths.state, "{");
    expect(await check()).toMatchObject({ name: "launcher", ok: false });
    await runCli(["uninstall", "-g", "codex"]);
    expect(await fs.readFile(paths.state, "utf8")).toBe("{");
    expect(output()).toContain("left unchanged");
  });
});

describe("provider install contract", () => {
  it("removes both Hermes components if listing fails after the MCP add succeeded", async () => {
    let added = false;
    const calls: string[] = [];
    const commandRunner = async (_command: string, args: string[]) => {
      const action = args.slice(0, 2).join(" ");
      calls.push(action);
      if (action === "mcp add") added = true;
      if (action === "mcp list" && added) throw new Error("list failed");
      return { stdout: "", stderr: "" };
    };
    await expect(installAgent({ agent: "hermes", commandRunner })).rejects.toThrow("list failed");
    expect(calls.slice(-2)).toEqual(["mcp remove", "skills uninstall"]);
  });

  it("refuses an unmarked Codex MCP server with a conflicting name", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-toml-"));
    const file = path.join(homeDir, ".codex", "config.toml");
    await fs.mkdir(path.dirname(file));
    const original = '[mcp_servers."breadcrumbs"]\ncommand = "personal"\n';
    await fs.writeFile(file, original);
    await expect(installAgent({ homeDir, agent: "codex" })).rejects.toThrow(/conflicting/);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it("protects a manually created legacy JSON entry without a matching bootstrap", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-legacy-"));
    const file = path.join(homeDir, ".claude.json");
    const original = JSON.stringify({ mcpServers: { "awesome-progress-tracker": { command: "personal" } } });
    await fs.writeFile(file, original);
    await expect(installAgent({ homeDir })).rejects.toThrow(/modified/);
    await expect(uninstallAgent({ homeDir })).rejects.toThrow(/modified/);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it("refuses to write through a directory at a managed target", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-directory-"));
    await fs.mkdir(path.join(homeDir, ".claude.json"));
    await expect(installAgent({ homeDir })).rejects.toThrow(/regular file/);
    await expect(fs.stat(path.join(homeDir, ".claude", "CLAUDE.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["claude", "codex", "hermes"] as const)("installs, verifies and removes only managed %s components", async (agent) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-contract-"));
    vi.stubEnv("HERMES_HOME", path.join(homeDir, "hermes"));
    let skill = false;
    let mcp = false;
    const commandRunner = async (_command: string, [component, action]: string[]) => {
      if (component === "skills" && action === "install") skill = true;
      if (component === "skills" && action === "uninstall") skill = false;
      if (component === "mcp" && action === "add") mcp = true;
      if (component === "mcp" && action === "remove") mcp = false;
      const present = component === "skills" ? skill : mcp;
      return { stdout: present ? (component === "mcp" ? `│ breadcrumbs │ node ${launcher} mcp │ all │ enabled │` : "breadcrumbs enabled") : "", stderr: "" };
    };
    const options = { agent, homeDir, cwd: homeDir, commandRunner };
    if (agent === "hermes") {
      await installSelected({ ...options, interactive: false });
      const file = path.join(homeDir, "hermes/skills/breadcrumbs/SKILL.md");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.copyFile("skills/breadcrumbs/SKILL.md", file);
    } else await installAgent(options);
    expect((await readStatus(options)).mcpConfigured).toBe(true);
    expect((await runDoctor(options)).ok).toBe(true);
    await uninstallAgent(options);
    expect((await readStatus(options)).mcpConfigured).toBe(false);
    expect((await uninstallAgent(options)).changedFiles).toEqual([]);
  });

  it.each(["claude", "codex"] as const)("preflights all %s targets before installing", async (agent) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-invalid-"));
    const profile = path.join(homeDir, "." + agent);
    await fs.mkdir(profile);
    const config = agent === "codex" ? path.join(profile, "config.toml") : path.join(homeDir, ".claude.json");
    const original = agent === "codex" ? '# breadcrumbs:mcp:start\nI am editing this' : '{"mcpServers":[]}';
    await fs.writeFile(config, original);
    await expect(installAgent({ agent, homeDir })).rejects.toThrow();
    expect(await fs.readdir(profile)).toEqual(agent === "codex" ? ["config.toml"] : []);
    expect(await fs.readFile(config, "utf8")).toBe(original);
  });

  it.each(["AGENTS.md", "SKILL.md", "config.toml"])("rolls back a previous-release upgrade when %s fails", async (failure) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-rollback-"));
    const profile = path.join(homeDir, ".codex");
    const memory = path.join(profile, "AGENTS.md");
    const config = path.join(profile, "config.toml");
    const skill = path.join(profile, "skills/breadcrumbs/SKILL.md");
    const old = [
      '# my own settings', '# breadcrumbs:mcp:start', '[mcp_servers.breadcrumbs]', 'command = "npx"',
      'args = ["-y", "github:AndriiLavrekha/breadcrumbs", "mcp"]', 'startup_timeout_sec = 20', '',
      '[mcp_servers.breadcrumbs.env]', 'PROJECT_PROGRESS_ROOTS = "C:/old"', 'npm_config_allow_git = "all"',
      '# breadcrumbs:mcp:end', ''
    ].join("\r\n");
    await fs.mkdir(profile);
    await fs.writeFile(memory, "My own notes.  \r\n");
    await fs.writeFile(config, old);
    const operation = failure === "SKILL.md" ? "link" : "rename";
    const publish = fs[operation];
    const spy = vi.spyOn(fs, operation).mockImplementation(async (from, to) => {
      if (path.basename(String(to)) === failure) throw new Error("injected failure");
      await publish(from, to);
    });
    const options = { homeDir, agent: "codex" as const, roots: "C:/new" };
    try {
      await expect(installAgent(options)).rejects.toThrow("injected failure");
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(memory, "utf8")).toBe("My own notes.  \r\n");
    expect(await fs.readFile(config, "utf8")).toBe(old);
    await expect(fs.stat(skill)).rejects.toMatchObject({ code: "ENOENT" });
    await installAgent(options);
    const upgraded = old.replace('command = "npx"', 'command = "node"')
      .replace('"-y", "github:AndriiLavrekha/breadcrumbs"', () => JSON.stringify(launcher))
      .replace('npm_config_allow_git = "all"\r\n', "");
    expect(await fs.readFile(config, "utf8")).toBe(upgraded.replace("C:/old", "C:/new"));
    await installAgent({ ...options, roots: "C:/old" });
    expect(await fs.readFile(config, "utf8")).toBe(upgraded);
  });

  it("reports incomplete rollback and preserves intervening user edits", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-edited-"));
    const memory = path.join(homeDir, ".claude", "CLAUDE.md");
    const link = fs.link;
    const spy = vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
      if (String(to).endsWith(".claude.json")) {
        await fs.writeFile(memory, "manual edit");
        throw new Error("config failed");
      }
      await link(from, to);
    });
    try {
      await expect(installAgent({ homeDir })).rejects.toThrow(/config failed[\s\S]*Rollback failed[\s\S]*CLAUDE.md/);
      expect(await fs.readFile(memory, "utf8")).toBe("manual edit");
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["bootstrap", "skill", "mcpConfig"])("protects modified Codex %s on reinstall and removal", async (file) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-edited-"));
    const options = { homeDir, agent: "codex" as const };
    await installAgent(options);
    const { files } = await readStatus(options);
    const content = (await fs.readFile(files[file], "utf8")).replace(/## Breadcrumbs|command = "node"|name: breadcrumbs/, "manual edit");
    await fs.writeFile(files[file], content);
    await expect(installAgent(options)).rejects.toThrow(/modified/);
    await expect(uninstallAgent(options)).rejects.toThrow(/modified/);
    expect(await fs.readFile(files[file], "utf8")).toBe(content);
    expect(await fs.readFile(files.bootstrap, "utf8")).toContain("<!-- breadcrumbs:start -->");
  });

  for (const spec of ["github:AndriiLavrekha/breadcrumbs", "https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.9.0-rc.1/andriilavrekha-breadcrumbs-0.9.0-rc.1.tgz"]) {
    it.each(["claude", "codex"] as const)(`upgrades %s managed instructions and MCP settings from ${spec}`, async (agent) => {
      const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-pin-"));
      const options = { homeDir, agent, roots: "C:/sample" };
      await installAgent(options);
      const { files } = await readStatus(options);
      const memory = await fs.readFile(files.bootstrap, "utf8");
      const config = await fs.readFile(files.mcpConfig, "utf8");
      expect(memory).toContain(`node "${launcher}"`);
      expect(config).toContain(JSON.stringify(launcher));
      await fs.writeFile(files.bootstrap, memory.replaceAll(`node "${launcher}"`, `npx --package=${spec} breadcrumbs`));
      const git = spec.startsWith("github:");
      if (agent === "claude") {
        const env = { PROJECT_PROGRESS_ROOTS: options.roots, ...(git && { npm_config_allow_git: "all" }) };
        const breadcrumbs = { type: "stdio", command: "npx", args: ["-y", spec, "mcp"], env };
        await fs.writeFile(files.mcpConfig, JSON.stringify({ mcpServers: { breadcrumbs } }));
      } else {
        const old = config.replace('command = "node"', 'command = "npx"')
          .replace(JSON.stringify(launcher), `"-y", "${spec}"`)
          .replace("# breadcrumbs:mcp:end", git ? 'npm_config_allow_git = "all"\n# breadcrumbs:mcp:end' : "# breadcrumbs:mcp:end");
        await fs.writeFile(files.mcpConfig, old);
      }
      await installAgent(options);
      expect(await fs.readFile(files.bootstrap, "utf8")).toBe(memory);
      expect(await fs.readFile(files.mcpConfig, "utf8")).toBe(config);
    });
  }

  it("preserves user-created server entries with a conflicting name", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-collision-"));
    const file = path.join(homeDir, ".claude.json");
    const original = JSON.stringify({ mcpServers: { breadcrumbs: { command: "personal" } } });
    await fs.writeFile(file, original);
    await expect(installAgent({ homeDir })).rejects.toThrow(/modified/);
    await expect(uninstallAgent({ homeDir })).rejects.toThrow(/modified/);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });
});

describe("npm CLI", () => {
  it("returns a failing process exit code for a failed JSON doctor report", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-doctor-"));
    const result = spawnSync(process.execPath, ["dist/src/cli.js", "doctor", "--json"], {
      env: { ...process.env, HOME: home, USERPROFILE: home, AWESOME_PROGRESS_TRACKER_HOME: home },
      encoding: "utf-8"
    });
    expect(JSON.parse(result.stdout).ok).toBe(false);
    expect(result.status).toBe(1);
  });

  it("verifies the project-local MCP install without requiring user bootstrap files", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-local-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "npm_execpath"));
    const result = spawnSync(process.execPath, [path.resolve("dist/src/cli.js"), "install-mcp", "--local", "--verify"], {
      cwd,
      env: { ...env, HOME: cwd, USERPROFILE: cwd, AWESOME_PROGRESS_TRACKER_HOME: cwd },
      encoding: "utf-8"
    });
    expect(result.stdout).toContain("doctor_ok: true");
    expect(result.status).toBe(0);
  });

  it("keeps literal project names and paths when filling templates", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-$&-2026-06-26-"));
    const projectName = "Budget $& 2026-06-26";
    const result = await initProject({ cwd, projectName, today: "2026-12-12" });
    const text = await fs.readFile(path.join(result.targetProgressDir, "Progress.md"), "utf-8");
    expect(text).toContain(`project: ${projectName}\n`);
    expect(text).toContain("path: .\n");
  });

  it("only creates each missing template once during concurrent initialization", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-init-"));
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => initProject({ cwd })));
    const created = results.flatMap((result) => result.status === "fulfilled" ? result.value.createdFiles : []);
    expect(created).toHaveLength(6);
    expect(new Set(created).size).toBe(6);
  });

  it.each([["install", 1], ["install-mcp", 0]] as const)("returns the verified %s result with only Hermes MCP available", async (command, code) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-hermes-"));
    vi.stubEnv("AWESOME_PROGRESS_TRACKER_HOME", home);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mockHermesLifecycle();
    try {
      expect(await runCli([command, "-g", "hermes", "--verify"])).toBe(code);
      expect(log).toHaveBeenCalledWith(`doctor_ok: ${code === 0}`);
      if (command === "install-mcp") {
        expect(spawnMock.mock.calls.some(([, args]) => args[0] === "skills")).toBe(false);
      }
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
      spawnMock.mockReset();
    }
  });

  it.each(["   ", "one\ntwo"])("rejects invalid project names before writing templates", async (projectName) => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-invalid-"));
    await expect(initProject({ cwd, projectName })).rejects.toThrow(/project name/i);
    expect(await fs.readdir(cwd)).toEqual([]);
  });

  it("keeps literal roots on repeated Codex installs", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-codex-"));
    const options = { agent: "codex" as const, homeDir, roots: "C:/repo/$&", mcpOnly: true };
    const [config] = (await installAgent(options)).writtenFiles;
    const first = await fs.readFile(config, "utf-8");
    await installAgent(options);
    expect(await fs.readFile(config, "utf-8")).toBe(first);
  });

  it("does not discard an invalid existing MCP server list", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-claude-"));
    const file = path.join(homeDir, ".claude.json");
    const original = JSON.stringify({ mcpServers: ["existing"] });
    await fs.writeFile(file, original);
    await expect(installAgent({ homeDir, mcpOnly: true })).rejects.toThrow(/mcpServers/);
    expect(await fs.readFile(file, "utf-8")).toBe(original);
  });

  it("uses Breadcrumbs in help while documenting the legacy aliases", () => {
    expect(helpText()).toContain("Breadcrumbs");
    expect(helpText()).toContain("breadcrumbs init");
    expect(helpText()).toContain("awesome-progress-tracker");
    expect(helpText()).toContain("project-progress");
  });

  it("preserves legacy Hermes identities for explicit manual removal", async () => {
    const calls: string[][] = [];
    const runner = async (_command: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "skills" && args[1] === "list") return { stdout: "NAME SOURCE\nproject-progress hub\n", stderr: "" };
      if (args[0] === "mcp" && args[1] === "list") return { stdout: "NAME STATUS\nawesome-progress-tracker enabled\n", stderr: "" };
      if (args[0] === "--version" || args[1] === "test") return { stdout: "ok", stderr: "" };
      if (args[1] === "remove" || args[1] === "uninstall") return { stdout: "removed", stderr: "" };
      throw new Error("Unexpected mutation before legacy removal");
    };
    await expect(installAgent({ agent: "hermes", commandRunner: runner })).rejects.toThrow(/manual/);
    expect(calls).toHaveLength(2);
    expect(await readStatus({ agent: "hermes", commandRunner: runner })).toMatchObject({
      skillInstalled: true,
      mcpConfigured: true,
      files: { skill: "Hermes skill: project-progress", mcpConfig: "Hermes MCP server: awesome-progress-tracker" }
    });
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-legacy-doctor-"));
    expect((await runDoctor({ agent: "hermes", homeDir: home, commandRunner: runner })).ok).toBe(true);
    expect(calls).toContainEqual(["mcp", "test", "awesome-progress-tracker"]);
    calls.length = 0;
    await expect(uninstallAgent({ agent: "hermes", commandRunner: runner })).rejects.toThrow(/manual/);
    expect(calls.slice(2)).toEqual([]);
  });

  it.each(["claude", "codex"] as const)("refuses a legacy %s installation and preserves all files for manual migration", async (agent) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-upgrade-"));
    const project = path.join(home, "project");
    const progressPath = path.join(project, "project-progress", "Progress.md");
    const memory = path.join(home, agent === "claude" ? ".claude" : ".codex", agent === "claude" ? "CLAUDE.md" : "AGENTS.md");
    const start = "<!-- awesome-progress-tracker:start -->";
    const end = "<!-- awesome-progress-tracker:end -->";
    const userText = "Keep my own instructions.";
    await fs.mkdir(path.dirname(memory), { recursive: true });
    await fs.writeFile(memory, `${userText}\n\n${start}\n## Awesome Progress Tracker\nLegacy instructions.\n${end}\n`);
    await fs.mkdir(path.dirname(progressPath), { recursive: true });
    await fs.writeFile(progressPath, "Existing project progress, do not overwrite.\n");
    await setProjectTrackingState(project, "opted-out", { homeDir: home });
    const configPath = agent === "claude" ? path.join(home, ".claude.json") : path.join(home, ".codex", "config.toml");
    const files = [memory, configPath, progressPath, projectStatePath({ homeDir: home })];
    if (agent === "claude") {
      await fs.writeFile(configPath, JSON.stringify({ mcpServers: {
        unrelated: { command: "keep-me" },
        "awesome-progress-tracker": { command: "old-command" }
      } }));
    } else {
      await fs.writeFile(configPath, '[mcp_servers.unrelated]\ncommand = "keep-me"\n\n# awesome-progress-tracker:mcp:start\n[mcp_servers.awesome-progress-tracker]\ncommand = "old-command"\n# awesome-progress-tracker:mcp:end\n');
      const skill = path.join(home, ".codex", "skills", "awesome-progress-tracker", "SKILL.md");
      await fs.mkdir(path.dirname(skill), { recursive: true });
      await fs.writeFile(skill, "name: project-progress\nLegacy skill.\n");
      files.push(skill);
    }
    if (agent === "codex") {
      expect(await readStatus({ agent, homeDir: home, cwd: project })).toMatchObject({ skillInstalled: true });
    }
    const snapshot = () => Promise.all(files.map((file) => fs.readFile(file)));
    const original = await snapshot();
    const options = { agent, homeDir: home, cwd: project };
    for (const change of [installAgent, uninstallAgent]) {
      await expect(change(options)).rejects.toThrow(/modified.*awesome-progress-tracker.*manual/i);
      expect(await snapshot()).toEqual(original);
      expect((await readProjectTrackingState(project, { homeDir: home })).state).toBe("opted-out");
      await expect(fs.stat(path.join(home, ".codex", "skills", "breadcrumbs", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
    }
    await fs.rm(home, { recursive: true, force: true });
  });

  it("exposes package binaries for npm and npx", async () => {
    const packageJson = JSON.parse(await fs.readFile(path.join(process.cwd(), "package.json"), "utf-8"));

    expect(packageJson.private).toBe(false);
    expect(packageJson.name).toBe("@andriilavrekha/breadcrumbs");
    expect(packageJson.bin).toEqual({
      breadcrumbs: "dist/src/cli.js",
      "awesome-progress-tracker": "dist/src/cli.js",
      "project-progress": "dist/src/cli.js"
    });
    expect(packageJson.files).toContain("templates/project-progress");
    expect(packageJson.files).toContain(".codex-plugin");
    expect(packageJson.files).toContain(".agents/plugins");
    expect(packageJson.files).toContain(".mcp.codex.json");
    expect(packageJson.files).toContain("TESTING.md");
    expect(packageJson.scripts.prepare).toBe("npm run build");
    expect(packageJson.scripts.prepack).toBe("npm run build");
  });

  it("parses init options", () => {
    expect(parseArgs(["init", "C:/repo", "--project", "Demo", "--force"])).toEqual({
      command: "init",
      targetDir: "C:/repo",
      projectName: "Demo",
      verify: false,
      force: true
    });
  });

  it("parses install agent selection with claude default", () => {
    expect(parseArgs(["install"])).toEqual({
      command: "install",
      verify: false,
      force: false
    });
    expect(parseArgs(["install", "-g", "claude"]).agent).toBe("claude");
    expect(parseArgs(["install", "-g", "codex"]).agent).toBe("codex");
    expect(parseArgs(["install", "-g", "hermes"]).agent).toBe("hermes");
    expect(parseArgs(["install", "--agent=hermes"]).agent).toBe("hermes");
    expect(helpText()).toContain("claude|codex|agy|grok|hermes");
    expect(helpText()).toContain("Grok Build, or skill + MCP for Gemini (agy) and Hermes.");
    expect(helpText()).not.toContain("global bootstrap instructions for Claude Code, Codex, or Hermes");
    expect(helpText()).toContain("install-mcp -g hermes [--roots <paths>] [--verify]");
    expect(helpText()).not.toContain("uninstall [-g claude|codex|hermes] [--scope project]");
    expect(helpText()).toContain("Hermes MCP is profile-managed");
    expect(parseArgs(["install", "-g", "codex", "--roots", "C:/one;C:/two"]).roots).toBe("C:/one;C:/two");
    expect(parseArgs(["install", "--verify"]).verify).toBe(true);
    expect(parseArgs(["doctor", "--json"])).toMatchObject({ command: "doctor", json: true });
    expect(parseArgs(["install-mcp", "--local"]).scope).toBe("project");
    expect(parseArgs(["install-mcp", "--scope", "project"]).scope).toBe("project");
    expect(parseArgs(["state", "set", "C:/repo", "--state", "opted-out"])).toMatchObject({
      command: "state",
      stateCommand: "set",
      targetDir: "C:/repo",
      trackingState: "opted-out"
    });
    expect(parseArgs(["state", "reset", "C:/repo"])).toMatchObject({
      command: "state",
      stateCommand: "reset",
      targetDir: "C:/repo"
    });
    expect(() => parseArgs(["install", "-g", "both"])).toThrow(/claude, codex, agy, grok, or hermes/);
  });

  it("rejects project-local scope for Hermes-managed MCP commands", () => {
    expect(() => parseArgs(["install-mcp", "-g", "hermes", "--local"])).toThrow(
      /Hermes only supports profile-managed MCP/
    );
    expect(() => parseArgs(["install-mcp", "--local", "-g", "hermes"])).toThrow(
      /Hermes only supports profile-managed MCP/
    );
    expect(() => parseArgs(["install", "-g", "hermes", "--local"])).toThrow(
      /Hermes only supports profile-managed MCP/
    );
    expect(() => parseArgs(["uninstall", "-g", "hermes", "--scope", "project"])).toThrow(
      /Hermes only supports profile-managed MCP/
    );
  });

  it("prints Hermes-specific install guidance from runCli", async () => {
    mockHermesLifecycle();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await expect(runCli(["install", "-g", "hermes"])).resolves.toBe(0);
      const output = log.mock.calls.map(([line]) => String(line)).join("\n");

      expect(output).toContain("Installed Breadcrumbs Skill + MCP for Hermes.");
      expect(output).toContain("Restart Hermes so it reloads the skill and MCP server.");
      expect(output).toContain("breadcrumbs status -g hermes");
      expect(output).toContain("breadcrumbs doctor -g hermes");
      expect(output).not.toContain("bootstrap");
      expect(output).not.toContain("Claude Code/Codex");
    } finally {
      log.mockRestore();
      spawnMock.mockReset();
    }
  });

  it("prints Hermes-specific MCP-only guidance from runCli", async () => {
    mockHermesLifecycle();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await expect(runCli(["install-mcp", "-g", "hermes"])).resolves.toBe(0);
      const output = log.mock.calls.map(([line]) => String(line)).join("\n");

      expect(output).toContain("Installed Breadcrumbs MCP server for Hermes.");
      expect(output).toContain("Restart Hermes so it reloads the MCP server.");
      expect(output).toContain("breadcrumbs status -g hermes");
      expect(output).toContain("breadcrumbs doctor -g hermes");
      expect(output).not.toContain("Claude Code/Codex");
    } finally {
      log.mockRestore();
      spawnMock.mockReset();
    }
  });

  it("does not describe Hermes uninstall as bootstrap removal", async () => {
    mockHermesLifecycle({ installed: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await expect(runCli(["uninstall", "-g", "hermes"])).rejects.toThrow(/manual/);
      const output = log.mock.calls.map(([line]) => String(line)).join("\n");

      expect(output).not.toContain("Removed Breadcrumbs Skill + MCP for Hermes.");
      expect(output).not.toContain("bootstrap");
    } finally {
      log.mockRestore();
      spawnMock.mockReset();
    }
  });

  it("rejects direct project-scoped Hermes MCP installation before writing generic config", async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const runner = vi.fn();

    await expect(installAgent({
      agent: "hermes",
      cwd: project,
      homeDir: home,
      mcpOnly: true,
      scope: "project",
      commandRunner: runner
    })).rejects.toThrow(/Hermes only supports profile-managed MCP/);

    await expect(fs.stat(path.join(project, ".mcp.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(runner).not.toHaveBeenCalled();
  });

  it("installs Claude bootstrap instructions and MCP config by default", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));

    const result = await installAgent({ homeDir: home, cwd: "C:/repo" });
    const claudeMemory = path.join(home, ".claude", "CLAUDE.md");
    const claudeConfig = path.join(home, ".claude.json");
    const markdown = await fs.readFile(claudeMemory, "utf-8");
    const config = JSON.parse(await fs.readFile(claudeConfig, "utf-8"));

    expect(result.agent).toBe("claude");
    expect(result.writtenFiles).toEqual([claudeMemory, claudeConfig]);
    expect(markdown).toContain("This project is not initialized with Breadcrumbs");
    expect(markdown).toContain("Only initialize after the user says yes");
    expect(markdown).toContain(`node "${launcher}" init`);
    expect(config.mcpServers["breadcrumbs"]).toEqual({
      type: "stdio",
      command: "node",
      args: [launcher, "mcp"],
      env: {
        PROJECT_PROGRESS_ROOTS: path.resolve("C:/repo").replace(/\\/g, "/")
      }
    });
  });

  it("installs Codex bootstrap instructions, skill, and MCP config", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));

    const result = await installAgent({ agent: "codex", homeDir: home, roots: "C:/one;C:/two" });
    const codexAgents = path.join(home, ".codex", "AGENTS.md");
    const codexSkill = path.join(home, ".codex", "skills", "breadcrumbs", "SKILL.md");
    const codexConfig = path.join(home, ".codex", "config.toml");
    const agentsMarkdown = await fs.readFile(codexAgents, "utf-8");
    const skillMarkdown = await fs.readFile(codexSkill, "utf-8");
    const configToml = await fs.readFile(codexConfig, "utf-8");

    expect(result.agent).toBe("codex");
    expect(result.writtenFiles).toEqual([codexAgents, codexSkill, codexConfig]);
    expect(agentsMarkdown).toContain("ask the user before initializing");
    expect(skillMarkdown).toContain("name: breadcrumbs");
    expect(configToml).toContain("[mcp_servers.breadcrumbs]");
    expect(configToml).toContain(`args = [${JSON.stringify(launcher)}, "mcp"]`);
    expect(configToml).toContain('PROJECT_PROGRESS_ROOTS = "C:/one;C:/two"');
    expect(configToml).not.toContain("npm_config");
  });

  it("installs Hermes managed skill and MCP server with the command runner", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const skillUrl = expectedSkillUrl;
    let mcpListCount = 0;
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nother hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        mcpListCount += 1;
        return {
          stdout:
            mcpListCount === 1
              ? "NAME STATUS\nother enabled\n"
              : "NAME STATUS\nbreadcrumbs enabled\n",
          stderr: ""
        };
      }
      return { stdout: "", stderr: "" };
    };

    const result = await installAgent({
      agent: "hermes",
      roots: "C:/one;C:/two",
      commandRunner: runner
    });

    expect(result).toEqual({
      agent: "hermes",
      writtenFiles: ["Hermes skill: breadcrumbs", "Hermes MCP server: breadcrumbs"]
    });
    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      {
        command: "hermes",
        args: ["skills", "install", skillUrl, "--name", "breadcrumbs", "--yes"],
        stdin: undefined
      },
      {
        command: "hermes",
        args: [
          "mcp",
          "add",
          "breadcrumbs",
          "--command",
          process.execPath,
          "--env",
          "PROJECT_PROGRESS_ROOTS=C:/one;C:/two",
          "--args",
          launcher,
          "mcp"
        ],
        stdin: "y\n"
      },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);
  });

  it("installs only the Hermes MCP server in mcpOnly mode", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    let mcpListCount = 0;
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "mcp" && args[1] === "list") {
        mcpListCount += 1;
        return {
          stdout:
            mcpListCount === 1
              ? "NAME STATUS\nother enabled\n"
              : "NAME STATUS\nbreadcrumbs enabled\n",
          stderr: ""
        };
      }
      if (args[0] === "mcp" && args[1] === "add") {
        return { stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    const result = await installAgent({
      agent: "hermes",
      roots: "C:/one;C:/two",
      mcpOnly: true,
      commandRunner: runner
    });

    expect(result).toEqual({
      agent: "hermes",
      writtenFiles: ["Hermes MCP server: breadcrumbs"]
    });
    expect(calls).toEqual([
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      {
        command: "hermes",
        args: [
          "mcp",
          "add",
          "breadcrumbs",
          "--command",
          process.execPath,
          "--env",
          "PROJECT_PROGRESS_ROOTS=C:/one;C:/two",
          "--args",
          launcher,
          "mcp"
        ],
        stdin: "y\n"
      },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);
  });

  it("stops Hermes install before mutations when a managed name collides", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "\u001b[32mbreadcrumbs\u001b[0m hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nbreadcrumbs enabled\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    await expect(
      installAgent({
        agent: "hermes",
        roots: "C:/one;C:/two",
        commandRunner: runner
      })
    ).rejects.toThrow(/breadcrumbs/);

    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);
  });

  it("parses Hermes box-table list output when reporting status and uninstalling", async () => {
    const statusCalls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await initProject({ cwd: project, projectName: "Hermes Project" });
    const tableSkillList = [
      "┌──────────────────┬────────┐",
      "│ Name             │ Source │",
      "├──────────────────┼────────┤",
      "│ breadcrumbs │ hub    │",
      "└──────────────────┴────────┘"
    ].join("\n");
    const tableMcpList = [
      "┌──────────────────────────┬─────────┐",
      "│ Name                     │ Status  │",
      "├──────────────────────────┼─────────┤",
      "│ breadcrumbs │ enabled │",
      "└──────────────────────────┴─────────┘"
    ].join("\n");
    const statusRunner = async (command: string, args: string[], options?: { stdin?: string }) => {
      statusCalls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: tableSkillList, stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: tableMcpList, stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    await expect(readStatus({ agent: "hermes", cwd: project, commandRunner: statusRunner })).resolves.toMatchObject({
      skillInstalled: true,
      mcpConfigured: true
    });

    const uninstallCalls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const uninstallRunner = async (command: string, args: string[], options?: { stdin?: string }) => {
      uninstallCalls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: tableSkillList, stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: tableMcpList, stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "remove") {
        return { stdout: "", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "uninstall") {
        return { stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    await expect(uninstallAgent({ agent: "hermes", commandRunner: uninstallRunner })).rejects.toThrow(/manual/);
    expect(uninstallCalls.map(call => call.args[1])).toEqual(["list", "list"]);
  });

  it("rolls back the Hermes skill when MCP add fails and reports rollback failure too", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nother hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nother enabled\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "add") {
        throw new Error("mcp add failed");
      }
      if (args[0] === "skills" && args[1] === "uninstall") {
        throw new Error("skill rollback failed");
      }
      return { stdout: "", stderr: "" };
    };

    await expect(
      installAgent({
        agent: "hermes",
        roots: "C:/one;C:/two",
        commandRunner: runner
      })
    ).rejects.toThrow(/mcp add failed[\s\S]*skill rollback failed/);

    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      {
        command: "hermes",
        args: [
          "skills",
          "install",
          expectedSkillUrl,
          "--name",
          "breadcrumbs",
          "--yes"
        ],
        stdin: undefined
      },
      {
        command: "hermes",
        args: [
          "mcp",
          "add",
          "breadcrumbs",
          "--command",
          process.execPath,
          "--env",
          "PROJECT_PROGRESS_ROOTS=C:/one;C:/two",
          "--args",
          launcher,
          "mcp"
        ],
        stdin: "y\n"
      },
      {
        command: "hermes",
        args: ["skills", "uninstall", "breadcrumbs"],
        stdin: "y\n"
      }
    ]);
  });

  it("rolls back the Hermes skill when mcp add exits without persisting the server", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    let mcpListCount = 0;
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nother hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        mcpListCount += 1;
        return { stdout: "NAME STATUS\nother enabled\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "add") {
        return { stdout: "Cancelled.\n", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "uninstall") {
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    };

    await expect(
      installAgent({
        agent: "hermes",
        roots: "C:/one;C:/two",
        commandRunner: runner
      })
    ).rejects.toThrow(/Hermes MCP server was not present after add/i);

    expect(mcpListCount).toBe(2);
    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      {
        command: "hermes",
        args: [
          "skills",
          "install",
          expectedSkillUrl,
          "--name",
          "breadcrumbs",
          "--yes"
        ],
        stdin: undefined
      },
      {
        command: "hermes",
        args: [
          "mcp",
          "add",
          "breadcrumbs",
          "--command",
          process.execPath,
          "--env",
          "PROJECT_PROGRESS_ROOTS=C:/one;C:/two",
          "--args",
          launcher,
          "mcp"
        ],
        stdin: "y\n"
      },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      {
        command: "hermes",
        args: ["skills", "uninstall", "breadcrumbs"],
        stdin: "y\n"
      }
    ]);
  });

  it("removes a disabled Hermes MCP server and rolls back the skill when mcp add saves a failed server as disabled", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    let mcpListCount = 0;
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nother hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        mcpListCount += 1;
        return {
          stdout:
            mcpListCount === 1
              ? "NAME STATUS\nother enabled\n"
              : "  MCP Servers:\n\n  Name             Transport                      Tools        Status\n  ──────────────── ────────────────────────────── ──────────── ──────────\n  breadcrumbs      npx -y github:AndriiLavre...   all          ✗ disabled\n",
          stderr: ""
        };
      }
      return { stdout: "", stderr: "" };
    };

    await expect(
      installAgent({
        agent: "hermes",
        roots: "C:/one;C:/two",
        commandRunner: runner
      })
    ).rejects.toThrow(/Hermes MCP server was saved as disabled after add/i);

    expect(calls).toContainEqual({
      command: "hermes",
      args: ["mcp", "remove", "breadcrumbs"],
      stdin: "y\n"
    });
    expect(calls).toContainEqual({
      command: "hermes",
      args: ["skills", "uninstall", "breadcrumbs"],
      stdin: "y\n"
    });
  });

  it("reports a disabled Hermes MCP server without removing an unverified registration", async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await initProject({ cwd: project, projectName: "Hermes Project" });
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const disabledMcpOutput =
      "  Name             Transport                      Tools        Status\n  ──────────────── ────────────────────────────── ──────────── ──────────\n  breadcrumbs      npx -y github:AndriiLavre...   all          ✗ disabled\n";

    const runner = async (command: string, args: string[]) => {
      if (args[0] === "--version") {
        return { stdout: "Hermes 1.2.3\n", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: disabledMcpOutput, stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "remove") {
        return { stdout: "", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "uninstall") {
        return { stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    expect(await readStatus({ agent: "hermes", cwd: project, commandRunner: runner })).toMatchObject({
      agent: "hermes",
      skillInstalled: true,
      mcpConfigured: false
    });

    const doctor = await runDoctor({ agent: "hermes", cwd: project, homeDir: home, commandRunner: runner });
    expect(doctor.ok).toBe(false);
    expect(doctor.checks.find((check) => check.name === "mcp")).toEqual({
      name: "mcp",
      ok: false,
      message: "Hermes MCP server is disabled"
    });
    expect(doctor.checks.find((check) => check.name === "mcp-connection")).toEqual({
      name: "mcp-connection",
      ok: false,
      message: "Hermes MCP server is disabled"
    });

    await expect(uninstallAgent({ agent: "hermes", commandRunner: runner })).rejects.toThrow(/manual/);
  });

  it.each([
    ["Hermes 0.23.4 title and blank separator", "  MCP Servers:\n\n  Name   Transport   Tools   Status\n  ───    ─────       ───    ───\n  breadcrumbs  npx  all  ✓ enabled\n", true],
    ["box table, enabled", "│ Name │ Status │\n│ breadcrumbs │ ✓ enabled │\n", true],
    ["box table, disabled", "│ Name │ Status │\n│ breadcrumbs │ ✗ disabled │\n", false],
    ["title above header is not a server", "MCP Servers\n\nName Status\nother enabled\n", false],
    ["footer below table is not a server", "Name Status\nother enabled\n\nbreadcrumbs disabled\n", false],
    ["enabled row after other rows", "Name Status\nother disabled\nbreadcrumbs enabled\n", true]
  ])("parses Hermes mcp list: %s", async (_label, stdout, expected) => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await initProject({ cwd: project, projectName: "Hermes Project" });
    const runner = async (_command: string, args: string[]) => {
      if (args[0] === "skills") return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      return { stdout, stderr: "" };
    };
    expect((await readStatus({ agent: "hermes", cwd: project, commandRunner: runner })).mcpConfigured).toBe(expected);
  });

  it("reports Hermes status from managed list commands", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await initProject({ cwd: project, projectName: "Hermes Project" });
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nbreadcrumbs enabled\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    expect(await readStatus({ agent: "hermes", cwd: project, commandRunner: runner })).toMatchObject({
      agent: "hermes",
      projectInitialized: true,
      bootstrapInstalled: false,
      skillInstalled: true,
      mcpConfigured: true,
      files: {
        skill: "Hermes skill: breadcrumbs",
        mcpConfig: "Hermes MCP server: breadcrumbs"
      }
    });
    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);
  });

  it("leaves unverified Hermes registrations untouched and is idempotent when absent", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nbreadcrumbs enabled\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "remove") {
        return { stdout: "", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "uninstall") {
        return { stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    await expect(uninstallAgent({ agent: "hermes", commandRunner: runner })).rejects.toThrow(/manual/);

    expect(calls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);

    const idempotentCalls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const idempotentRunner = async (command: string, args: string[], options?: { stdin?: string }) => {
      idempotentCalls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nother hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nother enabled\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    await expect(uninstallAgent({ agent: "hermes", commandRunner: idempotentRunner })).resolves.toEqual({
      agent: "hermes",
      changedFiles: []
    });
    expect(idempotentCalls).toEqual([
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined }
    ]);
  });

  it("runs Hermes doctor checks including MCP connectivity", async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await initProject({ cwd: project, projectName: "Hermes Project" });
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const runner = async (command: string, args: string[], options?: { stdin?: string }) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "--version") {
        return { stdout: "Hermes 1.2.3\n", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nbreadcrumbs enabled\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "test") {
        return { stdout: "connected\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    const doctor = await runDoctor({ agent: "hermes", cwd: project, homeDir: home, commandRunner: runner });

    expect(doctor.agent).toBe("hermes");
    expect(doctor.ok).toBe(true);
    expect(doctor.checks.map((check) => check.name)).toEqual([
      "hermes",
      "skill",
      "mcp",
      "mcp-connection",
      "launcher",
      "index",
      "roots",
      "project"
    ]);
    expect(doctor.checks.every((check) => check.ok)).toBe(true);
    expect(calls).toEqual([
      { command: "hermes", args: ["--version"], stdin: undefined },
      { command: "hermes", args: ["skills", "list", "--source", "hub"], stdin: undefined },
      { command: "hermes", args: ["mcp", "list"], stdin: undefined },
      { command: "hermes", args: ["mcp", "test", "breadcrumbs"], stdin: undefined }
    ]);
  });

  it("reports Hermes doctor failures for missing executable and failed MCP connection tests", async () => {
    const missingBinaryRunner = async () => {
      throw new Error("spawn hermes ENOENT");
    };
    const missingDoctor = await runDoctor({ agent: "hermes", commandRunner: missingBinaryRunner });

    expect(missingDoctor.ok).toBe(false);
    expect(missingDoctor.checks.find((check) => check.name === "hermes")).toMatchObject({
      ok: false,
      message: expect.stringContaining("spawn hermes ENOENT")
    });
    expect(missingDoctor.checks.find((check) => check.name === "skill")).toMatchObject({ ok: false });
    expect(missingDoctor.checks.find((check) => check.name === "mcp")).toMatchObject({ ok: false });
    expect(missingDoctor.checks.find((check) => check.name === "mcp-connection")).toMatchObject({ ok: false });

    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const failingCalls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const failingRunner = async (command: string, args: string[], options?: { stdin?: string }) => {
      failingCalls.push({ command, args, stdin: options?.stdin });
      if (args[0] === "--version") {
        return { stdout: "Hermes 1.2.3\n", stderr: "" };
      }
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "NAME SOURCE\nbreadcrumbs hub\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: "NAME STATUS\nbreadcrumbs enabled\n", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "test") {
        throw new Error("connection refused");
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    };

    const failingDoctor = await runDoctor({
      agent: "hermes",
      cwd: project,
      homeDir: home,
      commandRunner: failingRunner
    });

    expect(failingDoctor.ok).toBe(false);
    expect(failingDoctor.checks.find((check) => check.name === "mcp-connection")).toMatchObject({
      ok: false,
      message: expect.stringContaining("connection refused")
    });
    expect(failingCalls).toContainEqual({
      command: "hermes",
      args: ["mcp", "test", "breadcrumbs"],
      stdin: undefined
    });
  });

  it("identifies failed Hermes subcommands in lifecycle error output", async () => {
    const statusRunner = async (_command: string, args: string[]) => {
      if (args[0] === "skills" && args[1] === "list") {
        throw new Error("permission denied");
      }
      return { stdout: "", stderr: "" };
    };
    await expect(readStatus({ agent: "hermes", commandRunner: statusRunner })).rejects.toThrow(
      /hermes skills list --source hub[\s\S]*permission denied/
    );

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-errors-"));
    vi.stubEnv("HERMES_HOME", path.join(root, "profile"));
    vi.stubEnv("BREADCRUMBS_HOME", root);
    await writeInstallState(root, { schema: 1, active: version, operationId: "test",
      integrations: [{ host: "hermes", profile: profileId("hermes", root), scope: "user", component: "mcp", owner: "host-registration" }] });
    const uninstallRunner = async (_command: string, args: string[]) => {
      if (args[0] === "skills" && args[1] === "list") {
        return { stdout: "", stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "list") {
        return { stdout: `│ breadcrumbs │ node ${homePaths(root).launcher} mcp │ all │ enabled │`, stderr: "" };
      }
      if (args[0] === "mcp" && args[1] === "remove") {
        throw new Error("remove failed");
      }
      return { stdout: "", stderr: "" };
    };
    await expect(uninstallAgent({ agent: "hermes", commandRunner: uninstallRunner })).rejects.toThrow(
      /hermes mcp remove breadcrumbs[\s\S]*remove failed/
    );
  });

  it("installs project-local MCP config without bootstrap instructions", async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));

    const result = await installAgent({
      cwd: project,
      roots: "C:/repo",
      mcpOnly: true,
      scope: "project"
    });

    const projectConfig = path.join(project, ".mcp.json");
    const config = JSON.parse(await fs.readFile(projectConfig, "utf-8"));

    expect(result.writtenFiles).toEqual([projectConfig]);
    expect(config.mcpServers["breadcrumbs"]).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", pinned, "mcp"],
      env: {
        npm_config_allow_remote: "root",
        PROJECT_PROGRESS_ROOTS: "C:/repo"
      }
    });
  });

  it("reports status and uninstalls managed Claude files", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-project-"));
    await installAgent({ homeDir: home, cwd: project });
    await initProject({ cwd: project, projectName: "Demo Project" });

    expect(await readStatus({ homeDir: home, cwd: project })).toMatchObject({
      agent: "claude",
      projectInitialized: true,
      bootstrapInstalled: true,
      mcpConfigured: true
    });

    const removed = await uninstallAgent({ homeDir: home });
    expect(removed.changedFiles).toHaveLength(2);
    expect(await readStatus({ homeDir: home, cwd: project })).toMatchObject({
      bootstrapInstalled: false,
      mcpConfigured: false
    });
  });

  it("accepts a registered Claude plugin install in place of CLI-written bootstrap and MCP config", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const installPath = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-plugin-"));
    await fs.mkdir(path.join(home, ".claude", "plugins"), { recursive: true });
    await fs.mkdir(path.join(installPath, "dist/src/mcp"), { recursive: true });
    await fs.writeFile(path.join(installPath, "dist/src/mcp/server.js"), "present");
    await fs.writeFile(path.join(home, ".claude/settings.json"), '{"enabledPlugins":{"breadcrumbs@breadcrumbs":true}}');
    await fs.writeFile(
      path.join(home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "breadcrumbs@breadcrumbs": [{ scope: "user", installPath }] } })
    );

    const doctor = await runDoctor({ agent: "claude", homeDir: home });

    expect(doctor.checks.find((check) => check.name === "bootstrap")).toMatchObject({ ok: true });
    expect(doctor.checks.find((check) => check.name === "mcp")).toMatchObject({ ok: true });
    expect(doctor.checks.find((check) => check.name === "npx")).toBeUndefined();
    expect(await readStatus({ agent: "claude", homeDir: home })).toMatchObject({ pluginInstalled: true, mcpConfigured: false });
  });

  it("ignores a plugin registry entry whose install directory is gone", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    await fs.mkdir(path.join(home, ".claude", "plugins"), { recursive: true });
    await fs.writeFile(
      path.join(home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({ plugins: { "breadcrumbs@breadcrumbs": [{ installPath: path.join(home, "gone") }] } })
    );

    expect(await readStatus({ agent: "claude", homeDir: home })).toMatchObject({ pluginInstalled: false });
  });

  it("runs doctor checks for a complete Codex install", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    await installAgent({ agent: "codex", homeDir: home, roots: "C:/repo" });

    const doctor = await runDoctor({ agent: "codex", homeDir: home });

    expect(doctor.agent).toBe("codex");
    expect(doctor.checks[0].name).toBe("launcher");
    expect(doctor.checks.find((check) => check.name === "bootstrap")?.ok).toBe(true);
    expect(doctor.checks.find((check) => check.name === "mcp")?.ok).toBe(true);
    expect(doctor.checks.find((check) => check.name === "skill")?.ok).toBe(true);
  });

  it("checks npx through cmd.exe on Windows", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    const previousNpmExecPath = process.env.npm_execpath;
    delete process.env.npm_execpath;
    const calls: Array<{ command: string; args: string[] }> = [];
    const commandRunner: CommandRunner = async (command, args) => {
      calls.push({ command, args });
      return { stdout: "11.19.0\n", stderr: "" };
    };

    try {
      const doctor = await runDoctor({ agent: "codex", scope: "project", homeDir: home, commandRunner });

      expect(doctor.checks.find((check) => check.name === "npx")).toMatchObject({
        ok: true,
        message: "npx is available"
      });
      expect(calls).toEqual([
        process.platform === "win32"
          ? { command: "cmd.exe", args: ["/d", "/s", "/c", "npx --version"] }
          : { command: "npx", args: ["--version"] }
      ]);
    } finally {
      if (previousNpmExecPath === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = previousNpmExecPath;
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it("reports status and uninstalls managed Codex files", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));
    await installAgent({ agent: "codex", homeDir: home, roots: "C:/repo" });

    expect(await readStatus({ agent: "codex", homeDir: home })).toMatchObject({
      agent: "codex",
      bootstrapInstalled: true,
      mcpConfigured: true,
      skillInstalled: true
    });

    const removed = await uninstallAgent({ agent: "codex", homeDir: home });
    expect(removed.changedFiles).toHaveLength(3);
    expect(await readStatus({ agent: "codex", homeDir: home })).toMatchObject({
      bootstrapInstalled: false,
      mcpConfigured: false,
      skillInstalled: false
    });
  });

  it("initializes project-progress files from templates", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));

    const result = await initProject({
      cwd: tmp,
      projectName: "Demo Project",
      today: "2026-06-27"
    });

    const progressPath = path.join(result.targetProgressDir, "Progress.md");
    const markdown = await fs.readFile(progressPath, "utf-8");

    expect(result.createdFiles.map((file) => path.basename(file)).sort()).toEqual([
      "Archive.md",
      "Decisions.md",
      "Open Questions.md",
      "Progress.md",
      "Session Log.md",
      "Tasks.md"
    ]);
    expect(markdown).toContain("project: Demo Project");
    expect(markdown).toContain("# Demo Project");
    expect(markdown).toContain("path: .\n");
    expect(markdown).toContain("updated: 2026-06-27");
  });

  it("initializes project-progress files and updates the global index", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));

    await initProjectAndIndex({
      cwd: tmp,
      homeDir: home,
      projectName: "Indexed Project",
      today: "2026-06-27"
    });

    const index = await readProjectIndex({ homeDir: home });
    expect(index.projects.map((project) => project.project)).toEqual(["Indexed Project"]);
  });

  it("marks initialized state when init updates the index", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));

    await initProjectAndIndex({
      cwd: tmp,
      homeDir: home,
      projectName: "Initialized State",
      today: "2026-06-29"
    });

    expect(await readProjectTrackingState(tmp, { homeDir: home })).toMatchObject({
      state: "initialized"
    });
  });

  it("lists, sets, and resets per-project tracking state", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-state-"));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-home-"));

    const set = await setProjectState({ targetDir: tmp, state: "opted-out", homeDir: home });
    expect(set.state).toBe("opted-out");
    expect((await listStateEntries({ homeDir: home })).map((entry) => entry.state)).toEqual(["opted-out"]);

    const reset = await resetProjectState({ targetDir: tmp, homeDir: home });
    expect(reset.reset).toBe(true);
    expect(await listStateEntries({ homeDir: home })).toEqual([]);
  });

  it("init without force creates only the missing files and keeps existing ones", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));
    await initProject({ cwd: tmp, projectName: "Demo Project" });
    const dir = path.join(tmp, "project-progress");
    await fs.rm(path.join(dir, "Progress.md"));
    await fs.writeFile(path.join(dir, "Session Log.md"), "precious history", "utf-8");

    const result = await initProject({ cwd: tmp, projectName: "Demo Project" });

    expect(result.createdFiles.map((file) => path.basename(file))).toEqual(["Progress.md"]);
    expect(await fs.readFile(path.join(dir, "Session Log.md"), "utf-8")).toBe("precious history");
  });

  it("init with force overwrites every template file", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));
    await initProject({ cwd: tmp, projectName: "Demo Project" });
    const log = path.join(tmp, "project-progress", "Session Log.md");
    await fs.writeFile(log, "scratch", "utf-8");

    await initProject({ cwd: tmp, projectName: "Demo Project", force: true });

    expect(await fs.readFile(log, "utf-8")).not.toBe("scratch");
  });

  it("refuses to overwrite an existing progress folder without force", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "project-progress-"));
    await initProject({ cwd: tmp, projectName: "Demo Project" });

    expect((await initProject({ cwd: tmp, projectName: "Demo Project" })).createdFiles).toEqual([]);
  });
});

describe("doctor roots check", () => {
  const runner = async () => ({ stdout: "NAME STATUS\n", stderr: "" });

  async function rootsCheck(roots: string | undefined, project: string) {
    const previous = process.env.PROJECT_PROGRESS_ROOTS;
    if (roots === undefined) delete process.env.PROJECT_PROGRESS_ROOTS;
    else process.env.PROJECT_PROGRESS_ROOTS = roots;
    try {
      const result = await runDoctor({ agent: "hermes", cwd: project, commandRunner: runner });
      return result.checks.find((check) => check.name === "roots")!;
    } finally {
      if (previous === undefined) delete process.env.PROJECT_PROGRESS_ROOTS;
      else process.env.PROJECT_PROGRESS_ROOTS = previous;
    }
  }

  async function initializedProject() {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-doctor-roots-"));
    await fs.mkdir(path.join(project, "project-progress"));
    await fs.writeFile(path.join(project, "project-progress", "Progress.md"), "x", "utf-8");
    return project;
  }

  it("warns without failing when no roots are set", async () => {
    const check = await rootsCheck(undefined, await initializedProject());

    expect(check.ok).toBe(true);
    expect(check.message).toContain("warning: PROJECT_PROGRESS_ROOTS is not set");
    expect(check.message).toContain("restart");
  });

  it("warns when the current project is outside the roots", async () => {
    const check = await rootsCheck("C:/elsewhere", await initializedProject());

    expect(check.ok).toBe(true);
    expect(check.message).toContain("warning: PROJECT_PROGRESS_ROOTS=C:/elsewhere");
    expect(check.message).toContain("outside them");
  });

  it("reports the roots without a warning when the project is covered", async () => {
    const project = await initializedProject();
    const check = await rootsCheck(path.dirname(project), project);

    expect(check.message).toBe(`PROJECT_PROGRESS_ROOTS=${path.dirname(project)}`);
  });
});

describe("doctor index check", () => {
  const runner = async () => ({ stdout: "NAME STATUS\n", stderr: "" });

  async function indexCheckWithHome(trackerHome: string) {
    const previous = process.env.AWESOME_PROGRESS_TRACKER_HOME;
    process.env.AWESOME_PROGRESS_TRACKER_HOME = trackerHome;
    try {
      const result = await runDoctor({ agent: "hermes", commandRunner: runner });
      return result.checks.find((check) => check.name === "index")!;
    } finally {
      if (previous === undefined) delete process.env.AWESOME_PROGRESS_TRACKER_HOME;
      else process.env.AWESOME_PROGRESS_TRACKER_HOME = previous;
    }
  }

  it("checks the folder the index really uses when AWESOME_PROGRESS_TRACKER_HOME is set", async () => {
    const trackerHome = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-doctor-home-"));

    const check = await indexCheckWithHome(trackerHome);

    expect(check.ok).toBe(true);
    expect(check.message).toContain(path.join(trackerHome, ".awesome-progress-tracker"));
  });

  it("fails when the index folder cannot be created", async () => {
    const blocker = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-doctor-blocked-")), "file");
    await fs.writeFile(blocker, "not a directory", "utf-8");

    const check = await indexCheckWithHome(blocker);

    expect(check.ok).toBe(false);
  });

  it("reports status without crashing when Claude config or plugin registry JSON is malformed", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-corrupt-status-"));
    await fs.mkdir(path.join(home, ".claude", "plugins"), { recursive: true });
    await fs.writeFile(path.join(home, ".claude.json"), "{", "utf-8");
    await fs.writeFile(path.join(home, ".claude", "plugins", "installed_plugins.json"), "{", "utf-8");

    const status = await readStatus({ agent: "claude", homeDir: home });
    expect(status.mcpConfigured).toBe(false);
    expect(status.pluginInstalled).toBe(false);

    const doctor = await runDoctor({ agent: "claude", homeDir: home, commandRunner: runner });
    expect(doctor.ok).toBe(false);
  });

  it.skipIf(process.platform === "win32")("reads symlinked Claude config files in status", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-symlink-status-"));
    const target = path.join(home, "dotfiles-claude.json");
    await fs.writeFile(target, JSON.stringify({ mcpServers: { breadcrumbs: { command: "npx" } } }), "utf-8");
    await fs.symlink(target, path.join(home, ".claude.json"));

    const status = await readStatus({ agent: "claude", homeDir: home });
    expect(status.mcpConfigured).toBe(true);
  });
});
