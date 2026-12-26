import path from "node:path";
import { pathExists } from "../fs-util.js";
export function progressPathFor(cwd) {
    return path.join(cwd, "project-progress", "Progress.md");
}
// A worktree or submodule has a .git file instead of a directory. Stop at
// either kind of boundary, even when the outer checkout has a tracker.
export async function resolveProjectRoot(cwd) {
    const start = path.resolve(cwd);
    let candidate;
    for (let dir = start;; dir = path.dirname(dir)) {
        if (!candidate && await pathExists(progressPathFor(dir)))
            candidate = dir;
        if (candidate === start || await pathExists(path.join(dir, ".git")))
            return candidate ?? start;
        // Outside Git there is no trustworthy ancestor boundary. A profile or
        // unrelated folder above a scratch directory must never become its root.
        if (path.dirname(dir) === dir)
            return start;
    }
}
