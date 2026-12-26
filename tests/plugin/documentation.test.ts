import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { helpText, parseArgs } from "../../src/cli.js";
import { parseWorkflow } from "../../src/workflow-cli.js";
import { toolDefinitions } from "../../src/mcp/server.js";

const readme = readFileSync("README.md", "utf8");
const manual = readFileSync("MANUAL_TESTING.md", "utf8");
const providerRows = manual.split(/\r?\n/).filter((line) => line.startsWith("| "));

describe("release documentation", () => {
  it("keeps repository-only links out of the shipped guides", () => {
    for (const file of ["README.md", "MANUAL_TESTING.md", "TESTING.md", "RELEASE_CHECKLIST.md"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\]\((AGENTS\.md|tests\/|docs\/)/);
    }
    const glossary = readFileSync("docs/glossary.md", "utf8");
    expect(glossary).toContain("Grok Build");
  });

  it("leads with the scoped npm command and keeps the GitHub fallback", () => {
    const command = "npx @andriilavrekha/breadcrumbs install";
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.name).toBe("@andriilavrekha/breadcrumbs");
    expect(pkg.bin.breadcrumbs).toBe("dist/src/cli.js");
    expect(readme.split(/\r?\n/)).toContain(command);
    expect(readme.indexOf(command)).toBeLessThan(readme.indexOf("npx --yes --allow-remote=root"));
    expect(readme.split(/\r?\n/)).toContain("npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install");
  });

  it("distinguishes candidate installation from stable defaults", () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    if (!version.includes("-")) return;
    expect(readme).toContain(`npx @andriilavrekha/breadcrumbs@${version} install`);
    expect(readme).toContain("breadcrumbs.git#stable");
    expect(readme).toContain("breadcrumbs --ref stable");
    expect(readme).not.toContain(`badge/version-${version}`);
    const notes = readFileSync(`RELEASE_NOTES_v${version}.md`, "utf8");
    expect(notes).toContain(`andriilavrekha-breadcrumbs-${version}.tgz`);
    expect(notes).toContain("SHA256SUMS");
  });

  it("pins README and testing install commands to the packaged version", () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const url = `https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v${version}/andriilavrekha-breadcrumbs-${version}.tgz`;
    for (const file of ["README.md", "TESTING.md"]) {
      const guide = readFileSync(file, "utf8");
      const sources = [...guide.matchAll(/(?:npx --allow-remote=root --package=|npm install -g --allow-remote=root )([^\s`]+)/g)].map((match) => match[1]);
      expect(sources.length, file).toBeGreaterThan(0);
      expect([...new Set(sources)], file).toEqual([url]);
    }
  });

  it("lists the same tools in README.md, MANUAL_TESTING.md and the server", () => {
    const tools = toolDefinitions.map(({ name }) => name).sort();
    const table = readme.split("| Tool | What it does |")[1]?.split(/\r?\n\r?\n/)[0] ?? "";
    expect([...table.matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1]).sort(), "README.md tool table").toEqual(tools);
    const checklist = manual.split(/\r?\n/).find((line) => line.includes("lists exactly"));
    expect(checklist?.match(/\b[a-z]+_[a-z_]+\b/g)?.sort(), "MANUAL_TESTING.md M1 tool list").toEqual(tools);
  });

  it("documents plugin paths and hook capabilities for each provider", () => {
    const codex = JSON.parse(readFileSync(".codex-plugin/plugin.json", "utf8"));
    const row = (label: string) => {
      const line = providerRows.find((candidate) => candidate.startsWith("| " + label));
      expect(line, "MANUAL_TESTING.md provider table " + label).toBeDefined();
      return line!.split("|").slice(2, -1).map((cell) => cell.trim());
    };
    expect(row("MCP server (" + toolDefinitions.length + " tools)")).toEqual([
      "plugin `.mcp.json`", "plugin `" + codex.mcpServers.slice(2) + "`", "`mcp_config.json`", "`~/.grok/config.toml`", "managed by `install -g hermes`"
    ]);
    expect(row("Skill `breadcrumbs`")).toEqual(["plugin", "plugin", "managed by `install -g agy`", "managed by `install -g grok`", "managed by `install -g hermes`"]);
    const hooks = ["hooks/hooks.json", codex.hooks].map((file) => JSON.parse(readFileSync(file, "utf8")).hooks);
    for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse"]) {
      const label = event === "UserPromptSubmit" ? "SessionStart" : event;
      const supported = hooks.map((manifest, i) => manifest[event]?.length ? (i ? "yes, after trust" : "yes") : "no");
      expect(row("`" + label + "`")).toEqual([...supported, "no", "no", "no"]);
    }
    const stop = hooks.map((manifest) => {
      const command = manifest.Stop[0].hooks[0].command;
      return command.includes("stop-soft") ? "advisory only (`stop-soft`)" : "blocks once, then advisory";
    });
    expect(row("`Stop`")).toEqual([...stop, "no", "no", "no"]);
  });

  it("documents the five install targets and verifies scoped npx examples", () => {
    for (const agent of ["claude", "codex", "agy", "grok", "hermes"]) {
      expect(readme).toContain(`npx @andriilavrekha/breadcrumbs install -g ${agent} --verify`);
    }
    for (const file of ["README.md", "TESTING.md", "MANUAL_TESTING.md"]) {
      const guide = readFileSync(file, "utf8");
      for (const [, args] of guide.matchAll(/^npx @andriilavrekha\/breadcrumbs(?:@latest)? (.+)$/gm)) {
        expect(() => parseArgs(args.trim().split(/\s+/)), file + " " + args).not.toThrow();
      }
    }
  });

  it("accepts the CLI examples in README.md and the testing guides", () => {
    const commands = [...helpText().matchAll(/^  breadcrumbs (state \w+|\S+)/gm)].map((match) => match[1]);
    for (const file of ["README.md", "TESTING.md", "MANUAL_TESTING.md"]) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      const examples = lines.flatMap((line) => {
        const command = line.match(/^(?:npx [^`]+? )?(?:breadcrumbs|bc) ([^#]+)/);
        const inline = [...line.matchAll(/`(?:npx [^`]+? )?(?:breadcrumbs|bc|\.\.\.) ([^`]+)`/g)];
        return command ? [command[1]] : inline.map((match) => match[1]);
      });
      expect(examples.length, file).toBeGreaterThan(0);
      for (const example of examples) {
        const expanded = example.replace(/[\[\]]/g, "").replace("\\|", "");
        const args = expanded.match(/"[^"]*"|\S+/g)!;
        const command = args[0] === "state" ? args.slice(0, 2).join(" ") : args[0];
        expect(commands, file + " " + example).toContain(command);
        expect(() => parseWorkflow(args) ?? parseArgs(args), file + " " + example).not.toThrow();
      }
    }
  });
});
