import { promises as fs } from "node:fs";
import path from "node:path";
import { applyArchive, COMPACT_FILES } from "./compact.js";
import { enqueueWrite, readUtf8, writeTextAtomic } from "./fs-util.js";
import { sha256 } from "./hash.js";
import { ProgressConflictError, updateArchiveFile, writeFileAtomic } from "./mcp/writer.js";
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
        const receipt = pending === undefined ? undefined : JSON.parse(pending);
        const hashes = Object.fromEntries([...outputs].map(([name, output]) => [
            name, { before: sha256(sources.get(name).raw), after: sha256(output) }
        ]));
        if (pending !== undefined) {
            const conflict = new Error(`Interrupted compaction: reconcile manual edits with Archive.md and ${receiptPath} before retrying.`);
            if (!receipt?.sources || !receipt.after || (digest !== receipt.after && digest !== receipt.before))
                throw conflict;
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
