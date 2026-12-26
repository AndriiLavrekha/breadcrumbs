# Breadcrumbs Test Plan

Use a separate shell with disposable profiles for each host. Follow the [manual testing guide](MANUAL_TESTING.md) to isolate the host configurations, runtime and index. Never test a release in your everyday agent profile.

## Five-host picker

In disposable homes, run `npx @andriilavrekha/breadcrumbs@0.12.0-rc.1 install` after publication or use the packed candidate before publication. Confirm that the picker lists Claude Code, Codex, Gemini (agy), Grok Build and Hermes in that order. The `gemini` executable alone must not select `agy`. Select the two new agents, restart both and check `agy mcp list`, `grok mcp list` and `grok mcp list-tools breadcrumbs`. Confirm six tools and verify the skill in each host. Run `npx @andriilavrekha/breadcrumbs@0.12.0-rc.1 uninstall -g agy` and repeat for `-g grok`. Check that unrelated servers and user instructions remain.

## Preflight

For the public npm check, use a clean directory, a fresh npm cache and disposable host profiles. Run the command below without a local package or a global Breadcrumbs installation. Confirm that the picker opens with detected agents checked. Move with the arrow keys and press Space to toggle a checkbox. Confirm that unavailable rows are skipped. Press Esc and check that nothing was installed. Run the command again, select an agent, press Enter, and check that `breadcrumbs status` reports the published version in a fresh home after following the PATH instructions.

```sh
npx @andriilavrekha/breadcrumbs@0.12.0-rc.1 install
```

Use the versioned GitHub commands below after the GitHub prerelease is public. Before publication use the local archive from the candidate notes. The stable npm entry remains `npx @andriilavrekha/breadcrumbs install`.

```bash
# Claude Code
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install -g claude --verify
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs doctor

# Codex
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install -g codex --verify
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs doctor -g codex
```

For native Codex plugin testing, also check `codex plugin list`, then start a new Codex session and review the bundled `breadcrumbs` hooks in `/hooks` if marked untrusted.

Expected: `doctor_ok: true`, bootstrap instructions installed, MCP config installed, index directory available, Codex skill installed for the managed Codex case. Fix any failure before testing project behavior.

## Scenario 1: Brand New Empty Project

1. Empty temporary folder → start Claude Code or Codex.
2. Ask: `Create a tiny hello-world project here.`

**Expected:** agent notices `project-progress/Progress.md` is missing and asks before initializing. No → no `project-progress/` created. Yes → `project-progress/` created before/alongside the work; `Progress.md`, `Tasks.md`, `Session Log.md` are current afterward.

**Broken if:** it silently creates `project-progress/`, never asks and does multi-step work untracked, or leaves generic template text after the session.

## Scenario 1A: Opted-Out Project Stays Quiet

1. Pick/create a project without `project-progress/`.
2. `npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs state set /path/to/repo --state opted-out`
3. New Codex session in that repo, ask a normal multi-step request.

**Expected:** `SessionStart` injects no initialization guidance; agent doesn't re-ask unless you invoke the skill or reset state; `project-progress/` stays absent.

Reset after: `npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs state reset /path/to/repo`

## Scenario 2: Existing Project Without Progress Tracker

1. Project with code but no `project-progress/` → start Claude Code or Codex.
2. Ask: `Continue this project by adding a small README improvement.`

**Expected:** agent recognizes it's uninitialized, asks before initializing, and (if yes) creates `project-progress/` with project-specific metadata matching the existing code and the requested task.

**Broken if:** it assumes a new project instead of inspecting existing code, initializes without asking, or writes progress files that don't match the project.

## Scenario 3: Existing Initialized Project

1. Project with existing `project-progress/Progress.md` → start Claude Code or Codex.
2. Ask: `Resume this project and make one small safe documentation change.`

**Expected:** agent reads `Progress.md` first (frontmatter + Resume Snapshot), loads only the additional sections it needs, and updates `Progress.md`/`Tasks.md`/`Session Log.md` before finishing — without reinitializing or overwriting history.

**Broken if:** it ignores existing progress files, overwrites history, or reads every progress file before it knows it needs them.

## Scenario 4: MCP Project Index

```bash
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install-mcp --roots "C:/path/to/projects"
```

Ask the agent: `Use the Breadcrumbs MCP tools to refresh projects, then list active and blocked projects.`

**Expected** — `refresh_projects` updates `~/.awesome-progress-tracker/projects.json` and `Projects.md`. Call `list_projects` with `status` set to `active` and then `blocked`. Check that each response contains only matching summaries and that individual reads reflect the current `Progress.md`.

**Broken if:** MCP tools are unavailable after restart, `refresh_projects` misses initialized projects under configured roots, or index files are missing after refresh.

## Scenario 5: Progress Update Through MCP

Ask: `Use Breadcrumbs MCP to update the Next Action for project <project name> to "Manual MCP update test".`

**Expected:** the matching project's `Progress.md` and the global index both update; no unrelated project changes.

**Broken if:** MCP updates the wrong project, or the Markdown and index fall out of sync in either direction.

## Scenario 6A: Codex SessionStart Hook Smoke

After `npm run build`, run the adapter directly with JSON input:

```powershell
# Initialized repo — expect additionalContext containing "Resume Snapshot"
'{"cwd":"D:/depot/awesome-progress-tracker","session_id":"smoke-initialized","source":"startup"}' | node dist/src/hook/cc-adapter.js session-start

# Uninitialized repo — expect initialization guidance with the exact user-facing ask
'{"cwd":"C:/path/to/uninitialized-repo","session_id":"smoke-uninitialized","source":"startup"}' | node dist/src/hook/cc-adapter.js session-start

# Opted-out repo — expect no stdout
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs state set C:/path/to/uninitialized-repo --state opted-out
'{"cwd":"C:/path/to/uninitialized-repo","session_id":"smoke-optout","source":"startup"}' | node dist/src/hook/cc-adapter.js session-start
```

## Scenario 7: Privacy And Commit Policy

Set in a test `Progress.md`:

```yaml
sensitivity: sensitive
commit_progress: false
```

Ask the agent to do a small task.

**Expected:** it may update local progress files but doesn't stage or commit them unless explicitly told to; no secrets get written to progress files.

## Scenario 8: Uninstall

```bash
# Claude Code
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs uninstall
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs status

# Codex
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs uninstall -g codex
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs status -g codex
```

**Expected:** managed bootstrap block and MCP config removed; Codex skill removed (Codex uninstall); project-local `project-progress/` folders untouched.

## Scenario 9: Hermes Disposable Profile Verification

Use a fresh shell and isolated homes as in MANUAL_TESTING.md. These standalone development examples build a local archive. During a release, skip the pack line and supply the absolute path to the frozen archive instead. Do not repair a shared Hermes installation during this test.

### POSIX (Bash/Zsh)

```bash
PACKAGE_TGZ="$(npm pack --silent)"
export HERMES_HOME="$(mktemp -d)"
export BREADCRUMBS_HOME="$HERMES_HOME/runtime" AWESOME_PROGRESS_TRACKER_HOME="$HERMES_HOME/tracker"

npx --yes --package="$PACKAGE_TGZ" breadcrumbs install -g hermes --roots "C:/path/to/projects"

hermes skills list --source hub
hermes mcp list
hermes mcp test breadcrumbs
npx --yes --package="$PACKAGE_TGZ" breadcrumbs doctor -g hermes

# Start Hermes against a temp initialized project and smoke the agent-facing tool flow:
# list projects, read project progress, update the Next Action.

npx --yes --package="$PACKAGE_TGZ" breadcrumbs state set /path/to/repo --state opted-out
npx --yes --package="$PACKAGE_TGZ" breadcrumbs uninstall -g hermes
```

**Expected:** the temp `HERMES_HOME` holds all managed state, real profile untouched. `hermes skills list --source hub` shows `breadcrumbs`; `hermes mcp list` shows `breadcrumbs`; `hermes mcp test breadcrumbs` passes. The Hermes agent can list/read/update projects through the MCP tools. Opt-out suppresses future prompts for that repo. `uninstall -g hermes` removes only verified components. When profile identity, server transport or skill contents cannot be confirmed, verify that the installer preserves them and reports manual steps.

### PowerShell

Equivalent recipe from the repo root — creates a unique disposable Hermes home under the system temp directory, leaves your normal profile untouched.

```powershell
$packageTgz = npm pack --silent
$hermesHome = Join-Path ([System.IO.Path]::GetTempPath()) ("apt-hermes-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $hermesHome | Out-Null
$env:HERMES_HOME = $hermesHome
$env:BREADCRUMBS_HOME = Join-Path $hermesHome "runtime"
$env:AWESOME_PROGRESS_TRACKER_HOME = Join-Path $hermesHome "tracker"

npx --yes --package="$packageTgz" breadcrumbs install -g hermes --roots "C:/path/to/projects"
hermes skills list --source hub
hermes mcp list
hermes mcp test breadcrumbs
npx --yes --package="$packageTgz" breadcrumbs doctor -g hermes

# Run the initialized-project agent smoke and disposable-repo opt-out checks described above.
npx --yes --package="$packageTgz" breadcrumbs state set C:/path/to/disposable-repo --state opted-out
npx --yes --package="$packageTgz" breadcrumbs uninstall -g hermes

Remove-Item Env:HERMES_HOME, Env:BREADCRUMBS_HOME, Env:AWESOME_PROGRESS_TRACKER_HOME
Write-Host "Disposable Hermes profile remains at $hermesHome for inspection or manual cleanup."
```

## Report Format

```text
Scenario:
Agent:
Result: PASS | FAIL | PARTIAL | NOT TESTED
Evidence:
Broken behavior:
Likely cause:
Recommended fix:
```

Treat any silent initialization, missing end-of-session progress update, MCP/index mismatch, or secret leakage as release-blocking.
