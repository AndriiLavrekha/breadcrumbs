import path from "node:path";
import { pathExists } from "./fs-util.js";
import { sha256 } from "./hash.js";
import { defaultGitRunner } from "./hook/checkpoint.js";
import { inspectDrift } from "./hook/drift.js";
import { ALLOWED_GATE_VALUES, GATE_KEYS } from "./hook/schema.js";
import { extractSection, listSections, parseFrontmatter, parseProjectSummary, scanLines, sectionContent } from "./mcp/markdown.js";
export function completionIssues(markdown) {
    const fields = parseFrontmatter(markdown);
    const blockers = extractSection(markdown, "Blockers");
    const blocked = !!blockers && !/^(?:none|no blockers|n\/a)[.!]?$/i.test(blockers);
    if (fields.status === "blocked" && !blocked)
        return ["Blocked status needs a specific blocker."];
    if (fields.status !== "done" && fields.status !== "deployed")
        return [];
    const issues = [];
    if (blocked)
        issues.push("Unresolved blockers remain.");
    for (const name of ["Remaining Work", "Completion Criteria"]) {
        if (scanLines(extractSection(markdown, name)).some(line => !line.inFence && /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/.test(line.text))) {
            issues.push(name + " contains unchecked items.");
        }
    }
    for (const key of GATE_KEYS) {
        if (key === "gate_deploy" && fields.status !== "deployed")
            continue;
        if (["blocked", "failing", "in-progress"].includes(String(fields[key]))) {
            issues.push(key.slice(5) + " is " + fields[key] + ".");
        }
    }
    if (fields.status === "deployed" && fields.deployed !== true && !fields.deployment_url && fields.gate_deploy !== "done") {
        issues.push("Deployed status needs deployment evidence.");
    }
    return issues;
}
const limits = { resumeSnapshot: 1000, nextAction: 1000, blockers: 1000 };
export async function buildResume(markdown, progressPath, section, budget = limits) {
    const summary = parseProjectSummary(markdown, progressPath);
    const fields = parseFrontmatter(markdown);
    const drift = await inspectDrift(summary.path, fields);
    const warnings = [...drift.warnings, ...completionIssues(markdown)];
    if (summary.nextAction.startsWith("Replace this sentence") || summary.resumeSnapshot.includes("Replace this paragraph")) {
        warnings.push("Template text remains. Record a current snapshot and next action.");
    }
    const truncatedFields = [];
    const lengths = {};
    for (const key of Object.keys(budget)) {
        const text = summary[key];
        lengths[key] = text.length;
        if (text.length <= budget[key])
            continue;
        truncatedFields.push(key);
        const suffix = budget === limits ? "..." : "… [truncated]";
        const prefix = text.slice(0, budget[key] - suffix.length).replace(/[\uD800-\uDBFF]$/, "");
        summary[key] = prefix + suffix;
    }
    const checkpoint = {
        commit: fields.base_commit, branch: fields.base_branch,
        dirty: fields.worktree_dirty, at: fields.checkpoint_at
    };
    const evidence = {};
    let head;
    for (const key of GATE_KEYS) {
        const raw = fields[key + "_evidence"];
        if (!raw)
            continue;
        const name = key.slice(5);
        try {
            const item = JSON.parse(String(raw));
            if (typeof item.label !== "string" || typeof item.at !== "string" || !Number.isFinite(Date.parse(item.at)) ||
                (item.link !== undefined && typeof item.link !== "string") ||
                (item.revision !== undefined && !/^[0-9a-f]{40}$/i.test(item.revision)))
                throw new Error();
            if (item.revision)
                head ??= defaultGitRunner(summary.path, ["rev-parse", "HEAD"])?.trim() ?? "";
            const result = ALLOWED_GATE_VALUES.find(value => value === item.result);
            const unconfirmed = !result || result !== fields[key];
            const revisionChanged = Boolean(item.revision && item.revision !== head);
            evidence[name] = {
                label: item.label.slice(0, 240), at: item.at, link: item.link?.slice(0, 500),
                result, revision: item.revision, stale: unconfirmed || revisionChanged
            };
            if (unconfirmed)
                warnings.push(name + " evidence cannot confirm the current gate result.");
            if (revisionChanged)
                warnings.push(name + " evidence cannot be confirmed at the current revision.");
        }
        catch {
            warnings.push("Invalid " + name + " evidence.");
        }
    }
    if (await pathExists(path.join(path.dirname(progressPath), ".breadcrumbs-compact.json"))) {
        warnings.push("Unfinished archive move. Review compact before retrying with --write.");
    }
    const statusException = String(fields.status_exception ?? "").slice(0, 240);
    return {
        ...summary, drift, revision: sha256(markdown), checkpoint, evidence, warnings,
        ...(statusException && { statusException }),
        truncatedFields, lengths, sections: listSections(markdown),
        ...(section && { section, sectionContent: sectionContent(markdown, section) ?? null })
    };
}
