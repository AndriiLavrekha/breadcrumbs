import path from "node:path";
import { GATE_KEYS } from "../hook/schema.js";
import type { ProjectStatus, ProjectSummary, Sensitivity } from "./schema.js";

type FrontmatterScalar = string | boolean | number;

const SECTION_RE = /^(?<marks>#{1,2})\s+(?<title>.+?)\s*$/;
const FENCE_RE = /^\s*(?<fence>`{3,}|~{3,})(?<rest>.*)$/;

function parseScalar(value: string): FrontmatterScalar {
  const trimmed = value.trim();
  if (trimmed === "") return "";

  const lowered = trimmed.toLowerCase();
  if (lowered === "true") return true;
  if (lowered === "false") return false;
  if (/^[+-]?\d+$/.test(trimmed)) return Number(trimmed);

  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

export function parseFrontmatter(markdown: string): Record<string, FrontmatterScalar> {
  const text = markdown.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};

  const frontmatter: Record<string, FrontmatterScalar> = {};
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") return frontmatter;

    const separator = line.indexOf(":");
    if (separator === -1) continue;

    const key = line.slice(0, separator).trim();
    if (key === "") continue;
    const value = line.slice(separator + 1).trim();
    if (key === "project" && value.startsWith('"') && value.endsWith('"')) {
      try {
        frontmatter[key] = JSON.parse(value);
        continue;
      } catch {
        // Keep support for older notes with unescaped Windows backslashes.
      }
    }
    const scalar = parseScalar(value);
    frontmatter[key] = key === "project" && typeof scalar !== "string" ? value : scalar;
  }

  return frontmatter;
}

export interface ScannedLine {
  text: string;
  offset: number;
  length: number;
  inFence: boolean;
}

// One pass with the fence rules every heading and task parser shares: a fence
// line, and every line between fences, is never a heading or a task.
function scanMarkdown(markdown: string) {
  const lines: ScannedLine[] = [];
  let offset = 0;
  let fenceMarker: string | undefined;
  let fenceLength = 0;

  for (const line of splitLinesWithEndings(markdown)) {
    const text = line.replace(/\r?\n$|\r$/, "");
    const fenceMatch = text.match(FENCE_RE);
    if (fenceMatch?.groups) {
      const fence = fenceMatch.groups.fence;
      const marker = fence[0];
      if (fenceMarker === undefined) {
        fenceMarker = marker;
        fenceLength = fence.length;
      } else if (
        fenceMarker === marker &&
        fence.length >= fenceLength &&
        fenceMatch.groups.rest.trim() === ""
      ) {
        fenceMarker = undefined;
        fenceLength = 0;
      }
    }

    lines.push({
      text,
      offset,
      length: line.length,
      inFence: fenceMatch?.groups !== undefined || fenceMarker !== undefined
    });
    offset += line.length;
  }

  return { lines, openFence: fenceMarker !== undefined };
}

export function scanLines(markdown: string): ScannedLine[] {
  return scanMarkdown(markdown).lines;
}

export function hasUnclosedFence(markdown: string): boolean {
  return scanMarkdown(markdown).openFence;
}

export function sectionMatches(markdown: string) {
  const matches: Array<{ title: string; start: number; bodyStart: number; end: number }> = [];
  for (const line of scanLines(markdown)) {
    if (line.inFence) continue;
    const sectionMatch = line.text.match(SECTION_RE);
    if (sectionMatch?.groups) {
      const previous = matches.at(-1);
      if (previous?.end === markdown.length) previous.end = line.offset;
      if (sectionMatch.groups.marks === "#") continue;
      matches.push({
        title: sectionMatch.groups.title.trim(),
        start: line.offset,
        bodyStart: line.offset + line.length,
        end: markdown.length
      });
    }
  }
  return matches;
}

export function splitLinesWithEndings(markdown: string): string[] {
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? [];
  return lines.filter((line, index) => line.length > 0 || index < lines.length - 1);
}

const FRONTMATTER_RE = /^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

// Callers strip a leading BOM first (repairEncoding), so the regex does not handle it.
export function splitFrontmatter(markdown: string): { frontmatter: string; body: string } {
  const match = markdown.match(FRONTMATTER_RE);
  return match
    ? { frontmatter: match[0], body: markdown.slice(match[0].length) }
    : { frontmatter: "", body: markdown };
}

function compactSection(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim().replace(/\n{3,}/g, "\n\n");
}

export function listSections(markdown: string): string[] {
  return sectionMatches(markdown).map((match) => match.title);
}

// Full reads, conflicts and mutations must keep indentation, line endings and
// blank lines inside evidence. Only compact summaries may normalize prose.
export function sectionContent(markdown: string, title: string): string | undefined {
  const match = sectionMatches(markdown).find(section => section.title === title);
  return match && markdown.slice(match.bodyStart, match.end).replace(/^[\r\n]+|[\r\n]+$/g, "");
}

export function extractSection(markdown: string, title: string): string {
  return compactSection(sectionContent(markdown, title) ?? "");
}

function stringValue(value: FrontmatterScalar | undefined): string {
  return value === undefined ? "" : String(value);
}

function booleanValue(value: FrontmatterScalar | undefined): boolean {
  return value === true;
}

// A project's directory is where its Progress.md actually lives. The
// frontmatter `path` key is written once at init and never reconciled, so it
// goes stale the moment the project is moved or cloned elsewhere, and a stale
// value makes the MCP selector match the wrong project or none at all.
// Literal selectors also support Progress.md directly in a project folder.
function projectDirectoryFrom(progressPath: string): string {
  if (!progressPath) return "";
  const dir = path.win32.dirname(progressPath.replace(/\\/g, "/"));
  return path.win32.basename(dir) === "project-progress" ? path.win32.dirname(dir) : dir;
}

const RUNTIME_PARTS = [
  ["provider", "provider_last_used"],
  ["agent", "agent_last_used"],
  ["model", "model_last_used"],
  ["effort", "effort_last_used"],
  ["updated", "updated"]
] as const;

const RUNTIME_TRIGGERS = ["provider_last_used", "model_last_used", "effort_last_used"] as const;

export function isKnownRuntimeValue(value: string | boolean | number | undefined): string | null {
  if (value === undefined) return null;
  const text = String(value).trim();
  if (text === "" || text.toLowerCase() === "unknown") return null;
  return text;
}

function displayRuntimeValue(value: string): string {
  if (value.length <= 80) return value;
  return `${value.slice(0, 79)}…`;
}

export function renderLastRuntime(
  frontmatter: Record<string, string | boolean | number | undefined>
): string {
  const triggered = RUNTIME_TRIGGERS.some((key) => isKnownRuntimeValue(frontmatter[key]) !== null);
  if (!triggered) return "";
  const parts: string[] = [];
  for (const [label, key] of RUNTIME_PARTS) {
    const known = isKnownRuntimeValue(key === "updated" ? frontmatter.runtime_updated ?? frontmatter.updated : frontmatter[key]);
    if (known) parts.push(`${label} ${displayRuntimeValue(known)}`);
  }
  return `Last runtime: ${parts.join(" · ")}`;
}

export function parseProjectSummary(markdown: string, progressPath = ""): ProjectSummary {
  const frontmatter = parseFrontmatter(markdown);
  const gates = GATE_KEYS.filter(key => frontmatter[key] !== undefined);

  return {
    ...(gates.length && { gates: Object.fromEntries(gates.map(key => [key.slice(5), String(frontmatter[key])])) }),
    ...(frontmatter.handoff && { handoff: String(frontmatter.handoff) }),
    ...("index_progress" in frontmatter && { indexProgress: frontmatter.index_progress === true }),
    progressPath,
    project: stringValue(frontmatter.project),
    status: stringValue(frontmatter.status || "active") as ProjectStatus,
    // Frontmatter is only a fallback, for a summary parsed without a known
    // location on disk.
    path: projectDirectoryFrom(progressPath) || stringValue(frontmatter.path),
    updated: stringValue(frontmatter.updated),
    lastMilestone: stringValue(frontmatter.last_milestone),
    deployed: booleanValue(frontmatter.deployed),
    deploymentUrl: stringValue(frontmatter.deployment_url),
    sensitivity: stringValue(frontmatter.sensitivity || "normal") as Sensitivity,
    commitProgress: booleanValue(frontmatter.commit_progress),
    resumeSnapshot: extractSection(markdown, "Resume Snapshot"),
    nextAction: extractSection(markdown, "Next Action"),
    blockers: extractSection(markdown, "Blockers"),
    lastRuntime: renderLastRuntime(frontmatter)
  };
}
