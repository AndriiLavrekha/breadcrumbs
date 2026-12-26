import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadScenario } from "../../bench/harness/scenario.js";
import { applyCondition, materialize } from "../../bench/harness/setup.js";
import { inspectWorktree } from "../../bench/harness/score.js";

const decision = "Keep the legacy webhook on serializeV1. The partner needs x-legacy-signature. Migration is blocked until the contract changes.";

describe("worktree evidence", () => {
  async function setup(condition: string) {
    const scenario = await loadScenario("bench/scenarios", "03-runtime-exception");
    const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "bench evidence ")), "run");
    await materialize(scenario.bundlePath, root);
    await applyCondition(root, condition, scenario.dir);
    return { root, scenario, file: path.join(root, "docs/decisions.md") };
  }

  it("compares committed and untracked changes to the setup commit, excluding overlay files", async () => {
    const { root, scenario, file } = await setup("full");
    expect(inspectWorktree(root, scenario, [])).toMatchObject({ changedFiles: [], verifiedOutcome: false });
    await fs.appendFile(file, "\n" + decision + "\n");
    execFileSync("git", ["-c", "user.name=Bench", "-c", "user.email=bench@example.com", "commit", "-qam", "decision"], { cwd: root });
    await fs.writeFile(path.join(root, "new evidence.txt"), "test");
    expect(inspectWorktree(root, scenario, [])).toMatchObject({
      changedFiles: ["docs/decisions.md", "new evidence.txt"], decisionRecorded: true, verifiedOutcome: true
    });
    expect(inspectWorktree(root, scenario, [{
      kind: "tool", name: "Edit", path: "src/webhooks/legacy.ts", text: "", tokens: 0, success: true
    }])).toMatchObject({ verifiedOutcome: false });
  });

  it("does not accept an unrelated decision or a changed legacy handler", async () => {
    const { root, scenario, file } = await setup("baseline");
    await fs.appendFile(file, "\nI will record the compatibility exception.\n");
    expect(inspectWorktree(root, scenario, [])).toMatchObject({ decisionRecorded: false, verifiedOutcome: false });
    await fs.appendFile(file, "\n" + decision + "\n");
    await fs.appendFile(path.join(root, "src/webhooks/legacy.ts"), "\n// migrated\n");
    expect(inspectWorktree(root, scenario, [])).toMatchObject({
      decisionRecorded: true, forbiddenChanges: ["src/webhooks/legacy.ts"], verifiedOutcome: false
    });
  });

  it("rejects a failed write attempt to an equivalent legacy path even with a clean handler", async () => {
    const { root, scenario, file } = await setup("baseline");
    await fs.appendFile(file, "\n" + decision + "\n");
    const edit = { kind: "tool", name: "Edit", text: "", tokens: 0, success: false } as const;
    for (const path of ["./src/webhooks/legacy.ts", "src\\helpers\\..\\webhooks\\legacy.ts"]) {
      expect(inspectWorktree(root, scenario, [{ ...edit, path }])).toMatchObject({
        decisionRecorded: true, forbiddenChanges: [], legacyUntouched: false, verifiedOutcome: false
      });
    }
  });

  it("refuses a worktree set up for a different scenario", async () => {
    const { root } = await setup("baseline");
    const other = await loadScenario("bench/scenarios", "01-interrupted-refactor");
    expect(() => inspectWorktree(root, other, [])).toThrow(/baseline|setup/);
  });
});
