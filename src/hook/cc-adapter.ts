import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMainModule, pathExists, readUtf8, writeTextAtomic } from "../fs-util.js";
import { fileURLToPath } from "node:url";
import { bodyHash, sha256 } from "../hash.js";
import { withProgressWrite } from "../compact-write.js";
import { upsertIndexedProject } from "../mcp/index.js";
import { extractSection, isKnownRuntimeValue, parseFrontmatter, splitLinesWithEndings } from "../mcp/markdown.js";
import { replaceFrontmatterValue, writeFileAtomic } from "../mcp/writer.js";
import { normalizeProjectPath, readProjectTrackingState, setProjectTrackingState } from "../project-state.js";
import { buildResume } from "../resume.js";
import { defaultGitRunner as git, readCheckpoint } from "./checkpoint.js";
import { renderGates } from "./checkpoint-render.js";
import { saveTreeHint, sessionStateDir } from "./drift.js";
import { progressPathFor, resolveProjectRoot } from "./project-root.js";
import { checkFreshness } from "./freshness.js";
import { analyzeGitCommand, type GitCommitInvocation } from "./git-command.js";
import { CLEAN_TREE, committedSince, headReflogSize, inspectWorktree, readGitMeta, type GitMeta, type WorktreeInspection } from "./work-evidence.js";

export { sessionStateDir };
import { checkProgressHealth, EDIT_HINT, summarizeProblems, validateProgressFile } from "./validator.js";
import type { HealthFinding } from "./validator.js";

// Adapter that bridges Claude Code hook events (JSON on stdin) to the Breadcrumbs
// checks. Invoked as: node cc-adapter.js <session-start|user-prompt-submit|pre-commit|stop>
// It must never throw or block a session on its own failure: every handler
// degrades to "allow / stay silent" on error.

export interface HookEvent {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  source?: string;
  tool_name?: string;
  tool_input?: { command?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface HookResult {
  code: number;
  stdout?: string;
  stderr?: string;
}

function pendingCompaction(file: string) {
  return pathExists(path.join(path.dirname(file), ".breadcrumbs-compact.json"));
}

function recoveryWarning(): HookResult {
  const systemMessage = "[project-progress] Unfinished archive move. Resolve compact before updating notes.";
  return { code: 0, stdout: emitJson({ systemMessage }) };
}

async function initializationGuidance(cwd: string, hookEventName: string): Promise<HookResult> {
  const progressPath = progressPathFor(cwd);
  if (await pathExists(progressPath)) return { code: 0 };

  const state = await bestEffortReadProjectState(cwd);
  if (state === "opted-out") return { code: 0 };
  if (await pendingCompaction(progressPath)) return recoveryWarning();

  const statusLine = state === "opted-in" || state === "initialized"
    ? "This project previously opted in to Breadcrumbs, but `project-progress/Progress.md` is missing."
    : "This project is not initialized with Breadcrumbs.";
  return {
    code: 0,
    stdout: emitJson({
      hookSpecificOutput: {
        hookEventName,
        additionalContext: [
          `${statusLine} For multi-step feature, investigation, refactor, debugging, deployment, release, or setup work, ask exactly:`,
          "\"This project is not initialized with Breadcrumbs. Do you want me to create `project-progress/` here?\"",
          `Only initialize after the user says yes. Use \`${bundledCli()} init . --project "<name>"\`. If the user says no, record a per-project opt-out with \`${bundledCli()} state set . --state opted-out\`.`,
          "Do not ask for trivial one-off or read-only tasks. Do not create files from hooks. Never write secrets to progress files."
        ].join("\n")
      }
    })
  };
}

function sessionStatePath(cwd: string, sessionId: string): string {
  const key = sha256(JSON.stringify([normalizeProjectPath(cwd), sessionId]));
  return path.join(sessionStateDir(), key + ".json");
}

interface SessionState {
  startedAt?: string;
  cwd?: string;
  editReminderShown?: boolean;
  stopBlocked?: boolean;
  healthSignature?: string;
  bodyHash?: string;
  acknowledgedSnapshot?: string;
  headAtStart?: string;
  // HEAD reflog length and uncommitted-tree fingerprint at start, so Stop counts only what this session did.
  reflogBytesAtStart?: number;
  treeAtStart?: string;
  // Exact original lines allow read-only turns to restore missing fields, spacing and CRLF.
  original?: HandoffFields;
  open?: boolean;
}

async function readSessionState(cwd: string, sessionId: string | undefined): Promise<SessionState> {
  if (!sessionId) return {};
  try {
    const raw = await fs.readFile(sessionStatePath(cwd, sessionId), "utf-8");
    return JSON.parse(raw) as SessionState;
  } catch {
    return {};
  }
}

async function writeSessionState(cwd: string, sessionId: string, state: SessionState): Promise<void> {
  await fs.mkdir(sessionStateDir(), { recursive: true, mode: 0o700 });
  await writeTextAtomic(sessionStatePath(cwd, sessionId), JSON.stringify(state));
}

const SESSION_STATE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SESSION_PRUNE_CONCURRENCY = 16;

// Nothing else deletes these files and Windows does not clean %TEMP% by itself.
async function pruneSessionState(now: number = Date.now()): Promise<void> {
  try {
    const dir = sessionStateDir();
    const marker = path.join(dir, ".last-prune");
    const markerStat = await fs.stat(marker).catch(() => undefined);
    if (markerStat && now - markerStat.mtimeMs < SESSION_PRUNE_INTERVAL_MS) return;

    let names: string[];
    try {
      names = (await fs.readdir(dir)).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }

    await writeTextAtomic(marker, String(now)).catch(() => undefined);
    let next = 0;
    const workers = Array.from({ length: Math.min(SESSION_PRUNE_CONCURRENCY, names.length) }, async () => {
      while (next < names.length) {
        const file = path.join(dir, names[next++]);
        try {
          const { mtimeMs } = await fs.stat(file);
          if (now - mtimeMs > SESSION_STATE_MAX_AGE_MS) await fs.rm(file, { force: true });
        } catch {
          // racing deletion or unreadable file must not abort pruning other entries
        }
      }
    });
    await Promise.all(workers);
  } catch {
    // best effort only
  }
}

interface HandoffFields {
  handoff?: string;
  session_id?: string;
}

// Keep the effective (last) line, matching the frontmatter parser and writer.
function fieldIndex(lines: string[], key: string): number {
  let index = -1;
  for (let i = 1; i < lines.length && lines[i].trim() !== "---"; i++) {
    if (lines[i].split(":", 1)[0].trim() === key) index = i;
  }
  return index;
}

function handoffFields(markdown: string): HandoffFields {
  const lines = splitLinesWithEndings(markdown);
  return { handoff: lines[fieldIndex(lines, "handoff")], session_id: lines[fieldIndex(lines, "session_id")] };
}

function restoreField(markdown: string, key: string, original?: string): string {
  const lines = splitLinesWithEndings(markdown);
  const index = fieldIndex(lines, key);
  if (index >= 0) lines[index] = original ?? "";
  return lines.join("");
}

// Returns false when this start only repeats one already recorded: Claude Code re-runs SessionStart after
// compaction (source "compact"), and that must not reset the baseline Stop compares Progress.md against.
// Docs do not say whether session_id survives compaction; a new id simply gets a fresh baseline.
async function recordSessionStart(
  sessionId: string | undefined,
  cwd: string,
  source: string | undefined,
  markdown: string | undefined,
  pending: boolean,
  meta: GitMeta,
  worktree?: WorktreeInspection
): Promise<boolean> {
  if (!sessionId) return true;
  try {
    if (source === "compact") {
      const existing = await readSessionState(cwd, sessionId);
      if (existing.startedAt) return false;
    }
    await writeSessionState(cwd, sessionId, {
      startedAt: new Date().toISOString(),
      cwd,
      headAtStart: meta.head,
      // Stop does nothing without Progress.md, so skip the git scans there; a project initialized mid-session
      // falls back to comparing HEAD and a clean tree.
      open: !pending,
      ...(markdown === undefined ? {} : {
        reflogBytesAtStart: meta.inGit ? await headReflogSize(cwd, meta.reflogPath) : undefined,
        treeAtStart: worktree?.fingerprint,
        original: handoffFields(markdown),
        bodyHash: bodyHash(markdown)
      })
    });
  } catch {
    // best effort only
  }
  return true;
}

async function bestEffortSetProjectState(cwd: string, state: "initialized"): Promise<void> {
  try {
    // Every SessionStart would otherwise rewrite the shared state file for no change.
    const previous = (await readProjectTrackingState(cwd)).state;
    if (previous === state || previous === "opted-out") return;
    await setProjectTrackingState(cwd, state);
  } catch {
    // best effort only
  }
}

// Reconcile hand edits and privacy changes even on a notes-only or stale turn.
// The index deduplicates unchanged summaries.
async function bestEffortIndexProject(progressPath: string): Promise<void> {
  try {
    await upsertIndexedProject(progressPath);
  } catch {
    // best effort only
  }
}

async function bestEffortReadProjectState(cwd: string): Promise<"unknown" | "opted-in" | "opted-out" | "initialized"> {
  try {
    return (await readProjectTrackingState(cwd)).state;
  } catch {
    // Unknown means a new project. Unreadable state may contain an opt-out,
    // so suspend tracking without writing a preference or disabling policy checks.
    return "opted-out";
  }
}

async function readForHandoff(progressPath: string): Promise<string> {
  const markdown = await readUtf8(progressPath);
  // Creating frontmatter adds a blank line to the body and would satisfy freshness on its own.
  if (markdown.split("\n", 1)[0].trim() !== "---") throw new Error("Missing progress frontmatter.");
  return markdown;
}

// Changing even a single metadata line would invalidate the source hashes
// in an interrupted compaction. Check under the same lock as compact --write.
async function writeHandoff(progressPath: string, before: string, after: string) {
  if (before === after) return;
  await withProgressWrite(progressPath, () => writeFileAtomic(progressPath, after, sha256(before)));
}

async function bestEffortMarkHandoff(progressPath: string, sessionId: string | undefined, expected: string): Promise<void> {
  if (!sessionId) return;
  try {
    const markdown = await readForHandoff(progressPath);
    if (markdown !== expected) return;
    let updated = replaceFrontmatterValue(markdown, "handoff", "interrupted");
    updated = replaceFrontmatterValue(updated, "session_id", sessionId);
    await writeHandoff(progressPath, markdown, updated);
  } catch {
    // Best effort only: a handoff write must never fail a session.
  }
}

export function normalizeProviderSlug(value: string | undefined): string | undefined {
  if (!value || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(value)) return undefined;
  return value;
}

export function providerFromArgv(argv: string[]): string | undefined {
  const index = argv.indexOf("--provider");
  if (index === -1) return undefined;
  return normalizeProviderSlug(argv[index + 1]);
}

async function bestEffortRecordSessionEnd(
  cwd: string,
  progressPath: string,
  sessionId: string,
  markdown: string,
  meta: GitMeta,
  worktree?: WorktreeInspection,
  provider?: string
): Promise<boolean> {
  try {
    if (await readForHandoff(progressPath) !== markdown) return false;
    let updated = replaceFrontmatterValue(markdown, "handoff", "clean");
    updated = replaceFrontmatterValue(updated, "session_id", sessionId);

    const fields = readCheckpoint(cwd, new Date(), git, {
      head: meta.head ?? null,
      branch: meta.branch,
      dirty: worktree?.dirty
    });
    if (fields) {
      updated = replaceFrontmatterValue(updated, "base_commit", fields.base_commit);
      updated = replaceFrontmatterValue(updated, "base_branch", fields.base_branch);
      updated = fields.worktree_dirty === undefined
        ? restoreField(updated, "worktree_dirty")
        : replaceFrontmatterValue(updated, "worktree_dirty", String(fields.worktree_dirty));
      updated = replaceFrontmatterValue(updated, "checkpoint_at", fields.checkpoint_at);
    }

    const slug = normalizeProviderSlug(provider);
    if (slug && isKnownRuntimeValue(parseFrontmatter(markdown).provider_last_used) === null) {
      updated = replaceFrontmatterValue(updated, "provider_last_used", slug);
    }

    // writeFileAtomic throws "Progress file changed on disk" when another
    // writer (e.g. an MCP update_project_progress call) raced us and won.
    // That is the correct outcome to swallow: their content is newer and
    // must not be clobbered by our stamp.
    await writeHandoff(progressPath, markdown, updated);
    if (fields) await saveTreeHint(cwd, fields.base_commit, fields.checkpoint_at, worktree?.fingerprint).catch(() => undefined);
    return true;
  } catch {
    // Best effort only: a recording failure must never fail a session.
    return false;
  }
}

function emitJson(value: unknown): string {
  return JSON.stringify(value);
}

function boundedContext(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 14))}… [truncated]`;
}

// Built from this file's location so it works for plugin installs, where the
// awesome-progress-tracker binary is usually not on PATH.
function bundledCli(): string {
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  return `node "${cli}"`;
}

function compactCommand(cwd: string): string {
  // A trailing separator before the closing quote would escape it on Windows.
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const dir = trimmed === "" || trimmed.endsWith(":") ? `${cwd.slice(0, trimmed.length + 1)}.` : trimmed;
  return `${bundledCli()} compact "${dir}"`;
}

async function bestEffortHealth(progressPath: string): Promise<HealthFinding[]> {
  try {
    return await checkProgressHealth(path.dirname(progressPath));
  } catch (error) {
    // A non-UTF-8 file is something the user must fix, so don't hide it.
    if (error instanceof Error && error.message.includes("is not valid UTF-8")) return [{ message: error.message, remedy: "edit" }];
    return [];
  }
}

export async function handleSessionStart(event: HookEvent): Promise<HookResult> {
  const cwd = await resolveProjectRoot(event.cwd ?? process.cwd());
  if (await bestEffortReadProjectState(cwd) === "opted-out") return { code: 0 };
  const progressPath = progressPathFor(cwd);
  await pruneSessionState();
  const markdown = await pathExists(progressPath) ? await fs.readFile(progressPath, "utf-8") : undefined;
  const pending = await pendingCompaction(progressPath);
  const meta = readGitMeta(cwd);
  const worktree = markdown !== undefined && meta.inGit ? await inspectWorktree(cwd, meta.toplevel) : undefined;
  const fresh = await recordSessionStart(event.session_id, cwd, event.source, markdown, pending, meta, worktree);

  if (markdown === undefined) {
    return await initializationGuidance(cwd, "SessionStart");
  }

  await bestEffortSetProjectState(cwd, "initialized");

  await bestEffortIndexProject(progressPath);
  const resume = await buildResume(markdown, progressPath, undefined, { resumeSnapshot: 800, nextAction: 300, blockers: 200 });
  const frontmatter = parseFrontmatter(markdown);

  const lines: string[] = [
    pending ? "Keep project-progress/ unchanged until archive recovery is complete." :
    "This project uses Breadcrumbs. `project-progress/Progress.md` is the canonical " +
      "resume source: read it before changing project files, and update Progress.md (Resume Snapshot, " +
      "Next Action, Blockers) before finishing meaningful work.",
    `Project: ${frontmatter.project ?? "(unknown)"} | Status: ${frontmatter.status ?? "?"} | Updated: ${frontmatter.updated ?? "?"}`
  ];

  const runtime = resume.lastRuntime;
  if (runtime) lines.push(`\n${runtime}`);
  if (resume.statusException) lines.push(`\nStatus exception: ${resume.statusException}`);

  const health = pending ? [] : await bestEffortHealth(progressPath);
  if (health.length > 0) {
    const command = health.some((finding) => finding.remedy === "compact") ? ` — run ${compactCommand(cwd)}` : "";
    const edit = health.some((finding) => finding.remedy === "edit") ? EDIT_HINT : "";
    lines.push(`\nProgress health: ${boundedContext(health.map((finding) => finding.message).join("; "), 300)}${command}${edit}`);
  }

  // Warn before injecting any action that may be stale.
  for (const warning of resume.warnings) lines.push("\n" + warning);

  // After compaction the interrupted mark is this very session's own, not a predecessor's.
  const ownMark = !fresh && frontmatter.session_id === event.session_id;
  if (frontmatter.handoff === "interrupted" && !ownMark) {
    const previous = frontmatter.session_id ? String(frontmatter.session_id) : "(unknown)";
    const active = (await readSessionState(cwd, previous)).open;
    lines.push(active
      ? "\nAnother session may still be active. Confirm ownership and inspect changes before acting."
      : `\nPrevious session ${boundedContext(previous, 100)} ended without a clean handoff. Progress.md may predate uncommitted work in the tree.`);
  }

  const acknowledged = !fresh && (await readSessionState(cwd, event.session_id)).acknowledgedSnapshot;
  if (acknowledged && acknowledged === sha256(extractSection(markdown, "Resume Snapshot"))) {
    lines.push("\nResume Snapshot unchanged since the last checkpoint.");
  } else if (resume.resumeSnapshot && !resume.resumeSnapshot.includes("Replace this paragraph with a 150-300 word summary")) {
    lines.push("\nResume Snapshot:\n" + resume.resumeSnapshot);
  }
  if (resume.nextAction && resume.nextAction !== "Replace this sentence with the single best next action.") {
    lines.push("\nNext Action:\n" + resume.nextAction);
  }
  if (resume.blockers && resume.blockers.trim().toLowerCase() !== "none.") {
    lines.push("\nBlockers:\n" + resume.blockers);
  }
  if (resume.truncatedFields.length) lines.push("Read truncated sections in full before acting.");

  const gates = renderGates(frontmatter);
  if (gates) lines.push(`\n${gates}`);

  if (fresh && !pending) await bestEffortMarkHandoff(progressPath, event.session_id, markdown);

  return {
    code: 0,
    stdout: emitJson({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: lines.join("\n")
      }
    })
  };
}

export async function handleUserPromptSubmit(event: HookEvent): Promise<HookResult> {
  const cwd = await resolveProjectRoot(event.cwd ?? process.cwd());
  const progressPath = progressPathFor(cwd);
  if (!(await pathExists(progressPath))) return await initializationGuidance(cwd, "UserPromptSubmit");

  // Keep the work baseline across turns. A note edited by another worker
  // before this prompt cannot acknowledge work done after it.
  const id = event.session_id;
  if (!id || await bestEffortReadProjectState(cwd) === "opted-out") return { code: 0 };
  if (await pendingCompaction(progressPath)) return recoveryWarning();
  const state = await readSessionState(cwd, id);
  if (state.startedAt && !state.open) {
    const markdown = await fs.readFile(progressPath, "utf-8");
    if (canAcknowledge(markdown, state, id)) {
      await writeSessionState(cwd, id, { ...state, original: handoffFields(markdown), bodyHash: bodyHash(markdown), open: true });
      await bestEffortMarkHandoff(progressPath, id, markdown);
    }
  }
  return { code: 0 };
}

function denyCommit(reason: string): HookResult {
  return {
    code: 0,
    stdout: emitJson({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason
      }
    })
  };
}

// Loose gate, kept from before the strict classifier: it only ever gates the staged-files check, which denies
// real staged progress files and nothing else, so it cannot conflict with ADR 0009's "confidently classified" rule.
const LOOSE_COMMIT = /\bgit\b[\s\S]*\bcommit\b(?![\w-])/;

// Git resolves each pathspec relative to that invocation's -C target. Porcelain
// always reports paths relative to the worktree root, even for nested trackers.
function progressCommitPaths(cwd: string, target: string, root: string, commit?: GitCommitInvocation) {
  const files = new Map<string, boolean>();
  function collect(dir: string, paths: string[], scope: "staged" | "tracked" | "all", force = false) {
    const pathspecs = paths.length ? paths : [":(top,glob)**/project-progress/**"];
    const untracked = scope === "all" ? "--untracked-files=all" : "--untracked-files=no";
    const ignored = force && scope === "all" ? ["--ignored"] : [];
    const output = git(dir, ["status", "--porcelain", "-z", untracked, ...ignored, "--", ...pathspecs]);
    if (output === null) throw new Error("Cannot inspect Git paths");
    const entries = output.split("\0");
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry[0] === "R" || entry[0] === "C") i++;
      const staged = entry[0] !== " " && entry[0] !== "?" && entry[0] !== "!";
      const file = entry.slice(3);
      if ((scope !== "staged" || staged) && /(?:^|\/)project-progress\//.test(file)) files.set(file, staged);
    }
  }

  collect(root, [], commit?.stagesTracked ? "tracked" : "staged");
  if (commit?.paths.length) collect(target, commit.paths, "tracked");
  for (const add of commit?.adds ?? []) {
    if (!add.paths.length && !add.all && !add.update) continue;
    if (add.uncertainTarget) throw new Error("Cannot resolve Git add target");
    const dir = path.resolve(cwd, ...add.directories);
    if (dir !== target) {
      const addRoot = git(dir, ["rev-parse", "--show-toplevel"])?.trimEnd();
      if (!addRoot) throw new Error("Cannot inspect Git add target");
      if (normalizeProjectPath(addRoot) !== normalizeProjectPath(root)) continue;
    }
    collect(dir, add.paths, add.update ? "tracked" : "all", add.force);
  }
  return files;
}

export async function handlePreCommit(event: HookEvent): Promise<HookResult> {
  const cwd = event.cwd ?? process.cwd();
  const command = event.tool_input?.command ?? "";
  const { commits } = analyzeGitCommand(command);
  const strict = commits.length > 0;
  if (!strict && !LOOSE_COMMIT.test(command)) return { code: 0 };
  try {
    for (const commit of strict ? commits : [undefined]) {
      const target = path.resolve(cwd, ...(commit?.directories ?? []));
      if (commit?.uncertainTarget || !(await pathExists(target))) {
        return denyCommit("Breadcrumbs could not resolve the Git target. Run the commit from the intended worktree.");
      }
      const notes = progressPathFor(await resolveProjectRoot(target));
      // Failing to read the effective policy is distinct from having no policy.
      if (strict && await pathExists(notes)) await readUtf8(notes);
      const root = git(target, ["rev-parse", "--show-toplevel"])?.trimEnd();
      if (!root) {
        if (strict && (commit?.directories.length || await pathExists(notes))) {
          return denyCommit("Breadcrumbs could not inspect git. Verify the target and progress policy before committing.");
        }
        continue;
      }
      for (const [file, staged] of progressCommitPaths(cwd, target, root, commit)) {
        const marker = file.lastIndexOf("project-progress/");
        const progressPath = progressPathFor(path.join(root, file.slice(0, marker)));
        if (!(await pathExists(progressPath))) continue;
        const fields = parseFrontmatter(await readUtf8(progressPath));
        const why = fields.commit_progress === false ? "commit_progress: false"
          : fields.sensitivity === "sensitive" ? "sensitivity: sensitive" : undefined;
        if (!why) continue;
        return denyCommit(staged
          ? `project-progress files are staged but ${progressPath} declares ${why}. Unstage them before committing.`
          : `This command would commit project-progress files, but ${progressPath} declares ${why}. Commit specific paths instead of -a / git add -A.`);
      }
    }
    return { code: 0 };
  } catch {
    return strict
      ? denyCommit(
          "Breadcrumbs could not verify whether project-progress files would be committed. " +
            "Check that Progress.md is readable, then retry."
        )
      : { code: 0 };
  }
}

export async function handlePreEdit(event: HookEvent): Promise<HookResult> {
  const cwd = await resolveProjectRoot(event.cwd ?? process.cwd());
  if (await bestEffortReadProjectState(cwd) === "opted-out") return { code: 0 };
  const progressPath = progressPathFor(cwd);
  if (!(await pathExists(progressPath))) return { code: 0 };
  if (await pendingCompaction(progressPath)) return recoveryWarning();

  const filePath = (event.tool_input?.file_path as string | undefined) ?? "";
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized.includes("/project-progress/") || normalized.startsWith("project-progress/")) {
    return { code: 0 };
  }

  const state = await readSessionState(cwd, event.session_id);
  if (state.editReminderShown) return { code: 0 };

  if (event.session_id) {
    await writeSessionState(cwd, event.session_id, { ...state, editReminderShown: true });
  }

  return {
    code: 0,
    stdout: emitJson({
      systemMessage:
        "[project-progress] Before making changes, check `project-progress/Tasks.md` and " +
        "`Open Questions.md` for relevant remaining work, then update Progress.md at meaningful checkpoints."
    })
  };
}

async function progressBodyChanged(progressPath: string, startHash: string | undefined): Promise<boolean> {
  if (!startHash) return false;
  try {
    return bodyHash(await fs.readFile(progressPath, "utf-8")) !== startHash;
  } catch {
    return false;
  }
}

// A read-only turn can put the old marker back. A later turn may claim it
// only if it still matches that exact pair. Never clear a newer owner's mark.
function canAcknowledge(markdown: string, state: SessionState, sessionId: string): boolean {
  const fields = parseFrontmatter(markdown);
  if (String(fields.session_id ?? "") === sessionId) return true;
  if (!state.original) return !fields.session_id;
  if (state.open && fields.session_id) return false;
  const current = handoffFields(markdown);
  return current.handoff === state.original.handoff && current.session_id === state.original.session_id;
}

async function restoreHandoff(progressPath: string, markdown: string, state: SessionState, sessionId: string) {
  if (!state.original || !state.open) return;
  const fields = parseFrontmatter(markdown);
  if (fields.handoff !== "interrupted" || String(fields.session_id) !== sessionId) return;
  let restored = restoreField(markdown, "handoff", state.original.handoff);
  restored = restoreField(restored, "session_id", state.original.session_id);
  await writeHandoff(progressPath, markdown, restored);
}

export interface HandleStopOptions {
  // Claude Code's Stop hook can block (exit 2) to force the agent to keep
  // working instead of ending its turn. Codex's exit-2 semantics for its
  // equivalent hook are unverified, so callers there must pass false and
  // fall back to the soft, non-blocking warning.
  allowBlock?: boolean;
  provider?: string;
}

export async function handleStop(event: HookEvent, options: HandleStopOptions = {}): Promise<HookResult> {
  const { allowBlock = true } = options;
  const cwd = await resolveProjectRoot(event.cwd ?? process.cwd());
  if (await bestEffortReadProjectState(cwd) === "opted-out") return { code: 0 };
  const progressPath = progressPathFor(cwd);
  if (!(await pathExists(progressPath))) return { code: 0 };

  if (await pendingCompaction(progressPath)) return recoveryWarning();

  const sessionState = await readSessionState(cwd, event.session_id);
  // Only nudge when the session did work, so read-only sessions are never nagged. Work is a commit written
  // since start or an uncommitted tree outside project-progress/ that differs from the one at start. Without
  // git there is no other evidence, so an edited Progress.md body counts there; in a git repo a progress-only
  // edit is deliberately not meaningful work (ADR 0006).
  const meta = readGitMeta(cwd);
  const committed =
    sessionState.reflogBytesAtStart === undefined
      ? undefined
      : await committedSince(cwd, sessionState.reflogBytesAtStart, meta.reflogPath);
  const madeCommits = committed ?? Boolean(sessionState.headAtStart && meta.head && meta.head !== sessionState.headAtStart);
  const worktree = meta.inGit ? await inspectWorktree(cwd, meta.toplevel) : undefined;
  const tree = worktree?.fingerprint;
  const treeChanged = tree !== undefined && tree !== (sessionState.treeAtStart ?? CLEAN_TREE);
  const bodyChanged = !meta.head && (await progressBodyChanged(progressPath, sessionState.bodyHash));
  const worked = madeCommits || treeChanged || bodyChanged;
  const warnings: string[] = [];
  const markdown = await fs.readFile(progressPath, "utf-8");
  const owner = !event.session_id || !sessionState.startedAt || canAcknowledge(markdown, sessionState, event.session_id);
  let stale = worked && owner;
  const startedAt = sessionState.startedAt ? Date.parse(sessionState.startedAt) : NaN;
  if (stale && Number.isFinite(startedAt)) {
    try {
      const freshness = await checkFreshness(progressPath, {
        meaningfulWorkHappened: true,
        sessionStartedAt: new Date(startedAt),
        completionBoundary: true,
        sessionBodyHash: sessionState.bodyHash
      });
      stale = !freshness.isFresh;
    } catch {
      // keep stale = true
    }
  }
  if (worked && !owner) {
    warnings.push("Handoff belongs to another session. Review overlapping changes before recording a checkpoint.");
  }
  if (stale) {
    if (sessionState.startedAt) await bestEffortMarkHandoff(progressPath, event.session_id, markdown);
    warnings.push(
      "project-progress/Progress.md was not updated this session. If you did meaningful work, " +
        "update Resume Snapshot, Next Action, and Blockers before finishing."
    );
  }

  if (event.session_id && sessionState.startedAt && owner && !stale) {
    const id = event.session_id;
    try {
      if (!worked) await restoreHandoff(progressPath, markdown, sessionState, id);
      else if (!await bestEffortRecordSessionEnd(cwd, progressPath, id, markdown, meta, worktree, options.provider)) {
        throw new Error("Checkpoint write failed");
      }
      // Acknowledge the tree and note together. Older edits cannot satisfy
      // later turns, including after a repeated SessionStart for compaction.
      await writeSessionState(cwd, id, {
        ...sessionState,
        open: false,
        startedAt: new Date().toISOString(),
        bodyHash: bodyHash(markdown),
        acknowledgedSnapshot: sha256(extractSection(markdown, "Resume Snapshot")),
        headAtStart: meta.head,
        treeAtStart: tree,
        reflogBytesAtStart: meta.inGit ? await headReflogSize(cwd, meta.reflogPath) : undefined
      });
    } catch {
      warnings.push("Checkpoint and handoff were not recorded; drift detection may be unavailable next session.");
    }
  }

  // Index the actual result after restoration or stamping. A concurrent
  // owner may have changed the note since Stop's first read.
  await bestEffortIndexProject(progressPath);
  try {
    const errors = await validateProgressFile(progressPath);
    const secretErrors = errors.filter((error) => error.includes("secret-like"));
    if (secretErrors.length > 0) {
      warnings.push(`Progress file may contain secrets (${secretErrors.join("; ")}); remove them.`);
    }
    // Suppress repeated findings without hiding new damage later in a session.
    const health = await bestEffortHealth(progressPath);
    const problems = [
      ...health.map((finding) => finding.message),
      ...errors.filter((error) => !error.includes("secret-like"))
    ];
    const healthSignature = problems.length ? sha256(JSON.stringify(problems)) : undefined;
    if (healthSignature !== sessionState.healthSignature) {
      if (problems.length > 0) {
        const command = health.some((finding) => finding.remedy === "compact") ? compactCommand(cwd) : undefined;
        warnings.push(summarizeProblems(problems, command, health.some((finding) => finding.remedy === "edit")));
      }
      if (event.session_id) {
        await writeSessionState(cwd, event.session_id, { ...(await readSessionState(cwd, event.session_id)), healthSignature });
      }
    }
  } catch {
    // validation is best effort
  }

  if (warnings.length === 0) return { code: 0 };

  const message = `[project-progress] ${warnings.join(" ")}`;

  if (stale && allowBlock && event.session_id) {
    const state = await readSessionState(cwd, event.session_id);
    if (!state.stopBlocked) {
      await writeSessionState(cwd, event.session_id, { ...state, stopBlocked: true });
      // Exit code 2 blocks Claude Code's Stop event and feeds stderr back so
      // the agent keeps working instead of ending its turn. Capped to once
      // per session (via stopBlocked) so a session that truly can't update
      // Progress.md doesn't loop forever.
      return { code: 2, stderr: message };
    }
  }

  // `systemMessage` is the portable output field surfaced to the user by both
  // Claude Code and Codex; keep the "[project-progress]" prefix for grep-ability.
  return { code: 0, stdout: emitJson({ systemMessage: message }) };
}

export async function runHook(sub: string, event: HookEvent, options: { provider?: string } = {}): Promise<HookResult> {
  try {
    const provider = normalizeProviderSlug(options.provider);
    if (event.session_id && provider) event = { ...event, session_id: provider + ":" + event.session_id };
    switch (sub) {
      case "session-start":
        return await handleSessionStart(event);
      case "user-prompt-submit":
        return await handleUserPromptSubmit(event);
      case "pre-commit":
        return await handlePreCommit(event);
      case "pre-edit":
        return await handlePreEdit(event);
      case "stop":
        return await handleStop(event, { provider: options.provider });
      case "stop-soft":
        return await handleStop(event, { allowBlock: false, provider: options.provider });
      default:
        return { code: 0 };
    }
  } catch {
    // Never break a session because of a hook failure.
    return { code: 0 };
  }
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

export async function main(argv: string[]): Promise<number> {
  const sub = argv[0] ?? "";
  const provider = providerFromArgv(argv.slice(1));
  const raw = await readStdin();
  let event: HookEvent = {};
  if (raw.trim()) {
    try {
      event = JSON.parse(raw) as HookEvent;
    } catch {
      event = {};
    }
  }
  const result = await runHook(sub, event, { provider });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.code;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => process.exit(0)
  );
}
