# Breadcrumbs v0.9.0-rc.1

This release candidate focuses on preserving project history and making installations repeatable. **v0.8.1 remains the stable release.**

## What changed

- Local CLI and MCP processes coordinate writes to the same files. Concurrent updates retain opt-outs and index entries, and a waiting writer can recover when the owner exits.
- Interrupted compaction can resume from a temporary record of file hashes. If the archive or source changes unexpectedly, compaction stops for review. A failed MCP archive operation leaves the full Done submission in Progress.md.
- The index distinguishes a full scan from a single update. Refresh reports unreadable locations. Equivalent paths share an index entry.
- If an initialized project loses its progress file, the hooks flag the missing file and ask before recreating it.
- Claude Code and Codex installations check managed files before writing and roll back failed changes. The installer preserves intervening user edits and reports any incomplete rollback.
- The plugin ships a self-contained MCP runtime. CLI-managed servers use this release's tarball. Reinstalling migrates matching older managed configurations without enabling Git dependencies.
- Markdown edits preserve surrounding sections, fenced examples and line endings. Benchmark replay handles repeated events and cumulative usage.

## Try the candidate

```bash
npx --yes --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.9.0-rc.1/andriilavrekha-breadcrumbs-0.9.0-rc.1.tgz breadcrumbs help
```

For a local installation, download the attached archive and run `npm install -g ./andriilavrekha-breadcrumbs-0.9.0-rc.1.tgz`. Existing projects keep their Markdown files and saved preferences. Run `breadcrumbs doctor` after updating. For Hermes, uninstall the earlier managed integration before installing this version.

## Testing and limits

The release tests cover cross-process writes, interruption recovery, old configuration upgrades and an offline installation of the packed artifact. Codex completed a live MCP update and read-back. The full interactive provider matrix is still incomplete. See the [provider checks](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.1/RELEASE_CHECKLIST.md) and [manual test guide](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.1/MANUAL_TESTING.md).

Writer coordination assumes a shared local temporary directory and process namespace. New archives and managed files require hard-link support. Keep the temporary compaction receipt with the project until recovery finishes. See the [recovery design](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.1/docs/adr/0025-local-writer-coordination.md) for details.
