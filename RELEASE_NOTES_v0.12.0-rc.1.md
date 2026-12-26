# Breadcrumbs v0.12.0-rc.1

This candidate helps a second agent resume work without losing a newer handoff. It also adds local task coordination and makes installation problems easier to diagnose. The stable channel remains on 0.11.0.

## Try it in an isolated profile

Use Node.js 22.12 or newer on the 22 line, or Node.js 24. Use a disposable OS account or follow the profile isolation instructions in MANUAL_TESTING.md. Opening a new terminal alone does not isolate your profiles. Do not mix the candidate with a running stable session on the same notes.

Before publication, use the local archive. Check its digest against `SHA256SUMS`, then run the following in the directory containing the archive.

```sh
npx --yes --package=./andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install
```

After the candidate is published on npm, select the exact version.

```sh
npx @andriilavrekha/breadcrumbs@0.12.0-rc.1 install
```

After the GitHub prerelease is public, this pinned archive is an alternative.

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.12.0-rc.1/andriilavrekha-breadcrumbs-0.12.0-rc.1.tgz breadcrumbs install
```

Select Claude Code, Codex, Gemini (agy, the Antigravity CLI), Grok Build or Hermes. Restart the host. Check `breadcrumbs status -g codex` and `breadcrumbs doctor -g codex --probe` for a managed Codex install, substituting your host. Confirm that the active version is 0.12.0-rc.1. To test native Claude Code or Codex hooks, register the extracted package as a local marketplace in a separate disposable profile. Review any new hook trust prompts yourself. Native marketplace references on `stable` keep the stable version.

## Resume a project and protect a handoff

- Run `breadcrumbs resume .` to see the next action, blockers, failed gates and evidence. Use `breadcrumbs check . --json` for a read-only health report. Search current decisions with `breadcrumbs search . --query "timeout"`.
- All six MCP tools retain their names. Read the exact project directory, confirm the returned path and use its `revision` as `expectedRevision` for each save. A conflicting save returns current values for reconciliation. Use `sections` to update related sections, runtime, gates and status together. Only Done supports guarded append.
- Checkpoints track acknowledged turns. Startup reports interrupted or overlapping work. A branch switch, changed local files and stale test evidence can prompt a recheck. Codex stop reminders remain advisory. Claude Code can block once per session.
- Workers can claim tasks with dependencies, report checks and release work. Task ownership coordinates local writers and does not provide authentication or cross-machine locking. Use `transfer` to preview copying a section between worktrees.
- Project lists support filters and pagination. Sensitive notes and notes with `index_progress: false` stay out of refreshed indexes. Use `breadcrumbs forget .` to remove a cached summary. Commit policy and index policy are separate.

See WORKFLOWS.md in the package for commands and examples.

## Migration and recovery

1. Back up notes and settings. If a compaction receipt exists, finish recovery with the original CLI version and original options before switching versions. Preserve the archive and receipt if the hashes disagree. This release treats encoding repair as an explicit option and keeps prose-only task sections active.
2. Existing schema 1 notes are supported. New notes use a portable path. Older writers do not enforce the revision guard. Keep a single writer until every agent uses a compatible server.
3. Reinstalling keeps an active managed runtime. The stable updater refuses a prerelease. Test this candidate with a fresh runtime and fresh host profiles. Reconcile edited or pre-v0.8 managed blocks manually. A native plugin can take precedence over managed installation. Retained 0.10 and 0.11 launchers keep their earlier managed instructions. Check `breadcrumbs state list` for prior opt-outs before prompting or updating notes. Use the candidate CLI for diagnostics and cleanup of candidate-managed profiles.
4. Claude Code with `CLAUDE_CONFIG_DIR` explicitly set to the default `~/.claude` reads a different MCP registry from a profile with the variable unset. Keep the environment consistent. Hermes registration now uses the absolute Node executable. Ambiguous Hermes ownership requires manual review.
5. The Hermes remote skill needs the public candidate tag. Project-only MCP setup uses the versioned public archive and needs the GitHub asset. Before those are public, exercise the local managed launcher instead.

## Limits and fallback

A direct MCP rehearsal checks the server. It cannot establish hook trust or prove how a signed-in agent responds. See RELEASE_CHECKLIST.md for tested hosts and outstanding checks. This candidate does not include automatic background upgrades or cross-machine synchronization.

To return to stable, leave the disposable profile and reopen the unchanged stable profile. For a fresh stable installation, run `npx @andriilavrekha/breadcrumbs install`. Managed rollback requires a verified previous local release and does not switch native marketplace plugins.
