import { describe, expect, it } from "vitest";
import { parseFrontmatter, parseProjectSummary, renderLastRuntime, scanLines, splitFrontmatter } from "../../src/mcp/markdown.js";
import { replaceFrontmatterValue, replaceSection } from "../../src/mcp/writer.js";

describe("Markdown round trips", () => {
  for (const eol of ["\n", "\r\n"]) {
    const other = eol === "\n" ? "\r\n" : "\n";
    for (const fence of ["````", "~~~~"]) {
      it(`keeps neighboring bytes with ${fence} and a ${JSON.stringify(eol)} header`, () => {
        const header = ["---", "status: active", " status : blocked", "project: 東京 🦉", "---", ""].join(eol);
        const sample = ["## Done", "", fence + "md", "## Next Action", fence.slice(1), fence, ""].join(other);
        const tail = ["# Weitere Schritte", "", "- [ ] café", "  1. [ ] ніч", ""].join(other);
        const file = header + sample + "## Next Action" + eol + "old" + eol + tail;
        const changed = replaceSection(replaceFrontmatterValue(file, "status", "done"), "Next Action", "Überprüfen");
        expect(changed.startsWith(header.replace(" status : blocked", "status: done") + sample)).toBe(true);
        expect(changed.endsWith(tail)).toBe(true);
        expect(parseProjectSummary(changed)).toMatchObject({ status: "done", project: "東京 🦉", nextAction: "Überprüfen" });
        expect(replaceSection(changed, "Next Action", "Überprüfen")).toBe(changed);
      });
    }
  }
});

describe("parseProjectSummary", () => {
  it("returns a compact project summary", () => {
    const markdown = `---
project: MCP Fixture
progress_schema_version: 1
status: active
path: C:/repo
agent_last_used: codex
updated: 2026-06-26
last_milestone: parser test
deployed: false
deployment_url:
sensitivity: normal
commit_progress: true
---

# MCP Fixture

## Resume Snapshot

Compact summary.

## Next Action

Continue.

## Blockers

None.
`;

    const summary = parseProjectSummary(markdown, "C:/repo/project-progress/Progress.md");

    expect(summary).toMatchObject({
      progressPath: "C:/repo/project-progress/Progress.md",
      project: "MCP Fixture",
      status: "active",
      path: "C:/repo",
      updated: "2026-06-26",
      lastMilestone: "parser test",
      deployed: false,
      deploymentUrl: "",
      sensitivity: "normal",
      commitProgress: true,
      resumeSnapshot: "Compact summary.",
      nextAction: "Continue.",
      blockers: "None."
    });
  });

  it("ignores heading-like text inside fenced code blocks", () => {
    const markdown = `---
project: Fence Fixture
status: blocked
path: C:/repo
updated: 2026-06-26
last_milestone: fence test
deployed: true
deployment_url: https://example.com
sensitivity: private
commit_progress: false
---

# Fence Fixture

## Resume Snapshot

\`\`\`md
## Not A Real Section
\`\`\`

Actual summary.

## Next Action

Ship it.

## Blockers

Waiting.
`;

    const summary = parseProjectSummary(markdown);

    expect(summary.resumeSnapshot).toContain("## Not A Real Section");
    expect(summary.resumeSnapshot).toContain("Actual summary.");
    expect(summary.nextAction).toBe("Ship it.");
    expect(summary.deployed).toBe(true);
    expect(summary.commitProgress).toBe(false);
  });
});

describe("parseProjectSummary path reconciliation", () => {
  const STALE = [
    "---",
    "project: Demo",
    "path: C:/old/location",
    "---",
    "",
    "## Next Action",
    "",
    "Continue.",
    ""
  ].join("\n");

  it("derives path from progressPath rather than trusting stale frontmatter", () => {
    const summary = parseProjectSummary(STALE, "D:/depot/repo/project-progress/Progress.md");

    expect(summary.path).toBe("D:/depot/repo");
  });

  it("normalizes separators in the derived path", () => {
    const summary = parseProjectSummary(
      STALE,
      "D:\\depot\\repo\\project-progress\\Progress.md"
    );

    expect(summary.path).toBe("D:/depot/repo");
  });

  it("falls back to the frontmatter path when no progressPath is known", () => {
    expect(parseProjectSummary(STALE).path).toBe("C:/old/location");
  });

  it.each([
    ["/work/demo/Progress.md", "/work/demo"],
    ["/project-progress/Progress.md", "/"],
    ["D:/project-progress/Progress.md", "D:/"]
  ])("derives the project directory for %s", (file, expected) => {
    expect(parseProjectSummary(STALE, file).path).toBe(expected);
  });
});

describe("renderLastRuntime", () => {
  it("renders the full line in field order", () => {
    expect(
      renderLastRuntime({
        provider_last_used: "grok",
        agent_last_used: "grok",
        model_last_used: "grok-4.7",
        effort_last_used: "high",
        updated: "2026-10-06"
      })
    ).toBe("Last runtime: provider grok · agent grok · model grok-4.7 · effort high · updated 2026-10-06");
  });

  it("omits unknown parts and stays quiet when none of the three new fields is known", () => {
    expect(
      renderLastRuntime({
        provider_last_used: "UNKNOWN",
        agent_last_used: "grok",
        model_last_used: "grok-4.7",
        effort_last_used: "   ",
        updated: "2026-10-06"
      })
    ).toBe("Last runtime: agent grok · model grok-4.7 · updated 2026-10-06");
    expect(renderLastRuntime({ agent_last_used: "claude", updated: "2026-08-20" })).toBe("");
    expect(
      renderLastRuntime({
        provider_last_used: "unknown",
        model_last_used: "Unknown",
        effort_last_used: ""
      })
    ).toBe("");
  });

  it("treats quoted unknown as unknown and displays booleans and integers", () => {
    const quoted = parseFrontmatter('---\nprovider_last_used: "unknown"\nmodel_last_used: grok-4\n---\n');
    expect(renderLastRuntime(quoted)).toBe("Last runtime: model grok-4");
    const single = parseFrontmatter("---\nprovider_last_used: 'unknown'\neffort_last_used: high\n---\n");
    expect(renderLastRuntime(single)).toBe("Last runtime: effort high");
    const scalars = parseFrontmatter("---\nprovider_last_used: false\nmodel_last_used: 0\n---\n");
    expect(renderLastRuntime(scalars)).toBe("Last runtime: provider false · model 0");
    const ten = parseFrontmatter("---\nprovider_last_used: 10\n---\n");
    expect(renderLastRuntime(ten)).toBe("Last runtime: provider 10");
  });

  it("cuts a displayed value to 79 characters plus an ellipsis", () => {
    const model = "m".repeat(81);
    expect(renderLastRuntime({ model_last_used: model })).toBe(`Last runtime: model ${"m".repeat(79)}…`);
  });

  it("sets lastRuntime on the project summary", () => {
    const markdown = `---
project: MCP Fixture
progress_schema_version: 1
status: active
path: C:/repo
agent_last_used: codex
provider_last_used: grok
model_last_used: grok-4.7
updated: 2026-06-26
last_milestone: parser test
deployed: false
deployment_url:
sensitivity: normal
commit_progress: true
---

# MCP Fixture

## Resume Snapshot

Compact summary.

## Next Action

Continue.

## Blockers

None.
`;
    const summary = parseProjectSummary(markdown, "C:/repo/project-progress/Progress.md");
    expect(summary.lastRuntime).toBe(
      "Last runtime: provider grok · agent codex · model grok-4.7 · updated 2026-06-26"
    );
    expect(parseProjectSummary("---\nproject: Quiet\nstatus: active\n---\n", "C:/repo/project-progress/Progress.md").lastRuntime).toBe("");
  });
});

describe("scanLines", () => {
  it("marks fence lines and fenced content, and keeps offsets", () => {
    const markdown = "a\n```\n## not\n```\n## yes\n";
    const lines = scanLines(markdown);
    expect(lines.map((line) => [line.text, line.inFence])).toEqual([
      ["a", false],
      ["```", true],
      ["## not", true],
      ["```", true],
      ["## yes", false]
    ]);
    expect(markdown.slice(lines[4].offset, lines[4].offset + lines[4].length)).toBe("## yes\n");
  });

  it("keeps CRLF in offsets and lengths but not in text", () => {
    const markdown = "a\r\n## b\r\n";
    const lines = scanLines(markdown);
    expect(lines.map((line) => [line.text, line.offset, line.length])).toEqual([
      ["a", 0, 3],
      ["## b", 3, 6]
    ]);
    expect(markdown.slice(lines[1].offset, lines[1].offset + lines[1].length)).toBe("## b\r\n");
  });

  it("treats every line after a never-closed fence as fenced", () => {
    const lines = scanLines("a\n```\n## x\n- [ ] y\n");
    expect(lines.map((line) => line.inFence)).toEqual([false, true, true, true]);
  });
});

describe("splitFrontmatter", () => {
  it("splits a leading frontmatter block from the body", () => {
    expect(splitFrontmatter("---\na: 1\n---\n\n# T\n")).toEqual({ frontmatter: "---\na: 1\n---\n", body: "\n# T\n" });
  });

  it("accepts an empty frontmatter block", () => {
    expect(splitFrontmatter("---\n---\nbody")).toEqual({ frontmatter: "---\n---\n", body: "body" });
  });

  it("returns the whole text as body when there is no frontmatter", () => {
    expect(splitFrontmatter("# T\n")).toEqual({ frontmatter: "", body: "# T\n" });
  });
});
