import { spawn } from "node:child_process";
import path from "node:path";
import { pathExists, readUtf8 } from "./fs-util.js";
import { LEGACY_MCP_SERVER_NAME, MCP_SERVER_NAME, PACKAGE_VERSION } from "./package.js";
import { homePaths, profileId, readInstallState, resolveInstallHome } from "./install-home.js";
import { sha256 } from "./hash.js";
const HERMES_SKILL_NAME = "breadcrumbs";
const HERMES_MCP_NAME = MCP_SERVER_NAME;
export const defaultCommandRunner = async (command, args, options = {}) => {
    const child = spawn(command, args, {
        stdio: "pipe",
        windowsHide: true
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let timeoutId;
    child.stdout.on("data", (chunk) => {
        stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
        stderrChunks.push(chunk);
    });
    child.stdin.on("error", () => undefined);
    if (options.stdin !== undefined) {
        child.stdin.write(options.stdin);
    }
    child.stdin.end();
    return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn) => {
            if (settled)
                return;
            settled = true;
            if (timeoutId)
                clearTimeout(timeoutId);
            fn();
        };
        child.on("error", (error) => finish(() => reject(error)));
        if (options.timeout !== undefined) {
            timeoutId = setTimeout(() => {
                child.kill();
                finish(() => reject(new Error(`Command timed out after ${options.timeout}ms: ${command}`)));
            }, options.timeout);
        }
        child.on("close", (code, signal) => {
            const stdout = Buffer.concat(stdoutChunks).toString("utf-8");
            const stderr = Buffer.concat(stderrChunks).toString("utf-8");
            if (code === 0) {
                finish(() => resolve({ stdout, stderr }));
                return;
            }
            finish(() => reject(new Error(signal
                ? `Command failed with signal ${signal}: ${command}`
                : `Command failed with exit code ${code ?? "unknown"}: ${command}\n${stderr || stdout}`.trimEnd())));
        });
    });
};
async function hermesSkillUrl(skillSource) {
    const version = skillSource === undefined ? PACKAGE_VERSION
        : JSON.parse(await readUtf8(path.join(skillSource, "package.json")))?.version;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
        throw new Error("Invalid Hermes skill version.");
    }
    return `https://raw.githubusercontent.com/AndriiLavrekha/breadcrumbs/v${version}/skills/breadcrumbs/SKILL.md`;
}
function stripAnsi(value) {
    return value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "");
}
function parseHermesFirstColumnList(output) {
    const names = new Set();
    for (const line of stripAnsi(output).split(/\r?\n/)) {
        const trimmed = line.trimStart();
        if (!trimmed)
            continue;
        if (/^[\u2500-\u257F\s]+$/u.test(trimmed))
            continue;
        const boxTableCells = [...trimmed.matchAll(/│([^│]*)/g)].map((match) => match[1].trim()).filter(Boolean);
        const firstColumn = boxTableCells[0] ?? trimmed.match(/^(\S+)/)?.[1];
        if (!firstColumn)
            continue;
        if (firstColumn.toLowerCase() === "name")
            continue;
        names.add(firstColumn);
    }
    return names;
}
function parseHermesSkillList(output) {
    return parseHermesFirstColumnList(output);
}
function parseHermesMcpServers(output) {
    const servers = new Map();
    for (const line of stripAnsi(output).split(/\r?\n/)) {
        const trimmed = line.trim();
        if (/^MCP Servers:?$/i.test(trimmed))
            continue;
        if (!trimmed) {
            // A blank line after the rows ends the table, so footer text is never read as a server.
            if (servers.size > 0)
                break;
            continue;
        }
        if (/^[\u2500-\u257F\s]+$/u.test(trimmed))
            continue;
        const boxTableCells = [...trimmed.matchAll(/│([^│]*)/g)].map((match) => match[1].trim()).filter(Boolean);
        const firstColumn = boxTableCells[0] ?? trimmed.match(/^(\S+)/)?.[1];
        if (!firstColumn)
            continue;
        if (firstColumn.toLowerCase() === "name") {
            servers.clear(); // anything above the header is a title, not a server
            continue;
        }
        // shortcut: assumes status is the last column; revisit if Hermes reorders `mcp list` columns.
        const statusTarget = boxTableCells.length > 1 ? boxTableCells[boxTableCells.length - 1] : trimmed;
        servers.set(firstColumn, { enabled: !/\bdisabled\b/i.test(statusTarget) });
    }
    return servers;
}
function parseHermesMcpList(output) {
    return new Set(parseHermesMcpServers(output).keys());
}
function formatHermesCommand(args) {
    return ["hermes", ...args].join(" ");
}
function asErrorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
async function runHermesCommand(commandRunner, args, options) {
    try {
        return await commandRunner("hermes", args, options);
    }
    catch (error) {
        throw new Error(`Failed Hermes command: ${formatHermesCommand(args)}\n${asErrorMessage(error)}`);
    }
}
async function removeAddedServer(commandRunner, reason) {
    try {
        await runHermesCommand(commandRunner, ["mcp", "remove", HERMES_MCP_NAME], { stdin: "y\n" });
    }
    catch (error) {
        throw new Error(`${reason}\nCleanup failed: ${asErrorMessage(error)}`);
    }
    throw new Error(reason);
}
export async function installHermes(options, roots, launcher) {
    const writtenFiles = [];
    const commandRunner = options.commandRunner ?? defaultCommandRunner;
    const collisions = [];
    const skillUrl = options.mcpOnly ? undefined : await hermesSkillUrl(options.skillSource);
    if (!options.mcpOnly) {
        const skillList = await runHermesCommand(commandRunner, ["skills", "list", "--source", "hub"]);
        const skills = parseHermesSkillList(skillList.stdout);
        if (skills.has(HERMES_SKILL_NAME))
            collisions.push(`Hermes skill already exists: ${HERMES_SKILL_NAME}`);
        if (skills.has("project-progress")) {
            collisions.push("Legacy Hermes skill exists. Inspect it in Hermes and remove it manually before reinstalling.");
        }
    }
    const mcpList = await runHermesCommand(commandRunner, ["mcp", "list"]);
    const servers = parseHermesMcpList(mcpList.stdout);
    if (servers.has(HERMES_MCP_NAME)) {
        collisions.push(`Hermes MCP server already exists: ${HERMES_MCP_NAME}`);
    }
    if (servers.has(LEGACY_MCP_SERVER_NAME)) {
        collisions.push("Legacy Hermes MCP server exists. Inspect it in Hermes and remove it manually before reinstalling.");
    }
    if (collisions.length > 0) {
        throw new Error(collisions.join("\n"));
    }
    if (skillUrl) {
        await runHermesCommand(commandRunner, ["skills", "install", skillUrl, "--name", HERMES_SKILL_NAME, "--yes"]);
        writtenFiles.push(`Hermes skill: ${HERMES_SKILL_NAME}`);
    }
    try {
        await runHermesCommand(commandRunner, [
            "mcp",
            "add",
            HERMES_MCP_NAME,
            "--command",
            process.execPath,
            "--env",
            `PROJECT_PROGRESS_ROOTS=${roots}`,
            "--args",
            launcher,
            "mcp"
        ], { stdin: "y\n" });
        const updatedMcpList = await runHermesCommand(commandRunner, ["mcp", "list"])
            .catch((error) => removeAddedServer(commandRunner, asErrorMessage(error)));
        const updatedServers = parseHermesMcpServers(updatedMcpList.stdout);
        const addedServer = updatedServers.get(HERMES_MCP_NAME);
        if (!addedServer) {
            throw new Error(`Hermes MCP server was not present after add: ${HERMES_MCP_NAME}`);
        }
        if (!addedServer.enabled) {
            await removeAddedServer(commandRunner, `Hermes MCP server was saved as disabled after add: ${HERMES_MCP_NAME}`);
        }
    }
    catch (error) {
        if (!options.mcpOnly) {
            try {
                await runHermesCommand(commandRunner, ["skills", "uninstall", HERMES_SKILL_NAME], { stdin: "y\n" });
            }
            catch (rollbackError) {
                const message = asErrorMessage(error);
                const rollbackMessage = asErrorMessage(rollbackError);
                throw new Error(`${message}\nRollback failed: ${rollbackMessage}`);
            }
        }
        throw error;
    }
    writtenFiles.push(`Hermes MCP server: ${HERMES_MCP_NAME}`);
    return writtenFiles;
}
export async function uninstallHermes(options) {
    const changedFiles = [];
    const commandRunner = options.commandRunner ?? defaultCommandRunner;
    const skillList = await runHermesCommand(commandRunner, ["skills", "list", "--source", "hub"]);
    const mcpList = await runHermesCommand(commandRunner, ["mcp", "list"]);
    const skills = parseHermesSkillList(skillList.stdout);
    const servers = parseHermesMcpList(mcpList.stdout);
    const server = servers.has(HERMES_MCP_NAME);
    const skill = skills.has(HERMES_SKILL_NAME);
    const manual = new Error("Cannot verify ownership of all Hermes components. Left them unchanged. Review the active profile with hermes mcp list and hermes skills list --source hub, then remove only confirmed entries manually in Hermes.");
    if (servers.has(LEGACY_MCP_SERVER_NAME) || skills.has("project-progress"))
        throw manual;
    if (!server && !skill)
        return [];
    const profile = profileId("hermes", "");
    const root = path.resolve(resolveInstallHome(options));
    const current = await readInstallState(root);
    if (!path.isAbsolute(profile) || current.kind !== "ok")
        throw manual;
    const enrolled = current.state.integrations.filter(entry => entry.host === "hermes" && entry.profile === profile && entry.owner === "host-registration");
    if (server) {
        // Hermes often abbreviates the transport. A truncated row isn't proof.
        const expected = ["node", process.execPath].map(executable => `${executable} ${homePaths(root).launcher} mcp`);
        const rows = stripAnsi(mcpList.stdout).split(/\r?\n/).map(line => line.split("│").map(s => s.trim()).filter(Boolean))
            .filter(cells => cells[0] === HERMES_MCP_NAME);
        if (!enrolled.some(entry => entry.component === "mcp") || rows.length !== 1 || !expected.includes(rows[0][1]))
            throw manual;
    }
    if (skill) {
        const digest = enrolled.find(entry => entry.component === "skill")?.digest;
        if (!digest)
            throw manual;
        const content = await readUtf8(path.join(profile, "skills", HERMES_SKILL_NAME, "SKILL.md")).catch(() => undefined);
        if (!content || sha256(content) !== digest)
            throw manual;
    }
    if (server) {
        await runHermesCommand(commandRunner, ["mcp", "remove", HERMES_MCP_NAME], { stdin: "y\n" });
        changedFiles.push(`Hermes MCP server: ${HERMES_MCP_NAME}`);
    }
    if (skill) {
        await runHermesCommand(commandRunner, ["skills", "uninstall", HERMES_SKILL_NAME], { stdin: "y\n" });
        changedFiles.push(`Hermes skill: ${HERMES_SKILL_NAME}`);
    }
    return changedFiles;
}
export async function hermesStatus(options, projectProgress) {
    const commandRunner = options.commandRunner ?? defaultCommandRunner;
    const skillList = await runHermesCommand(commandRunner, ["skills", "list", "--source", "hub"]);
    const mcpList = await runHermesCommand(commandRunner, ["mcp", "list"]);
    const skills = parseHermesSkillList(skillList.stdout);
    const servers = parseHermesMcpServers(mcpList.stdout);
    const skillName = !skills.has(HERMES_SKILL_NAME) && skills.has("project-progress") ? "project-progress" : HERMES_SKILL_NAME;
    const mcpName = !servers.has(HERMES_MCP_NAME) && servers.has(LEGACY_MCP_SERVER_NAME) ? LEGACY_MCP_SERVER_NAME : HERMES_MCP_NAME;
    const serverState = servers.get(mcpName);
    return {
        agent: "hermes",
        projectInitialized: await pathExists(projectProgress),
        bootstrapInstalled: false,
        mcpRegistered: serverState !== undefined,
        mcpConfigured: Boolean(serverState?.enabled),
        skillInstalled: skills.has(skillName),
        files: {
            skill: `Hermes skill: ${skillName}`,
            mcpConfig: `Hermes MCP server: ${mcpName}`,
            projectProgress
        }
    };
}
export async function hermesChecks(options) {
    const commandRunner = options.commandRunner ?? defaultCommandRunner;
    let hermesAvailable = false;
    let hermesMessage = "Hermes CLI is available";
    try {
        await runHermesCommand(commandRunner, ["--version"]);
        hermesAvailable = true;
    }
    catch (error) {
        hermesMessage = asErrorMessage(error);
    }
    let skillInstalled = false;
    let skillMessage = "Hermes skill is missing";
    let mcpConfigured = false;
    let mcpDisabled = false;
    let mcpMessage = "Hermes MCP server is missing";
    let mcpName = HERMES_MCP_NAME;
    if (hermesAvailable && !options.mcpOnly) {
        try {
            const skillList = await runHermesCommand(commandRunner, ["skills", "list", "--source", "hub"]);
            const skills = parseHermesSkillList(skillList.stdout);
            skillInstalled = skills.has(HERMES_SKILL_NAME) || skills.has("project-progress");
            skillMessage = skillInstalled ? "Hermes skill is installed" : "Hermes skill is missing";
        }
        catch (error) {
            skillMessage = asErrorMessage(error);
        }
    }
    if (hermesAvailable) {
        try {
            const mcpList = await runHermesCommand(commandRunner, ["mcp", "list"]);
            const servers = parseHermesMcpServers(mcpList.stdout);
            if (!servers.has(mcpName) && servers.has(LEGACY_MCP_SERVER_NAME))
                mcpName = LEGACY_MCP_SERVER_NAME;
            const serverState = servers.get(mcpName);
            mcpDisabled = Boolean(serverState && !serverState.enabled);
            mcpConfigured = Boolean(serverState?.enabled);
            mcpMessage = mcpConfigured
                ? "Hermes MCP server is installed"
                : mcpDisabled
                    ? "Hermes MCP server is disabled"
                    : "Hermes MCP server is missing";
        }
        catch (error) {
            mcpMessage = asErrorMessage(error);
        }
    }
    else {
        skillMessage = hermesMessage;
        mcpMessage = hermesMessage;
    }
    let mcpConnectionOk = false;
    let mcpConnectionMessage = mcpConfigured
        ? "Hermes MCP connection has not been tested yet"
        : mcpDisabled
            ? "Hermes MCP server is disabled"
            : "Hermes MCP server is not configured";
    if (!hermesAvailable) {
        mcpConnectionMessage = hermesMessage;
    }
    else if (mcpConfigured) {
        try {
            await runHermesCommand(commandRunner, ["mcp", "test", mcpName]);
            mcpConnectionOk = true;
            mcpConnectionMessage = "Hermes MCP connection test passed";
        }
        catch (error) {
            mcpConnectionMessage = asErrorMessage(error);
        }
    }
    return [
        { name: "hermes", ok: hermesAvailable, message: hermesMessage },
        ...(options.mcpOnly ? [] : [{ name: "skill", ok: skillInstalled, message: skillMessage }]),
        { name: "mcp", ok: mcpConfigured, message: mcpMessage },
        { name: "mcp-connection", ok: mcpConnectionOk, message: mcpConnectionMessage }
    ];
}
