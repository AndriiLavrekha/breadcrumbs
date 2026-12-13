# Breadcrumbs v0.9.0

This stable release promotes the runtime tested in v0.9.0-rc.2. It includes the fixes developed since v0.8.1. Existing project files and saved preferences need no migration.

## Highlights

- Concurrent local sessions coordinate progress, index and opt-out writes. If a writer exits unexpectedly, the next writer can recover its lock.
- Interrupted compaction can resume from a temporary record of file hashes. If an archive write fails, the full Done submission stays in Progress.md. Review manual changes before retrying a conflicting move.
- Project discovery handles overlapping roots and reports unreadable locations. Individual edits no longer make an old full scan look recent.
- Claude Code and Codex installers check managed files before changing them and roll back failed updates. The bundled MCP server runs without a local dependency installation.
- Generated install commands pin the release archive and support npm 12. Hermes recognizes disabled servers and reports failed setup.
- Markdown edits preserve surrounding sections, fenced examples and line endings. Hooks recognize a previously initialized project when its progress file goes missing.

## Install or upgrade

```bash
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.9.0/andriilavrekha-breadcrumbs-0.9.0.tgz breadcrumbs help
```

Alternatively, verify the attached archive against `SHA256SUMS` and install it with `npm install -g ./andriilavrekha-breadcrumbs-0.9.0.tgz`.

Update native plugins through their marketplaces and restart the agent. For CLI-managed Claude Code or Codex, rerun the installer with the same roots. For Hermes, uninstall the previous managed integration before installing with `breadcrumbs install -g hermes --verify`. For Antigravity, refresh the shared skill and point its MCP configuration at the v0.9.0 package.

See the [installation guide](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0/README.md), [provider verification record](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0/RELEASE_CHECKLIST.md) and [local writer limits](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0/docs/adr/0025-local-writer-coordination.md).
