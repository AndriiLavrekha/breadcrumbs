import { promises as fs } from "node:fs";
import path from "node:path";
import { readUtf8 } from "../fs-util.js";
import { parseProjectSummary } from "./markdown.js";
import { isIndexable, type ProjectSummary } from "./schema.js";

export interface DiscoveryConfig {
  projectRoots: string[];
  exclude: string[];
}

export const DEFAULT_DISCOVERY_EXCLUDES = [
  ".git",
  "node_modules",
  "vendor",
  ".cache",
  ".venv",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  "__pycache__",
  "venv",
  "coverage",
  "out",
  ".gradle",
  "Pods",
  "bin",
  "obj",
  ".turbo"
];

export function rootsFromEnv(value = process.env.PROJECT_PROGRESS_ROOTS): string[] {
  return (value ?? "")
    .split(";")
    .map((root) => root.trim())
    .filter((root) => root.length > 0);
}

export interface DiscoveryDiagnostics {
  skippedRoots: string[];
  unreadableDirectories: string[];
  unreadableFiles: string[];
}

export interface DiscoveryResult {
  projects: ProjectSummary[];
  diagnostics: DiscoveryDiagnostics;
}

function pathKey(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

export async function mapWithConcurrency<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await run(items[index]);
    }
  });
  await Promise.all(workers);
}

export async function discoverProjectsWithDiagnostics(config: DiscoveryConfig): Promise<DiscoveryResult> {
  const exclude = new Set(config.exclude);
  const diagnostics: DiscoveryDiagnostics = { skippedRoots: [], unreadableDirectories: [], unreadableFiles: [] };
  const projects: ProjectSummary[] = [];
  // Deduplicate using normalized keys while keeping case-preserved paths for output and diagnostics.
  const roots = new Map<string, { dir: string; raw: string }>();
  for (const root of config.projectRoots) {
    const resolved = path.resolve(root);
    const key = pathKey(resolved);
    if (!roots.has(key)) roots.set(key, { dir: resolved, raw: root });
  }
  const seen = new Set(roots.keys());
  let directories = [...roots.values()].map((entry) => entry.dir);

  // Limit the whole traversal, not each recursive branch independently.
  while (directories.length) {
    const next: string[] = [];
    await mapWithConcurrency(directories, 8, async (dir) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        diagnostics.unreadableDirectories.push(dir);
        const rootEntry = roots.get(pathKey(dir));
        if (rootEntry) diagnostics.skippedRoots.push(rootEntry.raw);
        return;
      }

      if (entries.some(entry => entry.name === ".breadcrumbs-ignore")) return;
      for (const entry of entries) {
        if (!entry.isDirectory() || exclude.has(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.name === "project-progress") {
          const progressPath = path.join(fullPath, "Progress.md");
          try {
            const project = parseProjectSummary(await readUtf8(progressPath), progressPath);
            if (isIndexable(project)) projects.push(project);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") diagnostics.unreadableFiles.push(progressPath);
          }
        } else {
          const key = pathKey(fullPath);
          if (!seen.has(key)) {
            seen.add(key);
            next.push(fullPath);
          }
        }
      }
    });
    directories = next;
  }

  return { projects: projects.sort((left, right) => left.project.localeCompare(right.project)), diagnostics };
}

export async function discoverProjects(config: DiscoveryConfig): Promise<ProjectSummary[]> {
  return (await discoverProjectsWithDiagnostics(config)).projects;
}
