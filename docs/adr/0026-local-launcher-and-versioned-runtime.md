# ADR 0026 — Launch managed integrations through a local launcher and versioned runtime

Accepted on 2026-12-13 for v0.10.0. Design: [unified installation and updates](../superpowers/specs/2026-12-13-unified-installation-and-updates-design.md).

## Context

Through v0.9.0, each managed integration pins a release by writing `npx -y <versioned tarball URL> mcp` into the host's configuration. An update therefore rewrites every managed configuration file. If the npx cache is evicted, the next MCP start needs the network. Nothing gives the user a stable `breadcrumbs` command after npx exits.

## Options

| Option | Benefits | Costs |
| --- | --- | --- |
| Keep pinned npx specs and rewrite them on update | Already implemented through `managedSpec`. No new storage. | Each update edits every host profile. Offline startup depends on the npm cache. No stable command on PATH. |
| `npm install -g <tarball>` | Stable binary on PATH with little code | Tied to the active Node version, so switching with nvm breaks it. Files are replaced in place under running sessions. Rollback needs the old archive. |
| Breadcrumbs-owned home with a launcher and versioned releases | Configs never change after install. Offline after install. Atomic activation and local rollback. | The most code: launcher contract, state file, journal, retention and recovery. |

## Decision

Use the third option. `~/.breadcrumbs` (overridable with `BREADCRUMBS_HOME`) holds `bin/launcher.mjs`, terminal shims, `versions/<v>/`, one schema-versioned `state.json` (active and previous version, operation ID, enrolled integrations) and a separate `pending.json` journal. Managed MCP entries run `node <absolute launcher path> mcp`. The launcher reads `state.json` once per process and imports the active release, so a running session keeps its version until the host restarts.

The launcher is dependency-free and carries a contract number. An update replaces it only when its digest differs, using a same-directory rename. A release that requires a newer launcher contract does not activate under an older one. The installer prints how to add `<home>/bin` to PATH and never edits shell profiles or overwrites another package's binary.

## Consequences

- A routine update writes only `versions/`, managed skill copies, the launcher and `state.json`. The pointer switch is the only atomic step.
- Keep the active and previous releases and the most recent operation's backups. Removing the last integration keeps the runtime. Only an explicit self-uninstall removes `<home>`, never project data.
- Migration rewrites v0.9.0 npx-pinned entries to the launcher only when their complete known shape matches.
- The progress data directory `~/.awesome-progress-tracker/` is unaffected.
