import { execFileSync, execSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { toolDefinitions } from "../../src/mcp/server.js";

describe("offline npm distribution", () => {
  it("ships documented files and a working CLI, MCP server and Codex setup", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs release "));
    try {
      const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
      const home = path.join(dir, "home");
      const project = path.join(dir, "project");
      const cache = path.join(dir, "cache");
      const env: NodeJS.ProcessEnv = {
        ...process.env, HOME: home, USERPROFILE: home, AWESOME_PROGRESS_TRACKER_HOME: home,
        PROJECT_PROGRESS_ROOTS: project, npm_config_cache: cache, npm_config_offline: "true"
      };
      delete env.BREADCRUMBS_HOME;
      const [packed] = JSON.parse(execSync("npm pack --ignore-scripts --json", {
        env: { ...env, npm_config_pack_destination: dir }, encoding: "utf8", timeout: 15000
      }));
      expect(packed.filename).toBe(`andriilavrekha-breadcrumbs-${pkg.version}.tgz`);
      const files = packed.files.map(({ path }: { path: string }) => path);
      for (const component of [
        ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", "commands/init.md",
        ".codex-plugin/plugin.json", "dist/src/launcher.js", "dist/src/mcp/THIRD-PARTY-NOTICES.txt"
      ]) {
        expect(files, "Missing package component " + component).toContain(component);
      }
      for (const file of ["README.md", "MANUAL_TESTING.md", "TESTING.md", "RELEASE_CHECKLIST.md", "WORKFLOWS.md"]) {
        expect(files).toContain(file);
        const markdown = await fs.readFile(file, "utf8");
        for (const [, target] of markdown.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]+)?\)/g)) {
          expect(files, file + " links to " + target).toContain(target.replace(/^\.\//, ""));
        }
        const packagedPath = /(?:`(?:\.\/)?|node )((?:dist\/src|agent-instructions|skills|commands|hooks|\.agents\/plugins|\.codex-plugin|\.claude-plugin)\/[\w./-]+\.(?:md|js|json)|\.mcp(?:\.codex)?\.json)\b/g;
        for (const [snippet, rel] of markdown.matchAll(packagedPath)) {
          expect(files, file + " refers to " + snippet).toContain(rel);
        }
      }
      await fs.rename(path.join(dir, packed.filename), path.join(dir, "candidate.tgz"));
      execSync("npm install --prefix . --offline --ignore-scripts --omit=dev --no-audit --no-fund ./candidate.tgz", {
        cwd: dir, env, timeout: 20000
      });
      const cli = path.join(dir, "node_modules", pkg.name, pkg.bin.breadcrumbs);
      const install = execFileSync(process.execPath, [cli, "install", "-g", "codex", "--roots", project, "--verify"], {
        cwd: dir, env, encoding: "utf8", timeout: 10000
      });
      expect(install).toContain("doctor_ok: true");
      const launcher = path.join(home, ".breadcrumbs", "bin", "launcher.mjs");
      expect((await fs.stat(launcher)).isFile()).toBe(true);
      expect(await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8")).toContain(JSON.stringify(launcher));

      await fs.rm(path.join(dir, "node_modules"), { recursive: true });
      await fs.rm(cache, { recursive: true, force: true });
      await fs.mkdir(project, { recursive: true });
      const run = (args: string[], input?: string) => execFileSync(process.execPath, [launcher, ...args], {
        cwd: project, env, input, encoding: "utf8", timeout: 10000
      });
      const installed = run(["status", "-g", "codex"]);
      expect(installed).toContain("mcp_configured: true");
      expect(installed).toContain(`active_version: ${pkg.version}`);
      const request = (method: string, params = {}) => {
        const response = JSON.parse(run(["mcp"], JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"));
        expect(response.error).toBeUndefined();
        expect(response.result.isError).not.toBe(true);
        return response.result;
      };
      run(["init", project, "--project", "ReleaseFixture"]);
      const resume = JSON.parse(run(["resume", project, "--json"]));
      expect(resume.project).toBe("ReleaseFixture");
      expect(resume.revision).toMatch(/^[a-f0-9]{64}$/);
      run(["task", "add", project, "--id", "smoke", "--title", "Check handoff"]);
      expect(JSON.parse(run(["tasks", project, "--ready", "--json"])).items[0].id).toBe("smoke");
      const handshake = request("initialize", {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "release-test", version: "1" }
      });
      expect(handshake.serverInfo).toMatchObject({ name: "breadcrumbs", version: pkg.version });
      const tools = request("tools/list").tools.map(({ name }: { name: string }) => name).sort();
      expect(tools).toHaveLength(6);
      expect(tools).toEqual(toolDefinitions.map(({ name }) => name).sort());
      const call = (name: string, args: object) => request("tools/call", { name, arguments: args }).structuredContent;
      expect(call("list_projects", {}).items).toMatchObject([{ project: "ReleaseFixture" }]);
      const update = { project: "ReleaseFixture", section: "Next Action", content: "Check packed client" };
      const saved = call("update_project_progress", { ...update, expectedRevision: resume.revision, gates: { tests: "failing" } });
      expect(saved.updated).toBe(true);
      expect(call("read_project_progress", { project, expectedRevision: saved.revision })).toMatchObject({
        gates: { tests: "failing" }, revision: saved.revision
      });
      expect(call("read_project_progress", { project }).nextAction).toBe(update.content);
      run(["uninstall", "-g", "codex"]);
      const status = run(["status", "-g", "codex"]);
      for (const key of ["mcp_configured", "bootstrap_installed", "skill_installed"]) expect(status).toContain(key + ": false");
      expect(await fs.readFile(path.join(project, "project-progress/Progress.md"), "utf8")).toContain(update.content);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 60000);
});
