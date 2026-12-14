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
    const files = await releaseHashes(staging);
    await fs.writeFile(path.join(staging, "release.json"), JSON.stringify({ version, files }, null, 2) + "\n");
    await publish(staging, release);
    return [...Object.keys(files), "release.json"].map((name) => path.join(release, name));
}
async function releaseHashes(dir, published = false) {
    const files = {};
    for (const name of await fs.readdir(dir, { recursive: true })) {
        const file = path.join(dir, name);
        const stat = await fs.lstat(file);
        if (stat.isDirectory())
            continue;
        if (name === "release.json" && published)
            continue;
        if (!stat.isFile() || name === "release.json")
            throw new Error("Invalid release entry: " + name);
        files[name.replaceAll("\\", "/")] = createHash("sha256").update(await fs.readFile(file)).digest("hex");
    }
    if (!files["package.json"] || !files["dist/src/cli.js"] || !files["dist/src/launcher.js"]) {
        throw new Error("Incomplete Breadcrumbs package. Missing package.json, CLI or launcher.");
    }
    return files;
}
export async function verifyRelease(release, version) {
    await checkDirectory(release);
    const marker = path.join(release, "release.json");
    if (!(await fs.lstat(marker)).isFile())
        throw new Error("Invalid release.json in " + release);
    const manifest = JSON.parse(await readUtf8(marker));
    if (manifest?.version !== version || !manifest.files || typeof manifest.files !== "object") {
        throw new Error("Invalid release.json in " + release);
    }
    const hashes = await releaseHashes(release, true);
    if (Object.keys(manifest.files).length !== Object.keys(hashes).length ||
        Object.entries(hashes).some(([name, hash]) => manifest.files[name] !== hash)) {
        throw new Error("Release files do not match release.json in " + release);
    }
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
            const existing = await fs.realpath(release).catch(ignoreMissing);
            if (existing && !path.relative(existing, await fs.realpath(packageRoot))) {
                throw new Error("Missing release.json in the running package. Reinstall from an external package.");
            }
            await fs.rm(release, { recursive: true, force: true });
            changed.push(...await copyRelease(packageRoot, version, release));
        }
        else if (current.kind === "missing") {
            await verifyRelease(release, version);
        }
        else if (!marker.isFile()) {
            throw new Error("Invalid release.json in " + release);
        }
        async function writeBin(file, text, executable = false) {
            const stat = await fs.lstat(file).catch(ignoreMissing);
            if (stat && !stat.isFile())
                throw new Error("Expected a regular file: " + file);
            const needsMode = executable && process.platform !== "win32";
            if (stat && (await fs.readFile(file)).equals(Buffer.from(text))) {
                if (!needsMode || (stat.mode & 0o777) === 0o755)
                    return;
            }
            else {
                await writeTextAtomic(file, text);
            }
            if (needsMode)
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
