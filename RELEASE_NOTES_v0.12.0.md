# Breadcrumbs v0.12.0

Breadcrumbs v0.12.0 promotes the guarded cross-agent handoff workflow from `v0.12.0-rc.1` to stable and adds reliability, lock, symlink, validation, and hook performance hardening.

## Install

Use Node.js 22.12 or newer on the 22 line, or Node.js 24. Always use the scoped package name.

```sh
npx @andriilavrekha/breadcrumbs install
```

Select Claude Code, Codex, Gemini (agy, the Antigravity CLI), Grok Build or Hermes, then restart each selected host. To verify a managed install, run `breadcrumbs doctor -g codex --probe` (substituting your host selector).

GitHub fallback for the latest stable release:

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install
```

Pinned v0.12.0 archive:

```sh
npx --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0/andriilavrekha-breadcrumbs-0.12.0.tgz breadcrumbs install
```

Verify either downloaded archive (`andriilavrekha-breadcrumbs-0.12.0.tgz` or `breadcrumbs.tgz`) against the attached `SHA256SUMS`. Both files contain identical bytes.

## What's new in 0.12.0

### Guarded cross-agent handoffs and offline workflows (from v0.12.0-rc.1)

- Run `breadcrumbs resume .` for next action, blockers, failed gates and evidence. Use `breadcrumbs check . --json` for a read-only health report and `breadcrumbs search . --query "timeout"` to search current decisions.
- All six MCP tools keep their names. Read the exact project directory, confirm the returned path and pass its `revision` as `expectedRevision` on each save. Conflicts return current values for reconciliation. Use `sections` to update related sections, runtime, gates and status together. Only Done supports guarded append.
- Checkpoints track acknowledged turns. Startup warns on interrupted or overlapping work, branch switches, changed local files and stale test evidence. Codex stop reminders remain advisory. Claude Code can block once per session.
- Workers can claim local tasks with dependencies, report checks and release work (`breadcrumbs tasks`). Use `breadcrumbs transfer` to preview copying a section between worktrees.
- Project lists support filters and pagination. Sensitive notes and notes with `index_progress: false` stay out of refreshed indexes. Use `breadcrumbs forget .` to remove a cached summary.
- Windows 8.3 short paths retain local project visibility across refreshes while rejecting junctions/links and invalid UTF-8.

### Reliability, security and performance hardening

- **Symlink-safe entrypoints:** Shared `isMainModule()` using `realpathSync()` across the CLI, MCP server and hook adapter so symlinked invocations run instead of exiting silently.
- **Interprocess lock and session-state hardening:** Per-UID `0700` lock and session directories on POSIX, transient Windows `EBUSY`/`EPERM`/`EACCES` retries on lock release and atomic file renames, non-masking `finally` cleanup, and cross-user `EPERM` stale lock reclamation after 60s (preserving ADR 0025 for live same-user PIDs).
- **Hook and Git performance:** Raised `git` `maxBuffer` to 10 MB, collapsed `resolveDrift()` to a single `git rev-list --left-right --count` call (with `cat-file -e` fallback, `0\t0` → `none` and option-injection guard), reused `readGitMeta()` and `inspectWorktree()` (bounded concurrent `fs.stat` with deterministic hash order), and throttled session-state pruning to once every 24 hours with bounded concurrency.
- **Windows Git command parsing:** Preserved unquoted Windows backslashes and matched `git.exe` case-insensitively in `analyzeGitCommand()`.
- **MCP discovery, index and error handling:** Expanded `DEFAULT_DISCOVERY_EXCLUDES`, deduplicated case-equivalent Windows roots while preserving output casing, moved discovery scans outside the `projects.json` write lock with concurrent-upsert diff merging, matched `unreadableFiles` via `samePath()`, added non-blocking secret warnings after the `strict` gate, guarded conflict rereads, and returned structured `write_failed` errors.
- **Installer, Hermes, compaction and secret scanning:** Added symlink-friendly read-only status checks and lenient JSON handling in `status`/`doctor` (keeping host detection strict), handled `child.stdin` `EPIPE` and timer cleanup on spawn errors in Hermes, guarded corrupt/non-object `.breadcrumbs-compact.json` receipts, and expanded `SECRET_PATTERNS` (AWS, `github_pat_`, Slack, Google, private keys) with placeholder password filtering via `findSecretLabels()`.

## Migration and limits

1. Back up notes and settings before upgrading. If a compaction receipt exists, finish recovery with the original CLI version and options before switching versions. Preserve the archive and receipt if hashes disagree.
2. Existing schema 1 notes are supported. Older writers do not enforce `expectedRevision`; keep a single writer until all agents use a compatible server.
3. Reinstalling keeps an existing managed runtime until upgraded. Reconcile manually edited or pre-v0.8 managed blocks by hand. Native Claude Code and Codex plugins follow the `stable` branch and require restarting the host (and reviewing any new hook trust prompts).
4. Claude Code with `CLAUDE_CONFIG_DIR` explicitly set to `~/.claude` reads a different MCP registry than with the variable unset. Keep the environment consistent.
5. Local task ownership coordinates cooperating local writers only and does not provide authentication or cross-machine locking.

## Fallback

To revert to `0.11.0`, run:

```sh
npx @andriilavrekha/breadcrumbs@0.11.0 install
```

Or use the versioned GitHub archive for `v0.11.0`. Managed rollback requires a verified previous local release and does not downgrade native marketplace plugins.
