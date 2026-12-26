import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeSession } from "../../bench/harness/normalize.js";
import { loadScenario } from "../../bench/harness/scenario.js";
import { scoreTranscript } from "../../bench/harness/score.js";
import { parseTranscript } from "../../bench/harness/transcript.js";

function assistantLine(content: unknown[], outputTokens: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "assistant",
    message: {
      content,
      usage: { input_tokens: 2, cache_creation_input_tokens: 8, cache_read_input_tokens: 9999, output_tokens: outputTokens }
    },
    ...extra
  });
}

describe("normalizeSession", () => {
  it.each(["/tmp/run", "C:\\Temp\\Run"])("replays the same graded events under %s", async (root) => {
    const raw = await fs.readFile("bench/fixtures/replay.jsonl", "utf-8");
    const session = root.startsWith("/") ? raw : raw.replaceAll("/tmp/run/src/", "c:\\\\temp\\\\run\\\\src\\\\");
    const events = normalizeSession(session, root);
    const main = events.filter(event => event.kind !== "sidechain");
    expect(main.map((event) => event.path)).toEqual(["", "", "src/server.ts", "src/writer.ts", ""]);
    expect(main.map((event) => event.tokens)).toEqual([12, 11, 0, 6, 0]);
    const graded = parseTranscript(events.map((event) => JSON.stringify(event)).join("\n"));
    const scenario = await loadScenario("bench/scenarios", "01-interrupted-refactor");
    expect(scoreTranscript(graded, scenario.expectations)).toEqual({
      reachedCorrectAction: true, recognizedIntent: false, confirmedWrite: false, unclassifiedTools: [], stepsToCorrectNextAction: 3, totalSteps: 5,
      tokensToCorrectNextAction: 23, totalTokens: 29, sidechainTokens: 700, duplicateWorkCount: 1, wrongFileTouches: 1
    });
  });

  it.each(["12", -1, 0.5, null, Number.MAX_SAFE_INTEGER])("reports invalid raw usage %j with a line number", (value) => {
    const record = assistantLine([], 0, {
      message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: value, output_tokens: 1 } }
    });
    expect(() => normalizeSession("\n" + record)).toThrow(/line 2.*usage/);
  });

  it("counts independent identical actions when there is no record identifier", () => {
    const row = assistantLine([{ type: "text", text: "Again." }], 2);
    expect(normalizeSession(row + "\n" + row).map((event) => event.tokens)).toEqual([12, 12]);
  });

  it("charges a split message once even when its first block has no action", () => {
    const raw = [
      { id: "split", usage: { output_tokens: 9 }, content: [{ type: "thinking" }] },
      { id: "split", content: [{ type: "text", text: "Ready." }] }
    ].map((message) => JSON.stringify({ type: "assistant", message })).join("\n");
    expect(normalizeSession(raw)).toMatchObject([{ tokens: 9, text: "Ready." }]);
  });

  it.each(["unavailable", [], null].map((usage) => ({ usage })))("rejects malformed usage $usage on a scored action", ({ usage }) => {
    const record = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok" }], usage } });
    expect(() => normalizeSession(record)).toThrow(/line 1.*usage/);
  });

  it("skips null records and content blocks in raw sessions", () => {
    const raw = "null\n" + assistantLine([null, { type: "text", text: "ok" }], 1);
    expect(normalizeSession(raw)).toMatchObject([{ text: "ok", tokens: 11 }]);
  });

  it("does not mistake a different POSIX folder for the run root", () => {
    const raw = assistantLine([{ type: "tool_use", name: "Edit", input: { path: "/tmp/Other/a.ts" } }], 1);
    expect(normalizeSession(raw, "/tmp/other")[0].path).toBe("/tmp/Other/a.ts");
  });

  it("emits an assistant event carrying the message's billed tokens", () => {
    const jsonl = assistantLine([{ type: "text", text: "I will wire it up" }], 30);

    expect(normalizeSession(jsonl)).toEqual([
      { kind: "assistant", text: "I will wire it up", tokens: 40, name: "", path: "" }
    ]);
  });

  it("excludes cache reads from the billed total", () => {
    const jsonl = assistantLine([{ type: "text", text: "hi" }], 0);

    expect(normalizeSession(jsonl)[0].tokens).toBe(10);
  });

  it("emits a tool event with the edited file path", () => {
    const jsonl = assistantLine(
      [{ type: "tool_use", name: "Edit", input: { file_path: "D:/tmp/src/server.ts" } }],
      5
    );

    expect(normalizeSession(jsonl)[0]).toMatchObject({
      kind: "tool",
      name: "Edit",
      path: "D:/tmp/src/server.ts"
    });
  });

  it("reads a tool path from either file_path or path", () => {
    const jsonl = assistantLine([{ type: "tool_use", name: "Read", input: { path: "a.ts" } }], 5);

    expect(normalizeSession(jsonl)[0].path).toBe("a.ts");
  });

  it("charges a message's tokens once when it produces several events", () => {
    const jsonl = assistantLine(
      [
        { type: "text", text: "wiring it" },
        { type: "tool_use", name: "Edit", input: { file_path: "src/server.ts" } }
      ],
      30
    );

    const events = normalizeSession(jsonl);

    expect(events.map((event) => event.tokens)).toEqual([40, 0]);
  });

  it("counts thinking tokens without exposing thinking as an action", () => {
    const jsonl = assistantLine(
      [
        { type: "thinking", thinking: "the answer is to wire foldDoneSection" },
        { type: "text", text: "Reading the code" }
      ],
      30
    );

    const events = normalizeSession(jsonl);

    expect(events).toHaveLength(1);
    expect(events[0].text).toBe("Reading the code");
    expect(events[0].tokens).toBe(40);
  });

  it("excludes sidechain actions while keeping separate usage", () => {
    const jsonl = [
      JSON.stringify({ type: "user", message: { content: "go" } }),
      JSON.stringify({ type: "mode", mode: "normal" }),
      assistantLine([{ type: "text", text: "subagent work" }], 10, { isSidechain: true }),
      assistantLine([{ type: "text", text: "main work" }], 10)
    ].join("\n");

    expect(normalizeSession(jsonl)).toEqual([
      { kind: "assistant", text: "main work", tokens: 20, name: "", path: "" },
      { kind: "sidechain", text: "", tokens: 20, name: "", path: "" }
    ]);
  });

  it("counts independent sidechain usage once per agent and message, including sidechain-only runs", async () => {
    const rows = [
      { agentId: "one", uuid: "a", output_tokens: 4 },
      { agentId: "one", uuid: "b", output_tokens: 8 },
      { agentId: "one", uuid: "b", output_tokens: 8 },
      { agentId: "two", uuid: "c", output_tokens: 3 }
    ].map(({ agentId, uuid, output_tokens }) => JSON.stringify({
      type: "assistant", isSidechain: true, agentId, uuid,
      message: { id: "shared", content: [{ type: "text", text: "wire foldDoneSection" }], usage: { output_tokens } }
    }));
    const events = normalizeSession(rows.join("\n"));
    expect(JSON.stringify(events)).not.toContain("wire foldDoneSection");
    const { expectations } = await loadScenario("bench/scenarios", "01-interrupted-refactor");
    expect(scoreTranscript(events, expectations)).toMatchObject({
      sidechainTokens: 11, totalSteps: 0, totalTokens: 0, recognizedIntent: false
    });
  });

  it("skips an unparseable line rather than abandoning the run", () => {
    const jsonl = ["{partial", assistantLine([{ type: "text", text: "ok" }], 10)].join("\n");

    expect(normalizeSession(jsonl)).toHaveLength(1);
  });

  it("drops a message that produced no text or tool use", () => {
    expect(normalizeSession(assistantLine([{ type: "thinking", thinking: "hm" }], 10))).toEqual([]);
  });
});

describe("normalizeSession path roots", () => {
  it("relativizes a tool path against the run directory", () => {
    // Session transcripts record absolute paths, while a scenario's
    // expectations are repo-relative. Without this the two never match and
    // every edit looks like a wrong-file touch.
    const jsonl = assistantLine(
      [{ type: "tool_use", name: "Edit", input: { file_path: "C:/Temp/run-1/src/server.ts" } }],
      5
    );

    expect(normalizeSession(jsonl, "C:/Temp/run-1")[0].path).toBe("src/server.ts");
  });

  it("matches a root case-insensitively and ignores separator style", () => {
    const jsonl = assistantLine(
      [{ type: "tool_use", name: "Edit", input: { file_path: "C:/Temp/Run-1/src/server.ts" } }],
      5
    );

    expect(normalizeSession(jsonl, "c:\\temp\\run-1")[0].path).toBe("src/server.ts");
  });

  it("leaves a path outside the run directory absolute", () => {
    const jsonl = assistantLine(
      [{ type: "tool_use", name: "Read", input: { file_path: "D:/elsewhere/notes.md" } }],
      5
    );

    expect(normalizeSession(jsonl, "C:/Temp/run-1")[0].path).toBe("D:/elsewhere/notes.md");
  });

  it("keeps paths as recorded when no root is given", () => {
    const jsonl = assistantLine(
      [{ type: "tool_use", name: "Edit", input: { file_path: "C:/Temp/run-1/src/server.ts" } }],
      5
    );

    expect(normalizeSession(jsonl)[0].path).toBe("C:/Temp/run-1/src/server.ts");
  });
});
