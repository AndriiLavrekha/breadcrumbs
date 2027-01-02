import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { compactProject } from "../src/cli.js";

async function fixture() {
  const targetDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-recover-"));
  const dir = path.join(targetDir, "project-progress");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "Progress.md"), "# Demo\n\n## Old history\n\nfirst move\n");
  const tasks = ["second move", "later", "recent", "today"].map((item) => `## ${item}\n\n- [x] closed\n`).join("\n");
  await fs.writeFile(path.join(dir, "Tasks.md"), tasks);
  return { targetDir, dir, write: true };
}

async function interrupt(dir: string, file: string) {
  const rename = fs.rename;
  const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === path.join(dir, file)) throw new Error("interrupted");
    return rename(from, to);
  });
  try {
    await expect(compactProject({ targetDir: path.dirname(dir), write: true })).rejects.toThrow("interrupted");
  } finally {
    spy.mockRestore();
  }
}

describe("archive recovery", () => {
  it("does not accept a missing archive after a first source was already shortened", async () => {
    const options = await fixture();
    await interrupt(options.dir, "Tasks.md");
    await fs.rename(path.join(options.dir, "Archive.md"), path.join(options.dir, "Manual backup.md"));
    await expect(compactProject(options)).rejects.toThrow(/manual/);
    expect(await fs.readFile(path.join(options.dir, "Tasks.md"), "utf8")).toContain("second move");
  });

  it("publishes a new archive only after writing its complete contents", async () => {
    const options = await fixture();
    const file = path.join(options.dir, "Archive.md");
    const write = fs.writeFile;
    const spy = vi.spyOn(fs, "writeFile").mockImplementation(async (destination, data, settings) => {
      if (String(data).startsWith("# Archive")) {
        await write(destination, "# Arch", settings);
        throw new Error("interrupted");
      }
      return write(destination, data, settings);
    });
    try {
      await expect(compactProject(options)).rejects.toThrow("interrupted");
    } finally {
      spy.mockRestore();
    }
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    await compactProject(options);
    expect(await fs.readFile(file, "utf8")).toContain("first move");
  });

  it("refuses to shorten a source if the archive was edited after interruption", async () => {
    const options = await fixture();
    await interrupt(options.dir, "Progress.md");
    const file = path.join(options.dir, "Archive.md");
    await fs.appendFile(file, "Manual archive edit\n");
    await expect(compactProject(options)).rejects.toThrow(/manual/);
    expect(await fs.readFile(file, "utf8")).toContain("Manual archive edit");
    expect(await fs.readFile(path.join(options.dir, "Progress.md"), "utf8")).toContain("first move");
  });

  it.each(["Progress.md", "Tasks.md"])("retries after interruption before writing %s", async (file) => {
    const options = await fixture();
    await interrupt(options.dir, file);
    await compactProject({ ...options, date: "2030-01-01" });
    const archive = await fs.readFile(path.join(options.dir, "Archive.md"), "utf8");
    expect(archive.match(/first move/g)).toHaveLength(1);
    expect(archive.match(/second move/g)).toHaveLength(1);
    expect((await compactProject(options)).written).toBe(false);
  });

  it("directs incompatible retries to the original CLI and preserves both copies", async () => {
    const { targetDir, dir } = await fixture();
    const { sha256 } = await import("../src/hash.js");
    const tasks = ["first", "later", "recent", "today"].map(name => "## " + name + "\n\nprose\n").join("\n");
    const archive = "# Archive\n\n## Compacted 2026-12-01\n\n### From Tasks.md\n\n#### first\n\nprose\n";
    const receipt = JSON.stringify({ before: null, after: sha256(archive),
      sources: { "Tasks.md": { before: sha256(tasks), after: sha256(tasks.slice(tasks.indexOf("## later"))) } } });
    const files = { "Tasks.md": tasks, "Archive.md": archive, "Progress.md": "# Demo\n", ".breadcrumbs-compact.json": receipt };
    for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(dir, file), text);
    await expect(compactProject({ targetDir, write: true })).rejects.toThrow(/original.*version/i);
    for (const [file, text] of Object.entries(files)) expect(await fs.readFile(path.join(dir, file), "utf8")).toBe(text);
  });

  it("does not overwrite manual edits during recovery", async () => {
    const options = await fixture();
    await interrupt(options.dir, "Tasks.md");
    const file = path.join(options.dir, "Tasks.md");
    const edited = (await fs.readFile(file, "utf8")) + "\n- [ ] manual edit\n";
    await fs.writeFile(file, edited);
    await expect(compactProject(options)).rejects.toThrow(/reconcil|manual/i);
    expect(await fs.readFile(file, "utf8")).toBe(edited);
  });

  it.each(["{", "[]", "null", '{"after":"x","sources":[]}'])("reports interrupted compaction for corrupt receipt %s", async (content) => {
    const options = await fixture();
    await fs.writeFile(path.join(options.dir, ".breadcrumbs-compact.json"), content, "utf-8");
    await expect(compactProject(options)).rejects.toThrow(/Interrupted compaction/);
  });
});
