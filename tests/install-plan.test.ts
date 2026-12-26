import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectHosts, findOnPath, planInstall, renderPlan, type Detection } from "../src/install-plan.js";
import { claudePluginInstalled } from "../src/file-install.js";

describe("installation plan", () => {
  const clean = { detected: true, supported: true, managed: false };
  const hosts: Detection[] = [
    { ...clean, host: "claude" },
    { ...clean, host: "codex" },
    { ...clean, host: "agy" },
    { ...clean, host: "grok" },
    { ...clean, host: "hermes" }
  ];

  it("shows checkboxes and selects only supported detections", () => {
    const rows = planInstall(hosts, { interactive: true });
    expect(rows.map(row => row.selected)).toEqual([true, true, true, true, true]);
    expect(rows.map(row => row.action)).toEqual([
      "Install bootstrap and MCP", "Install bootstrap and MCP", "Install skill and MCP",
      "Install bootstrap and MCP", "Install skill and MCP"
    ]);
    expect(rows.every(row => row.selectable)).toBe(true);
    expect(rows[1].index).toBe(2);
    const output = renderPlan(rows, "my home", "my launcher");
    expect(output).toContain("Home     my home\nLauncher my launcher");
    expect(output).toContain("[x] Gemini (agy)");
    expect(output).not.toContain("1. [");
  });

  it("keeps the unattended Claude default and respects explicit targets and --all", () => {
    const missing = [{ ...hosts[0], detected: false }, ...hosts.slice(1)];
    for (const [options, expected] of [
      [{}, ["claude"]], [{ agent: "codex" }, ["codex"]], [{ all: true }, ["codex", "agy", "grok", "hermes"]]
    ] as const) {
      const rows = planInstall(missing, { interactive: false, ...options });
      expect(rows.filter(row => row.selected).map(row => row.host)).toEqual(expected);
    }
  });

  it("skips existing Hermes registrations unless explicitly targeted", () => {
    const registered = [{ ...hosts[4], managed: true }];
    for (const options of [{ interactive: true }, { interactive: false, all: true }]) {
      expect(planInstall(registered, options)[0]).toMatchObject({
        selected: false, selectable: false, action: "Already registered: left unchanged"
      });
    }
    expect(planInstall(registered, { interactive: false, agent: "hermes" })[0].selected).toBe(true);
  });

  it("coordinates native plugins even alongside managed files", () => {
    const rows = planInstall([
      { ...hosts[0], native: {} }, { ...hosts[1], native: {}, managed: true }
    ], { interactive: true });
    expect(rows[0].action).toBe("Coordinate through Claude Code");
    expect(rows[1]).toMatchObject({
      action: "Coordinate through Codex", note: "Duplicate: managed integration left unchanged"
    });
    expect(planInstall([{ ...hosts[0], managed: true }], { interactive: true })[0].action)
      .toBe("Update managed integration");
  });
});

describe("offline host detection", () => {
  let homeDir: string;
  const commandRunner = vi.fn(async (_command: string, args: string[]) => ({
    stdout: args[0] === "skills" ? "breadcrumbs" : "", stderr: ""
  }));
  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "install-plan-"));
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("USERPROFILE", homeDir);
    commandRunner.mockReset();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it("recognizes only present user or unscoped Claude plugin records", async () => {
    const plugins = path.join(homeDir, ".claude", "plugins");
    await fs.mkdir(path.join(plugins, "dist/src/mcp"), { recursive: true });
    await fs.writeFile(path.join(plugins, "dist/src/mcp/server.js"), "present");
    await fs.writeFile(path.join(homeDir, ".claude/settings.json"), '{"enabledPlugins":{"breadcrumbs@breadcrumbs":true}}');
    const record = { version: "0.9.0", installPath: plugins };
    const register = (...entries: object[]) => fs.writeFile(path.join(plugins, "installed_plugins.json"),
      JSON.stringify({ plugins: { "breadcrumbs@breadcrumbs": entries } }));
    await register({ ...record, scope: "project" }, { installPath: path.join(homeDir, "missing") });
    expect(await claudePluginInstalled(homeDir)).toEqual({ installed: false });
    await register(record);
    expect(await claudePluginInstalled(homeDir)).toEqual({ installed: true, version: "0.9.0" });
    await register({ ...record, scope: "user" });
    expect(await detectHosts({ homeDir, commandRunner, env: {}, hosts: ["claude"] }))
      .toMatchObject([{ detected: true, native: { version: "0.9.0" }, managed: false }]);
  });

  it("requires the Codex table and reports a version only for an unambiguous cache", async () => {
    const cache = path.join(homeDir, ".codex/plugins/cache/breadcrumbs/breadcrumbs");
    await fs.mkdir(path.join(cache, "0.9.0"), { recursive: true });
    await fs.writeFile(path.join(cache, "info"), "");
    const detect = async () => (await detectHosts({ homeDir, commandRunner, hosts: ["codex"], env: {} }))[0];
    expect((await detect()).native).toBeUndefined();
    await fs.writeFile(path.join(homeDir, ".codex/config.toml"), '[plugins."breadcrumbs@breadcrumbs"]\nenabled = true\n');
    expect(await detect()).toMatchObject({ detected: true, native: { version: "0.9.0" } });
    await fs.mkdir(path.join(cache, "0.8.1"));
    expect((await detect()).native).toEqual({});
    expect(commandRunner).not.toHaveBeenCalled();
  });

  it("ignores another marketplace's Claude plugin", async () => {
    const plugins = path.join(homeDir, ".claude/plugins");
    await fs.mkdir(plugins, { recursive: true });
    await fs.writeFile(path.join(plugins, "installed_plugins.json"),
      JSON.stringify({ plugins: { "breadcrumbs@other": [{ installPath: plugins }] } }));
    expect(await claudePluginInstalled(homeDir)).toEqual({ installed: false });
  });

  it("isolates malformed Claude settings and Hermes list failures from a healthy Codex profile", async () => {
    await fs.writeFile(path.join(homeDir, ".claude.json"), "{");
    await fs.mkdir(path.join(homeDir, ".codex"));
    commandRunner.mockResolvedValueOnce({ stdout: "1", stderr: "" }).mockRejectedValueOnce(new Error("offline"));
    const results = await detectHosts({ homeDir, commandRunner, env: {} });
    const rows = planInstall(results, { interactive: false, all: true });
    expect(rows[1].selected).toBe(true);
    for (const index of [0, 4]) {
      expect(results[index].error).toBeTruthy();
      expect(rows[index]).toMatchObject({
        action: "Unavailable", note: results[index].error, selectable: false, selected: false
      });
    }
    expect(planInstall(results, { interactive: false, agent: "claude" })[0].selected).toBe(false);
  });

  it("blocks only Codex when its plugin cache cannot be listed", async () => {
    const cache = path.join(homeDir, ".codex/plugins/cache/breadcrumbs");
    await fs.mkdir(cache, { recursive: true });
    await fs.writeFile(path.join(cache, "breadcrumbs"), "");
    await fs.writeFile(path.join(homeDir, ".codex/config.toml"), '[plugins."breadcrumbs@breadcrumbs"]\n');
    const results = await detectHosts({ homeDir, commandRunner, env: {} });
    expect(planInstall(results, { interactive: true })[1]).toMatchObject({ selectable: false, action: "Unavailable" });
    expect(results[4].detected).toBe(true);
  });

  it.each(["breadcrumbs", "awesome-progress-tracker"])("skips disabled Hermes registration %s", async name => {
    const runner = async (_command: string, args: string[]) => ({
      stdout: args[0] === "mcp" ? name + " disabled" : "", stderr: ""
    });
    const results = await detectHosts({ homeDir, commandRunner: runner, hosts: ["hermes"] });
    expect(planInstall(results, { interactive: true })[0].selectable).toBe(false);
  });

  it.runIf(process.platform === "win32")("resolves quoted Windows PATH entries", async () => {
    const file = path.join(homeDir, "agy.cmd");
    await fs.writeFile(file, "");
    expect(findOnPath("agy", { PATH: '"' + homeDir + '"', PATHEXT: ".cmd" })).toBe(file);
  });

  it("checks Hermes by command and agy and grok by PATH in stable order", async () => {
    const env = { PATH: path.delimiter + homeDir, PATHEXT: ".CMD" };
    const agy = process.platform === "win32" ? "agy.CMD" : "agy";
    await fs.writeFile(path.join(homeDir, "gemini"), "");
    await fs.mkdir(path.join(homeDir, ".gemini"));
    expect((await detectHosts({ homeDir, commandRunner, env, hosts: ["agy"] }))[0].detected).toBe(false);
    for (const name of ["grok", agy]) await fs.writeFile(path.join(homeDir, name), "");
    expect(findOnPath("agy", env)).toBe(path.join(homeDir, agy));
    const results = await detectHosts({ homeDir, commandRunner, env });
    expect(results.map(d => d.host)).toEqual(["claude", "codex", "agy", "grok", "hermes"]);
    expect(results.map(d => d.detected)).toEqual([false, false, true, true, true]);
    expect(commandRunner.mock.calls[0].slice(0, 2)).toEqual(["hermes", ["--version"]]);
    expect(results[4].managed).toBe(true);
    commandRunner.mockRejectedValueOnce(new Error("not found"));
    expect(await detectHosts({ homeDir, commandRunner, env, hosts: ["hermes"] }))
      .toMatchObject([{ detected: false, managed: false }]);
  });
});
