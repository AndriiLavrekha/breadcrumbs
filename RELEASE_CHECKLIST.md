# Release Checklist

Follow the [release procedure](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.12.0/AGENTS.md#release-process) and [host checks](MANUAL_TESTING.md). Copy the following checks for each release. Keep final public verification in the handoff so the tagged commit and tested archive stay unchanged.

- [ ] Confirm scope, permissions, clean main baseline, unused version, tag and npm dist-tag.
- [ ] Synchronize all six version fields. Update the notice, badge, installation examples, release notes and host matrix.
- [ ] Run `npm ci`, build, typecheck, bench:build, tests and a clean distribution comparison.
- [ ] Test the packed archive outside the checkout in disposable profiles. Verify all five hosts at their supported level. Record missing coverage.
- [ ] Freeze the versioned archive and SHA256SUMS. For stable releases also include the identical `breadcrumbs.tgz` and both SHA-256 digests.
- [ ] Check Windows and Ubuntu CI on the exact commit before pushing the annotated tag.
- [ ] For stable releases confirm `git ls-remote origin stable` matches `git rev-parse "vX.Y.Z^{commit}"`. Never move stable for a prerelease.
- [ ] Verify the GitHub release flags, latest endpoint, downloaded digests, tagged Hermes skill and public MCP handshake.
- [ ] Publish the same archive with public access and the intended npm dist-tag when authorized. Verify the public tarball digest and a fresh anonymous install.
- [ ] Record release links, SHA, checksum, test results and outstanding actions. Clean only disposable files.

## Breadcrumbs v0.12.0 stable

2 January 2027 · Prepared from `fix/reliability-and-perf` (branched from `origin/main` at `7bffd02`, v0.12.0-rc.1) with commit `5d50bdb` adding reliability, lock, symlink, validation, and hook performance hardening.

### Local results

- Windows, Node.js v24.20.0, npm 11.19.0, `PROJECT_PROGRESS_ROOTS` unset.
- `npm ci`, `npm run build`, `npm run typecheck`, `npm run bench:build` and `git diff --check` passed.
- Full test suite: **37/37 test files passed — 895 passed, 4 skipped, 0 failed**. The 4 skipped checks are POSIX-only (symlinked CLI/MCP/hook/config files and POSIX file-mode preservation), covered by Ubuntu CI.
- Clean rebuild determinism: all 36 files under `dist/` matched byte-for-byte SHA-256 across two consecutive builds from an empty output directory.
- Packaged acceptance check (tarball extracted to a disposable path containing spaces with isolated profile homes and npm cache): verified package identity/version (`@andriilavrekha/breadcrumbs@0.12.0`), plugin manifests, three CLI bins, bundled MCP runtime, CLI `help`/`init`/`status`, and MCP stdio handshake (`initialize`, `tools/list` returning all 6 tools, `read_project_progress`, `update_project_progress`, and read-back).
- Live signed-in host sessions (M2–M5), host-dispatched hooks (H1–H11), renewed hook trust and live Hermes profile sessions were not re-run for this release. See the v0.12.0-rc.1 and v0.11.0 sections below for prior local client evidence.

## Breadcrumbs v0.12.0-rc.1 candidate

26 December 2026 · Local preparation from `b253cb3` on `release/0.12.0-rc.1`. GitHub and npm reported 0.11.0 as stable. Neither registry nor Git listed the candidate version when checked. No stable branch move, remote push, tag or publication was authorized.

### Review findings

- Reproduced a lock conflict through a directory alias. Writers now coordinate on the physical parent folder. A transfer to an alias of the same handoff is rejected.
- Reproduced stale consent and handoff cases. Stop rechecks visibility, including note-only turns, and a queued index update reads the current file under the lock. A new prompt does not credit edits already present from another session.
- Reviewed staged, directory-wide and forced additions of restricted notes. Added coverage for nested projects and paths with spaces.
- Gate evidence now records the result alongside its timestamp. A later change or missing historical result is flagged. Resume shows deliberate status exceptions. Shared summaries omit the explanation.
- Retained legacy runtimes keep their compatible managed instructions. Stable-only updates still refuse this prerelease. Complete pending archive moves with the original CLI and options before switching versions.

### Windows CI correction, 26 December 2026

[PR #4, first hosted run](https://github.com/AndriiLavrekha/breadcrumbs/actions/runs/52001592938) passed both Ubuntu jobs. Windows failed two index checks. The short spelling of a regular directory expanded to its long name, which made refresh discard live notes outside configured roots and skip unreadable-file diagnostics.

The same failures reproduced locally with an 8.3 temporary directory. Windows now checks directory components for junctions and links before reading a cached note. The regression checks a valid short path, a junction beneath it and invalid UTF-8. All 110 focused MCP tests passed under a short temporary path. The original archive is superseded. Only the corrected build that passes the release gates is eligible for publication.

### Local results, 26 December 2026

The clean verification worktree ran `npm ci`, build, typecheck, benchmark compilation and the full test suite. Windows Node 24.14.0 passed 879 tests with three POSIX skips. The first run put test fixtures inside an enclosing Git repository and failed five tests requiring a non-Git directory. Moving the fixtures outside Git resolved all five with the tests unchanged.

Ubuntu under WSL used Node 22.22.3 and 24.22.2. Each passed 881 tests with one Windows-only skip. Two builds from empty distribution directories on each version matched all 36 Windows distribution files byte for byte. The benchmark replay reported 23 tokens through step three, 29 main tokens and 700 delegated tokens.

| Check | Claude Code 2.1.358 | Codex 0.180.0 | Antigravity 1.6.4 | Grok Build 1.0.116 | Hermes 1.1.1 |
| --- | --- | --- | --- | --- | --- |
| M1 version and tools | PASS | PASS | PARTIAL | PASS | PARTIAL |
| M2 read, update and read-back | PARTIAL | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M3 consent and opt-out | PARTIAL | PARTIAL | PARTIAL | PARTIAL | NOT TESTED |
| M4 resume and record | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED | NOT TESTED |
| M5 private progress | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED | NOT TESTED |
| H1–H10 lifecycle | PARTIAL | PARTIAL where applicable | N/A | N/A | N/A |
| H11 hook trust | N/A | NOT TESTED | N/A | N/A | N/A |
| U1 retained runtime | PARTIAL | PARTIAL | PARTIAL | PARTIAL | NOT TESTED |
| U2 removal and preservation | PARTIAL | PARTIAL | PASS | PASS | PARTIAL |

- **Automated checks.** The offline distribution test exercised a fresh consumer installation and started the launcher from another directory after removing the temporary npm package and cache. It verified the package manifests, CLI, six MCP tools, guarded write and read-back. The skill URL and project-only package URL were checked against this candidate version.
- **Real local clients.** Both native marketplaces installed a local extraction in a path containing spaces and listed 0.12.0-rc.1. Both installed servers returned all six tools. Direct hook payloads and MCP calls verified both handoff directions. These were synthetic events. Managed installs for Claude Code, Codex, Antigravity and Grok passed preview, repeated setup, status, rehearsal and removal while preserving the notes and opt-out. Grok and Hermes listed six tools. Antigravity listed the configured server. Hermes used MCP-only setup and a separate handoff rehearsal.
- **Compatibility.** Actual 0.11.0 Claude and Codex launchers and the 0.10.0 Codex launcher retained their notes, index, instructions and opt-out. The older Codex launcher still worked after enrolling Antigravity and Grok. The prerelease updater refused stable activation. The Ubuntu terminal picker passed default selection, arrows, Space, Enter and cancellation with Escape, q and Ctrl+C.
- **Outside the local checks.** Hosted CI, signed-in M2–M5, host-dispatched H1–H11, renewed hook trust and the remote Hermes skill remain unverified. Project-only and remote skill URLs need the public assets or tag. No model sessions or trust grants took place.

These results describe the candidate before appending this evidence. The final package must repeat packaged acceptance and have a separately recorded SHA-256 before any publication.

## Breadcrumbs v0.11.0 stable

Windows, 2026-12-15. The first run inherited a manual discovery root. Clearing that override restored the intended test environment. All 31 suites passed with 714 tests passed and three POSIX-only tests skipped. Both clean builds matched the committed distribution. Typecheck and benchmark compilation passed.

| Check | Claude Code | Codex | Gemini (agy) | Grok Build | Hermes |
| --- | --- | --- | --- | --- | --- |
| M1 version and tools | PASS | PASS | PARTIAL | PASS | PARTIAL |
| M2 read, update and read-back | PARTIAL | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M3 consent and opt-out | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED | NOT TESTED |
| M4 resume and record | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED | NOT TESTED |
| M5 private progress | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED | NOT TESTED |
| H1–H9 hook behavior | PARTIAL | PARTIAL | N/A | N/A | N/A |
| H10 compaction baseline | PARTIAL | N/A | N/A | N/A | N/A |
| H11 hook trust | N/A | NOT TESTED | N/A | N/A | N/A |
| U1 existing runtime and data | PARTIAL | PARTIAL | PARTIAL | PARTIAL | NOT TESTED |
| U2 removal and preservation | PARTIAL | PARTIAL | PARTIAL | PARTIAL | PARTIAL |

- Claude Code 2.1.347 and Codex CLI 0.177.4 installed the native candidate and listed 0.11.0. Both plugin servers returned the exact six tools and passed direct refresh, read, update, gate, read-back and index checks. Managed installs passed doctor. Automated hook checks cover adapters, consent and privacy. No signed-in sessions or new trust grants.
- Antigravity CLI 1.5.31 listed the enabled local launcher. Grok Build 1.0.112 listed all six tools through `grok mcp list-tools breadcrumbs`. Both passed managed install verification. With 0.10.0 active, both installed and uninstalled without replacing the original launcher. The original CLI remained usable and progress and opt-out data survived.
- Hermes coverage used a fake runner to check the tagged skill URL and [automated lifecycle checks](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.11.0/tests/mcp/cli.test.ts). No live Hermes release session. The shared server and [offline package tests](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.11.0/tests/plugin/distribution.test.ts) cover MCP independently of host interaction. No host model conversations were run.

## Breadcrumbs v0.10.0 stable

Windows release checks, 2026-12-14. Claude Code 2.1.346 and Codex CLI 0.177.3 installed the packed candidate in separate disposable profiles and listed the enabled 0.10.0 plugin. Direct tests of both plugin servers verified 0.10.0, six tools, refresh, read, update, gate changes, read-back and the Markdown index. Interactive host sessions and hook approval were not repeated.

| Check | Claude Code | Codex CLI | Antigravity | Hermes |
| --- | --- | --- | --- | --- |
| M1 version and tools | PASS | PASS | PARTIAL | PARTIAL |
| M2 MCP read, update and read-back | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M3 consent and opt-out | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED |
| M4 resume and record | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED |
| M5 private progress | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED |
| H1 through H9 session, edit, commit, stop and drift hooks | PARTIAL | PARTIAL | N/A | N/A |
| H10 compaction baseline | PARTIAL | N/A | N/A | N/A |
| H11 hook trust | N/A | NOT TESTED | N/A | N/A |
| U1 upgrade keeps data | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED |
| U2 uninstall keeps data | PARTIAL | PARTIAL | NOT TESTED | NOT TESTED |

The automated suite passed 703 tests on Windows with three POSIX-only skips. It covers hook adapters, opt-out, legacy config preservation, installation, offline startup and removal. Antigravity and Hermes share the tested MCP runtime. Neither host ran a live 0.10.0 session. A fake Hermes runner confirmed the tagged v0.10.0 skill URL. The earlier isolated Hermes check used 0.9.0 and could not establish the host version. See [host capabilities](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.11.0/docs/host-capabilities.md).

The new marketplace branch initially points to the CI-verified v0.9.0 tag. The release advances it only after Windows and Ubuntu CI pass for the tagged commit.

## Breadcrumbs v0.9.0 stable

The runtime, hooks and shared skill match v0.9.0-rc.2. The package, both lockfile entries, Claude plugin and marketplace, and Codex plugin carry `0.9.0`. The current download examples use the stable asset. The checks below distinguish direct adapter tests from interactive host behavior.

| Check | Claude Code | Codex CLI | Antigravity | Hermes |
| --- | --- | --- | --- | --- |
| M1 version and tools | PASS | PASS | PARTIAL | PARTIAL |
| M2 MCP read, update and read-back | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M3 consent and opt-out | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M4 resume and record | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M5 private progress | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| H1–H9 session, edit, commit, stop and drift hooks | PARTIAL | PARTIAL | N/A | N/A |
| H10 compaction baseline | PARTIAL | N/A | N/A | N/A |
| H11 hook trust | N/A | PARTIAL | N/A | N/A |
| U1 upgrade keeps data | PASS | PASS | PARTIAL | PARTIAL |
| U2 uninstall keeps data | PASS | PASS | PASS | PARTIAL |

### Stable verification evidence

- Claude Code 2.1.346 and Codex CLI 0.177.3 installed the local v0.9.0 plugins in disposable Windows profiles. Each installed server reported the stable version, returned six tools, and passed refresh, read, update, gate, read-back and index checks. Direct adapter checks verified resume context, opt-out, one edit reminder, restricted commits and a read-only stop.
- Antigravity 1.5.30 listed the enabled server pointing at the extracted v0.9.0 artifact. Hermes 0.23.4 connected to that server and found six tools. The installer generated the v0.9.0 skill and archive URLs. These checks cover local artifacts before the public links exist.
- Both CLI-managed upgrades from the public RC2 archive passed doctor. Uninstall preserved the progress file and index hashes and the saved opt-out. The temporary Antigravity and Hermes server entries were removed.
- Interactive model conversations and native hook trust were not repeated for stable. For the partial checks, see the [shared adapter tests](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0/tests/plugin/cc-adapter.test.ts), [packed server tests](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0/tests/plugin/distribution.test.ts) and [earlier host checks](#candidate-evidence).

## Breadcrumbs v0.9.0-rc.2

The [RC1 matrix](#breadcrumbs-v090-rc1) below covers the shared runtime. RC2 changes the CLI-managed server environment, the Hermes list parser, and the install examples. Host checks that were partial remain partial until repeated in interactive sessions.

- **M1, Hermes.** The published RC1 artifact worked with npm 11.19.0. Hermes used npm 12.2.2, which rejected its URL with `EALLOWREMOTE`. Hermes saved a disabled server and the blank line after its table title hid the entry from the installer. Repeating the check with the corrected installer and the public RC1 asset produced an enabled server. The retry used `npm_config_allow_remote=root` only for that server.
- **U1, Claude and Codex.** Regression tests exercise replacement of RC1 and earlier managed settings and rejection of modified blocks. The CLI continues to preserve existing project data.
- **M2 through M5, H1 through H11 and U2.** See the [candidate evidence](#candidate-evidence). Release checks include the offline tarball and adapter suites. Live interactive behavior was not re-certified for every host.

## Breadcrumbs v0.9.0-rc.1

Windows checks used Claude Code 2.1.346, Codex CLI 0.177.3, Antigravity 1.5.29 and Hermes 0.23.4. The table distinguishes live model behavior from package and adapter checks. [Evidence and remaining checks](#candidate-evidence) apply to all partial results.

| Check | Claude Code | Codex CLI | Antigravity | Hermes |
| --- | --- | --- | --- | --- |
| M1 version and tools | PASS | PASS | PARTIAL | PARTIAL |
| M2 MCP read/update/read-back | PARTIAL | PASS | PARTIAL | PARTIAL |
| M3 asks before init, opt-out | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M4 resume and record | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| M5 progress stays private | PARTIAL | PARTIAL | PARTIAL | PARTIAL |
| H1 resume context | PARTIAL | PARTIAL | N/A | N/A |
| H2 init prompt mid-session | PARTIAL | PARTIAL | N/A | N/A |
| H3 edit reminder once | PARTIAL | PARTIAL | N/A | N/A |
| H4 commit guard | PARTIAL | PARTIAL | N/A | N/A |
| H5 stop reminder | PARTIAL | PARTIAL | N/A | N/A |
| H6 read-only leaves no trace | PARTIAL | PARTIAL | N/A | N/A |
| H7 leftover edits | PARTIAL | PARTIAL | N/A | N/A |
| H8 interrupted session | PARTIAL | PARTIAL | N/A | N/A |
| H9 checkpoint drift | PARTIAL | PARTIAL | N/A | N/A |
| H10 compaction baseline | PARTIAL | N/A | N/A | N/A |
| H11 hook trust | N/A | PARTIAL | N/A | N/A |
| U1 upgrade keeps data | PASS | PASS | PARTIAL | PARTIAL |
| U2 uninstall keeps data | PASS | PASS | PASS | PARTIAL |

### Candidate evidence

- Native Claude and Codex plugin installation reported `0.9.0-rc.1`. Both installed servers returned six tools, read and updated the synthetic project and refreshed its Markdown index. Claude reported `Not logged in` for the live prompt.
- Codex completed five live MCP calls in a disposable fixture. Disk and index checks confirmed `Manual MCP check 0.9.0-rc.1` and the file contained `gate_tests: done`. A separate read-only session asked before initialization but could not perform its shell checks without interactive approval. Hook trust and the complete consent sequence require an interactive session.
- Antigravity listed the candidate server as enabled. The headless client declined an MCP call requiring an interactive prompt. Hermes connected and reported `Tools discovered: 6`. The disposable profile had no model provider. Direct package calls covered the shared server, with live conversation checks still open.
- The installed adapters emitted resume context, suppressed the opted-out prompt, emitted one edit reminder, denied commands that would stage restricted changes and allowed the README-only case. The [adapter suite](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.1/tests/plugin/cc-adapter.test.ts) exercises the remaining hook scenarios. Direct adapter runs do not establish host dispatch, hook trust or model behavior.
- The previous GitHub tarball installed the CLI-managed Claude and Codex integrations. The new installer upgraded both and each doctor check passed. The original fixture hash and opt-out survived uninstall. Both native plugins were removed. Antigravity and Hermes listed no remaining test server after removal. Hermes remote skill upgrade and removal remain unverified. The fixture and index hashes matched before and after cleanup.

## Breadcrumbs v0.8.1 patch release

- [x] Hermes `mcp add` env-flag shape, npm 12+ `allow_git` and disabled-server detection fixed (#1, #2); parser hardened for titles and footers.
- [x] Full tests, typecheck and build pass in WSL.
- [ ] npm package published and registry install verified (registry requires owner2FA).

## Breadcrumbs v0.8.0 identity release

- [x] Both plugin and marketplace manifests identify `breadcrumbs`; install selector `breadcrumbs@breadcrumbs`.
- [x] Bundled skill, Hermes components, MCP keys/handshake, and all current install commands use `breadcrumbs`.
- [x] `hermes skills list --source hub`, `hermes mcp list`, and `hermes mcp test breadcrumbs` pass.
- [x] Native Claude/Codex old uninstall/new install passes. Hermes legacy guard/uninstall regressions and live v0.8 install/status/doctor/read-update-readback/opt-out/uninstall pass with data/state retained.
- [x] Full Linux/Windows tests, typecheck/build and packed runtime checks pass.
- [x] v0.8.0 merged/tagged/pushed and GitHub release public with the tested tarball attached.
- [ ] npm package published and registry install verified (registry requires owner2FA).

## Breadcrumbs v0.7.0 candidate (superseded; historical verification)

- [x] Owner confirmed npm account `andriilavrekha`; `npm whoami` confirms the same CLI login. Package is `@andriilavrekha/breadcrumbs`.
- [x] All three CLI aliases run from the packed artifact and share project data and saved opt-out state.
- [x] Legacy Claude/Codex install, reinstall and uninstall preserve unrelated configuration and project files.
- [x] Global npm upgrade is verified in an isolated prefix without `--force` or data migration.
- [x] Full tests, typecheck, build and packed MCP handshake pass; package and manifest versions agree.
- [x] Review remaining old names as compatibility identifiers or historical references.
- [x] User authorized merge, repository rename, release publication and remaining testing on 2026-10-21.
- [x] After tagging, verified real Hermes, raw skill URL, tagged GitHub install and existing plugin update routes.
- [ ] Publish and verify the scoped package; bridge/deprecate an old npm package only if owned.
- [ ] Publish `Breadcrumbs v0.7.0` on GitHub and remove the README release-candidate notice.

### Local verification, 2026-10-21

- WSL Node `20.20.0`, npm `10.8.2`: `npm test -- --no-color` passed **403/403** tests; `npm run typecheck` and `npm run build` passed.
- `npm pack` produced `andriilavrekha-breadcrumbs-0.7.0.tgz`; inspected the allowlist and new compiled `dist/src/package.js`.
- Installed that tarball into disposable npm prefixes. `breadcrumbs`, `awesome-progress-tracker` and `project-progress` printed identical help; explicit `npm exec --package=<tarball> -- breadcrumbs help` passed. Init, dry-run compact and opt-out state stayed shared across aliases.
- Packed Claude/Codex install twice, status, doctor and uninstall passed with disposable homes. Unrelated MCP configuration, project progress and opt-out state survived. Unit tests separately seed the legacy managed markers and installed skill path.
- Packed stdio MCP initialization advertised `project-progress` / `0.7.0` and listed the expected tools from a working directory outside the checkout.
- A local fixture with the old package identity and two legacy bins reproduced npm `EEXIST` against the actual scoped tarball. Package-specific uninstall followed by scoped install passed without `--force`; data/configuration/state survived. This checks bin ownership, not a public legacy npm publication.
- Windows Node `24.14.0`: a clean isolated checkout with `npm ci --no-audit --no-fund` passes **402 tests, 1 POSIX-only symlink test skipped**. Windows typecheck and build pass. The main checkout keeps its Linux native dependencies unchanged.
- Independent code review: no blocking issues after documentation corrections. `git diff --check` passed.
- Authenticated registry reads return 404 for both package identities; neither public npm publication was found. GitHub admin access is confirmed and the target repository URL currently returns 404. No rename, push, tag, publication or live provider update has occurred.

## Previous release verification (v0.6.0 and earlier)

The checked items below are historical evidence, not verification of the Breadcrumbs v0.7.0 candidate. In particular, the new `v0.7.0` raw skill URL and live Hermes/plugin routes must pass the candidate gates above after tagging.

- [x] Templates exist for `project-progress/`.
- [x] Fixture projects cover valid, stale, and sensitive progress states.
- [x] Hook and MCP tests pass (Node-only; no Python toolchain required).
- [x] Lifecycle hook wrappers exist for PowerShell and POSIX shells.
- [x] Codex skill exists.
- [x] AGENTS and Claude Code snippets exist.
- [x] Hook guidance exists.
- [x] MCP server exposes compact read tools.
- [x] MCP server exposes controlled write tools.
- [x] MCP tests pass.
- [x] TypeScript MCP build passes.
- [x] MCP discovery requires explicit `PROJECT_PROGRESS_ROOTS`.
- [x] MCP read responses are bounded for token-conscious use.
- [x] MCP write inputs reject unsafe structure injection and oversized content.
- [x] Final end-to-end verification has been recorded in `project-progress/Session Log.md`.
- [x] This repo's `project-progress/Progress.md` is marked release ready.
- [x] No secrets are present in progress files.
- [x] npm package exposes executable bins for `awesome-progress-tracker` and `project-progress`.
- [x] `npx` can run the packaged CLI.
- [x] `install` defaults to Claude Code bootstrap instructions.
- [x] `install -g codex` installs Codex bootstrap instructions and skill.
- [x] Installed bootstrap asks before initializing a project.
- [x] `status` reports project, bootstrap, skill, and MCP configuration state.
- [x] `uninstall` removes managed bootstrap, skill, and MCP configuration.
- [x] Install configures MCP clients for Claude Code and Codex.
- [x] MCP maintains lightweight JSON and Markdown project indexes.
- [x] MCP exposes `refresh_projects`.
- [x] `doctor` verifies setup state.
- [x] `install --verify` runs a post-install check.
- [x] `install-mcp` supports MCP-only setup.
- [x] Project-local MCP config can be generated with `--scope project`.
- [x] Manual test plan covers new, existing, initialized, uninitialized, hook, MCP, index, privacy, and uninstall scenarios.
- [x] Agent self-test instructions exist.
- [x] Hermes docs match the supported surface: skill + MCP only; lifecycle hooks are deferred.
- [x] Disposable Hermes verification uses a temporary `HERMES_HOME`.
- [x] `install -g hermes`, `doctor -g hermes`, and `uninstall -g hermes` work against the packaged tarball.
- [x] `hermes skills list --source hub`, `hermes mcp list`, and `hermes mcp test awesome-progress-tracker` pass.
- [x] Hermes agent tool discovery/read/update smoke tests pass in a disposable Codex OAuth profile.
- [x] Hermes opt-out and uninstall paths are verified.

## Claude Code plugin

- [x] `npm run build` was re-run and the updated `dist/` is committed (the plugin runs from the
      cloned repo with no build step, so committed `dist/` must match `src/`).
- [x] `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` agree on the plugin name.
- [x] `.mcp.json` points at `${CLAUDE_PLUGIN_ROOT}/dist/src/mcp/server.js`.
- [x] `hooks/hooks.json` wires SessionStart, UserPromptSubmit, PreToolUse (git commit), and Stop to the committed adapter.
- [x] `/project-progress:init` command and `project-progress` skill load under `claude plugin details`.
- [x] Plugin installs cleanly via `claude plugin marketplace add` + `claude plugin install`.

## Codex plugin

- [x] `.codex-plugin/plugin.json` references `./skills/`, `./.mcp.codex.json`, and `./hooks/hooks-codex.json`.
- [x] `.agents/plugins/marketplace.json` lists the plugin with `source.path` "." and `ON_INSTALL` auth.
- [x] `hooks/hooks-codex.json` wires SessionStart/UserPromptSubmit/PreToolUse/Stop to the adapter via `${PLUGIN_ROOT}` (no Claude-only `if`).
- [x] Adapter output uses the shared `hookSpecificOutput` / `systemMessage` shape Codex and Claude Code both accept.
- [x] Installs cleanly via `codex plugin marketplace add` + `codex plugin add breadcrumbs@breadcrumbs`.
- [ ] Plugin hooks are trusted on first run (Codex prompts; document that users approve once).

### Release rollout started, 2026-10-21

- User explicitly authorized the merge, rename and publication. Origin/main was up to date and the candidate was one commit ahead.
- Fresh full WSL suite: 403/403 passed; typecheck/build passed. Fresh clean Windows suite: 402 passed/1 POSIX-only skip; typecheck/build passed.
- Disposable Claude Code 2.1.306 and Codex CLI 0.163.0 profiles installed v0.6.0 from the old GitHub URL before rename, establishing the upgrade baseline. Real Hermes 0.19.1 is available for tagged-route checks.

### Live tagged-route verification, 2026-10-21

- Main fast-forwarded to4aed743; existing repository renamed in place to AndriiLavrekha/breadcrumbs; origin updated; annotated tag v0.7.0 pushed. Old repository and v0.6.0 release URLs redirect with HTTP200, old Git remote still resolves, and the immutable raw v0.7.0 skill URL returns HTTP200.
- Disposable Claude Code2.1.306 and Codex0.163.0 profiles upgraded installed0.6.0 plugins to0.7.0 through the old marketplace source URL. Both also installed fresh0.7.0 plugins from the new URL. Stable plugin/marketplace IDs stayed unchanged.
- Real installed plugin MCP servers advertise0.7.0, list six tools and read progress successfully; both installed SessionStart adapters inject Breadcrumbs resume context. Claude details reports the skill/init command, all four hook events and one MCP server.
- Hermes0.19.1 installed the tagged raw skill and GitHub npx MCP server, passed status/doctor/connectivity, discovered six tools, and performed read/update/readback through its generated MCP configuration. Opt-out suppresses initialization guidance. Managed uninstall preserves project data and opt-out state.
- The exact tagged GitHub npx command prints Breadcrumbs help. A GitHub draft release has the verified tarball attached; asset SHA256 is88ccd17eeec4c6c30534e7d0eb3bb14a9b48a13ba8d4db23de837374daf41dba.
- Public npm publication is awaiting the registry-required browser2FA confirmation. No credentials or auth URLs are recorded here. The npm CLI browser prompt was suppressed by noninteractive tool streams, so the same standard npm-profile web-auth flow is being used explicitly; user browser approval remains required.

### v0.8.0 candidate verification, 2026-10-21

- WSL405/405 tests pass; Windows404pass/1POSIX-only skip. Both typecheck/build pass.
- Canonical manifests/package/lockfile versions all0.8.0; plugin+marketplace+skill+MCP identities all breadcrumbs. Native disposable Claude/Codex profiles uninstalled project-progress@awesome-progress-tracker, removed its marketplace and installed breadcrumbs@breadcrumbs0.8.0 from the candidate.
- Packed scoped artifact passes all three aliases/npm exec/init/compact/shared state/Claude+Codex lifecycle/MCP breadcrumbs0.8.0, plus safe legacy-bin collision upgrade without --force. Old marker/server-key/skill-path cleanup and legacy status/doctor checks have regression tests.
- Independent code review found two legacy status-reporting gaps; both fixed and regression-verified, including Hermes connectivity against the detected legacy server name. No review blockers remain. Tagged remote install checks and publication follow next.

### v0.8.0 remote release verification, 2026-10-21

- Main/tag release commitd4d0613. Public latest GitHub release: https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.8.0.
- Fresh remote Claude and Codex installs list exactly breadcrumbs@breadcrumbs version0.8.0, marketplace breadcrumbs, and MCP key breadcrumbs. Installed MCP servers report breadcrumbs0.8.0, list six tools and read existing progress; installed resume hooks inject Breadcrumbs context.
- Real Hermes installed skill breadcrumbs from v0.8.0/skills/breadcrumbs/SKILL.md and server breadcrumbs via the GitHub package. Status/doctor/connectivity and six-tool discovery pass. Deterministic read/update/readback through its generated configuration passes. Opt-out and managed uninstall preserve project data and state.
- npm web2FA upload for0.8.0 is awaiting owner browser approval. GitHub-native installation is available independently; no npm publication is claimed until public registry verification passes. Superseded v0.7 remains an unpublished historical draft.
