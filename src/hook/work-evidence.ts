import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { defaultGitRunner as git } from "./checkpoint.js";

// Evidence that a session did work, compared against what SessionStart recorded. Progress files never count:
// hooks write them, and a progress-only edit is not meaningful work (ADR 0006).

const STAT_CONCURRENCY = 16;

export function isProgressFile(relativePath: string): boolean {
  return relativePath.startsWith("project-progress/") || relativePath.includes("/project-progress/");
}

// HEAD reflog actions that move HEAD without writing a commit here: switching branches, reset, pull, clone,
// fast-forward merges, and the lines that bracket a rebase. Every other action counts as a commit, so a
// variant this list has never seen errs toward the reminder rather than toward missed work.
const NON_AUTHORING_ACTION =
  /^(?:checkout|reset|pull|initial pull|clone|merge [^:]*: Fast-forward|rebase(?: -i)? \((?:start|finish|abort)\))/;

export interface GitMeta {
  inGit: boolean;
  toplevel?: string;
  reflogPath?: string;
  head?: string;
  branch?: string;
}

// Two rev-parse calls instead of four: the first succeeds even in unborn zero-commit repos,
// and short-circuits outside git so no second subprocess is spawned.
export function readGitMeta(cwd: string): GitMeta {
  const repoOut = git(cwd, ["rev-parse", "--show-toplevel", "--git-path", "logs/HEAD"]);
  if (repoOut === null) return { inGit: false };
  const repoLines = repoOut.split(/\r?\n/);
  const toplevel = repoLines[0]?.trim() || undefined;
  const reflogRaw = repoLines[1]?.trim();
  const reflogPath = reflogRaw ? path.resolve(cwd, reflogRaw) : undefined;

  const headOut = git(cwd, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]);
  if (headOut === null) return { inGit: true, toplevel, reflogPath };
  const headLines = headOut.split(/\r?\n/);
  const head = headLines[0]?.trim() || undefined;
  const rawBranch = headLines[1]?.trim();
  const branch = rawBranch && rawBranch !== "HEAD" ? rawBranch : "(detached)";
  return { inGit: true, toplevel, reflogPath, head, branch };
}

function headReflogPath(cwd: string): string | undefined {
  const out = git(cwd, ["rev-parse", "--git-path", "logs/HEAD"])?.trim();
  return out ? path.resolve(cwd, out) : undefined;
}

// Byte length of the HEAD reflog, 0 before the first commit, undefined outside git.
export async function headReflogSize(cwd: string, knownReflogPath?: string): Promise<number | undefined> {
  const file = knownReflogPath ?? headReflogPath(cwd);
  if (!file) return undefined;
  try {
    return (await fs.stat(file)).size;
  } catch {
    return 0;
  }
}

// Whether a commit was written since the reflog had `offset` bytes. undefined when the reflog cannot tell
// (no git, reflogs disabled, or expired below the offset); callers then fall back to comparing HEAD.
// shortcut: a reflog expired mid-session that regrows past the offset is read from a misaligned point,
// record its first line too if sessions long enough to span `git gc` reflog expiry turn up.
export async function committedSince(
  cwd: string,
  offset: number,
  knownReflogPath?: string
): Promise<boolean | undefined> {
  const file = knownReflogPath ?? headReflogPath(cwd);
  if (!file) return undefined;
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, "r");
  } catch {
    return undefined;
  }
  try {
    const { size } = await handle.stat();
    if (size < offset) return undefined;
    const buffer = Buffer.alloc(size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    return buffer
      .toString("utf-8")
      .split("\n")
      .some((line) => line.trim() !== "" && !NON_AUTHORING_ACTION.test(line.slice(line.indexOf("\t") + 1)));
  } finally {
    await handle.close();
  }
}

export interface WorktreeInspection {
  // Fingerprint over uncommitted entries outside project-progress/.
  fingerprint: string;
  // Matches origin/main `readCheckpoint`'s worktree_dirty semantics: excludes project-progress/.
  dirty: boolean;
}

// The fingerprint of a tree with no uncommitted changes.
export const CLEAN_TREE = createHash("sha256").digest("hex");

// Inspects the uncommitted tree once outside project-progress/. undefined outside git.
export async function inspectWorktree(
  cwd: string,
  knownToplevel?: string
): Promise<WorktreeInspection | undefined> {
  // -z keeps paths unquoted; --untracked-files=all lists files inside untracked directories.
  const out = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (out === null) return undefined;

  const items: Array<{ entry: string; file: string }> = [];
  const entries = out.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    // A rename or copy is followed by its source path as a separate entry.
    if (entry[0] === "R" || entry[0] === "C" || entry[1] === "R" || entry[1] === "C") i++;
    const file = entry.slice(3);
    if (isProgressFile(file)) continue;
    items.push({ entry, file });
  }

  if (items.length === 0) return { fingerprint: CLEAN_TREE, dirty: false };

  // Porcelain paths are relative to the repository root even when the hook starts below it.
  const root = knownToplevel ?? (git(cwd, ["rev-parse", "--show-toplevel"])?.trimEnd() || cwd);
  const stamps = new Array<string>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(STAT_CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try {
        const stat = await fs.stat(path.join(root, items[index].file));
        stamps[index] = `${stat.size}:${stat.mtimeMs}`;
      } catch {
        // deleted in the tree: the status line alone describes it
        stamps[index] = "-";
      }
    }
  });
  await Promise.all(workers);

  // Feed the hash strictly in entry order so concurrent stat completion never changes the digest.
  const hash = createHash("sha256");
  for (let i = 0; i < items.length; i++) {
    hash.update(`${items[i].entry}\0${stamps[i]}\0`);
  }
  return { fingerprint: hash.digest("hex"), dirty: true };
}

export async function treeFingerprint(cwd: string, knownToplevel?: string): Promise<string | undefined> {
  return (await inspectWorktree(cwd, knownToplevel))?.fingerprint;
}
