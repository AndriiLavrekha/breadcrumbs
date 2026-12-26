import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const LAUNCHER_CONTRACT = 1;
// This file runs outside the package. Keep validation in sync with install-home.ts.
function validIntegration(value) {
    if (!value || typeof value !== "object")
        return false;
    const entry = value;
    const verified = entry.lastVerified;
    return typeof entry.host === "string" && ["claude", "codex", "agy", "grok", "hermes"].includes(entry.host) &&
        typeof entry.profile === "string" && entry.scope === "user" &&
        typeof entry.component === "string" && ["bootstrap", "mcp", "skill", "plugin"].includes(entry.component) &&
        typeof entry.owner === "string" && ["managed-file", "host-registration", "native-plugin"].includes(entry.owner) &&
        (entry.digest === undefined || typeof entry.digest === "string") &&
        (verified === undefined || (typeof verified?.version === "string" && typeof verified.at === "string" &&
            ["ok", "restart-required", "failed"].includes(verified.outcome) &&
            (verified.action === undefined || typeof verified.action === "string")));
}
async function loadCli() {
    const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const bytes = await readFile(path.join(root, "state.json"));
    const state = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
    if (state?.schema !== 1 || typeof state.active !== "string" ||
        !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(state.active) ||
        (state.previous !== undefined && typeof state.previous !== "string") ||
        typeof state.operationId !== "string" || !Array.isArray(state.integrations) ||
        !state.integrations.every(validIntegration) || (state.additionalIntegrations !== undefined &&
        (!Array.isArray(state.additionalIntegrations) || !state.additionalIntegrations.every(validIntegration)))) {
        throw new Error("Invalid or unsupported installation state.");
    }
    const cli = path.join(root, "versions", state.active, "dist/src/cli.js");
    const { runCli } = await import(pathToFileURL(cli).href);
    if (typeof runCli !== "function")
        throw new Error("Missing runCli in " + cli);
    return runCli;
}
try {
    const runCli = await loadCli();
    try {
        process.exitCode = await runCli(process.argv.slice(2));
    }
    catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
catch (error) {
    console.error("Breadcrumbs launcher: " + (error instanceof Error ? error.message : String(error)));
    console.error("For a damaged runtime, run npx @andriilavrekha/breadcrumbs@<active-version> repair from a separate trusted copy. For a missing installation:");
    console.error("npx @andriilavrekha/breadcrumbs install");
    console.error("GitHub fallback:");
    console.error("npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install");
    process.exitCode = 1;
}
