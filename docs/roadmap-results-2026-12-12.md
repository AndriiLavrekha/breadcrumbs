# Breadcrumbs roadmap results

This report follows the [project audit](project-audit-2026-12-12.md). The changes are in the working tree for the 0.8.2-rc.3 candidate. No release was published.

## Verification

| Environment | Result | Evidence |
| --- | --- | --- |
| Windows, Node 24.20.0 | PASS | 598 passed, two POSIX-specific checks skipped in 27 files with two workers. Two Git checkpoint cases timed out during an earlier four-worker run under load. The five-second test timeout was unchanged. |
| Ubuntu under WSL, Node 22.23.1 | PASS | 600 passed in 27 files with four workers, including the executable symlink and private-file mode checks. |
| Build and type checks | PASS | `npm run build`, `npm run bench:build` and `npm run typecheck` passed on both systems. A recursive comparison found identical Windows and Linux build outputs. |

## Goals and evidence

| Goal | Result | Evidence |
| --- | --- | --- |
| 1. Preserve concurrent updates | PASS | Two independent workers wrote 100 pairs. The file retained all 201 opt-outs including the pre-existing entry, and the index retained 200 new projects. A waiting process recovered after the owner was killed. No JSON migration was necessary. |
| 2. Recover interrupted moves | PASS | Tests cut off the first archive write, failed before each of two source replacements, retried on another date, and interrupted MCP between publication and shortening. Retries preserved a single copy. Recovery refused manual changes and a missing archive after partial completion. |
| 3. Reverse failed installs | PASS | Claude and Codex validate all managed files before editing. Injected failures at each Codex destination restored the old content. If another user edited a target, rollback preserved the edit and reported the unresolved file. Hermes command tests cover follow-up verification failures. |
| 4. Verify distribution | PARTIAL | The offline tarball smoke test exercises installation, status, init, six tools, reads, writes and removal. Windows and Ubuntu are in the CI matrix. Local host checks are below. Hosted CI and live model sessions remain unverified. |
| 5. Make upgrades predictable | PARTIAL | A disposable Ubuntu profile used the actual tagged `v0.8.2-rc.2` CLI, upgraded to this checkout with changed roots, then reinstalled the older CLI. Doctor passed and a recursive diff of the restored profile was empty. The public npm metadata request returned HTTP 404. Generated commands still use GitHub. |
| 6. Keep summaries current | PASS | Single-project writes preserve the last successful scan timestamp. Missing, stale, partial or differently configured scans recommend refresh. Measurements below cover overlapping roots and slow reads. |
| 7. Make editing predictable | PASS | Generated fixtures include multilingual prose, nested tasks, fenced examples, duplicate keys and mixed line endings. Tests check repeated compaction and preservation of unaffected content. Encoding repair remains heuristic outside fences. |
| 8. Separate providers | PASS | File-based edits and Hermes command handling moved out of the CLI into `src/file-install.ts` and `src/hermes.ts`. Shared contract tests cover install, status, verification and repeat removal. |
| 9. Reproduce benchmark scores | PASS | The [replay fixture](../bench/fixtures/replay.jsonl) checks duplicate records, cumulative message usage and path normalization. The expected result is 23 tokens through step three and 29 total. See [benchmark notes](../bench/RESULTS.md). |
| 10. Detect documentation drift | PASS | The suite compares the six registered tools with both guides, reads provider manifests and hook capabilities, parses CLI examples and checks paths inside the packed tarball. |

## Discovery measurements

Run `npm run build` followed by `node bench/discovery.mjs`. Each scenario scanned 1,000 temporary projects in 20 groups. Every run read 1,021 directories, found 1,000 distinct progress paths and returned zero duplicates. The overlap case repeats a root and includes a child root. The slow case also delays each project directory read by 5 ms. RSS is process memory sampled after each scan, including earlier activity. These are single-run development measurements, not performance guarantees.

| Scenario | Windows Node 24 time | RSS | Ubuntu WSL Node 22 time | RSS |
| --- | ---: | ---: | ---: | ---: |
| Single root | 385 ms | 75 MiB | 417 ms | 66 MiB |
| Overlapping roots | 376 ms | 76 MiB | 454 ms | 69 MiB |
| Simulated slow reads | 2,306 ms | 84 MiB | 1,133 ms | 71 MiB |

The overlap test showed no additional directory reads. Keep bounded discovery and revisit incremental scanning if real workloads show a need.

## Provider checks in disposable profiles

| Host | Status | What ran |
| --- | --- | --- |
| Claude Code 2.1.346 | PASS | Added the local marketplace and installed the packed candidate. The host reported the skill and init command, four hook events and one MCP server. |
| Codex CLI 0.177.3 | PASS | Added the local marketplace and listed the candidate as installed and enabled. Codex warned that helper aliases were unavailable because the disposable home was under the system temp directory. |
| Antigravity 1.5.29 | PARTIAL | The profile configuration listed the local MCP server as enabled. The workspace-only file was absent from the CLI listing. Interactive tool invocation remains untested. |
| Hermes 0.23.4 | PARTIAL | The installed virtual environment's CLI connected to the packaged Node server and discovered all six tools in a disposable home. The launcher reported an update in progress. The managed remote skill installation was simulated in tests. |
| Interactive resumption in all four hosts | NOT TESTED | No model requests, sign-ins, production profile edits or external publication were performed for these checks. |

## Release follow-up

1. Run the [manual host checks](../MANUAL_TESTING.md) with authorized disposable model sessions. Confirm host-level hook trust, resume and stop behavior.
2. Verify the exact version is available in the public scoped registry before changing `PACKAGE_SPEC`. Update the generated npm argument list and compatibility checks for previously managed GitHub entries together. Repeat the previous-release rollback test and verify the resulting command works outside the checkout.
3. Check both hosted CI jobs on the candidate. Keep the [local writer limits and recovery procedure](adr/0025-local-writer-coordination.md) with the release notes.
