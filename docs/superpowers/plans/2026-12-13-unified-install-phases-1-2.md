# Unified installation, phases 1–2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the remaining host capabilities, then make `breadcrumbs install` put a verified release under `~/.breadcrumbs` and point every managed integration at a stable launcher that starts offline.

**Architecture:** First install copies its own package (the npx extraction) into `versions/<version>/` with no network and no tar handling. A dependency-free `launcher.mjs` reads `state.json` and calls the active release's exported `runCli`. Managed MCP entries and bootstrap commands reference the absolute launcher path, so later releases never rewrite them. Native plugins are detected and enrolled for coordination only.

**Tech Stack:** TypeScript ESM (Node built-ins only), Vitest, existing `fs-util` and `write-lock` helpers.

**Spec:** `docs/superpowers/specs/2026-12-13-unified-installation-and-updates-design.md`. ADRs: `docs/adr/0026-local-launcher-and-versioned-runtime.md`, `docs/adr/0027-stable-branch-for-native-marketplaces.md`.

## Global Constraints

- Installation home: `BREADCRUMBS_HOME`, else `<user home>/.breadcrumbs`. An explicit `breadcrumbsHome` option beats both (tests).
- Layout: `bin/launcher.mjs`, `bin/<name>` and `bin/<name>.cmd` shims for `breadcrumbs`, `awesome-progress-tracker` and `project-progress`, `state.json`, `pending.json`, `versions/<v>/`, `backups/`.
- Managed MCP launch: `command: "node"`, `args: [<absolute launcher path>, "mcp"]`, env `PROJECT_PROGRESS_ROOTS` only. No `npx` and no `npm_config_*` in user scope.
- Project scope (`--local`, `--scope project`) keeps today's `npx -y <PACKAGE_SPEC> mcp` entry and never touches the home.
- Recognize every released form as managed: `github:AndriiLavrekha/breadcrumbs`, every `releasePackage(v)` URL, and the launcher form. Anything else is `modified(file)`.
- Never edit shell profiles or run `setx`. Never overwrite a binary outside `<home>/bin`.
- `~/.awesome-progress-tracker/`, `AWESOME_PROGRESS_TRACKER_HOME`, `PLUGIN_DATA` and project data stay untouched.
- One host profile never gets Breadcrumbs registered twice. If a native plugin integration exists, selecting that host enrolls the plugin and skips managed writes in every mode. This changes `install -g claude` when the plugin is present; note it in the release notes.
- MCP stdout carries only protocol frames. The launcher reports errors on stderr.
- A second identical `install` writes nothing (state, launcher, shims, configs).
- Hermes: a second install still fails with the existing collision message. Recognizing its own launcher-shaped registration is deferred to phase 3.
- No download, checksum or `update` code in this plan. That is phase 3.

## Review Focus

- A home or launcher path with spaces and backslashes (`C:\Users\Jane Doe\.breadcrumbs\bin\launcher.mjs`) must round-trip through JSON, TOML, the bootstrap block, Hermes `--args` and the shims. Tests in Tasks 4 and 5.
- A corrupt or newer-schema `state.json` must be preserved byte-for-byte, and install must stop with an actionable message. Test in Task 3.
- A leftover `versions/.staging-*` directory from a killed install must be removed, and a partial release must never become active. Test in Task 4.
- Bare `install` without a TTY must never prompt and must still install the Claude Code default. Test in Task 7.
- v0.9.0 npx-pinned managed blocks (JSON, TOML, bootstrap) must be adopted and rewritten to the launcher form, while a hand-edited block is refused. Test in Task 5.

---

## Phase 1 — Validate host capabilities

### Task 1: Native plugin signals matrix

**Files:**
- Create: `docs/host-capabilities.md`
- Modify: `docs/superpowers/specs/2026-12-13-unified-installation-and-updates-design.md` (Evidence table)

**Interfaces:**
- Produces: the exact offline file signals Task 6 reads (Claude `installed_plugins.json` version field; Codex `config.toml` plugin table and cache directory name).

- [ ] **Step 1: Set up disposable homes.** Use a scratch directory outside `%TEMP%` for `CODEX_HOME` (Codex refuses helper binaries under the system temp dir), plus a separate `CLAUDE_CONFIG_DIR`. Never use the real profiles.
- [ ] **Step 2: Install the native plugin in each.** Use `claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#v0.8.1` then `claude plugin install breadcrumbs@breadcrumbs`. Use `codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref v0.8.1` then `codex plugin add breadcrumbs@breadcrumbs`.
- [ ] **Step 3: Record the offline signals.** For each host, record the file and key that prove "installed", "enabled" and "version" without running the host CLI. Expected: Claude `plugins/installed_plugins.json` → `plugins["breadcrumbs@breadcrumbs"][].version` and `installPath`; Codex `config.toml` `[plugins."breadcrumbs@breadcrumbs"] enabled = true` and `plugins/cache/breadcrumbs/breadcrumbs/<version>/`.
- [ ] **Step 4: Record the restart and hook-trust signals.** Repin to `v0.9.0`, run the refresh commands from spec step 4, and record the exact restart text each host prints. Start one session per host and record whether it asks to trust hooks again.
- [ ] **Step 5: Write `docs/host-capabilities.md`.** Make a table with columns host | action | automatic, needs confirmation, or manual | command | evidence (version tested, date). Update the spec's Evidence table to point at it. State the rule that the minimum supported version is the oldest version tested here.
- [ ] **Step 6: Commit** — `docs: record native plugin capability matrix`

### Task 2: Hermes launcher-shaped registration spike

**Files:**
- Modify: `docs/host-capabilities.md`

**Interfaces:**
- Produces: whether `hermes mcp list` shows command and args (this decides the phase 3 ownership check), and which replacement sequence works.

- [ ] **Step 1: Prepare the package.** Run `npm pack` and extract it into `<scratch>/dir with spaces/package`. Point `HERMES_HOME` at a fresh scratch directory (the TESTING.md Scenario 9 recipe).
- [ ] **Step 2: Register in launcher shape.** Run `hermes mcp add breadcrumbs --command node --env PROJECT_PROGRESS_ROOTS=<scratch> --args "<scratch>/dir with spaces/package/dist/src/cli.js" mcp`. Then run `hermes mcp test breadcrumbs`. Expected: the test passes, listing six tools.
- [ ] **Step 3: Record the visible fields.** Record what `hermes mcp list` prints for the entry: name, enabled, and whether command and args are visible.
- [ ] **Step 4: Try both replacement orders and record which works.**
  - (a) Run `hermes mcp add` again over the existing name.
  - (b) Run `hermes mcp remove breadcrumbs`, then `add`.
- [ ] **Step 5: Reinstall the skill at a different tag.** Run `hermes skills install <tagged skill url for v0.8.1> --name breadcrumbs --yes` over the existing skill, then record the result. Repeat with uninstall followed by install.
- [ ] **Step 6: Commit** the Hermes rows in `docs/host-capabilities.md` — `docs: record Hermes registration and replacement behavior`

---

## Phase 2 — Install and launch

### Task 3: Installation home and `state.json`

**Files:**
- Create: `src/install-home.ts`
- Modify: `tests/setup.ts` (set `BREADCRUMBS_HOME` to a temp dir and restore it after, mirroring `AWESOME_PROGRESS_TRACKER_HOME`)
- Test: `tests/install-home.test.ts`

**Interfaces:**
- Produces:
  ```ts
  import type { AgentTarget } from "./cli.js"; // "claude" | "codex" | "hermes"
  export type Component = "bootstrap" | "mcp" | "skill" | "plugin";
  export type Owner = "managed-file" | "host-registration" | "native-plugin";
  export interface Integration {
    host: AgentTarget; profile: string; scope: "user"; component: Component; owner: Owner;
    digest?: string;            // sha256 of a skill copy Breadcrumbs wrote
    lastVerified?: { version: string; at: string; outcome: "ok" | "restart-required" | "failed"; action?: string };
  }
  export interface InstallState { schema: 1; active: string; previous?: string; operationId: string; integrations: Integration[] }
  export interface HomePaths { root: string; bin: string; launcher: string; state: string; pending: string; versions: string; backups: string; release(version: string): string }
  export function resolveInstallHome(options?: { breadcrumbsHome?: string; homeDir?: string; env?: NodeJS.ProcessEnv }): string
  export function homePaths(root: string): HomePaths
  export type StateRead = { kind: "missing" } | { kind: "ok"; state: InstallState } | { kind: "unreadable"; reason: string };
  export async function readInstallState(root: string): Promise<StateRead>
  export async function writeInstallState(root: string, state: InstallState): Promise<boolean> // false when content is unchanged
  export function enroll(state: InstallState, integration: Integration): InstallState
  export function profileId(host: AgentTarget, homeDir: string, env?: NodeJS.ProcessEnv): string
  ```
  Callers hold `enqueueWrite(paths.state, …)` around the read, modify and write sequence. `writeInstallState` itself takes no lock.

- [ ] **Step 1: Write the failing tests** in `tests/install-home.test.ts`:
  - `resolveInstallHome({ breadcrumbsHome: "X" })` returns `X`. `{ env: { BREADCRUMBS_HOME: "Y" }, homeDir: "H" }` returns `Y`. `{ env: {}, homeDir: "H" }` returns `path.join("H", ".breadcrumbs")`.
  - `homePaths(r).launcher === path.join(r, "bin", "launcher.mjs")` and `.release("0.10.0") === path.join(r, "versions", "0.10.0")`.
  - A missing file gives `{ kind: "missing" }`.
  - Write then read round-trips. A second `writeInstallState` with an equal state returns `false` and leaves the mtime unchanged.
  - `"{not json"`, `{ "schema": 2, … }` and `{ "schema": 1 }` with no `active` each give `kind: "unreadable"`. In each case `writeInstallState` rejects with `/state\.json.*left unchanged/` and the file bytes are identical afterwards.
  - `enroll` replaces an entry with the same `host`, `profile`, `scope` and `component`, and appends otherwise.
  - `profileId("claude", "H")` is `"H/.claude"` (forward slashes) and `profileId("codex", "H")` is `"H/.codex"`. `profileId("hermes", "H", { HERMES_HOME: "Z" })` is `"Z"`, and `"active"` when `HERMES_HOME` is unset. Hermes resolves its own profile ([glossary](../../glossary.md)).
- [ ] **Step 2: Run** `npx vitest run tests/install-home.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/install-home.ts`.** Validation accepts `schema === 1`, an `active` matching `/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/`, a string `operationId` and an array `integrations`. Write with `writeTextAtomic` as `JSON.stringify(state, null, 2) + "\n"`, compared first against the current bytes.
- [ ] **Step 4: Run** the same command, then `npm run build` (CI requires committed `dist/` to match a clean build). Expected: PASS.
- [ ] **Step 5: Commit** `src/`, `dist/` and tests — `feat: add installation home and state file`

### Task 4: Release copy, launcher and shims

**Files:**
- Create: `src/launcher.ts` (compiles to the committed `dist/src/launcher.js`; must import only `node:*` modules)
- Create: `src/install-release.ts`
- Modify: `dist/` (run `npm run build`; CI checks that two clean builds match)
- Test: `tests/install-release.test.ts`

**Interfaces:**
- Consumes: `homePaths`, `readInstallState`, `writeInstallState` (Task 3); `enqueueWrite`, `writeTextAtomic` (`src/fs-util.ts`); `sha256` (`src/hash.ts`); `PACKAGE_ROOT`, `PACKAGE_VERSION` (`src/package.ts`); `runCli` (`src/cli.ts`, already exported).
- Produces:
  ```ts
  export interface InstallReleaseResult { root: string; version: string; activeVersion: string; changed: string[] }
  export async function ensureInstalled(options: { root: string; packageRoot?: string; version?: string }): Promise<InstallReleaseResult>
  export const SHIM_NAMES = ["breadcrumbs", "awesome-progress-tracker", "project-progress"] as const;
  ```
  The launcher behaves as follows:
  - Home is `dirname(dirname(<own path>))`.
  - It reads `state.json`, validates it with the same rules as Task 3 (duplicated inline, since the launcher is standalone), and `import(pathToFileURL(<root>/versions/<active>/dist/src/cli.js).href)`.
  - It sets `process.exitCode = await runCli(process.argv.slice(2))`.
  - On any failure it writes `Breadcrumbs launcher: <reason>` plus the reinstall command (the `releases/latest/download/breadcrumbs.tgz` bootstrap from the spec) to stderr, and exits 1.
  - It never falls back to another directory.
  - It declares `const LAUNCHER_CONTRACT = 1;`, which phase 3 will compare.

- [ ] **Step 1: Write the failing tests** in `tests/install-release.test.ts`, each using a temp root whose path contains a space:
  - `ensureInstalled({ root })` on an empty root creates `versions/<PACKAGE_VERSION>/package.json` with that version, `versions/<v>/release.json` (`{ version, files: { "<posix relpath>": "<sha256>" } }` covering every copied file), `bin/launcher.mjs` identical to `dist/src/launcher.js`, the six shims, and `state.json` with `active === PACKAGE_VERSION` and `integrations: []`. `changed` lists all of them.
  - A second call returns `changed: []`, and the mtimes are unchanged.
  - A pre-created `versions/.staging-x/partial.txt` is gone after the call, and `active` is still the copied version.
  - A state with `active: "0.0.1"` and an existing `versions/0.0.1` returns `activeVersion: "0.0.1"`, does not copy, and leaves state, launcher and shims untouched.
  - An unreadable `state.json` rejects, and the file is unchanged.
  - The launcher works as a standalone file:
    - Copy only `bin/launcher.mjs` and the release into the temp root, then run `execFileSync(process.execPath, [launcher, "help"], { cwd: os.tmpdir() })`. The output contains `Usage:`.
    - Run `[launcher, "mcp"]` with an `initialize` request on stdin. The response has `serverInfo.version === PACKAGE_VERSION`.
    - With `state.json` deleted, the exit code is 1, stdout is empty, and stderr matches `/^Breadcrumbs launcher: /`.
  - The `.cmd` shim content is `@node "%~dp0launcher.mjs" %*\r\n`. The POSIX shim is `#!/bin/sh\nexec node "$(dirname "$0")/launcher.mjs" "$@"\n` with mode `0o755` on POSIX.
- [ ] **Step 2: Run** `npx vitest run tests/install-release.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `src/launcher.ts`** as specified above.
- [ ] **Step 4: Implement `ensureInstalled` in `src/install-release.ts`.** Do the whole operation inside `enqueueWrite(paths.state, …)`:
  1. Remove `versions/.staging-*`.
  2. If the state is ok and `active !== version`, return without changes.
  3. If `versions/<v>/release.json` is missing, copy `package.json` plus every existing entry of the package's `files` list into `versions/.staging-<random>/` with `fs.cp(..., { recursive: true })`. Write `release.json` last, then `fs.rename` to `versions/<v>`.
  4. Write the launcher and shims only when their bytes differ (`writeTextAtomic`, then `chmod 0o755` for POSIX shims).
  5. Create the state when it is missing.
- [ ] **Step 5: Run `npm run build`**, then the test file. Expected: PASS. `git status dist` shows only `dist/src/launcher.js` and `dist/src/install-release.js` added.
- [ ] **Step 6: Commit** — `feat: install release and launcher into the Breadcrumbs home`

### Task 5: Managed integrations use the launcher

**Files:**
- Modify: `src/file-install.ts` (`bootstrapBlock`, `managedSpec`, `mcpServerConfig`, `codexMcpBlock`, `editBlock`, `editServers`, `changeManagedFiles`)
- Modify: `src/hermes.ts` (`installHermes` add arguments)
- Modify: `src/cli.ts` (`InstallOptions` gains `launcher?: string` and `breadcrumbsHome?: string`; `installAgent` calls `ensureInstalled` for user scope and passes `homePaths(root).launcher` down)
- Test: `tests/mcp/cli.test.ts` (existing install tests), `tests/file-install-launcher.test.ts`

**Interfaces:**
- Consumes: `ensureInstalled`, `homePaths`, `resolveInstallHome` (Tasks 3–4).
- Produces: `type LaunchSpec = { kind: "npx"; spec: string } | { kind: "launcher"; path: string }` (module-private). User scope always writes `{ kind: "launcher", path: options.launcher }`. Project scope writes `{ kind: "npx", spec: PACKAGE_SPEC }`.

- [ ] **Step 1: Write the failing tests** in `tests/file-install-launcher.test.ts`, with `launcher = "C:\\Users\\Jane Doe\\.breadcrumbs\\bin\\launcher.mjs"` passed explicitly:
  - Claude `~/.claude.json` gets `mcpServers.breadcrumbs` deep-equal to `{ type: "stdio", command: "node", args: [launcher, "mcp"], env: { PROJECT_PROGRESS_ROOTS: roots } }`.
  - The Codex `config.toml` block contains `command = "node"` and `args = [${JSON.stringify(launcher)}, "mcp"]`, and a TOML parse of that line (via `JSON.parse` of the array) returns the launcher path unchanged.
  - The bootstrap block contains `` `node "${launcher}" init . --project "<project name>"` `` and `` `node "${launcher}" state set . --state opted-out` ``, and no `npx`.
  - Each v0.9.0 fixture (MCP JSON with `releasePackage("0.9.0")`, the Codex TOML block and the bootstrap block, captured as literal strings from the current generators before Step 3 changes them) is rewritten to the launcher form. A copy with one extra character in the block rejects with `/modified/`.
  - Re-running install with the same launcher writes nothing. Running it with a different launcher path rewrites the entries (the home moved).
  - `uninstall` removes launcher-form entries.
  - The project scope `.mcp.json` still uses `npx -y PACKAGE_SPEC mcp`.
  - Hermes, using the existing fake `commandRunner` pattern from `tests/mcp/cli.test.ts`: the `mcp add` argv equals `["mcp","add","breadcrumbs","--command","node","--env",`PROJECT_PROGRESS_ROOTS=${roots}`,"--args",launcher,"mcp"]`.
- [ ] **Step 2: Run** `npx vitest run tests/file-install-launcher.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `managedSpec` returns a `LaunchSpec` and accepts the npx forms it accepts today plus `{ kind: "launcher" }` for any absolute path whose last two segments are `bin/launcher.mjs`.
  - Recognize the bootstrap's launcher form with `/node "(.+?)" init \. --project/`.
  - Recognize the TOML's launcher form with `/^args = \[("(?:[^"\\]|\\.)*"), "mcp"\]$/m` followed by `JSON.parse`.
  - Keep the full template-equality check for every form.
- [ ] **Step 4: Update `tests/mcp/cli.test.ts`** expectations that assert `npx` in user-scope output. They now rely on `BREADCRUMBS_HOME` from `tests/setup.ts`.
- [ ] **Step 5: Run** `npm test` and `npm run typecheck`. Expected: all PASS.
- [ ] **Step 6: Run `npm run build` and commit** — `feat: point managed integrations at the Breadcrumbs launcher`

### Task 6: Host detection and install plan

**Files:**
- Create: `src/install-plan.ts`
- Modify: `src/file-install.ts` (export `claudePluginInstalled`, extended to return `{ installed: boolean; version?: string }`; update its one caller)
- Test: `tests/install-plan.test.ts`

**Interfaces:**
- Consumes: `fileProviderStatus` (`src/file-install.ts`), `hermesStatus` (`src/hermes.ts`), `CommandRunner` (`src/cli.ts`), the Task 1 signals.
- Produces:
  ```ts
  export type HostName = AgentTarget | "gemini" | "antigravity";
  export interface Detection { host: HostName; detected: boolean; supported: boolean; native?: { version?: string }; managed: boolean }
  export async function detectHosts(options: { homeDir: string; commandRunner: CommandRunner; env?: NodeJS.ProcessEnv }): Promise<Detection[]>
  export interface PlanRow { index: number; host: HostName; selectable: boolean; selected: boolean; action: string; note?: string }
  export function planInstall(detections: Detection[], selection: { all?: boolean; agent?: AgentTarget; interactive: boolean }): PlanRow[]
  export function renderPlan(rows: PlanRow[], root: string, launcher: string): string
  export function findOnPath(name: string, env?: NodeJS.ProcessEnv): string | undefined
  ```

- [ ] **Step 1: Write the failing tests** in `tests/install-plan.test.ts`. `planInstall` is pure, so give it detection fixtures. Expected outcomes:

  | Setup | Expected |
  | --- | --- |
  | Interactive, no flags | Every detected supported host is selected. Gemini and Antigravity are listed with `selectable: false` and `action: "Not yet supported"`. |
  | Not interactive, no flags | Only `claude` is selected, even when Claude Code is undetected (today's default). |
  | `agent: "codex"` | Only Codex is selected. |
  | `all: true` | Every detected supported host is selected. Undetected hosts are not. |
  | Native plugin present | `action: "Coordinate through Claude Code"`. |
  | Native plugin and managed integration both present | Adds `note: "Duplicate: managed integration left unchanged"`. |
  | Managed only | `"Update managed integration"`. |
  | Neither, Claude Code or Codex | `"Install bootstrap and MCP"`. |
  | Neither, Hermes | `"Install skill and MCP"`. |

  Two more cases:
  - `renderPlan` output contains the `Home` and `Launcher` lines from the spec's picker example.
  - `detectHosts` against a temp home with a fake runner:
    - Claude Code is detected via `.claude/`, and its native version comes from `installed_plugins.json`.
    - Codex is native via the `config.toml` plugin table, with its version taken from the cache directory name.
    - Hermes is detected when `hermes --version` succeeds and is absent when it throws.
    - Gemini CLI and Antigravity are detected through `findOnPath` with a stubbed `PATH` containing fake `gemini` and `agy` files.
- [ ] **Step 2: Run** `npx vitest run tests/install-plan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `findOnPath` walks `env.PATH` split on `path.delimiter`. On Windows it also tries each `PATHEXT` extension. The order of rows is claude, codex, hermes, gemini, antigravity.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `feat: detect hosts and plan installation`

### Task 7: Install command wiring, PATH guidance, status and doctor

**Files:**
- Modify: `src/cli.ts` (`parseArgs` gains `--all`; the `install` and `install-mcp` branch of `runCli`; the `uninstall` user-scope branch; `status`; `runDoctor`; `helpText`)
- Test: `tests/mcp/cli.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 3–6.
- Produces: `export async function installSelected(options: { homeDir?: string; breadcrumbsHome?: string; agent?: AgentTarget; all?: boolean; interactive: boolean; prompt?: (text: string) => Promise<string>; roots?: string; mcpOnly?: boolean; commandRunner?: CommandRunner }): Promise<{ rows: PlanRow[]; results: { host: AgentTarget; ok: boolean; message: string }[] }>`

- [ ] **Step 1: Write the failing tests** in `tests/mcp/cli.test.ts`:
  - `parseArgs(["install", "--all"]).all === true`.
  - `installSelected({ interactive: false })` with no `prompt` never calls a prompt, installs Claude Code's managed integration, and enrolls `bootstrap` and `mcp` with owner `managed-file`.
  - With an `installed_plugins.json` fixture showing the native plugin, `installSelected({ interactive: false, agent: "claude" })` enrolls `{ component: "plugin", owner: "native-plugin" }` and writes neither `CLAUDE.md` nor `.claude.json`.
  - `interactive: true` with `prompt` resolving `""` applies the defaults. `"q"` returns no results and writes no state or config. `"2"` selects only row 2.
  - A Hermes failure, with a fake runner that throws on `mcp add`, gives that host `ok: false` while Claude Code still succeeds. `runCli` returns 1 in that case.
  - For each of `SHIM_NAMES`, when `findOnPath(name)` returns a path outside `<home>/bin`, the output names that resolved path and says it was left unchanged. When `breadcrumbs` does not resolve to `<home>/bin`, the output contains the PATH command for the platform:
    - Windows: `[Environment]::SetEnvironmentVariable("Path", "<bin>;" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")`.
    - POSIX: `export PATH="<bin>:$PATH"` with the instruction to add it to the shell profile.
  - When `<home>/bin` is already first on `PATH`, no PATH text appears.
  - `status` prints `install_home:`, `active_version:` and one `enrolled: <host> <component> <owner>` line per integration.
  - `doctor` includes a `launcher` check. It is `ok` when the state is readable, the launcher exists, and every `release.json` hash matches. It fails when one file in `versions/<active>/` is altered.
  - `uninstall -g codex` (user scope) removes Codex entries from `state.json` and leaves `versions/` and `bin/` in place.
- [ ] **Step 2: Run** `npx vitest run tests/mcp/cli.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `installSelected` and the CLI branch.**
  1. Run `ensureInstalled` (except for project scope).
  2. Run `detectHosts` then `planInstall`.
  3. If interactive, print `renderPlan`, then `prompt("Enter to apply, numbers to choose (e.g. 1,3), q to cancel: ")`.
  4. For each selected row, either enroll the native plugin or call `installAgent`.
  5. Enroll the results under the state lock. Codex `skill` entries get `digest: sha256(skill)`.
  6. Print the results, restart lines and PATH guidance.

  `interactive` is `process.stdin.isTTY && process.stdout.isTTY && !parsed.agent && !parsed.all`. The prompt uses `node:readline/promises`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Run `npm run build` and commit** — `feat: guided install with host selection and launcher status`

### Task 8: Packed-release acceptance

**Files:**
- Modify: `tests/plugin/distribution.test.ts`

**Interfaces:**
- Consumes: the packed CLI, `dist/src/launcher.js`.

- [ ] **Step 1: Extend the existing test.**
  - Assert that `packed.files` contains `dist/src/launcher.js`.
  - Change the install call to run with `BREADCRUMBS_HOME` unset, so the home resolves to `<home>/.breadcrumbs`. `home` already contains a space via `"breadcrumbs release "`.
  - After `install -g codex`, assert that `<home>/.breadcrumbs/bin/launcher.mjs` exists and that `<home>/.codex/config.toml` contains `JSON.stringify(launcher)`.
  - Then remove `<dir>/node_modules` and the npm cache (`npm_config_cache`).
  - Run the MCP handshake and tools assertions through `execFileSync(process.execPath, [launcher, "mcp"], { cwd: project, env: { ...env, npm_config_offline: "true" } })`, from a cwd other than `dir`. The serverInfo version must equal `pkg.version`, with six tools.
  - Run `[launcher, "status", "-g", "codex"]` and check that it reports `active_version: ${pkg.version}`.
- [ ] **Step 2: Run** `npx vitest run tests/plugin/distribution.test.ts`. Expected: PASS on Windows locally. CI covers Ubuntu.
- [ ] **Step 3: Commit** — `test: verify offline launcher start from the packed release`

### Task 9: Release process for the bootstrap asset and `stable` branch

**Files:**
- Modify: `AGENTS.md` (Release Process step 5), `RELEASE_CHECKLIST.md`, `README.md` (install section: the bootstrap command, the PATH note, and that `install -g claude` enrolls an existing native plugin instead of duplicating it)
- Test: `tests/plugin/documentation.test.ts` (only if it pins README commands; update expectations)

- [ ] **Step 1: Release Process step 5.** For stable releases, also attach an identical `breadcrumbs.tgz` and list it in `SHA256SUMS`, and verify that both digests match. After CI passes on the tagged commit, fast-forward `stable` to the tag with `git push origin vX.Y.Z^{commit}:refs/heads/stable`. Never move `stable` for a release candidate.
- [ ] **Step 2: `RELEASE_CHECKLIST.md`.** Add check rows for both assets, the digest match, and `git ls-remote origin stable` equal to the tag's commit.
- [ ] **Step 3: `README.md`.** Add the first-install command from the spec and the PATH guidance sentence. Native plugin instructions use `https://github.com/AndriiLavrekha/breadcrumbs.git#stable` (Claude Code) and `--ref stable` (Codex). This README change ships with the v0.10.0 release commit; `stable` is created by Step 1's procedure at that release, never earlier.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** — `docs: release the bootstrap asset and stable branch`
