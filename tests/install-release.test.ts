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

  it("preserves the running package when its release marker is missing", async () => {
    await ensureInstalled({ root });
    const alias = path.join(root, "alias");
    await fs.symlink(release, alias, "junction");
    await fs.unlink(path.join(release, "release.json"));
    await expect(ensureInstalled({ root, packageRoot: alias })).rejects.toThrow(/reinstall.*external/i);
    await fs.access(path.join(release, "dist/src/cli.js"));
  });

  it("preserves a missing-marker active release on external reinstall until explicit repair", async () => {
    await ensureInstalled({ root });
    const sentinel = path.join(release, "recover-me");
    await fs.writeFile(sentinel, "still here");
    await fs.unlink(path.join(release, "release.json"));
    await expect(ensureInstalled({ root })).rejects.toThrow(/repair/i);
    expect(await fs.readFile(sentinel, "utf8")).toBe("still here");
    await fs.access(path.join(release, "dist/src/cli.js"));
  });

  it("preserves a preexisting incomplete release without state until replacement validates", async () => {
    await fs.mkdir(release, { recursive: true });
    await fs.writeFile(path.join(release, "recover-me"), "saved");
    await expect(ensureInstalled({ root, packageRoot: path.join(root, "bad") })).rejects.toThrow();
    expect(await fs.readFile(path.join(release, "recover-me"), "utf8")).toBe("saved");
    await ensureInstalled({ root });
    const [backup] = await fs.readdir(paths.backups);
    expect(await fs.readFile(path.join(paths.backups, backup, "recover-me"), "utf8")).toBe("saved");
  });

  it("verifies the entire staged release before first activation", async () => {
    const marker = path.join(release, "release.json");
    await fs.mkdir(release, { recursive: true });
    await fs.writeFile(marker, "{}");
    await expect(ensureInstalled({ root })).rejects.toThrow();
    await expect(fs.stat(paths.state)).rejects.toMatchObject({ code: "ENOENT" });
    await fs.unlink(marker);
    await ensureInstalled({ root });
    await fs.unlink(paths.state);
    const manifest = JSON.parse(await fs.readFile(marker, "utf8"));
    await fs.writeFile(marker, JSON.stringify({ ...manifest, version: "0.0.1" }));
    await expect(ensureInstalled({ root })).rejects.toThrow();
    await fs.writeFile(marker, JSON.stringify(manifest));
    const file = path.join(release, "README.md");
    const bytes = await fs.readFile(file);
    await fs.writeFile(file, "tampered");
    await expect(ensureInstalled({ root })).rejects.toThrow();
    await expect(fs.stat(paths.state)).rejects.toMatchObject({ code: "ENOENT" });
    await fs.writeFile(file, bytes);
    expect((await ensureInstalled({ root })).changed).toEqual([paths.state]);
  });

  it.skipIf(process.platform === "win32")("repairs shim permissions without rewriting or following symlinks", async () => {
    await ensureInstalled({ root });
    const shim = path.join(paths.bin, "breadcrumbs");
    await fs.chmod(shim, 0o600);
    const before = await fs.stat(shim);
    expect((await ensureInstalled({ root })).changed).toEqual([shim]);
    expect((await fs.stat(shim)).mtimeMs).toBe(before.mtimeMs);
    expect((await fs.stat(shim)).mode & 0o777).toBe(0o755);
    const target = path.join(root, "external");
    await fs.rename(shim, target);
    await fs.chmod(target, 0o600);
    await fs.symlink(target, shim);
    await expect(ensureInstalled({ root })).rejects.toThrow();
    expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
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
      expect(result.stderr).toContain("npx @andriilavrekha/breadcrumbs install");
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
