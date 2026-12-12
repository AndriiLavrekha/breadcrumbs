import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { enqueueWrite, pathExists, writeTextAtomic } from "../fs-util.js";
import { discoverProjectsWithDiagnostics } from "./discovery.js";
function defaultHomeDir() {
    return process.env.AWESOME_PROGRESS_TRACKER_HOME ?? os.homedir();
}
export function indexDir(homeDir = defaultHomeDir()) {
    return path.join(homeDir, ".awesome-progress-tracker");
}
export function indexJsonPath(homeDir = defaultHomeDir()) {
    return path.join(indexDir(homeDir), "projects.json");
}
export function indexMarkdownPath(homeDir = defaultHomeDir()) {
    return path.join(indexDir(homeDir), "Projects.md");
}
function sortProjects(projects) {
    return [...projects].sort((left, right) => left.project.localeCompare(right.project));
}
function projectKey(project) {
    return normalizePath(project.progressPath) || `${project.path}/${project.project}`;
}
export function mergeProjects(existing, incoming) {
    const byKey = new Map();
    for (const project of existing)
        byKey.set(projectKey(project), project);
    for (const project of incoming)
        byKey.set(projectKey(project), project);
    return sortProjects([...byKey.values()]);
}
export function scanRoots(roots) {
    return [...new Set(roots.map(normalizePath))].sort();
}
function normalizePath(value) {
    if (!value)
        return "";
    const resolved = path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved || "/";
}
export function samePath(left, right) {
    return normalizePath(left) === normalizePath(right);
}
export function isUnderRoots(targetPath, roots) {
    const target = normalizePath(targetPath);
    if (!target)
        return false;
    return roots.some((root) => {
        const normalizedRoot = normalizePath(root);
        if (!normalizedRoot)
            return false;
        return target === normalizedRoot || target.startsWith(normalizedRoot === "/" ? "/" : `${normalizedRoot}/`);
    });
}
const RESTART_NOTE = "Roots are read when the MCP server starts, so restart the agent session after changing PROJECT_PROGRESS_ROOTS.";
// Explains an index that looks empty or partial. Discovery only scans PROJECT_PROGRESS_ROOTS, so
// without this a user cannot tell "no such project" from "project outside the roots".
export function rootsHint(roots, projects) {
    if (roots.length === 0) {
        return ("PROJECT_PROGRESS_ROOTS is not set, so this index only holds projects that were initialized, opened by exact path, or had a session started in them " +
            "(pass a project folder to read_project_progress to add one). To discover projects automatically, set " +
            `PROJECT_PROGRESS_ROOTS (semicolon-separated) in the MCP server's environment. ${RESTART_NOTE}`);
    }
    const outside = projects.filter((project) => !isUnderRoots(project.progressPath, roots));
    if (outside.length === 0)
        return undefined;
    const shown = outside.slice(0, 5).map((project) => project.progressPath).join(", ");
    return (`${outside.length} indexed project(s) are outside PROJECT_PROGRESS_ROOTS and will not be rediscovered by refresh_projects: ` +
        `${shown}${outside.length > 5 ? ", ..." : ""}. Add their parent folder to PROJECT_PROGRESS_ROOTS to scan them. ${RESTART_NOTE}`);
}
export function renderProjectsMarkdown(index) {
    const rows = index.projects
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
function isCachedProject(row) {
    return !!row && typeof row.progressPath === "string" && row.progressPath.length > 0 &&
        typeof row.project === "string" && typeof row.path === "string" &&
        typeof row.status === "string" && typeof row.updated === "string" && typeof row.nextAction === "string";
}
export async function readProjectIndex(options = {}) {
    const filePath = indexJsonPath(options.homeDir);
    if (!(await pathExists(filePath))) {
        return {
            schemaVersion: 1,
            updatedAt: "",
            projects: []
        };
    }
    // The index is only a cache of what discovery can rebuild, so an unreadable file must not take every tool down.
    let parsed;
    try {
        parsed = JSON.parse(await fs.readFile(filePath, "utf-8"));
    }
    catch {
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
        projects: Array.isArray(parsed.projects) ? parsed.projects.filter(isCachedProject) : []
    };
}
export async function writeProjectIndex(index, options = {}) {
    const dir = indexDir(options.homeDir);
    await fs.mkdir(dir, { recursive: true });
    await writeTextAtomic(indexJsonPath(options.homeDir), `${JSON.stringify(index, null, 2)}\n`);
    if (options.writeMarkdown !== false) {
        await writeTextAtomic(indexMarkdownPath(options.homeDir), renderProjectsMarkdown(index));
    }
}
export async function refreshProjectIndex(projectRoots, exclude, options = {}) {
    return enqueueWrite(indexJsonPath(options.homeDir), async () => {
        const { projects, diagnostics } = await discoverProjectsWithDiagnostics({ projectRoots, exclude });
        const existing = await readProjectIndex(options);
        const kept = [];
        for (const project of existing.projects) {
            // Only a successful scan is authoritative. Keep the last known summary during an outage.
            if (isUnderRoots(project.progressPath, diagnostics.unreadableDirectories) ||
                diagnostics.unreadableFiles.includes(project.progressPath) ||
                (!isUnderRoots(project.progressPath, projectRoots) && await pathExists(project.progressPath))) {
                kept.push(project);
            }
        }
        const partial = diagnostics.unreadableDirectories.length > 0 || diagnostics.unreadableFiles.length > 0;
        const updatedAt = (options.now ?? new Date()).toISOString();
        const updated = {
            schemaVersion: 1,
            updatedAt,
            lastFullScanAt: partial ? existing.lastFullScanAt : updatedAt,
            scannedRoots: partial ? undefined : scanRoots(projectRoots),
            projects: mergeProjects(kept, projects)
        };
        await writeProjectIndex(updated, options);
        if (partial) {
            return { ...updated, diagnostics };
        }
        return updated;
    });
}
export async function upsertIndexedProject(project, options = {}) {
    return enqueueWrite(indexJsonPath(options.homeDir), async () => {
        const existing = await readProjectIndex(options);
        const writeMarkdown = options.writeMarkdown ?? await pathExists(indexMarkdownPath(options.homeDir));
        await writeProjectIndex({
            ...existing,
            updatedAt: (options.now ?? new Date()).toISOString(),
            projects: mergeProjects(existing.projects, [project])
        }, { ...options, writeMarkdown });
    });
}
