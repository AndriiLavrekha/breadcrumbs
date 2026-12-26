import { normalizeTranscriptPath, type TranscriptEvent } from "./transcript.js";

// Billed tokens for one assistant step: what the step actually cost to produce.
// Cache reads are excluded. They are dominated by the unchanged system prompt
// being re-read every turn, which says nothing about how well the agent
// resumed, and counting them would make a long session look expensive no
// matter how directly it reached the answer.
function billedTokens(usage: Record<string, unknown> | undefined, line: number): number {
  if (usage === undefined) return 0;
  const invalid = () => new Error(`session line ${line} has invalid usage`);
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) throw invalid();
  let total = 0;
  for (const key of ["input_tokens", "cache_creation_input_tokens", "output_tokens"]) {
    const count = usage[key];
    if (count === undefined) continue;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) throw invalid();
    total += count;
  }
  if (!Number.isSafeInteger(total)) throw invalid();
  return total;
}

// Session transcripts record absolute paths; a scenario's expectations are
// written relative to the repository root, because that is the only form that
// survives being run in a fresh temp directory. Without relativizing, no
// mustTouch entry can ever match and every edit is scored as a wrong touch.
function relativize(filePath: string, root: string): string {
  if (!root) return filePath;
  const prefix = normalizeTranscriptPath(root) + "/";
  // Windows paths differ in case between what the shell reports and what the
  // tool recorded, so compare case-insensitively but return the recorded form.
  const windows = /^[a-z]:\//i.test(prefix) || prefix.startsWith("//");
  const inside = windows ? filePath.toLowerCase().startsWith(prefix.toLowerCase()) : filePath.startsWith(prefix);
  return inside ? filePath.slice(prefix.length) : filePath;
}

function toolPath(input: Record<string, unknown> | undefined, root: string): string {
  if (!input) return "";
  const value = input.file_path ?? input.path ?? input.notebook_path;
  return typeof value === "string" ? relativize(normalizeTranscriptPath(value), root) : "";
}

// Converts a Claude Code session transcript into the harness's normalized
// event stream. Nothing else produces that stream, so without this the scorer
// can only be fed a hand-written file, and a hand-written file cannot carry
// real token counts.
//
// Thinking blocks are counted but never emitted: their tokens are part of what
// the step cost, while their content is not an action the agent took and must
// not satisfy a correctNextAction matcher.
//
// Subagents contribute only an aggregate usage record. Their actions cannot
// satisfy the main agent's matchers or confirm its pending tool calls.
export function normalizeSession(jsonl: string, runRoot = ""): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  const seen = new Set<string>();
  const pending = new Map<string, TranscriptEvent>();
  const messages = new Map<string, { first?: TranscriptEvent; tokens: number }>();
  const sidechains = new Map<string, number>();

  for (const [index, line] of jsonl.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    let record: Record<string, unknown>;
    try {
      record = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // A session file is an append-only log that can end mid-write, and
      // unrelated record types come and go across versions. Skipping a line we
      // cannot read is right here, unlike in parseTranscript, where the input
      // is the graded artifact itself.
      continue;
    }

    if (record?.type === "user") {
      if (record.isSidechain === true) continue;
      const blocks = (record.message as { content?: unknown })?.content;
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
          const event = pending.get(block.tool_use_id);
          if (event) event.success = block.is_error === false || block.is_error === undefined;
          pending.delete(block.tool_use_id);
        }
      }
      continue;
    }
    if (record?.type !== "assistant") continue;

    const sidechain = record.isSidechain === true;
    const agent = sidechain ? String(record.agentId ?? "") : null;
    if (typeof record.uuid === "string" && record.uuid) {
      const key = JSON.stringify([agent, record.uuid]);
      if (seen.has(key)) continue;
      seen.add(key);
    }

    const message = record.message as { id?: unknown; content?: unknown; usage?: Record<string, unknown> } | undefined;
    const id = typeof message?.id === "string" ? message.id : "";
    if (sidechain) {
      const key = JSON.stringify([agent, id || index]);
      sidechains.set(key, Math.max(sidechains.get(key) ?? 0, billedTokens(message?.usage, index + 1)));
      continue;
    }
    const content = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : [];

    const start = events.length;
    for (const block of content) {
      if (!block) continue;
      if (block.type === "text" && typeof block.text === "string") {
        events.push({ kind: "assistant", text: block.text, tokens: 0, name: "", path: "" });
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        events.push({
          kind: "tool",
          text: "",
          tokens: 0,
          name: block.name,
          path: toolPath(block.input as Record<string, unknown> | undefined, runRoot)
        });
        if (typeof block.id === "string" && block.id) pending.set(block.id, events.at(-1)!);
      }
    }

    // Distinct records may carry separate blocks of one message with cumulative usage.
    const previous = messages.get(id);
    const first = previous?.first ?? events[start];
    const tokens = Math.max(previous?.tokens ?? 0, billedTokens(message?.usage, index + 1));
    if (id) messages.set(id, { first, tokens });
    if (first) first.tokens = tokens;
  }

  const tokens = [...sidechains.values()].reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(tokens)) throw new Error("Sidechain token total exceeds the safe integer range");
  if (tokens) events.push({ kind: "sidechain", tokens, text: "", name: "", path: "" });
  return events;
}
