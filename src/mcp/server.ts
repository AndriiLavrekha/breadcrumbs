import { promises as fs } from "node:fs";
import { PendingCompactionError, UnsupportedSchemaError, withProgressWrite } from "../compact-write.js";
import { McpServer, StdioServerTransport, z } from "./runtime.js";
import { DEFAULT_DISCOVERY_EXCLUDES, discoverProjects, rootsFromEnv } from "./discovery.js";
import { matchesProgressPath, readProjectIndex, refreshProjectIndex, rootsHint, samePath, scanRoots, upsertIndexedProject } from "./index.js";
import { extractSection, parseFrontmatter, parseProjectSummary, sectionContent } from "./markdown.js";
import { isMainModule, readUtf8 } from "../fs-util.js";
import { findSecretLabels } from "../hook/validator.js";
import { sha256 } from "../hash.js";
import { buildResume, completionIssues } from "../resume.js";
import path from "node:path";
import {
  MAX_LAST_MILESTONE_LENGTH,
  MAX_SECTION_CONTENT_LENGTH,
  appendDone,
  appendToArchive,
  foldDoneSection,
  replaceFrontmatterValue,
  replaceSectionWithOperation,
  updateArchiveFile,
  writeFileAtomic,
  ProgressConflictError,
  validateLastMilestone,
  todayIso
} from "./writer.js";
import { isIndexable, type ProjectSummary } from "./schema.js";
import { listProjectTrackingStates, resetProjectTrackingState } from "../project-state.js";
import type { ProjectStateOptions } from "../project-state.js";
import { ALLOWED_GATE_VALUES, ALLOWED_PROGRESS_SECTIONS, ALLOWED_STATUSES, GATE_KEYS } from "../hook/schema.js";
import { PACKAGE_VERSION } from "../package.js";

const DEFAULT_EXCLUDES = DEFAULT_DISCOVERY_EXCLUDES;
const DEFAULT_MAX_PROJECTS = 50;
const DEFAULT_MAX_STRING_LENGTH = 1000;
const DEFAULT_MAX_INDEX_AGE_MS = 24 * 60 * 60 * 1000;

export const projectSelectorSchema = z.string().trim().min(1).max(DEFAULT_MAX_STRING_LENGTH);
export const progressSectionSchema = z.enum(ALLOWED_PROGRESS_SECTIONS);
export const sectionContentSchema = z.string().max(MAX_SECTION_CONTENT_LENGTH);
export const lastMilestoneSchema = z.string().trim().min(1).max(MAX_LAST_MILESTONE_LENGTH);

type StripGatePrefix<T extends string> = T extends `gate_${infer Rest}` ? Rest : never;
type GateField = StripGatePrefix<(typeof GATE_KEYS)[number]>;

// Derived from GATE_KEYS so a new gate cannot be readable but unwritable.
const GATE_FIELDS = GATE_KEYS.map((key) => key.slice("gate_".length)) as readonly GateField[];

export const gateValueSchema = z.enum(ALLOWED_GATE_VALUES);

export type GateInput = Partial<Record<GateField, string>>;

// Emits [frontmatterKey, value] pairs for supplied gates only, in a fixed
// order so writes are deterministic regardless of argument order.
export function gateFrontmatterUpdates(gates: GateInput): Array<[string, string]> {
  const updates: Array<[string, string]> = [];
  for (const field of GATE_FIELDS) {
    const value = gates[field];
    if (value === undefined) continue;
    updates.push([`gate_${field}`, value]);
  }
  return updates;
}

export interface BoundProjectSummaryOptions {
  maxProjects?: number;
  maxStringLength?: number;
}

export interface ProjectListItem {
  project: string;
  status: string;
  updated: string;
  nextAction: string;
  path: string;
  truncatedFields: string[];
  gates?: Record<string, string>;
  handoff?: string;
  blockers?: string;
}

const inboxFilters = ["blocked", "failed", "review", "stale"] as const;
export interface ProjectListOptions {
  status?: string;
  inbox?: (typeof inboxFilters)[number];
  cursor?: string;
  limit?: number;
}

export interface ProjectListResult {
  items: ProjectListItem[];
  total: number;
  returned: number;
  truncated: boolean;
  nextCursor?: string;
  indexUpdatedAt: string;
  lastFullScanAt?: string;
  indexAgeMs: number | null;
  refreshRecommended: boolean;
  rootsConfigured: string[];
  hint?: string;
}

export { rootsFromEnv };

export const toolDefinitions = [
  { name: "list_projects" },
  { name: "refresh_projects" },
  { name: "read_project_progress" },
  { name: "update_project_progress" },
  { name: "mark_project_status" },
  { name: "set_project_gates" }
] as const;

function truncateString(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return value.slice(0, maxLength);
  return `${value.slice(0, maxLength - 3)}...`;
}

function boundString(value: string | undefined, maxLength: number): string {
  return truncateString(value ?? "", maxLength);
}

export function boundProjectSummaries(
  projects: ProjectSummary[],
  options: BoundProjectSummaryOptions = {}
): ProjectSummary[] {
  const maxProjects = options.maxProjects ?? DEFAULT_MAX_PROJECTS;
  const maxStringLength = options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH;

  return projects.slice(0, maxProjects).map((project) => ({
    ...project,
    progressPath: boundString(project.progressPath, maxStringLength),
    project: boundString(project.project, maxStringLength),
    path: boundString(project.path, maxStringLength),
    updated: boundString(project.updated, maxStringLength),
    lastMilestone: boundString(project.lastMilestone, maxStringLength),
    deploymentUrl: boundString(project.deploymentUrl, maxStringLength),
    resumeSnapshot: boundString(project.resumeSnapshot, maxStringLength),
    nextAction: boundString(project.nextAction, maxStringLength),
    blockers: boundString(project.blockers, maxStringLength),
    lastRuntime: boundString(project.lastRuntime, maxStringLength)
  }));
}

export function compactProjectListItem(project: ProjectSummary): ProjectListItem {
  const nextAction = truncateString(project.nextAction, DEFAULT_MAX_STRING_LENGTH);
  const blocker = project.blockers && !/^(?:none|no blockers|n\/a)[.!]?$/i.test(project.blockers) ? project.blockers : "";
  const blockers = truncateString(blocker, 300);
  const truncatedFields = [];
  if (nextAction !== project.nextAction) truncatedFields.push("nextAction");
  if (blockers !== blocker) truncatedFields.push("blockers");
  return {
    project: project.project,
    status: project.status,
    updated: project.updated,
    nextAction,
    path: project.path,
    ...(blockers && { blockers }),
    ...(project.gates && { gates: project.gates }),
    ...(project.handoff && { handoff: project.handoff }),
    truncatedFields
  };
}

function inInbox(project: ProjectSummary, inbox: ProjectListOptions["inbox"]): boolean {
  const gates = Object.values(project.gates ?? {});
  switch (inbox) {
    case "blocked": return project.status === "blocked" || gates.includes("blocked") || !!compactProjectListItem(project).blockers;
    case "failed": return gates.includes("failing");
    case "review": return project.handoff === "interrupted" || gates.includes("failing") ||
      (project.gates?.implementation === "done" && project.gates.review !== "done");
    case "stale": return !Number.isFinite(Date.parse(project.updated)) ||
      Date.parse(todayIso()) - Date.parse(project.updated) > 7 * DEFAULT_MAX_INDEX_AGE_MS;
    default: return true;
  }
}

export async function projectsJson(filter?: (status: string) => boolean, options: ProjectListOptions = {}): Promise<string> {
  const index = await readProjectIndex();
  const projects = index.projects;
  const roots = rootsFromEnv();
  const { status, inbox, limit = DEFAULT_MAX_PROJECTS, cursor } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > DEFAULT_MAX_PROJECTS) throw new Error("limit must be 1–50.");
  const filtered = projects.filter(project => (!filter || filter(project.status)) &&
    (!status || project.status === status) && inInbox(project, inbox));
  const version = sha256(JSON.stringify([index.updatedAt, status, inbox, filtered]));
  const offset = cursor ? Number(cursor.split(".")[0]) : 0;
  if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset < 1 || offset >= filtered.length || cursor !== `${offset}.${version}`)) {
    throw new Error("Invalid or stale cursor. Restart listing with the same filters and no cursor.");
  }
  const items = filtered.slice(offset, offset + limit).map(compactProjectListItem);
  const next = offset + items.length;
  const indexedAt = Date.parse(index.updatedAt);
  const scannedAt = Date.parse(index.lastFullScanAt ?? "");
  const configured = scanRoots(roots);
  const sameRoots = index.scannedRoots?.length === configured.length &&
    configured.every((root, i) => index.scannedRoots?.[i] === root);
  const indexAgeMs = Number.isFinite(indexedAt) ? Math.max(0, Date.now() - indexedAt) : null;
  const result: ProjectListResult = {
    items,
    total: filtered.length,
    returned: items.length,
    truncated: next < filtered.length,
    nextCursor: next < filtered.length ? `${next}.${version}` : undefined,
    indexUpdatedAt: index.updatedAt,
    lastFullScanAt: index.lastFullScanAt,
    indexAgeMs,
    refreshRecommended: !sameRoots || !Number.isFinite(scannedAt) || Date.now() - scannedAt > DEFAULT_MAX_INDEX_AGE_MS,
    rootsConfigured: roots,
    hint: rootsHint(roots, projects)
  };
  return JSON.stringify(result);
}

export interface ProjectResolution {
  project?: ProjectSummary;
  // Only for a literal read, never populated from the cache.
  markdown?: string;
  error?: string;
  suggestions?: Array<Pick<ProjectSummary, "project" | "path" | "progressPath">>;
}

function matchesSelector(project: ProjectSummary, selector: string): boolean {
  return (
    (!isExplicitPath(selector) && project.project === selector) ||
    project.path === selector ||
    project.progressPath === selector
  );
}

function dedupeByProgressPath(projects: ProjectSummary[]): ProjectSummary[] {
  return [...new Map(projects.map((project) => [project.progressPath, project])).values()];
}

// A selector naming a Progress.md, its project-progress directory, or its project directory,
// tried directly on disk. Unlike root scanning (which stays opt-in via PROJECT_PROGRESS_ROOTS
// so an unconfigured server never silently reads the launch cwd), this only ever touches the
// exact path the caller typed — it can't surface anything the caller didn't already name.
function isExplicitPath(selector: string): boolean {
  return path.isAbsolute(selector) || /^\.{1,2}(?:[\\/]|$)/.test(selector);
}

async function resolveLiteralProgressPath(selector: string): Promise<string | undefined> {
  const base = path.resolve(selector);
  const candidates = [
    base,
    path.join(base, "project-progress", "Progress.md"),
    path.join(base, "Progress.md")
  ];
  for (const candidate of candidates) {
    if (path.basename(candidate) !== "Progress.md") continue;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) return candidate;
    } catch (error) {
      // Only a missing candidate permits a fallback to a different file.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }
  return undefined;
}

// Resolve a project by exact name, path, or progressPath. Names are not unique, so an
// ambiguous selector returns an error listing candidate paths instead of silently editing
// whichever entry happened to be found first.
export async function resolveProject(selector: string, verifyName = false): Promise<ProjectResolution> {
  // A cached directory can refer to an old checkout or a standalone Progress.md.
  // For explicit paths the caller chooses the file, never the index.
  if (isExplicitPath(selector)) {
    const file = await resolveLiteralProgressPath(selector);
    if (!file) return { error: "project not found" };
    const markdown = await readUtf8(file);
    return { project: parseProjectSummary(markdown, file), markdown };
  }

  const index = await readProjectIndex();
  let candidates = dedupeByProgressPath(index.projects.filter((project) => matchesSelector(project, selector)));

  // Checkouts outside PROJECT_PROGRESS_ROOTS (a fresh clone, a benchmark fixture, a temp
  // worktree) are invisible to root scanning by design. If the caller named a path to one,
  // honor it directly instead of forcing a re-install just to move Progress.md (ADR 0023).
  const literalCandidates = async (): Promise<ProjectSummary[]> => {
    const literalPath = await resolveLiteralProgressPath(selector);
    if (!literalPath) return [];
    const project = parseProjectSummary(await readUtf8(literalPath), literalPath);
    await upsertIndexedProject(project.progressPath).catch(() => undefined);
    if (!isIndexable(project)) return [];
    return [project];
  };

  // Explicit paths never fall back to names. A relative selector like org/repo may also be a project name.
  const pathShaped = /[\\/]/.test(selector);
  if (candidates.length === 0 && pathShaped) candidates = await literalCandidates();

  if (!candidates.length || (verifyName && candidates.length === 1 && candidates[0].project === selector)) {
    const discovered = await discoverProjects({
      projectRoots: rootsFromEnv(),
      exclude: DEFAULT_EXCLUDES
    });
    // A cached name may now describe two worktrees. Never redirect a stale name to another file.
    for (const project of discovered.filter(project => matchesSelector(project, selector))) {
      if (candidates.some(p => samePath(p.progressPath, project.progressPath))) continue;
      candidates.push(project);
      await upsertIndexedProject(project.progressPath).catch(() => undefined);
    }
  }

  if (candidates.length === 0 && !pathShaped) candidates = await literalCandidates();

  if (candidates.length === 0) {
    const normalized = selector.toLowerCase();
    const suggestions = index.projects
      .filter((project) => project.project.toLowerCase().includes(normalized))
      .slice(0, 5)
      .map(({ project, path, progressPath }) => ({ project, path, progressPath }));
    return { error: "project not found", suggestions };
  }
  if (candidates.length > 1) {
    // The progressPath, not the project directory: a worktree checkout puts a
    // second Progress.md under one project, so listing directories would print
    // the same string twice and tell the caller nothing about how to pick one.
    const paths = candidates.map((project) => project.progressPath || project.path).join(", ");
    return {
      error: `ambiguous project selector "${selector}" matches ${candidates.length} projects: ${paths}. Pass an exact path instead.`
    };
  }
  if (!matchesProgressPath(candidates[0])) {
    return { error: "Cached project location is inconsistent. Refresh the index or specify the exact checkout path." };
  }
  return { project: candidates[0] };
}

export async function refreshProjectsJson(): Promise<string> {
  const roots = rootsFromEnv();
  const index = await refreshProjectIndex(roots, DEFAULT_EXCLUDES);
  return JSON.stringify({
    refreshed: true,
    diagnostics: index.diagnostics,
    updatedAt: index.updatedAt,
    total: index.projects.length,
    rootsConfigured: roots,
    hint: rootsHint(roots, index.projects)
  });
}

export async function projectTrackingStateJson(options: ProjectStateOptions = {}): Promise<string> {
  return JSON.stringify(await listProjectTrackingStates(options));
}

export async function resetProjectTrackingStateJson(
  project: string,
  options: ProjectStateOptions = {}
): Promise<string> {
  return JSON.stringify({
    reset: await resetProjectTrackingState(project, options),
    path: project.replace(/\\/g, "/")
  });
}

export interface ConflictOptions {
  section?: string;
  keys?: string[];
  sections?: string[];
}

// Builds the payload a caller needs in order to merge and retry without a
// second round trip: the current content of the section it tried to write, or
// the current values of the frontmatter keys it tried to set.
export function conflictPayload(
  currentMarkdown: string,
  options: ConflictOptions
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    error: "conflict",
    revision: sha256(currentMarkdown),
    hint: "another writer changed Progress.md; merge with the current values and retry"
  };

  if (options.section) {
    payload.section = options.section;
    payload.currentContent = sectionContent(currentMarkdown, options.section) ?? "";
  }

  if (options.sections?.length) {
    payload.currentSections = Object.fromEntries(options.sections.map(name => [name, sectionContent(currentMarkdown, name) ?? ""]));
  }

  if (options.keys && options.keys.length > 0) {
    const frontmatter = parseFrontmatter(currentMarkdown);
    payload.currentFrontmatter = Object.fromEntries(
      options.keys.map((key) => [key, frontmatter[key] ?? null])
    );
  }

  return payload;
}

// The full submission stays in Progress.md until the archive write succeeds.
export async function archiveFoldedItems(
  progressPath: string,
  items: string[],
  retry = false
): Promise<{ archiveError?: string; archiveHint?: string; unarchivedItems?: string[] }> {
  if (items.length === 0) return {};
  try {
    await updateArchiveFile(path.dirname(progressPath), (current) => {
      if (retry) {
        const done = extractSection(current, "Archived Done Items");
        const last = done.split(/^### \d{4}-\d{2}-\d{2}$/m);
        if (last.length > 1 && last.at(-1)!.trim() === items.join("\n").trim().replace(/\n{3,}/g, "\n\n")) return current;
      }
      return appendToArchive(current, items);
    });
    return {};
  } catch (error) {
    return {
      archiveError: error instanceof Error ? error.message : String(error),
      archiveHint: "Progress.md is saved with the full Done section. Fix Archive.md and run compact first. Do not append the same items again.",
      unarchivedItems: items
    };
  }
}


// A failed cache update must not turn a committed edit into a retry or hide unarchived items.
async function savedResult(markdown: string, progressPath: string, details: object) {
  const result = { updated: true, progressPath, revision: sha256(markdown), ...details };
  try {
    await upsertIndexedProject(progressPath);
  } catch (error) {
    return jsonResult({
      ...result,
      indexError: error instanceof Error ? error.message : String(error),
      indexHint: "Progress.md is saved. Check the index directory and run refresh_projects."
    });
  }
  return jsonResult(result);
}

export function successResult(structuredContent: Record<string, unknown>, text: string) {
  return {
    content: [
      {
        type: "text" as const,
        text
      }
    ],
    structuredContent,
    isError: false
  };
}

export function errorResult(code: string, message: string, hint: string) {
  return {
    content: [
      {
        type: "text" as const,
        text: `${message} ${hint}`
      }
    ],
    structuredContent: { error: { code, message, hint } },
    isError: true
  };
}

function invalidRequest(message: string) {
  return errorResult("invalid_request", message, "Correct the request and retry.");
}

function jsonResult(payload: object) {
  return successResult(payload as Record<string, unknown>, JSON.stringify(payload));
}

const targetSchema = {
  project: projectSelectorSchema,
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional()
};
const runtimeValue = z.string().trim().min(1).max(80).regex(/^[^#\r\n]+$/).optional();
const runtimeSchema = z.strictObject({
  provider: runtimeValue, agent: runtimeValue, model: runtimeValue, effort: runtimeValue
});
const gatesSchema = z.strictObject({
  implementation: gateValueSchema.optional(),
  tests: gateValueSchema.optional(),
  review: gateValueSchema.optional(),
  deploy: gateValueSchema.optional()
});
const evidenceSchema = z.partialRecord(z.enum(GATE_FIELDS), z.strictObject({
  label: z.string().trim().min(1).max(240).regex(/^[^\r\n]+$/),
  revision: z.string().regex(/^[a-f0-9]{40}$/i).optional(),
  link: z.string().trim().min(1).max(500).regex(/^[^\r\n]+$/).optional()
}));
const completionSchema = {
  strict: z.boolean().optional(),
  exception: z.string().trim().min(1).max(240).regex(/^[^\r\n]+$/).optional()
};
const updateSchema = z.strictObject({
  ...targetSchema,
  ...completionSchema,
  section: progressSectionSchema.optional(),
  content: sectionContentSchema.optional(),
  sections: z.partialRecord(progressSectionSchema, sectionContentSchema).optional(),
  mode: z.enum(["replace", "append"]).optional(),
  runtime: runtimeSchema.optional(),
  status: z.enum(ALLOWED_STATUSES).optional(),
  last_milestone: lastMilestoneSchema.optional(),
  gates: gatesSchema.optional(),
  evidence: evidenceSchema.optional()
});

async function loadTarget(selector: string, writing = false) {
  let progressPath = selector;
  let resolution: ProjectResolution;
  let markdown: string;
  try {
    resolution = await resolveProject(selector, writing);
    if (!resolution.project) return invalidRequest(resolution.error ?? "project not found");
    progressPath = resolution.project.progressPath;
    markdown = resolution.markdown ?? await readUtf8(progressPath);
  } catch (error) {
    return errorResult("read_failed", `Could not read ${progressPath}. ${String(error)}`, "Check the file or refresh_projects.");
  }
  const { project } = resolution.project;
  const summary = resolution.markdown === undefined ? parseProjectSummary(markdown, progressPath) : resolution.project;
  if (!isExplicitPath(selector) && ((selector === project && selector !== summary.project) || !isIndexable(summary))) {
    await upsertIndexedProject(progressPath).catch(() => undefined);
    return invalidRequest("The cached project name is no longer available. Verify the checkout and pass an exact path.");
  }
  return { progressPath, markdown };
}

function conflictResponse(markdown: string, options: ConflictOptions) {
  const payload = conflictPayload(markdown, options);
  return { ...jsonResult(payload), isError: true };
}

// All three MCP writers share one compare-and-swap and validation path. Build the
// complete document in memory before publishing any change, including the first
// (full, recoverable) version of a Done fold.
export async function saveProgress(input: Record<string, unknown>) {
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return invalidRequest(parsed.error.message);
  const { project, section, content, sections, mode, expectedRevision, runtime, status,
    last_milestone, gates, evidence, strict, exception } = parsed.data;
  if ((section === undefined) !== (content === undefined) || (sections && section)) {
    return invalidRequest("Supply section and content together, or a sections map.");
  }
  const entries = section ? [[section, content!] as const] : Object.entries(sections ?? {});
  const gateUpdates = gateFrontmatterUpdates(gates ?? {});
  if (!entries.length && !status && !last_milestone && !gateUpdates.length) {
    return invalidRequest("Supply sections, status, last_milestone or at least one gate.");
  }
  if (mode === "append" && (section !== "Done" || !expectedRevision || !content?.trim())) {
    return invalidRequest("Append needs a single Done section, nonempty content and expectedRevision.");
  }
  if (exception && !status) return invalidRequest("An exception needs a status.");
  if (last_milestone) {
    const error = validateLastMilestone(last_milestone);
    if (error) return invalidRequest(error);
  }
  for (const key of GATE_FIELDS) {
    if (evidence?.[key] && !gates?.[key]) return invalidRequest("Supply a gate value with its evidence.");
  }

  const target = await loadTarget(project, true);
  if ("isError" in target) return target;
  const { progressPath, markdown } = target;
  const previous = parseFrontmatter(markdown);
  const today = todayIso();
  const updates = new Map<string, string>(gateUpdates);
  for (const [key, value] of gateUpdates) {
    const item = evidence?.[key.slice(5) as GateField];
    if (item) updates.set(key + "_evidence", JSON.stringify({ ...item, result: value, at: new Date().toISOString() }));
    else if (previous[key] !== value && previous[key + "_evidence"]) updates.set(key + "_evidence", "");
  }
  if (status) {
    updates.set("status", status);
    if (exception || previous.status_exception !== undefined) updates.set("status_exception", exception ?? "");
  }
  if (last_milestone) updates.set("last_milestone", last_milestone);

  if (runtime || entries.length || status || last_milestone) {
    for (const key of ["provider", "agent", "model", "effort"] as const) {
      updates.set(key + "_last_used", runtime?.[key] ?? "unknown");
    }
    updates.set("runtime_updated", today);
  } else if (previous.runtime_updated === undefined) {
    updates.set("runtime_updated", String(previous.updated ?? "unknown"));
  }
  updates.set("updated", today);
  const conflict = { section, sections: sections && Object.keys(sections), keys: [...updates.keys()] };
  const expectedHash = expectedRevision ?? sha256(markdown);
  if (expectedRevision && expectedRevision !== sha256(markdown)) return conflictResponse(markdown, conflict);

  let full = markdown;
  const operations: Record<string, string> = {};
  try {
    for (const [name, text] of entries) {
      if (mode === "append") {
        full = appendDone(full, text);
        operations[name] = "appended";
      } else {
        const result = replaceSectionWithOperation(full, name, text);
        operations[name] = result.operation;
        full = result.markdown;
      }
    }
    for (const [key, value] of updates) full = replaceFrontmatterValue(full, key, value);
  } catch (error) {
    return invalidRequest(error instanceof Error ? error.message : String(error));
  }

  const warnings = completionIssues(full);
  if (warnings.length && strict && !exception) return errorResult("inconsistent_progress", warnings.join(" "),
    "Correct the handoff or supply a status and an explicit exception.");
  const secretLabels = [...new Set(entries.flatMap(([, text]) => findSecretLabels(text)))];
  if (secretLabels.length > 0) {
    warnings.push(`Content may contain secret-like values (${secretLabels.join(", ")}); remove them if unintended.`);
  }
  const done = operations.Done ? foldDoneSection(sectionContent(full, "Done") ?? "") : undefined;
  if (done && done.kept.replace(/\r\n/g, "\n").length > MAX_SECTION_CONTENT_LENGTH) {
    return invalidRequest("Done would exceed the section budget after safe folding. Shorten it or archive older evidence first.");
  }
  const archived = done?.archived ?? [];
  let saved = full;
  let archive: Awaited<ReturnType<typeof archiveFoldedItems>> = {};
  try {
    await withProgressWrite(progressPath, async () => {
      if (!done || !archived.length) {
        await writeFileAtomic(progressPath, full, expectedHash);
      } else {
        const shortened = replaceSectionWithOperation(full, "Done", done.kept).markdown;
        const prior = sectionContent(markdown, "Done");
        const retry = prior === sectionContent(full, "Done") || prior === sectionContent(shortened, "Done");
        await writeFileAtomic(progressPath, full, expectedHash);
        archive = await archiveFoldedItems(progressPath, archived, retry);
        if (!archive.archiveError) {
          await writeFileAtomic(progressPath, shortened, sha256(full));
          saved = shortened;
        }
      }
    });
  } catch (error) {
    if (error instanceof PendingCompactionError || error instanceof UnsupportedSchemaError) return invalidRequest(error.message);
    if (!(error instanceof ProgressConflictError)) {
      return errorResult("write_failed", error instanceof Error ? error.message : String(error), "Fix the issue and retry.");
    }
    let current: string;
    try {
      current = await readUtf8(progressPath);
    } catch (readError) {
      const detail = readError instanceof Error ? readError.message : String(readError);
      return errorResult("conflict", `Progress file changed on disk and could not be reread: ${detail}`, "Check that the file exists and is valid UTF-8, then retry.");
    }
    if (!isExplicitPath(project) && !isIndexable(parseProjectSummary(current))) {
      return invalidRequest("Project visibility changed. Verify the checkout and pass an exact path.");
    }
    return conflictResponse(current, conflict);
  }

  return savedResult(saved, progressPath, {
    project, section, status, warnings,
    operation: section ? operations[section] : undefined,
    operations: sections && operations,
    gates: gates && Object.fromEntries(gateUpdates),
    archived: archive.unarchivedItems ? 0 : archived.length,
    ...archive, updatedAt: new Date().toISOString()
  });
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "breadcrumbs", version: PACKAGE_VERSION });

  server.registerTool(
    "list_projects",
    {
      description: "List cached projects in name/path order. Filter by status or inbox. Pass nextCursor with the same filters for another page.",
      inputSchema: {
        status: z.enum(ALLOWED_STATUSES).optional(),
        inbox: z.enum(inboxFilters).optional(),
        limit: z.number().int().min(1).max(DEFAULT_MAX_PROJECTS).optional(),
        cursor: z.string().min(1).max(100).optional()
      }
    },
    async (options) => {
      try {
        const text = await projectsJson(undefined, options);
        return successResult(JSON.parse(text), text);
      } catch (error) {
        return invalidRequest(error instanceof Error ? error.message : String(error));
      }
    }
  );

  server.registerTool(
    "refresh_projects",
    {
      description: "Refresh the project index by scanning PROJECT_PROGRESS_ROOTS for project-progress/Progress.md files. Outside those roots, refresh only rechecks visibility of previously registered local notes. The result's hint explains an empty or partial index. Roots are read at server start, so changing them needs a session restart."
    },
    async () => {
      const text = await refreshProjectsJson();
      return successResult(JSON.parse(text), text);
    }
  );

  server.registerTool(
    "read_project_progress",
    {
      description: "Read a bounded handoff and revision. Request a named section for its full content. Reuse expectedRevision to pin a follow-up read.",
      inputSchema: z.strictObject({ ...targetSchema, section: z.enum([...ALLOWED_PROGRESS_SECTIONS, "Verification"]).optional() })
    },
    async ({ project, section, expectedRevision }) => {
      const target = await loadTarget(project);
      if ("isError" in target) return target;
      const { progressPath, markdown } = target;
      await upsertIndexedProject(progressPath).catch(() => undefined);
      if (expectedRevision && expectedRevision !== sha256(markdown)) return conflictResponse(markdown, { section });
      const resume = await buildResume(markdown, progressPath, section);
      return jsonResult({ ...resume, ...boundProjectSummaries([resume])[0] });
    }
  );

  server.registerTool(
    "update_project_progress",
    {
      description: "Replace or create a section using section and content, or save several named sections as a map. Include expectedRevision from a read to avoid overwriting newer work. Only Done supports mode=append, with expectedRevision. Optionally save runtime, status, gates and evidence together.",
      inputSchema: updateSchema
    },
    async input => saveProgress(input)
  );

  server.registerTool(
    "mark_project_status",
    {
      description: "Set status and last_milestone. Use expectedRevision from a read. Set strict to reject contradictory states unless an exception explains why.",
      inputSchema: z.strictObject({
        ...targetSchema, ...completionSchema, status: z.enum(ALLOWED_STATUSES),
        last_milestone: lastMilestoneSchema, runtime: runtimeSchema.optional()
      })
    },
    async input => saveProgress(input)
  );

  server.registerTool(
    "set_project_gates",
    {
      description: "Set one or more gates and optional evidence for those gates. Use expectedRevision to protect intervening changes.",
      inputSchema: z.strictObject({ ...targetSchema, ...gatesSchema.shape, evidence: evidenceSchema.optional() })
    },
    async ({ project, expectedRevision, evidence, ...gates }) => saveProgress({ project, expectedRevision, evidence, gates })
  );

  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isMainModule(import.meta.url)) {
  await main();
}
