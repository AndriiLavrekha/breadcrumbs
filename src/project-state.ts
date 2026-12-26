import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { enqueueWrite, readUtf8, writeTextAtomic } from "./fs-util.js";

export type ProjectTrackingState = "unknown" | "opted-in" | "opted-out" | "initialized";

export interface ProjectTrackingStateEntry {
  path: string;
  state: ProjectTrackingState;
  updatedAt: string;
}

export interface ProjectStateOptions {
  homeDir?: string;
  now?: Date;
}

interface ProjectTrackingStateFile {
  schemaVersion: 1;
  updatedAt: string;
  projects: Record<string, ProjectTrackingStateEntry>;
}

function defaultHomeDir(): string {
  return (
    process.env.AWESOME_PROGRESS_TRACKER_HOME ??
    process.env.PLUGIN_DATA ??
    path.join(os.homedir(), ".awesome-progress-tracker")
  );
}

export function projectStatePath(options: ProjectStateOptions = {}): string {
  return path.join(options.homeDir ?? defaultHomeDir(), "project-state.json");
}

export function normalizeProjectPath(projectPath: string): string {
  const normalized = path.resolve(projectPath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function displayProjectPath(projectPath: string): string {
  return path.resolve(projectPath).replace(/\\/g, "/");
}

function unknownEntry(projectPath: string): ProjectTrackingStateEntry {
  return {
    path: displayProjectPath(projectPath),
    state: "unknown",
    updatedAt: ""
  };
}

async function readStateFile(options: ProjectStateOptions = {}): Promise<ProjectTrackingStateFile> {
  const filePath = projectStatePath(options);
  try {
    const parsed = JSON.parse((await readUtf8(filePath)).replace(/^\uFEFF/, "")) as ProjectTrackingStateFile;
    if (parsed?.schemaVersion === 1 && parsed.projects && typeof parsed.projects === "object" && !Array.isArray(parsed.projects)) {
      for (const entry of Object.values(parsed.projects)) {
        if (typeof entry?.path !== "string" || typeof entry.updatedAt !== "string" ||
            !["unknown", "opted-in", "opted-out", "initialized"].includes(entry.state)) {
          throw new Error("Invalid preference entry");
        }
      }
      return parsed;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, updatedAt: "", projects: {} };
  }
  throw new Error(`${filePath} is unreadable or has an unsupported format. Preferences left unchanged. Check permissions or restore a compatible backup.`);
}

async function writeStateFile(stateFile: ProjectTrackingStateFile, options: ProjectStateOptions = {}): Promise<void> {
  const filePath = projectStatePath(options);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writeTextAtomic(filePath, `${JSON.stringify(stateFile, null, 2)}\n`);
}

export async function readProjectTrackingState(
  projectPath: string,
  options: ProjectStateOptions = {}
): Promise<ProjectTrackingStateEntry> {
  const stateFile = await readStateFile(options);
  return stateFile.projects[normalizeProjectPath(projectPath)] ?? unknownEntry(projectPath);
}

export async function listProjectTrackingStates(
  options: ProjectStateOptions = {}
): Promise<ProjectTrackingStateEntry[]> {
  const stateFile = await readStateFile(options);
  return Object.values(stateFile.projects).sort((left, right) => left.path.localeCompare(right.path));
}

function updateState(projectPath: string, state: ProjectTrackingState, options: ProjectStateOptions) {
  return enqueueWrite(projectStatePath(options), async () => {
    const file = await readStateFile(options);
    const key = normalizeProjectPath(projectPath);
    const existed = key in file.projects;
    file.updatedAt = (options.now ?? new Date()).toISOString();
    const entry = state === "unknown"
      ? unknownEntry(projectPath)
      : { path: displayProjectPath(projectPath), state, updatedAt: file.updatedAt };
    if (state === "unknown") delete file.projects[key];
    else file.projects[key] = entry;
    await writeStateFile(file, options);
    return { entry, existed };
  });
}

export async function setProjectTrackingState(
  projectPath: string,
  state: ProjectTrackingState,
  options: ProjectStateOptions = {}
): Promise<ProjectTrackingStateEntry> {
  return (await updateState(projectPath, state, options)).entry;
}

export async function resetProjectTrackingState(
  projectPath: string,
  options: ProjectStateOptions = {}
): Promise<boolean> {
  return (await updateState(projectPath, "unknown", options)).existed;
}
