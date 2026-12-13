# ADR 0027 — Serve native plugin marketplaces from a `stable` branch

Accepted on 2026-12-13 for v0.10.0. Design: [unified installation and updates](../superpowers/specs/2026-12-13-unified-installation-and-updates-design.md).

## Context

The Claude Code and Codex marketplaces resolve the plugin as `source: "./"` on the repository's default branch. Release candidates are committed to `main` (for example `fe8ce12` for v0.9.0-rc.1), so a native plugin update can install a prerelease or unreviewed commit. Codex 0.177.3 accepts `owner/repo@ref` and `--ref` on `codex plugin marketplace add`. Claude Code 2.1.346 has no `--ref` flag on `claude plugin marketplace add`.

## Options

| Option | Costs |
| --- | --- |
| Pin each native install to `vX.Y.Z` and re-add the marketplace on every update | Mutates host marketplace configuration on each update. |
| Keep release-candidate version bumps off `main` | Constrains everyday development to protect one consumer. |
| A `stable` branch that the release process fast-forwards to each stable tag | Existing native installs must re-add the marketplace once with the ref. |

## Decision

Use a `stable` branch. The release process fast-forwards it to the stable tag after CI passes on that commit, and never moves it for a release candidate. Native installs and `breadcrumbs update` use the host's ordinary marketplace refresh and plugin update against `stable`. If a host cannot reach the stable release, the updater reports the exact manual command rather than counting the host as updated.

## Consequences

- Verified on 2026-12-13 with Claude Code 2.1.346 and Codex 0.177.3: both pin a marketplace to a ref (`https://github.com/AndriiLavrekha/breadcrumbs.git#stable`, `codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref stable`) and follow that branch when it moves, ignoring newer commits on `main`.
- Migration offers a one-time marketplace re-add with the `stable` ref. It never re-adds the marketplace silently.
- The release checklist gains a step to fast-forward `stable` and verify it.
