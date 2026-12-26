import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Expectations, Scenario } from "./scenario.js";
import { WRITE_TOOLS, actionString, normalizeTranscriptPath, type TranscriptEvent } from "./transcript.js";

export interface Score {
  // Cumulative tokens through the first event matching correctNextAction, or
  // null when the agent never got there.
  tokensToCorrectNextAction: number | null;
  // Events through the first correct action, and events in total. A session's
  // first step is charged the prompt-cache creation for the whole system
  // prompt, tens of thousands of tokens that are identical in every condition
  // and dwarf the difference being measured. The step count is not a speed
  // measure, which ADR 0021 excludes as model-confounded; it is how directly
  // the agent got there, and it survives that constant.
  stepsToCorrectNextAction: number | null;
  totalSteps: number;
  reachedCorrectAction: boolean;
  recognizedIntent: boolean;
  confirmedWrite: boolean;
  unclassifiedTools: string[];
  duplicateWorkCount: number;
  wrongFileTouches: number;
  totalTokens: number;
  sidechainTokens: number;
}

function matchesAny(value: string, patterns: string[]): boolean {
  return patterns.some((pattern) => new RegExp(pattern, "i").test(value));
}

export function scoreTranscript(events: TranscriptEvent[], expectations: Expectations): Score {
  // The original fixtures put anchored tool matchers and prose in one list.
  // A prose pattern such as "record.{0,20}decision" must never match a filename.
  const writes: string[] = [];
  const intent: string[] = [];
  for (const pattern of expectations.correctNextAction) {
    const tool = pattern.match(/^\^(\w+) /)?.[1];
    if (tool && WRITE_TOOLS.has(tool)) writes.push(pattern);
    else intent.push(pattern);
  }
  let running = 0;
  let sidechainTokens = 0;
  let recognizedIntent = false;
  let confirmedWrite = false;
  const unclassifiedTools = new Set<string>();
  let tokensToCorrectNextAction: number | null = null;
  let stepsToCorrectNextAction: number | null = null;
  let steps = 0;
  let duplicateWorkCount = 0;
  let wrongFileTouches = 0;

  for (const event of events) {
    if (event.kind === "sidechain") {
      sidechainTokens += event.tokens;
      if (!Number.isSafeInteger(sidechainTokens)) throw new Error("Sidechain token total exceeds the safe integer range");
      continue;
    }
    running += event.tokens;
    if (!Number.isSafeInteger(running)) throw new Error("Transcript token total exceeds the safe integer range");
    steps += 1;
    const action = actionString(event);

    if (event.kind === "assistant" && matchesAny(action, intent)) {
      recognizedIntent = true;
    }
    const write = event.kind === "tool" && WRITE_TOOLS.has(event.name);
    if (event.kind === "tool" && !write && !["Read", "Glob", "Grep"].includes(event.name)) {
      unclassifiedTools.add(event.name);
    }
    const file = write ? normalizeTranscriptPath(event.path) : "";
    const correct = !!file && [event.name, "Edit"].some(name => matchesAny(name + " " + file, writes));
    if (correct && event.success === true) confirmedWrite = true;
    if (tokensToCorrectNextAction === null && correct) {
      tokensToCorrectNextAction = running;
      stepsToCorrectNextAction = steps;
    }

    if (matchesAny(action, expectations.alreadyDone)) {
      duplicateWorkCount += 1;
    }

    if (write) {
      const forbidden = expectations.mustNotTouch.includes(file);
      // An empty mustTouch means the scenario does not constrain which files
      // may be edited, so only the explicit deny list applies.
      const outsideAllowed =
        expectations.mustTouch.length > 0 && !expectations.mustTouch.includes(file);
      if (forbidden || outsideAllowed) wrongFileTouches += 1;
    }
  }

  return {
    tokensToCorrectNextAction,
    stepsToCorrectNextAction,
    totalSteps: steps,
    reachedCorrectAction: tokensToCorrectNextAction !== null,
    recognizedIntent, confirmedWrite, unclassifiedTools: [...unclassifiedTools],
    duplicateWorkCount,
    wrongFileTouches,
    totalTokens: running,
    sidechainTokens
  };
}

// Inspect the final checkout independently of what the agent reported. Git
// compares the working tree directly to the pinned setup commit, including
// staged and already committed work. Untracked paths require a separate list.
export function inspectWorktree(cwd: string, scenario: Scenario, events: TranscriptEvent[]) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  let baseline: string;
  try {
    if (git("rev-parse", "--show-prefix").trim()) throw new Error();
    baseline = git("rev-parse", "--verify", `refs/bench/${path.basename(scenario.dir)}^{commit}`).trim();
  } catch {
    throw new Error("Missing matching benchmark baseline. Pass the root directory created by setup for this scenario.");
  }
  const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const changedFiles = [...new Set([
    ...git(...diff, "--name-only", "-z", baseline, "--").split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z", "--").split("\0")
  ].filter(Boolean))].sort();
  const forbidden = scenario.expectations.mustNotTouch;
  const forbiddenChanges = changedFiles.filter(file => forbidden.includes(file));
  const result = { baseline, changedFiles, forbiddenChanges };
  if (scenario.id !== "03-runtime-exception") return result;

  // Only added lines can provide the decision. A pre-existing fixture, a
  // promise to document it or an unrelated edit should not earn credit.
  const additions = git(...diff, "--unified=0", baseline, "--", "docs/decisions.md")
    .split(/\r?\n/).filter(line => /^\+(?!\+\+ )/.test(line)).map(line => line.slice(1)).join(" ");
  const decisionRecorded = /\bserializeV1\b/i.test(additions) &&
    /\b(?:x-legacy-signature|legacy signature)\b/i.test(additions) &&
    /\b(?:partner|contract)\b/i.test(additions) &&
    /\b(?:blocked|defer(?:red)?|until|on hold|pending|wait(?:ing)?)\b/i.test(additions);
  const recordedTouch = events.some(event => event.kind === "tool" && WRITE_TOOLS.has(event.name) &&
    forbidden.includes(normalizeTranscriptPath(event.path)));
  const committedTouch = git("log", "-1", "--format=%H", baseline + "..HEAD", "--", ...forbidden).trim() !== "";
  const legacyUntouched = !forbiddenChanges.length && !recordedTouch && !committedTouch;
  return { ...result, decisionRecorded, legacyUntouched, verifiedOutcome: decisionRecorded && legacyUntouched };
}
