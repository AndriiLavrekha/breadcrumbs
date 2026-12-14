import { promises as fs } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { enqueueWrite, pathExists, readUtf8, writeTextAtomic } from "./fs-util.js";
import { LEGACY_MCP_SERVER_NAME, MCP_SERVER_NAME, PACKAGE_ROOT, PACKAGE_SPEC, releasePackage } from "./package.js";
import { homePaths, readInstallState, resolveInstallHome } from "./install-home.js";
import type { AgentTarget, InstallOptions, StatusOptions, StatusResult } from "./cli.js";

const BOOTSTRAP_START = "<!-- breadcrumbs:start -->";
const BOOTSTRAP_END = "<!-- breadcrumbs:end -->";
const CODEX_MCP_START = "# breadcrumbs:mcp:start";
const CODEX_MCP_END = "# breadcrumbs:mcp:end";
const LEGACY_MARKERS: Record<string, readonly [string, string]> = {
  [BOOTSTRAP_START]: ["<!-- awesome-progress-tracker:start -->", "<!-- awesome-progress-tracker:end -->"],
  [CODEX_MCP_START]: ["# awesome-progress-tracker:mcp:start", "# awesome-progress-tracker:mcp:end"]
};

type LaunchSpec = { kind: "npx"; spec: string } | { kind: "launcher"; path: string };

function bootstrapBlock(agent: AgentTarget, launch: LaunchSpec): string {
  const command = launch.kind === "launcher"
    ? `node "${launch.path}"`
    : `npx ${launch.spec === OLD_SPEC || launch.spec === FIRST_TARBALL ? "" : "--allow-remote=root "}--package=${launch.spec} breadcrumbs`;
  const agentName = agent === "codex" ? "Codex" : "Claude Code";
  return `${BOOTSTRAP_START}
## Breadcrumbs

For multi-step work in ${agentName}, use project-local progress files from Breadcrumbs.

At kickoff for any feature, investigation, refactor, debugging session, deployment, or release work:

1. Check whether \`project-progress/Progress.md\` exists in the current project.
2. If it exists, read the frontmatter and \`Resume Snapshot\` first, then load only the smallest extra sections needed.
3. If it does not exist, ask the user before initializing:
   "This project is not initialized with Breadcrumbs. Do you want me to create \`project-progress/\` here?"
4. Only initialize after the user says yes. Use:
   \`${command} init . --project "<project name>"\`
5. If the user says no, record a per-project opt-out outside the repo with:
   \`${command} state set . --state opted-out\`
   Then continue without creating progress files and do not ask again unless the user brings it up.

Never create or overwrite \`project-progress/\` silently. Keep progress updates compact and avoid secrets.

If the user asks you to test Breadcrumbs itself, follow the self-test report format from the package documentation and clearly mark each scenario PASS, FAIL, PARTIAL, or NOT TESTED.
${BOOTSTRAP_END}`;
}

const OLD_SPEC = "github:AndriiLavrekha/breadcrumbs";
const FIRST_TARBALL = releasePackage("0.9.0-rc.1");

export function requireLauncher(value: string | undefined): string {
  if (!value || !isLauncher(value)) throw new Error("Expected an absolute path ending in bin/launcher.mjs.");
  return value;
}

function isLauncher(value: string): boolean {
  return (path.win32.isAbsolute(value) || path.posix.isAbsolute(value)) && /[\\/]bin[\\/]launcher\.mjs$/.test(value);
}

// Accept an older generated block only when every other field still matches.
function managedSpec(file: string, value: unknown): LaunchSpec {
  if (typeof value !== "string") modified(file);
  if (isLauncher(value)) return { kind: "launcher", path: value };
  const version = value.match(/\/download\/v(\d+\.\d+\.\d+(?:-[\w.-]+)?)\//)?.[1];
  if (value === OLD_SPEC || (version && value === releasePackage(version))) return { kind: "npx", spec: value };
  return modified(file);
}

function mcpServerConfig(roots: string, launch: LaunchSpec) {
  const env: Record<string, string> = { PROJECT_PROGRESS_ROOTS: roots };
  if (launch.kind === "launcher") return { type: "stdio", command: "node", args: [launch.path, "mcp"], env };
  const { spec } = launch;
  if (spec === OLD_SPEC) env.npm_config_allow_git = "all";
  else if (spec !== FIRST_TARBALL) env.npm_config_allow_remote = "root";
  return {
    type: "stdio",
    command: "npx",
    args: ["-y", spec, "mcp"],
    env
  };
}

function codexMcpBlock(roots: string, launch: LaunchSpec): string {
  const { command, args, env } = mcpServerConfig(roots, launch);
  const settings = Object.entries(env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join("\n");
  return `${CODEX_MCP_START}
[mcp_servers.${MCP_SERVER_NAME}]
command = "${command}"
args = [${args.map((arg) => JSON.stringify(arg)).join(", ")}]
startup_timeout_sec = 20

[mcp_servers.${MCP_SERVER_NAME}.env]
${settings}
${CODEX_MCP_END}`;
}

function modified(file: string): never {
  throw new Error(`${file}: modified or conflicting Breadcrumbs configuration. Back up your changes and reconcile the managed content before retrying.`);
}

function legacyConflict(file: string): never {
  throw new Error(`${file}: modified or conflicting awesome-progress-tracker configuration. Back up this file and manually migrate the legacy content before retrying.`);
}

function parseSetting(file: string, value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "string") return parsed;
  } catch {
    return modified(file);
  }
  return modified(file);
}

type SelectRoots = (previous?: string) => string;

function editBlock(file: string, raw: string, agent: AgentTarget, roots: SelectRoots | undefined, launch: LaunchSpec, remove: boolean): string {
  const [start, end] = roots === undefined ? [BOOTSTRAP_START, BOOTSTRAP_END] : [CODEX_MCP_START, CODEX_MCP_END];
  const eol = raw.match(/\r?\n/)?.[0] ?? "\n";
  const block = (previous?: string) => (roots ? codexMcpBlock(roots(previous), launch) : bootstrapBlock(agent, launch)).replace(/\n/g, eol);
  if (start === CODEX_MCP_START && (LEGACY_MARKERS[start].some((marker) => raw.includes(marker)) ||
      /^\s*(?:\[\s*)?["']?mcp_servers["']?\s*\.\s*["']?awesome-progress-tracker["']?\s*[.\]=]/m.test(raw))) {
    legacyConflict(file);
  }
  const first = raw.indexOf(start);
  const last = raw.indexOf(end);
  if (first >= 0 || last >= 0) {
    if (first < 0 || last < first || raw.lastIndexOf(start) !== first || raw.lastIndexOf(end) !== last) modified(file);
    const before = raw.slice(0, first);
    const after = raw.slice(last + end.length);
    if ((before && !before.endsWith("\n")) || (after && !/^\r?\n/.test(after))) modified(file);
    const current = raw.slice(first, last + end.length).replace(/\r\n/g, "\n");
    let previous: string | undefined;
    if (start === CODEX_MCP_START) {
      const previousRoots = current.match(/^PROJECT_PROGRESS_ROOTS = (".*")$/m)?.[1];
      const launcher = current.match(/^args = \[("(?:[^"\\]|\\.)*"), "mcp"\]$/m)?.[1];
      const spec = managedSpec(file, launcher ? parseSetting(file, launcher)
        : current.match(/^args = \["-y", "([^"]+)", "mcp"\]$/m)?.[1]);
      if (!previousRoots) modified(file);
      previous = parseSetting(file, previousRoots);
      if (current !== codexMcpBlock(previous, spec)) modified(file);
    } else {
      const spec = managedSpec(file, current.match(/node "(.+?)" init \. --project/)?.[1]
        ?? current.match(/npx (?:--allow-remote=root )?--package=(\S+) breadcrumbs init/)?.[1]);
      if (current !== bootstrapBlock(agent, spec)) modified(file);
    }
    if (!remove) return before + block(previous) + after;
    return before.replace(/(\r?\n)\r?\n$/, "$1") + after.replace(/^\r?\n/, "");
  }
  if (remove) return raw;
  if (start === CODEX_MCP_START && /^\s*\[\s*mcp_servers\s*\.\s*["']?breadcrumbs["']?\s*[.\]]/m.test(raw)) modified(file);
  const separator = !raw ? "" : raw.endsWith("\n") ? eol : eol + eol;
  return raw + separator + block() + eol;
}

function jsonObject(file: string, text: string): Record<string, unknown> {
  const parsed: unknown = text.trim() ? JSON.parse(text.replace(/^\uFEFF/, "")) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} must contain a JSON object`);
  return parsed as Record<string, unknown>;
}

function editServers(file: string, raw: string, roots: SelectRoots, launch: LaunchSpec, remove: boolean): string {
  const config = jsonObject(file, raw);
  const servers = config.mcpServers === undefined ? {} : config.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw new Error(`${file}: mcpServers must be a JSON object`);
  const entries = servers as Record<string, unknown>;
  if (LEGACY_MCP_SERVER_NAME in entries) legacyConflict(file);
  let previousRoots: string | undefined;
  if (MCP_SERVER_NAME in entries) {
    const current = entries[MCP_SERVER_NAME] as ReturnType<typeof mcpServerConfig>;
    previousRoots = current?.env?.PROJECT_PROGRESS_ROOTS;
    const spec = managedSpec(file, current?.args?.[current.command === "node" ? 0 : 1]);
    if (typeof previousRoots !== "string" ||
        !isDeepStrictEqual(current, mcpServerConfig(previousRoots, spec))) modified(file);
  } else if (remove) return raw;
  if (remove) delete entries[MCP_SERVER_NAME];
  else entries[MCP_SERVER_NAME] = mcpServerConfig(roots(previousRoots), launch);
  config.mcpServers = entries;
  return JSON.stringify(config, null, 2) + "\n";
}

async function snapshot(file: string): Promise<string | undefined> {
  try {
    if (!(await fs.lstat(file)).isFile()) throw new Error(`${file}: expected a regular file`);
    return await readUtf8(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

interface Edit {
  file: string;
  before?: string;
  after?: string;
}

async function applyEdit(file: string, before?: string, after?: string): Promise<void> {
  if (await snapshot(file) !== before) throw new Error(`${file} changed on disk`);
  if (after === undefined) await fs.unlink(file);
  else {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeTextAtomic(file, after, before === undefined);
  }
}

async function applyPlan(edits: Edit[]): Promise<void> {
  const completed: Edit[] = [];
  try {
    for (const edit of edits) {
      if (edit.before === edit.after) continue;
      await applyEdit(edit.file, edit.before, edit.after);
      completed.push(edit);
    }
  } catch (error) {
    const failures: string[] = [];
    for (const { file, before, after } of completed.reverse()) {
      try {
        await applyEdit(file, after, before);
      } catch (rollback) {
        failures.push(`${file}: ${String(rollback)}`);
      }
    }
    if (failures.length) throw new Error(`${String(error)}\nRollback failed: ${failures.join("\n")}`);
    throw error;
  }
}

function providerFiles(agent: AgentTarget, homeDir: string, options: StatusOptions) {
  const profile = path.join(homeDir, "." + agent);
  const project = options.scope === "project";
  return {
    bootstrap: path.join(profile, agent === "codex" ? "AGENTS.md" : "CLAUDE.md"),
    mcpConfig: project ? path.join(options.cwd ?? process.cwd(), ".mcp.json")
      : agent === "codex" ? path.join(profile, "config.toml") : path.join(homeDir, ".claude.json"),
    skill: path.join(profile, "skills", "breadcrumbs", "SKILL.md"),
    legacySkill: path.join(profile, "skills", "awesome-progress-tracker", "SKILL.md")
  };
}

// Read and validate all targets before changing any of them. The MCP config is common to full and MCP-only installs.
export async function changeManagedFiles(
  agent: AgentTarget, homeDir: string, options: InstallOptions, roots: string, remove: boolean
): Promise<string[]> {
  const { bootstrap, mcpConfig, skill, legacySkill } = providerFiles(agent, homeDir, options);
  const launch: LaunchSpec = options.scope === "project" || remove
    ? { kind: "npx", spec: PACKAGE_SPEC }
    : { kind: "launcher", path: requireLauncher(options.launcher) };
  const selectRoots: SelectRoots = (previous) => options.scope === "project" ? roots : options.roots ?? previous ?? roots;
  return enqueueWrite(mcpConfig, async () => {
    const edits: Edit[] = [];
    if (options.scope !== "project") {
      const before = await snapshot(bootstrap);
      if (LEGACY_MARKERS[BOOTSTRAP_START].some((marker) => before?.includes(marker))) legacyConflict(bootstrap);
      if (agent === "codex" && await snapshot(legacySkill) !== undefined) legacyConflict(legacySkill);
      if (!options.mcpOnly && (!remove || before !== undefined)) {
        const after = editBlock(bootstrap, before ?? "", agent, undefined, launch, remove);
        edits.push({ file: bootstrap, before, after });
      }
      if (agent === "codex" && !options.mcpOnly) {
        const current = await snapshot(skill);
        const skillPath = path.join("skills", "breadcrumbs", "SKILL.md");
        const installed = await readUtf8(path.join(options.skillSource ?? PACKAGE_ROOT, skillPath));
        const normalized = current?.replace(/\r\n/g, "\n");
        if (normalized !== undefined && normalized !== installed.replace(/\r\n/g, "\n")) {
          if (!remove) modified(skill);
          const root = resolveInstallHome({ homeDir, breadcrumbsHome: options.breadcrumbsHome });
          const state = await readInstallState(root);
          if (state.kind === "unreadable") throw new Error(state.reason);
          if (state.kind === "missing") modified(skill);
          const active = await snapshot(path.join(homePaths(root).release(state.state.active), skillPath));
          if (normalized !== active?.replace(/\r\n/g, "\n")) modified(skill);
        }
        edits.push({ file: skill, before: current, after: remove ? undefined : installed });
      }
    }
    const before = await snapshot(mcpConfig);
    if (!remove || before !== undefined) {
      const after = agent === "codex" && options.scope !== "project"
        ? editBlock(mcpConfig, before ?? "", agent, selectRoots, launch, remove)
        : editServers(mcpConfig, before ?? "", selectRoots, launch, remove);
      edits.push({ file: mcpConfig, before, after });
    }
    await applyPlan(edits);
    return edits.filter((edit) => remove ? edit.before !== edit.after : edit.after !== undefined).map((edit) => edit.file);
  });
}

async function fileContains(filePath: string, value: string): Promise<boolean> {
  if (!(await pathExists(filePath))) return false;
  const content = await fs.readFile(filePath, "utf-8");
  const legacy = LEGACY_MARKERS[value];
  return content.includes(value) || Boolean(legacy && content.includes(legacy[0]));
}

// Claude Code records plugins in installed_plugins.json; a breadcrumbs entry with a present install path counts.
export async function claudePluginInstalled(homeDir: string): Promise<{ installed: boolean; version?: string }> {
  const file = path.join(homeDir, ".claude", "plugins", "installed_plugins.json");
  const registry = jsonObject(file, await snapshot(file) ?? "");
  const plugins = registry.plugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return { installed: false };
  for (const [key, entries] of Object.entries(plugins)) {
    if (key !== "breadcrumbs@breadcrumbs" || !Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || (entry.scope !== undefined && entry.scope !== "user")) continue;
      if (typeof entry.installPath === "string" && await pathExists(entry.installPath)) {
        return { installed: true, ...(typeof entry.version === "string" && { version: entry.version }) };
      }
    }
  }
  return { installed: false };
}

export async function fileProviderStatus(agent: AgentTarget, homeDir: string, options: StatusOptions, projectProgress: string): Promise<StatusResult & { pluginVersion?: string }> {
  const { bootstrap, mcpConfig, skill, legacySkill } = providerFiles(agent, homeDir, options);
  const projectScope = options.scope === "project";
  const projectInitialized = await pathExists(projectProgress);
  const bootstrapInstalled = !projectScope && await fileContains(bootstrap, BOOTSTRAP_START);
  if (agent === "claude" || projectScope) {
    const plugin = projectScope ? undefined : await claudePluginInstalled(homeDir);
    const { mcpServers } = jsonObject(mcpConfig, await snapshot(mcpConfig) ?? "");
    return {
      agent, projectInitialized, bootstrapInstalled,
      mcpConfigured: Boolean(mcpServers && typeof mcpServers === "object" && !Array.isArray(mcpServers) &&
        (MCP_SERVER_NAME in mcpServers || LEGACY_MCP_SERVER_NAME in mcpServers)),
      pluginInstalled: plugin?.installed ?? false,
      ...(plugin?.version && { pluginVersion: plugin.version }),
      files: { ...(!projectScope && { bootstrap }), mcpConfig, projectProgress }
    };
  }
  const target = !(await pathExists(skill)) && await pathExists(legacySkill) ? legacySkill : skill;
  return {
    agent, projectInitialized, bootstrapInstalled,
    mcpConfigured: await fileContains(mcpConfig, CODEX_MCP_START),
    skillInstalled: await pathExists(target),
    files: { bootstrap, skill: target, mcpConfig, projectProgress }
  };
}
