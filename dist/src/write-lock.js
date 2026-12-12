import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sha256 } from "./hash.js";
function code(error) {
    return error.code;
}
async function release(dir, owner) {
    // Only unlink the observed owner's unique marker. A successor's directory is nonempty.
    if (owner)
        await fs.rm(path.join(dir, owner), { force: true });
    try {
        await fs.rmdir(dir);
    }
    catch (error) {
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(code(error) ?? ""))
            throw error;
    }
}
async function reclaimIfDead(dir) {
    const entries = await fs.readdir(dir).catch((error) => {
        if (code(error) !== "ENOENT")
            throw error;
        return [];
    });
    if (!entries.length)
        return release(dir);
    const [owner] = entries;
    if (entries.length !== 1 || !/^\d+-[a-zA-Z0-9]+$/.test(owner))
        throw new Error(`Invalid write lock: ${dir}`);
    try {
        process.kill(Number(owner.split("-")[0]), 0);
    }
    catch (error) {
        if (code(error) === "ESRCH")
            await release(dir, owner);
    }
}
// Publish a nonempty directory in one rename. A crash cannot leave an ownerless acquisition.
export async function withWriteLock(key, task) {
    const dir = path.join(os.tmpdir(), `breadcrumbs-${sha256(key)}.lock`);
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
                if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code(error) ?? ""))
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
        await release(acquired ? dir : staged, owner);
    }
}
