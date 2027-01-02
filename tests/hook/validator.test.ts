import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkProgressHealth, findSecretLabels, summarizeProblems, validateProgressFile } from "../../src/hook/validator.js";

describe("validateProgressFile", () => {
  it("returns no errors for the valid fixture", async () => {
    const errors = await validateProgressFile(
      "tests/fixtures/valid-project/project-progress/Progress.md"
    );
    expect(errors).toEqual([]);
  });

  it("flags missing frontmatter, missing sections, and secret-like values", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-validator-"));
    const file = path.join(dir, "Progress.md");
    await fs.writeFile(file, "---\nproject: X\n---\n\n## Next Action\n\npassword: hunter2\n", "utf-8");

    const errors = await validateProgressFile(file);

    expect(errors.some((error) => error.startsWith("Missing required frontmatter"))).toBe(true);
    expect(errors.some((error) => error.startsWith("Missing required section"))).toBe(true);
    expect(errors.some((error) => error.includes("secret-like"))).toBe(true);
  });

  it("flags secret-like values in the other progress markdown files", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-validator-secret-"));
    const validDir = "tests/fixtures/valid-project/project-progress";
    for (const name of await fs.readdir(validDir)) {
      await fs.copyFile(path.join(validDir, name), path.join(dir, name));
    }
    const file = path.join(dir, "Progress.md");
    expect(await validateProgressFile(file)).toEqual([]);

    await fs.writeFile(path.join(dir, "Session Log.md"), "## Log\n\npassword = hunter2pass\n", "utf-8");

    expect(await validateProgressFile(file)).toEqual(["Found secret-like value: generic password assignment (Session Log.md)"]);
  });

  it("reports one error per secret kind even when several files contain it", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-validator-secret2-"));
    const validDir = "tests/fixtures/valid-project/project-progress";
    for (const name of await fs.readdir(validDir)) {
      await fs.copyFile(path.join(validDir, name), path.join(dir, name));
    }
    await fs.appendFile(path.join(dir, "Progress.md"), "\npassword: one\n", "utf-8");
    await fs.writeFile(path.join(dir, "Tasks.md"), "password: two\n", "utf-8");

    const errors = await validateProgressFile(path.join(dir, "Progress.md"));

    expect(errors.filter((error) => error.includes("generic password assignment"))).toHaveLength(1);
  });

  it("reports when the progress file is missing", async () => {
    const errors = await validateProgressFile("tests/fixtures/does-not-exist/Progress.md");
    expect(errors[0]).toContain("Progress file not found");
  });

  it("detects additional secret kinds and skips placeholder passwords", () => {
    expect(findSecretLabels("AKIAIOSFODNN7EXAMPLE")).toEqual(["AWS access key"]);
    expect(findSecretLabels("github_pat_11AAAAAA00000000000000_abcdefghijklmnop")).toEqual(["GitHub token"]);
    expect(findSecretLabels("xoxb-1234567890-abcdef")).toEqual(["Slack token"]);
    expect(findSecretLabels("AIzaSyA12345678901234567890123456789012")).toEqual(["Google API key"]);
    expect(findSecretLabels("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual(["private key"]);
    expect(findSecretLabels("password: none\npassword: <redacted>\npassword: \"\"\npassword: $DB_PASS\npassword: ***")).toEqual([]);
    expect(findSecretLabels("password: one")).toEqual(["generic password assignment"]);
    expect(findSecretLabels("password: two")).toEqual(["generic password assignment"]);
  });
});

describe("summarizeProblems", () => {
  it("lists the first three problems and names the command", () => {
    expect(summarizeProblems(["a", "b", "c", "d"], "node cli.js compact .")).toBe(
      "Progress file problems: a; b; c (+1 more). Preview the cleanup with `node cli.js compact .`, then add --write."
    );
  });

  it("omits the command when none applies", () => {
    expect(summarizeProblems(["a"], undefined)).toBe("Progress file problems: a.");
  });

  it("gives an agent prompt when the fix is an edit, not a compact", () => {
    const text = summarizeProblems(["Progress.md is 16 KB after compact (budget 16 KB); shorten long sections"], undefined, true);
    expect(text).toContain("ask the agent:");
    expect(text).toContain("Session Log.md");
  });
});

describe("checkProgressHealth", () => {
  async function folder(files: Record<string, string>): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-health-"));
    for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(dir, name), content, "utf-8");
    return dir;
  }

  it("is silent for the valid fixture", async () => {
    expect(await checkProgressHealth("tests/fixtures/valid-project/project-progress")).toEqual([]);
  });

  it("reports what compact would move and what only an edit can fix", async () => {
    // Checkouts with core.autocrlf=true give this fixture CRLF endings.
    const valid = (await fs.readFile("tests/fixtures/valid-project/project-progress/Progress.md", "utf-8")).replace(/\r\n/g, "\n");
    const longNext = `${"y".repeat(4100)}`;
    const dir = await folder({
      "Progress.md": `${valid.replace(/## Next Action\n\n[^\n]*/, `## Next Action\n\n${longNext}`)}\n## Historical Notes\n\n${"x".repeat(17 * 1024)}\n`,
      "Decisions.md": "# Decisions\n\n\u00e2\u20ac\u201d\n"
    });
    const findings = await checkProgressHealth(dir);
    expect(findings).toEqual([
      { message: "compact would move Progress.md 1 blocks", remedy: "compact" },
      { message: "garbled characters in Decisions.md (preview compact --repair-encoding)", remedy: "compact" },
      { message: "Progress.md Next Action is 4100 characters (budget 4000)", remedy: "edit" }
    ]);
  });

  describe("session log growth", () => {
    const logOf = (count: number, bodyLength: number): string => {
      const entries = Array.from({ length: count }, (_, i) => `## 2026-09-${String(i + 1).padStart(2, "0")}\n\n${"x".repeat(bodyLength)}\n`);
      return `# Session Log\n\n${entries.join("\n")}`;
    };
    const validProgress = async () =>
      (await fs.readFile("tests/fixtures/valid-project/project-progress/Progress.md", "utf-8")).replace(/\r\n/g, "\n");

    it("stays quiet when compact would move only a little routine growth", async () => {
      const dir = await folder({ "Progress.md": await validProgress(), "Session Log.md": logOf(21, 20) });
      expect(await checkProgressHealth(dir)).toEqual([]);
    });

    it("suggests compact once the movable history passes the byte threshold", async () => {
      const dir = await folder({ "Progress.md": await validProgress(), "Session Log.md": logOf(22, 5000) });
      expect(await checkProgressHealth(dir)).toEqual([{ message: "compact would move Session Log.md 2 blocks", remedy: "compact" }]);
    });
  });

  it("names every garbled file in one finding", async () => {
    const valid = (await fs.readFile("tests/fixtures/valid-project/project-progress/Progress.md", "utf-8")).replace(/\r\n/g, "\n");
    const garbled = "# Notes\n\n\u00e2\u20ac\u201d\n";
    const dir = await folder({ "Progress.md": valid, "Decisions.md": garbled, "Open Questions.md": garbled });
    expect(await checkProgressHealth(dir)).toEqual([
      { message: "garbled characters in Decisions.md, Open Questions.md (preview compact --repair-encoding)", remedy: "compact" }
    ]);
  });
});
