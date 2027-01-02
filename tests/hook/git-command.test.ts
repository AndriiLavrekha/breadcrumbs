import { describe, expect, it } from "vitest";
import { analyzeGitCommand } from "../../src/hook/git-command.js";

describe("Git working directories", () => {
  it("preserves native Windows separators in quoted chained -C paths", () => {
    const root = "C:\\Work Tree\\api";
    const nested = "Packages\\UI Kit";
    const command = `git -C "${root}" -C "${nested}" commit -am "ship; ready"`;
    expect(analyzeGitCommand(command).commits).toEqual([
      expect.objectContaining({ directories: [root, nested], stagesTracked: true })
    ]);
  });

  it("honors shell escapes without exposing quoted separators as extra commands", () => {
    const command = 'git -C "a\\$b\\\\c" commit -m "fix \\"x; git add .\\"" && git -C \'d\\e\' commit -am ok';
    const { commits, adds } = analyzeGitCommand(command);
    expect(commits.map(commit => commit.directories)).toEqual([["a$b\\c"], ["d\\e"]]);
    expect(adds).toEqual([]);
  });

  it("preserves unquoted Windows backslashes and matches git.exe case-insensitively", () => {
    const { commits } = analyzeGitCommand("C:\\Tools\\GIT.EXE -C C:\\Work\\repo commit -am ok");
    expect(commits).toEqual([
      expect.objectContaining({ directories: ["C:\\Work\\repo"], stagesTracked: true })
    ]);
  });
});
