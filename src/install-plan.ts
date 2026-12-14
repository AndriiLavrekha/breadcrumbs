import { promises as fs, statSync } from "node:fs";
import path from "node:path";
import type { AgentTarget, CommandRunner } from "./cli.js";
import { fileProviderStatus } from "./file-install.js";
import { pathExists } from "./fs-util.js";
import { hermesStatus } from "./hermes.js";

export type HostName = AgentTarget | "gemini" | "antigravity";

export interface Detection {
  host: HostName;
  detected: boolean;
  supported: boolean;
  native?: { version?: string };
  managed: boolean;
}

export interface PlanRow {
  index: number;
  host: HostName;
  selectable: boolean;
  selected: boolean;
  action: string;
  note?: string;
}

const hosts: HostName[] = ["claude", "codex", "hermes", "gemini", "antigravity"];
const labels = { claude: "Claude Code", codex: "Codex", hermes: "Hermes", gemini: "Gemini CLI", antigravity: "Antigravity" };

export function findOnPath(name: string, env = process.env): string | undefined {
  const extensions = [""];
  if (process.platform === "win32") extensions.push(...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";"));
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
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

async function codexPlugin(profile: string, config: string): Promise<Detection["native"]> {
  if (!await pathExists(config)) return;
  const text = await fs.readFile(config, "utf8");
  if (!/^\s*\[\s*plugins\s*\.\s*(["'])breadcrumbs@breadcrumbs\1\s*\]\s*(?:#.*)?$/m.test(text)) return;
  const cache = path.join(profile, "plugins/cache/breadcrumbs/breadcrumbs");
  if (!await pathExists(cache)) return {};
  const versions = (await fs.readdir(cache, { withFileTypes: true })).filter(entry => entry.isDirectory());
  return versions.length === 1 ? { version: versions[0].name } : {};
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
  for (const host of hosts) {
    if (options.hosts && !options.hosts.includes(host)) continue;
    if (host === "gemini" || host === "antigravity") {
      const detected = Boolean(findOnPath(host === "gemini" ? "gemini" : "agy", env));
      results.push({ host, detected, supported: false, managed: false });
      continue;
    }
    if (host === "hermes") {
      try {
        await commandRunner("hermes", ["--version"], { timeout: 5000 });
      } catch {
        results.push({ host, detected: false, supported: true, managed: false });
        continue;
      }
      const status = await hermesStatus({ commandRunner }, projectProgress);
      results.push({ host, detected: true, supported: true, managed: status.mcpConfigured || !!status.skillInstalled });
      continue;
    }
    const profile = path.join(homeDir, "." + host);
    const status = await fileProviderStatus(host, homeDir, {}, projectProgress);
    const managed = status.bootstrapInstalled || status.mcpConfigured || !!status.skillInstalled;
    const native = host === "codex" ? await codexPlugin(profile, status.files.mcpConfig)
      : status.pluginInstalled ? { version: status.pluginVersion } : undefined;
    const detected = managed || await pathExists(profile) || Boolean(findOnPath(host, env));
    results.push({ host, detected, supported: true, managed, ...(native && { native }) });
  }
  return results;
}

export function planInstall(detections: Detection[], selection: {
  all?: boolean;
  agent?: AgentTarget;
  interactive: boolean;
}): PlanRow[] {
  return detections.map(({ host, detected, supported, native, managed }, i) => {
    const skipHermes = host === "hermes" && managed && selection.agent !== host;
    const selectable = supported && !skipHermes;
    const selected = selectable && (selection.agent ? selection.agent === host
      : selection.interactive || selection.all ? detected : host === "claude");
    let action: string;
    if (!supported) action = "Not yet supported";
    else if (skipHermes) action = "Already registered: left unchanged";
    else if (native) action = "Coordinate through " + labels[host];
    else if (host === "hermes") action = "Install skill and MCP";
    else action = managed ? "Update managed integration" : "Install bootstrap and MCP";
    const row: PlanRow = { index: i + 1, host, selectable, selected, action };
    if (native && managed) row.note = "Duplicate: managed integration left unchanged";
    return row;
  });
}

export function renderPlan(rows: PlanRow[], root: string, launcher: string): string {
  const lines = rows.map(({ index, host, selected, action, note }) =>
    `${index}. [${selected ? "x" : " "}] ${labels[host].padEnd(14)} ${action}${note ? "  " + note : ""}`);
  return ["Breadcrumbs setup", "", ...lines, "", "Home     " + root, "Launcher " + launcher].join("\n");
}
