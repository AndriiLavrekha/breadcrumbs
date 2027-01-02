import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { withWriteLock } from "./write-lock.js";
const WIN_RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const WIN_RENAME_DELAYS_MS = [10, 20, 40, 80];
export function isMainModule(metaUrl, argv1 = process.argv[1]) {
    if (!argv1)
        return false;
    try {
        return metaUrl === pathToFileURL(realpathSync(argv1)).href;
    }
    catch {
        return metaUrl === pathToFileURL(argv1).href;
    }
}
async function renameWithWindowsRetry(from, to) {
    if (process.platform !== "win32") {
        await fs.rename(from, to);
        return;
    }
    for (let attempt = 0;; attempt++) {
        try {
            await fs.rename(from, to);
            return;
        }
        catch (error) {
            const code = error.code ?? "";
            if (attempt >= WIN_RENAME_DELAYS_MS.length || !WIN_RENAME_RETRY_CODES.has(code))
                throw error;
            await delay(WIN_RENAME_DELAYS_MS[attempt]);
        }
    }
}
// Keep a BOM so the hash covers every byte. Never persist lossy replacement characters.
export async function readUtf8(filePath) {
    const bytes = await fs.readFile(filePath);
    try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    }
    catch {
        throw new Error(`${path.basename(filePath)} is not valid UTF-8; convert it to UTF-8 first.`);
    }
}
// A rename replaces a directory entry, so resolve its parent rather than the
// file itself. Installers can take a lock before creating the destination.
async function physicalWriteKey(file) {
    let parent = path.dirname(file);
    for (;;) {
        try {
            const resolved = path.join(await fs.realpath(parent), path.relative(parent, file));
            return process.platform === "win32" ? resolved.toLowerCase() : resolved;
        }
        catch (error) {
            if (error.code !== "ENOENT" || parent === path.dirname(parent))
                throw error;
            parent = path.dirname(parent);
        }
    }
}
// Queue local calls to avoid competing for the same interprocess lock.
const writeQueues = new Map();
export function enqueueWrite(filePath, task) {
    const resolved = path.resolve(filePath);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    const previous = writeQueues.get(key) ?? Promise.resolve();
    const run = previous.then(async () => withWriteLock(await physicalWriteKey(resolved), task));
    const settled = run.then(() => undefined, () => undefined);
    writeQueues.set(key, settled);
    void settled.then(() => {
        if (writeQueues.get(key) === settled)
            writeQueues.delete(key);
    });
    return run;
}
// Write to a temp file in the same directory, then rename over the target, so a crash or a second reader
// never sees a half-written file. Unlike writeFileAtomic in mcp/writer.ts this has no compare-and-swap:
// two writers racing on the same file can still lose one update.
export async function writeTextAtomic(filePath, text, createOnly = false) {
    const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    try {
        const stat = await fs.stat(filePath).catch((error) => {
            if (error.code !== "ENOENT")
                throw error;
            return undefined;
        });
        await fs.writeFile(tempPath, text, { flag: "wx", mode: stat ? stat.mode & 0o777 : 0o600 });
        // A hard link publishes a complete new file without replacing a concurrent creator.
        if (createOnly)
            await fs.link(tempPath, filePath);
        else
            await renameWithWindowsRetry(tempPath, filePath);
    }
    finally {
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
    }
}
export async function pathExists(filePath) {
    try {
        await fs.access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
