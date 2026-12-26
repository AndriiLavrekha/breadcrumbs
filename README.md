# Breadcrumbs

[![Version](https://img.shields.io/badge/version-0.11.0-informational?style=flat-square)](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.11.0)
[![npm](https://img.shields.io/npm/v/@andriilavrekha/breadcrumbs?style=flat-square)](https://www.npmjs.com/package/@andriilavrekha/breadcrumbs)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](#license)

**Pick up where your last coding session ended.** Breadcrumbs keeps a short handoff in `project-progress/Progress.md`. Start a task in Claude Code, open the same project in Codex tomorrow, and ask what changed, what's blocked and what to do next.

[Quick start](#quick-start) · [Supported agents](#supported-agents) · [Native plugins](#native-plugins) · [Commands](#commands) · [Troubleshooting](#troubleshooting)

<a id="choose-your-path"></a>

<a id="why"></a>
<a id="features"></a>

> **Release candidate 0.12.0-rc.1** adds guarded handoffs, local task claims and recovery checks. Stable remains 0.11.0. Use a fresh, isolated profile to test the candidate. Existing managed installations retain their active runtime. Once the candidate is published, use `npx @andriilavrekha/breadcrumbs@0.12.0-rc.1 install`. For a local archive and migration limits, see [candidate notes](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.12.0-rc.1/RELEASE_NOTES_v0.12.0-rc.1.md).

## Quick start

You’ll need [Node.js](https://nodejs.org/) with npm and at least one [supported agent](#supported-agents). We test with Node.js 22 and 24.

**1. Run the installer** from the folder you want Breadcrumbs to search. Use the full package name shown here. The unscoped `breadcrumbs` package belongs to another project.

```sh
npx @andriilavrekha/breadcrumbs install
```

**2. Choose your agents.** Detected agents start checked.

```text
> [x] Claude Code     Install bootstrap and MCP
  [x] Codex           Install bootstrap and MCP
  [ ] Gemini (agy)    Install skill and MCP
  [ ] Grok Build      Install bootstrap and MCP
  [ ] Hermes          Install skill and MCP
```

Use **↑ / ↓** to move, **Space** to toggle and **Enter** to install. **Esc**, **q** or **Ctrl+C** cancels without writing changes.

**3. Restart your agents.** If the installer prints a PATH command, run it and open a new terminal. To check a specific agent, run `breadcrumbs doctor -g codex`, replacing `codex` with its [selector](#supported-agents).

> Already have the Claude Code or Codex plugin? The installer records it and skips duplicate configuration. For automatic session reminders and commit checks, see [Native plugins](#native-plugins).

## Initialize a project

Tracking is opt-in. Open the project folder and ask your agent to initialize Breadcrumbs, or run this command with your project’s name.

```sh
breadcrumbs init . --project "My Project"
```

Open `project-progress/Progress.md` and fill in **Resume Snapshot**, **Next Action** and **Blockers**. You can edit the Markdown yourself or ask the agent to maintain it.

| When | Try asking your agent |
| --- | --- |
| Before finishing work | “Record what we changed, what we tested and the next step.” |
| In a new session | “Read the project handoff and continue from the next step.” |
| Across projects | “List my active projects and show which ones are blocked.” |

To decline tracking, run `breadcrumbs state set . --state opted-out`. The preference is stored outside the repository. Use `breadcrumbs state reset .` to let the agent ask again.

## Resume and coordinate work

See the [workflow guide](WORKFLOWS.md) for cross-agent handoffs, task ownership, worktree transfers, privacy controls and recovery. These additions require a runtime that lists them in `breadcrumbs help`. A previously installed release may have fewer commands.

```sh
breadcrumbs resume .
breadcrumbs check . --json
breadcrumbs tasks --ready
breadcrumbs projects --inbox review
```

Read the latest revision before saving a handoff. A failed check or an interrupted session is a reason to inspect the working tree first. When several agents work in one checkout, give each worker its own task and let one agent reconcile the final summary.

## Supported agents

Each selected agent gets access to the same six tools through the Model Context Protocol (MCP). A **bootstrap** adds instructions to the agent's configuration. A **skill** explains how to maintain the handoff.

| Agent | Selector | What the installer configures |
| --- | --- | --- |
| Claude Code | `claude` | Instructions in `~/.claude/CLAUDE.md` and MCP in `~/.claude.json` by default. [Check profile overrides](WORKFLOWS.md#check-setup-and-recover) |
| Codex | `codex` | Instructions, skill and MCP under `~/.codex/` |
| Gemini (agy) | `agy` | Antigravity CLI skill and MCP under `~/.gemini/` |
| Grok Build | `grok` | Instructions, skill and MCP under `~/.grok/` |
| Hermes | `hermes` | Tagged skill and MCP through the active Hermes profile |

**Gemini (agy)** means Antigravity CLI. It uses `~/.gemini/antigravity-cli/skills/breadcrumbs/` and `~/.gemini/config/mcp_config.json`. It leaves the separate Gemini CLI's settings and shared `GEMINI.md` alone.

<details>
<summary>Install one agent or automate setup</summary>

Choose **one** command to skip the picker and verify the result.

| Agent | Command |
| --- | --- |
| Claude Code | `npx @andriilavrekha/breadcrumbs install -g claude --verify` |
| Codex | `npx @andriilavrekha/breadcrumbs install -g codex --verify` |
| Gemini (agy) | `npx @andriilavrekha/breadcrumbs install -g agy --verify` |
| Grok Build | `npx @andriilavrekha/breadcrumbs install -g grok --verify` |
| Hermes | `npx @andriilavrekha/breadcrumbs install -g hermes --verify` |

Use `--all` to install for all detected, eligible agents. Without an interactive terminal or a selector, the installer defaults to Claude Code. `--agent` is the long form of `-g`.

</details>

<a id="install-for-hermes-agent"></a>

<details>
<summary>Hermes prerequisites and name conflicts</summary>

Follow the [official Hermes Agent installation instructions](https://hermes-agent.nousresearch.com/docs/getting-started/installation) and check `hermes --version`. For the supported Skill + MCP installation, use the `install`, `doctor`, and `uninstall` commands with `-g hermes`.

Check `hermes skills list --source hub` and `hermes mcp list` for an existing `breadcrumbs` skill or server. Named collisions stop the install before any changes are made. This applies to the Hermes profile only. The shared launcher and other selected agents may already be installed.

After install or update, restart Hermes and run `hermes mcp test breadcrumbs`. The skill guides the workflow because lifecycle hooks are deferred for Hermes.

</details>

<details>
<summary>Other agents and manual setup</summary>

For clients that understand the skill format, copy [the Breadcrumbs skill](skills/breadcrumbs/SKILL.md) into a supported skill directory. For example, a client that reads `.agents/skills/` can use `.agents/skills/breadcrumbs/SKILL.md`. A skill alone doesn't register the MCP server or hooks.

See the [AGENTS.md snippet](agent-instructions/AGENTS-snippet.md), [Claude Code snippet](agent-instructions/CLAUDE-snippet.md) and [MCP configuration](#mcp-server).

</details>

## Native plugins

For automatic session reminders and commit checks, install the native plugin for Claude Code or Codex. It includes the skill and MCP server, so you can skip the `npx` installer. If you already use a managed setup for that agent, back up your settings and [remove that integration](#commands) before switching.

<a id="install-as-a-claude-code-plugin-recommended"></a>

<details>
<summary>Claude Code plugin</summary>

```sh
claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#stable
claude plugin install breadcrumbs@breadcrumbs
```

Restart Claude Code. Use `/breadcrumbs:init` in a project to initialize tracking.

</details>

<a id="install-as-a-codex-plugin-recommended"></a>

<details>
<summary>Codex plugin</summary>

```sh
codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref stable
codex plugin add breadcrumbs@breadcrumbs
```

Restart Codex and review the bundled hooks in `/hooks`. Only approve hooks you trust.

</details>

The [hooks](agent-instructions/HOOKS.md) load the handoff, remind the agent to record progress and check commits for progress marked `commit_progress: false` or `sensitivity: sensitive`. Codex stop reminders are advisory. Review staged files yourself before committing sensitive work.

`Progress.md` records the provider, agent, model, and effort of the session that last updated it, and SessionStart repeats that line.

## Commands

Replace `codex` with your agent's [selector](#supported-agents). With no selector, status and diagnostics default to Claude Code.

| Task | Example |
| --- | --- |
| Check the active version and enrolled integrations | `breadcrumbs status -g codex` |
| Diagnose an installation | `breadcrumbs doctor -g codex` |
| Get a scriptable health report | `breadcrumbs doctor -g codex --json` |
| Configure only the MCP server | `breadcrumbs install-mcp -g codex` |
| Configure MCP for the current project only | `breadcrumbs install-mcp --local` |
| Remove a managed integration | `breadcrumbs uninstall -g codex` |
| Remove the project-only MCP entry | `breadcrumbs uninstall --local` |
| List tracking preferences | `breadcrumbs state list` |
| See all commands | `breadcrumbs help` |

Uninstalling an integration keeps the local runtime, project files, index and opt-out preferences. Hermes removal requires a verified matching profile and components. Ambiguous entries need manual review. For a native plugin, `uninstall` ends coordination and leaves the plugin installed. Use the agent's plugin manager to remove it.

<details>
<summary>Where files live and how offline startup works</summary>

The installer copies the runtime to `~/.breadcrumbs`, or `BREADCRUMBS_HOME` if set. Managed user integrations start the local launcher with Node and work without the npm cache. The installer leaves your shell profile and existing commands alone.

Claude Code and Codex also support project-only MCP setup. It writes `.mcp.json`, uses `npx` and leaves the shared installation alone.

The project index lives under `~/.awesome-progress-tracker/`. Existing installations keep their data and the `AWESOME_PROGRESS_TRACKER_HOME` override. The commands `awesome-progress-tracker` and `project-progress` remain aliases.

</details>

<a id="keep-progress-files-small"></a>

<details>
<summary>Preview and archive older progress</summary>

```sh
breadcrumbs compact
breadcrumbs compact --write
```

Review the preview and back up your files before using `--write`. Compaction moves older Done entries, duplicate or unknown sections, older dated session logs and finished tasks into `Archive.md`. It keeps the newest 20 dated log entries, three finished task sections and ten checked tasks. It refuses invalid UTF-8. Preview optional heuristic repairs with `breadcrumbs compact --repair-encoding`.

If interrupted, rerun in the same project. Keep `.breadcrumbs-compact.json` until all moves have been reconciled. Back up the folder before resolving any manual edits.

</details>

## MCP server

The installer configures MCP for you. For another stdio client, use `breadcrumbs` as the command and `mcp` as its only argument.

To search several folders, separate their paths with semicolons.

```sh
breadcrumbs install -g codex --roots "C:/work;D:/projects"
```

A new managed installation defaults to the current directory. For native plugins, set `PROJECT_PROGRESS_ROOTS` in the agent's environment. Restart the agent after changing roots, then ask it to refresh projects. Without roots, the index can still list projects initialized or opened by path, or registered by a session hook.

| Tool | What it does |
| --- | --- |
| `list_projects` | Page through indexed projects by status and inbox |
| `refresh_projects` | Scan configured roots, recheck visibility of registered local notes and report unreadable paths |
| `read_project_progress` | Read the live handoff, revision, checks and optional full section |
| `update_project_progress` | Save one or several sections, runtime, status and gates together. Only Done supports guarded append |
| `mark_project_status` | Update the status and last milestone |
| `set_project_gates` | Record implementation, test, review and deployment results |

<details>
<summary>Index freshness and recovery</summary>

The index caches summaries in `~/.awesome-progress-tracker/projects.json`. A refresh also creates `Projects.md`. `indexUpdatedAt` tracks individual changes and `lastFullScanAt` tracks the last complete scan. Use an absolute path or one starting with `./` or `../` to select a project explicitly.

A partial scan, changed roots or a full scan older than 24 hours sets `refreshRecommended`. Check `diagnostics` for skipped paths. The index may retain their cached summaries.

If a write returns `updated: true` with `indexError`, the edit is already saved. Check the index directory and run `refresh_projects`. If the result includes `unarchivedItems`, the full Done submission remains in the progress file. Repair the archive and compact the saved section. Do not append the same items again.

</details>

## Troubleshooting

<details>
<summary>The command is missing or the installer still asks for numbers</summary>

Run the PATH command printed at installation and open a new terminal. If you prefer to skip PATH setup, use `npx @andriilavrekha/breadcrumbs` in place of `breadcrumbs`. To bypass an older installer, run `npx @andriilavrekha/breadcrumbs@latest install`.

Reinstalling keeps the active local runtime. If `breadcrumbs status` still reports 0.10.0, use the newer installer to manage the new hosts, for example `npx @andriilavrekha/breadcrumbs@latest doctor -g grok`. See [manual update, repair and rollback](WORKFLOWS.md#check-setup-and-recover) when running the new CLI.

</details>

<a id="troubleshooting-codex"></a>

<details>
<summary>Codex doesn't ask to initialize a project</summary>

Check `codex plugin list`, review `/hooks` and restart Codex. Check whether `project-progress/Progress.md` already exists or `breadcrumbs state list` shows an opt-out. Try a multi-step task in a new session. Check `/mcp` or run `breadcrumbs doctor -g codex` if tools are missing.

</details>

<a id="versioned-cli-install"></a>

<details>
<summary>Install from GitHub if the npm package is unavailable</summary>

This command downloads the latest stable archive.

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install
```

To test [v0.12.0-rc.1](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.12.0-rc.1) after prerelease publication, pin its versioned archive in an isolated profile.

```sh
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install
```

</details>

<details>
<summary>Refresh a native plugin</summary>

Run the commands for your agent, then restart it. Review any new hook prompts.

```sh
# Claude Code
claude plugin marketplace update breadcrumbs
claude plugin update breadcrumbs@breadcrumbs
```

```sh
# Codex
codex plugin marketplace upgrade breadcrumbs
```

</details>

<a id="upgrading-from-awesome-progress-tracker"></a>

<details>
<summary>Migrate an older installation</summary>

For an unmodified v0.9.0 Claude Code or Codex configuration, rerun the installer. Back up and reconcile any edited blocks first. For Hermes, resolve existing skill and server names before reinstalling.

For pre-v0.8 **Awesome Progress Tracker**, keep the project files, index and preferences. Back up custom settings and manually remove legacy instruction blocks, MCP entries and skills. If you used the old native plugin, remove only the one you installed, then follow [Native plugins](#native-plugins).

```sh
# Claude Code
claude plugin uninstall project-progress@awesome-progress-tracker --keep-data
```

```sh
# Codex
codex plugin remove project-progress@awesome-progress-tracker
```

Removing a Claude marketplace can delete plugin data. Back up anything you need first. If npm reports `EEXIST`, check `npm ls -g --depth=0`. Only run `npm uninstall -g awesome-progress-tracker` if that package owns the conflicting commands. Avoid `--force`.

</details>

<a id="verification"></a>

## Contributing

See [repository and release instructions](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.12.0-rc.1/AGENTS.md), [testing scenarios](TESTING.md), [manual release checks](MANUAL_TESTING.md) and the [agent self-test](agent-instructions/SELF-TEST.md).

## License

[MIT](package.json) · Created by [Andrii Lavrekha](https://github.com/AndriiLavrekha)
