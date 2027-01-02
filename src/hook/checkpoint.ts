import { execFileSync } from "node:child_process";

const DEFAULT_GIT_MAX_BUFFER = 10 * 1024 * 1024;

export interface CheckpointFields {
  base_commit: string;
  base_branch: string;
  worktree_dirty?: boolean;
  checkpoint_at: string;
}

export interface PrecomputedCheckpoint {
  head?: string | null;
  branch?: string;
  dirty?: boolean | undefined;
}

export interface PrecomputedDrift {
  head?: string | null;
  branch?: string;
}

// Returns command stdout, or null when git is absent, the directory is not a
// repository, or the command exits non-zero. Callers rely on the null/""
// distinction: "" means the command succeeded and printed nothing.
export type GitRunner = (cwd: string, args: string[]) => string | null;

export function defaultGitRunner(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      maxBuffer: DEFAULT_GIT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    return null;
  }
}

function currentBranch(cwd: string, git: GitRunner): string {
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  return branch && branch !== "HEAD" ? branch : "(detached)";
}

export function readCheckpoint(
  cwd: string,
  now: Date,
  git: GitRunner = defaultGitRunner,
  precomputed?: PrecomputedCheckpoint
): CheckpointFields | null {
  const head = precomputed?.head !== undefined
    ? precomputed.head
    : git(cwd, ["rev-parse", "HEAD"])?.trim() || null;
  if (!head) return null;

  const hasDirty = precomputed !== undefined && "dirty" in precomputed;
  const worktree_dirty = hasDirty
    ? precomputed.dirty
    : (() => {
      const status = git(cwd, ["status", "--porcelain", "--", ":(top,exclude,glob)**/project-progress/**"]);
      return status === null ? undefined : status.trim().length > 0;
    })();

  return {
    base_commit: head,
    base_branch: precomputed?.branch ?? currentBranch(cwd, git),
    worktree_dirty,
    checkpoint_at: now.toISOString().replace(/\.\d{3}Z$/, "Z")
  };
}

export type DriftStatus =
  | { kind: "none" }
  | { kind: "ahead"; commitsBehind: number; head: string; branch: string; files: string[] }
  | {
      kind: "diverged";
      onlyOnCheckpoint: number;
      onlyOnHead: number;
      head: string;
      branch: string;
      files: string[];
    }
  | { kind: "missing"; head: string; branch: string }
  | { kind: "behind"; onlyOnCheckpoint: number; head: string; branch: string; files: string[] }
  | { kind: "unknown"; head: string; branch: string };

// The file list is deliberately uncapped here: execFileSync's maxBuffer
// already bounds it in practice. An enormous diff throws inside
// defaultGitRunner, gets caught there, and degrades to null then [] below.
function diffNames(cwd: string, git: GitRunner, range: string): string[] {
  const out = git(cwd, ["diff", "--name-only", range]);
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function resolveDrift(
  cwd: string,
  baseCommit: string,
  git: GitRunner = defaultGitRunner,
  precomputed?: PrecomputedDrift
): DriftStatus | null {
  const head = precomputed?.head !== undefined
    ? precomputed.head
    : git(cwd, ["rev-parse", "HEAD"])?.trim() || null;
  if (!head) return null;
  if (head === baseCommit) return { kind: "none" };

  const branchOf = () => precomputed?.branch ?? currentBranch(cwd, git);

  // Refuse values that git could interpret as options or multi-argument specs.
  if (!baseCommit || baseCommit.startsWith("-") || /\s/.test(baseCommit)) {
    return { kind: "unknown", head, branch: branchOf() };
  }

  // One symmetric count query replaces cat-file + 1-2 merge-base + rev-list --count.
  const raw = git(cwd, ["rev-list", "--left-right", "--count", `${baseCommit}...${head}`]);
  if (raw === null) {
    const branch = branchOf();
    // `cat-file -e` prints nothing and exits 0 when the object exists, so null
    // distinguishes a missing/rebased commit from a shallow-clone unknown result.
    if (git(cwd, ["cat-file", "-e", `${baseCommit}^{commit}`]) === null) {
      return { kind: "missing", head, branch };
    }
    return { kind: "unknown", head, branch };
  }

  const counts = raw.trim().split(/\s+/);
  const onlyOnCheckpoint = Number(counts[0]);
  const onlyOnHead = Number(counts[1]);
  if (counts.length < 2 || !Number.isFinite(onlyOnCheckpoint) || !Number.isFinite(onlyOnHead)) {
    return { kind: "unknown", head, branch: branchOf() };
  }
  if (onlyOnCheckpoint === 0 && onlyOnHead === 0) return { kind: "none" };

  const branch = branchOf();

  if (onlyOnCheckpoint === 0) {
    return {
      kind: "ahead",
      commitsBehind: onlyOnHead,
      head,
      branch,
      files: diffNames(cwd, git, `${baseCommit}..${head}`)
    };
  }

  if (onlyOnHead === 0) {
    return {
      kind: "behind",
      onlyOnCheckpoint,
      head,
      branch,
      files: diffNames(cwd, git, `${head}..${baseCommit}`)
    };
  }

  return {
    kind: "diverged",
    onlyOnCheckpoint,
    onlyOnHead,
    head,
    branch,
    // Three dots compares against the merge base, which is what "changed on
    // HEAD's side since the branches parted" means.
    files: diffNames(cwd, git, `${baseCommit}...${head}`)
  };
}
