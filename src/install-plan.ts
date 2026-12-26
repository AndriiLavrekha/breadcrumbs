import { promises as fs, statSync } from "node:fs";
import path from "node:path";
import { emitKeypressEvents, type Key } from "node:readline";
import type { CommandRunner } from "./cli.js";
import { AGENTS, profileId, type AgentTarget } from "./install-home.js";
import { fileProviderStatus } from "./file-install.js";
import { pathExists } from "./fs-util.js";
import { hermesStatus } from "./hermes.js";

export type HostName = AgentTarget;

export interface Detection {
  host: HostName;
  detected: boolean;
  supported: boolean;
  native?: { version?: string };
  managed: boolean;
  error?: string;
}

export interface PlanRow {
  index: number;
  host: HostName;
  selectable: boolean;
  selected: boolean;
  action: string;
  note?: string;
}

export const labels = { claude: "Claude Code", codex: "Codex", agy: "Gemini (agy)", grok: "Grok Build", hermes: "Hermes" };

export function findOnPath(name: string, env = process.env, skipDir?: string): string | undefined {
  const extensions = [""];
  if (process.platform === "win32") extensions.push(...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";"));
  for (const entry of (env.PATH ?? "").split(path.delimiter)) {
    const dir = process.platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (!dir || (skipDir && !path.relative(dir, skipDir))) continue;
    for (const ext of extensions) {
      const file = path.resolve(dir, name + ext);
      try {
        if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
      } catch {
        // An inaccessible PATH entry must not hide a later match.
      }
    }
  }
}

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
  return undefined;
}

async function codexPlugin(profile: string, config: string): Promise<Pick<Detection, "native" | "error">> {
  const text = await fs.readFile(config, "utf8").catch(ignoreMissing);
  const header = /^\s*\[\s*plugins\s*\.\s*(["'])breadcrumbs@breadcrumbs\1\s*\]\s*(?:#.*)?$/m;
  const match = text && header.exec(text);
  if (!match) return {};
  const block = text.slice(match.index + match[0].length).split(/^\s*\[/m)[0];
  const cache = path.join(profile, "plugins/cache/breadcrumbs/breadcrumbs");
  const entries = await fs.readdir(cache, { withFileTypes: true }).catch(ignoreMissing);
  const versions = entries?.filter(entry => entry.isDirectory()) ?? [];
  const native = versions.length === 1 ? { version: versions[0].name } : {};
  if (!/^\s*enabled\s*=\s*true\s*(?:#.*)?$/m.test(block)) {
    return { native, error: "Codex plugin is disabled or enablement is unknown." };
  }
  if (!native.version) return { native, error: "Codex plugin cache is missing or ambiguous. Verify the active plugin in Codex." };
  const server = path.join(cache, native.version, "dist/src/mcp/server.js");
  if (!(await fs.stat(server).catch(ignoreMissing))?.isFile()) return { native, error: "Codex plugin MCP runtime is missing." };
  return { native };
}

export async function detectHosts(options: {
  homeDir: string;
  commandRunner: CommandRunner;
  env?: NodeJS.ProcessEnv;
  hosts?: HostName[];
}): Promise<Detection[]> {
  const { homeDir, commandRunner, env } = options;
  const projectProgress = path.join(homeDir, "project-progress", "Progress.md");
  const results: Detection[] = [];
  for (const host of AGENTS) {
    if (options.hosts && !options.hosts.includes(host)) continue;
    try {
      if (host === "hermes") {
        try {
          await commandRunner("hermes", ["--version"], { timeout: 5000 });
        } catch {
          results.push({ host, detected: false, supported: true, managed: false });
          continue;
        }
        const status = await hermesStatus({ commandRunner }, projectProgress);
        results.push({ host, detected: true, supported: true, managed: status.mcpRegistered || !!status.skillInstalled });
        continue;
      }
      const profile = profileId(host, homeDir);
      const status = await fileProviderStatus(host, homeDir, {}, projectProgress);
      const managed = status.bootstrapInstalled || status.mcpConfigured || !!status.skillInstalled;
      const registration = host === "codex" ? await codexPlugin(profile, status.files.mcpConfig)
        : status.pluginInstalled ? { native: { version: status.pluginVersion }, error: status.pluginError } : {};
      const detected = managed || await pathExists(profile) || Boolean(findOnPath(host, env));
      results.push({ host, detected, supported: true, managed, ...registration });
    } catch (cause) {
      const error = host === "hermes" ? "Could not list Hermes skills or MCP servers"
        : cause instanceof SyntaxError ? "Invalid JSON in " + labels[host] + " configuration"
        : cause instanceof Error && /CLAUDE_CONFIG_DIR|GROK_HOME|CODEX_HOME/.test(cause.message) ? cause.message
        : "Could not read " + labels[host] + " configuration or plugin cache";
      results.push({ host, detected: true, supported: true, managed: false, error });
    }
  }
  return results;
}

export function planInstall(detections: Detection[], selection: {
  all?: boolean;
  agent?: AgentTarget;
  interactive: boolean;
}): PlanRow[] {
  return detections.map(({ host, detected, supported, native, managed, error }, i) => {
    if (error) return { index: i + 1, host, selectable: false, selected: false, action: "Unavailable", note: error };
    const skipHermes = host === "hermes" && managed && selection.agent !== host;
    const selectable = supported && !skipHermes;
    const selected = selectable && (selection.agent ? selection.agent === host
      : selection.interactive || selection.all ? detected : host === "claude");
    let action: string;
    if (!supported) action = "Not yet supported";
    else if (skipHermes) action = "Already registered: left unchanged";
    else if (native) action = "Coordinate through " + labels[host];
    else if (host === "hermes" || host === "agy") action = managed ? "Update managed integration" : "Install skill and MCP";
    else action = managed ? "Update managed integration" : "Install bootstrap and MCP";
    const row: PlanRow = { index: i + 1, host, selectable, selected, action };
    if (native && managed) row.note = "Duplicate: managed integration left unchanged";
    return row;
  });
}

function renderRows(rows: PlanRow[], focus?: PlanRow): string[] {
  return rows.map(row => {
    const box = !row.selectable ? "[-]" : row.selected ? "[x]" : "[ ]";
    return `${row === focus ? ">" : " "} ${box} ${labels[row.host].padEnd(14)} ${row.action}${row.note ? "  " + row.note : ""}`;
  });
}

function heading(root: string, launcher: string): string {
  return `Breadcrumbs setup\n\nHome     ${root}\nLauncher ${launcher}\n\n`;
}

export function renderPlan(rows: PlanRow[], root: string, launcher: string): string {
  return heading(root, launcher) + renderRows(rows).join("\n");
}

export async function pickHosts(rows: PlanRow[], root: string, launcher: string): Promise<boolean> {
  const input = process.stdin;
  const output = process.stdout;
  const choices = rows.filter(row => row.selectable);
  if (!choices.length) {
    output.write(renderPlan(rows, root, launcher) + "\nNo agents available.\n");
    return false;
  }

  let focus = 0;
  let height = 0;
  function draw() {
    const lines = renderRows(rows, choices[focus]);
    lines.push("", "↑/↓ Move   Space Toggle   Enter Install   Esc/q Cancel");
    const width = output.columns || 80;
    const rewind = height ? `\x1b[${height}A\r\x1b[J` : "";
    output.write(rewind + lines.join("\n") + "\n");
    height = lines.reduce((n, line) => n + Math.max(1, Math.ceil(line.length / width)), 0);
  }

  const raw = input.isRaw;
  const flowing = input.readableFlowing;
  emitKeypressEvents(input);
  try {
    input.setRawMode(true);
    output.write(heading(root, launcher));
    draw();
    return await new Promise<boolean>((resolve, reject) => {
      function finish(apply = false, error?: Error) {
        input.off("keypress", onKey);
        input.off("end", onEnd);
        input.off("error", onError);
        if (error) reject(error);
        else resolve(apply);
      }
      function onEnd() { finish(); }
      function onError(error: Error) { finish(false, error); }
      function onKey(_: string, key: Key) {
        if (key.name === "escape" || key.name === "q" || (key.ctrl && (key.name === "c" || key.name === "d"))) return finish();
        if (key.name === "return" || key.name === "enter") return finish(choices.some(row => row.selected));
        if (key.name === "up") focus = (focus + choices.length - 1) % choices.length;
        else if (key.name === "down") focus = (focus + 1) % choices.length;
        else if (key.name === "space") choices[focus].selected = !choices[focus].selected;
        else return;
        draw();
      }
      input.once("end", onEnd);
      input.once("error", onError);
      input.on("keypress", onKey);
      input.resume();
    });
  } finally {
    input.setRawMode(raw);
    if (!flowing) input.pause();
  }
}
