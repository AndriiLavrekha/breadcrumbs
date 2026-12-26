import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { listProjectTrackingStates, projectStatePath, readProjectTrackingState, setProjectTrackingState } from "../src/project-state.js";

describe("project tracking state file safety", () => {
  it("preserves concurrent opt-outs for different projects", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-state-race-"));
    await Promise.all(["a", "b", "c"].map((name) => setProjectTrackingState(name, "opted-out", { homeDir })));
    expect(await listProjectTrackingStates({ homeDir })).toHaveLength(3);
  });

  it.each([[null], [[]], [{ bad: null }]])("preserves malformed projects %j", async (projects) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-state-shape-"));
    const original = JSON.stringify({ schemaVersion: 1, projects });
    await fs.writeFile(projectStatePath({ homeDir }), original);
    await expect(setProjectTrackingState("demo", "opted-out", { homeDir })).rejects.toThrow(/unchanged/);
    expect(await fs.readFile(projectStatePath({ homeDir }), "utf8")).toEqual(original);
  });

  it("reports corrupt preferences and never replaces them", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-state-corrupt-"));
    const file = projectStatePath({ homeDir });
    await fs.writeFile(file, '{"schemaVersion":1,"projects":{"a', "utf-8");

    await expect(readProjectTrackingState("C:/repo/demo", { homeDir })).rejects.toThrow(/unchanged/);
    await expect(setProjectTrackingState("C:/repo/demo", "opted-out", { homeDir })).rejects.toThrow(/unchanged/);
    expect(await fs.readFile(file, "utf8")).toBe('{"schemaVersion":1,"projects":{"a');
    expect((await fs.readdir(homeDir)).sort()).toEqual(["project-state.json"]);
  });
});
