import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeTextAtomic } from "../fs-util.js";
import { sha256 } from "../hash.js";
import { normalizeProjectPath } from "../project-state.js";
import { resolveDrift, type DriftStatus } from "./checkpoint.js";
import { MAX_DRIFT_FILES, renderDrift } from "./checkpoint-render.js";
import { CLEAN_TREE, readGitMeta, treeFingerprint } from "./work-evidence.js";

type Comparison = "same" | "changed" | "unknown";
const MAX_FILE_LIST_BYTES = 1024;

export function sessionStateDir(): string {
  if (process.platform !== "win32" && typeof process.getuid === "function") {
    return path.join(os.tmpdir(), `breadcrumbs-sessions-${process.getuid()}`);
  }
  return path.join(os.tmpdir(), "awesome-progress-tracker", "sessions");
}

function compactCommit(commit: DriftStatus | null) {
  if (!commit || !("files" in commit)) return commit;
  const totalFiles = commit.files.length;
  const files: string[] = [];
  let bytes = 2; // JSON array brackets
  for (const file of commit.files.slice(0, MAX_DRIFT_FILES)) {
    bytes += Buffer.byteLength(JSON.stringify(file)) + (files.length ? 1 : 0);
    if (bytes > MAX_FILE_LIST_BYTES) break;
    files.push(file);
  }
  return { ...commit, files, totalFiles, filesTruncated: files.length < totalFiles };
}

// Dirty-file stamps include filesystem-local timestamps. They are hints for
// this checkout only, never portable verification evidence.
function hintPath(cwd: string): string {
  const key = sha256(normalizeProjectPath(cwd));
  return path.join(sessionStateDir(), "checkpoint-" + key + ".json");
}

export async function saveTreeHint(cwd: string, commit: string, at: string, tree: string | undefined) {
  const file = hintPath(cwd);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeTextAtomic(file, JSON.stringify({ commit, at, tree }));
}

export interface InspectDriftPrecomputed {
  head?: string | null;
  branch?: string;
  toplevel?: string;
  tree?: string;
}

export async function inspectDrift(
  cwd: string,
  frontmatter: Record<string, string | boolean | number>,
  precomputed?: InspectDriftPrecomputed
) {
  const base = String(frontmatter.base_commit ?? "");
  const warnings: string[] = [];
  let branch: Comparison = "unknown";
  let worktree: Comparison = "unknown";
  if (!base) return { commit: null, branch, worktree, warnings };

  const meta = precomputed?.head !== undefined && precomputed?.branch !== undefined
    ? { head: precomputed.head, branch: precomputed.branch, toplevel: precomputed.toplevel }
    : (() => {
      const read = readGitMeta(cwd);
      return { head: read.head ?? null, branch: read.branch, toplevel: read.toplevel };
    })();

  const commit = /^[0-9a-f]{40}$/i.test(base)
    ? resolveDrift(cwd, base, undefined, { head: meta.head, branch: meta.branch })
    : null;
  if (commit && commit.kind !== "none") warnings.push(renderDrift(commit, base));
  if (!commit) warnings.push("Checkpoint drift could not be determined. Verify Next Action before acting.");

  if (frontmatter.base_branch) {
    if (meta.branch) branch = meta.branch === frontmatter.base_branch ? "same" : "changed";
    if (branch === "changed") warnings.push("Branch changed since the checkpoint. Verify Next Action before acting.");
    if (branch === "unknown") warnings.push("Could not verify the checkpoint branch.");
  }

  const dirty = frontmatter.worktree_dirty;
  if (typeof dirty === "boolean" || frontmatter.checkpoint_at) {
    const current = precomputed && "tree" in precomputed
      ? precomputed.tree
      : await treeFingerprint(cwd, meta.toplevel);
    if (current && typeof dirty === "boolean") {
      if (dirty !== (current !== CLEAN_TREE)) worktree = "changed";
      else if (!dirty) worktree = "same";
      else {
        try {
          const hint = JSON.parse(await fs.readFile(hintPath(cwd), "utf-8"));
          if (hint.commit === base && hint.at === frontmatter.checkpoint_at && hint.tree) {
            worktree = current === hint.tree ? "same" : "changed";
          }
        } catch {
          // A different checkout, pruned hint or failed read cannot establish equality.
        }
      }
    }
    if (worktree === "changed") warnings.push("Working tree changed since the checkpoint. Inspect uncommitted changes.");
    if (worktree === "unknown") warnings.push("Working tree comparison unavailable. Inspect uncommitted changes.");
  }
  // Render first so the warning still counts every omitted path.
  return { commit: compactCommit(commit), branch, worktree, warnings };
}
