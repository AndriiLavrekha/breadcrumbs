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
- Never call `ensureInstalled`, `installAgent` or `changeManagedFiles` while holding `enqueueWrite(paths.state, …)`. `enqueueWrite` chains on the previous promise for the same key (`src/fs-util.ts`), so a nested call on `paths.state` deadlocks in-process.
- Tests never touch real profiles: pass a temp `homeDir` and a fake `commandRunner`, and stub `HOME` and `USERPROFILE` with `vi.stubEnv` around any `runCli(["install", …])` call.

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

- [x] **Step 1: Set up disposable homes.** Use a scratch directory outside `%TEMP%` for `CODEX_HOME` (Codex refuses helper binaries under the system temp dir), plus a separate `CLAUDE_CONFIG_DIR`. Never use the real profiles.
- [x] **Step 2: Install the native plugin in each.** Use `claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#v0.8.1` then `claude plugin install breadcrumbs@breadcrumbs`. Use `codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref v0.8.1` then `codex plugin add breadcrumbs@breadcrumbs`.
- [x] **Step 3: Record the offline signals.** For each host, record the file and key that prove "installed", "enabled" and "version" without running the host CLI. Expected: Claude `plugins/installed_plugins.json` → `plugins["breadcrumbs@breadcrumbs"][].version` and `installPath`; Codex `config.toml` `[plugins."breadcrumbs@breadcrumbs"] enabled = true` and `plugins/cache/breadcrumbs/breadcrumbs/<version>/`.
- [ ] **Step 4: Record the restart and hook-trust signals.** Repin to `v0.9.0`, run the refresh commands from spec step 4, and record the exact restart text each host prints. Start one session per host and record whether it asks to trust hooks again.
- [x] **Step 5: Write `docs/host-capabilities.md`.** Make a table with columns host | action | automatic, needs confirmation, or manual | command | evidence (version tested, date). Update the spec's Evidence table to point at it. State the rule that the minimum supported version is the oldest version tested here.
- [x] **Step 6: Commit** — `docs: record native plugin capability matrix`

### Task 2: Hermes launcher-shaped registration spike

**Files:**
- Modify: `docs/host-capabilities.md`

**Interfaces:**
- Produces: whether `hermes mcp list` shows command and args (this decides the phase 3 ownership check), and which replacement sequence works.

- [x] **Step 1: Prepare the package.** Run `npm pack` and extract it into `<scratch>/dir with spaces/package`. Point `HERMES_HOME` at a fresh scratch directory (the TESTING.md Scenario 9 recipe).
- [x] **Step 2: Register in launcher shape.** Run `hermes mcp add breadcrumbs --command node --env PROJECT_PROGRESS_ROOTS=<scratch> --args "<scratch>/dir with spaces/package/dist/src/cli.js" mcp`. Then run `hermes mcp test breadcrumbs`. Expected: the test passes, listing six tools.
- [x] **Step 3: Record the visible fields.** Record what `hermes mcp list` prints for the entry: name, enabled, and whether command and args are visible.
- [x] **Step 4: Try both replacement orders and record which works.**
  - (a) Run `hermes mcp add` again over the existing name.
  - (b) Run `hermes mcp remove breadcrumbs`, then `add`.
- [x] **Step 5: Reinstall the skill at a different tag.** Run `hermes skills install <tagged skill url for v0.8.1> --name breadcrumbs --yes` over the existing skill, then record the result. Repeat with uninstall followed by install.
- [x] **Step 6: Commit** the Hermes rows in `docs/host-capabilities.md` — `docs: record Hermes registration and replacement behavior`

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

- [x] **Step 1: Write the failing tests** in `tests/install-home.test.ts`:
  - `resolveInstallHome({ breadcrumbsHome: "X" })` returns `X`. `{ env: { BREADCRUMBS_HOME: "Y" }, homeDir: "H" }` returns `Y`. `{ env: {}, homeDir: "H" }` returns `path.join("H", ".breadcrumbs")`.
  - `homePaths(r).launcher === path.join(r, "bin", "launcher.mjs")` and `.release("0.10.0") === path.join(r, "versions", "0.10.0")`.
  - A missing file gives `{ kind: "missing" }`.
  - Write then read round-trips. A second `writeInstallState` with an equal state returns `false` and leaves the mtime unchanged.
  - `"{not json"`, `{ "schema": 2, … }` and `{ "schema": 1 }` with no `active` each give `kind: "unreadable"`. In each case `writeInstallState` rejects with `/state\.json.*left unchanged/` and the file bytes are identical afterwards.
  - `enroll` replaces an entry with the same `host`, `profile`, `scope` and `component`, and appends otherwise.
  - `profileId("claude", "H")` is `"H/.claude"` (forward slashes) and `profileId("codex", "H")` is `"H/.codex"`. `profileId("hermes", "H", { HERMES_HOME: "Z" })` is `"Z"`, and `"active"` when `HERMES_HOME` is unset. Hermes resolves its own profile ([glossary](../../glossary.md)).
- [x] **Step 2: Run** `npx vitest run tests/install-home.test.ts`. Expected: FAIL (module not found).
- [x] **Step 3: Implement `src/install-home.ts`.** `homeDir` defaults to `env.HOME ?? env.USERPROFILE`, the same lookup as `homeDirectory()` in `src/cli.ts`, so the CLI and the home agree. Validation accepts `schema === 1`, an `active` matching `/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/`, a string `operationId` and an array `integrations`. Write with `writeTextAtomic` as `JSON.stringify(state, null, 2) + "\n"`, compared first against the current bytes. Create the root directory first. `operationId` is set once, when Task 4 creates the state (`crypto.randomUUID()`). Nothing in phase 2 changes it or sets `lastVerified`, so repeated installs produce identical bytes.
- [x] **Step 4: Run** the same command, then `npm run build` (CI requires committed `dist/` to match a clean build). Expected: PASS.
- [x] **Step 5: Commit** `src/`, `dist/` and tests — `feat: add installation home and state file`

### Task 4: Release copy, launcher and shims

**Files:**
- Create: `src/launcher.ts` (compiles to the committed `dist/src/launcher.js`; must import only `node:*` modules)
- Create: `src/install-release.ts`
- Modify: `dist/` (run `npm run build`; CI checks that two clean builds match)
- Test: `tests/install-release.test.ts`

**Interfaces:**
- Consumes: `homePaths`, `readInstallState`, `writeInstallState` (Task 3); `enqueueWrite`, `writeTextAtomic` (`src/fs-util.ts`); `createHash` (`node:crypto`; `sha256` in `src/hash.ts` hashes strings only); `PACKAGE_ROOT`, `PACKAGE_VERSION` (`src/package.ts`). `install-release.ts` must not import `src/cli.ts`, because `cli.ts` imports it. The launcher reaches the already-exported `runCli` only through its dynamic `import()`. Importing `cli.js` does not start the CLI, because its bottom guard compares `import.meta.url` with `process.argv[1]`, which is the launcher.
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
  - If reading or validating the state fails, if the `import()` fails, or if the module has no `runCli` function, it writes `Breadcrumbs launcher: <reason>` plus the reinstall command (the `releases/latest/download/breadcrumbs.tgz` bootstrap from the spec) to stderr and sets `process.exitCode = 1`.
  - If `runCli` rejects (unknown command, bad flag, failed install), it writes only the error message to stderr and sets exit code 1, exactly like the guard at the bottom of `src/cli.ts`. There is no launcher prefix and no reinstall hint.
  - It never falls back to another directory.
  - It declares `const LAUNCHER_CONTRACT = 1;`, which phase 3 will compare.

- [x] **Step 1: Write the failing tests** in `tests/install-release.test.ts`, each using a temp root whose path contains a space:
  - `ensureInstalled({ root })` on an empty root creates `versions/<PACKAGE_VERSION>/package.json` with that version, `versions/<v>/release.json` (`{ version, files: { "<posix relpath>": "<sha256>" } }` covering every copied file), `bin/launcher.mjs` identical to `dist/src/launcher.js`, the six shims, and `state.json` with `active === PACKAGE_VERSION` and `integrations: []`. `changed` lists all of them.
  - A second call returns `changed: []`, and the mtimes are unchanged.
  - A pre-created `versions/.staging-x/partial.txt` is gone after the call, and `active` is still the copied version.
  - A state with `active: "0.0.1"` and an existing `versions/0.0.1` returns `activeVersion: "0.0.1"`, does not copy, and leaves state, launcher and shims untouched.
  - An unreadable `state.json` rejects, and the file is unchanged.
  - The launcher works as a standalone file. After `ensureInstalled({ root })`, run each case with `spawnSync(process.execPath, [launcher, …], { cwd: os.tmpdir() })`:
    - `[launcher, "help"]` exits 0 and its stdout contains `Usage:`.
    - Run `[launcher, "mcp"]` with an `initialize` request on stdin. The response has `serverInfo.version === PACKAGE_VERSION`.
    - `[launcher, "bogus"]` exits 1. Its stderr contains `Unknown command: bogus` and does not contain `Breadcrumbs launcher:`.
    - With `state.json` deleted, the exit code is 1, stdout is empty, and stderr matches `/^Breadcrumbs launcher: /`.
  - The `.cmd` shim content is `@node "%~dp0launcher.mjs" %*\r\n`. The POSIX shim is `#!/bin/sh\nexec node "$(dirname "$0")/launcher.mjs" "$@"\n` with mode `0o755` on POSIX.
- [x] **Step 2: Run** `npx vitest run tests/install-release.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement `src/launcher.ts`** as specified above.
- [x] **Step 4: Implement `ensureInstalled` in `src/install-release.ts`.** Do the whole operation inside `enqueueWrite(paths.state, …)`:
  1. Read the state. If it is `unreadable`, throw the Task 3 message before any write.
  2. Remove `versions/.staging-*` (a missing `versions/` is fine).
  3. If the state is ok and `active !== version`, return without changes.
  4. If `versions/<v>/release.json` is missing:
     - Remove any `versions/<v>` left without it. That directory is an incomplete release, and `rename` cannot replace a non-empty directory.
     - Copy `package.json` plus every existing entry of the package's `files` list into `versions/.staging-<random>/` with `fs.cp(..., { recursive: true })`.
     - Write `release.json` last, hashing each file's raw bytes with `createHash("sha256")` and leaving `release.json` itself out.
     - `fs.rename` the staging directory to `versions/<v>`, retrying on `EPERM`, `EACCES` or `EBUSY` every 100 ms for up to 2 s (Windows antivirus briefly holds new directories), then failing with the original error.
  5. Create `bin/`. Then write the launcher (copied from `<packageRoot>/dist/src/launcher.js`) and the shims, each only when its bytes differ. Use `writeTextAtomic`, which creates files with mode `0o600`, then `chmod 0o755` the POSIX shims.
  6. Create the state when it is missing: `{ schema: 1, active: version, operationId: randomUUID(), integrations: [] }`.
- [x] **Step 5: Run `npm run build`**, then the test file. Expected: PASS. `git status dist` shows only `dist/src/launcher.js` and `dist/src/install-release.js` added.
- [x] **Step 6: Commit** — `feat: install release and launcher into the Breadcrumbs home`

### Task 5: Managed integrations use the launcher

**Files:**
- Modify: `src/file-install.ts` (`bootstrapBlock`, `managedSpec`, `mcpServerConfig`, `codexMcpBlock`, `editBlock`, `editServers`, `changeManagedFiles`)
- Modify: `src/hermes.ts` (`installHermes` add arguments)
- Modify: `src/cli.ts` (`InstallOptions` gains `launcher?: string`, `breadcrumbsHome?: string` and `skillSource?: string`. `skillSource` is the package root that `changeManagedFiles` reads the Codex `SKILL.md` from, and defaults to `PACKAGE_ROOT`. It keeps the copy equal to the active release when the installer is a different version. For user scope, `installAgent` uses `options.launcher` when it is set, which tests and `installSelected` do after running `ensureInstalled` themselves. Otherwise it runs `ensureInstalled({ root: resolveInstallHome(...) })` and passes `homePaths(root).launcher` down)
- Test: `tests/mcp/cli.test.ts` (existing install tests), `tests/file-install-launcher.test.ts`

**Interfaces:**
- Consumes: `ensureInstalled`, `homePaths`, `resolveInstallHome` (Tasks 3–4).
- Produces: `type LaunchSpec = { kind: "npx"; spec: string } | { kind: "launcher"; path: string }` (module-private). User scope always writes `{ kind: "launcher", path: options.launcher }`. Project scope writes `{ kind: "npx", spec: PACKAGE_SPEC }`.

- [x] **Step 1: Write the failing tests** in `tests/file-install-launcher.test.ts`. Each uses a temp `homeDir` and passes `launcher = "C:\\Users\\Jane Doe\\.breadcrumbs\\bin\\launcher.mjs"` explicitly, on every platform:
  - Claude `~/.claude.json` gets `mcpServers.breadcrumbs` deep-equal to `{ type: "stdio", command: "node", args: [launcher, "mcp"], env: { PROJECT_PROGRESS_ROOTS: roots } }`.
  - The Codex `config.toml` block contains `command = "node"` and `args = [${JSON.stringify(launcher)}, "mcp"]`, and a TOML parse of that line (via `JSON.parse` of the array) returns the launcher path unchanged.
  - The bootstrap block contains `` `node "${launcher}" init . --project "<project name>"` `` and `` `node "${launcher}" state set . --state opted-out` ``, and no `npx`.
  - Each v0.9.0 fixture (MCP JSON with `releasePackage("0.9.0")`, the Codex TOML block and the bootstrap block, captured as literal strings from the current generators before Step 3 changes them) is rewritten to the launcher form. A copy with one extra character in the block rejects with `/modified/`.
  - Re-running install with the same launcher writes nothing. Running it with a different launcher path rewrites the entries (the home moved).
  - `uninstall` removes launcher-form entries.
  - The project scope `.mcp.json` still uses `npx -y PACKAGE_SPEC mcp`.
  - Hermes, using the existing fake `commandRunner` pattern from `tests/mcp/cli.test.ts`: the `mcp add` argv equals `["mcp","add","breadcrumbs","--command","node","--env",`PROJECT_PROGRESS_ROOTS=${roots}`,"--args",launcher,"mcp"]`.
- [x] **Step 2: Run** `npx vitest run tests/file-install-launcher.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - `managedSpec` returns a `LaunchSpec`. It accepts the npx forms it accepts today, plus `{ kind: "launcher" }` for a path where `path.win32.isAbsolute(p) || path.posix.isAbsolute(p)` holds and `/[\\/]bin[\\/]launcher\.mjs$/` matches. The win32 check is needed so the Windows test path is still recognized on Ubuntu CI.
  - In `editServers`, read the candidate from `args[0]` when `command === "node"`, and from `args[1]` when `command === "npx"` (today it always reads `args[1]`).
  - Recognize the bootstrap's launcher form with `/node "(.+?)" init \. --project/`.
  - Recognize the TOML's launcher form with `/^args = \[("(?:[^"\\]|\\.)*"), "mcp"\]$/m`, followed by `JSON.parse`. A parse failure is `modified(file)`.
  - Keep the full template-equality check for every form.
- [x] **Step 4: Update `tests/mcp/cli.test.ts`** expectations that assert `npx` in user-scope output. Find them with `grep -n npx`. They include:
  - the Claude bootstrap and `mcpServers` expectations (around line 609);
  - the Hermes `mcp add` argv lists (around lines 690, 746, 905 and 976). These now expect `--command node`, one `--env` value and `--args <launcher> mcp`, where `launcher = homePaths(process.env.BREADCRUMBS_HOME!).launcher`, the home set in `tests/setup.ts`.

  Leave fixtures that build a v0.9.0 npx block as input. They still exercise adoption.
- [x] **Step 5: Run** `npm test` and `npm run typecheck`. Expected: all PASS.
- [x] **Step 6: Run `npm run build` and commit** — `feat: point managed integrations at the Breadcrumbs launcher`

- [x] **Manual migration decision (2026-12-14).** Refuse pre-v0.8 `awesome-progress-tracker` blocks, MCP entries and Codex skills on Claude Code and Codex install or uninstall. Preserve legacy files and project data byte-for-byte, direct the user to migrate manually, and retain support for released Breadcrumbs templates and existing Hermes behavior.

### Task 6: Host detection and install plan

**Files:**
- Create: `src/install-plan.ts`
- Modify: `src/file-install.ts` (export `claudePluginInstalled`, extended to return `{ installed: boolean; version?: string }`; update its one caller, `fileProviderStatus`. Only entries whose `scope` is `"user"` or absent count, so a project-scoped plugin never suppresses the user-profile install)
- Test: `tests/install-plan.test.ts`

**Interfaces:**
- Consumes: `fileProviderStatus` (`src/file-install.ts`), `hermesStatus` (`src/hermes.ts`), `CommandRunner` (`src/cli.ts`), the Task 1 signals.
- Produces:
  ```ts
  export type HostName = AgentTarget | "gemini" | "antigravity";
  export interface Detection { host: HostName; detected: boolean; supported: boolean; native?: { version?: string }; managed: boolean }
  export async function detectHosts(options: { homeDir: string; commandRunner: CommandRunner; env?: NodeJS.ProcessEnv; hosts?: HostName[] }): Promise<Detection[]> // hosts limits probing; default all five
  export interface PlanRow { index: number; host: HostName; selectable: boolean; selected: boolean; action: string; note?: string }
  export function planInstall(detections: Detection[], selection: { all?: boolean; agent?: AgentTarget; interactive: boolean }): PlanRow[]
  export function renderPlan(rows: PlanRow[], root: string, launcher: string): string
  export function findOnPath(name: string, env?: NodeJS.ProcessEnv): string | undefined
  ```

- [x] **Step 1: Write the failing tests** in `tests/install-plan.test.ts`. `planInstall` is pure, so give it detection fixtures. Expected outcomes:

  | Setup | Expected |
  | --- | --- |
  | Interactive, no flags | Every detected supported host is selected. Gemini and Antigravity are listed with `selectable: false` and `action: "Not yet supported"`. |
  | Not interactive, no flags | Only `claude` is selected, even when Claude Code is undetected (today's default). |
  | `agent: "codex"` | Only Codex is selected. |
  | `all: true` | Every detected supported host is selected. Undetected hosts are not. |
  | Hermes detected with `managed: true`, interactive or `all` | `selected: false`, `selectable: false`, `action: "Already registered: left unchanged"`. A reinstall would hit the collision error (Global Constraints). The spec skips conflicting integrations for `--all` with a reason. An explicit `agent: "hermes"` still selects it. |
  | Native plugin present | `action: "Coordinate through Claude Code"` or `"Coordinate through Codex"`. |
  | Native plugin and managed integration both present | Adds `note: "Duplicate: managed integration left unchanged"`. |
  | Managed only, Claude Code or Codex | `"Update managed integration"`. |
  | Neither, Claude Code or Codex | `"Install bootstrap and MCP"`. |
  | Neither, Hermes | `"Install skill and MCP"`. |

  Two more cases:
  - `renderPlan` output contains the `Home` and `Launcher` lines from the spec's picker example.
  - `detectHosts` against a temp home with a fake runner:
    - Claude Code is detected via `.claude/`, and its native version comes from `installed_plugins.json`. The fixture's `installPath` must exist.
    - Codex is detected via `.codex/`. It is native via the `config.toml` plugin table, with its version taken from the only directory under `plugins/cache/breadcrumbs/breadcrumbs/`. With several directories, the version is undefined.
    - `hosts: ["codex"]` never calls the runner.
    - Hermes is detected when `hermes --version` succeeds and is absent when it throws.
    - Gemini CLI and Antigravity are detected through `findOnPath` with a stubbed `PATH` containing fake `gemini` and `agy` files.
- [x] **Step 2: Run** `npx vitest run tests/install-plan.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** `findOnPath` walks `env.PATH` split on `path.delimiter`. On Windows it also tries each `PATHEXT` extension. The order of rows is claude, codex, hermes, gemini, antigravity.
- [x] **Step 4: Run** the tests, `npm run typecheck`, then `npm run build`. Expected: PASS, and `dist/src/install-plan.js` and `dist/src/file-install.js` changed.
- [x] **Step 5: Commit** `src/`, `dist/` and tests — `feat: detect hosts and plan installation`

### Task 7: Install command wiring, PATH guidance, status and doctor

**Files:**
- Modify: `src/cli.ts` (`parseArgs` gains `--all`; the `install` and `install-mcp` branch of `runCli`; the `uninstall` user-scope branch; `status`; `runDoctor`; `helpText`)
- Test: `tests/mcp/cli.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 3–6.
- Produces: `export async function installSelected(options: { homeDir?: string; breadcrumbsHome?: string; agent?: AgentTarget; all?: boolean; interactive: boolean; prompt?: (text: string) => Promise<string>; roots?: string; mcpOnly?: boolean; commandRunner?: CommandRunner }): Promise<{ rows: PlanRow[]; results: { host: AgentTarget; ok: boolean; message: string }[] }>`

- [x] **Step 1: Write the failing tests** in `tests/mcp/cli.test.ts` (temp `homeDir`, fake `commandRunner`; see Global Constraints):
  - `parseArgs(["install", "--all"]).all === true`.
  - `parseArgs(["install"])` still has no `all` key, because `all?: boolean` is set only when given. This keeps the existing `toEqual` test.
  - `--all` combined with `-g` or with project scope throws before any write.
  - `installSelected({ interactive: false })` with no `prompt` never calls a prompt, installs Claude Code's managed integration, and enrolls `bootstrap` and `mcp` with owner `managed-file`.
  - With an `installed_plugins.json` fixture showing the native plugin (its `installPath` exists), `installSelected({ interactive: false, agent: "claude" })` enrolls `{ component: "plugin", owner: "native-plugin" }` and writes neither `CLAUDE.md` nor `.claude.json`.
  - `interactive: true` with `prompt` resolving `""` applies the defaults.
  - `"q"` returns no results and creates nothing under the home: no `state.json`, no `versions/` and no config.
  - `"2"` selects only row 2.
  - A number naming no row or an unselectable row rejects before any write.
  - `agent: "claude"` never calls the runner, so no `hermes` probe runs.
  - A second identical `installSelected` leaves the `state.json` mtime unchanged.
  - A Hermes failure, with a fake runner that throws on `mcp add`, gives that host `ok: false` while Claude Code still succeeds. `runCli` returns 1 in that case.
  - For each of `SHIM_NAMES`, when `findOnPath(name)` returns a path outside `<home>/bin`, the output names that resolved path and says it was left unchanged. When `breadcrumbs` does not resolve to `<home>/bin`, the output contains the PATH command for the platform:
    - Windows: `[Environment]::SetEnvironmentVariable("Path", "<bin>;" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")`.
    - POSIX: `export PATH="<bin>:$PATH"` with the instruction to add it to the shell profile.
  - When `breadcrumbs` resolves into `<home>/bin`, no PATH text appears. Compare directories case-insensitively on Windows.
  - Under npx, the running package's own `.bin` comes first on `PATH`. That is `path.join(PACKAGE_ROOT, "..", "..", ".bin")` for this scoped package. A match there is ignored, so it is never reported as another package's binary. A stubbed `PATH` holding that directory gives no collision line, but the PATH command still appears.
  - When the state's `active` differs from `PACKAGE_VERSION`, `installSelected` passes `skillSource: homePaths(root).release(active)` to `installAgent`, and the output says `Breadcrumbs <active> is already installed; integrations use it.` Afterwards, the Codex `SKILL.md` equals the active release's copy.
  - `status` prints `install_home:`, `active_version:` (`none` when `state.json` is missing) and one `enrolled: <host> <component> <owner>` line per integration.
  - `doctor` gets a `launcher` check for user scope, for all three hosts. In user scope it replaces the `npx` check, because managed entries no longer run npx. Project scope keeps the `npx` check and has no `launcher` check.
    - With `state.json` missing, the check is `ok` with the message `Breadcrumbs home is not installed`. This covers plugin-only and v0.9.0 users.
    - It is `ok` when the state is readable, the launcher exists, and every hash in the active release's `release.json` matches the file's raw bytes.
    - It fails when the state is unreadable or one file in `versions/<active>/` is altered.
  - Update these existing tests:
    - The Hermes check-name list (around line 1216) gains `launcher` between `mcp-connection` and `index`. For Claude Code and Codex, `launcher` takes the `npx` check's first position.
    - "checks npx through cmd.exe on Windows" (around line 1402) passes `scope: "project"`.
    - `install-mcp --local --verify` (around line 285) still prints `doctor_ok: true`.
  - `uninstall -g codex` (user scope) removes Codex entries from `state.json` and leaves `versions/` and `bin/` in place. An unreadable `state.json` is left byte-identical, and the output says so.
- [x] **Step 2: Run** `npx vitest run tests/mcp/cli.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement `installSelected` and the CLI branch.**
  1. Run `detectHosts`, then `planInstall`. When `agent` is given, pass `hosts: [agent]`. For `agent: "hermes"`, skip detection, because `installHermes` runs its own preflight. That keeps the existing assertion that `install-mcp -g hermes` never runs `hermes skills` (around line 324).
  2. If interactive, print `renderPlan` with `homePaths(root)` (computed, not created), then `prompt("Enter to apply, numbers to choose (e.g. 1,3), q to cancel: ")`. `q` returns before any write.
  3. Run `ensureInstalled`.
  4. For each selected row, either record the native plugin or call `installAgent` with `launcher` set. Each host's failure is caught and becomes `ok: false`.
  5. After all hosts return, take `enqueueWrite(paths.state, …)` once and enroll the successful components:
     - Claude: `bootstrap` and `mcp`.
     - Codex: `bootstrap`, `mcp` and `skill`, with `digest: sha256(<written SKILL.md text>)`.
     - Hermes: `skill` and `mcp`, with owner `host-registration`.
     - `install-mcp`: `mcp` only.
     - Native: `plugin`.

     No `lastVerified` is set.
  6. Print today's per-host lines (the existing Hermes and Claude Code/Codex messages stay unchanged), the restart lines and the PATH guidance.
  7. With `--verify`, run `runDoctor` for each successful host. Exit 1 if any doctor or host failed.

  `install --local`, `install --scope project` and `install-mcp --local` keep today's direct `installAgent` call. They do no detection, write no home and update no state. `interactive` is `process.stdin.isTTY && process.stdout.isTTY && !parsed.agent && !parsed.all`. The prompt uses `node:readline/promises`.
- [x] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [x] **Step 5: Run `npm run build` and commit** — `feat: guided install with host selection and launcher status`

### Task 8: Packed-release acceptance

**Files:**
- Modify: `tests/plugin/distribution.test.ts`

**Interfaces:**
- Consumes: the packed CLI, `dist/src/launcher.js`.

- [x] **Step 1: Extend the existing test.**
  - Assert that `packed.files` contains `dist/src/launcher.js`.
  - `env` spreads `process.env`, which carries `BREADCRUMBS_HOME` from `tests/setup.ts`. Add `delete env.BREADCRUMBS_HOME` so the home resolves to `<home>/.breadcrumbs`. `home` already contains a space via `"breadcrumbs release "`.
  - After `install -g codex`, assert that `<home>/.breadcrumbs/bin/launcher.mjs` exists and that `<home>/.codex/config.toml` contains `JSON.stringify(launcher)`.
  - Then remove `<dir>/node_modules` and the npm cache (`npm_config_cache`). From here on, `run` targets `[launcher, ...args]` with `cwd: project`, because the old `cli` path no longer exists. This applies to the existing `init`, MCP `request`, `uninstall` and `status` calls.
  - The MCP handshake and tools assertions now go through the launcher, from a cwd other than `dir`. The serverInfo version must equal `pkg.version`, with six tools.
  - Run `[launcher, "status", "-g", "codex"]` and check that it reports `active_version: ${pkg.version}`.
- [x] **Step 2: Run** `npx vitest run tests/plugin/distribution.test.ts`. Expected: PASS on Windows locally. CI covers Ubuntu.
- [x] **Step 3: Commit** — `test: verify offline launcher start from the packed release`

### Task 9: Release process for the bootstrap asset and `stable` branch

**Files:**
- Modify: `AGENTS.md` (Release Process step 5), `RELEASE_CHECKLIST.md`, `README.md` (install section: the bootstrap command, the PATH note, and that `install -g claude` enrolls an existing native plugin instead of duplicating it)
- Test: `tests/plugin/documentation.test.ts`. Its first test requires README and TESTING to contain at least one versioned `npx --allow-remote=root --package=<releasePackage(version)>` command, and only that URL. Keep the versioned fallback command in both files. The bootstrap begins `npx --yes`, so that regex does not match it. Add an assertion that README contains the spec's bootstrap command verbatim.

- [ ] **Step 1: Release Process step 5.** For stable releases, also attach an identical `breadcrumbs.tgz` and list it in `SHA256SUMS`, and verify that both digests match. After CI passes on the tagged commit, fast-forward `stable` to the tag with `git push origin vX.Y.Z^{commit}:refs/heads/stable`. Never move `stable` for a release candidate.
- [ ] **Step 2: `RELEASE_CHECKLIST.md`.** Add check rows for both assets, the digest match, and `git ls-remote origin stable` equal to the tag's commit.
- [ ] **Step 3: `README.md`.** Add the first-install command from the spec and the PATH guidance sentence. Leave the native plugin instructions unchanged on this branch. Instead, add a `RELEASE_CHECKLIST.md` row for the v0.10.0 release commit: switch them to `https://github.com/AndriiLavrekha/breadcrumbs.git#stable` (Claude Code) and `--ref stable` (Codex) only after `stable` exists (Step 1), so `main` never points at a missing ref.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** — `docs: release the bootstrap asset and stable branch`
