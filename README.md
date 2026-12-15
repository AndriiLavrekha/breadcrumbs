<div align="center">

  <h1>Breadcrumbs — Project Memory for Coding Agents</h1>

### Claude Code · Codex · Gemini (agy) · Grok Build · Hermes

Breadcrumbs is an open-source plugin by [Andrii Lavrekha (@AndriiLavrekha)](https://github.com/AndriiLavrekha) that helps coding agents resume work across sessions using project-local Markdown.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](#license)
[![Node](https://img.shields.io/badge/node-tested%20on%2022%20and%2024-339933?style=flat-square&logo=node.js&logoColor=white)](#choose-your-path)
[![TypeScript](https://img.shields.io/badge/-typescript-3178C6?style=flat-square&logo=typescript&logoColor=white)](#mcp-server)
[![Plugins](https://img.shields.io/badge/plugins-Claude%20Code%20%C2%B7%20Codex-8A2BE2?style=flat-square)](#choose-your-path)
[![Version](https://img.shields.io/badge/version-0.11.0-informational?style=flat-square)](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.11.0)

[Why](#why) · [Features](#features) · [Quick Start](#choose-your-path) · [MCP Tools](#mcp-server) · [Troubleshooting](#troubleshooting-codex)

</div>

> **[v0.11.0](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.11.0) is the latest stable release.** Install with `npx @andriilavrekha/breadcrumbs install` or use the attached package. The unscoped npm name `breadcrumbs` belongs to a different project.

---

## Why

Agent sessions end. Context windows reset. New sessions start cold, burning the first few minutes re-deriving "what was I doing?"

Breadcrumbs fixes that with one convention: every project keeps a `project-progress/Progress.md` file as its **resume source of truth**. A `SessionStart` hook injects the compact bits — Resume Snapshot, Next Action, Blockers — into the agent's context automatically. No dashboards, no databases. Just a Markdown file the agent reads at kickoff and updates before it stops.

```text
session 1 ──work──► Progress.md updated (Resume Snapshot · Next Action · Blockers)
                                │
new session ◄── SessionStart hook injects the snapshot, no lookup needed ──┘
```

## Features

- **🗂️ One file per project, human-readable** — plain Markdown you can read, edit, diff, and commit.
- **🔁 Automatic resume context** — `SessionStart` injects the Resume Snapshot and Next Action at kickoff.
- **Last runtime memo** — `Progress.md` records the provider, agent, model, and effort of the session that last updated it, and SessionStart repeats that line.
- **🛡️ Sensitive-commit guard** — blocks `git commit` when staged progress is marked `commit_progress: false` or `sensitivity: sensitive`.
- **⏰ Stop reminders** — flags when the working tree changed but `Progress.md` didn't, and scans for accidentally-committed secrets.
- **🧩 Works everywhere** — first-class plugins for Claude Code and Codex, plus an open-standard `SKILL.md` skill for Gemini CLI, Copilot, and Cursor.
- **🌐 Cross-project index via MCP** — answers "what am I working on?" across every tracked project (see [MCP Server](#mcp-server)).
- **🩺 Scriptable health checks** — `doctor --json` gives a non-zero exit code and a diagnostic report when setup is broken.

## Choose Your Path

**Install from npm**

```sh
npx @andriilavrekha/breadcrumbs install
```

In a terminal, Breadcrumbs checks the agents it detects. Your selections may differ from this example.

```text
> [x] Claude Code     Install bootstrap and MCP
  [x] Codex           Install bootstrap and MCP
  [ ] Gemini (agy)    Install skill and MCP
  [ ] Grok Build      Install bootstrap and MCP
  [ ] Hermes          Install skill and MCP
```

Use ↑ and ↓ to move, Space to toggle an agent and Enter to install the checked agents. Esc, `q` or Ctrl+C cancels without writing files. Disabled rows show why they were skipped. Without a terminal, bare `install` defaults to Claude Code. Use `--all` for detected supported hosts.

**Install one agent** by choosing one of these commands. The `--verify` flag runs the host's checks after installation.

```sh
npx @andriilavrekha/breadcrumbs install -g claude --verify
npx @andriilavrekha/breadcrumbs install -g codex --verify
npx @andriilavrekha/breadcrumbs install -g agy --verify
npx @andriilavrekha/breadcrumbs install -g grok --verify
npx @andriilavrekha/breadcrumbs install -g hermes --verify
```

Restart each selected agent. If Claude Code or Codex already has the native plugin, the installer records it and skips managed files, even for `install -g claude`.

**Already on v0.10.0?** Run `npx @andriilavrekha/breadcrumbs@latest install` for the new picker. Reinstalling keeps the active local runtime. If `breadcrumbs status` reports 0.10.0, use the newer installer to manage the new hosts, for example `npx @andriilavrekha/breadcrumbs@latest doctor -g grok`. Automatic runtime updates and rollback are still planned.

If npm cannot fetch the scoped package, use the [versioned commands](#versioned-cli-install) or the stable GitHub archive.

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install
```

Run the printed command to add `<home>/bin` to PATH. The installer uses `BREADCRUMBS_HOME` or defaults to `~/.breadcrumbs`. It never edits shell profiles or runs `setx`. Managed user MCP servers run the local launcher with Node. Project-local MCP entries still use `npx`.

| I use... | Install this way |
| --- | --- |
| **Claude Code** | [Claude Code plugin](#install-as-a-claude-code-plugin-recommended) — zero-config, one marketplace add |
| **Codex** | [Codex plugin](#install-as-a-codex-plugin-recommended) — native plugin flow, no `config.toml` editing |
| **Gemini (agy)** | [Antigravity CLI](#gemini-agy-and-grok-build) — user skill and MCP |
| **Grok Build** | [Grok Build](#gemini-agy-and-grok-build) — instructions, skill and MCP |
| **Hermes Agent** | [Hermes install](#install-for-hermes-agent) — Skill + MCP only; lifecycle hooks are deferred |
| **Gemini CLI / Copilot / Cursor** | Drop `skills/breadcrumbs/SKILL.md` into `~/.agents/skills` or a repo's `.agents/skills` |
| **MCP client or CLI only** | [Manual install](#initialize-a-project) and, if needed, [MCP Server](#mcp-server) |

> The release workflow tests Node.js 22 in CI and Node.js 24 locally. Hooks and MCP server run entirely on Node — no Python needed.

Run `breadcrumbs doctor -g codex --json` for a scriptable check, substituting your agent selector.

## Gemini (agy) and Grok Build

Both new targets support user-scope installation. Select `-g agy` for Antigravity CLI or `-g grok` for Grok Build.

Both integrations use the local launcher and a user-level skill. Use `install-mcp` to install just the server. Use the same `-g` value with `status`, `doctor` and `uninstall`. If v0.10.0 is still the active runtime, use the newer installer for these commands. The old CLI knows only its original three hosts.

- **Gemini (agy)** targets Antigravity CLI. It writes the skill under `~/.gemini/antigravity-cli/skills/breadcrumbs/` and registers the server in `~/.gemini/config/mcp_config.json`. It leaves Gemini CLI settings and the shared `GEMINI.md` alone.
- **Grok Build** uses `~/.grok/skills/breadcrumbs/`, `~/.grok/config.toml` and a managed block in `~/.grok/AGENTS.md`.

Restart the selected host after installation. These integrations do not install lifecycle hooks.

## Install As A Claude Code Plugin (recommended)

Zero-config: one marketplace add + install wires the skill, MCP server, and lifecycle hooks — no edits to `CLAUDE.md` or `~/.claude.json`.

```text
/plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#stable
/plugin install breadcrumbs@breadcrumbs
```

Or from the CLI:

```bash
claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#stable
claude plugin install breadcrumbs@breadcrumbs
```

What you get (restart the session to load it):

| Piece | What it does |
| --- | --- |
| **Skill** `breadcrumbs` | Guides the agent to maintain `project-progress/` during work |
| **Command** `/breadcrumbs:init [name]` | Initializes tracking in the current repo |
| **MCP server** `breadcrumbs` | Lists, refreshes, reads and updates projects, status and verification gates |
| **`SessionStart` hook** | Injects the Resume Snapshot / Next Action as context |
| **`PreToolUse` hook** | Blocks `git commit` on progress marked `commit_progress: false` or `sensitivity: sensitive` |
| **`Stop` hook** | Reminds you to update progress (and flags secrets) when the tree changed but `Progress.md` didn't |

To have the MCP index discover projects, set `PROJECT_PROGRESS_ROOTS` (semicolon-separated) in the environment Claude Code runs in. The plugin sets none, so by default `list_projects` only shows projects that were initialized, opened by exact path, or had a session started in them (the SessionStart hook adds them); `list_projects` and `refresh_projects` say so in a `hint` field, and `breadcrumbs doctor` has a `roots` check. Roots are read when the MCP server starts, so **restart the Claude Code session after changing them** (`refresh_projects` rescans the roots the running server already has).

> The plugin runs from the cloned repo. The committed `dist/` includes the MCP runtime and third-party notices. Run `npm ci` and `npm run build` when developing locally to regenerate them.

## Install As A Codex Plugin (recommended)

The same repo is also a Codex plugin — installs through the native flow, no manual `config.toml` editing:

```bash
codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref stable
codex plugin add breadcrumbs@breadcrumbs
```

This wires the same skill, MCP server, and lifecycle hooks as the Claude Code plugin. Restart Codex after installing or updating so the manifest, MCP server, and hooks reload.

> [!NOTE]
> Codex doesn't auto-trust plugin-bundled hooks: the first time `SessionStart` / `PreToolUse` / `Stop` fire, Codex asks you to review and trust them. Approve once.

<details>
<summary><strong>Upgrade the plugin</strong></summary>
<br>

**Codex**

```bash
codex plugin marketplace upgrade
codex plugin add breadcrumbs@breadcrumbs
codex plugin list
```

Start a new Codex session afterward. If prompted, review and trust the updated hooks in `/hooks`.

**Claude Code**

```bash
claude plugin update breadcrumbs@breadcrumbs
claude plugin list
```

Restart Claude Code so the plugin's skills, MCP server, and hooks reload.

</details>

On an initialized project, `SessionStart` injects resume context from `Progress.md`. On an uninitialized project, the agent asks before creating `project-progress/`:

```text
This project is not initialized with Breadcrumbs. Do you want me to create `project-progress/` here?
```

- **Yes** → run `breadcrumbs init . --project "<name>"`
- **No** → record an opt-out so future sessions stay quiet:

```bash
breadcrumbs state set . --state opted-out
```

The opt-out lives outside the repo, under the tool's user data directory — it never dirties the project.

Because skills follow the open `SKILL.md` standard, the same skill also works in Gemini CLI, Copilot, and Cursor when placed under `~/.agents/skills` or a repo's `.agents/skills`.

## Install For Hermes Agent

Hermes Agent is supported today through the managed skill + MCP path: supported Skill + MCP installation with the `install`, `doctor`, and `uninstall` commands, plus `status` for inspection. lifecycle hooks are deferred for Hermes, so this path does not yet wire `SessionStart`, `PreToolUse`, or `Stop` automation.

If Hermes isn't installed yet, follow the [official Hermes Agent installation instructions](https://hermes-agent.nousresearch.com/docs/getting-started/installation), then confirm the CLI works:

```bash
hermes --version
```

Wire the integration:

```bash
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs install -g hermes
```

| Piece | What it does |
| --- | --- |
| **Skill** `breadcrumbs` | Installed from the tagged raw GitHub `SKILL.md` |
| **MCP server** `breadcrumbs` | Added via `hermes mcp add ...` with `PROJECT_PROGRESS_ROOTS` |
| **Doctor** | Checks Hermes CLI, skill, MCP presence, and `hermes mcp test breadcrumbs` |
| **Uninstall** | Removes only the managed skill and MCP server |

In v0.9.0, CLI-managed servers run the exact package attached to the matching GitHub release. The generated server environment sets `npm_config_allow_remote=root` for this invocation so npm 12 can fetch the named archive. No global npm setting is changed. Starting with v0.10.0, rerun the installer to migrate an unmodified v0.9.0 Claude or Codex registration to the local launcher. The installer preserves unrelated entries and stops if you edited a managed block. For Hermes, uninstall the previous managed integration first.

**Hermes profile changes.** Named collisions stop the install before any changes are made. The installer can still set up its shared launcher and other selected hosts. If Hermes already has a `breadcrumbs` skill or `breadcrumbs` MCP server, remove or rename the existing entry first and rerun the installer.

After install or update, restart Hermes so it reloads the managed skill and MCP registry. Because lifecycle hooks are deferred for Hermes, drive things manually for now:

- initialize with `breadcrumbs init . --project "<name>"` when the user opts in
- check setup with `breadcrumbs status -g hermes` / `doctor -g hermes`
- verify directly with `hermes skills list --source hub`, `hermes mcp list`, `hermes mcp test breadcrumbs`

## Initialize A Project

```bash
# from GitHub
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs init /path/to/repo --project "My Project"

# or installed globally
npm install -g --allow-remote=root https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz
breadcrumbs init /path/to/repo --project "My Project"
```

`init` creates `project-progress/` from `templates/project-progress/`. Fill in the frontmatter and keep `Resume Snapshot`, `Next Action`, `Remaining Work`, and `Blockers` compact enough for an agent to load first.

## Upgrading From Awesome Progress Tracker

Breadcrumbs is the new name for Awesome Progress Tracker. The primary command is `breadcrumbs`; `awesome-progress-tracker` and `project-progress` remain aliases for the same commands and data.

Your `project-progress/` files, `~/.awesome-progress-tracker` state and index, `PROJECT_PROGRESS_ROOTS`, and `AWESOME_PROGRESS_TRACKER_HOME` stay in place. Starting in v0.8.0, the plugin, marketplace, skill and MCP identities are `breadcrumbs`. The new plugin selector is **`breadcrumbs@breadcrumbs`**. There is no project-data migration.

Uninstall the old plugin and remove its marketplace before adding the renamed one. Run the commands for your provider only:

```bash
# Claude Code
claude plugin uninstall project-progress@awesome-progress-tracker
claude plugin marketplace remove awesome-progress-tracker
claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#stable
claude plugin install breadcrumbs@breadcrumbs

# Codex
codex plugin remove project-progress@awesome-progress-tracker
codex plugin marketplace remove awesome-progress-tracker
codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref stable
codex plugin add breadcrumbs@breadcrumbs
```

For a CLI-managed Hermes install, run `breadcrumbs uninstall -g hermes` before `breadcrumbs install -g hermes`. The uninstaller recognizes both old and new managed names. For Claude Code and Codex, CLI install and uninstall stop if they encounter pre-v0.8 `awesome-progress-tracker` configuration. Back up the files, preserve your custom settings, and manually remove the legacy instruction blocks, MCP server entries and Codex skill before retrying. Keep your project progress and opt-out data. Restart the agent after switching plugins, and avoid enabling both plugin identities at once.

When switching a global install to a new npm package identity, first check which package owns the old commands:

```bash
npm ls -g --depth=0
```

If it is `awesome-progress-tracker`, remove only that npm package before installing Breadcrumbs. It owns the legacy command names, so installing a second package with those aliases can otherwise fail with `EEXIST`. Upgrade with:

```bash
npm uninstall -g awesome-progress-tracker
npm install -g --allow-remote=root https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz
breadcrumbs help
```

Do not use `--force` to overwrite another package's commands. npm package removal leaves your project files, provider configuration, and saved opt-out state intact; it is different from running the application's `uninstall` command. Package-name changes do not update existing npm installations automatically. Use `@andriilavrekha/breadcrumbs`; do not run `npm install breadcrumbs` or bare `npx breadcrumbs`.

<a id="versioned-cli-install"></a>
<details>
<summary><strong>Agent Instructions — manual / CLI install path</strong></summary>
<br>

For a managed Claude Code or Codex install, pass `-g claude` or `-g codex`. The installer adds global instructions to check for `project-progress/Progress.md` at kickoff without initializing projects automatically. It also configures the agent's MCP client (`~/.claude.json` for Claude Code, `~/.codex/config.toml` for Codex).

| Task | Command |
| --- | --- |
| Install | `npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs install [-g codex]` |
| Install + verify | `... install [-g codex] --verify` |
| Install MCP config only | `... install-mcp [-g codex]` |
| Install MCP config, project-local | `... install-mcp --local --roots "."` (writes `.mcp.json`) |
| Scan other roots | `... install -g codex --roots "C:/Users/me/Documents;C:/Users/me/Projects"` |
| Check status | `... status [-g codex]` |
| Health check | `... doctor [-g codex]` |
| List opt-in/opt-out state | `... state list` |
| Set opt-out | `... state set /path/to/repo --state opted-out` |
| Reset state | `... state reset /path/to/repo` |
| Uninstall | `... uninstall [-g codex \| --local]` |

Replace `...` with `npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs`.

Manual instruction files are also available:

- `skills/breadcrumbs/SKILL.md` — install or reference for Codex
- `agent-instructions/AGENTS-snippet.md` — paste into a project or global AGENTS.md
- `agent-instructions/CLAUDE-snippet.md` — paste into Claude Code memory
- `agent-instructions/HOOKS.md` — lifecycle reminders and validation

Agents should update progress at kickoff when state changes, after milestones, when blockers appear, after verification, and before ending a meaningful session.

</details>

## Keep Progress Files Small

Hooks report when progress files grow: session start shows a `Progress health:` line and the stop hook lists problems once per session. `compact` moves old history into `Archive.md` verbatim apart from heading levels:

```bash
breadcrumbs compact            # preview what moves
breadcrumbs compact --write    # apply
```

The directory argument is optional and defaults to the current directory. For plugin installs without the binary on PATH, use the exact `node "…/cli.js" compact "…"` command the hook message prints, or `npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs compact`.

It moves:

- unknown or duplicate `Progress.md` sections and old `Done` items
- `Session Log.md` dated entries beyond the newest 20 (undated entries stay)
- finished `Tasks.md` `##` sections (no open task) beyond the newest 3, so keep reference notes elsewhere, and checked tasks beyond the newest 10

It also repairs garbled characters in all five progress files and refuses files that are not valid UTF-8. Commit before running `--write` so the move is one reviewable diff.

## MCP Server

```bash
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs mcp
```

Configure discovery with a semicolon-separated `PROJECT_PROGRESS_ROOTS`:

```powershell
$env:PROJECT_PROGRESS_ROOTS = "C:/Users/you/Documents;C:/Users/you/Projects"
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs mcp
```

For local development in this repo:

```bash
npm install
npm run build
node dist/src/mcp/server.js
```

MCP clients installed from npm/GitHub should use the package binary (`breadcrumbs mcp` or `project-progress mcp`) to keep stdio clean.

**Tool surface** — deliberately small; administrative state lives in the CLI (`state list/set/reset`), not here:

| Tool | What it does |
| --- | --- |
| `list_projects` | List compact summaries from the cached index; optional `status` filter. Returns `rootsConfigured` and a `hint` when roots are unset or indexed projects fall outside them |
| `refresh_projects` | Rescan configured roots and update the index. Check `diagnostics` for skipped roots, unreadable directories and unreadable files. These can retain their last cached summaries. |
| `read_project_progress` | Read one project's compact progress summary |
| `update_project_progress` | Replace or append a named section in a project's `Progress.md` |
| `mark_project_status` | Update frontmatter `status` and `last_milestone` |
| `set_project_gates` | Set one or more of `implementation`, `tests`, `review` and `deploy` |

The server caches summaries in `~/.awesome-progress-tracker/projects.json`. A refresh also creates `Projects.md`. Subsequent index updates maintain both files. Use an absolute path or a path starting with `./` or `../` to select a project explicitly. `read_project_progress` reads the current file.

If a write returns `updated: true` with `indexError`, the progress edit is already saved. Check the index directory and run `refresh_projects`. If the result includes `unarchivedItems`, the full Done submission remains in Progress.md. Fix the archive error and retry the same submission.

`indexUpdatedAt` tracks individual cache changes. `lastFullScanAt` tracks the last complete discovery. A partial scan, changed roots or a full scan older than 24 hours sets `refreshRecommended`.

If `compact --write` stops partway through, rerun it in the same project. A temporary `.breadcrumbs-compact.json` records hashes so the retry can skip completed moves. If manual edits prevent recovery, preserve a copy of the folder, reconcile the source files and Archive.md, then remove the receipt only after accounting for the moved items.

## Verification

<details>
<summary><strong>Manual and agent-led validation commands</strong></summary>
<br>

See `TESTING.md` and `agent-instructions/SELF-TEST.md` for full scenarios.

```bash
npm test
npm run build
```

Verify package creation and npx-style execution locally:

```bash
PACKAGE_TGZ="$(npm pack --silent)"
npx --yes --package="./$PACKAGE_TGZ" breadcrumbs help
```

</details>

## Troubleshooting Codex

<details>
<summary><strong>Codex doesn't ask about progress tracking in a new project</strong></summary>
<br>

Check in order:

1. Plugin installed and enabled: `codex plugin list`.
2. Open `/hooks` in Codex and check that the `breadcrumbs` hooks are trusted.
3. Restarted Codex/Claude Code (or new session) after install or update.
4. Project is actually uninitialized: `project-progress/Progress.md` is missing.
5. Project isn't opted out: `breadcrumbs state list`; reset with `state reset .`.
6. Task is non-trivial: hooks only nudge for multi-step feature/investigation/refactor/setup/debugging/deployment/release work.
7. MCP is running: `/mcp` in Codex or `breadcrumbs doctor -g codex`.

The prompt-time hook covers work submitted after startup — if the project was created mid-session, submit the next prompt after trusting the updated hook.

Hooks are best-effort and never block normal Codex operation. If hooks are disabled or untrusted, the `breadcrumbs` skill and bootstrap instructions still define the workflow.

</details>

## Contributing

Private, single-maintainer repo for now. See [`AGENTS.md`](AGENTS.md) for structure/conventions and [`TESTING.md`](TESTING.md) for the verification workflow before opening a PR.

<details>
<summary><strong>Project layout</strong></summary>
<br>

Each project owns its own progress files — global vaults, dashboards, and MCP tools may read or summarize them, but the source of truth is always the `project-progress/` folder inside each project.

| Path | What lives there |
| --- | --- |
| `templates/project-progress/` | Canonical Markdown templates for new projects |
| `skills/breadcrumbs/SKILL.md` | Cross-tool skill instructions for maintaining progress |
| `agent-instructions/` | Reusable AGENTS.md, Claude Code, and hook guidance snippets |
| `src/hook/` | TypeScript progress validation and lifecycle hook checks (compiled to `dist/`) |
| `hooks/` | Claude Code and Codex hook manifests that run the compiled adapter with Node |
| `src/mcp/` | TypeScript MCP server over project-local progress files |
| `.claude-plugin/`, `.mcp.json`, `hooks/hooks.json`, `commands/` | The Claude Code plugin |
| `.codex-plugin/`, `.agents/plugins/marketplace.json`, `.mcp.codex.json`, `hooks/hooks-codex.json` | The Codex plugin (same skill and `dist/` adapter, Codex-specific config) |

</details>

## License

MIT — see the `license` field in [`package.json`](package.json).
