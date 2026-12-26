import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CommandRunner, installAgent, uninstallAgent } from "../src/cli.js";
import { homePaths, writeInstallState } from "../src/install-home.js";
import { PACKAGE_SPEC, releasePackage } from "../src/package.js";

const launcher = "C:\\Users\\Jane Doe\\.breadcrumbs\\bin\\launcher.mjs";
const roots = "C:/sample";
const release = releasePackage("0.9.0");
const bootstrap = `<!-- breadcrumbs:start -->
## Breadcrumbs

For multi-step work in Codex, use project-local progress files from Breadcrumbs.

At kickoff for any feature, investigation, refactor, debugging session, deployment, or release work:

1. Check whether \`project-progress/Progress.md\` exists in the current project.
2. If it exists, read the frontmatter and \`Resume Snapshot\` first, then load only the smallest extra sections needed.
3. If it does not exist, ask the user before initializing:
   "This project is not initialized with Breadcrumbs. Do you want me to create \`project-progress/\` here?"
4. Only initialize after the user says yes. Use:
   \`npx --allow-remote=root --package=${release} breadcrumbs init . --project "<project name>"\`
5. If the user says no, record a per-project opt-out outside the repo with:
   \`npx --allow-remote=root --package=${release} breadcrumbs state set . --state opted-out\`
   Then continue without creating progress files and do not ask again unless the user brings it up.

Never create or overwrite \`project-progress/\` silently. Keep progress updates compact and avoid secrets.

If the user asks you to test Breadcrumbs itself, follow the self-test report format from the package documentation and clearly mark each scenario PASS, FAIL, PARTIAL, or NOT TESTED.
<!-- breadcrumbs:end -->
`;
const toml = `# breadcrumbs:mcp:start
[mcp_servers.breadcrumbs]
command = "npx"
args = ["-y", "${release}", "mcp"]
startup_timeout_sec = 20

[mcp_servers.breadcrumbs.env]
PROJECT_PROGRESS_ROOTS = "C:/sample"
npm_config_allow_remote = "root"
# breadcrumbs:mcp:end
`;
const json = `{"mcpServers":{"breadcrumbs":{"type":"stdio","command":"npx","args":["-y","${release}","mcp"],"env":{"PROJECT_PROGRESS_ROOTS":"C:/sample","npm_config_allow_remote":"root"}}}}`;

describe("managed launcher", () => {
  let homeDir: string;

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-managed-"));
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("USERPROFILE", homeDir);
    vi.stubEnv("BREADCRUMBS_HOME", path.join(homeDir, ".breadcrumbs"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it.each(["claude", "codex"] as const)("adopts 0.9.0, relocates and removes %s", async (agent) => {
    const options = { agent, homeDir, launcher, roots };
    const codex = agent === "codex";
    const profile = path.join(homeDir, "." + agent);
    const memory = path.join(profile, codex ? "AGENTS.md" : "CLAUDE.md");
    const config = codex ? path.join(profile, "config.toml") : path.join(homeDir, ".claude.json");
    await fs.mkdir(profile);
    await fs.writeFile(memory, codex ? bootstrap : bootstrap.replace("Codex", "Claude Code"));
    await fs.writeFile(config, codex ? toml : json);

    for (const target of [launcher, "/moved home/bin/launcher.mjs"]) {
      const current = { ...options, launcher: target };
      const { writtenFiles } = await installAgent(current);
      const markdown = await fs.readFile(memory, "utf8");
      expect(markdown).toContain(`node "${target}" init . --project "<project name>"`);
      expect(markdown).toContain(`node "${target}" state set . --state opted-out`);
      expect(markdown).not.toContain("npx");
      const content = await fs.readFile(config, "utf8");
      if (codex) {
        expect(content).toContain('command = "node"');
        expect(content).toContain(`args = [${JSON.stringify(target)}, "mcp"]`);
        expect(JSON.parse(content.match(/^args = (.*)$/m)![1])).toEqual([target, "mcp"]);
        expect(content).not.toContain("npm_config");
      } else {
        expect(JSON.parse(content).mcpServers.breadcrumbs).toEqual({
          type: "stdio", command: "node", args: [target, "mcp"], env: { PROJECT_PROGRESS_ROOTS: roots }
        });
      }
      const times = () => Promise.all(writtenFiles.map(async (file) => (await fs.stat(file)).mtimeMs));
      const before = await times();
      await installAgent(current);
      expect(await times()).toEqual(before);
    }
    await uninstallAgent(options);
    expect(await fs.readFile(memory, "utf8")).toBe("");
    expect(await fs.readFile(config, "utf8")).not.toContain("breadcrumbs");
  });

  it.each([
    [".claude.json", json.replace("stdio", "stdio!")],
    [".codex/config.toml", toml.replace("20", "201")],
    [".codex/AGENTS.md", bootstrap.replace("kickoff", "kickoff!")],
    [".codex/config.toml", toml.replace('"-y", "' + release + '"', '"\\q"').replace("npx", "node")],
    [".claude.json", json.replace('"-y","' + release + '"', '"relative/bin/launcher.mjs"')
      .replace("npx", "node").replace(',"npm_config_allow_remote":"root"', "")]
  ])("preserves modified %s on install and removal", async (name, content) => {
    const file = path.join(homeDir, name);
    const agent = name === ".claude.json" ? "claude" as const : "codex" as const;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    const options = { homeDir, agent, launcher, roots };
    await expect(installAgent(options)).rejects.toThrow(/modified/);
    await expect(uninstallAgent(options)).rejects.toThrow(/modified/);
    expect(await fs.readFile(file, "utf8")).toBe(content);
  });

  it.each([
    [".claude/CLAUDE.md", "<!-- awesome-progress-tracker:start -->\ncustom\n<!-- awesome-progress-tracker:end -->"],
    [".codex/AGENTS.md", "<!-- awesome-progress-tracker:end -->"],
    [".claude.json", JSON.stringify({ mcpServers: { "awesome-progress-tracker": {
      command: "npx", args: ["-y", "github:AndriiLavrekha/awesome-progress-tracker", "mcp"]
    } } })],
    [".codex/config.toml", "# awesome-progress-tracker:mcp:start\ncustom\n# awesome-progress-tracker:mcp:end"],
    [".codex/config.toml", "[mcp_servers.awesome-progress-tracker]\ncommand = \"old-command\""],
    [".codex/config.toml", "[ 'mcp_servers' . 'awesome-progress-tracker' . env ]\nCUSTOM = 'yes'"],
    [".codex/config.toml", 'mcp_servers.awesome-progress-tracker.command = "old-command"'],
    [".codex/config.toml", '"mcp_servers" . "awesome-progress-tracker" . command = "old-command"'],
    [".codex/skills/awesome-progress-tracker/SKILL.md", "name: project-progress\ncustom"]
  ])("leaves an isolated legacy component in %s for manual migration", async (name, content) => {
    const file = path.join(homeDir, name);
    const agent = name.startsWith(".codex") ? "codex" as const : "claude" as const;
    const options = { homeDir, agent, launcher };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    await expect(installAgent({ ...options, mcpOnly: true })).rejects.toThrow(/modified.*awesome-progress-tracker.*manual/i);
    for (const change of [installAgent, uninstallAgent]) {
      await expect(change(options)).rejects.toThrow(/modified.*awesome-progress-tracker.*manual/i);
      expect(await fs.readFile(file, "utf8")).toBe(content);
    }
  });

  it("ignores legacy user files during a project install", async () => {
    const profile = path.join(homeDir, ".codex");
    await fs.mkdir(profile);
    await fs.writeFile(path.join(profile, "AGENTS.md"), "<!-- awesome-progress-tracker:start -->");
    await installAgent({ agent: "codex", homeDir, cwd: homeDir, scope: "project", mcpOnly: true });
    expect(await fs.readdir(profile)).toEqual(["AGENTS.md"]);
    expect(await fs.readFile(path.join(homeDir, ".mcp.json"), "utf8")).toContain("npx");
  });

  it("keeps project scope independent of the installation home", async () => {
    await installAgent({ homeDir, cwd: homeDir, roots, scope: "project" });
    const config = JSON.parse(await fs.readFile(path.join(homeDir, ".mcp.json"), "utf8"));
    expect(config.mcpServers.breadcrumbs.args).toEqual(["-y", PACKAGE_SPEC, "mcp"]);
    expect(await fs.readdir(homeDir)).toEqual([".mcp.json"]);
  });

  it.each(["0.10.0", "0.11.0"])("keeps bootstrap instructions manageable by the retained %s launcher", async active => {
    const root = path.join(homeDir, ".breadcrumbs");
    const paths = homePaths(root);
    await writeInstallState(root, { schema: 1, active, operationId: "test", integrations: [] });
    const source = path.join(paths.release(active), "skills/breadcrumbs/SKILL.md");
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, "old skill");
    const expected = bootstrap.replaceAll("npx --allow-remote=root --package=" + release + " breadcrumbs",
      'node "' + paths.launcher + '"');
    const instructions = path.join(homeDir, ".codex/AGENTS.md");
    for (let pass = 0; pass < 2; pass++) {
      await installAgent({ agent: "codex", homeDir });
      expect(await fs.readFile(instructions, "utf8")).toEqual(expected);
    }
  });

  it.each(["claude", "hermes"] as const)("rejects an npx spec as the %s launcher before writes", async (agent) => {
    const commandRunner = vi.fn();
    await expect(installAgent({ homeDir, agent, launcher: PACKAGE_SPEC, commandRunner })).rejects.toThrow(/launcher/);
    expect(commandRunner).not.toHaveBeenCalled();
    expect(await fs.readdir(homeDir)).toEqual([]);
  });

  it.each(["claude", "codex"] as const)("preserves %s roots until explicitly overridden", async (agent) => {
    const options = { agent, homeDir, launcher, mcpOnly: true };
    const file = path.join(homeDir, agent === "codex" ? ".codex/config.toml" : ".claude.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, agent === "codex" ? toml : json);
    for (const cwd of ["other", "another"]) {
      await installAgent({ ...options, cwd });
      expect(await fs.readFile(file, "utf8")).toContain(roots);
    }
    await installAgent({ ...options, roots: "C:/new" });
    expect(await fs.readFile(file, "utf8")).toContain("C:/new");
  });

  it("only removes a Codex skill matching a known release", async () => {
    const breadcrumbsHome = path.join(homeDir, "other-home");
    const options = { homeDir, agent: "codex" as const, breadcrumbsHome };
    const active = "0.9.9";
    const skill = path.join("skills", "breadcrumbs", "SKILL.md");
    const source = path.join(homePaths(breadcrumbsHome).release(active), skill);
    const copy = path.join(homeDir, ".codex", skill);
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, "active release");
    await writeInstallState(breadcrumbsHome, { schema: 1, active, operationId: "test", integrations: [] });
    await installAgent(options);
    await fs.writeFile(copy, "manual edit");
    await expect(uninstallAgent(options)).rejects.toThrow(/modified/);
    expect(await fs.readFile(copy, "utf8")).toBe("manual edit");
    await fs.writeFile(copy, "active release");
    expect((await uninstallAgent(options)).changedFiles).toContain(copy);
  });

  it("uses the selected Hermes skill tag and rejects invalid versions before mutation", async () => {
    const commandRunner = vi.fn<CommandRunner>();
    const options = { homeDir, launcher, agent: "hermes" as const, skillSource: homeDir, commandRunner };
    const manifest = path.join(homeDir, "package.json");
    await fs.writeFile(manifest, JSON.stringify({ version: "../other" }));
    await expect(installAgent(options)).rejects.toThrow(/version/);
    expect(commandRunner).not.toHaveBeenCalled();
    await fs.writeFile(manifest, JSON.stringify({ version: "0.9.9-rc.2" }));
    commandRunner.mockImplementation(async (_, args) => ({
      stdout: args[0] === "skills" ? "No skills installed.\n" : commandRunner.mock.calls.length === 5
        ? "NAME STATUS\nbreadcrumbs enabled\n" : "No MCP servers configured.\n",
      stderr: ""
    }));
    await installAgent(options);
    expect(commandRunner.mock.calls[2][1][2]).toContain("/v0.9.9-rc.2/skills/breadcrumbs/SKILL.md");
  });

  it("copies the selected skill", async () => {
    const skill = path.join("skills", "breadcrumbs", "SKILL.md");
    await fs.mkdir(path.dirname(path.join(homeDir, skill)), { recursive: true });
    await fs.writeFile(path.join(homeDir, skill), "active release");
    await installAgent({ agent: "codex", homeDir, launcher, skillSource: homeDir });
    expect(await fs.readFile(path.join(homeDir, ".codex", skill), "utf8")).toBe("active release");
  });

  it("keeps the launcher a single Hermes argument", async () => {
    const calls: string[][] = [];
    await installAgent({ homeDir, launcher, roots, agent: "hermes", mcpOnly: true,
      commandRunner: async (_, args) => {
        calls.push(args);
        return { stdout: calls.length === 3 ? "NAME STATUS\nbreadcrumbs enabled\n" : "No MCP servers configured.\n", stderr: "" };
      }
    });
    expect(calls[1]).toEqual(["mcp", "add", "breadcrumbs", "--command", process.execPath,
      "--env", `PROJECT_PROGRESS_ROOTS=${roots}`, "--args", launcher, "mcp"]);
  });
});
