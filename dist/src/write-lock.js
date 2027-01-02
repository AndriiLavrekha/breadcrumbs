import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sha256 } from "./hash.js";
const TRANSIENT_FS_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const CROSS_USER_STALE_MS = 60_000;
function code(error) {
    return error.code;
}
async function retryTransient(fn, attempts = 5) {
    for (let attempt = 1;; attempt++) {
        try {
            await fn();
            return;
        }
        catch (error) {
            if (attempt >= attempts || !TRANSIENT_FS_CODES.has(code(error) ?? ""))
                throw error;
            await delay(10);
        }
    }
}
async function ensureLockRoot() {
    if (process.platform === "win32" || typeof process.getuid !== "function") {
        const root = path.join(os.tmpdir(), "breadcrumbs-locks");
        await fs.mkdir(root, { recursive: true });
        return root;
    }
    const uid = process.getuid();
    const root = path.join(os.tmpdir(), `breadcrumbs-locks-${uid}`);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    let stat = await fs.lstat(root);
    if (!stat.isDirectory())
        throw new Error(`Lock directory is not a regular directory: ${root}`);
    if (stat.uid !== uid)
        throw new Error(`Lock directory is not owned by current user: ${root}`);
    if ((stat.mode & 0o077) !== 0) {
        await fs.chmod(root, 0o700).catch(() => undefined);
        stat = await fs.lstat(root);
        if ((stat.mode & 0o077) !== 0) {
            const tmpStat = await fs.stat(os.tmpdir()).catch(() => undefined);
            // On shared POSIX /tmp (sticky/world-writable), refuse an exposed lock directory.
            if (!tmpStat || (tmpStat.mode & 0o1000) !== 0 || (tmpStat.mode & 0o002) !== 0) {
                throw new Error(`Lock directory has unsafe permissions: ${root}`);
            }
        }
    }
    return root;
}
async function release(dir, owner, bestEffort = false) {
    // Only unlink the observed owner's unique marker. A successor's directory is nonempty.
    if (owner) {
        try {
            await retryTransient(() => fs.rm(path.join(dir, owner), { force: true }));
        }
        catch (error) {
            if (!bestEffort)
                throw error;
        }
    }
    try {
        await retryTransient(() => fs.rmdir(dir));
    }
    catch (error) {
        if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(code(error) ?? ""))
            return;
        if (!bestEffort)
            throw error;
    }
}
async function reclaimIfDead(dir) {
    let entries;
    try {
        entries = await fs.readdir(dir);
    }
    catch (error) {
        const errCode = code(error) ?? "";
        if (errCode === "ENOENT" || TRANSIENT_FS_CODES.has(errCode))
            return;
        throw error;
    }
    if (!entries.length)
        return release(dir, undefined, true);
    const [owner] = entries;
    if (entries.length !== 1 || !/^\d+-[a-zA-Z0-9]+$/.test(owner))
        throw new Error(`Invalid write lock: ${dir}`);
    try {
        process.kill(Number(owner.split("-")[0]), 0);
    }
    catch (error) {
        const errCode = code(error);
        if (errCode === "ESRCH") {
            await release(dir, owner, true);
        }
        else if (errCode === "EPERM") {
            // Another OS user now owns this PID, so it cannot be our same-user writer.
            try {
                const stat = await fs.stat(path.join(dir, owner));
                if (Date.now() - stat.mtimeMs > CROSS_USER_STALE_MS)
                    await release(dir, owner, true);
            }
            catch (statError) {
                if (code(statError) !== "ENOENT" && !TRANSIENT_FS_CODES.has(code(statError) ?? ""))
                    throw statError;
            }
        }
    }
}
// Publish a nonempty directory in one rename. A crash cannot leave an ownerless acquisition.
export async function withWriteLock(key, task) {
    const lockRoot = await ensureLockRoot();
    const dir = path.join(lockRoot, `breadcrumbs-${sha256(key)}.lock`);
    const staged = await fs.mkdtemp(dir + "-");
    const owner = `${process.pid}-${staged.slice(-6)}`;
    let acquired = false;
    try {
        await fs.writeFile(path.join(staged, owner), "");
        const deadline = Date.now() + 15000;
        while (!acquired) {
            try {
                await fs.rename(staged, dir);
                acquired = true;
            }
            catch (error) {
                if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"].includes(code(error) ?? ""))
                    throw error;
                if (Date.now() >= deadline)
                    throw new Error(`Timed out waiting for a write to ${key}`);
                await reclaimIfDead(dir);
                await delay(10);
            }
        }
        return await task();
    }
    finally {
        await release(acquired ? dir : staged, owner, true);
    }
}
