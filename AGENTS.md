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

Use this procedure for every stable release and release candidate. Keep one release owner, one tested commit and one tested archive throughout. Replace `X.Y.Z` with the full package version, including any prerelease suffix. The Git tag adds a leading `v`.

### 1. Establish scope and authority

- Confirm the release type, version, included commits, repository, and permission to push, tag, create a GitHub release, move the stable branch and publish to npm. Reuse authorization already given. A local preparation request ends before any public write.
- Read `project-progress/Progress.md` when present, check `git status -sb`, run `git fetch origin main --tags` and review `git log --oneline origin/main..HEAD`. Work in a clean release worktree containing the latest reviewed main. Preserve unrelated work. If main diverged, reconcile it and repeat verification.
- Check local tags, `git ls-remote origin refs/heads/main refs/heads/stable refs/tags/vX.Y.Z`, GitHub releases and `npm view @andriilavrekha/breadcrumbs versions --json`. For a new release, stop if the version is taken. For an interrupted release, follow section 7. Never move a published tag or reuse a published version.
- Check repository access and `npm whoami --registry=https://registry.npmjs.org`. Confirm the account can publish under `@andriilavrekha`. If login is needed, have the owner complete npm's web sign-in. Continue independent checks. Never request, print or store tokens, OTPs, browser approval links or profile contents.

### 2. Align the release before tagging

Set the same version without `v` in all six locations.

| File | Fields |
| --- | --- |
| `package.json` | `version` |
| `package-lock.json` | `version` and `packages[""].version` |
| `.claude-plugin/plugin.json` | `version` |
| `.claude-plugin/marketplace.json` | `metadata.version` |
| `.codex-plugin/plugin.json` | `version` |

- Confirm `.agents/plugins/marketplace.json` still references the local Codex plugin. Check the tagged Hermes skill URL, project-scope archive URL and MCP handshake against the same version. Never replace historical migration fixtures or earlier release notes.
- Update the README notice, current versioned fallbacks in README and TESTING, CLI examples, supported hosts and any changed manual tests. Keep `npx @andriilavrekha/breadcrumbs install` as the stable npm entry. Never use the unrelated unscoped npm name. Keep the stable badge and native marketplace refs on stable during prereleases. Document the candidate separately.
- Write `RELEASE_NOTES_vX.Y.Z.md` with install instructions, changes, migration limits, restart or trust steps, known gaps and fallback. Add a dated evidence section to [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md). Follow [MANUAL_TESTING.md](MANUAL_TESTING.md) and distinguish automated, real CLI and signed-in checks. Mark missing checks explicitly.

### 3. Prove the candidate locally

1. Run `npm ci`, `npm run build`, `npm run typecheck`, `npm run bench:build` and `npm test`. Run focused checks for changes too. Run the suite in a separate process from manual host checks with `PROJECT_PROGRESS_ROOTS` unset. Review the generated `dist/` diff and include it in the commit. Never edit built files by hand. CI runs the committed runtime and rebuilds twice from empty output directories.
2. Use a new directory outside the checkout for assets. Run `npm pack --pack-destination <assets>` from the release checkout. Inspect the archive contents and extract into a path with spaces. Verify package identity, version, plugin manifests, the three CLI names, launcher, skill and six MCP tools. Re-run the packaged acceptance scenario after any change to a shipped file.
3. Isolate HOME, USERPROFILE, BREADCRUMBS_HOME, AWESOME_PROGRESS_TRACKER_HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, HERMES_HOME, GROK_HOME and npm cache for host tests. Use an empty disposable home outside Windows system temp for Codex. Keep the actual publishing session separate. Check where each host writes before installing anything. Never modify real agent profiles, grant hook trust or repair an installed host to test a release.
4. Exercise Claude Code and Codex native plugins and managed installs, Gemini (agy), Grok Build and Hermes. Verify picker defaults, Space, arrows, cancellation, explicit targets, install twice, status, doctor, uninstall, preservation of user edits and opt-outs, and the previous release compatibility path. Start CLI and MCP offline from another directory after removing the disposable package installation and cache. Check the version and six tools plus read, update and read-back.
5. Stop on a failed gate, version mismatch or release blocker listed in MANUAL_TESTING. Record the command and failure. Do not weaken tests. Resolve the cause and rerun affected checks. When evidence changes a packaged checklist, repack and retest the final bytes before publication.

### 4. Freeze the archive and commit

- Keep `andriilavrekha-breadcrumbs-X.Y.Z.tgz` outside Git. For stable releases copy those exact bytes to `breadcrumbs.tgz`. Generate `SHA256SUMS` with lowercase SHA-256, two spaces and each base filename. Confirm both digests match. For candidates list only the versioned asset. Record the digest and asset directory in the local handoff.
- Run `npm publish <archive> --access public --tag latest --dry-run` for stable or substitute the candidate dist-tag. Verify the name and version. Do not pack again between the dry run and publication.
- Review `git diff --check`, staged files and release notes. Exclude scratch homes, credentials, archives and checksums from Git. Commit, record `git rev-parse HEAD`, then push the verified changes through the repository's authorized main or PR path. Never force-push. Check the actual main SHA after merging.

### 5. Gate the tag on CI

Wait for **both** Windows and Ubuntu jobs in [CI](.github/workflows/ci.yml) to succeed on the exact release commit on main. Check the run's head SHA and both job conclusions. A green run on a different commit is insufficient. If the merged tree changed, repeat local verification and packaging. Recheck that the tag is unused and stable can fast-forward.

```sh
git tag -a vX.Y.Z <verified-sha> -m "Breadcrumbs vX.Y.Z"
# Stable only
git push --atomic origin refs/tags/vX.Y.Z "vX.Y.Z^{commit}:refs/heads/stable"
# Release candidate only, instead of the stable push
git push origin refs/tags/vX.Y.Z
```

Run only the push for this release type. Quote revision expressions in PowerShell. Verify the peeled remote tag with `git ls-remote origin "refs/tags/vX.Y.Z^{}"`. For stable, `git ls-remote origin refs/heads/stable` must resolve to the same SHA. Never advance stable for a prerelease.

### 6. Publish and verify each channel

| Channel | Stable | Release candidate |
| --- | --- | --- |
| GitHub | Latest, draft and prerelease disabled, both archives plus SHA256SUMS | Prerelease, never Latest, versioned archive plus SHA256SUMS |
| npm when authorized | Public, `--tag latest` | Public, `--tag next` unless another candidate tag was agreed |
| Native marketplaces | Verify both clients follow `stable` | Leave `stable` unchanged |

1. Create the GitHub release from the existing tag using the notes file and tested assets. With `gh release create`, pass `--verify-tag` and either `--latest` or `--prerelease --latest=false`. Check the public release flags and the GitHub latest endpoint. Download the assets anonymously. Compare every digest against both the local checksum and the downloaded manifest. Verify the tagged Hermes skill against the archive. Run the downloaded CLI and six-tool handshake in a disposable profile.
2. For stable, confirm the public `releases/latest/download/breadcrumbs.tgz` URL works and both new marketplace installs report the expected version. For candidates, confirm the previous stable release remains latest.
3. Publish the exact verified tarball with `npm publish <archive> --access public --tag latest --registry=https://registry.npmjs.org` or the appropriate candidate tag. Use a real interactive terminal. If npm requests browser approval, open its prompt, notify the owner immediately and let them approve. Never handle their authentication factors.
4. Verify `npm view @andriilavrekha/breadcrumbs dist-tags --json` and fetch the corresponding public tarball without authentication. Require the same SHA-256 as GitHub. From an empty directory with a fresh consumer cache and disposable profiles, run the exact public install, then status and doctor. For a candidate use `npx @andriilavrekha/breadcrumbs@X.Y.Z install`. Confirm the active version in a fresh home. A successful publish command alone is insufficient.

### 7. Recover and hand off

- If interrupted, inspect the remote commit, tag, stable ref, GitHub flags and assets, npm version and dist-tags first. Resume only missing steps with the original verified archive. If npm returns 401 or requires approval, leave the successful GitHub release intact and report npm separately. Check registry visibility before retrying. Never overwrite mismatched assets, retag or unpublish as an automatic repair.
- Keep immutable release evidence outside the tagged tree. Add post-publication results to the local progress file or a separate documentation commit. Clean only verified disposable directories. Leave the worktree clean.
- Report the version, SHA, CI run, release and npm links, archive SHA-256, public install command, test counts, host coverage, skipped checks and any remaining action. Clearly identify partial publication.

## Coding Style & Naming Conventions

Write TypeScript as ESM with explicit `.js` import specifiers, two-space indentation, semicolons, and double-quoted strings. Use `camelCase` for values and functions, `PascalCase` for types and interfaces, and kebab-case for Markdown and config files. Follow the surrounding code; this repository has no configured formatter or linter. Keep Markdown progress templates human-readable and avoid placing secrets in them.

## Testing Guidelines

Add or update a focused Vitest test for each behavior change. Name test files `*.test.ts`, group cases with `describe`, and state observable behavior in `it` descriptions. There is no configured coverage threshold, but run the relevant focused command plus `npm test` and `npm run typecheck` before opening a pull request.

## Commit & Pull Request Guidelines

Recent history favors short, imperative Conventional Commit-style subjects: `feat: add ...`, `fix: ...`, `docs: ...`, and `chore: ...`. Keep commits narrowly scoped. Pull requests should explain the problem and behavior change, link related issues when available, list verification commands and results, and include screenshots or command output for user-visible plugin, hook, or documentation changes.
