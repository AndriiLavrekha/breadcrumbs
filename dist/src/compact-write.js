import { promises as fs } from "node:fs";
import path from "node:path";
import { applyArchive, COMPACT_FILES } from "./compact.js";
import { enqueueWrite, readUtf8, writeTextAtomic } from "./fs-util.js";
import { parseFrontmatter } from "./mcp/markdown.js";
import { sha256 } from "./hash.js";
import { ProgressConflictError, updateArchiveFile, writeFileAtomic } from "./mcp/writer.js";
export class UnsupportedSchemaError extends Error {
    constructor() {
        super("Unsupported progress schema. Upgrade Breadcrumbs before editing the notes.");
    }
}
function checkSchema(markdown) {
    const version = parseFrontmatter(markdown).progress_schema_version;
    if (version !== undefined && version !== 1)
        throw new UnsupportedSchemaError();
}
export class PendingCompactionError extends Error {
    constructor() {
        super("Finish the interrupted compact --write before updating progress.");
    }
}
// All cooperating note writers take the receipt lock before a per-file lock.
// This also protects the gap between publishing the archive and shortening sources.
export function withProgressWrite(file, write) {
    const receipt = path.join(path.dirname(file), ".breadcrumbs-compact.json");
    return enqueueWrite(receipt, async () => {
        if (await optionalText(receipt) !== undefined)
            throw new PendingCompactionError();
        const progress = await optionalText(path.join(path.dirname(file), "Progress.md"));
        if (progress !== undefined)
            checkSchema(progress);
        return write();
    });
}
async function optionalText(file) {
    try {
        return await readUtf8(file);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
        return undefined;
    }
}
// Only hashes go into the temporary receipt. Never use a path or replacement text from it.
export async function writeCompaction(dir, sources, plan, written) {
    const receiptPath = path.join(dir, ".breadcrumbs-compact.json");
    await enqueueWrite(receiptPath, async () => {
        checkSchema(sources.get("Progress.md").raw);
        const outputs = new Map();
        for (const [name, source] of sources) {
            const file = path.join(dir, name);
            if (await readUtf8(file) !== source.raw)
                throw new ProgressConflictError(file);
            const output = plan.outputs.get(name);
            if (output !== undefined)
                outputs.set(name, output.replace(/\n/g, source.eol));
        }
        const pending = await optionalText(receiptPath);
        const moving = !!plan.run || plan.folded.length > 0;
        const archive = moving || pending !== undefined ? await optionalText(path.join(dir, "Archive.md")) : undefined;
        const digest = archive === undefined ? null : sha256(archive);
        const conflict = new Error(`Interrupted compaction: preserve Archive.md, the source notes and ${receiptPath}. Reconcile any manual edits. Retry with the original CLI version and the same compact options.`);
        let receipt;
        if (pending !== undefined) {
            try {
                const parsed = JSON.parse(pending);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                    throw conflict;
                receipt = parsed;
            }
            catch {
                throw conflict;
            }
        }
        const hashes = Object.fromEntries([...outputs].map(([name, output]) => [
            name, { before: sha256(sources.get(name).raw), after: sha256(output) }
        ]));
        if (pending !== undefined) {
            if (!receipt?.sources || typeof receipt.sources !== "object" || Array.isArray(receipt.sources) ||
                typeof receipt.after !== "string" || !receipt.after || (digest !== receipt.after && digest !== receipt.before)) {
                throw conflict;
            }
            for (const name of COMPACT_FILES) {
                const previous = receipt.sources[name];
                const change = hashes[name];
                if (change) {
                    if (previous?.before !== change.before || previous.after !== change.after)
                        throw conflict;
                }
                else if (previous && (digest !== receipt.after || sha256(sources.get(name)?.raw ?? "") !== previous.after)) {
                    throw conflict;
                }
            }
        }
        if (moving && digest !== receipt?.after) {
            const updated = applyArchive(archive ?? "# Archive" + sources.get("Progress.md").eol, plan);
            await writeTextAtomic(receiptPath, JSON.stringify({ before: digest, after: sha256(updated), sources: hashes }));
            await updateArchiveFile(dir, (current) => {
                if (current !== (archive ?? "# Archive\n"))
                    throw new ProgressConflictError(path.join(dir, "Archive.md"));
                return updated;
            });
            written.push("Archive.md");
        }
        for (const [name, output] of outputs) {
            await writeFileAtomic(path.join(dir, name), output, hashes[name].before);
            written.push(name);
        }
        if (pending !== undefined || moving)
            await fs.unlink(receiptPath);
    });
}
