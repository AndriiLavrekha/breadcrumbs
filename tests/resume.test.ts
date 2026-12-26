import { describe, expect, it, vi } from "vitest";
import * as checkpoint from "../src/hook/checkpoint.js";
import { parseProjectSummary } from "../src/mcp/markdown.js";
import { foldDoneSection } from "../src/mcp/writer.js";
import { compactTasks } from "../src/compact.js";
import { sha256 } from "../src/hash.js";

const snapshot = "Investigate the pending report in project notes. ".repeat(27).trim();
const note = `---
project: 007
index_progress: false
status: done
gate_tests: failing
handoff: interrupted
base_commit: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
---
## Resume Snapshot
${snapshot}

## Next Action
Run checks.

## Blockers
Waiting.

## Remaining Work
- [ ] Review
`;

describe("resumable notes", () => {
  it.each([
    { count: 500, name: "short", kept: 10 },
    { count: 8, name: "界".repeat(120), kept: 2 },
    { count: 3, name: "small", kept: 3 }
  ])("bounds structured drift for $count files without shortening the warning", async ({ count, name, kept }) => {
    const { buildResume } = await import("../src/resume.js");
    const files = Array.from({ length: count }, (_, i) => name + "-" + i + ".ts");
    const spy = vi.spyOn(checkpoint, "resolveDrift").mockReturnValue({
      kind: "ahead", commitsBehind: 1, head: "b".repeat(40), branch: "main", files
    });
    try {
      const result = await buildResume(note, "missing/project-progress/Progress.md");
      const commit = result.drift.commit;
      if (commit?.kind !== "ahead") throw new Error("Expected an ahead checkpoint.");
      expect(commit.files).toEqual(files.slice(0, kept));
      expect(Buffer.byteLength(JSON.stringify(commit.files))).toBeLessThanOrEqual(1024);
      expect(commit).toMatchObject({ totalFiles: count, filesTruncated: kept < count });
      expect(result.warnings[0]).toContain("Verify Next Action still applies before acting.");
      if (count === 500) {
        expect(result.warnings[0]).toContain("(+490 more)");
        expect(JSON.stringify(result)).not.toContain(files[499]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("preserves project labels, gate values, interruption and cache policy", () => {
    expect(parseProjectSummary(note)).toMatchObject({
      project: "007", gates: { tests: "failing" }, handoff: "interrupted", indexProgress: false
    });
    expect(parseProjectSummary(note.replace("007", "FALSE")).project).toBe("FALSE");
  });

  it("keeps legacy evidence readable but flags its unconfirmed result", async () => {
    const { buildResume } = await import("../src/resume.js");
    const legacy = 'gate_tests_evidence: {"label":"Unit tests","at":"2026-01-01"}';
    const result = await buildResume("---\ngate_tests: done\n" + legacy + "\n---\n", "missing/Progress.md");
    expect(result.evidence.tests).toMatchObject({ label: "Unit tests", stale: true });
    expect(result.warnings.join(" ")).toMatch(/tests evidence.*result/i);
  });

  it("keeps indented evidence attached to an archived item", () => {
    const item = "- [x] Verified build\n  Evidence: test output";
    const next = "- [x] " + "z".repeat(2765);
    expect(foldDoneSection(item + "\n" + next)).toEqual({ archived: item.split("\n"), kept: next });
    const lone = "- [x] Reviewed\n  " + "a".repeat(3000);
    expect(foldDoneSection(lone)).toEqual({ kept: lone, archived: [] });
  });

  it("keeps prose-only tasks even when three newer sections are done", () => {
    const text = "## Waiting\nPending release\n" + ["One", "Two", "Three"].map(h => "## " + h + "\n- [x] ok\n").join("");
    expect(compactTasks(text).moved).toEqual([]);
  });

  it("preserves managed tasks, including completed dependencies, during compaction", () => {
    const keyed = "- [x] [A] Ready <!-- bc owner=lead -->";
    const text = keyed + "\n" + Array.from({length: 12}, (_, i) => "- [x] " + i).join("\n");
    expect(compactTasks(text).kept).toContain(keyed);
  });

  it("requires a review of contradictory worker decisions", async () => {
    const { readTasks } = await import("../src/tasks.js");
    const tasks = readTasks("- [ ] [T] Fix <!-- bc owner=lead -->\n  - Return a · ok · decision yes\n  - Return b · ok · decision no\n");
    expect(tasks[0]).toMatchObject({ reviewRequired: true });
  });

  it("shows truncation, revision and complete requested text with checks", async () => {
    const { buildResume } = await import("../src/resume.js");
    const result = await buildResume(note, "missing/project-progress/Progress.md", "Resume Snapshot");
    expect(result).toMatchObject({ revision: sha256(note), gates: { tests: "failing" }, handoff: "interrupted",
      truncatedFields: ["resumeSnapshot"], sectionContent: snapshot, lengths: { resumeSnapshot: 1322 } });
    expect(result.resumeSnapshot).toHaveLength(1000);
    expect(result.warnings.join(" ")).toMatch(/failing/);
    expect(result.warnings.join(" ")).toMatch(/unchecked/);
    expect(result.warnings.join(" ")).toMatch(/blocker/i);
  });
});
