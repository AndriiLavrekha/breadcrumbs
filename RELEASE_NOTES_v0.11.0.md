# Breadcrumbs v0.11.0

Choose Claude Code, Codex, Gemini (agy), Grok Build and Hermes from one interactive checklist.

```sh
npx @andriilavrekha/breadcrumbs install
```

## Choosing agents

Detected agents start checked. Use ↑ and ↓ to move, Space to toggle and Enter to install. Esc, Ctrl+C and `q` cancel without writing changes. Noninteractive installs still default to Claude Code. Existing native Claude Code and Codex plugins remain under their host's control.

## Two new user integrations

- **Gemini (agy)** targets Antigravity CLI. It installs the user skill and MCP server without changing the separate Gemini CLI's settings or shared GEMINI.md.
- **Grok Build** gets a user skill, instructions and MCP server.

```sh
npx @andriilavrekha/breadcrumbs install -g agy --verify
npx @andriilavrekha/breadcrumbs install -g grok --verify
```

Use the same agent selector with `install-mcp`, `status`, `doctor` and `uninstall`. Restart each selected host. These two integrations use the local Node launcher and do not install lifecycle hooks.

## Existing installations

Run `npx @andriilavrekha/breadcrumbs@latest install` to get the new installer. It keeps an existing active runtime. If your local CLI still reports 0.10.0, use the newer npm command for the new targets, including `npx @andriilavrekha/breadcrumbs@latest status -g agy`. This release does not add automatic updates or rollback. Existing manually edited blocks and pre-v0.8 managed configurations require manual reconciliation.

## GitHub fallback

```sh
npx --yes --allow-remote=root --package=https://github.com/AndriiLavrekha/breadcrumbs/releases/download/v0.11.0/andriilavrekha-breadcrumbs-0.11.0.tgz breadcrumbs install
```

Use the attached SHA256SUMS to verify either archive. Both names contain the same package.
