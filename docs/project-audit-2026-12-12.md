# Breadcrumbs project audit and improvement plan

For the implementation status and subsequent verification, see the [roadmap results](roadmap-results-2026-12-12.md). The findings, counts and limitations below describe the initial audit.

Reviewed the working tree starting at `718a069` on 12 December 2026. The review followed the documented CLI, plugin, hook, Markdown, index and benchmark workflows. It prioritizes failures that lose work, select the wrong project or prevent startup. Severity reflects user impact. The tests cover specific cases and cannot establish that every defect has been found.

## Findings fixed in this change

| Priority | Observed failure | Change and regression evidence |
| --- | --- | --- |
| High | A clean plugin checkout could not load the MCP SDK. The old test only checked that the entry file existed. | Bundle the SDK and Zod into `dist/src/mcp/runtime.js`. The plugin test copies the built files and package metadata outside the checkout and calls `tools/list` without installed dependencies. |
| High | A malformed byte in Progress.md could be rewritten as a replacement character. | Use one strict UTF-8 reader before guarded writes, handoff updates, compaction and archive edits. Tests compare the original bytes after rejection and check BOM preservation. |
| High | Replacing a section could remove the next top-level heading. Unclosed fences and line-based folds could hide later content. | Share heading boundaries across readers and writers. Refuse ambiguous edits, skip malformed compaction sources, and keep fenced Done content intact even above the fold threshold. See `tests/mcp/writer.test.ts` and `tests/compact.test.ts`. |
| High | Archive appends could land under an unrelated heading or match a fenced example. Open tasks with extra spacing could be archived. | Locate the real archive section and recognize spaced open checkboxes. Regression fixtures exercise both cases. |
| High | A committed MCP edit could return as a failure when the cache was unwritable, dropping the recovery payload for a failed archive append. | Return `updated: true`, `indexError` and any `unarchivedItems` together. The server test fails both destinations and checks the saved file. |
| High | Concurrent calls in one process dropped project entries and opt-outs. Malformed JSON rows could break later updates. | Serialize the entire read, modify and write sequence per file, filter unusable rows and retain valid neighbors. Tests exercise concurrent callers, malformed collections and recovery. No cross-process lock was added. |
| High | Exact paths could resolve to an unrelated project name. Standalone Progress.md files and drive roots could report the wrong folder. | Treat absolute and explicit relative paths as paths. Preserve names such as `org/repo`. Test with and without a populated cache and with POSIX and Windows paths. |
| High | Two initializers could overwrite the same template. Substitution also interpreted dollar sequences in names and paths. | Use exclusive creation by default, fill placeholders once and validate single-line names before creating files. Explicit `--force` still overwrites templates. |
| Medium | A failing doctor report could exit successfully. Local and MCP-only installs checked unrelated global files. Windows rejected the npx command shim. | Propagate the exit code, check only the requested scope, and launch the fixed Windows version check through the command interpreter. CLI tests invoke the built executable. |
| Medium | Repeated installs changed literal roots or discarded malformed server lists. | Preserve literal replacements and reject invalid server collections. Tests verify the original configuration survives. |
| Medium | Hand-off metadata could satisfy freshness by itself, attribute work to an earlier session, or repeatedly block without an ID. Nested Git checkouts missed edits to dirty files. | Require existing frontmatter, restore previous handoff identity on read-only turns and use the working session ID on completion. Warn when there is no ID. Resolve Git status paths from the repository root. See `tests/plugin/cc-adapter.test.ts`. |
| Medium | Discovery repeated overlapping work, persisted relative paths, and could abandon a refresh after one bad file. Markdown index updates lagged behind JSON. | Bound traversal to eight concurrent directories, deduplicate resolved roots, report read failures, preserve last known summaries and update an existing Markdown index. Escape all table cells. |
| Medium | Frontmatter writes could update a different duplicate key than the one read, or bury a malformed header. Generated lines mixed line endings. | Match the last effective key, reject unterminated headers and preserve the document line ending when editing sections and metadata. |
| Medium | Raw benchmark records could crash normalization. Invalid token counts distorted scores and distinct POSIX directories could be treated as identical. | Skip malformed raw records, report invalid graded input with line numbers, and distinguish Windows paths from POSIX paths. See `tests/bench/`. |
| Medium | The npm allowlist omitted the Claude plugin manifest, command and linked testing guide. The guides named obsolete tools and missed the gates tool. | Include the missing files, document the six tools and correct provider-specific manifest references. Verify the packed contents and install offline. |
| Low | Several independent runtime cases shared one five-second timeout and expired under Windows load. | Split the cases without increasing the timeout or dropping assertions. |

## Decisions and limits

- The new build step uses the Rolldown version already locked by the test toolchain. The SDK and Zod are build dependencies. Shipping their generated runtime adds a tracked artifact and requires rebuilding it when dependencies change. The build emits third-party notices alongside it.
- The project index is a cache. A partial refresh can retain stale summaries for unreadable paths. Consult `diagnostics` and use a direct read before acting on a summary.
- The per-file queue follows [ADR 0020](adr/0020-content-hash-write-guard.md). Independent agent processes can still race. Archive and progress writes are separate operations. An abrupt process exit can prevent the recovery response from reaching a caller.
- The Markdown parser supports the repository's documented subset. Automatic encoding repair still uses heuristics. Review the compact dry run before applying large changes.

## Verification

Windows, Node.js 24.20.0, npm 11.19.0. The baseline had 477 passing tests and one skip. The final suite had **541 passing tests, one skip and zero failures** across 23 files. The increase includes cases split out of two slow tests. The skipped executable symlink check requires POSIX.

| Check | Result | Evidence |
| --- | --- | --- |
| Locked install, application and benchmark builds | PASS | `npm ci`, `npm run build` and `npm run bench:build` completed. All 23 built files had identical hashes on a repeat application build. |
| Type and diff checks | PASS | `npm run typecheck` and `git diff --check` completed. |
| Packed installation | PASS | Packed 48 files, checked both manifests, command, runtime and notices, and installed the tarball offline with development dependencies omitted. npm warned about the package's prepare script. The installed files ran without needing a build. |

### Breadcrumbs self-test

The agent was Codex. The projects and homes were disposable. MCP was available through an in-memory client and local stdio. PASS here means the specified component ran. Agent behavior inside a live host is a separate release check.

| Scenario | Result | Evidence and limits |
| --- | --- | --- |
| New project prompt | PARTIAL | The hook emitted initialization guidance. A live agent's response to that guidance was not exercised. |
| Existing uninitialized project and opt-out | PARTIAL | Tested initialization guidance and suppression after opt-out in the adapter. No live host prompt test. |
| Existing initialized resume | PASS | Adapter tests checked the resume context and session handoff. |
| Progress file updates | PASS | File-backed MCP tests checked section edits, gate changes, status changes, conflicts and archive recovery. |
| Hook validation | PASS | Hook and adapter suites passed, including nested Git directories and missing session IDs. |
| MCP refresh and list | PASS | Server tests covered partial refresh. The offline package returned the temporary project through stdio. |
| Global index update | PASS | The temporary home listed the project immediately after CLI initialization. |
| Privacy and commit policy | PARTIAL | Existing automated policy checks passed. Live host enforcement was not exercised. |
| Uninstall and status | PASS | Codex CLI-managed setup passed doctor, uninstall cleared its three managed components and the temporary project's Progress.md remained. |
| Native Claude, Codex, Hermes and Antigravity host sessions | NOT TESTED | Run the [provider checklist](../MANUAL_TESTING.md) in disposable host profiles before release. Hermes CLI tests used simulated command results. |

The failures found and the changes that addressed them are listed above. The next verification priorities are independent-process writes and real host installation.

## Proposed roadmap

The order favors preserving user work and making releases reproducible. These are proposed goals. Each row has an independent completion check. S means a focused change, M means several related changes and L means a design decision plus migration or recovery tests.

| Order | Goal | Proposed work | Completion check | Size |
| --- | --- | --- | --- | --- |
| 1 | Preserve updates across processes | Reproduce collisions with two CLI processes, then compare per-project state files with an OS-managed lock. Record the decision and test migration from existing JSON before changing persistence. | No lost opt-outs in 100 paired runs. A killed writer leaves the next operation usable. | L |
| 2 | Recover interrupted history moves | Define a recoverable fold operation keyed by the original content hashes. Exercise termination between each write and retry with the same input. | Every original item is recoverable exactly once after restart. Concurrent manual edits survive. | L |
| 3 | Make installation reversible | Plan managed edits before writing, validate every target and restore unchanged originals if a later step fails. Cover user-created files and modified managed blocks. | Inject failure at each write. Unrelated files stay byte-identical and any incomplete rollback is reported. | M |
| 4 | Verify each distribution | Run the isolated tarball check on both Windows and Linux CI. Test the committed runtime and compare clean builds. Use a disposable profile for the host checks in [MANUAL_TESTING.md](../MANUAL_TESTING.md). | The same release candidate passes offline installation, six-tool discovery, init, update, uninstall and status on both platforms. Record host versions. | M |
| 5 | Make upgrades predictable | Once the published package and version are confirmed, replace moving Git references in generated setup instructions with the release version. Keep documented legacy aliases. | A fixture from the previous release upgrades, retains unrelated configuration and can roll back to the prior version. | M |
| 6 | Keep summaries current at scale | Distinguish the last full refresh from individual upserts. Measure scans of overlapping roots, slow directories and 1,000 projects before adding incremental refresh. | An upsert cannot make a stale scan look fresh. Publish scan duration, memory usage and duplicate count for the fixture. | M |
| 7 | Make editing predictable | Generate round-trip cases for mixed line endings, multilingual text, nested tasks, duplicate keys and fences. Separate deliberate encoding repair from routine compaction if false positives persist. | Every supported fixture preserves untouched content. A second compaction moves nothing new. | M |
| 8 | Simplify provider maintenance | Separate CLI argument handling from provider-specific config and status checks when the next provider change lands. Use shared install, verify and uninstall contract tests first. | Each provider passes the same applicable contract cases without changing public flags or output. | M |
| 9 | Make benchmark scores reproducible | Keep small anonymized transcript fixtures with known totals, include malformed usage and repeated records, and document treatment of non-action steps. | Normalization and scoring yield the same expected totals and paths on Windows and POSIX. | S |
| 10 | Prevent documentation drift | Compare documented tool names, package paths, provider capabilities and example commands against the registered tools and built package in CI. | Removing a tool or packaged file breaks a focused check that names the outdated example. | S |
