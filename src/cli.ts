#!/usr/bin/env node
import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseProjectSummary } from "./mcp/markdown.js";
import { enqueueWrite, pathExists, readUtf8 } from "./fs-util.js";
import { rootsFromEnv } from "./mcp/discovery.js";
import { indexDir, isUnderRoots, upsertIndexedProject } from "./mcp/index.js";
import { main as runMcpServer } from "./mcp/server.js";
import { writeCompaction } from "./compact-write.js";
import { planCompaction, readProgressFiles } from "./compact.js";
import { ProgressConflictError, todayIso } from "./mcp/writer.js";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "./package.js";
import { defaultCommandRunner, hermesChecks, hermesStatus, installHermes, uninstallHermes } from "./hermes.js";
import { sha256 } from "./hash.js";
import { detectHosts, findOnPath, planInstall, renderPlan, type Detection, type PlanRow } from "./install-plan.js";
import {
  enroll, homePaths, profileId, readInstallState, resolveInstallHome, writeInstallState, type Component, type Integration
} from "./install-home.js";
import { ensureInstalled, SHIM_NAMES, verifyRelease } from "./install-release.js";
import { changeManagedFiles, fileProviderStatus, requireLauncher } from "./file-install.js";
import {
  listProjectTrackingStates,
  resetProjectTrackingState,
  setProjectTrackingState
} from "./project-state.js";
import type { ProjectStateOptions, ProjectTrackingState, ProjectTrackingStateEntry } from "./project-state.js";

const TEMPLATE_DIR = path.join(PACKAGE_ROOT, "templates", "project-progress");

export { defaultCommandRunner };

export interface InitOptions {
  cwd?: string;
  targetDir?: string;
  projectName?: string;
  force?: boolean;
  today?: string;
  homeDir?: string;
}

export interface InitResult {
  targetProgressDir: string;
  createdFiles: string[];
}

export type AgentTarget = "claude" | "codex" | "hermes";

export interface CommandRunnerOptions {
  stdin?: string;
  timeout?: number;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandRunnerOptions
) => Promise<{ stdout: string; stderr: string }>;

export interface InstallOptions {
  launcher?: string;
  breadcrumbsHome?: string;
  skillSource?: string;
  agent?: AgentTarget;
  homeDir?: string;
  cwd?: string;
  roots?: string;
  mcpOnly?: boolean;
  scope?: InstallScope;
  commandRunner?: CommandRunner;
}

export interface InstallResult {
  agent: AgentTarget;
  writtenFiles: string[];
}

export interface StatusOptions {
  agent?: AgentTarget;
  scope?: InstallScope;
  homeDir?: string;
  cwd?: string;
  commandRunner?: CommandRunner;
}

export interface StatusResult {
  agent: AgentTarget;
  projectInitialized: boolean;
  bootstrapInstalled: boolean;
  mcpConfigured: boolean;
  // Claude only: the breadcrumbs plugin is registered and its install directory exists. It provides the
  // bootstrap (SessionStart hook) and MCP server itself, so no CLI-written files are needed.
  pluginInstalled?: boolean;
  skillInstalled?: boolean;
  files: Record<string, string>;
}

export type InstallScope = "user" | "project";

export interface UninstallOptions {
  breadcrumbsHome?: string;
  agent?: AgentTarget;
  homeDir?: string;
  commandRunner?: CommandRunner;
}

export interface UninstallResult {
  agent: AgentTarget;
  changedFiles: string[];
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  message: string;
}

export interface DoctorResult {
  agent: AgentTarget;
  ok: boolean;
  checks: DoctorCheck[];
}

export function helpText(): string {
  return `Breadcrumbs

Usage:
  breadcrumbs install [--all | -g claude|codex|hermes] [--roots <paths>] [--verify]
  breadcrumbs install-mcp [--all | -g claude|codex] [--roots <paths>] [--local] [--verify]
  breadcrumbs install-mcp -g hermes [--roots <paths>] [--verify]
  breadcrumbs doctor [-g claude|codex|hermes] [--json]
  breadcrumbs uninstall [-g claude|codex|hermes]
  breadcrumbs uninstall [-g claude|codex] --scope project
  breadcrumbs status [-g claude|codex|hermes]
  breadcrumbs state list
  breadcrumbs state set [directory] --state opted-in|opted-out|initialized|unknown
  breadcrumbs state reset [directory]
  breadcrumbs init [directory] [--project <name>] [--force]
  breadcrumbs compact [directory] [--write]
  breadcrumbs mcp
  breadcrumbs help

Commands:
  install  Install bootstrap instructions for Claude Code/Codex or Skill + MCP for Hermes.
  install-mcp  Install only MCP configuration; Hermes MCP is profile-managed.
  --all  Install for all detected supported hosts without prompting.
  doctor  Verify the agent-specific install plus project/index state.
  uninstall  Remove managed instructions or skill plus MCP configuration.
  status  Show project and agent-specific installation status.
  state  List, set, or reset per-project opt-in/opt-out state.
  init   Create project-progress/ Markdown files in a project.
  compact  Move old progress history into Archive.md (dry run unless --write).
  mcp    Start the Breadcrumbs MCP stdio server.
  help   Show this help.

Aliases:
  awesome-progress-tracker, project-progress (same commands and data)

Environment:
  PROJECT_PROGRESS_ROOTS  Semicolon-separated roots scanned by the MCP server.
`;
}

function inferProjectName(targetRoot: string): string {
  const name = path.basename(path.resolve(targetRoot));
  return name || "Project";
}

function replaceTemplateValues(markdown: string, options: Required<Pick<InitOptions, "projectName" | "today">> & { targetRoot: string }): string {
  return markdown.replace(/Example Project|C:\/path\/to\/project|2026-06-26/g, (placeholder) => {
    if (placeholder === "Example Project") return options.projectName;
    if (placeholder === "C:/path/to/project") return options.targetRoot.replace(/\\/g, "/");
    return options.today;
  });
}

export async function initProject(options: InitOptions = {}): Promise<InitResult> {
  const cwd = options.cwd ?? process.cwd();
  const targetRoot = path.resolve(cwd, options.targetDir ?? ".");
  const projectName = options.projectName ?? inferProjectName(targetRoot);
  const today = options.today ?? todayIso();
  const targetProgressDir = path.join(targetRoot, "project-progress");

  if (!projectName.trim() || /[\r\n]/.test(projectName)) throw new Error("Project name must be a non-empty single line.");
  if (/[\r\n]/.test(targetRoot)) throw new Error("Project path cannot contain line breaks.");
  await fs.mkdir(targetProgressDir, { recursive: true });
  const entries = await fs.readdir(TEMPLATE_DIR, { withFileTypes: true });
  const createdFiles: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;

    const sourcePath = path.join(TEMPLATE_DIR, entry.name);
    const targetPath = path.join(targetProgressDir, entry.name);
    const source = await fs.readFile(sourcePath, "utf-8");
    try {
      await fs.writeFile(targetPath, replaceTemplateValues(source, { projectName, targetRoot, today }), {
        flag: options.force ? "w" : "wx"
      });
    } catch (error) {
      if (!options.force && (error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    createdFiles.push(targetPath);
  }

  if (createdFiles.length === 0 && !options.force) {
    throw new Error(`project-progress already exists at ${targetProgressDir}. Use --force to overwrite template files.`);
  }

  return { targetProgressDir, createdFiles };
}

export async function initProjectAndIndex(options: InitOptions = {}): Promise<InitResult> {
  const result = await initProject(options);
  const progressPath = path.join(result.targetProgressDir, "Progress.md");
  const markdown = await fs.readFile(progressPath, "utf-8");
  await upsertIndexedProject(parseProjectSummary(markdown, progressPath), { homeDir: options.homeDir });
  await setProjectTrackingState(path.resolve(options.cwd ?? process.cwd(), options.targetDir ?? "."), "initialized", {
    homeDir: options.homeDir
  });
  return result;
}

function normalizeRoots(options: Pick<InstallOptions, "cwd" | "roots">): string {
  return options.roots ?? path.resolve(options.cwd ?? process.cwd()).replace(/\\/g, "/");
}

function homeDirectory(options: StatusOptions): string {
  const homeDir = options.homeDir ?? process.env.HOME ?? process.env.USERPROFILE;
  if (!homeDir) throw new Error("Could not determine the user home directory.");
  return homeDir;
}

export async function installAgent(options: InstallOptions = {}): Promise<InstallResult> {
  const agent = options.agent ?? "claude";
  const roots = normalizeRoots(options);
  if (agent === "hermes" && options.scope === "project") {
    throw new Error("Hermes only supports profile-managed MCP; project-local MCP install and uninstall are not supported.");
  }
  if (options.scope !== "project" && options.launcher === undefined) {
    const root = path.resolve(resolveInstallHome(options));
    const { activeVersion } = await ensureInstalled({ root });
    const paths = homePaths(root);
    options = { ...options, launcher: paths.launcher, skillSource: options.skillSource ?? paths.release(activeVersion) };
  }
  const writtenFiles = agent === "hermes"
    ? await installHermes(options, roots, requireLauncher(options.launcher))
    : await changeManagedFiles(agent, homeDirectory(options), options, roots, false);
  return { agent, writtenFiles };
}

export async function uninstallAgent(options: UninstallOptions = {}): Promise<UninstallResult> {
  const agent = options.agent ?? "claude";
  const changedFiles = agent === "hermes"
    ? await uninstallHermes(options)
    : await changeManagedFiles(agent, homeDirectory(options), options, "", true);
  return { agent, changedFiles };
}

export async function uninstallProjectMcp(cwd = process.cwd(), agent: AgentTarget = "claude"): Promise<UninstallResult> {
  if (agent === "hermes") throw new Error("Hermes only supports profile-managed MCP.");
  const changedFiles = await changeManagedFiles(agent, cwd, { scope: "project", cwd }, "", true);
  return { agent, changedFiles };
}

export async function readStatus(options: StatusOptions = {}): Promise<StatusResult> {
  const agent = options.agent ?? "claude";
  const projectProgress = path.join(options.cwd ?? process.cwd(), "project-progress", "Progress.md");
  return agent === "hermes"
    ? hermesStatus(options, projectProgress)
    : fileProviderStatus(agent, homeDirectory(options), options, projectProgress);
}

function printInstalled(result: InstallResult, mcpOnly: boolean): string {
  const message = result.agent === "hermes"
    ? `Installed Breadcrumbs ${mcpOnly ? "MCP server" : "Skill + MCP"} for Hermes.`
    : `Installed Breadcrumbs ${mcpOnly ? "MCP config" : "bootstrap"} for ${result.agent}.`;
  console.log(message);
  for (const file of result.writtenFiles) {
    console.log(`- ${file}`);
  }
  if (result.agent === "hermes") {
    console.log(`Restart Hermes so it reloads the ${mcpOnly ? "" : "skill and "}MCP server.`);
    console.log(
      "Run `breadcrumbs status -g hermes` and `breadcrumbs doctor -g hermes` to verify setup."
    );
  } else if (mcpOnly) {
    console.log("Restart Claude Code/Codex so it reloads MCP config.");
  } else {
    console.log("Restart Claude Code/Codex so it reloads bootstrap instructions and MCP config.");
    console.log(`Run \`breadcrumbs doctor -g ${result.agent}\` to verify setup.`);
  }
  return message;
}

async function askSelection(text: string): Promise<string> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await input.question(text);
  } finally {
    input.close();
  }
}

function printPathGuidance(bin: string): void {
  const ownBin = path.join(PACKAGE_ROOT, "..", "..", ".bin");
  let onPath = false;
  for (const name of SHIM_NAMES) {
    const file = findOnPath(name);
    if (!file) continue;
    const directory = path.dirname(file);
    if (!path.relative(directory, bin)) {
      if (name === "breadcrumbs") onPath = true;
    } else if (path.relative(directory, ownBin)) {
      console.log(`${file} was left unchanged.`);
    }
  }
  if (onPath) return;
  if (process.platform === "win32") {
    const escaped = bin.replace(/[`"$]/g, "`$&");
    console.log("Add Breadcrumbs to your user PATH in PowerShell:");
    console.log(`[Environment]::SetEnvironmentVariable("Path", "${escaped};" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")`);
  } else {
    const escaped = bin.replace(/[\\`"$]/g, "\\$&");
    console.log("Add this line to your shell profile:");
    console.log(`export PATH="${escaped}:$PATH"`);
  }
}

interface HostResult {
  host: AgentTarget;
  ok: boolean;
  message: string;
}

export async function installSelected(options: Pick<InstallOptions,
  "homeDir" | "breadcrumbsHome" | "agent" | "roots" | "mcpOnly" | "commandRunner"> & {
  interactive: boolean;
  all?: boolean;
  prompt?: (text: string) => Promise<string>;
}): Promise<{ rows: PlanRow[]; results: HostResult[] }> {
  const homeDir = homeDirectory(options);
  const root = path.resolve(resolveInstallHome(options));
  const paths = homePaths(root);
  const agent = options.agent ?? (options.interactive || options.all ? undefined : "claude");
  const detections: Detection[] = agent === "hermes"
    ? [{ host: agent, detected: true, supported: true, managed: false }]
    : await detectHosts({ homeDir, commandRunner: options.commandRunner ?? defaultCommandRunner, hosts: agent && [agent] });
  const rows = planInstall(detections, options);
  const results: HostResult[] = [];
  if (agent && detections[0].error) {
    const message = detections[0].error;
    console.log(`${agent}: ${message}`);
    return { rows, results: [{ host: agent, ok: false, message }] };
  }
  if (options.mcpOnly) {
    for (const row of rows) {
      if (row.selectable && !detections[row.index - 1].native) row.action = "Install MCP only";
    }
  }
  if (options.interactive) {
    console.log(renderPlan(rows, root, paths.launcher));
    const answer = (await (options.prompt ?? askSelection)("Enter to apply, numbers to choose (e.g. 1,3), q to cancel: ")).trim();
    if (answer === "q") return { rows, results };
    if (answer) {
      const choices = answer.split(",").map(value => value.trim());
      for (const value of choices) {
        if (!/^\d+$/.test(value) || !rows[Number(value) - 1]?.selectable) {
          throw new Error("Invalid selection: " + value);
        }
      }
      const selected = choices.map(Number);
      for (const row of rows) row.selected = selected.includes(row.index);
    }
  } else if (options.all) {
    console.log(renderPlan(rows, root, paths.launcher));
  }

  const { activeVersion } = await ensureInstalled({ root });
  if (activeVersion !== PACKAGE_VERSION) console.log(`Breadcrumbs ${activeVersion} is already installed; integrations use it.`);
  const additions: Integration[] = [];
  for (const { host, index, selected, note } of rows) {
    if (!selected || host === "gemini" || host === "antigravity") continue;
    const profile = profileId(host, homeDir);
    try {
      if (detections[index - 1].native) {
        const message = `Using the native Breadcrumbs plugin for ${host}.`;
        console.log(message);
        if (note && !options.interactive && !options.all) console.log(note);
        additions.push({ host, profile, scope: "user", component: "plugin", owner: "native-plugin" });
        results.push({ host, ok: true, message });
        continue;
      }
      const result = await installAgent({
        ...options, agent: host, homeDir, launcher: paths.launcher, skillSource: paths.release(activeVersion)
      });
      const components: Component[] = options.mcpOnly ? ["mcp"]
        : host === "hermes" ? ["skill", "mcp"] : host === "codex" ? ["bootstrap", "mcp", "skill"] : ["bootstrap", "mcp"];
      const digest = host === "codex" && !options.mcpOnly
        ? sha256(await readUtf8(path.join(homeDir, ".codex", "skills", "breadcrumbs", "SKILL.md"))) : undefined;
      for (const component of components) {
        additions.push({
          host, profile, scope: "user", component, owner: host === "hermes" ? "host-registration" : "managed-file",
          ...(component === "skill" && digest && { digest })
        });
      }
      results.push({ host, ok: true, message: printInstalled(result, !!options.mcpOnly) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`${host}: ${message}`);
      results.push({ host, ok: false, message });
    }
  }
  if (additions.length) {
    await enqueueWrite(paths.state, async () => {
      const current = await readInstallState(root);
      if (current.kind === "unreadable") throw new Error(current.reason);
      if (current.kind === "missing") throw new Error("Installation state disappeared. Run install again.");
      await writeInstallState(root, additions.reduce(enroll, current.state));
    });
  }
  printPathGuidance(paths.bin);
  return { rows, results };
}

async function hasNativePlugin(host: AgentTarget, options: StatusOptions): Promise<boolean> {
  const [detection] = await detectHosts({
    hosts: [host], homeDir: homeDirectory(options), commandRunner: options.commandRunner ?? defaultCommandRunner
  });
  if (detection.error) throw new Error(detection.error);
  return !!detection.native;
}

async function removeEnrollments(host: AgentTarget, nativeOnly = false): Promise<void> {
  const root = path.resolve(resolveInstallHome());
  const profile = profileId(host, homeDirectory({}));
  await enqueueWrite(homePaths(root).state, async () => {
    const current = await readInstallState(root);
    if (current.kind === "unreadable") console.log(current.reason);
    if (current.kind !== "ok") return;
    const state = current.state;
    const integrations = state.integrations.filter(entry =>
      entry.host !== host || entry.profile !== profile || (nativeOnly && entry.component !== "plugin")
    );
    if (integrations.length !== state.integrations.length) await writeInstallState(root, { ...state, integrations });
  });
}

async function checkLauncher(options: StatusOptions): Promise<DoctorCheck> {
  const root = path.resolve(resolveInstallHome(options));
  const paths = homePaths(root);
  const name = "launcher";
  const current = await readInstallState(root);
  if (current.kind === "missing") return { name, ok: true, message: "Breadcrumbs home is not installed" };
  if (current.kind === "unreadable") return { name, ok: false, message: current.reason };
  try {
    if (!(await fs.lstat(paths.launcher)).isFile()) throw new Error("Invalid launcher: " + paths.launcher);
    await verifyRelease(paths.release(current.state.active), current.state.active);
    return { name, ok: true, message: `Breadcrumbs ${current.state.active} is installed` };
  } catch (error) {
    return { name, ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function checkNpx(commandRunner: CommandRunner = defaultCommandRunner): Promise<DoctorCheck> {
  if (process.env.npm_execpath) {
    return { name: "npx", ok: true, message: "npm/npx runtime is available" };
  }

  try {
    // On Windows npx ships as a .cmd shim.
    const command = process.platform === "win32" ? "cmd.exe" : "npx";
    const args = process.platform === "win32" ? ["/d", "/s", "/c", "npx --version"] : ["--version"];
    await commandRunner(command, args, { timeout: 10000 });
    return { name: "npx", ok: true, message: "npx is available" };
  } catch {
    return { name: "npx", ok: false, message: "npx is not available on PATH" };
  }
}

// homeDir is only an explicit override; left undefined this follows AWESOME_PROGRESS_TRACKER_HOME like the index does.
async function checkIndexWritable(homeDir?: string): Promise<DoctorCheck> {
  const dir = indexDir(homeDir);
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.access(dir, fs.constants.W_OK);
    return { name: "index", ok: true, message: `${dir} is available` };
  } catch {
    return { name: "index", ok: false, message: `${dir} is not writable` };
  }
}

// Reports this environment's roots only: the MCP server reads its own launch environment, which doctor cannot see.
// Never fails the doctor run, because exact-path reads work without roots.
function checkRoots(progressPath: string, projectInitialized: boolean): DoctorCheck {
  const roots = rootsFromEnv();
  if (roots.length === 0) {
    return {
      name: "roots",
      ok: true,
      message:
        "warning: PROJECT_PROGRESS_ROOTS is not set in this environment. If the MCP server has none either (Claude plugin installs set none), " +
        "list_projects only shows projects that were initialized, opened by exact path, or had a session started in them. " +
        "Set it (semicolon-separated) where the agent launches, then restart the session."
    };
  }
  const list = roots.join(";");
  if (projectInitialized && !isUnderRoots(progressPath, roots)) {
    return {
      name: "roots",
      ok: true,
      message:
        `warning: PROJECT_PROGRESS_ROOTS=${list}, but this project (${progressPath}) is outside them, so refresh_projects will not discover it. ` +
        "Add its parent folder, then restart the session."
    };
  }
  return { name: "roots", ok: true, message: `PROJECT_PROGRESS_ROOTS=${list}` };
}

export async function runDoctor(options: StatusOptions & { mcpOnly?: boolean } = {}): Promise<DoctorResult> {
  const agent = options.agent ?? "claude";
  const runtime = options.scope === "project" ? await checkNpx(options.commandRunner) : await checkLauncher(options);
  if (agent === "hermes") {
    const projectPath = path.join(options.cwd ?? process.cwd(), "project-progress", "Progress.md");
    const checks: DoctorCheck[] = [
      ...await hermesChecks(options),
      runtime,
      await checkIndexWritable(options.homeDir),
      checkRoots(projectPath, await pathExists(projectPath)),
      {
        name: "project",
        ok: true,
        message: (await pathExists(projectPath))
          ? "current project has project-progress/Progress.md"
          : "current project is not initialized; the agent should ask before initializing"
      }
    ];

    return {
      agent,
      ok: checks.every((check) => check.ok),
      checks
    };
  }

  const status = await readStatus(options);
  const codexPlugin = agent === "codex" && options.scope !== "project" && await hasNativePlugin(agent, options);
  const mcpOnly = options.mcpOnly || options.scope === "project";
  const integrationChecks = codexPlugin ? [
    { name: "plugin", ok: true, message: "Breadcrumbs plugin is registered in Codex" }
  ] : [
    ...(mcpOnly ? [] : [{
      name: "bootstrap",
      ok: status.bootstrapInstalled || status.pluginInstalled === true,
      message: status.bootstrapInstalled
        ? "bootstrap instructions are installed"
        : status.pluginInstalled
          ? "breadcrumbs plugin is installed (it provides the bootstrap via its SessionStart hook)"
          : "bootstrap instructions are missing"
    }]),
    {
      name: "mcp",
      ok: status.mcpConfigured || status.pluginInstalled === true,
      message: status.mcpConfigured
        ? "MCP config is installed"
        : status.pluginInstalled
          ? "breadcrumbs plugin is installed (it provides the MCP server)"
          : "MCP config is missing"
    }
  ];
  const checks: DoctorCheck[] = [
    runtime,
    ...integrationChecks,
    await checkIndexWritable(options.homeDir),
    checkRoots(status.files.projectProgress, status.projectInitialized),
    {
      name: "project",
      ok: true,
      message: status.projectInitialized
        ? "current project has project-progress/Progress.md"
        : "current project is not initialized; the agent should ask before initializing"
    }
  ];

  if (agent === "codex" && !mcpOnly && !codexPlugin) {
    checks.push({
      name: "skill",
      ok: status.skillInstalled === true,
      message: status.skillInstalled ? "Codex skill is installed" : "Codex skill is missing"
    });
  }

  return {
    agent,
    ok: checks.every((check) => check.ok),
    checks
  };
}

interface ParsedArgs {
  all?: boolean;
  command: string;
  stateCommand?: string;
  targetDir?: string;
  projectName?: string;
  agent?: AgentTarget;
  roots?: string;
  scope?: InstallScope;
  trackingState?: ProjectTrackingState;
  verify: boolean;
  force: boolean;
  json?: boolean;
  write?: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const parsed: ParsedArgs = { command, force: false, verify: false };

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--all" && (command === "install" || command === "install-mcp")) {
      parsed.all = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--verify") {
      parsed.verify = true;
    } else if (arg === "--write") {
      parsed.write = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--local") {
      parsed.scope = "project";
    } else if (arg === "--project") {
      const value = rest[index + 1];
      if (!value) throw new Error("--project requires a value");
      parsed.projectName = value;
      index += 1;
    } else if (arg.startsWith("--project=")) {
      parsed.projectName = arg.slice("--project=".length);
    } else if (arg === "-g" || arg === "--agent") {
      const value = rest[index + 1];
      if (value !== "claude" && value !== "codex" && value !== "hermes") {
        throw new Error(`${arg} requires claude, codex, or hermes`);
      }
      parsed.agent = value;
      index += 1;
    } else if (arg.startsWith("--agent=")) {
      const value = arg.slice("--agent=".length);
      if (value !== "claude" && value !== "codex" && value !== "hermes") {
        throw new Error("--agent requires claude, codex, or hermes");
      }
      parsed.agent = value;
    } else if (arg === "--roots") {
      const value = rest[index + 1];
      if (!value) throw new Error("--roots requires a value");
      parsed.roots = value;
      index += 1;
    } else if (arg.startsWith("--roots=")) {
      parsed.roots = arg.slice("--roots=".length);
    } else if (arg === "--scope") {
      const value = rest[index + 1];
      if (value !== "user" && value !== "project") {
        throw new Error("--scope requires user or project");
      }
      parsed.scope = value;
      index += 1;
    } else if (arg.startsWith("--scope=")) {
      const value = arg.slice("--scope=".length);
      if (value !== "user" && value !== "project") {
        throw new Error("--scope requires user or project");
      }
      parsed.scope = value;
    } else if (arg === "--state") {
      const value = rest[index + 1];
      if (!isTrackingState(value)) throw new Error("--state requires opted-in, opted-out, initialized, or unknown");
      parsed.trackingState = value;
      index += 1;
    } else if (arg.startsWith("--state=")) {
      const value = arg.slice("--state=".length);
      if (!isTrackingState(value)) throw new Error("--state requires opted-in, opted-out, initialized, or unknown");
      parsed.trackingState = value;
    } else if (parsed.command === "state" && !parsed.stateCommand) {
      parsed.stateCommand = arg;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!parsed.targetDir) {
      parsed.targetDir = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  if (parsed.all && (parsed.agent || parsed.scope === "project")) {
    throw new Error("--all cannot be combined with -g, --agent or project scope.");
  }

  if (
    parsed.agent === "hermes" &&
    parsed.scope === "project" &&
    (parsed.command === "install" || parsed.command === "install-mcp" || parsed.command === "uninstall")
  ) {
    throw new Error(
      "Hermes only supports profile-managed MCP; project-local MCP install and uninstall are not supported."
    );
  }

  return parsed;
}

function isTrackingState(value: string | undefined): value is ProjectTrackingState {
  return value === "unknown" || value === "opted-in" || value === "opted-out" || value === "initialized";
}

export interface ProjectStateCommandOptions extends ProjectStateOptions {
  targetDir?: string;
  state?: ProjectTrackingState;
}

function targetForState(options: Pick<ProjectStateCommandOptions, "targetDir">): string {
  return path.resolve(options.targetDir ?? process.cwd());
}

export async function listStateEntries(options: ProjectStateOptions = {}): Promise<ProjectTrackingStateEntry[]> {
  return listProjectTrackingStates(options);
}

export async function setProjectState(options: ProjectStateCommandOptions): Promise<ProjectTrackingStateEntry> {
  if (!options.state) throw new Error("state set requires --state");
  return setProjectTrackingState(targetForState(options), options.state, options);
}

export async function resetProjectState(options: ProjectStateCommandOptions = {}): Promise<{ reset: boolean; path: string }> {
  const target = targetForState(options);
  return {
    reset: await resetProjectTrackingState(target, options),
    path: target.replace(/\\/g, "/")
  };
}

function printDoctor(result: DoctorResult, json = false): number {
  if (json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(`doctor_agent: ${result.agent}`);
    console.log(`doctor_ok: ${result.ok}`);
    for (const check of result.checks) {
      console.log(`${check.ok ? "ok" : "fail"} ${check.name}: ${check.message}`);
    }
  }
  return result.ok ? 0 : 1;
}

export interface CompactReport {
  progressDir: string;
  written: boolean;
  files: Array<{ file: string; beforeBytes: number; afterBytes: number; moved: string[] }>;
  folded: number;
  repaired: string[];
  notes: string[];
}

export async function compactProject(options: { targetDir?: string; write?: boolean; date?: string } = {}): Promise<CompactReport> {
  const progressDir = path.join(path.resolve(options.targetDir ?? process.cwd()), "project-progress");
  const sources = await readProgressFiles(progressDir);
  if (!sources.has("Progress.md")) {
    throw new Error(`No project-progress/Progress.md under ${path.dirname(progressDir)}`);
  }

  const plan = planCompaction(
    new Map([...sources].map(([name, source]) => [name, source.text])),
    options.date ?? new Date().toISOString().slice(0, 10)
  );
  const report: CompactReport = {
    progressDir,
    written: false,
    files: [...sources].map(([name, source]) => ({
      file: name,
      beforeBytes: Buffer.byteLength(source.raw, "utf-8"),
      afterBytes: Buffer.byteLength((plan.outputs.get(name) ?? source.text).replace(/\n/g, source.eol), "utf-8"),
      moved: plan.moved.get(name) ?? []
    })),
    folded: plan.folded.length,
    repaired: plan.repaired,
    notes: plan.notes
  };
  if (!options.write || (plan.outputs.size === 0 && !await pathExists(path.join(progressDir, ".breadcrumbs-compact.json")))) return report;

  const written: string[] = [];
  try {
    await writeCompaction(progressDir, sources, plan, written);
  } catch (error) {
    if (error instanceof ProgressConflictError) {
      throw new Error(withWritten(`${path.basename(error.filePath)} changed while compact was running; rerun compact.`, written));
    }
    if (written.length > 0 && error instanceof Error) throw new Error(withWritten(error.message, written));
    throw error;
  }
  return { ...report, written: true };
}

// A failure after the first write leaves the folder half-compacted; say which files already changed.
export function withWritten(message: string, written: string[]): string {
  return written.length > 0 ? `${message} Already written: ${written.join(", ")}.` : message;
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export async function runCli(argv = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs(argv);

  if (parsed.command === "help" || parsed.command === "--help" || parsed.command === "-h") {
    console.log(helpText());
    return 0;
  }

  if (parsed.command === "install-mcp" || parsed.command === "install") {
    const mcpOnly = parsed.command === "install-mcp" || parsed.scope === "project";
    if (parsed.scope === "project") {
      const options = { agent: parsed.agent, scope: parsed.scope, mcpOnly };
      printInstalled(await installAgent({ ...options, roots: parsed.roots }), mcpOnly);
      return parsed.verify ? printDoctor(await runDoctor(options)) : 0;
    }
    const { results } = await installSelected({
      agent: parsed.agent, all: parsed.all, roots: parsed.roots, mcpOnly,
      interactive: !!(process.stdin.isTTY && process.stdout.isTTY && !parsed.agent && !parsed.all)
    });
    let failed = results.some(result => !result.ok);
    if (parsed.verify) {
      for (const { host, ok } of results) {
        if (ok && printDoctor(await runDoctor({ agent: host, mcpOnly }))) failed = true;
      }
    }
    return failed ? 1 : 0;
  }

  if (parsed.command === "doctor") {
    return printDoctor(await runDoctor({ agent: parsed.agent, scope: parsed.scope }), parsed.json);
  }

  if (parsed.command === "uninstall") {
    const agent = parsed.agent ?? "claude";
    if (parsed.scope !== "project" && agent !== "hermes" && await hasNativePlugin(agent, {})) {
      await removeEnrollments(agent, true);
      console.log(`Left the native ${agent} plugin and managed files unchanged.`);
      return 0;
    }
    const result = parsed.scope === "project"
      ? await uninstallProjectMcp(process.cwd(), parsed.agent)
      : await uninstallAgent({ agent: parsed.agent });
    if (parsed.scope !== "project") await removeEnrollments(result.agent);
    if (parsed.scope === "project") {
      console.log(`Removed project MCP config for ${result.agent}.`);
    } else if (result.agent === "hermes") {
      console.log("Removed Breadcrumbs Skill + MCP for Hermes.");
    } else {
      console.log(`Removed Breadcrumbs bootstrap for ${result.agent}.`);
    }
    for (const file of result.changedFiles) {
      console.log(`- ${file}`);
    }
    return 0;
  }

  if (parsed.command === "status") {
    const status = await readStatus({ agent: parsed.agent, scope: parsed.scope });
    if (parsed.scope !== "project") {
      const root = path.resolve(resolveInstallHome());
      const current = await readInstallState(root);
      console.log(`install_home: ${root}`);
      console.log(`active_version: ${current.kind === "ok" ? current.state.active : current.kind === "missing" ? "none" : "unknown"}`);
      if (current.kind === "unreadable") console.log(current.reason);
      if (current.kind === "ok") {
        for (const { host, component, owner } of current.state.integrations) {
          console.log(`enrolled: ${host} ${component} ${owner}`);
        }
      }
    }
    console.log(`agent: ${status.agent}`);
    console.log(`project_initialized: ${status.projectInitialized}`);
    console.log(`bootstrap_installed: ${status.bootstrapInstalled}`);
    console.log(`mcp_configured: ${status.mcpConfigured}`);
    if (status.skillInstalled !== undefined) {
      console.log(`skill_installed: ${status.skillInstalled}`);
    }
    for (const [label, file] of Object.entries(status.files)) {
      console.log(`${label}: ${file}`);
    }
    return 0;
  }

  if (parsed.command === "state") {
    const subcommand = parsed.stateCommand ?? "list";
    if (subcommand === "list") {
      const entries = await listStateEntries();
      if (entries.length === 0) {
        console.log("No project tracking state recorded.");
      } else {
        for (const entry of entries) {
          console.log(`${entry.state}\t${entry.path}\t${entry.updatedAt}`);
        }
      }
      return 0;
    }
    if (subcommand === "set") {
      const entry = await setProjectState({
        targetDir: parsed.targetDir,
        state: parsed.trackingState
      });
      console.log(`state: ${entry.state}`);
      console.log(`project: ${entry.path}`);
      return 0;
    }
    if (subcommand === "reset") {
      const result = await resetProjectState({ targetDir: parsed.targetDir });
      console.log(`reset: ${result.reset}`);
      console.log(`project: ${result.path}`);
      return 0;
    }
    throw new Error("state requires list, set, or reset");
  }

  if (parsed.command === "init") {
    const result = await initProjectAndIndex({
      targetDir: parsed.targetDir,
      projectName: parsed.projectName,
      force: parsed.force
    });
    console.log(`Initialized ${result.targetProgressDir}`);
    return 0;
  }

  if (parsed.command === "compact") {
    const report = await compactProject({ targetDir: parsed.targetDir, write: parsed.write });
    const noBlocksMoved =
      report.folded === 0 && report.repaired.length === 0 && report.files.every((file) => file.moved.length === 0);
    console.log(
      report.written
        ? noBlocksMoved
          ? "compact: written (no blocks moved)"
          : "compact: written"
        : parsed.write
          ? "compact: nothing to change"
          : "compact: dry run, nothing written (add --write to apply)"
    );
    for (const file of report.files) {
      console.log(`${file.file}: ${formatKb(file.beforeBytes)} -> ${formatKb(file.afterBytes)}, ${file.moved.length} blocks moved`);
      for (const heading of file.moved) console.log(`  - ${heading}`);
    }
    if (report.folded > 0) console.log(`Done: ${report.folded} lines folded into Archive.md`);
    for (const name of report.repaired) console.log(`repaired garbled characters: ${name}`);
    for (const note of report.notes) console.log(`note: ${note}`);
    return 0;
  }

  if (parsed.command === "mcp") {
    await runMcpServer();
    return 0;
  }

  throw new Error(`Unknown command: ${parsed.command}\n\n${helpText()}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  runCli().then((code) => {
    process.exitCode = code;
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
