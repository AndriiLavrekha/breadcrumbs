import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { homePaths } from "../src/install-home.js";
import { ensureInstalled, SHIM_NAMES } from "../src/install-release.js";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "../src/package.js";

let root: string;
let paths: ReturnType<typeof homePaths>;
let release: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs home "));
  paths = homePaths(root);
  release = paths.release(PACKAGE_VERSION);
  return () => fs.rm(root, { recursive: true, force: true });
});

describe("ensureInstalled", () => {
  it("copies and hashes release files, writes shims and leaves an identical install untouched", async () => {
    const { changed } = await ensureInstalled({ root });
    const pkg = JSON.parse(await fs.readFile(path.join(release, "package.json"), "utf8"));
    expect(pkg.version).toBe(PACKAGE_VERSION);
    const manifest = path.join(release, "release.json");
    const files: Record<string, string> = {};
    for (const entry of await fs.readdir(release, { recursive: true })) {
      const file = path.join(release, entry);
      if (file !== manifest && (await fs.stat(file)).isFile()) {
        files[entry.replaceAll("\\", "/")] = createHash("sha256").update(await fs.readFile(file)).digest("hex");
      }
    }
    expect(files).toHaveProperty(["dist/src/cli.js"]);
    expect(JSON.parse(await fs.readFile(manifest, "utf8"))).toEqual({ version: PACKAGE_VERSION, files });
    expect(JSON.parse(await fs.readFile(paths.state, "utf8"))).toMatchObject({ active: PACKAGE_VERSION, integrations: [] });
    expect(await fs.readFile(paths.launcher)).toEqual(await fs.readFile(path.join(PACKAGE_ROOT, "dist/src/launcher.js")));
    expect(changed).toEqual(expect.arrayContaining([paths.state, paths.launcher, manifest, path.join(release, "package.json")]));
    expect(SHIM_NAMES).toEqual(["breadcrumbs", "awesome-progress-tracker", "project-progress"]);
    for (const name of SHIM_NAMES) {
      const shim = path.join(paths.bin, name);
      expect(changed).toEqual(expect.arrayContaining([shim, shim + ".cmd"]));
      expect(await fs.readFile(shim + ".cmd", "utf8")).toBe('@node "%~dp0launcher.mjs" %*\r\n');
      expect(await fs.readFile(shim, "utf8")).toBe('#!/bin/sh\nexec node "$(dirname "$0")/launcher.mjs" "$@"\n');
      if (process.platform !== "win32") expect((await fs.stat(shim)).mode & 0o777).toBe(0o755);
    }
    const mtimes = () => Promise.all(changed.map(async (file) => (await fs.stat(file)).mtimeMs));
    const before = await mtimes();
    expect((await ensureInstalled({ root })).changed).toEqual([]);
    expect(await mtimes()).toEqual(before);
  });

  it("discards interrupted staging and replaces incomplete releases before activation", async () => {
    const staging = path.join(paths.versions, ".staging-x");
    for (const dir of [staging, release]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "partial.txt"), "partial");
    }
    await ensureInstalled({ root });
    await expect(fs.stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.join(release, "partial.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await fs.readFile(paths.state, "utf8")).active).toBe(PACKAGE_VERSION);
    await fs.access(path.join(release, "release.json"));
  });

  it("keeps a different active version without writing any binaries", async () => {
    const state = JSON.stringify({ schema: 1, active: "0.0.1", integrations: [], operationId: "old" });
    await fs.mkdir(paths.release("0.0.1"), { recursive: true });
    await fs.writeFile(paths.state, state);
    expect(await ensureInstalled({ root })).toMatchObject({ activeVersion: "0.0.1", changed: [] });
    expect(await fs.readFile(paths.state, "utf8")).toBe(state);
    await expect(fs.stat(paths.bin)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readdir(paths.versions)).toEqual(["0.0.1"]);
  });

  it("preserves unreadable state and stops before cleanup", async () => {
    await fs.writeFile(paths.state, "{");
    await expect(ensureInstalled({ root })).rejects.toThrow(/state\.json.*left unchanged/);
    expect(await fs.readFile(paths.state, "utf8")).toBe("{");
    expect(await fs.readdir(root)).toEqual(["state.json"]);
  });

  it("never publishes an incomplete package or activates it on retry", async () => {
    const packageRoot = path.join(root, "bad package");
    await fs.mkdir(packageRoot);
    await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: PACKAGE_VERSION, files: ["dist/src"] }));
    await expect(ensureInstalled({ root, packageRoot })).rejects.toThrow();
    await expect(fs.stat(paths.state)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(release)).rejects.toMatchObject({ code: "ENOENT" });
    await ensureInstalled({ root });
    await fs.access(path.join(release, "dist/src/cli.js"));
  });

  it("rejects unsafe versions before removing anything", async () => {
    await fs.mkdir(paths.versions);
    await fs.mkdir(paths.bin);
    await expect(ensureInstalled({ root, version: "../bin" })).rejects.toThrow(/version/i);
    await fs.access(paths.bin);
  });
});

describe("standalone launcher", () => {
  function run(command: string, input = "") {
    return spawnSync(process.execPath, [paths.launcher, command], {
      cwd: os.tmpdir(), encoding: "utf8", input, timeout: 5000,
      env: { ...process.env, HOME: root, USERPROFILE: root, BREADCRUMBS_HOME: root }
    });
  }

  it("forwards CLI arguments, MCP frames and command failures", async () => {
    await ensureInstalled({ root });
    expect(run("help")).toMatchObject({ status: 0, stdout: expect.stringContaining("Usage:") });
    const mcp = run("mcp", JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" }
      }
    }) + "\n");
    expect(mcp.status).toBe(0);
    expect(JSON.parse(mcp.stdout).result.serverInfo.version).toBe(PACKAGE_VERSION);
    const bogus = run("bogus");
    expect(bogus.status).toBe(1);
    expect(bogus.stderr).toContain("Unknown command: bogus");
    expect(bogus.stderr).not.toMatch(/Breadcrumbs launcher:|breadcrumbs\.tgz/);
  });

  it("reports missing or invalid state and broken CLI modules only on stderr", async () => {
    await ensureInstalled({ root });
    const cli = path.join(release, "dist/src/cli.js");
    const state = JSON.parse(await fs.readFile(paths.state, "utf8"));
    function checkFailure() {
      const result = run("help");
      expect(result).toMatchObject({ status: 1, stdout: "", stderr: expect.stringMatching(/^Breadcrumbs launcher: /) });
      expect(result.stderr).toContain("npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install");
    }
    await fs.unlink(paths.state);
    checkFailure();
    await fs.writeFile(paths.state, JSON.stringify({ ...state, integrations: [{}] }));
    checkFailure();
    await fs.writeFile(paths.state, JSON.stringify(state));
    await fs.unlink(cli);
    checkFailure();
    await fs.writeFile(cli, "export const other = 1;");
    checkFailure();
  });
});
