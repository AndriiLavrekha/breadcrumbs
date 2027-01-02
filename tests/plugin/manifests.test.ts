import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const root = process.cwd();

async function readJson(rel: string): Promise<any> {
  return JSON.parse(await fs.readFile(path.join(root, rel), "utf-8"));
}

async function exists(rel: string): Promise<boolean> {
  try {
    await fs.access(path.join(root, rel));
    return true;
  } catch {
    return false;
  }
}

describe("plugin manifests", () => {
  it("starts the shipped MCP server without a checkout's node_modules", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-plugin-"));
    try {
      await fs.cp(path.join(root, "dist"), path.join(directory, "dist"), { recursive: true });
      await fs.copyFile(path.join(root, "package.json"), path.join(directory, "package.json"));
      const notices = await fs.readFile(path.join(directory, "dist/src/mcp/THIRD-PARTY-NOTICES.txt"), "utf8");
      expect(notices).toContain("@modelcontextprotocol/sdk ");
      expect(notices).toContain("zod ");
      const { args } = (await readJson(".mcp.codex.json")).mcpServers.breadcrumbs;
      const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n";
      const output = execFileSync(process.execPath, args, { cwd: directory, input, encoding: "utf-8", timeout: 5000 });
      expect(JSON.parse(output).result.tools).toContainEqual(expect.objectContaining({ name: "read_project_progress" }));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("runs the packaged CLI, MCP server, and hook adapter through symlinks", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-bin-"));
    const executable = path.join(directory, "breadcrumbs");
    const mcpLink = path.join(directory, "server.js");
    const hookLink = path.join(directory, "cc-adapter.js");
    try {
      await fs.symlink(path.join(root, "dist/src/cli.js"), executable);
      const output = execFileSync(process.execPath, [executable, "help"], { cwd: directory, encoding: "utf-8" });
      expect(output).toMatch(/^Breadcrumbs\r?\n/);

      await fs.symlink(path.join(root, "dist/src/mcp/server.js"), mcpLink);
      const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n";
      const mcpOut = execFileSync(process.execPath, [mcpLink], { cwd: directory, input, encoding: "utf-8", timeout: 5000 });
      expect(JSON.parse(mcpOut).result.tools).toContainEqual(expect.objectContaining({ name: "read_project_progress" }));

      await fs.symlink(path.join(root, "dist/src/hook/cc-adapter.js"), hookLink);
      const hookOut = execFileSync(process.execPath, [hookLink, "session-start"], {
        cwd: directory,
        input: JSON.stringify({ cwd: directory }),
        encoding: "utf-8",
        timeout: 5000
      });
      expect(hookOut).toContain("SessionStart");
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("exposes Breadcrumbs and legacy command aliases through one entry point", async () => {
    const pkg = await readJson("package.json");
    expect(pkg.name).toBe("@andriilavrekha/breadcrumbs");
    expect(pkg.bin.breadcrumbs).toBe("dist/src/cli.js");
    expect(pkg.bin["awesome-progress-tracker"]).toBe(pkg.bin.breadcrumbs);
    expect(pkg.bin["project-progress"]).toBe(pkg.bin.breadcrumbs);
  });

  it("declares a valid plugin.json", async () => {
    const plugin = await readJson(".claude-plugin/plugin.json");
    expect(plugin.name).toBe("breadcrumbs");
    expect(typeof plugin.version).toBe("string");
    expect(plugin.description.length).toBeGreaterThan(20);
  });

  it("keeps plugin, marketplace, and npm package versions in sync", async () => {
    const pkg = await readJson("package.json");
    const lock = await readJson("package-lock.json");
    const plugin = await readJson(".claude-plugin/plugin.json");
    const market = await readJson(".claude-plugin/marketplace.json");
    const codexPlugin = await readJson(".codex-plugin/plugin.json");

    // `claude plugin update` / `codex plugin update` read their own
    // plugin.json's version to decide whether an update is available; if
    // this drifts from package.json, the CLI reports "already at the latest
    // version" even after a real release ships.
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[""].version).toBe(pkg.version);
    expect(plugin.version).toBe(pkg.version);
    expect(market.metadata.version).toBe(pkg.version);
    expect(codexPlugin.version).toBe(pkg.version);
  });

  it("exposes the plugin through a self-sourced marketplace", async () => {
    const market = await readJson(".claude-plugin/marketplace.json");
    const plugin = await readJson(".claude-plugin/plugin.json");
    expect(market.name).toBe("breadcrumbs");
    expect(Array.isArray(market.plugins)).toBe(true);
    const entry = market.plugins.find((p: any) => p.name === plugin.name);
    expect(entry).toBeDefined();
    expect(entry.source).toBe("./");
  });

  it("registers the MCP server at a path that exists in dist", async () => {
    const mcp = await readJson(".mcp.json");
    const server = mcp.mcpServers["breadcrumbs"];
    expect(server.command).toBe("node");
    const arg = server.args[0];
    expect(arg).toContain("${CLAUDE_PLUGIN_ROOT}");
    const rel = arg.replace("${CLAUDE_PLUGIN_ROOT}/", "");
    expect(rel).toBe("dist/src/mcp/server.js");
    expect(await exists(rel)).toBe(true);
  });

  it("wires lifecycle hooks to the committed adapter", async () => {
    const hooks = await readJson("hooks/hooks.json");
    const events = hooks.hooks;
    // Let the classifier inspect compound commands and Git's working-directory option.
    expect(events.PreToolUse.find((group: any) => group.matcher === "Bash").hooks[0].if).toBeUndefined();
    expect(Object.keys(events)).toEqual(expect.arrayContaining(["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop"]));

    const commands: string[] = [];
    for (const groups of Object.values<any>(events)) {
      for (const group of groups) {
        for (const hook of group.hooks) commands.push(hook.command);
      }
    }
    // Every hook command must invoke the committed adapter with a known subcommand.
    const subs = new Set<string>();
    for (const command of commands) {
      expect(command).toContain("${CLAUDE_PLUGIN_ROOT}/dist/src/hook/cc-adapter.js");
      const match = command.match(/cc-adapter\.js"?\s+(\S+)/);
      if (match) subs.add(match[1]);
    }
    expect(subs).toEqual(new Set(["session-start", "user-prompt-submit", "pre-commit", "pre-edit", "stop"]));
    expect(await exists("dist/src/hook/cc-adapter.js")).toBe(true);
  });

  it("ships the skill and init command the plugin advertises", async () => {
    expect(await exists("skills/breadcrumbs/SKILL.md")).toBe(true);
    const skill = await fs.readFile(path.join(root, "skills/breadcrumbs/SKILL.md"), "utf-8");
    expect(skill).toContain("name: breadcrumbs");

    expect(await exists("commands/init.md")).toBe(true);
    const command = await fs.readFile(path.join(root, "commands/init.md"), "utf-8");
    expect(command).toContain("description:");
  });

  it("scopes all lifecycle hooks to the same runtime provider", async () => {
    const hooks = await readJson("hooks/hooks.json");
    const commands: string[] = [];
    for (const groups of Object.values<any>(hooks.hooks)) {
      for (const group of groups) {
        for (const hook of group.hooks) commands.push(hook.command);
      }
    }
    const stop = commands.find((command) => /cc-adapter\.js"?\s+stop\b/.test(command));
    expect(stop).toContain("--provider claude-code");
    expect(commands.every((command) => command.includes(stop!.slice(stop!.indexOf("--provider"))))).toBe(true);
  });
});

describe("Codex plugin manifests", () => {
  it("declares a valid .codex-plugin/plugin.json referencing bundled components", async () => {
    const plugin = await readJson(".codex-plugin/plugin.json");
    const claude = await readJson(".claude-plugin/plugin.json");
    // Same plugin identity across both ecosystems.
    expect(plugin.name).toBe(claude.name);
    expect(plugin.version).toBe(claude.version);
    // Codex requires explicit component references.
    expect(plugin.skills).toBe("./skills/");
    expect(plugin.mcpServers).toBe("./.mcp.codex.json");
    expect(plugin.hooks).toBe("./hooks/hooks-codex.json");
    expect(plugin.interface.displayName.length).toBeGreaterThan(0);
    expect(plugin.interface.displayName).toBe("Breadcrumbs");
    expect(plugin.repository).toBe("https://github.com/AndriiLavrekha/breadcrumbs");
    expect(claude.repository).toBe(plugin.repository);
    expect(await exists("hooks/hooks-codex.json")).toBe(true);
  });

  it("launches the bundled Codex MCP server from the plugin root", async () => {
    const mcp = await readJson(".mcp.codex.json");
    const server = mcp.mcpServers["breadcrumbs"];

    expect(server.command).toBe("node");
    expect(server.args).toEqual(["dist/src/mcp/server.js"]);
    expect(server.cwd).toBe(".");
    expect(await exists(server.args[0])).toBe(true);
  });

  it("exposes the plugin through a Codex (.agents) marketplace", async () => {
    const market = await readJson(".agents/plugins/marketplace.json");
    expect(market.interface.displayName).toBe("Breadcrumbs");
    expect(Array.isArray(market.plugins)).toBe(true);
    const entry = market.plugins.find((p: any) => p.name === "breadcrumbs");
    expect(entry).toBeDefined();
    expect(entry.source).toEqual({ source: "local", path: "." });
  });

  it("wires Codex lifecycle hooks to the committed adapter via PLUGIN_ROOT", async () => {
    const hooks = await readJson("hooks/hooks-codex.json");
    expect(Object.keys(hooks.hooks)).toEqual(expect.arrayContaining(["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop"]));

    const subs = new Set<string>();
    for (const groups of Object.values<any>(hooks.hooks)) {
      for (const group of groups) {
        for (const hook of group.hooks) {
          // Codex hooks must not use the Claude-only `if` field.
          expect(hook.if).toBeUndefined();
          expect(hook.command).toContain("${PLUGIN_ROOT}/dist/src/hook/cc-adapter.js");
          const match = hook.command.match(/cc-adapter\.js"?\s+(\S+)/);
          if (match) subs.add(match[1]);
        }
      }
    }
    expect(subs).toEqual(new Set(["session-start", "user-prompt-submit", "pre-commit", "pre-edit", "stop-soft"]));
  });

  it("scopes all lifecycle hooks to the same runtime provider", async () => {
    const hooks = await readJson("hooks/hooks-codex.json");
    const commands: string[] = [];
    for (const groups of Object.values<any>(hooks.hooks)) {
      for (const group of groups) {
        for (const hook of group.hooks) commands.push(hook.command);
      }
    }
    const stop = commands.find((command) => /cc-adapter\.js"?\s+stop-soft\b/.test(command));
    expect(stop).toContain("--provider codex");
    expect(commands.every((command) => command.includes(stop!.slice(stop!.indexOf("--provider"))))).toBe(true);
  });
});

describe("package dependency ranges", () => {
  it("never uses the latest tag, which npm resolves ignoring the lockfile for installed packages", async () => {
    const pkg = await readJson("package.json");
    const ranges = { ...pkg.dependencies, ...pkg.devDependencies };

    expect(Object.entries(ranges).filter(([, range]) => range === "latest")).toEqual([]);
  });
});
