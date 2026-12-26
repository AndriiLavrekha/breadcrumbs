import { readUtf8 } from "./fs-util.js";
import path from "node:path";
import { hasMojibake, repairEncoding } from "./encoding.js";
import { hasUnclosedFence, scanLines, sectionMatches, splitFrontmatter } from "./mcp/markdown.js";
import type { ScannedLine } from "./mcp/markdown.js";
import { ALLOWED_PROGRESS_SECTIONS } from "./hook/schema.js";
import { appendToArchive, foldDoneSection, lineEnding } from "./mcp/writer.js";

// The template ships `## Verification`, which the MCP write tool does not
// accept but which is still a legitimate section.
export const KEPT_PROGRESS_SECTIONS: ReadonlySet<string> = new Set<string>([...ALLOWED_PROGRESS_SECTIONS, "Verification"]);
export const SESSION_LOG_KEEP = 20;
export const TASKS_KEEP_FINISHED_BLOCKS = 3;
export const TASKS_KEEP_CHECKED = 10;

export interface CompactResult {
  kept: string;
  moved: string[];
  folded: string[];
  notes: string[];
}

export interface Block {
  level: 0 | 1 | 2;
  title: string;
  text: string;
}

const HEADING_RE = /^(?<marks>#{1,2})\s+(?<title>.+?)\s*$/;

// Level 0 is the text before the first `#`/`##` heading outside fences.
export function splitBlocks(body: string): Block[] {
  const blocks: Block[] = [{ level: 0, title: "", text: "" }];
  for (const line of scanLines(body)) {
    const raw = body.slice(line.offset, line.offset + line.length);
    const heading = line.inFence ? null : line.text.match(HEADING_RE);
    if (heading?.groups) {
      blocks.push({ level: heading.groups.marks.length as 1 | 2, title: heading.groups.title, text: raw });
    } else {
      blocks[blocks.length - 1].text += raw;
    }
  }
  return blocks;
}

function joinBlocks(frontmatter: string, blocks: Block[]): string {
  const parts = blocks.filter((block) => block.text.trim() !== "").map((block, index, kept) => {
    const text = block.text.trimEnd();
    const endings = block.text.slice(text.length).match(/\r?\n/g) ?? [];
    return text + (endings[0] ?? "\n") + (index === kept.length - 1 ? "" : endings[1] ?? "\n");
  });
  const gap = blocks[0]?.text.startsWith("\r\n") ? "\r\n" : "\n";
  return frontmatter + (frontmatter && parts.length ? gap : "") + parts.join("");
}

function bodyOf(block: Block): string {
  const newline = block.text.indexOf("\n");
  return newline === -1 ? "" : block.text.slice(newline + 1).trim();
}

function dedupe(blocks: string[]): string[] {
  const seen = new Set<string>();
  return blocks.filter((block) => {
    const key = block.trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function compactProgress(text: string, repair = true): CompactResult {
  const { frontmatter, body } = splitFrontmatter(repair ? repairEncoding(text) : text);
  const kept: Block[] = [];
  const moved: string[] = [];
  const movedTitles: string[] = [];
  const seen = new Set<string>();
  let titleSeen = false;

  for (const block of splitBlocks(body)) {
    if (block.level === 0 || (block.level === 1 && !titleSeen)) {
      if (block.level === 1) titleSeen = true;
      kept.push(block);
    } else if (block.level === 2 && KEPT_PROGRESS_SECTIONS.has(block.title) && !seen.has(block.title)) {
      seen.add(block.title);
      kept.push(block);
    } else {
      moved.push(block.text);
      if (block.level === 2) movedTitles.push(block.title);
    }
  }

  // A renamed section ("Remaining Work and Blockers") is moved as unknown; say
  // so when the real section is missing, so its content is not silently lost.
  const notes: string[] = [];
  for (const title of movedTitles) {
    const section = [...KEPT_PROGRESS_SECTIONS].find((name) => !seen.has(name) && title.toLowerCase().startsWith(name.toLowerCase()));
    if (section) {
      notes.push(`Progress.md: moved "${title}" while "${section}" is missing; copy anything still current into a "## ${section}" section.`);
    }
  }

  let folded: string[] = [];
  const done = kept.find((block) => block.level === 2 && block.title === "Done");
  if (done) {
    const fold = foldDoneSection(bodyOf(done));
    if (fold.archived.length > 0) {
      folded = fold.archived;
      done.text = `## Done\n\n${fold.kept}\n`;
    }
  }

  return { kept: joinBlocks(frontmatter, kept), moved: dedupe(moved), folded, notes };
}

export function demoteHeadings(text: string, levels: number): string {
  return scanLines(text)
    .map((line) => {
      const heading = line.inFence ? null : line.text.match(/^(#{1,6})(\s.*)$/);
      return heading ? `${"#".repeat(Math.min(6, heading[1].length + levels))}${heading[2]}` : line.text;
    })
    .join("\n");
}

export interface ArchiveSource {
  file: string;
  blocks: string[];
}

export function renderArchiveRun(date: string, sources: ArchiveSource[]): string {
  const parts = sources
    .filter((source) => source.blocks.length > 0)
    .map((source) => `### From ${source.file}\n\n${source.blocks.map((block) => demoteHeadings(block.trimEnd(), 2)).join("\n\n")}\n`);
  return parts.length === 0 ? "" : `## Compacted ${date}\n\n${parts.join("\n")}`;
}

const DATE_RE = /\d{4}-\d{2}-\d{2}/;
const TIME_RE = /(?:\b|T)(\d{2}:\d{2})\b/;

// "YYYY-MM-DD HH:MM"; an entry without a time sorts as 00:00 on its day.
function sortKey(title: string): string | undefined {
  const date = title.match(DATE_RE);
  if (!date) return undefined;
  const time = title.slice((date.index ?? 0) + date[0].length).match(TIME_RE);
  return `${date[0]} ${time ? time[1] : "00:00"}`;
}

export function compactSessionLog(text: string, repair = true): CompactResult {
  const { frontmatter, body } = splitFrontmatter(repair ? repairEncoding(text) : text);
  const head: Block[] = [];
  const moved: string[] = [];
  const entries: Array<{ block: Block; key?: string; index: number }> = [];
  let titleSeen = false;

  for (const block of splitBlocks(body)) {
    if (block.level === 2) {
      entries.push({ block, key: sortKey(block.title), index: entries.length });
    } else if (block.level === 0 || !titleSeen) {
      if (block.level === 1) titleSeen = true;
      head.push(block);
    } else {
      moved.push(block.text);
    }
  }

  const dated = entries
    .filter((item) => item.key !== undefined)
    .sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0) || a.index - b.index);
  const keep = new Set(dated.slice(-SESSION_LOG_KEEP));
  moved.push(...entries.filter((item) => item.key !== undefined && !keep.has(item)).map((item) => item.block.text));

  const undated = entries.filter((item) => item.key === undefined);
  const notes = undated.length > 0 ? [`Session Log.md: ${undated.length} undated entries kept`] : [];
  const kept = [...head, ...undated.map((item) => item.block), ...dated.filter((item) => keep.has(item)).map((item) => item.block)];
  return { kept: joinBlocks(frontmatter, kept), moved: dedupe(moved), folded: [], notes };
}

const OPEN_TASK_RE = /^[\s>]*(?:[-*+]|\d+[.)])\s+\[ \](\s|$)/;
const CHECKED_TASK_RE = /^[-*] \[[xX]\](\s|$)/;

function hasOpenTask(lines: ScannedLine[]): boolean {
  return lines.some((line) => !line.inFence && OPEN_TASK_RE.test(line.text));
}

function moveCheckedTasks(blocks: Block[]): { kept: Block[]; groups: string[] } {
  const scanned = new Map(blocks.map((block) => [block, scanLines(block.text)] as const));
  const tasks: Array<{ block: Block; start: number; end: number; heading: string }> = [];

  for (const block of blocks) {
    const lines = scanned.get(block)!;
    for (let index = 0; index < lines.length; index += 1) {
      if (lines[index].inFence || lines[index].text.includes("<!-- bc") || !CHECKED_TASK_RE.test(lines[index].text)) continue;
      // The task runs through its last indented line, across blank lines.
      let end = index + 1;
      for (let next = index + 1; next < lines.length; next += 1) {
        if (/^\s+\S/.test(lines[next].text)) end = next + 1;
        else if (lines[next].text.trim() !== "") break;
      }
      const task = lines.slice(index, end);
      const after = lines[end]?.text;
      // A flush-left plain line right after the task is a lazy continuation; moving the task would attach that note to the previous task.
      const lazy = after !== undefined && after.trim() !== "" && !/^\s/.test(after) && !/^(?:[-*+]|\d+[.)])\s/.test(after) && !/^#{1,6}\s/.test(after);
      // Moving part of a fence would leave an unclosed fence in both files.
      if (!lazy && !task.some((line) => line.inFence) && !hasOpenTask(task)) {
        tasks.push({ block, start: index, end, heading: block.level === 0 ? "Tasks" : block.title });
      }
      index = end - 1;
    }
  }

  const moving = tasks.slice(0, Math.max(0, tasks.length - TASKS_KEEP_CHECKED));
  if (moving.length === 0) return { kept: blocks, groups: [] };

  const groups = new Map<string, string[]>();
  const dropped = new Map<Block, Set<number>>();
  for (const task of moving) {
    const lines = scanned.get(task.block)!.slice(task.start, task.end).map((line) => line.text);
    groups.set(task.heading, [...(groups.get(task.heading) ?? []), ...lines]);
    const drop = dropped.get(task.block) ?? new Set<number>();
    for (let index = task.start; index < task.end; index += 1) drop.add(index);
    dropped.set(task.block, drop);
  }

  const kept = blocks.map((block) => {
    const drop = dropped.get(block);
    if (!drop) return block;
    const text = scanned.get(block)!.filter((_, index) => !drop.has(index))
      .map((line) => block.text.slice(line.offset, line.offset + line.length)).join("");
    return { ...block, text };
  });
  return { kept, groups: [...groups].map(([title, lines]) => `## ${title}\n\n${lines.join("\n")}\n`) };
}

export function compactTasks(text: string, repair = true): CompactResult {
  const { frontmatter, body } = splitFrontmatter(repair ? repairEncoding(text) : text);
  const blocks = splitBlocks(body);
  const finished = blocks.filter((block) => {
    if (block.level !== 2 || block.text.includes("<!-- bc")) return false;
    const lines = scanLines(block.text);
    return !hasOpenTask(lines) && lines.some(line => !line.inFence && CHECKED_TASK_RE.test(line.text));
  });
  const movedBlocks = new Set(finished.slice(0, Math.max(0, finished.length - TASKS_KEEP_FINISHED_BLOCKS)));
  const { kept, groups } = moveCheckedTasks(blocks.filter((block) => !movedBlocks.has(block)));
  const moved = [...blocks.filter((block) => movedBlocks.has(block)).map((block) => block.text), ...groups];
  return { kept: joinBlocks(frontmatter, kept), moved: dedupe(moved), folded: [], notes: [] };
}

export const COMPACT_FILES = ["Progress.md", "Session Log.md", "Tasks.md", "Decisions.md", "Open Questions.md"] as const;

export interface CompactionPlan {
  outputs: Map<string, string>;
  moved: Map<string, string[]>;
  // UTF-8 bytes of every moved block and folded line (a newline per folded line).
  movedBytes: number;
  run: string;
  folded: string[];
  repaired: string[];
  notes: string[];
}

function compactFile(name: string, text: string, repair: boolean): CompactResult {
  if (name === "Progress.md") return compactProgress(text, repair);
  if (name === "Session Log.md") return compactSessionLog(text, repair);
  if (name === "Tasks.md") return compactTasks(text, repair);
  return { kept: repair ? repairEncoding(text) : text, moved: [], folded: [], notes: [] };
}

// The CLI and health check use the same normalized text, retaining mixed line endings.
export function planCompaction(files: Map<string, string>, date: string, repair = false): CompactionPlan {
  const plan: CompactionPlan = { outputs: new Map(), moved: new Map(), movedBytes: 0, run: "", folded: [], repaired: [], notes: [] };
  const sources: ArchiveSource[] = [];
  for (const [name, text] of files) {
    if (hasUnclosedFence(text)) {
      plan.notes.push(`${name}: skipped because a code fence is unclosed.`);
      continue;
    }
    if (!repair && hasMojibake(text)) {
      plan.notes.push(name + ": possible encoding damage. Preview with --repair-encoding.");
    }
    const result = compactFile(name, text, repair);
    if (result.kept !== text) plan.outputs.set(name, result.kept);
    if (result.moved.length > 0) {
      plan.moved.set(name, result.moved.map((block) => block.split(/\r?\n/, 1)[0]));
      sources.push({ file: name, blocks: result.moved });
      for (const block of result.moved) plan.movedBytes += Buffer.byteLength(block);
    }
    if (result.folded.length > 0) {
      plan.folded = result.folded;
      for (const line of result.folded) plan.movedBytes += Buffer.byteLength(line) + 1;
    }
    if (repair && hasMojibake(text)) plan.repaired.push(name);
    plan.notes.push(...result.notes);
  }
  plan.run = renderArchiveRun(date, sources);
  return plan;
}

export function insertArchiveRun(archive: string, run: string): string {
  if (!run) return archive;
  if (hasUnclosedFence(archive)) throw new Error("Close the unclosed code fence in Archive.md before archiving.");
  const start = sectionMatches(archive).find((match) => match.title === "Archived Done Items")?.start ?? archive.length;
  const before = archive.slice(0, start);
  const after = archive.slice(start);
  const eol = lineEnding(archive);
  const gap = !before || /\n\r?\n$/.test(before) ? "" : before.endsWith("\n") ? eol : eol + eol;
  return before + gap + run.replace(/\r?\n/g, eol) + (after ? eol + after : "");
}

// The run goes before `## Archived Done Items` so that heading stays last and
// every later append (here and in the MCP fold) lands under it.
export function applyArchive(archive: string, plan: Pick<CompactionPlan, "run" | "folded">): string {
  return appendToArchive(insertArchiveRun(archive, plan.run), plan.folded);
}

export interface SourceFile {
  raw: string;
  text: string;
  eol: string;
}

export async function readProgressFiles(progressDir: string): Promise<Map<string, SourceFile>> {
  const files = new Map<string, SourceFile>();
  for (const name of COMPACT_FILES) {
    let raw: string;
    try {
      raw = await readUtf8(path.join(progressDir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    // A global CRLF conversion would rewrite unrelated lines in mixed files.
    const crlf = raw.includes("\r\n") && !/(?<!\r)\n/.test(raw);
    files.set(name, { raw, text: crlf ? raw.replace(/\r\n/g, "\n") : raw, eol: crlf ? "\r\n" : "\n" });
  }
  return files;
}
