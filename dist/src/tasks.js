import { promises as fs } from "node:fs";
import { readUtf8 } from "./fs-util.js";
import { withProgressWrite } from "./compact-write.js";
import { sha256 } from "./hash.js";
import { hasUnclosedFence, scanLines } from "./mcp/markdown.js";
import { lineEnding, validateSectionContent, writeFileAtomic } from "./mcp/writer.js";
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TASK = /^- \[([ xX])\] \[([^\]]+)\] (.+) <!-- bc(?: after=(\S+))?(?: owner=(\S+))? -->$/;
function identifier(value) {
    if (!ID.test(value ?? "") || value.includes("--"))
        throw new Error("Provide an identifier of 1–64 letters, digits, dot, dash or underscore.");
    return value;
}
function prose(value, limit = 500) {
    if (!value?.trim() || value.length > limit || /[\r\n\x00-\x1F]|<!--|-->/.test(value) || validateSectionContent(value)) {
        throw new Error("Expected short plain text on one line.");
    }
    return value;
}
export function readTasks(text) {
    const tasks = new Map();
    let current;
    for (const [index, line] of scanLines(text).entries()) {
        if (line.inFence)
            continue;
        if (current && line.text.startsWith("  - Return "))
            current.reports.push(line.text.slice(4));
        if (/^\S/.test(line.text))
            current = undefined;
        if (!line.text.includes("<!-- bc"))
            continue;
        const match = TASK.exec(line.text);
        if (!match)
            throw new Error("Invalid task metadata at Tasks.md line " + (index + 1));
        const [, state, id, title, depends, owner] = match;
        identifier(id);
        if (tasks.has(id))
            throw new Error("Duplicate task ID " + id);
        current = {
            id, title, hold: title.split(" · Hold until ")[1], done: state !== " ", line: index, owner: owner && identifier(owner),
            after: depends ? depends.split(",").map(identifier) : [], reports: [], ready: false
        };
        tasks.set(id, current);
    }
    const checked = new Set();
    const visiting = new Set();
    function visit(id) {
        if (checked.has(id))
            return;
        if (visiting.has(id))
            throw new Error("Task dependency cycle at " + id);
        const task = tasks.get(id);
        if (!task)
            throw new Error("Unknown dependency: " + id);
        visiting.add(id);
        for (const dep of task.after)
            visit(dep);
        visiting.delete(id);
        checked.add(id);
    }
    for (const task of tasks.values()) {
        visit(task.id);
        const decisions = task.reports.flatMap(report => report.split(" · decision ").slice(1));
        if (new Set(decisions).size > 1)
            task.reviewRequired = true;
        task.ready = !task.done && !task.owner && !task.hold && task.after.every(id => tasks.get(id)?.done);
    }
    return [...tasks.values()];
}
function format(task) {
    const deps = task.after.length ? " after=" + task.after.join(",") : "";
    const owner = task.owner ? " owner=" + task.owner : "";
    return `- [${task.done ? "x" : " "}] [${task.id}] ${task.title} <!-- bc${deps}${owner} -->`;
}
export async function modifyTask(file, action, opts) {
    const id = identifier(opts.id);
    return withProgressWrite(file, async () => {
        if (!(await fs.lstat(file)).isFile())
            throw new Error("Expected a regular Tasks.md file.");
        const text = await readUtf8(file);
        if (hasUnclosedFence(text))
            throw new Error("Close the code fence in Tasks.md first.");
        const eol = lineEnding(text);
        const tasks = readTasks(text);
        const lines = scanLines(text);
        const task = tasks.find(t => t.id === id);
        let next;
        if (action === "add") {
            if (task)
                throw new Error("Task " + id + " already exists.");
            let title = prose(opts.title);
            const after = opts.after ? opts.after.split(",").map(identifier) : [];
            for (const dep of after) {
                if (!tasks.some(t => t.id === dep))
                    throw new Error("Unknown dependency: " + dep);
            }
            if (title.includes(" · Hold until "))
                throw new Error("Use --until to record a hold.");
            if (opts.link) {
                const url = new URL(prose(opts.link));
                if (url.protocol !== "https:" || url.username || url.password)
                    throw new Error("Use a public HTTPS reference without credentials.");
                title += " · " + url.href;
            }
            if (opts.until)
                title += " · Hold until " + prose(opts.until);
            const item = format({ id, title, after, done: false, line: 0, ready: false, reports: [] });
            next = text + (text.endsWith("\n") ? "" : eol) + item + eol;
        }
        else {
            if (!task)
                throw new Error("Task not found: " + id);
            const owner = action === "unblock" ? undefined : identifier(opts.owner);
            if (task.done)
                throw new Error("Task is already complete.");
            if (action !== "unblock" && task.owner !== owner && (task.owner || action !== "claim")) {
                throw new Error(task.owner ? "Task already claimed by " + task.owner : "Claim the task first.");
            }
            const line = lines[task.line];
            let extra = "";
            if (action === "unblock") {
                if (!task.hold)
                    throw new Error("Task is not on hold.");
                task.title = task.title.split(" · Hold until ")[0];
            }
            else if (action === "claim") {
                if (task.hold)
                    throw new Error("Task on hold until " + task.hold);
                if (!task.owner && !task.ready)
                    throw new Error("Finish task dependencies first.");
                task.owner = owner;
            }
            else if (action === "release") {
                delete task.owner;
            }
            else if (action === "finish") {
                task.done = true;
            }
            else if (action === "report") {
                let report = "Return " + owner + " · " + prose(opts.result);
                for (const key of ["files", "checks", "decision"]) {
                    if (opts[key])
                        report += " · " + key + " " + prose(opts[key]);
                }
                if (!task.reports.includes(report))
                    extra = eol + "  - " + report;
            }
            else {
                throw new Error("Unknown task operation.");
            }
            next = text.slice(0, line.offset) + format(task) + extra + text.slice(line.offset + line.text.length);
        }
        const result = readTasks(next).find(t => t.id === id);
        if (next !== text)
            await writeFileAtomic(file, next, sha256(text));
        return result;
    });
}
