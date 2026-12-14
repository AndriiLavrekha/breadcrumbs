# Repository Guidelines

## Project Structure & Module Organization

The TypeScript implementation is in `src/`: `cli.ts` provides the package CLI, `hook/` contains lifecycle validation and adapters, and `mcp/` implements the MCP server, Markdown parsing, and project index. Tests mirror those areas in `tests/hook/`, `tests/mcp/`, and `tests/plugin/`. Keep reusable project files in `templates/project-progress/`; agent-facing guidance belongs in `skills/`, `agent-instructions/`, and `hooks/`. Built JavaScript is emitted to `dist/` and should not be edited directly.

## Build, Test, and Development Commands

- `npm ci` installs the locked dependency set.
- `npm run build` compiles TypeScript to `dist/`.
- `npm test` runs the complete Vitest suite once.
- `npm run test:mcp` runs only MCP tests while iterating on server behavior.
- `npm run typecheck` checks source and tests without producing a release artifact.

Use `npm run mcp` only after building when manually exercising compiled entry points.

## Release Process

1. Fetch `origin/main` and tags. Start from the latest reviewed changes on `main`. Preserve unrelated work and confirm the intended tag is unused. Use a new version for corrections to a published release.
2. **Update all agent versions before creating a tag or GitHub release.** Use the same version without the leading `v` in `package.json`, both root version fields in `package-lock.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` under `metadata.version`, and `.codex-plugin/plugin.json`. The Codex marketplace points to the local plugin. Verify that Hermes uses the matching tagged skill and archive, and that Antigravity and other MCP clients receive that version in the server handshake.
3. Update current install examples in `README.md` and `TESTING.md`, the release notice, and the stable badge for stable releases. Keep historical release notes and migration fixtures intact. Write `RELEASE_NOTES_vX.Y.Z.md` for the target version. Record provider checks and gaps in `RELEASE_CHECKLIST.md` using `MANUAL_TESTING.md`.
4. Run `npm ci`, `npm run build`, `npm run typecheck`, `npm run bench:build` and `npm test`. Include regenerated `dist/` changes. Pack with `npm pack` outside the checkout, test the archive in disposable profiles and verify the manifests, CLI aliases, six MCP tools and reported versions. Stop for a version mismatch or a release-blocking failure. Never change a user's installed agents to test a release.
5. Commit and push the verified changes. Wait for successful Windows and Ubuntu CI on that exact commit. Tag it with an annotated `vX.Y.Z` tag and push the tag. Attach the tested `andriilavrekha-breadcrumbs-X.Y.Z.tgz` and `SHA256SUMS` to the matching GitHub release. For stable releases, attach an identical `breadcrumbs.tgz`, list both archives in `SHA256SUMS`, and verify the downloaded digests match each other and the manifest. After CI passes on the tagged commit, fast-forward `stable` with `git push origin "vX.Y.Z^{commit}:refs/heads/stable"`. Mark the release as **Latest** with prerelease disabled. Mark release candidates as prereleases, keep the existing stable release latest and never move `stable` for a candidate.
6. Confirm the public tag, release flags and download checksum. Test the public package and tagged Hermes skill. Verify the GitHub latest endpoint for stable releases. When npm publication is authorized, publish the same verified archive with the appropriate dist-tag and verify it independently. Report any registry or sign-in blocker separately.

## Coding Style & Naming Conventions

Write TypeScript as ESM with explicit `.js` import specifiers, two-space indentation, semicolons, and double-quoted strings. Use `camelCase` for values and functions, `PascalCase` for types and interfaces, and kebab-case for Markdown and config files. Follow the surrounding code; this repository has no configured formatter or linter. Keep Markdown progress templates human-readable and avoid placing secrets in them.

## Testing Guidelines

Add or update a focused Vitest test for each behavior change. Name test files `*.test.ts`, group cases with `describe`, and state observable behavior in `it` descriptions. There is no configured coverage threshold, but run the relevant focused command plus `npm test` and `npm run typecheck` before opening a pull request.

## Commit & Pull Request Guidelines

Recent history favors short, imperative Conventional Commit-style subjects: `feat: add ...`, `fix: ...`, `docs: ...`, and `chore: ...`. Keep commits narrowly scoped. Pull requests should explain the problem and behavior change, link related issues when available, list verification commands and results, and include screenshots or command output for user-visible plugin, hook, or documentation changes.
