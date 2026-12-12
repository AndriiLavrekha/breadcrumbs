import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { discoverProjects } from "../dist/src/mcp/discovery.js";

// Run after npm run build. Time the scan separately from fixture creation.
const root = await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-scale-"));
const readdir = fs.readdir;
try {
  for (let group = 0; group < 20; group++) {
    await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const name = `p${group * 50 + i}`;
      const dir = path.join(root, String(group), name, "project-progress");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "Progress.md"), `---\nproject: ${name}\n---\n## Next Action\nResume.\n`);
    }));
  }
  for (const scenario of ["single", "overlap", "slow"]) {
    const projectRoots = scenario === "single" ? [root] : [root, root, path.join(root, "1")];
    let reads = 0;
    fs.readdir = async (dir, options) => {
      reads++;
      if (scenario === "slow" && path.basename(dir).startsWith("p")) await delay(5);
      return readdir(dir, options);
    };
    const start = performance.now();
    const projects = await discoverProjects({ projectRoots, exclude: [] });
    const ms = Math.round(performance.now() - start);
    const unique = new Set(projects.map((project) => project.progressPath)).size;
    assert.equal(unique, 1000);
    assert.equal(projects.length, unique);
    assert.equal(reads, 1021);
    console.log(JSON.stringify({ scenario, ms, reads, unique, duplicates: projects.length - unique,
      rssMiB: Math.round(process.memoryUsage().rss / 1048576) }));
  }
} finally {
  fs.readdir = readdir;
  await fs.rm(root, { recursive: true, force: true });
}
