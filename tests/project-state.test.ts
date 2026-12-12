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

  it.each([[null], [[]], [{ bad: null }]])("recovers from malformed projects %j", async (projects) => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-state-shape-"));
    await fs.writeFile(projectStatePath({ homeDir }), JSON.stringify({ schemaVersion: 1, projects }));
    await setProjectTrackingState("demo", "opted-out", { homeDir });
    expect(await listProjectTrackingStates({ homeDir })).toMatchObject([{ state: "opted-out" }]);
  });

  it("treats a corrupt state file as unknown and recovers on the next write", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-state-corrupt-"));
    const file = projectStatePath({ homeDir });
    await fs.writeFile(file, '{"schemaVersion":1,"projects":{"a', "utf-8");

    expect((await readProjectTrackingState("C:/repo/demo", { homeDir })).state).toBe("unknown");

    await setProjectTrackingState("C:/repo/demo", "opted-out", { homeDir });
    expect((await readProjectTrackingState("C:/repo/demo", { homeDir })).state).toBe("opted-out");
    expect((await fs.readdir(homeDir)).sort()).toEqual(["project-state.json"]);
  });
});
