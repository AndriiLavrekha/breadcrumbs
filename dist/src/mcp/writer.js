export const MAX_LAST_MILESTONE_LENGTH = 240;
export const MAX_SECTION_CONTENT_LENGTH = 4000;
export const FOLD_THRESHOLD = 2800;
const ARCHIVE_TITLE = "Archived Done Items";
export function lineEnding(markdown) {
    return markdown.match(/\r?\n/)?.[0] ?? "\n";
}
// Thrown when the file changed between the caller's read and its write.
// Typed rather than a bare Error so callers can distinguish a lost race from a
// genuine I/O failure and respond with a mergeable payload.
export class ProgressConflictError extends Error {
    filePath;
    constructor(filePath) {
        super("Progress file changed on disk; reread it before writing.");
        this.name = "ProgressConflictError";
        this.filePath = filePath;
    }
}
export function todayIso() {
    return new Date().toISOString().slice(0, 10);
}
const ALLOWED_SECTION_SET = new Set(ALLOWED_PROGRESS_SECTIONS);
export function validateSectionName(title) {
    if (/[\r\n]/.test(title))
        return "section cannot contain newline characters";
    if (!ALLOWED_SECTION_SET.has(title)) {
        return `section must be one of the allowed Progress.md sections: ${ALLOWED_PROGRESS_SECTIONS.join(", ")}`;
    }
    return undefined;
}
export function validateLastMilestone(value) {
    const trimmed = value.trim();
    if (value.length > MAX_LAST_MILESTONE_LENGTH) {
        return `last_milestone cannot exceed ${MAX_LAST_MILESTONE_LENGTH} characters`;
    }
    if (/[\r\n]/.test(value))
        return "last_milestone cannot contain newline characters";
    if (trimmed.startsWith("---"))
        return "last_milestone cannot contain frontmatter syntax";
    if (/^#{1,6}\s/.test(trimmed))
        return "last_milestone cannot contain heading syntax";
    return undefined;
}
export function validateSectionContent(content) {
    if (content.length > MAX_SECTION_CONTENT_LENGTH) {
        return `section content cannot exceed ${MAX_SECTION_CONTENT_LENGTH} characters`;
    }
    if (/^\s*---\s*$/m.test(content))
        return "section content cannot contain frontmatter delimiters";
    if (/^\s*#{1,6}\s/m.test(content))
        return "section content cannot contain Markdown headings";
    if (hasUnclosedFence(content))
        return "section content cannot contain an unclosed code fence";
    return undefined;
}
export function replaceSection(markdown, title, content) {
    return replaceSectionWithOperation(markdown, title, content).markdown;
}
export function replaceSectionWithOperation(markdown, title, content) {
    const contentError = validateSectionContent(content);
    if (contentError) {
        throw new Error(contentError);
    }
    if (hasUnclosedFence(markdown))
        throw new Error("Close the unclosed code fence in Progress.md before updating sections.");
    const section = sectionMatches(markdown).find((match) => match.title === title);
    const eol = lineEnding(markdown);
    const normalizedContent = content.trim().replace(/\r?\n/g, eol);
    if (!section) {
        return {
            markdown: [markdown.trimEnd(), "", `## ${title}`, "", normalizedContent, ""].join(eol),
            operation: "created"
        };
    }
    return {
        markdown: [markdown.slice(0, section.bodyStart), normalizedContent, "", markdown.slice(section.end)].join(eol),
        operation: "replaced"
    };
}
// Insert only the new lines. Re-serializing the whole section would also
// alter old examples and subject the combined items to the input size limit.
export function appendDone(markdown, content) {
    const done = sectionMatches(markdown).find(section => section.title === "Done");
    if (!done)
        return replaceSection(markdown, "Done", content);
    const error = validateSectionContent(content);
    if (error)
        throw new Error(error);
    if (hasUnclosedFence(markdown))
        throw new Error("Close the unclosed code fence before appending.");
    const eol = lineEnding(markdown);
    const end = done.bodyStart + markdown.slice(done.bodyStart, done.end).replace(/[\r\n]+$/, "").length;
    const before = markdown.slice(0, end);
    const separator = before.endsWith("\n") ? "" : eol;
    const tail = markdown.slice(end);
    const suffix = tail.startsWith("\n") || tail.startsWith("\r\n") ? tail : tail ? eol + eol + tail : eol;
    return before + separator + content.trim().replace(/\r?\n/g, eol) + suffix;
}
export function foldDoneSection(content) {
    // A line-based fold must not split a fence and hide later sections.
    if (content.length <= FOLD_THRESHOLD || scanLines(content).some((line) => line.inFence)) {
        return { kept: content, archived: [] };
    }
    const lines = content.split(/\r?\n/);
    const keptLines = [];
    let length = 0;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        const addedLength = keptLines.length === 0 ? line.length : line.length + 1;
        if (length + addedLength > FOLD_THRESHOLD && keptLines.length > 0)
            break;
        keptLines.unshift(line);
        length += addedLength;
    }
    // Never start the live list with a detached continuation or nested child.
    let split = lines.length - keptLines.length;
    const item = /^(?:[-*+]|\d+[.)])\s+/;
    if (lines.some(line => item.test(line))) {
        while (split < lines.length && !item.test(lines[split]))
            split++;
        if (split === lines.length) {
            // The newest item alone may exceed the budget. Keep it whole.
            do {
                split--;
            } while (split > 0 && !item.test(lines[split]));
        }
    }
    return { kept: lines.slice(split).join("\n"), archived: lines.slice(0, split) };
}
export function appendToArchive(archiveMarkdown, items) {
    if (items.length === 0)
        return archiveMarkdown;
    if (hasUnclosedFence(archiveMarkdown))
        throw new Error("Close the unclosed code fence in Archive.md before archiving.");
    const section = sectionMatches(archiveMarkdown).find((match) => match.title === ARCHIVE_TITLE);
    const eol = lineEnding(archiveMarkdown);
    const before = section ? archiveMarkdown.slice(0, section.end) : `${archiveMarkdown.trimEnd()}${eol}${eol}## ${ARCHIVE_TITLE}`;
    const after = section ? archiveMarkdown.slice(section.end) : "";
    const entry = items.join("\n").replace(/\r?\n/g, eol);
    return [before.trimEnd(), "", `### ${todayIso()}`, "", entry, after ? eol + after : ""].join(eol);
}
export async function writeFileAtomic(filePath, content, expectedHash) {
    return enqueueWrite(filePath, async () => {
        // Content hashing has no resolution window. mtime is whole-second on some
        // network and FAT mounts, so two writes inside one tick compared equal and
        // the second silently won.
        const current = await readUtf8(filePath);
        if (sha256(current) !== expectedHash)
            throw new ProgressConflictError(filePath);
        await writeTextAtomic(filePath, content);
    });
}
// writeFileAtomic needs an existing file to compare against, so a missing
// archive is created with exclusive create: a concurrent creator makes this
// fail as a conflict instead of being overwritten.
export async function updateArchiveFile(progressDir, transform) {
    const archivePath = path.join(progressDir, "Archive.md");
    let current;
    try {
        current = await readUtf8(archivePath);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
        try {
            await writeTextAtomic(archivePath, transform("# Archive\n"), true);
        }
        catch (createError) {
            if (createError.code === "EEXIST")
                throw new ProgressConflictError(archivePath);
            throw createError;
        }
        return;
    }
    const updated = transform(current);
    if (updated !== current)
        await writeFileAtomic(archivePath, updated, sha256(current));
}
export function replaceFrontmatterValue(markdown, key, value) {
    const lines = splitLinesWithEndings(markdown);
    const eol = lineEnding(markdown);
    const replacement = `${key}: ${value}${eol}`;
    if (lines[0]?.trim() !== "---") {
        return ["---", replacement + "---", "", markdown].join(eol);
    }
    // Match parseFrontmatter's trimmed keys and last-value-wins rule.
    let target = -1;
    for (let index = 1; index < lines.length; index += 1) {
        if (lines[index].trim() === "---") {
            if (target === -1)
                lines.splice(1, 0, replacement);
            else
                lines[target] = replacement;
            return lines.join("");
        }
        const separator = lines[index].indexOf(":");
        if (separator !== -1 && lines[index].slice(0, separator).trim() === key)
            target = index;
    }
    throw new Error("Close the frontmatter block with --- before updating it.");
}
import path from "node:path";
import { enqueueWrite, readUtf8, writeTextAtomic } from "../fs-util.js";
import { sha256 } from "../hash.js";
import { ALLOWED_PROGRESS_SECTIONS } from "../hook/schema.js";
import { hasUnclosedFence, scanLines, sectionMatches, splitLinesWithEndings } from "./markdown.js";
