import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { enqueueWrite, writeTextAtomic } from "./fs-util.js";
function defaultHomeDir() {
    return (process.env.AWESOME_PROGRESS_TRACKER_HOME ??
        process.env.PLUGIN_DATA ??
        path.join(os.homedir(), ".awesome-progress-tracker"));
}
export function projectStatePath(options = {}) {
    return path.join(options.homeDir ?? defaultHomeDir(), "project-state.json");
}
export function normalizeProjectPath(projectPath) {
    const normalized = path.resolve(projectPath).replace(/\\/g, "/");
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function displayProjectPath(projectPath) {
    return path.resolve(projectPath).replace(/\\/g, "/");
}
function unknownEntry(projectPath) {
    return {
        path: displayProjectPath(projectPath),
        state: "unknown",
        updatedAt: ""
    };
}
async function readStateFile(options = {}) {
    const filePath = projectStatePath(options);
    try {
        const raw = await fs.readFile(filePath, "utf-8");
        const parsed = JSON.parse(raw);
        if (parsed?.schemaVersion === 1 && parsed.projects && typeof parsed.projects === "object" && !Array.isArray(parsed.projects)) {
            for (const [key, entry] of Object.entries(parsed.projects)) {
                if (typeof entry?.path !== "string" || typeof entry.updatedAt !== "string" ||
                    !["unknown", "opted-in", "opted-out", "initialized"].includes(entry.state)) {
                    delete parsed.projects[key];
                }
            }
            return parsed;
        }
    }
    catch (error) {
        // A missing or unparseable file starts empty; permission and other I/O errors still surface.
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError))
            throw error;
    }
    return { schemaVersion: 1, updatedAt: "", projects: {} };
}
async function writeStateFile(stateFile, options = {}) {
    const filePath = projectStatePath(options);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await writeTextAtomic(filePath, `${JSON.stringify(stateFile, null, 2)}\n`);
}
export async function readProjectTrackingState(projectPath, options = {}) {
    const stateFile = await readStateFile(options);
    return stateFile.projects[normalizeProjectPath(projectPath)] ?? unknownEntry(projectPath);
}
export async function listProjectTrackingStates(options = {}) {
    const stateFile = await readStateFile(options);
    return Object.values(stateFile.projects).sort((left, right) => left.path.localeCompare(right.path));
}
function updateState(projectPath, state, options) {
    return enqueueWrite(projectStatePath(options), async () => {
        const file = await readStateFile(options);
        const key = normalizeProjectPath(projectPath);
        const existed = key in file.projects;
        file.updatedAt = (options.now ?? new Date()).toISOString();
        const entry = state === "unknown"
            ? unknownEntry(projectPath)
            : { path: displayProjectPath(projectPath), state, updatedAt: file.updatedAt };
        if (state === "unknown")
            delete file.projects[key];
        else
            file.projects[key] = entry;
        await writeStateFile(file, options);
        return { entry, existed };
    });
}
export async function setProjectTrackingState(projectPath, state, options = {}) {
    return (await updateState(projectPath, state, options)).entry;
}
export async function resetProjectTrackingState(projectPath, options = {}) {
    return (await updateState(projectPath, "unknown", options)).existed;
}
