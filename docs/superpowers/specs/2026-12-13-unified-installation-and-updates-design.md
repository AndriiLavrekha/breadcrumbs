# Breadcrumbs unified installation and updates

- **Status** — Reviewed, 2026-12-13. Decisions accepted; open evidence listed below.
- **Milestone** — v0.10.0
- **Baseline** — [v0.9.0](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.9.0), commit `2dad1ff`
- **Decisions** — [ADR 0026](../../adr/0026-local-launcher-and-versioned-runtime.md) (local launcher and versioned runtime), [ADR 0027](../../adr/0027-stable-branch-for-native-marketplaces.md) (`stable` branch for native marketplaces)
- **Vocabulary** — **host**, **integration**, **native plugin integration** and **managed integration** as defined in the [glossary](../../glossary.md)

## The user promise

Choose your hosts once. After a new stable release, run one command from any directory.

```sh
breadcrumbs update
```

The command updates the Breadcrumbs CLI, its local runtime and every enrolled integration. It reports what changed, what stayed behind and which hosts need a restart, renewed hook approval or a manual command. It never installs or upgrades a host.

## What exists today

| Surface | v0.9.0 behavior | Consequence for updates |
| --- | --- | --- |
| [CLI](../../../src/cli.ts) | Targeted install, status, doctor and removal for Claude Code, Codex and Hermes. The default host is Claude Code. | No record of all integrations and no single update operation. |
| Native plugin integrations ([Claude Code](../../../.claude-plugin/marketplace.json), [Codex](../../../.agents/plugins/marketplace.json)) | Both marketplaces resolve the plugin as `source: "./"` on the default branch. Release candidates are committed to `main`. | A native update can install a prerelease. |
| Managed integrations ([files](../../../src/file-install.ts)) | The CLI writes recognized Markdown blocks, JSON or TOML settings and a Codex skill. MCP entries run `npx -y <versioned tarball URL> mcp`. `managedSpec` recognizes older pinned specs by complete shape. | Every update rewrites every host profile. Offline start depends on the npm cache. |
| Managed integrations ([Hermes](../../../src/hermes.ts)) | The CLI registers a tagged skill and the pinned MCP command through Hermes commands. Install rejects existing names. | Updating needs an ownership check and a reversible replacement through Hermes. |
| Gemini CLI and Antigravity | The shared skill can be installed manually. [MANUAL_TESTING.md](../../../MANUAL_TESTING.md) describes an Antigravity MCP profile. | No CLI install target. Out of scope for v0.10. |
| [Release package](../../../src/package.ts) | The version determines the GitHub archive URL. The built MCP runtime ships in the archive. | A release can be staged and launched without fetching packages at session start. |

## Scope and invariants

- **Supported hosts in v0.10:** Claude Code (native and managed), Codex (native and managed) and Hermes (managed). Gemini CLI and Antigravity appear in the picker and `status` as "not yet supported" and ship in a later minor release after phase 1 evidence.
- **Platforms:** Windows and Linux are supported and covered by CI. macOS is expected to work but is not claimed until the packed release passes a recorded manual run in `RELEASE_CHECKLIST.md`. No macOS CI in v0.10.
- One installation per OS user and environment. Windows and WSL have distinct homes, profiles and locks.
- Every managed integration runs the same active release on its next launch. Native plugin integrations may differ, and the difference is always visible.
- Install and update never initialize a project, scan for repositories, stage files or change tracking preferences. `project-progress/`, the project index, opt-outs, discovery roots, environment overrides and `~/.awesome-progress-tracker/` stay as they are.
- Preserve user edits, unrelated entries, profile boundaries and project scope. Never record credentials or copies of host profiles.
- CLI commands, hooks and MCP startup work offline after installation. No network access or update notice on MCP stdout or in a hook response.
- Existing commands, aliases and host-specific behavior remain. One host profile never gets the same MCP server, skill or hook registered twice by Breadcrumbs.
- Not in v0.10: background updater, version notices, unattended activation, automatic host installation, Hermes hooks, forced migration, per-integration version pins, npm as an update source. Cursor and Copilot are future candidates.

## User experience

### First install

Before npm publication, bootstrap from a stable-named asset on the latest GitHub release.

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install
```

After npm publication: `npx @andriilavrekha/breadcrumbs@latest install`. The unscoped npm name `breadcrumbs` belongs to another project. The current [versioned download](../../../README.md#initialize-a-project) remains the fallback.

On a terminal, install shows detected hosts, existing owners and the proposed plan.

```text
Breadcrumbs setup

[x] Claude Code    Native plugin             Coordinate through Claude Code
[x] Codex          Native plugin             Coordinate through Codex
[x] Hermes         Managed (v0.9.0)          Migrate skill and MCP
[ ] Gemini CLI     Skill detected            Not yet supported
[ ] Antigravity    Profile detected          Not yet supported

Home     C:\Users\me\.breadcrumbs
Launcher C:\Users\me\.breadcrumbs\bin\launcher.mjs
```

The user confirms the plan before any change. Detecting a host does not authorize changing it. Selecting a native plugin integration enrolls it for coordination while the host keeps ownership.

Install then prints the exact command to add `<home>/bin` to PATH. It never edits shell profiles or runs `setx`. If `breadcrumbs`, `awesome-progress-tracker` or `project-progress` already resolves to another package's binary, install reports the resolved path and leaves it. `npx … breadcrumbs update` works whether or not PATH is set.

### Commands

| Command | Contract |
| --- | --- |
| `breadcrumbs install` | On a TTY, show the picker. Without a TTY, keep the v0.9.0 Claude Code default and never prompt. |
| `breadcrumbs install --all` | Select every supported detected profile. Skip ambiguous, unsupported and conflicting integrations with a reason. |
| `breadcrumbs update` | Resolve one stable GitHub release and update every enrolled integration. A second run after success writes nothing. |
| `breadcrumbs update --check` | Report the available release, installed versions and drift. No download, no state change. |
| `breadcrumbs update --dry-run` | Show the target version, paths, host operations, conflicts and expected restarts. No writes, no host commands. |
| `breadcrumbs update --agent codex` | Repair only that integration at the active release. Never change the active release. |
| `breadcrumbs status` | Active version, enrolled integrations, owners, last verified versions and pending actions. Offline. |
| `breadcrumbs doctor` | Check launcher, package integrity, integration settings, versions and MCP connectivity. Keep `--json` and targeted checks. |
| `breadcrumbs rollback` | Restore the previous release and the managed changes of the last update. Report native plugin versions as they are; never claim a native downgrade. |
| `breadcrumbs uninstall --agent hermes` | Remove only managed components whose shape still matches. For a native plugin integration, end coordination by default. |
| `breadcrumbs uninstall` | Show the removal plan. Unattended removal of more than one integration needs explicit selection. |
| `breadcrumbs uninstall --self` | Remove `<home>` (launcher, releases, state). Never touches project data or `~/.awesome-progress-tracker/`. |

Keep `-g` as the host selector and accept `--agent` as its long form. Preserve `install-mcp`, `--roots`, `--local`, `--scope project`, `--verify` and the `awesome-progress-tracker` and `project-progress` aliases. Reject contradictory selectors before any write. A project-scoped install needs an explicit project and is not part of user-wide updates.

### Example update result

```text
Breadcrumbs 0.10.0 → 0.10.1

CLI and runtime  0.10.1 verified
Claude Code      0.10.1 installed, restart required
Codex            0.10.1 installed, review hooks on next launch
Hermes           0.10.1 verified

Update complete. Restart Claude Code and Codex to load 0.10.1.
```

A host that needs a restart has not failed. A host left behind is named with the exact command to finish it, and the exit code is nonzero.

## Architecture

### Alternatives considered

| Approach | What it solves | What remains |
| --- | --- | --- |
| Keep pinned `npx` specs and rewrite them on update | Already implemented through `managedSpec`. | Every update edits every profile. Offline start depends on the npm cache. No stable command. |
| `npm install -g <tarball>` | Stable PATH binary with little code. | Bound to the active Node version (nvm). Replaces files under running sessions. |
| Native marketplaces only | Keeps each host's trust model. | Users update each host separately. Hermes and file installs are left out. |
| **Local launcher and versioned runtime, coordinating native plugins** | Configs never change after install. Offline. Atomic activation and local rollback. One command for all hosts. | Most code: launcher contract, state, journal, retention, recovery. Accepted in [ADR 0026](../../adr/0026-local-launcher-and-versioned-runtime.md). |

### Two ownership models

```text
Installed launcher or one-time npx invocation
                |
        Resolve one stable release
                |
      +---------+--------------------------+
      |                                    |
  Local runtime (shared transaction)   Host commands (after commit)
  release, launcher, skill copies,     native plugins: Claude Code, Codex
  state.json pointer                   Hermes skill and MCP registration
      |                                    |
      +------------- Verify and report ----+
```

**Managed integrations.** MCP entries run `node <absolute path>/bin/launcher.mjs mcp`, not a shim, to avoid Windows `.cmd` spawn problems. After the first install these entries never change. Skills a host cannot load from the release are copied with a recorded digest.

**Native plugin integrations.** Use only the host's supported commands. Never edit a marketplace cache or grant hook trust. Marketplaces point at the `stable` branch ([ADR 0027](../../adr/0027-stable-branch-for-native-marketplaces.md)). If a host cannot reach the stable release, leave the plugin unchanged and report the exact manual command. A verified, named manual action satisfies the milestone; automatic success on every host is not required.

### Local layout

```text
~/.breadcrumbs/            BREADCRUMBS_HOME overrides
  bin/
    launcher.mjs           Dependency-free, carries a contract number
    breadcrumbs(.cmd)      Terminal shims; also the alias names when free
  state.json               Schema version, active and previous release, operation ID, enrolled integrations
  pending.json             Journal, present only during an operation
  versions/
    0.10.0/                Previous verified release
    0.10.1/                Active verified release
  backups/                 Managed fragments from the last operation
```

`~/.awesome-progress-tracker/`, `AWESOME_PROGRESS_TRACKER_HOME` and `PLUGIN_DATA` keep their meaning. Installation state has a different lifetime from progress data.

### Launcher contract

- Read `state.json` once per process and import the active release's CLI or MCP entry point. A running session keeps its version until the host restarts.
- If the pointer is missing, invalid or names a release that fails to start, print an actionable error and the recovery command. Never pick an arbitrary directory.
- While `pending.json` exists, launch the last committed release.
- Each update copies the launcher from the new release only when its digest differs, using a same-directory rename. A release that requires a newer launcher contract refuses to activate until the launcher is replaced.

### State and enrollment

`state.json` records one entry per **host, profile, scope and component kind**, plus the owner (managed file, host-managed registration, or native plugin by coordination). A profile can hold a native plugin integration and a managed CLI install at once; they are separate entries.

Ownership is not stored. Every run re-derives it from the integration's complete known shape:

- Managed files: the existing template-equality check in `file-install.ts`, extended to the launcher form and every released pinned-npx form.
- Native plugins: the host lists `breadcrumbs@breadcrumbs`. Breadcrumbs coordinates and never owns it.
- Hermes: the MCP command and arguments match the launcher form or a released spec, and the skill content matches some released version's content.
- Anything else: reported and left untouched. A server name or path alone never proves ownership.

Only digests of skill copies Breadcrumbs writes are stored. Keep unrelated settings and credentials out of state. If `state.json` is missing, corrupt or has a newer schema than the running CLI understands, preserve it and fall back to read-only discovery.

### Duplicate integrations

When one host profile has both a native plugin integration and a managed integration, the picker keeps the native plugin by default and offers to remove the managed copy, only if its shape matches. Unattended `update` never chooses: it reports the duplicate and leaves both.

## Update and recovery protocol

### 1. Discover and plan

Read `state.json`, inspect each enrolled destination and query host status commands. Classify each integration as unchanged, update, conflict, unavailable or manual action required. Never enroll a newly discovered host during an update.

Resolve the latest **stable** GitHub release once. Reject drafts, prereleases, malformed versions and implicit downgrades. Every managed integration gets that one version and archive digest. Offline, leave the installation usable and report that no check was possible.

### 2. Stage and verify

Download the versioned archive into a temporary directory on the home's filesystem. Verify name, `SHA256SUMS` checksum, package identity, version, launcher contract, runtime compatibility, manifests, required files and the tagged skill reference. Reject entries that escape the staging directory. Start the staged MCP server in an isolated test home and compare its handshake and tools with the expected set.

**Trust anchor:** HTTPS from GitHub plus `SHA256SUMS` from the same release. This proves the download is intact and matches the release. It does not prove who published it. No publisher signatures and no unattended activation in v0.10. Verifying GitHub artifact attestations is a later option.

### 3. Shared transaction

1. Take the installation-wide writer lock ([ADR 0025](../../adr/0025-local-writer-coordination.md)). Re-read `state.json` and affected destinations; replan or abort if they changed during staging.
2. Before the first write, persist `pending.json`: operation ID, old and new versions, expected before and after digests, backup references. Back up only owned content and record absence for files that will be created.
3. Move the verified release into `versions/<v>/`. Write skill copies and replace the launcher if needed, recording each step so a crash between write and acknowledgment can be resolved from observed state.
4. A managed skill copy with local edits that would be overwritten stops the transaction before any write.
5. Replace `state.json` atomically in the same directory. Verify the launcher and managed integrations through their real entry points. Remove `pending.json`.

Only the `state.json` replacement is atomic. Other processes may see skill copies before or after it.

### 4. Host commands after commit

With the local runtime healthy, run each enrolled host operation independently:

- Claude Code native: `claude plugin marketplace update breadcrumbs` then `claude plugin update breadcrumbs@breadcrumbs`. The plugin update alone does nothing until the marketplace is refreshed. Claude Code reports "Restart to apply changes".
- Codex native: `codex plugin marketplace upgrade breadcrumbs`. This alone replaces the installed plugin cache with the new version; `codex plugin add` afterwards is a no-op.
- Hermes managed: re-register the tagged skill and MCP command through Hermes commands, with collision preflight, reconnect test and cleanup of components created by this run ([ADR 0012](../../adr/0012-best-effort-transactional-install.md)).

Check each host's state after its command. An interrupted command may have succeeded; inspect before retrying. Record every outcome in `state.json`. A failure here does not roll back the runtime. A second `update` retries only outstanding integrations. Never report that every host updated when one is behind, and name every host needing a restart or hook trust.

### 5. Recover or roll back

| Failure | Behavior |
| --- | --- |
| Download, integrity or compatibility check fails | Discard staging. Nothing else changes. |
| A managed write or verification fails | Restore the previous pointer and reverse completed writes in reverse order. Verify the restored runtime. |
| A user edits a file during the update | Restore only fragments that still match the digest the updater wrote. Keep the user's edit and report unresolved recovery. |
| Process exits mid-operation | The next mutating command compares journal, pointer, state and file hashes. Finish a verified operation or restore the last good state. Stop on ambiguous evidence. |
| Host missing, refuses, or cannot roll back | Report the actual host version and recovery command. Keep other successful changes. |
| `rollback` requested | Switch to the previous release and restore the last operation's managed changes. Never touch project history; never claim a native downgrade. |

Exit zero for success or no change; nonzero for failure or incomplete convergence. `--check` exits zero when an update is available. Distinguish installed, running and pending-restart states where the host exposes them. Never invent a running version.

### Retention

Keep the active and previous releases plus the backups of the most recent operation. Never delete a release referenced by `state.json` or `pending.json`. Removing the last integration keeps the CLI and runtime; only `uninstall --self` removes `<home>`.

## Migration from v0.9.0

A user with existing integrations needs one guided enrollment.

1. Inspect known user profiles and explicitly selected project scopes. Find native `breadcrumbs@breadcrumbs`, current and legacy managed markers, pinned-npx MCP entries, the old GitHub package reference, copied skills and Hermes registrations.
2. Show each integration, its owner and the proposed action. Adopt only integrations whose complete known shape matches.
3. Rewrite adopted pinned-npx MCP entries to the launcher form. Preserve configured roots, custom profile locations, disabled components and project scope; never substitute the current directory for existing roots.
4. Offer native plugin integrations a one-time marketplace re-add on the `stable` ref. Never re-add silently.
5. Report duplicates as described above. Leave unknown or modified entries untouched. Compare old skills against their **installed** release's content before replacing them.
6. Migrate through the same transaction. Verify that a second run changes nothing. Keep the old launch path working until the launcher is verified.

## Distribution and release process

- Keep publishing the versioned GitHub tarball and `SHA256SUMS`. For stable releases also attach an identical `breadcrumbs.tgz` for the [latest-asset URL](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases). Verify both digests match.
- The moving alias only bootstraps. After install, `update` resolves the stable tag and downloads the exact versioned asset, recording version and digest.
- The release process fast-forwards the `stable` branch to the stable tag after CI passes on that commit. Release candidates never move it.
- v0.10 `update` reads GitHub Releases only. Once npm publication exists under `@andriilavrekha/breadcrumbs`, the npm archive must match the GitHub digest or the update refuses.
- Extend the [release process](../../../AGENTS.md#release-process) and [distribution test](../../../tests/plugin/distribution.test.ts) for the stable alias, `stable` branch, clean install, upgrade from v0.9.0, rollback and a second no-op update.

## Implementation boundaries

Reuse [CLI dispatch](../../../src/cli.ts), [managed file edits](../../../src/file-install.ts), [Hermes operations](../../../src/hermes.ts), [package identity](../../../src/package.ts), [atomic file helpers](../../../src/fs-util.ts) and [writer coordination](../../../src/write-lock.ts). Keep release selection and update sequencing independent of host file formats. No daemon, no general plugin framework.

## Evidence still needed

| Item | Blocks | Proof |
| --- | --- | --- |
| Marketplace refs in Claude Code and Codex | — | **Proven 2026-12-13** (Claude Code 2.1.346, Codex 0.177.3, isolated `CLAUDE_CONFIG_DIR` and `CODEX_HOME`). Pinning the real repo to `v0.8.1` installed 0.8.1 while `main` was 0.9.0, and refresh plus update kept it. With a local smart-HTTP repo, both hosts installed `stable` (1.0.0) over `main` (2.0.0); after `stable` moved to 1.1.0 and `main` to 3.0.0, the refresh commands in step 4 installed 1.1.0. Claude Code stores the ref as `{"url", "ref"}` and accepts `https://…git#stable`, not `file://`. Codex stores `ref` in `config.toml`. |
| Minimum supported host versions | Documenting support | See [tested versions](../../host-capabilities.md). Repeat the procedure before claiming older versions. |
| Host capability matrix | Phase 2 onward | [Windows evidence](../../host-capabilities.md) covers discovery, versions, refresh, restart messages and removal risks. Fresh installation is the current scope. Checks for renewed hook trust after upgrades and rollback remain deferred. |
| Hermes replacement and recovery | Hermes managed updates | [Disposable Hermes checks](../../host-capabilities.md#hermes-registration-and-replacement) verified replacement and reconnection. Ownership verification and recovery to the prior release after a mid-update failure remain unproven. |
| macOS manual run | Claiming macOS support | Packed release through the phase 5 scenarios, recorded in `RELEASE_CHECKLIST.md`. |

## Delivery plan and acceptance criteria

| Phase | Deliverable | Evidence required to finish |
| --- | --- | --- |
| 1. Validate host capabilities | Capability matrix for Claude Code, Codex and Hermes, including the ref proofs above. | Each action marked automatic, needs confirmation, or manual. |
| 2. Install and launch | Bootstrap asset, `<home>` layout, launcher, `state.json`, picker, PATH guidance. | Windows and Linux, clean home with spaces in the path. Clear the npx cache, then start CLI and MCP offline from another directory. |
| 3. Update and recover | Check, dry run, staged update, verification, rollback, interruption recovery, retention. | Two simultaneous updaters. Interrupt before and after each durable write; the next run converges or reports a precise conflict. A corrupt archive never activates. |
| 4. Migrate and coordinate | v0.9.0 enrollment, launcher rewrite, `stable` re-add offer, host commands. | Mixed native and managed integrations update in one invocation. Progress data, opt-outs, roots, custom settings and unrelated files preserved. No duplicate hooks or servers. |
| 5. Qualify the release | Stable assets, `stable` branch step, diagnostics, docs, Windows and Ubuntu CI. | Fresh install, upgrade, no-op update, partial failure, repair, rollback and uninstall from the packed release, with real host versions and restart prompts in disposable profiles. |

The milestone succeeds when a user with several enrolled integrations runs `breadcrumbs update` once and can account for **every** integration from the result. A repeated update after success writes nothing. A failed operation never leaves an unreported mixed installation.

## Review decisions (2026-12-13)

| Question | Decision | Rejected |
| --- | --- | --- |
| Install substrate | Local launcher and versioned runtime ([ADR 0026](../../adr/0026-local-launcher-and-versioned-runtime.md)). | Pinned npx rewrite; `npm install -g`. |
| Native plugins and "one command" | Run host commands; a verified, named manual action is acceptable. | Requiring automatic success on every host. |
| Stable channel for native marketplaces | `stable` branch ([ADR 0027](../../adr/0027-stable-branch-for-native-marketplaces.md)). | Re-adding a per-tag marketplace on each update; keeping release candidates off `main`. |
| `update --agent` | Repair at the active release only. | Per-integration version pins. |
| Trust anchor | HTTPS GitHub plus same-release checksum; no signatures, no unattended activation. | Signatures in v0.10. |
| Ownership without a record | Complete known shape, re-derived every run. | Server name or path; stored ownership evidence. |
| Vocabulary | Host, integration, native plugin integration, managed integration. | "Provider" and "target" in prose. |
| Home | `~/.breadcrumbs`, `BREADCRUMBS_HOME` override. | OS-native data folders. |
| MCP launch | `node <absolute launcher.mjs> mcp`. | Pointing configs at `.cmd` or shell shims. |
| PATH | Print the command only; report collisions. | Editing shell profiles; `setx`; overwriting other binaries. |
| Launcher upgrade | Digest-checked atomic replace with a contract number. | Never upgrading the launcher. |
| State files | One `state.json` plus `pending.json`. | Separate `current.json` and `integrations.json`. |
| Transaction boundary | Runtime, skill copies, launcher and pointer inside; host commands after commit. | Host commands inside the rollback scope. |
| Bare `install` | Picker on TTY; Claude Code default without TTY. | Prompting or changing the default in automation. |
| Retention | Active and previous release plus last backups; explicit `uninstall --self`. | Deleting the runtime with the last integration. |
| Release source and notices | GitHub only; npm must match the digest later; no notices. | npm or configurable sources in v0.10; opt-out notices. |
| Supported hosts | Claude Code, Codex, Hermes. | Gemini CLI and Antigravity before verification. |
| Duplicates | Keep native by default in the picker; unattended update reports only. | Automatic removal. |
| macOS | Expected to work, not claimed until a recorded manual run. | macOS CI in v0.10. |
