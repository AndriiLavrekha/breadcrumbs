import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  enroll, homePaths, profileId, readInstallState, resolveInstallHome, writeInstallState,
  type InstallState, type Integration
} from "../src/install-home.js";

const state: InstallState = { schema: 1, active: "0.10.0-rc.1", operationId: "first", integrations: [] };

const entry: Integration = { host: "codex", profile: "H", scope: "user", component: "mcp", owner: "managed-file" };

describe("installation home", () => {
  it("uses explicit, environment and default homes in order", () => {
    expect(resolveInstallHome({ breadcrumbsHome: "X" })).toBe("X");
    expect(resolveInstallHome({ env: { BREADCRUMBS_HOME: "Y" }, homeDir: "H" })).toBe("Y");
    expect(resolveInstallHome({ env: {}, homeDir: "H" })).toBe(path.join("H", ".breadcrumbs"));
    expect(resolveInstallHome({ env: { HOME: "H", USERPROFILE: "U" } })).toBe(path.join("H", ".breadcrumbs"));
    expect(resolveInstallHome({ env: { USERPROFILE: "U" } })).toBe(path.join("U", ".breadcrumbs"));
    expect(() => resolveInstallHome({ env: {} })).toThrow(/home directory/);
  });

  it("places launchers and releases under the root", () => {
    const paths = homePaths("my home");
    expect(paths.launcher).toBe(path.join("my home", "bin", "launcher.mjs"));
    expect(paths.release("0.10.0")).toBe(path.join("my home", "versions", "0.10.0"));
  });

  it("identifies each host profile with forward slashes", () => {
    expect(profileId("claude", "H")).toBe("H/.claude");
    expect(profileId("codex", "H")).toBe("H/.codex");
    expect(profileId("hermes", "H", { HERMES_HOME: "Z" })).toBe("Z");
    expect(profileId("hermes", "H", {})).toBe("active");
  });

  it("replaces only the matching registration and appends other integrations", () => {
    const other = { ...entry, profile: "Z" };
    const replacement: Integration = { ...entry, owner: "host-registration" };
    const both = enroll(enroll(state, entry), other);
    expect(enroll(both, replacement).integrations).toEqual([replacement, other]);
  });
});

describe("installation state", () => {
  let temp: string;
  let root: string;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-state-"));
    root = path.join(temp, "new home");
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  it("creates missing state and leaves identical bytes untouched", async () => {
    expect(await readInstallState(root)).toEqual({ kind: "missing" });
    expect(await writeInstallState(root, state)).toBe(true);
    expect(await readInstallState(root)).toEqual({ kind: "ok", state });
    const file = homePaths(root).state;
    await fs.utimes(file, 100, 100);
    expect(await writeInstallState(root, { ...state })).toBe(false);
    expect((await fs.stat(file)).mtimeMs).toBe(100000);
  });

  it("keeps the active 0.10.0 launcher readable when new hosts enroll", async () => {
    const hosts = [{ ...entry, host: "agy" }, { ...entry, host: "grok" }] as const;
    const mixed = { ...state, active: "0.10.0", integrations: [entry, ...hosts] };
    await writeInstallState(root, mixed);
    const saved = JSON.parse(await fs.readFile(homePaths(root).state, "utf8"));
    expect(saved.integrations).toEqual([entry]);
    expect(await readInstallState(root)).toEqual({ kind: "ok", state: mixed });
    expect(await writeInstallState(root, mixed)).toBe(false);
    const upgraded = { ...mixed, active: "0.11.0" };
    await writeInstallState(root, upgraded);
    expect(JSON.parse(await fs.readFile(homePaths(root).state, "utf8"))).toEqual(upgraded);
  });

  const verified = { version: "0.10.0", at: "2026-12-14", outcome: "restart-required", action: "restart" } as const;

  it("keeps extra fields alongside valid integration metadata", async () => {
    const integration = { ...entry, digest: "abc", lastVerified: verified, extra: true };
    const extended = { ...state, previous: "0.9.0", integrations: [integration], extra: 1 };
    await fs.writeFile(homePaths(temp).state, JSON.stringify(extended));
    expect(await readInstallState(temp)).toEqual({ kind: "ok", state: extended });
  });

  it.each([
    "{not json", JSON.stringify({ ...state, schema: 2 }), '{"schema":1}',
    JSON.stringify({ ...state, active: "../outside" }), JSON.stringify({ ...state, integrations: {} }),
    JSON.stringify({ ...state, additionalIntegrations: [null] }), JSON.stringify({ ...state, operationId: 1 }), JSON.stringify({ ...state, previous: false }),
    ...[
      null, {}, { ...entry, host: "other" }, { ...entry, profile: 1 }, { ...entry, scope: "project" },
      { ...entry, component: "unknown" }, { ...entry, owner: "other" }, { ...entry, digest: false },
      { ...entry, lastVerified: null }, { ...entry, lastVerified: {} },
      { ...entry, lastVerified: { ...verified, outcome: "unknown" } },
      { ...entry, lastVerified: { ...verified, action: 1 } }
    ].map((invalid) => JSON.stringify({ ...state, integrations: [invalid] }))
  ])("preserves unreadable state %s", async (content) => {
    const file = homePaths(temp).state;
    await fs.writeFile(file, content);
    expect((await readInstallState(temp)).kind).toBe("unreadable");
    await expect(writeInstallState(temp, state)).rejects.toThrow(/state\.json.*left unchanged/);
    expect(await fs.readFile(file)).toEqual(Buffer.from(content));
  });
});
