# Glossary

## Active Hermes profile

The Hermes configuration context selected by the current Hermes CLI environment. The package installer lets Hermes resolve it and never derives or edits the profile filesystem path itself.

## Hermes-native installation

Direct use of Hermes management commands (`hermes skills install`, `hermes mcp add`) without the Breadcrumbs package installer.

## Host

An agent application that runs Breadcrumbs: Claude Code, Codex, Hermes, Grok Build or Gemini (agy, the Antigravity CLI). Breadcrumbs never installs or upgrades a host.

## Handoff revision

The hash of the exact bytes read from Progress.md. A client returns it with a write to detect changes since that read. A Git commit recorded as test evidence is a separate identifier.

## Integration

The Breadcrumbs components (skill, MCP server, hooks) installed into one host profile.

## Native plugin integration

An integration the host owns, installed through the host's own plugin marketplace. Breadcrumbs may ask the host to update it but never edits its files.

## Managed integration

An integration the Breadcrumbs CLI wrote, either directly as recognized files or by delegating to the host's management commands. Breadcrumbs owns it only while its complete known shape still matches.

## Package-managed installation

Older name for a managed integration in Hermes, such as one created by `breadcrumbs install -g hermes`. Prefer **managed integration**.

## Project-progress skill

The reusable `SKILL.md` workflow that tells an agent when and how to maintain project-local Markdown progress state.

## Progress source of truth

`project-progress/Progress.md` in the tracked project. The global project index and MCP responses are derived views and must not replace it.

## Last runtime

The one line naming the provider, agent, model, and effort of the session that last updated `project-progress/Progress.md`. SessionStart repeats it.

## Tracker MCP server

The Node stdio server started by `breadcrumbs mcp`. In Hermes it's registered as `breadcrumbs`; discovered tools are prefixed `mcp_breadcrumbs_`.
