import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentTarget } from "./cli.js";
import { readUtf8, writeTextAtomic } from "./fs-util.js";

export type Component = "bootstrap" | "mcp" | "skill" | "plugin";
export type Owner = "managed-file" | "host-registration" | "native-plugin";

export interface Integration {
  host: AgentTarget;
  profile: string;
  scope: "user";
  component: Component;
  owner: Owner;
  digest?: string;
  lastVerified?: {
    version: string;
    at: string;
    outcome: "ok" | "restart-required" | "failed";
    action?: string;
  };
}

export interface InstallState {
  schema: 1;
  active: string;
  previous?: string;
  operationId: string;
  integrations: Integration[];
}

export interface HomePaths {
  root: string;
  bin: string;
  launcher: string;
  state: string;
  pending: string;
  versions: string;
  backups: string;
  release(version: string): string;
}

export function resolveInstallHome(options: {
  breadcrumbsHome?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const env = options.env ?? process.env;
  const root = options.breadcrumbsHome ?? env.BREADCRUMBS_HOME;
  if (root) return root;
  const homeDir = options.homeDir ?? env.HOME ?? env.USERPROFILE;
  if (!homeDir) throw new Error("Could not determine the user home directory.");
  return path.join(homeDir, ".breadcrumbs");
}

export function homePaths(root: string): HomePaths {
  const bin = path.join(root, "bin");
  const versions = path.join(root, "versions");
  return {
    root,
    bin,
    launcher: path.join(bin, "launcher.mjs"),
    state: path.join(root, "state.json"),
    pending: path.join(root, "pending.json"),
    versions,
    backups: path.join(root, "backups"),
    release: (version) => path.join(versions, version)
  };
}

export type StateRead =
  | { kind: "missing" }
  | { kind: "ok"; state: InstallState }
  | { kind: "unreadable"; reason: string };

function validIntegration(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<Integration>;
  const verified = entry.lastVerified;
  return typeof entry.host === "string" && ["claude", "codex", "hermes"].includes(entry.host) &&
    typeof entry.profile === "string" && entry.scope === "user" &&
    typeof entry.component === "string" && ["bootstrap", "mcp", "skill", "plugin"].includes(entry.component) &&
    typeof entry.owner === "string" && ["managed-file", "host-registration", "native-plugin"].includes(entry.owner) &&
    (entry.digest === undefined || typeof entry.digest === "string") &&
    (verified === undefined || (
      typeof verified?.version === "string" && typeof verified.at === "string" &&
      ["ok", "restart-required", "failed"].includes(verified.outcome) &&
      (verified.action === undefined || typeof verified.action === "string")
    ));
}

async function loadState(file: string): Promise<{ result: StateRead; text?: string }> {
  try {
    const text = await readUtf8(file);
    const state = JSON.parse(text);
    if (state?.schema !== 1 || typeof state.active !== "string" ||
        !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(state.active) ||
        (state.previous !== undefined && typeof state.previous !== "string") ||
        typeof state.operationId !== "string" || !Array.isArray(state.integrations) ||
        !state.integrations.every(validIntegration)) {
      throw new Error("Invalid or unsupported installation state.");
    }
    return { result: { kind: "ok", state }, text };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { result: { kind: "missing" } };
    const reason = `${file} could not be read and was left unchanged. Check permissions, restore a valid backup or use a compatible Breadcrumbs version.`;
    return { result: { kind: "unreadable", reason } };
  }
}

export async function readInstallState(root: string): Promise<StateRead> {
  return (await loadState(homePaths(root).state)).result;
}

// Callers lock the entire read-modify-write sequence with enqueueWrite.
export async function writeInstallState(root: string, state: InstallState): Promise<boolean> {
  const file = homePaths(root).state;
  const { result, text } = await loadState(file);
  if (result.kind === "unreadable") throw new Error(result.reason);
  const next = JSON.stringify(state, null, 2) + "\n";
  if (text === next) return false;
  await fs.mkdir(root, { recursive: true });
  await writeTextAtomic(file, next, result.kind === "missing");
  return true;
}

export function enroll(state: InstallState, integration: Integration): InstallState {
  const integrations = [...state.integrations];
  const index = integrations.findIndex((entry) =>
    entry.host === integration.host && entry.profile === integration.profile &&
    entry.scope === integration.scope && entry.component === integration.component
  );
  if (index === -1) integrations.push(integration);
  else integrations[index] = integration;
  return { ...state, integrations };
}

export function profileId(host: AgentTarget, homeDir: string, env = process.env): string {
  const profile = host === "hermes" ? env.HERMES_HOME ?? "active" : path.join(homeDir, `.${host}`);
  return profile.replaceAll("\\", "/");
}
