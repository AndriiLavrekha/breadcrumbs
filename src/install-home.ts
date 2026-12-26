import { promises as fs } from "node:fs";
import path from "node:path";
import { readUtf8, writeTextAtomic } from "./fs-util.js";

export const AGENTS = ["claude", "codex", "agy", "grok", "hermes"] as const;
export type AgentTarget = typeof AGENTS[number];

export type Component = "bootstrap" | "mcp" | "skill" | "plugin";
export type Owner = "managed-file" | "host-registration" | "native-plugin";

export interface Integration {
  host: AgentTarget;
  profile: string;
  // Claude uses distinct server registries with and without CLAUDE_CONFIG_DIR,
  // even when both modes share the same instructions directory.
  claudeConfig?: "nested";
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
  return typeof entry.host === "string" && AGENTS.includes(entry.host) &&
    typeof entry.profile === "string" && entry.scope === "user" &&
    (entry.claudeConfig === undefined || (entry.host === "claude" && entry.claudeConfig === "nested")) &&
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
    if (state.additionalIntegrations !== undefined) {
      if (!Array.isArray(state.additionalIntegrations) || !state.additionalIntegrations.every(validIntegration)) {
        throw new Error("Invalid additional integrations.");
      }
      state.integrations = state.integrations.concat(state.additionalIntegrations);
      delete state.additionalIntegrations;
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
  // The published 0.10.0 launcher rejects unfamiliar hosts but preserves extra state fields.
  const newer = (entry: Integration) => entry.host === "agy" || entry.host === "grok";
  const additionalIntegrations = state.active === "0.10.0" ? state.integrations.filter(newer) : [];
  const stored = additionalIntegrations.length
    ? { ...state, integrations: state.integrations.filter(entry => !newer(entry)), additionalIntegrations }
    : state;
  const next = JSON.stringify(stored, null, 2) + "\n";
  if (text === next) return false;
  await fs.mkdir(root, { recursive: true });
  await writeTextAtomic(file, next, result.kind === "missing");
  return true;
}

export function enroll(state: InstallState, integration: Integration): InstallState {
  const integrations = [...state.integrations];
  const index = integrations.findIndex((entry) =>
    entry.host === integration.host && entry.profile === integration.profile &&
    entry.scope === integration.scope && entry.component === integration.component &&
    entry.claudeConfig === integration.claudeConfig
  );
  if (index === -1) integrations.push(integration);
  else integrations[index] = integration;
  return { ...state, integrations };
}

export function claudeConfig(host: AgentTarget): "nested" | undefined {
  return host === "claude" && process.env.CLAUDE_CONFIG_DIR !== undefined ? "nested" : undefined;
}

export function profileId(host: AgentTarget, homeDir: string, env = process.env): string {
  const override = host === "codex" ? env.CODEX_HOME : host === "grok" ? env.GROK_HOME : undefined;
  if (override !== undefined) {
    if (!path.isAbsolute(override)) throw new Error(`${host.toUpperCase()}_HOME must be an absolute path.`);
    return path.resolve(override).replaceAll("\\", "/");
  }
  if (host === "claude" && env.CLAUDE_CONFIG_DIR !== undefined &&
      (!path.isAbsolute(env.CLAUDE_CONFIG_DIR) || path.relative(path.join(homeDir, ".claude"), env.CLAUDE_CONFIG_DIR))) {
    throw new Error("Custom CLAUDE_CONFIG_DIR is unsupported. Use a matching HOME and .claude folder or configure the plugin through Claude Code.");
  }
  const profile = host === "hermes" ? env.HERMES_HOME ?? "active"
    : host === "agy" ? path.join(homeDir, ".gemini", "antigravity-cli") : path.join(homeDir, `.${host}`);
  return profile.replaceAll("\\", "/");
}
