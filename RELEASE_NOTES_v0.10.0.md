# Breadcrumbs v0.10.0

Install Breadcrumbs with one command.

```sh
npx @andriilavrekha/breadcrumbs install
```

Choose hosts in the terminal, use `--all` for detected supported hosts, or select one with `-g claude`, `-g codex` or `-g hermes`. Without a terminal, the default is Claude Code. Follow the printed PATH instructions, then run `breadcrumbs status` and `breadcrumbs doctor`.

## What changed

- Managed user integrations launch a local copy with Node. The CLI and MCP server can start offline after installation, even after the npm cache is cleared.
- Claude Code and Codex retain control of native plugin integrations. Even `install -g claude` enrolls an existing native plugin and skips managed files. New native marketplace installations follow the stable branch.
- Project-local MCP entries continue to use npx. The installer leaves shell profiles and other packages' commands alone.

## Migration and limits

Unmodified Breadcrumbs user configs migrate on reinstall. Back up and manually migrate pre-v0.8 Claude Code and Codex files. The installer refuses edited blocks. Existing Hermes names require manual resolution. Avoid removing a Claude marketplace just to change its ref because removal can delete plugin data.

This release covers installation and offline launch. The unified update and rollback commands are still planned.

If the npm package is unavailable, use the GitHub archive.

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/latest/download/breadcrumbs.tgz breadcrumbs install
```
