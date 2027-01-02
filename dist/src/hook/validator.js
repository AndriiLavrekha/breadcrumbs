import { promises as fs } from "node:fs";
import path from "node:path";
import { KEPT_PROGRESS_SECTIONS, planCompaction, readProgressFiles } from "../compact.js";
import { extractSection, listSections, parseFrontmatter } from "../mcp/markdown.js";
import { MAX_SECTION_CONTENT_LENGTH } from "../mcp/writer.js";
import { pathExists } from "../fs-util.js";
import { ALLOWED_PROGRESS_SECTIONS, validateFrontmatter } from "./schema.js";
const SECRET_PATTERNS = [
    ["OpenAI-style API key", /\bsk-[A-Za-z0-9_-]{16,}\b/],
    ["GitHub token", /\b(?:gh(?:p|o|u|s|r)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/],
    ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
    ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
    ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
    ["private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/]
];
const PASSWORD_ASSIGNMENT_RE = /\b(?:password|passwd|pwd)\b\s*[:=]\s*(['"]?)([^\s'"]+)\1/gi;
const PASSWORD_PLACEHOLDERS = new Set([
    "none",
    "null",
    "n/a",
    "redacted",
    "changeme",
    "placeholder",
    "example",
    "todo",
    "tbd",
    "true",
    "false",
    "empty"
]);
function isPlaceholderPassword(value) {
    if (PASSWORD_PLACEHOLDERS.has(value.toLowerCase()))
        return true;
    if (/^\*+$/.test(value))
        return true;
    if (/^<[^<>]+>$/.test(value))
        return true;
    if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(value))
        return true;
    return false;
}
export function findSecretLabels(text) {
    const labels = [];
    for (const [label, pattern] of SECRET_PATTERNS) {
        if (pattern.test(text))
            labels.push(label);
    }
    PASSWORD_ASSIGNMENT_RE.lastIndex = 0;
    let match;
    while ((match = PASSWORD_ASSIGNMENT_RE.exec(text)) !== null) {
        if (!isPlaceholderPassword(match[2])) {
            labels.push("generic password assignment");
            break;
        }
    }
    return labels;
}
async function findSecretFiles(progressPath, markdown) {
    const dir = path.dirname(progressPath);
    const byLabel = new Map();
    function scan(name, text) {
        for (const label of findSecretLabels(text)) {
            const files = byLabel.get(label) ?? [];
            files.push(name);
            byLabel.set(label, files);
        }
    }
    scan(path.basename(progressPath), markdown);
    try {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === path.basename(progressPath))
                continue;
            try {
                scan(entry.name, await fs.readFile(path.join(dir, entry.name), "utf-8"));
            }
            catch {
                // an unreadable sibling is skipped, it must not hide the Progress.md result
            }
        }
    }
    catch {
        // directory unreadable: scan Progress.md only
    }
    return [...byLabel.entries()]
        .map(([label, files]) => `Found secret-like value: ${label} (${files.join(", ")})`);
}
export async function validateProgressFile(progressPath) {
    if (!(await pathExists(progressPath))) {
        return [`Progress file not found: ${progressPath}`];
    }
    const markdown = await fs.readFile(progressPath, "utf-8");
    const errors = validateFrontmatter(parseFrontmatter(markdown));
    const sections = new Set(listSections(markdown));
    for (const section of [...ALLOWED_PROGRESS_SECTIONS].filter((s) => !sections.has(s)).sort()) {
        errors.push(`Missing required section: ${section}`);
    }
    // Agents write secrets into the log, tasks and decisions as readily as into Progress.md.
    errors.push(...await findSecretFiles(progressPath, markdown));
    return errors;
}
// `compact` cannot shorten live sections, so the "edit" remedy needs an agent prompt.
export const EDIT_HINT = ' To fix, ask the agent: "Shorten the oversized files in project-progress/ to their budget: keep Progress.md to current state (Resume Snapshot, Next Action, Blockers) and move older detail into Session Log.md."';
export function summarizeProblems(problems, command, needsEdit = false, limit = 3) {
    const more = problems.length - limit;
    const listed = `${problems.slice(0, limit).join("; ")}${more > 0 ? ` (+${more} more)` : ""}`;
    const hint = (command ? ` Preview the cleanup with \`${command}\`, then add --write.` : "") + (needsEdit ? EDIT_HINT : "");
    return `Progress file problems: ${listed}.${hint}`;
}
export const PROGRESS_BYTES_BUDGET = 16 * 1024;
export const SESSION_LOG_ENTRIES_BUDGET = 40;
export const COMPACT_SUGGEST_BYTES = 8 * 1024;
function kb(bytes) {
    return `${Math.round(bytes / 1024)} KB`;
}
// Runs the compaction rules in memory, so "compact" is suggested only when it
// would actually change something; the rest needs a human or agent edit.
export async function checkProgressHealth(progressDir) {
    const sources = await readProgressFiles(path.resolve(progressDir));
    const texts = new Map([...sources].map(([name, source]) => [name, source.text]));
    const plan = planCompaction(texts, "health", true);
    const findings = [];
    const moves = [...plan.moved].map(([name, headings]) => `${name} ${headings.length} blocks`);
    if (plan.folded.length > 0)
        moves.push(`${plan.folded.length} Done lines`);
    // Unknown Progress.md sections always count; routine growth past the keep
    // limits only does once enough accumulates, so a fresh compact stays quiet.
    const worthSuggesting = plan.moved.has("Progress.md") || plan.movedBytes >= COMPACT_SUGGEST_BYTES;
    if (moves.length > 0 && worthSuggesting)
        findings.push({ message: `compact would move ${moves.join(", ")}`, remedy: "compact" });
    if (plan.repaired.length > 0)
        findings.push({ message: `garbled characters in ${plan.repaired.join(", ")} (preview compact --repair-encoding)`, remedy: "compact" });
    const progress = plan.outputs.get("Progress.md") ?? texts.get("Progress.md");
    if (progress !== undefined) {
        const bytes = Buffer.byteLength(progress, "utf-8");
        if (bytes > PROGRESS_BYTES_BUDGET) {
            findings.push({ message: `Progress.md is ${kb(bytes)} after compact (budget ${kb(PROGRESS_BYTES_BUDGET)}); shorten long sections`, remedy: "edit" });
        }
        for (const title of KEPT_PROGRESS_SECTIONS) {
            const length = extractSection(progress, title).length;
            if (length > MAX_SECTION_CONTENT_LENGTH) {
                findings.push({ message: `Progress.md ${title} is ${length} characters (budget ${MAX_SECTION_CONTENT_LENGTH})`, remedy: "edit" });
            }
        }
    }
    const log = plan.outputs.get("Session Log.md") ?? texts.get("Session Log.md");
    if (log !== undefined) {
        const entries = listSections(log).length;
        if (entries > SESSION_LOG_ENTRIES_BUDGET) {
            findings.push({ message: `Session Log.md has ${entries} entries after compact (budget ${SESSION_LOG_ENTRIES_BUDGET}); date or remove undated entries`, remedy: "edit" });
        }
    }
    return findings;
}
