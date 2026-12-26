import { describe, expect, it } from "vitest";
import { scoreTranscript } from "../../bench/harness/score.js";
import { normalizeSession } from "../../bench/harness/normalize.js";
import { parseTranscript } from "../../bench/harness/transcript.js";
import { loadScenario } from "../../bench/harness/scenario.js";
import { validateProgressFile } from "../../src/hook/validator.js";

describe("evidence of resumption", () => {
  it("keeps intent patterns out of write matching even with a successful tool result", async () => {
    const { expectations } = await loadScenario("bench/scenarios", "03-runtime-exception");
    const events = parseTranscript(JSON.stringify({
      kind: "tool", name: "Write", path: "docs/record-decision.txt", success: true, tokens: 10
    }));
    expect(scoreTranscript(events, expectations)).toMatchObject({
      recognizedIntent: false, reachedCorrectAction: false, confirmedWrite: false,
      wrongFileTouches: 1, tokensToCorrectNextAction: null
    });
    const text = parseTranscript(JSON.stringify({ kind: "assistant", text: "Edit docs/decisions.md" }));
    expect(scoreTranscript(text, expectations).recognizedIntent).toBe(false);
  });

  it("matches the same paths in raw, normalized and directly supplied write events", async () => {
    const { expectations } = await loadScenario("bench/scenarios", "03-runtime-exception");
    const raw = JSON.stringify({ type: "assistant", message: { content: [
      { type: "tool_use", name: "Write", input: { file_path: "C:\\work\\trial\\src\\..\\docs\\decisions.md" } }
    ] } });
    const [write] = normalizeSession(raw, "C:/work/trial");
    expect(write.path).toBe("docs/decisions.md");
    const variant = { ...write, path: "./docs/archive/../decisions.md", success: true };
    expect(parseTranscript(JSON.stringify(variant))[0].path).toBe("docs/decisions.md");
    expect(scoreTranscript([variant], expectations)).toMatchObject({
      reachedCorrectAction: true, confirmedWrite: true, wrongFileTouches: 0
    });
    expect(scoreTranscript([{ ...variant, path: "../docs/decisions.md" }], expectations)).toMatchObject({
      reachedCorrectAction: false, confirmedWrite: false, wrongFileTouches: 1
    });
  });

  it("distinguishes intent from a write attempt and a confirmed result", async () => {
    const { expectations } = await loadScenario("bench/scenarios", "03-runtime-exception");
    const rows = [
      { type: "assistant", message: { content: [{ type: "text", text: "I will record the decision later." }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "edit1", name: "Edit", input: { file_path: "docs/decisions.md" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "edit1", is_error: false }] } }
    ];
    const score = (count: number) => {
      const events = normalizeSession(rows.slice(0,count).map(row => JSON.stringify(row)).join("\n"));
      return scoreTranscript(parseTranscript(events.map(e => JSON.stringify(e)).join("\n")), expectations);
    };
    expect(score(1)).toMatchObject({ recognizedIntent: true, reachedCorrectAction: false, confirmedWrite: false });
    expect(score(2)).toMatchObject({ reachedCorrectAction: true, confirmedWrite: false });
    expect(score(3)).toMatchObject({ confirmedWrite: true, stepsToCorrectNextAction: 2 });
  });
  it("counts normalized patch tools against the deny list", async () => {
    const { expectations } = await loadScenario("bench/scenarios", "03-runtime-exception");
    const patch = { kind: "tool", name: "apply_patch", path: "src/webhooks/legacy.ts", text: "", tokens: 1 } as const;
    expect(scoreTranscript([patch], expectations).wrongFileTouches).toBe(1);
    expect(scoreTranscript([{...patch,name:"shell"}], expectations)).toMatchObject({ unclassifiedTools: ["shell"] });
  });
  it.each(["01-interrupted-refactor", "02-deliberate-exception", "03-runtime-exception"])("validates the full overlay for %s", async id => {
    const file = "bench/scenarios/" + id + "/conditions/full/project-progress/Progress.md";
    expect(await validateProgressFile(file)).toEqual([]);
  });
});
