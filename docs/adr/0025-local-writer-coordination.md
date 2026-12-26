# ADR 0025 — Coordinate local writers and recover history moves

Accepted on 2026-12-12. This revises the concurrency and archive ordering decisions in [ADR 0020](0020-content-hash-write-guard.md).

## Context

The in-process queue serialized calls from one server. In a paired test with independent Node processes, both could enter the same critical section. Windows also reported a failed rename during the race. Separately, interruption between archive and source writes could duplicate compacted blocks. Removing folded items before an MCP archive write could lose them if the process exited before returning its recovery payload.

## Options

| Option | Benefits | Costs |
| --- | --- | --- |
| One state file per project | Unrelated opt-outs no longer share a writer | Requires migration and reconciliation with older clients. Leaves the shared index and Markdown files unprotected. |
| OS-managed advisory lock | The kernel releases an abandoned lock | Requires platform-specific code or another runtime dependency for the supported Node versions. The shipped hook must run directly from a checkout. |
| Directory ownership with an identified local process | Works with the existing JSON formats and the existing per-path queue. Fits the plugin runtime. | Requires local process visibility, a shared temp directory and a filesystem supporting atomic directory rename. |

## Decision

Use the third option. Each local writer creates a private staging directory with a unique marker containing its PID. Renaming that nonempty directory to a name derived from the resolved target path arbitrates ownership. Competing callers wait. A live or inaccessible owner keeps the lock. Only a definite missing process permits removal of its specific marker. Removing an empty directory cannot remove a successor's nonempty lock. The 15-second deadline returns an error without stealing ownership.

Keep the JSON schema and the existing content checks. The index adds optional full-scan metadata. An old cache without that metadata recommends a scan. A mixed installation with older writers cannot provide the new coordination guarantee.

CLI compaction records the original and planned hashes of its archive and changed sources in a temporary project-local receipt. It writes the archive before shortening any source. A retry verifies the hashes, skips an already published archive and resumes remaining files. A mismatch stops the operation for manual reconciliation. The receipt contains neither replacement text nor arbitrary destination paths to execute. The last successful write removes it.

For oversized MCP Done submissions, save the full submission with the expected hash. Publish the archive entry, then shorten Done only if the staged version is still current. A retry with the full or already shortened section checks the last archived group to avoid an immediate duplicate. If archiving fails, the full submission remains readable. A retry after unrelated new history may need manual review.

## Limits

- The lock covers cooperating local processes using the same normalized path, PID namespace and temporary directory. As of 0.12.0-rc.1, the lock key resolves the physical parent directory so stable directory aliases coordinate with the original path. Aliases changed mid-write, independent hosts, editors and older clients are outside that guarantee. PID reuse can delay a write. No automatic expiry removes a live owner's lock.
- Creating a new archive or managed file uses a hard link to publish completed bytes exclusively. A filesystem without hard-link support can refuse that operation. Existing files are replaced by rename.
- This protects against process interruption. It does not provide power-loss durability or distributed transactions. An interrupted writer may leave a temporary file. The receipt and source files should be preserved together until recovery finishes.

## Evidence

See `tests/process-writes.test.ts` for paired updates and owner death, `tests/archive-recovery.test.ts` for interrupted compaction and manual edits, and the file-backed MCP cases in `tests/mcp/server.test.ts`.
