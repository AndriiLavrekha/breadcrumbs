#!/usr/bin/env node
import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { validateProgressFile } from "./hook/validator.js";
import { enqueueWrite, pathExists, readUtf8 } from "./fs-util.js";
import { rootsFromEnv } from "./mcp/discovery.js";
import { indexDir, isUnderRoots, upsertIndexedProject } from "./mcp/index.js";
import { main as runMcpServer } from "./mcp/server.js";
import { writeCompaction, withProgressWrite } from "./compact-write.js";
import { planCompaction, readProgressFiles } from "./compact.js";
import { ProgressConflictError, todayIso } from "./mcp/writer.js";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "./package.js";
import { defaultCommandRunner, hermesChecks, hermesStatus, installHermes, uninstallHermes } from "./hermes.js";
import { sha256 } from "./hash.js";
import { detectHosts, findOnPath, labels, pickHosts, planInstall, renderPlan, type Detection, type PlanRow } from "./install-plan.js";
import {
  AGENTS, type AgentTarget, claudeConfig, enroll, homePaths, profileId, readInstallState, resolveInstallHome, writeInstallState, type Component, type Integration
} from "./install-home.js";
import { ensureInstalled, maintainRelease, probeRuntime, SHIM_NAMES, verifyRelease } from "./install-release.js";
import { runWorkflow } from "./workflow-cli.js";
import { changeManagedFiles, fileProviderStatus, legacyBootstrapNotice, managedBootstrapMatches, managedMcpMatches, providerFiles, requireLauncher } from "./file-install.js";
import {
  listProjectTrackingStates,
  readProjectTrackingState,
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

export type { AgentTarget };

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
  activeVersion?: string;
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
  breadcrumbs install [--all | -g claude|codex|agy|grok|hermes] [--roots <paths>] [--verify | --dry-run]
  breadcrumbs install-mcp [--all | -g claude|codex] [--roots <paths>] [--local] [--verify]
  breadcrumbs install-mcp -g agy|grok [--roots <paths>] [--verify]
  breadcrumbs install-mcp -g hermes [--roots <paths>] [--verify]
  breadcrumbs doctor [-g claude|codex|agy|grok|hermes] [--probe] [--json]
  breadcrumbs repair [--dry-run]
  breadcrumbs update [--check | --dry-run]
  breadcrumbs rollback [--dry-run]
  breadcrumbs uninstall [-g claude|codex|agy|grok|hermes]
  breadcrumbs uninstall [-g claude|codex] --scope project
  breadcrumbs status [-g claude|codex|agy|grok|hermes]
  breadcrumbs state list
  breadcrumbs state get [directory] [--json]
  breadcrumbs state set [directory] --state opted-in|opted-out|initialized|unknown
  breadcrumbs state reset [directory]
  breadcrumbs init [directory] [--project <name>] [--force]
  breadcrumbs compact [directory] [--write] [--repair-encoding]
  breadcrumbs resume [directory] [--section <name> | --share] [--json]
  breadcrumbs check [directory] [--json]
  breadcrumbs search [directory] --query <text> [--archive] [--json]
  breadcrumbs projects [--inbox blocked|failed|review|stale] [--status <state>] [--limit <1-50>] [--cursor <cursor>] [--json]
  breadcrumbs forget [directory] [--json]
  breadcrumbs tasks [directory] [--ready] [--json]
  breadcrumbs task add [directory] --id <id> --title <title> [--after <ids>] [--until <condition>] [--link <url>]
  breadcrumbs task claim|release|finish [directory] --id <id> --owner <name>
  breadcrumbs task unblock [directory] --id <id>
  breadcrumbs task report [directory] --id <id> --owner <name> --result <summary> [--files <paths>] [--checks <checks>] [--decision <note>]
  breadcrumbs transfer [directory] --from <source> --section <name> [--write --revision <hash> --source-revision <hash>] [--json]
  breadcrumbs mcp
  breadcrumbs help

Commands:
  install  Install bootstrap instructions for Claude Code, Codex and Grok Build, or skill + MCP for Gemini (agy) and Hermes.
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

function replaceTemplateValues(markdown: string, options: Required<Pick<InitOptions, "projectName" | "today">>): string {
  return markdown.replace(/Example Project|C:\/path\/to\/project|2026-06-26/g, (placeholder, offset: number) => {
    if (placeholder === "Example Project") {
      const name = options.projectName;
      if (markdown.slice(0, offset).endsWith("project: ") &&
          (name.trim() !== name || /^['"]|: | #/.test(name))) return JSON.stringify(name);
      return name;
    }
    if (placeholder === "C:/path/to/project") return ".";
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
  return withProgressWrite(path.join(targetProgressDir, "Progress.md"), () =>
    createNotes(targetProgressDir, projectName, today, options.force));
}

async function createNotes(targetProgressDir: string, projectName: string, today: string, force?: boolean) {
  const entries = await fs.readdir(TEMPLATE_DIR, { withFileTypes: true });
  const createdFiles: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;

    const sourcePath = path.join(TEMPLATE_DIR, entry.name);
    const targetPath = path.join(targetProgressDir, entry.name);
    const source = await fs.readFile(sourcePath, "utf-8");
    try {
      await fs.writeFile(targetPath, replaceTemplateValues(source, { projectName, today }), {
        flag: force ? "w" : "wx"
      });
    } catch (error) {
      if (!force && (error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    createdFiles.push(targetPath);
  }

  return { targetProgressDir, createdFiles };
}

export async function initProjectAndIndex(options: InitOptions = {}): Promise<InitResult> {
  const result = await initProject(options);
  const progressPath = path.join(result.targetProgressDir, "Progress.md");
  let step = "validation";
  try {
    const errors = await validateProgressFile(progressPath);
    if (errors.length) throw new Error(errors.join(". "));
    step = "index";
    await upsertIndexedProject(progressPath, { homeDir: options.homeDir });
    step = "preferences";
    await setProjectTrackingState(path.dirname(result.targetProgressDir), "initialized", { homeDir: options.homeDir });
  } catch (error) {
    throw new Error(`Notes are in ${result.targetProgressDir}. Registration failed during ${step}. Retry init without --force after resolving the error. ${String(error)}`);
  }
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

function checkScope(agent: AgentTarget | undefined, scope: InstallScope | undefined) {
  if (scope === "project" && (agent === "agy" || agent === "grok")) {
    throw new Error(labels[agent] + " supports user scope only.");
  }
}

export async function installAgent(options: InstallOptions = {}): Promise<InstallResult> {
  const agent = options.agent ?? "claude";
  checkScope(agent, options.scope);
  const roots = normalizeRoots(options);
  if (agent === "hermes" && options.scope === "project") {
    throw new Error("Hermes only supports profile-managed MCP; project-local MCP install and uninstall are not supported.");
  }
  if (options.scope !== "project" && options.launcher === undefined) {
    profileId(agent, homeDirectory(options));
    const root = path.resolve(resolveInstallHome(options));
    const { activeVersion } = await ensureInstalled({ root });
    const paths = homePaths(root);
    options = { ...options, launcher: paths.launcher, activeVersion, skillSource: options.skillSource ?? paths.release(activeVersion) };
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
  checkScope(agent, "project");
  if (agent === "hermes") throw new Error("Hermes only supports profile-managed MCP.");
  const changedFiles = await changeManagedFiles(agent, cwd, { scope: "project", cwd }, "", true);
  return { agent, changedFiles };
}

export async function readStatus(options: StatusOptions = {}): Promise<StatusResult> {
  const agent = options.agent ?? "claude";
  checkScope(agent, options.scope);
  const projectProgress = path.join(options.cwd ?? process.cwd(), "project-progress", "Progress.md");
  return agent === "hermes"
    ? hermesStatus(options, projectProgress)
    : fileProviderStatus(agent, homeDirectory(options), options, projectProgress);
}

function printInstalled(result: InstallResult, mcpOnly: boolean): string {
  const message = result.agent === "hermes"
    ? `Installed Breadcrumbs ${mcpOnly ? "MCP server" : "Skill + MCP"} for Hermes.`
    : result.agent === "agy" || result.agent === "grok"
      ? `Installed Breadcrumbs ${mcpOnly ? "MCP" : "skill and MCP"} for ${labels[result.agent]}.`
      : `Installed Breadcrumbs ${mcpOnly ? "MCP config" : "bootstrap"} for ${result.agent}.`;
  console.log(message);
  for (const file of result.writtenFiles) {
    console.log(`- ${file}`);
  }
  if (result.agent === "agy" || result.agent === "grok") {
    console.log(`Restart ${labels[result.agent]} to load Breadcrumbs.`);
  } else if (result.agent === "hermes") {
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

function printPathGuidance(bin: string): void {
  const ownBin = path.join(PACKAGE_ROOT, "..", "..", ".bin");
  let onPath = false;
  for (const name of SHIM_NAMES) {
    const file = findOnPath(name, process.env, ownBin);
    if (!file) continue;
    if (!path.relative(path.dirname(file), bin)) {
      if (name === "breadcrumbs") onPath = true;
    } else {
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
  dryRun?: boolean;
}): Promise<{ rows: PlanRow[]; results: HostResult[] }> {
  const homeDir = homeDirectory(options);
  const root = path.resolve(resolveInstallHome(options));
  const paths = homePaths(root);
  const agent = options.agent ?? (options.interactive || options.all ? undefined : "claude");
  if (agent) profileId(agent, homeDir);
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
    if (!await pickHosts(rows, root, paths.launcher)) {
      console.log("Installation cancelled. No changes made.");
      return { rows, results };
    }
  } else if (options.all || options.dryRun) {
    console.log(renderPlan(rows, root, paths.launcher));
  }

  if (!rows.some(row => row.selected)) {
    console.log("No agents configured. No eligible agents were selected. Existing integrations were left unchanged.");
    return { rows, results };
  }
  if (options.dryRun) {
    for (const { host, index, selected } of rows) {
      if (!selected) continue;
      if (host === "hermes" || detections[index - 1].native) {
        console.log(`${labels[host]} profile: ${profileId(host, homeDir)}`);
        continue;
      }
      const { bootstrap, mcpConfig, skill } = providerFiles(host, homeDir, {});
      for (const file of [!options.mcpOnly && bootstrap, !options.mcpOnly && host !== "claude" && skill, mcpConfig]) {
        if (file) console.log(file);
      }
    }
    return { rows, results };
  }

  const { activeVersion } = await ensureInstalled({ root });
  if (activeVersion !== PACKAGE_VERSION) console.log(`Breadcrumbs ${activeVersion} is already installed; integrations use it.`);
  const additions: Integration[] = [];
  for (const { host, index, selected, note } of rows) {
    if (!selected) continue;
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
        ...options, agent: host, homeDir, launcher: paths.launcher, activeVersion, skillSource: paths.release(activeVersion)
      });
      const components: Component[] = options.mcpOnly ? ["mcp"]
        : host === "hermes" || host === "agy" ? ["skill", "mcp"]
        : host === "claude" ? ["bootstrap", "mcp"] : ["bootstrap", "mcp", "skill"];
      const digest = components.includes("skill") ? sha256(await readUtf8(host === "hermes"
        ? path.join(paths.release(activeVersion), "skills/breadcrumbs/SKILL.md")
        : providerFiles(host, homeDir, {}).skill)) : undefined;
      for (const component of components) {
        additions.push({
          host, profile, scope: "user", component, owner: host === "hermes" ? "host-registration" : "managed-file",
          claudeConfig: claudeConfig(host),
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
    const notice = legacyBootstrapNotice(activeVersion);
    if (notice && additions.some(entry => entry.component === "bootstrap")) console.log(notice);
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
      entry.host !== host || entry.profile !== profile ||
      (entry.component !== "plugin" && (nativeOnly || entry.claudeConfig !== claudeConfig(host)))
    );
    if (integrations.length !== state.integrations.length) await writeInstallState(root, { ...state, integrations });
  });
}

async function checkLauncher(options: StatusOptions, required = false): Promise<DoctorCheck> {
  const root = path.resolve(resolveInstallHome(options));
  const paths = homePaths(root);
  const name = "launcher";
  const current = await readInstallState(root);
  if (current.kind === "missing") return { name, ok: !required, message: "Breadcrumbs home is not installed" };
  if (current.kind === "unreadable") return { name, ok: false, message: current.reason };
  try {
    if (!(await fs.lstat(paths.launcher)).isFile()) throw new Error("Invalid launcher: " + paths.launcher);
    await verifyRelease(paths.release(current.state.active), current.state.active);
    if (await readUtf8(paths.launcher) !== await readUtf8(path.join(paths.release(current.state.active), "dist/src/launcher.js"))) {
      throw new Error("Launcher differs from the active release. Run repair.");
    }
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

async function rehearseHandoff(agent: AgentTarget, launcher: string, version: string): Promise<DoctorCheck> {
  const name = agent === "hermes" ? "handoff-rehearsal" : "mcp-connection";
  try {
    await probeRuntime(launcher, version, true);
    return { name, ok: true, message: `Verified ${launcher} and six MCP tools. Offline handoff rejected a stale write and retained a failing test gate across processes. Restart ${labels[agent]} and confirm MCP connectivity in the host.` };
  } catch {
    return { name, ok: false, message: "Offline handshake or handoff rehearsal failed. Check temporary folder access and use a runtime with revision support. Verify the installed files before repair." };
  }
}

export async function runDoctor(options: StatusOptions & { mcpOnly?: boolean; probe?: boolean } = {}): Promise<DoctorResult> {
  const agent = options.agent ?? "claude";
  const project = options.scope === "project";
  const homeDir = homeDirectory(options);
  const root = path.resolve(resolveInstallHome(options));
  const current = project ? undefined : await readInstallState(root);
  const enrollments = current?.kind === "ok" ? current.state.integrations.filter(e =>
    e.host === agent && e.profile === profileId(agent, homeDir) && (e.component === "plugin" || e.claudeConfig === claudeConfig(agent))) : [];
  const mcpOnly = project || (options.mcpOnly ?? (enrollments.length === 1 && enrollments[0].component === "mcp"));
  const [detected] = !project && (agent === "claude" || agent === "codex") ? await detectHosts({
    hosts: [agent], homeDir, commandRunner: options.commandRunner ?? defaultCommandRunner
  }) : [];
  if (detected?.error) return { agent, ok: false, checks: [{ name: detected.native ? "plugin" : "config", ok: false, message: detected.error }] };
  const runtime = project ? await checkNpx(options.commandRunner)
    : detected?.native ? { name: "plugin", ok: true, message: `Registered and enabled ${labels[agent]} plugin ${detected.native.version ?? "(version unknown)"}. Local MCP runtime present. Check hook trust and connection in the host.` }
    : await checkLauncher(options, agent !== "hermes" || enrollments.length > 0);
  if (agent === "hermes") {
    const projectPath = path.join(options.cwd ?? process.cwd(), "project-progress", "Progress.md");
    const checks: DoctorCheck[] = [
      ...await hermesChecks({ ...options, mcpOnly }),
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

    if (options.probe) {
      const managed = enrollments.some(e => e.owner === "host-registration" && e.component === "mcp");
      checks.push(managed && runtime.ok && current?.kind === "ok"
        ? await rehearseHandoff(agent, homePaths(root).launcher, current.state.active)
        : { name: "handoff-rehearsal", ok: false, message: "Offline rehearsal requires a verified local runtime enrolled for this Hermes profile." });
    }
    return {
      agent,
      ok: checks.every((check) => check.ok),
      checks
    };
  }

  const status = await readStatus(options);
  const launcher = homePaths(root).launcher;
  const managed = status.mcpConfigured && await managedMcpMatches(agent, status.files.mcpConfig, project, launcher);
  const bootstrap = status.bootstrapInstalled && await managedBootstrapMatches(agent, status.files.bootstrap, launcher);
  const integrationChecks = detected?.native && agent === "codex" ? [] : [
    ...(mcpOnly || agent === "agy" ? [] : [{
      name: "bootstrap",
      ok: bootstrap || status.pluginInstalled === true,
      message: bootstrap
        ? "bootstrap instructions are installed"
        : status.pluginInstalled
          ? "breadcrumbs plugin is installed (it provides the bootstrap via its SessionStart hook)"
          : "bootstrap instructions are missing or modified"
    }]),
    {
      name: "mcp",
      ok: managed || status.pluginInstalled === true,
      message: managed
        ? "Managed MCP configuration matches the expected command"
        : status.pluginInstalled
          ? "breadcrumbs plugin is installed (it provides the MCP server)"
          : "MCP configuration is missing, incomplete or points to a different launcher"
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

  if (!detected?.native && !project) {
    const name = "mcp-connection";
    if (options.probe && managed && runtime.ok && current?.kind === "ok") {
      checks.push(await rehearseHandoff(agent, launcher, current.state.active));
    } else checks.push({ name, ok: !options.probe, message: "Connection unverified. Run doctor --probe with a verified managed installation." });
  } else if (options.probe) {
    checks.push({ name: "mcp-connection", ok: false, message: "Use the native or project host to verify this connection." });
  }
  if (agent !== "claude" && !mcpOnly && !detected?.native) {
    const expected = enrollments.find(e => e.component === "skill")?.digest;
    const valid = status.skillInstalled === true && (!expected || sha256(await readUtf8(status.files.skill)) === expected);
    checks.push({
      name: "skill",
      ok: valid,
      message: `${labels[agent]} skill is ${valid ? "installed" : "missing or modified"}`
    });
  }

  return {
    agent,
    ok: checks.every((check) => check.ok),
    checks
  };
}

interface ParsedArgs {
  dryRun?: boolean;
  check?: boolean;
  probe?: boolean;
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
  repairEncoding?: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const parsed: ParsedArgs = { command, force: false, verify: false };
  const installFlags = ["--agent", "--scope", "--all", "--roots", "--verify", "--dry-run"];
  const accepted: Record<string, string[]> = {
    install: installFlags, "install-mcp": installFlags,
    uninstall: ["--agent", "--scope"], status: ["--agent", "--scope"],
    doctor: ["--agent", "--scope", "--json", "--probe"],
    init: ["--project", "--force"], compact: ["--write", "--repair-encoding"],
    state: ["--state", "--json"], repair: ["--dry-run"], update: ["--dry-run", "--check"], rollback: ["--dry-run"]
  };
  const seen = new Set<string>();

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith("-")) {
      if (command === "state" && !parsed.stateCommand && arg.trim()) parsed.stateCommand = arg;
      else if (parsed.targetDir === undefined && ["init", "compact", "state"].includes(command) && arg.trim()) {
        parsed.targetDir = arg;
      } else {
        throw new Error(`Unexpected argument: ${arg}. Select an agent with -g <agent>. See breadcrumbs help.`);
      }
      continue;
    }
    const option = arg === "-g" ? "--agent" : arg === "--local" ? "--scope" : arg.split("=")[0];
    if (!Object.hasOwn(accepted, command) || !accepted[command].includes(option)) {
      throw new Error(`Unexpected option ${arg} for ${command}. See breadcrumbs help.`);
    }
    if (seen.has(option)) throw new Error(`Specify ${option} only once. See breadcrumbs help.`);
    seen.add(option);

    if (["--agent", "--scope", "--state", "--roots", "--project"].includes(option)) {
      const value = arg === "--local" ? "project" : arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : rest[++index];
      if (!value?.trim() || value.startsWith("-") || /[\r\n\0]/.test(value)) throw new Error(`${option} requires a single-line value`);
      if (option === "--agent") {
        parsed.agent = AGENTS.find(host => host === value);
        if (!parsed.agent) throw new Error("Agent selection requires claude, codex, agy, grok, or hermes");
      } else if (option === "--state") {
        if (!isTrackingState(value)) throw new Error("--state requires opted-in, opted-out, initialized, or unknown");
        parsed.trackingState = value;
      } else if (option === "--scope") {
        if (value !== "user" && value !== "project") throw new Error("--scope requires user or project");
        parsed.scope = value;
      } else if (option === "--roots") parsed.roots = value;
      else parsed.projectName = value;
    } else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--check") parsed.check = true;
    else if (arg === "--probe") parsed.probe = true;
    else if (arg === "--all") parsed.all = true;
    else if (arg === "--force") parsed.force = true;
    else if (arg === "--verify") parsed.verify = true;
    else if (arg === "--write") parsed.write = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--repair-encoding") parsed.repairEncoding = true;
    else throw new Error(`Unknown option: ${arg}`);
  }

  checkScope(parsed.agent, parsed.scope);
  if (parsed.dryRun && (parsed.verify || parsed.check)) throw new Error("Do not combine --dry-run with --verify or --check.");
  if (command === "state") {
    const action = parsed.stateCommand ?? "list";
    if (!["list", "get", "set", "reset"].includes(action) || (action === "list" && parsed.targetDir) ||
        (action === "set") !== !!parsed.trackingState || (parsed.json && action !== "get")) {
      throw new Error("Use state list, state get [directory] [--json], state set [directory] --state <value>, or state reset [directory].");
    }
  }
  if (parsed.all && (parsed.agent || parsed.scope === "project")) {
    throw new Error("--all cannot be combined with -g, --agent or project scope.");
  }

  if (parsed.agent === "hermes" && parsed.scope === "project") {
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

export async function compactProject(options: { targetDir?: string; write?: boolean; date?: string; repairEncoding?: boolean } = {}): Promise<CompactReport> {
  const progressDir = path.join(path.resolve(options.targetDir ?? process.cwd()), "project-progress");
  const sources = await readProgressFiles(progressDir);
  if (!sources.has("Progress.md")) {
    throw new Error(`No project-progress/Progress.md under ${path.dirname(progressDir)}`);
  }

  const plan = planCompaction(
    new Map([...sources].map(([name, source]) => [name, source.text])),
    options.date ?? new Date().toISOString().slice(0, 10), options.repairEncoding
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
  const workflow = await runWorkflow(argv);
  if (workflow !== undefined) return workflow;
  const parsed = parseArgs(argv);

  if (parsed.command === "help" || parsed.command === "--help" || parsed.command === "-h") {
    console.log(helpText());
    return 0;
  }

  if (parsed.command === "repair" || parsed.command === "update" || parsed.command === "rollback") {
    const root = path.resolve(resolveInstallHome());
    console.log(await maintainRelease(root, parsed.command, !!(parsed.dryRun || parsed.check)));
    return 0;
  }

  if (parsed.command === "install-mcp" || parsed.command === "install") {
    const mcpOnly = parsed.command === "install-mcp" || parsed.scope === "project";
    if (parsed.scope === "project") {
      const options = { agent: parsed.agent, scope: parsed.scope, mcpOnly };
      if (parsed.dryRun) {
        console.log(`Project MCP configuration: ${path.resolve(".mcp.json")}`);
        return 0;
      }
      printInstalled(await installAgent({ ...options, roots: parsed.roots }), mcpOnly);
      return parsed.verify ? printDoctor(await runDoctor(options)) : 0;
    }
    const { results } = await installSelected({
      agent: parsed.agent, all: parsed.all, roots: parsed.roots, mcpOnly, dryRun: parsed.dryRun,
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
    return printDoctor(await runDoctor({ agent: parsed.agent, scope: parsed.scope, probe: parsed.probe }), parsed.json);
  }

  if (parsed.command === "uninstall") {
    const agent = parsed.agent ?? "claude";
    if (parsed.scope !== "project" && (agent === "claude" || agent === "codex") && await hasNativePlugin(agent, {})) {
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
    } else if (result.agent === "agy" || result.agent === "grok") {
      console.log(`Removed managed Breadcrumbs files for ${labels[result.agent]}.`);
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
        for (const { host, component, owner, claudeConfig } of current.state.integrations) {
          console.log(`enrolled: ${host} ${component} ${owner}` + (claudeConfig ? " (CLAUDE_CONFIG_DIR)" : ""));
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
    if (subcommand === "get") {
      const entry = await readProjectTrackingState(targetForState(parsed));
      console.log(parsed.json ? JSON.stringify(entry) : entry.state);
      return 0;
    }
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
    console.log(`${result.createdFiles.length ? "Initialized" : "Registered existing notes in"} ${result.targetProgressDir}`);
    return 0;
  }

  if (parsed.command === "compact") {
    const report = await compactProject({ targetDir: parsed.targetDir, write: parsed.write, repairEncoding: parsed.repairEncoding });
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
