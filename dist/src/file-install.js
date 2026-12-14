import { promises as fs } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { enqueueWrite, pathExists, readUtf8, writeTextAtomic } from "./fs-util.js";
import { LEGACY_MCP_SERVER_NAME, MCP_SERVER_NAME, PACKAGE_ROOT, PACKAGE_SPEC, releasePackage } from "./package.js";
import { homePaths, readInstallState, resolveInstallHome } from "./install-home.js";
const BOOTSTRAP_START = "<!-- breadcrumbs:start -->";
const BOOTSTRAP_END = "<!-- breadcrumbs:end -->";
const CODEX_MCP_START = "# breadcrumbs:mcp:start";
const CODEX_MCP_END = "# breadcrumbs:mcp:end";
const LEGACY_MARKERS = {
    [BOOTSTRAP_START]: ["<!-- awesome-progress-tracker:start -->", "<!-- awesome-progress-tracker:end -->"],
    [CODEX_MCP_START]: ["# awesome-progress-tracker:mcp:start", "# awesome-progress-tracker:mcp:end"]
};
function bootstrapBlock(agent, launch) {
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
export function requireLauncher(value) {
    if (!value || !isLauncher(value))
        throw new Error("Expected an absolute path ending in bin/launcher.mjs.");
    return value;
}
function isLauncher(value) {
    return (path.win32.isAbsolute(value) || path.posix.isAbsolute(value)) && /[\\/]bin[\\/]launcher\.mjs$/.test(value);
}
// Accept an older generated block only when every other field still matches.
function managedSpec(file, value) {
    if (typeof value !== "string")
        modified(file);
    if (isLauncher(value))
        return { kind: "launcher", path: value };
    const version = value.match(/\/download\/v(\d+\.\d+\.\d+(?:-[\w.-]+)?)\//)?.[1];
    if (value === OLD_SPEC || (version && value === releasePackage(version)))
        return { kind: "npx", spec: value };
    return modified(file);
}
function mcpServerConfig(roots, launch) {
    const env = { PROJECT_PROGRESS_ROOTS: roots };
    if (launch.kind === "launcher")
        return { type: "stdio", command: "node", args: [launch.path, "mcp"], env };
    const { spec } = launch;
    if (spec === OLD_SPEC)
        env.npm_config_allow_git = "all";
    else if (spec !== FIRST_TARBALL)
        env.npm_config_allow_remote = "root";
    return {
        type: "stdio",
        command: "npx",
        args: ["-y", spec, "mcp"],
        env
    };
}
function codexMcpBlock(roots, launch) {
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
function modified(file) {
    throw new Error(`${file}: modified or conflicting Breadcrumbs configuration. Back up your changes and reconcile the managed content before retrying.`);
}
function parseSetting(file, value) {
    try {
        const parsed = JSON.parse(value);
        if (typeof parsed === "string")
            return parsed;
    }
    catch {
        return modified(file);
    }
    return modified(file);
}
function editBlock(file, raw, agent, roots, launch, remove) {
    const [start, end] = roots === undefined ? [BOOTSTRAP_START, BOOTSTRAP_END] : [CODEX_MCP_START, CODEX_MCP_END];
    const eol = raw.match(/\r?\n/)?.[0] ?? "\n";
    const block = (previous) => (roots ? codexMcpBlock(roots(previous), launch) : bootstrapBlock(agent, launch)).replace(/\n/g, eol);
    let result = raw;
    for (const [open, close] of [[start, end], LEGACY_MARKERS[start]]) {
        const first = result.indexOf(open);
        const last = result.indexOf(close);
        if (first < 0 && last < 0)
            continue;
        if (first < 0 || last < first || result.lastIndexOf(open) !== first || result.lastIndexOf(close) !== last)
            modified(file);
        const before = result.slice(0, first);
        const after = result.slice(last + close.length);
        if ((before && !before.endsWith("\n")) || (after && !/^\r?\n/.test(after)))
            modified(file);
        if (open === start) {
            const current = result.slice(first, last + close.length).replace(/\r\n/g, "\n");
            let previous;
            if (start === CODEX_MCP_START) {
                const previousRoots = current.match(/^PROJECT_PROGRESS_ROOTS = (".*")$/m)?.[1];
                const launcher = current.match(/^args = \[("(?:[^"\\]|\\.)*"), "mcp"\]$/m)?.[1];
                const spec = managedSpec(file, launcher ? parseSetting(file, launcher)
                    : current.match(/^args = \["-y", "([^"]+)", "mcp"\]$/m)?.[1]);
                if (!previousRoots)
                    modified(file);
                previous = parseSetting(file, previousRoots);
                if (current !== codexMcpBlock(previous, spec))
                    modified(file);
            }
            else {
                const spec = managedSpec(file, current.match(/node "(.+?)" init \. --project/)?.[1]
                    ?? current.match(/npx (?:--allow-remote=root )?--package=(\S+) breadcrumbs init/)?.[1]);
                if (current !== bootstrapBlock(agent, spec))
                    modified(file);
            }
            if (!remove)
                return before + block(previous) + after;
        }
        result = before.replace(/(\r?\n)\r?\n$/, "$1") + after.replace(/^\r?\n/, "");
    }
    if (remove)
        return result;
    if (start === CODEX_MCP_START && /^\s*\[\s*mcp_servers\s*\.\s*["']?breadcrumbs["']?\s*[.\]]/m.test(result))
        modified(file);
    const separator = !result ? "" : result.endsWith("\n") ? eol : eol + eol;
    return result + separator + block() + eol;
}
function jsonObject(file, text) {
    const parsed = text.trim() ? JSON.parse(text.replace(/^\uFEFF/, "")) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error(`${file} must contain a JSON object`);
    return parsed;
}
function editServers(file, raw, roots, launch, remove, legacyBootstrap) {
    const config = jsonObject(file, raw);
    const servers = config.mcpServers === undefined ? {} : config.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers))
        throw new Error(`${file}: mcpServers must be a JSON object`);
    const entries = servers;
    if (LEGACY_MCP_SERVER_NAME in entries && !legacyBootstrap) {
        const legacy = entries[LEGACY_MCP_SERVER_NAME];
        if (legacy?.command !== "npx" || !Array.isArray(legacy.args) ||
            !legacy.args.some((arg) => /^github:AndriiLavrekha\/(awesome-progress-tracker|breadcrumbs)$/.test(arg)))
            modified(file);
    }
    let previousRoots;
    if (MCP_SERVER_NAME in entries) {
        const current = entries[MCP_SERVER_NAME];
        previousRoots = current?.env?.PROJECT_PROGRESS_ROOTS;
        const spec = managedSpec(file, current?.args?.[current.command === "node" ? 0 : 1]);
        if (typeof previousRoots !== "string" ||
            !isDeepStrictEqual(current, mcpServerConfig(previousRoots, spec)))
            modified(file);
    }
    else if (remove && !(LEGACY_MCP_SERVER_NAME in entries))
        return raw;
    if (remove)
        delete entries[MCP_SERVER_NAME];
    else
        entries[MCP_SERVER_NAME] = mcpServerConfig(roots(previousRoots), launch);
    delete entries[LEGACY_MCP_SERVER_NAME];
    config.mcpServers = entries;
    return JSON.stringify(config, null, 2) + "\n";
}
async function snapshot(file) {
    try {
        if (!(await fs.lstat(file)).isFile())
            throw new Error(`${file}: expected a regular file`);
        return await readUtf8(file);
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
}
async function applyEdit(file, before, after) {
    if (await snapshot(file) !== before)
        throw new Error(`${file} changed on disk`);
    if (after === undefined)
        await fs.unlink(file);
    else {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await writeTextAtomic(file, after, before === undefined);
    }
}
async function applyPlan(edits) {
    const completed = [];
    try {
        for (const edit of edits) {
            if (edit.before === edit.after)
                continue;
            await applyEdit(edit.file, edit.before, edit.after);
            completed.push(edit);
        }
    }
    catch (error) {
        const failures = [];
        for (const { file, before, after } of completed.reverse()) {
            try {
                await applyEdit(file, after, before);
            }
            catch (rollback) {
                failures.push(`${file}: ${String(rollback)}`);
            }
        }
        if (failures.length)
            throw new Error(`${String(error)}\nRollback failed: ${failures.join("\n")}`);
        throw error;
    }
}
function providerFiles(agent, homeDir, options) {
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
export async function changeManagedFiles(agent, homeDir, options, roots, remove) {
    const { bootstrap, mcpConfig, skill, legacySkill } = providerFiles(agent, homeDir, options);
    const launch = options.scope === "project" || remove
        ? { kind: "npx", spec: PACKAGE_SPEC }
        : { kind: "launcher", path: requireLauncher(options.launcher) };
    const selectRoots = (previous) => options.scope === "project" ? roots : options.roots ?? previous ?? roots;
    return enqueueWrite(mcpConfig, async () => {
        const edits = [];
        let legacyBootstrap = false;
        if (!options.mcpOnly && options.scope !== "project") {
            const before = await snapshot(bootstrap);
            legacyBootstrap = !!before?.includes(LEGACY_MARKERS[BOOTSTRAP_START][0]);
            if (!remove || before !== undefined) {
                const after = editBlock(bootstrap, before ?? "", agent, undefined, launch, remove);
                edits.push({ file: bootstrap, before, after });
            }
            if (agent === "codex") {
                const current = await snapshot(skill);
                const skillPath = path.join("skills", "breadcrumbs", "SKILL.md");
                const installed = await readUtf8(path.join(options.skillSource ?? PACKAGE_ROOT, skillPath));
                const normalized = current?.replace(/\r\n/g, "\n");
                if (normalized !== undefined && normalized !== installed.replace(/\r\n/g, "\n")) {
                    if (!remove)
                        modified(skill);
                    const root = resolveInstallHome({ homeDir, breadcrumbsHome: options.breadcrumbsHome });
                    const state = await readInstallState(root);
                    if (state.kind === "unreadable")
                        throw new Error(state.reason);
                    if (state.kind === "missing")
                        modified(skill);
                    const active = await snapshot(path.join(homePaths(root).release(state.state.active), skillPath));
                    if (normalized !== active?.replace(/\r\n/g, "\n"))
                        modified(skill);
                }
                edits.push({ file: skill, before: current, after: remove ? undefined : installed });
                const legacy = await snapshot(legacySkill);
                if (legacy !== undefined) {
                    if (!/^name: (?:project-progress|awesome-progress-tracker)\s*$/m.test(legacy))
                        modified(legacySkill);
                    edits.push({ file: legacySkill, before: legacy });
                }
            }
        }
        const before = await snapshot(mcpConfig);
        if (!remove || before !== undefined) {
            const after = agent === "codex" && options.scope !== "project"
                ? editBlock(mcpConfig, before ?? "", agent, selectRoots, launch, remove)
                : editServers(mcpConfig, before ?? "", selectRoots, launch, remove, legacyBootstrap);
            edits.push({ file: mcpConfig, before, after });
        }
        await applyPlan(edits);
        return edits.filter((edit) => remove ? edit.before !== edit.after : edit.after !== undefined).map((edit) => edit.file);
    });
}
async function fileContains(filePath, value) {
    if (!(await pathExists(filePath)))
        return false;
    const content = await fs.readFile(filePath, "utf-8");
    const legacy = LEGACY_MARKERS[value];
    return content.includes(value) || Boolean(legacy && content.includes(legacy[0]));
}
// Claude Code records plugins in installed_plugins.json; a breadcrumbs entry with a present install path counts.
async function claudePluginInstalled(homeDir) {
    const file = path.join(homeDir, ".claude", "plugins", "installed_plugins.json");
    const registry = jsonObject(file, await snapshot(file) ?? "");
    const plugins = registry.plugins;
    if (!plugins || typeof plugins !== "object" || Array.isArray(plugins))
        return false;
    for (const [key, entries] of Object.entries(plugins)) {
        if (!key.startsWith("breadcrumbs@") || !Array.isArray(entries))
            continue;
        for (const entry of entries) {
            const installPath = entry?.installPath;
            if (typeof installPath === "string" && (await pathExists(installPath)))
                return true;
        }
    }
    return false;
}
export async function fileProviderStatus(agent, homeDir, options, projectProgress) {
    const { bootstrap, mcpConfig, skill, legacySkill } = providerFiles(agent, homeDir, options);
    const projectScope = options.scope === "project";
    const projectInitialized = await pathExists(projectProgress);
    const bootstrapInstalled = !projectScope && await fileContains(bootstrap, BOOTSTRAP_START);
    if (agent === "claude" || projectScope) {
        const { mcpServers } = jsonObject(mcpConfig, await snapshot(mcpConfig) ?? "");
        return {
            agent, projectInitialized, bootstrapInstalled,
            mcpConfigured: Boolean(mcpServers && typeof mcpServers === "object" && !Array.isArray(mcpServers) &&
                (MCP_SERVER_NAME in mcpServers || LEGACY_MCP_SERVER_NAME in mcpServers)),
            pluginInstalled: !projectScope && await claudePluginInstalled(homeDir),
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
