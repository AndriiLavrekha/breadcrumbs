import { describe, expect, it } from "vitest";
import path from "node:path";
import { DEFAULT_DISCOVERY_EXCLUDES, discoverProjects, discoverProjectsWithDiagnostics } from "../../src/mcp/discovery.js";

describe("discoverProjects", () => {
  it("skips marked fixture trees without excluding every tests directory", async () => {
    expect(await discoverProjects({ projectRoots: ["tests", "templates", "bench"], exclude: DEFAULT_DISCOVERY_EXCLUDES })).toEqual([]);
    const direct = await discoverProjects({ projectRoots: ["tests/fixtures"], exclude: DEFAULT_DISCOVERY_EXCLUDES });
    expect(direct.some((project) => project.project === "Valid Fixture")).toBe(true);
    expect(direct.some((project) => project.sensitivity === "sensitive")).toBe(false);
  });

  it("finds project progress files under configured roots", async () => {
    const projects = await discoverProjects({
      projectRoots: ["tests/fixtures"],
      exclude: [".git", "node_modules"]
    });

    const valid = projects.find((project) => project.project === "Valid Fixture");

    expect(valid).toBeDefined();
    expect(path.isAbsolute(valid!.progressPath)).toBe(true);
    expect(valid?.progressPath).toContain("tests");
    expect(valid?.progressPath).toContain("Progress.md");
  });

  it("reports skipped roots and uses practical default exclusions", async () => {
    const result = await discoverProjectsWithDiagnostics({
      projectRoots: ["tests/fixtures", "tests/missing-root"],
      exclude: DEFAULT_DISCOVERY_EXCLUDES
    });

    expect(DEFAULT_DISCOVERY_EXCLUDES).toEqual(expect.arrayContaining([".cache", ".venv", "dist"]));
    expect(result.projects.some((project) => project.project === "Valid Fixture")).toBe(true);
    expect(result.diagnostics.skippedRoots).toContain("tests/missing-root");
  });
});
