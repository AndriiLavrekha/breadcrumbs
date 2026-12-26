import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { enqueueWrite, readUtf8, writeTextAtomic } from "./fs-util.js";
import { homePaths, readInstallState, writeInstallState } from "./install-home.js";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "./package.js";
import { applyPlan, bootstrapPath, legacyBootstrapNotice, planBootstrapChange } from "./file-install.js";
import { sha256 } from "./hash.js";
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
async function copyRelease(packageRoot, version, release, backup, probe = false) {
    const staging = await fs.mkdtemp(path.join(path.dirname(release), ".staging-"));
    const pkg = JSON.parse(await readUtf8(path.join(packageRoot, "package.json")));
    if (pkg.name !== "@andriilavrekha/breadcrumbs" || pkg.version !== version)
        throw new Error("Unexpected Breadcrumbs package name or version.");
    for (const entry of ["package.json", ...pkg.files]) {
        const source = path.join(packageRoot, entry);
        const target = path.join(staging, entry);
        if (!target.startsWith(staging + path.sep))
            throw new Error("Invalid package path: " + entry);
        await fs.cp(source, target, { recursive: true });
    }
    const files = await releaseHashes(staging);
    await fs.writeFile(path.join(staging, "release.json"), JSON.stringify({ version, files }, null, 2) + "\n");
    if (backup || probe)
        await verifyRelease(staging, version);
    if (probe)
        await probeRuntime(path.join(staging, "dist/src/cli.js"), version);
    if (backup) {
        await checkDirectory(path.dirname(backup));
        await fs.mkdir(path.dirname(backup), { recursive: true });
        await publish(release, backup);
    }
    try {
        await publish(staging, release);
    }
    catch (error) {
        if (backup)
            await publish(backup, release);
        throw error;
    }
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
    const pkg = JSON.parse(await readUtf8(path.join(release, "package.json")));
    if (pkg.name !== "@andriilavrekha/breadcrumbs" || pkg.version !== version) {
        throw new Error("Unexpected package identity in " + release);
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
            if (current.kind === "ok") {
                throw new Error(`Missing release.json in ${release}. Active installation left unchanged. Run npx @andriilavrekha/breadcrumbs@${version} repair.`);
            }
            const backup = existing ? path.join(paths.backups, version + "-" + randomUUID()) : undefined;
            changed.push(...await copyRelease(packageRoot, version, release, backup));
        }
        else {
            try {
                await verifyRelease(release, version);
            }
            catch (error) {
                throw new Error(`${String(error)}. Check the installed files and run npx @andriilavrekha/breadcrumbs@${version} repair.`);
            }
        }
        await installBinaries(paths, release, changed);
        if (current.kind === "missing") {
            await writeInstallState(root, { schema: 1, active: version, operationId: randomUUID(), integrations: [] });
            changed.push(paths.state);
        }
        return result;
    });
}
async function installBinaries(paths, packageRoot, changed) {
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
}
// Probe only a verified local release, never arbitrary host commands or arguments.
export async function probeRuntime(cli, version, rehearse = false) {
    const scratch = rehearse ? await fs.mkdtemp(path.join(os.tmpdir(), "breadcrumbs-probe-")) : undefined;
    try {
        probeLocalRuntime(cli, version, scratch);
    }
    finally {
        if (scratch)
            await fs.rm(scratch, { recursive: true, force: true });
    }
}
function probeLocalRuntime(cli, version, scratch) {
    // The installed launcher reads its release pointer relative to itself. All
    // mutable data and the working directory stay in the disposable home.
    const env = scratch ? {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        HOME: scratch, USERPROFILE: scratch, TEMP: scratch, TMP: scratch, TMPDIR: scratch,
        PATH: path.dirname(process.execPath), npm_config_offline: "true",
        BREADCRUMBS_HOME: path.join(scratch, ".breadcrumbs"), AWESOME_PROGRESS_TRACKER_HOME: scratch,
        PLUGIN_DATA: scratch, PROJECT_PROGRESS_ROOTS: scratch
    } : undefined;
    const run = (args, input) => execFileSync(process.execPath, [cli, ...args], {
        cwd: scratch, env, input, encoding: "utf8", timeout: 5000, windowsHide: true, stdio: "pipe"
    });
    const request = (method, params = {}) => {
        const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n";
        return JSON.parse(run(["mcp"], input)).result;
    };
    const { serverInfo } = request("initialize", {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "breadcrumbs-doctor", version: PACKAGE_VERSION }
    });
    if (serverInfo?.name !== "breadcrumbs" || serverInfo.version !== version)
        throw new Error("Wrong MCP identity.");
    const { tools } = request("tools/list");
    const expected = ["list_projects", "refresh_projects", "read_project_progress", "update_project_progress", "mark_project_status", "set_project_gates"];
    if (!Array.isArray(tools) || !expected.every(name => tools.some(tool => tool.name === name)))
        throw new Error("Incomplete Breadcrumbs tool list.");
    if (!scratch)
        return;
    const project = path.join(scratch, "fixture");
    run(["init", project, "--project", "Offline handoff rehearsal"]);
    const call = (name, args = {}) => request("tools/call", { name, arguments: { project, ...args } }).structuredContent;
    const { revision } = call("read_project_progress");
    if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
        throw new Error("Missing handoff revision.");
    const content = "Investigate the failing fixture test.";
    const update = { section: "Next Action", content, expectedRevision: revision, gates: { tests: "failing" } };
    const saved = call("update_project_progress", update);
    if (!saved.updated || !saved.revision || saved.revision === revision || saved.indexError)
        throw new Error("Handoff write failed.");
    const stale = call("update_project_progress", { ...update, content: "Obsolete suggestion" });
    if (stale.error !== "conflict")
        throw new Error("Stale handoff was not rejected.");
    const resumed = call("read_project_progress", { expectedRevision: saved.revision });
    if (resumed.revision !== saved.revision || resumed.nextAction !== content || resumed.gates?.tests !== "failing") {
        throw new Error("Handoff did not survive a fresh MCP process.");
    }
}
// The invoking package is the update source. No network lookup, automatic
// downgrade, marketplace mutation or execution of host-supplied commands.
export async function maintainRelease(root, action, preview) {
    const paths = homePaths(root);
    return enqueueWrite(paths.state, async () => {
        const current = await readInstallState(root);
        if (current.kind === "unreadable")
            throw new Error(current.reason);
        if (current.kind === "missing")
            throw new Error("Install Breadcrumbs before managing its runtime.");
        const state = current.state;
        const version = action === "rollback" ? state.previous : PACKAGE_VERSION;
        if (!version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
            throw new Error("No valid previous release is available.");
        const old = paths.release(state.active);
        const target = paths.release(version);
        const description = `${action} ${state.active} → ${version} in ${root}`;
        for (const dir of [root, paths.versions, paths.backups, paths.bin, old, target])
            await checkDirectory(dir);
        const exists = !!await fs.lstat(target).catch(ignoreMissing);
        if (action === "repair") {
            if (version !== state.active)
                throw new Error(`Repair requires npx @andriilavrekha/breadcrumbs@${state.active} repair.`);
            if (exists && !path.relative(await fs.realpath(PACKAGE_ROOT), await fs.realpath(target))) {
                throw new Error("Repair must run from a separate trusted package.");
            }
            if (preview)
                return `Preview ${description}. Keep the old runtime under ${paths.backups}.`;
            await fs.mkdir(paths.versions, { recursive: true });
            const backup = exists ? path.join(paths.backups, version + "-" + randomUUID()) : undefined;
            await copyRelease(PACKAGE_ROOT, version, target, backup, true);
            await installBinaries(paths, target, []);
            return `Completed ${description}. Restart managed hosts.` + (exists ? " Backup: " + backup : "");
        }
        await verifyRelease(old, state.active);
        if (action === "update") {
            if (version.includes("-") || version.localeCompare(state.active.split("-")[0], "en", { numeric: true }) < 0) {
                throw new Error("Update requires a stable package at least as new as the active release.");
            }
            if (version === state.active)
                return `The supplied version ${version} is already active. To check a newer package, run npx @andriilavrekha/breadcrumbs@latest update --check.`;
        }
        if (exists || action === "rollback")
            await verifyRelease(target, version);
        const source = exists ? target : PACKAGE_ROOT;
        const skillName = "skills/breadcrumbs/SKILL.md";
        const after = await readUtf8(path.join(source, skillName));
        const digest = sha256(after);
        const integrations = structuredClone(state.integrations);
        const edits = [];
        const bootstraps = new Set();
        for (const entry of integrations) {
            if (entry.owner !== "managed-file" || (entry.component !== "skill" && entry.component !== "bootstrap"))
                continue;
            if (!path.isAbsolute(entry.profile))
                throw new Error("Cannot verify managed profile.");
            if (entry.component === "bootstrap") {
                const file = bootstrapPath(entry.host, entry.profile);
                if (!file)
                    throw new Error("Invalid bootstrap registration for " + entry.host);
                // The default and explicit Claude registries can share one CLAUDE.md.
                if (!bootstraps.has(file))
                    edits.push(await planBootstrapChange(entry.host, file, paths.launcher, version));
                bootstraps.add(file);
                continue;
            }
            const file = path.join(entry.profile, skillName);
            if (!(await fs.lstat(file)).isFile())
                throw new Error("Invalid managed skill: " + file);
            const before = await readUtf8(file);
            if (sha256(before) !== entry.digest && before !== after)
                throw new Error("Modified skill. Reconcile before retrying: " + file);
            edits.push({ file, before, after });
            entry.digest = digest;
        }
        const manual = [...new Set(integrations.filter(entry => entry.owner !== "managed-file").map(entry => entry.host))];
        let notice = manual.length ? " Review host-managed integrations separately: " + manual.join(", ") + "." : "";
        if (bootstraps.size && legacyBootstrapNotice(version))
            notice += " " + legacyBootstrapNotice(version);
        if (preview)
            return `Preview ${description}. Managed files: ${edits.length}. ${edits.map(edit => edit.file).join(", ")}` + notice;
        if (!exists)
            await copyRelease(PACKAGE_ROOT, version, target);
        await verifyRelease(target, version);
        await probeRuntime(path.join(target, "dist/src/cli.js"), version);
        const next = { ...state, previous: state.active, active: version, operationId: randomUUID(), integrations };
        // The active pointer is the final commit. A retry accepts already-updated
        // skills and instructions only if they match a known managed format.
        await applyPlan(edits, async () => {
            try {
                await installBinaries(paths, target, []);
                await writeInstallState(root, next);
            }
            catch (error) {
                await installBinaries(paths, old, []);
                throw error;
            }
        });
        return `Completed ${description}. Restart managed hosts.` + notice;
    });
}
