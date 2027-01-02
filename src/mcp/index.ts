import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { enqueueWrite, pathExists, readUtf8, writeTextAtomic } from "../fs-util.js";
import { discoverProjectsWithDiagnostics, mapWithConcurrency, type DiscoveryDiagnostics } from "./discovery.js";
import { parseProjectSummary } from "./markdown.js";
import { isIndexable, type ProjectSummary } from "./schema.js";

export interface ProjectIndex {
  schemaVersion: 1;
  updatedAt: string;
  lastFullScanAt?: string;
  scannedRoots?: string[];
  projects: ProjectSummary[];
}

export interface ProjectIndexOptions {
  homeDir?: string;
  now?: Date;
  // False prevents creation. Existing dashboards must reflect privacy removals.
  writeMarkdown?: boolean;
}

function defaultHomeDir(): string {
  return process.env.AWESOME_PROGRESS_TRACKER_HOME ?? os.homedir();
}

export function indexDir(homeDir = defaultHomeDir()): string {
  return path.join(homeDir, ".awesome-progress-tracker");
}

export function indexJsonPath(homeDir = defaultHomeDir()): string {
  return path.join(indexDir(homeDir), "projects.json");
}

export function indexMarkdownPath(homeDir = defaultHomeDir()): string {
  return path.join(indexDir(homeDir), "Projects.md");
}

function sortProjects(projects: ProjectSummary[]): ProjectSummary[] {
  return [...projects].sort((left, right) =>
    left.project.localeCompare(right.project) || left.progressPath.localeCompare(right.progressPath));
}

function projectKey(project: ProjectSummary): string {
  return normalizePath(project.progressPath) || `${project.path}/${project.project}`;
}

export function mergeProjects(existing: ProjectSummary[], incoming: ProjectSummary[]): ProjectSummary[] {
  const byKey = new Map<string, ProjectSummary>();
  for (const project of existing) byKey.set(projectKey(project), project);
  for (const project of incoming) byKey.set(projectKey(project), project);
  return sortProjects([...byKey.values()]);
}

export function scanRoots(roots: string[]): string[] {
  return [...new Set(roots.map(normalizePath))].sort();
}

function normalizePath(value: string): string {
  if (!value) return "";
  const resolved = path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved || "/";
}

export function samePath(left: string, right: string): boolean {
  return normalizePath(left) === normalizePath(right);
}

// A cache row cannot redirect a checkout to another directory or file.
// Explicit path selection also supports a standalone Progress.md.
export function matchesProgressPath(project: Pick<ProjectSummary, "path" | "progressPath">): boolean {
  const paths = /^[a-z]:[\\/]/i.test(project.path) ? path.win32 : path;
  if (!paths.isAbsolute(project.path) || !paths.isAbsolute(project.progressPath)) return false;
  const relative = paths.relative(project.path, project.progressPath);
  return relative === "Progress.md" || relative === paths.join("project-progress", "Progress.md");
}

// Windows expands 8.3 names in realpath even for ordinary directories. Check
// each ancestor directly, before descending into a junction or symlink.
async function isLocalNote(file: string): Promise<boolean> {
  const root = path.parse(file).root;
  if (process.platform === "win32") {
    let dir = root;
    for (const part of file.slice(root.length).split(path.sep).slice(0, -1)) {
      dir = path.join(dir, part);
      const entry = await fs.lstat(dir);
      if (entry.isSymbolicLink() || !entry.isDirectory()) return false;
    }
  }
  if (!(await fs.lstat(file)).isFile()) return false;
  const canonical = await fs.realpath(file);
  return process.platform === "win32"
    ? path.parse(canonical).root.toLowerCase() === root.toLowerCase()
    : canonical === file;
}

// Outside configured roots only recheck visibility on registered local files.
// Do not walk directories or copy fresh prose from a cache-supplied path.
async function stillVisible(project: ProjectSummary, diagnostics: DiscoveryDiagnostics): Promise<boolean> {
  if (!matchesProgressPath(project) || !path.isAbsolute(project.progressPath)) return false;
  if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(project.progressPath)) return false;
  const file = path.resolve(project.progressPath);
  try {
    if (!await isLocalNote(file)) return false;
    return isIndexable(parseProjectSummary(await readUtf8(file), file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") diagnostics.unreadableFiles.push(file);
    return false;
  }
}

export function isUnderRoots(targetPath: string, roots: string[]): boolean {
  const target = normalizePath(targetPath);
  if (!target) return false;
  return roots.some((root) => {
    const normalizedRoot = normalizePath(root);
    if (!normalizedRoot) return false;
    return target === normalizedRoot || target.startsWith(normalizedRoot === "/" ? "/" : `${normalizedRoot}/`);
  });
}

const RESTART_NOTE = "Roots are read when the MCP server starts, so restart the agent session after changing PROJECT_PROGRESS_ROOTS.";

// Explains an index that looks empty or partial. Discovery only scans PROJECT_PROGRESS_ROOTS, so
// without this a user cannot tell "no such project" from "project outside the roots".
export function rootsHint(roots: string[], projects: ProjectSummary[]): string | undefined {
  if (roots.length === 0) {
    return (
      "PROJECT_PROGRESS_ROOTS is not set, so this index only holds projects that were initialized, opened by exact path, or had a session started in them " +
      "(pass a project folder to read_project_progress to add one). To discover projects automatically, set " +
      `PROJECT_PROGRESS_ROOTS (semicolon-separated) in the MCP server's environment. ${RESTART_NOTE}`
    );
  }
  const outside = projects.filter((project) => !isUnderRoots(project.progressPath, roots));
  if (outside.length === 0) return undefined;
  const shown = outside.slice(0, 5).map((project) => project.progressPath).join(", ");
  return (
    `${outside.length} indexed project(s) are outside PROJECT_PROGRESS_ROOTS and will not be rediscovered by refresh_projects: ` +
    `${shown}${outside.length > 5 ? ", ..." : ""}. Add their parent folder to PROJECT_PROGRESS_ROOTS to scan them. ${RESTART_NOTE}`
  );
}

export function renderProjectsMarkdown(index: ProjectIndex): string {
  const rows = index.projects.filter(isIndexable)
    .map((project) => {
      const cells = [project.project, project.status, project.updated, project.nextAction, project.path];
      return `| ${cells.map((cell) => cell.replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|")).join(" | ")} |`;
    })
    .join("\n");

  return `# Breadcrumbs Projects

Updated: ${index.updatedAt}

| Project | Status | Updated | Next Action | Path |
| --- | --- | --- | --- | --- |
${rows}
`;
}

function isCachedProject(row: ProjectSummary | null): row is ProjectSummary {
  return !!row && typeof row.progressPath === "string" && row.progressPath.length > 0 &&
    typeof row.project === "string" && typeof row.path === "string" &&
    typeof row.status === "string" && typeof row.updated === "string" && typeof row.nextAction === "string";
}

export async function readProjectIndex(options: ProjectIndexOptions = {}): Promise<ProjectIndex> {
  const filePath = indexJsonPath(options.homeDir);
  if (!(await pathExists(filePath))) {
    return {
      schemaVersion: 1,
      updatedAt: "",
      projects: []
    };
  }

  // The index is only a cache of what discovery can rebuild, so an unreadable file must not take every tool down.
  let parsed: Partial<ProjectIndex> | null;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, "utf-8")) as Partial<ProjectIndex> | null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { schemaVersion: 1, updatedAt: "", projects: [] };
  }
  return {
    schemaVersion: 1,
    updatedAt: String(parsed.updatedAt ?? ""),
    lastFullScanAt: typeof parsed.lastFullScanAt === "string" ? parsed.lastFullScanAt : undefined,
    scannedRoots: Array.isArray(parsed.scannedRoots) && parsed.scannedRoots.every((root) => typeof root === "string")
      ? parsed.scannedRoots : undefined,
    projects: Array.isArray(parsed.projects) ? sortProjects(parsed.projects.filter(isCachedProject).filter(isIndexable)) : []
  };
}

export async function writeProjectIndex(index: ProjectIndex, options: ProjectIndexOptions = {}): Promise<void> {
  const dir = indexDir(options.homeDir);
  await fs.mkdir(dir, { recursive: true });
  const safe = { ...index, projects: index.projects.filter(isIndexable) };
  await writeTextAtomic(indexJsonPath(options.homeDir), `${JSON.stringify(safe, null, 2)}\n`);
  if (options.writeMarkdown !== false || await pathExists(indexMarkdownPath(options.homeDir))) {
    await writeTextAtomic(indexMarkdownPath(options.homeDir), renderProjectsMarkdown(safe));
  }
}

export async function refreshProjectIndex(
  projectRoots: string[],
  exclude: string[],
  options: ProjectIndexOptions = {}
): Promise<ProjectIndex & { diagnostics?: DiscoveryDiagnostics }> {
  // Run the read-only filesystem walk outside the write lock so slow scans never block concurrent upserts.
  const before = await readProjectIndex(options);
  const { projects, diagnostics } = await discoverProjectsWithDiagnostics({ projectRoots, exclude });
  return enqueueWrite(indexJsonPath(options.homeDir), async () => {
    const existing = await readProjectIndex(options);
    const beforeByKey = new Map(before.projects.map((project) => [projectKey(project), project]));
    const concurrentUpserts = existing.projects.filter((project) => {
      const previous = beforeByKey.get(projectKey(project));
      return !previous || !isDeepStrictEqual(previous, project);
    });
    const kept: ProjectSummary[] = [];
    await mapWithConcurrency(existing.projects, 8, async project => {
      if (!isUnderRoots(project.progressPath, projectRoots)) {
        if (await stillVisible(project, diagnostics)) kept.push(project);
      } else if (isUnderRoots(project.progressPath, diagnostics.unreadableDirectories) ||
                 diagnostics.unreadableFiles.some((file) => samePath(file, project.progressPath))) {
        // Keep the last known summary for unavailable configured roots.
        kept.push(project);
      }
    });

    const partial = diagnostics.unreadableDirectories.length > 0 || diagnostics.unreadableFiles.length > 0;
    const updatedAt = (options.now ?? new Date()).toISOString();
    const updated: ProjectIndex = {
      schemaVersion: 1,
      updatedAt,
      lastFullScanAt: partial ? existing.lastFullScanAt : updatedAt,
      scannedRoots: partial ? undefined : scanRoots(projectRoots),
      projects: mergeProjects(mergeProjects(kept, projects), concurrentUpserts)
    };
    await writeProjectIndex(updated, options);
    if (partial) {
      return { ...updated, diagnostics };
    }
    return updated;
  });
}

export async function upsertIndexedProject(source: string | ProjectSummary, options: ProjectIndexOptions = {}): Promise<void> {
  return enqueueWrite(indexJsonPath(options.homeDir), async () => {
    const existing = await readProjectIndex(options);
    // Live callers pass a path. A queued snapshot could restore private text
    // after a newer write or an explicit purge completed ahead of this one.
    const project = typeof source === "string" ? parseProjectSummary(await readUtf8(source), source) : source;
    const previous = existing.projects.find(p => samePath(p.progressPath, project.progressPath));
    if (previous && options.writeMarkdown === undefined && samePath(previous.path, project.path) &&
        isDeepStrictEqual(previous, { ...project, path: previous.path, progressPath: previous.progressPath })) return;
    // Replacing a previously indexed summary with a non-indexable one also erases old copies.
    // Rewrite even for a missing row since a legacy cache can contain hidden entries.
    await writeProjectIndex(
      {
        ...existing,
        updatedAt: (options.now ?? new Date()).toISOString(),
        projects: mergeProjects(existing.projects, [project])
      },
      { ...options, writeMarkdown: options.writeMarkdown ?? false }
    );
  });
}

// Purging changes only the derived cache. A subsequent scan can still rediscover opted-in notes.
export async function purgeProjectIndex(projectRoot?: string, options: ProjectIndexOptions = {}): Promise<number> {
  return enqueueWrite(indexJsonPath(options.homeDir), async () => {
    const existing = await readProjectIndex(options);
    const projects = projectRoot === undefined ? [] : existing.projects.filter(project => !samePath(project.path, projectRoot));
    await writeProjectIndex({
      schemaVersion: 1, updatedAt: (options.now ?? new Date()).toISOString(), projects
    }, { ...options, writeMarkdown: false });
    return existing.projects.length - projects.length;
  });
}
