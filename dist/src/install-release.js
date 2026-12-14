import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { enqueueWrite, readUtf8, writeTextAtomic } from "./fs-util.js";
import { homePaths, readInstallState, writeInstallState } from "./install-home.js";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "./package.js";
export const SHIM_NAMES = ["breadcrumbs", "awesome-progress-tracker", "project-progress"];
function ignoreMissing(error) {
    if (error.code !== "ENOENT")
        throw error;
    return undefined;
}
async function publish(staging, release) {
    const deadline = Date.now() + 2000;
    let original;
    while (true) {
        try {
            return await fs.rename(staging, release);
        }
        catch (error) {
            if (!["EPERM", "EACCES", "EBUSY"].includes(error.code ?? ""))
                throw error;
            original ??= error;
            if (Date.now() >= deadline)
                throw original;
            await delay(100);
        }
    }
}
async function copyRelease(packageRoot, version, release) {
    const staging = await fs.mkdtemp(path.join(path.dirname(release), ".staging-"));
    const pkg = JSON.parse(await readUtf8(path.join(packageRoot, "package.json")));
    for (const entry of ["package.json", ...pkg.files]) {
        const source = path.join(packageRoot, entry);
        const target = path.join(staging, entry);
        if (!target.startsWith(staging + path.sep))
            throw new Error("Invalid package path: " + entry);
        if (await fs.lstat(source).catch(ignoreMissing))
            await fs.cp(source, target, { recursive: true });
    }
    const files = {};
    for (const name of await fs.readdir(staging, { recursive: true })) {
        const file = path.join(staging, name);
        const stat = await fs.lstat(file);
        if (stat.isDirectory())
            continue;
        if (!stat.isFile() || name === "release.json")
            throw new Error("Invalid release entry: " + name);
        files[name.replaceAll("\\", "/")] = createHash("sha256").update(await fs.readFile(file)).digest("hex");
    }
    if (!files["dist/src/cli.js"] || !files["dist/src/launcher.js"]) {
        throw new Error("Incomplete Breadcrumbs package. Missing CLI or launcher.");
    }
    await fs.writeFile(path.join(staging, "release.json"), JSON.stringify({ version, files }, null, 2) + "\n");
    await publish(staging, release);
    return [...Object.keys(files), "release.json"].map((name) => path.join(release, name));
}
async function checkDirectory(dir) {
    if ((await fs.lstat(dir).catch(ignoreMissing))?.isSymbolicLink()) {
        throw new Error("Refusing to install through symbolic link: " + dir);
    }
}
export async function ensureInstalled({ root, packageRoot = PACKAGE_ROOT, version = PACKAGE_VERSION }) {
    const paths = homePaths(root);
    return enqueueWrite(paths.state, async () => {
        const current = await readInstallState(root);
        if (current.kind === "unreadable")
            throw new Error(current.reason);
        if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
            throw new Error("Invalid release version.");
        }
        await checkDirectory(paths.versions);
        const entries = await fs.readdir(paths.versions, { withFileTypes: true }).catch(ignoreMissing) ?? [];
        for (const entry of entries) {
            if (entry.isDirectory() && entry.name.startsWith(".staging-")) {
                await fs.rm(path.join(paths.versions, entry.name), { recursive: true, force: true });
            }
        }
        const changed = [];
        const activeVersion = current.kind === "ok" ? current.state.active : version;
        const result = { root, version, activeVersion, changed };
        if (activeVersion !== version)
            return result;
        const release = paths.release(version);
        await checkDirectory(release);
        await checkDirectory(paths.bin);
        const marker = await fs.lstat(path.join(release, "release.json")).catch(ignoreMissing);
        if (!marker) {
            await fs.mkdir(paths.versions, { recursive: true });
            await fs.rm(release, { recursive: true, force: true });
            changed.push(...await copyRelease(packageRoot, version, release));
        }
        else if (!marker.isFile()) {
            throw new Error("Invalid release.json in " + release);
        }
        async function writeBin(file, text, executable = false) {
            const bytes = await fs.readFile(file).catch(ignoreMissing);
            if (bytes?.equals(Buffer.from(text)))
                return;
            await writeTextAtomic(file, text);
            if (executable)
                await fs.chmod(file, 0o755);
            changed.push(file);
        }
        await fs.mkdir(paths.bin, { recursive: true });
        await writeBin(paths.launcher, await readUtf8(path.join(packageRoot, "dist/src/launcher.js")));
        for (const name of SHIM_NAMES) {
            const shim = path.join(paths.bin, name);
            await writeBin(shim, '#!/bin/sh\nexec node "$(dirname "$0")/launcher.mjs" "$@"\n', true);
            await writeBin(shim + ".cmd", '@node "%~dp0launcher.mjs" %*\r\n');
        }
        if (current.kind === "missing") {
            await writeInstallState(root, { schema: 1, active: version, operationId: randomUUID(), integrations: [] });
            changed.push(paths.state);
        }
        return result;
    });
}
