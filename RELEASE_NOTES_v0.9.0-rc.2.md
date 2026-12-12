# Breadcrumbs v0.9.0-rc.2

This candidate supersedes [v0.9.0-rc.1](https://github.com/AndriiLavrekha/breadcrumbs/releases/tag/v0.9.0-rc.1). **v0.8.1 remains the stable release.**

## Changes since RC1

- npm 12 can fetch the pinned GitHub archive. The installer sets `npm_config_allow_remote=root` for the MCP process only. The documented CLI examples use the equivalent per-command flag.
- Hermes status and rollback now recognize the title and blank separator printed by Hermes 0.23.4. A disabled server is reported as disabled.
- Reinstalling Claude Code or Codex support migrates matching RC1 configurations. User-edited managed blocks still require reconciliation.

This release includes the [RC1 improvements](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.2/RELEASE_NOTES_v0.9.0-rc.1.md) to local writer coordination, history recovery, installation rollback, discovery and the bundled MCP runtime.

## Try this candidate

```bash
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.9.0-rc.2/andriilavrekha-breadcrumbs-0.9.0-rc.2.tgz breadcrumbs help
```

You can also download the attached archive and run `npm install -g ./andriilavrekha-breadcrumbs-0.9.0-rc.2.tgz`. For a managed Hermes upgrade, run the new CLI's `breadcrumbs uninstall -g hermes` before reinstalling with `breadcrumbs install -g hermes --verify`. This removes any disabled managed entry left by RC1.

See the [release checklist](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.9.0-rc.2/RELEASE_CHECKLIST.md) for provider coverage and outstanding interactive checks.
