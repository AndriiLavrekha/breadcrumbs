import { promises as fs, statSync } from "node:fs";
import path from "node:path";
import { fileProviderStatus } from "./file-install.js";
import { pathExists } from "./fs-util.js";
import { hermesStatus } from "./hermes.js";
const hosts = ["claude", "codex", "hermes", "gemini", "antigravity"];
const labels = { claude: "Claude Code", codex: "Codex", hermes: "Hermes", gemini: "Gemini CLI", antigravity: "Antigravity" };
export function findOnPath(name, env = process.env, skipDir) {
    const extensions = [""];
    if (process.platform === "win32")
        extensions.push(...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";"));
    for (const entry of (env.PATH ?? "").split(path.delimiter)) {
        const dir = process.platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry;
        if (!dir || (skipDir && !path.relative(dir, skipDir)))
            continue;
        for (const ext of extensions) {
            const file = path.resolve(dir, name + ext);
            try {
                if (statSync(file, { throwIfNoEntry: false })?.isFile())
                    return file;
            }
            catch {
                // An inaccessible PATH entry must not hide a later match.
            }
        }
    }
}
function ignoreMissing(error) {
    if (error.code !== "ENOENT")
        throw error;
    return undefined;
}
async function codexPlugin(profile, config) {
    const text = await fs.readFile(config, "utf8").catch(ignoreMissing);
    if (!text)
        return;
    if (!/^\s*\[\s*plugins\s*\.\s*(["'])breadcrumbs@breadcrumbs\1\s*\]\s*(?:#.*)?$/m.test(text))
        return;
    const cache = path.join(profile, "plugins/cache/breadcrumbs/breadcrumbs");
    const entries = await fs.readdir(cache, { withFileTypes: true }).catch(ignoreMissing);
    const versions = entries?.filter(entry => entry.isDirectory()) ?? [];
    return versions.length === 1 ? { version: versions[0].name } : {};
}
export async function detectHosts(options) {
    const { homeDir, commandRunner, env } = options;
    const projectProgress = path.join(homeDir, "project-progress", "Progress.md");
    const results = [];
    for (const host of hosts) {
        if (options.hosts && !options.hosts.includes(host))
            continue;
        if (host === "gemini" || host === "antigravity") {
            const detected = Boolean(findOnPath(host === "gemini" ? "gemini" : "agy", env));
            results.push({ host, detected, supported: false, managed: false });
            continue;
        }
        try {
            if (host === "hermes") {
                try {
                    await commandRunner("hermes", ["--version"], { timeout: 5000 });
                }
                catch {
                    results.push({ host, detected: false, supported: true, managed: false });
                    continue;
                }
                const status = await hermesStatus({ commandRunner }, projectProgress);
                results.push({ host, detected: true, supported: true, managed: status.mcpRegistered || !!status.skillInstalled });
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
        catch (cause) {
            const error = host === "hermes" ? "Could not list Hermes skills or MCP servers"
                : cause instanceof SyntaxError ? "Invalid JSON in Claude Code configuration"
                    : "Could not read " + labels[host] + " configuration or plugin cache";
            results.push({ host, detected: true, supported: true, managed: false, error });
        }
    }
    return results;
}
export function planInstall(detections, selection) {
    return detections.map(({ host, detected, supported, native, managed, error }, i) => {
        if (error)
            return { index: i + 1, host, selectable: false, selected: false, action: "Unavailable", note: error };
        const skipHermes = host === "hermes" && managed && selection.agent !== host;
        const selectable = supported && !skipHermes;
        const selected = selectable && (selection.agent ? selection.agent === host
            : selection.interactive || selection.all ? detected : host === "claude");
        let action;
        if (!supported)
            action = "Not yet supported";
        else if (skipHermes)
            action = "Already registered: left unchanged";
        else if (native)
            action = "Coordinate through " + labels[host];
        else if (host === "hermes")
            action = "Install skill and MCP";
        else
            action = managed ? "Update managed integration" : "Install bootstrap and MCP";
        const row = { index: i + 1, host, selectable, selected, action };
        if (native && managed)
            row.note = "Duplicate: managed integration left unchanged";
        return row;
    });
}
export function renderPlan(rows, root, launcher) {
    const lines = rows.map(({ index, host, selected, action, note }) => `${index}. [${selected ? "x" : " "}] ${labels[host].padEnd(14)} ${action}${note ? "  " + note : ""}`);
    return ["Breadcrumbs setup", "", ...lines, "", "Home     " + root, "Launcher " + launcher].join("\n");
}
