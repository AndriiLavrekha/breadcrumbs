import path from "node:path";
import { promises as fs } from "node:fs";
import { isIndexable } from "./mcp/schema.js";
import { readUtf8, pathExists } from "./fs-util.js";
import { resolveProjectRoot, progressPathFor } from "./hook/project-root.js";
import { ALLOWED_GATE_VALUES, ALLOWED_STATUSES } from "./hook/schema.js";
import { checkProgressHealth, validateProgressFile } from "./hook/validator.js";
import { purgeProjectIndex, samePath } from "./mcp/index.js";
import { scanLines } from "./mcp/markdown.js";
import { validateSectionName } from "./mcp/writer.js";
import { buildResume } from "./resume.js";
import { readTasks, modifyTask } from "./tasks.js";
const flags = {
    resume: ["section", "share"],
    check: [],
    search: ["query", "archive"],
    projects: ["inbox", "cursor", "limit", "status"],
    forget: [],
    tasks: ["ready"],
    transfer: ["section", "from", "source-revision", "revision", "write"],
    "task add": ["id", "title", "after", "link", "until"],
    "task unblock": ["id"],
    "task claim": ["id", "owner"],
    "task release": ["id", "owner"],
    "task report": ["id", "owner", "result", "files", "checks", "decision"],
    "task finish": ["id", "owner"]
};
const switches = new Set(["share", "ready", "write", "archive", "json"]);
export function parseWorkflow(argv) {
    const [first, ...args] = argv;
    const command = first === "task" ? "task " + args.shift() : first;
    if (!Object.hasOwn(flags, command)) {
        if (first === "task")
            throw new Error("Expected task add, claim, release, unblock, report or finish.");
        return;
    }
    const opts = {};
    let directory;
    while (args.length) {
        const arg = args.shift();
        if (!arg.startsWith("-") && !directory && command !== "projects") {
            directory = arg;
            continue;
        }
        const key = arg.slice(2);
        if (!arg.startsWith("--") || (key !== "json" && !flags[command].includes(key)) || key in opts) {
            throw new Error("Unexpected argument for " + command + ": " + arg);
        }
        const value = switches.has(key) ? "true" : args.shift();
        if (!value?.trim() || value.startsWith("--") || /[\r\n\0]/.test(value))
            throw new Error(arg + " requires a single-line value.");
        opts[key] = value.trim();
    }
    return { command, directory: directory ?? ".", opts };
}
async function searchNotes(dir, query, archive) {
    if (!query || query.length > 200)
        throw new Error("Provide --query with 1 to 200 characters.");
    const term = query.toLowerCase();
    const items = [];
    const files = ["Decisions.md", "Open Questions.md", "Tasks.md", "Session Log.md"];
    if (archive)
        files.push("Archive.md");
    for (const file of files) {
        const target = path.join(dir, file);
        if (!await pathExists(target))
            continue;
        let heading = "";
        for (const [index, line] of scanLines(await readUtf8(target)).entries()) {
            if (line.inFence)
                continue;
            const title = line.text.match(/^#{1,6}\s+(.+)$/);
            if (title)
                heading = title[1].slice(0, 150);
            const offset = line.text.toLowerCase().indexOf(term);
            if (offset === -1)
                continue;
            if (items.length >= 20)
                return { items, truncated: true };
            items.push({ file, heading, line: index + 1, excerpt: line.text.slice(Math.max(0, offset - 65), offset + term.length + 100) });
        }
    }
    return { items, truncated: false };
}
function renderResume(info, tasks) {
    const { project, status, handoff, checkpoint, lastRuntime, evidence, warnings, blockers, nextAction, resumeSnapshot } = info;
    const lines = [
        project + " · " + status + " · " + info.path,
        info.statusException && "Status exception  " + info.statusException,
        "Handoff  " + (handoff ?? "unknown"),
        checkpoint.commit && "Checkpoint  " + String(checkpoint.commit).slice(0, 12) + " " + (checkpoint.branch ?? ""),
        lastRuntime,
        ...warnings.map(text => "! " + text),
        ...Object.entries(info.gates ?? {}).map(([gate, value]) => {
            const item = evidence[gate];
            return gate + "  " + value + (item ? " · " + item.label + " · " + item.at + (item.stale ? " (recheck)" : "") : "");
        }),
        blockers && "Blockers  " + blockers,
        "Next  " + (nextAction || "No action recorded"),
        ...tasks.filter(t => !t.done).slice(0, 5).map(t => t.id + " · " + (t.owner || (t.ready ? "ready" : "waiting")) + " · " + t.title),
        resumeSnapshot,
        info.truncatedFields.length && "Shortened fields  " + info.truncatedFields.join(", ") + " (use --section for full text)",
        info.section && info.section + "\n" + info.sectionContent,
        "Revision  " + info.revision
    ];
    return lines.filter(Boolean).join("\n");
}
async function existingRoot(directory) {
    if (!(await fs.stat(directory)).isDirectory())
        throw new Error("Expected an existing project directory.");
    return resolveProjectRoot(directory);
}
async function transfer(target, opts) {
    if (!opts.from || !opts.section || validateSectionName(opts.section))
        throw new Error("Specify --from and a writable --section.");
    const sourcePath = progressPathFor(await existingRoot(opts.from));
    if (samePath(await fs.realpath(sourcePath), await fs.realpath(target.progressPath))) {
        throw new Error("Choose a different source.");
    }
    const raw = await readUtf8(sourcePath);
    const source = await buildResume(raw, sourcePath, opts.section);
    if (!source.sectionContent || source.sections.filter(s => s === opts.section).length !== 1 ||
        target.sections.filter(s => s === opts.section).length !== 1)
        throw new Error("Expected one unambiguous section on each side.");
    if ((!isIndexable(source) && isIndexable(target)) || (source.sensitivity !== "normal" || !source.commitProgress) &&
        (target.sensitivity !== source.sensitivity || target.commitProgress !== source.commitProgress)) {
        throw new Error("Cannot transfer restricted content across different privacy policies.");
    }
    const preview = { revision: target.revision, sourceRevision: source.revision,
        section: opts.section, before: target.sectionContent, after: source.sectionContent };
    if (!opts.write)
        return preview;
    if (opts.revision !== target.revision || opts["source-revision"] !== source.revision) {
        throw new Error("Missing or stale revisions. Preview both files again.");
    }
    const { saveProgress } = await import("./mcp/server.js");
    const saved = await saveProgress({
        project: target.progressPath, section: opts.section, content: source.sectionContent, expectedRevision: target.revision
    });
    if (saved.isError)
        throw new Error(saved.content[0].text);
    return saved.structuredContent;
}
export async function runWorkflow(argv) {
    const request = parseWorkflow(argv);
    if (!request)
        return;
    const { command, directory, opts } = request;
    function show(result, text, code = 0) {
        console.log(opts.json ? JSON.stringify(result) : text ?? JSON.stringify(result, null, 2));
        return code;
    }
    if (command === "projects") {
        const { projectsJson } = await import("./mcp/server.js");
        const inbox = ["review", "stale", "blocked", "failed"].find(key => key === opts.inbox);
        if (opts.inbox && !inbox)
            throw new Error("Use --inbox review, stale, blocked or failed.");
        if (opts.status && !ALLOWED_STATUSES.some(status => status === opts.status))
            throw new Error("Unknown status.");
        const result = JSON.parse(await projectsJson(undefined, { inbox, status: opts.status, cursor: opts.cursor,
            limit: opts.limit ? Number(opts.limit) : undefined }));
        return show(result);
    }
    const root = await existingRoot(directory);
    if (command === "forget")
        return show({ removed: await purgeProjectIndex(root) });
    const file = progressPathFor(root);
    const dir = path.dirname(file);
    const taskFile = path.join(dir, "Tasks.md");
    if (!(await pathExists(file))) {
        if (command === "check")
            return show({ ok: false, issues: ["Missing project-progress/Progress.md"] }, "Missing project-progress/Progress.md", 1);
        throw new Error("No project-progress/Progress.md found.");
    }
    if (command === "search")
        return show(await searchNotes(dir, opts.query, !!opts.archive));
    if (command.startsWith("task "))
        return show(await modifyTask(taskFile, command.slice(5), opts));
    if (command === "tasks") {
        const items = readTasks(await readUtf8(taskFile)).filter(item => !opts.ready || item.ready);
        return show({ items });
    }
    if (opts.section && opts.share)
        throw new Error("Choose --section or --share.");
    const markdown = await readUtf8(file);
    const info = await buildResume(markdown, file, opts.section);
    if (command === "transfer")
        return show(await transfer(info, opts));
    if (opts.section && info.sectionContent === null)
        throw new Error("Section not found.");
    if (info.handoff === "interrupted")
        info.warnings.push("Unconfirmed handoff. Inspect the worktree and check for other active agents.");
    let tasks = [];
    if (!opts.share && await pathExists(taskFile)) {
        try {
            tasks = readTasks(await readUtf8(taskFile));
            const review = tasks.filter(task => task.reviewRequired);
            if (review.length)
                info.warnings.push("Review differing worker decisions for " + review.map(task => task.id).join(", ") + ".");
        }
        catch (error) {
            info.warnings.push("Tasks.md needs review. " + (error instanceof Error ? error.message : "Could not read tasks."));
        }
    }
    if (command === "check") {
        const health = await checkProgressHealth(dir);
        const issues = [...await validateProgressFile(file), ...health.map(item => item.message), ...info.warnings];
        for (const [name, value] of Object.entries(info.gates ?? {})) {
            if (value === "failing" || value === "blocked")
                issues.push(name + " is " + value + ".");
        }
        const unique = [...new Set(issues)];
        return show({ ok: !unique.length, issues: unique }, unique.join("\n") || "Progress checks passed.", unique.length ? 1 : 0);
    }
    if (opts.share) {
        // Whitelist only known vocabulary. Even the project name or a warning can contain a private path.
        const gates = Object.entries(info.gates ?? {}).filter(([, value]) => ALLOWED_GATE_VALUES.some(v => v === value));
        const status = ALLOWED_STATUSES.includes(info.status) ? info.status : "unknown";
        const text = ["## Handoff", "", "Status · " + status, "Warnings · " + info.warnings.length,
            ...gates.map(([key, value]) => "- " + key + " · " + value)].join("\n");
        return show({ markdown: text }, text);
    }
    return show({ ...info, tasks: tasks.slice(0, 10), taskCount: tasks.length }, renderResume(info, tasks));
}
