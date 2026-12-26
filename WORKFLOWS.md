# Working across agents

These workflows use the local checkout's Breadcrumbs CLI. Run `node dist/src/cli.js help` from a built checkout, or `breadcrumbs help` after installing a version that lists these commands. Older active runtimes keep their own capabilities until updated. A local checkout and a published package can report the same version. Before a guarded write, check the connected server's tool schema for `expectedRevision` and `mode`, and get the revision from that server. Project-only configurations use a published archive.

## Pick up a session

```sh
breadcrumbs resume .
breadcrumbs resume . --section "Remaining Work" --json
breadcrumbs check . --json
breadcrumbs search . --query "timeout"
```

Start with the handoff, current blockers and evidence. Verify changed files if a branch or worktree changed or another session could still be active. A clean marker means a session recorded its progress. It does not certify passing tests. Unknown status is possible outside Git and when a local comparison is unavailable. A failed gate, an interrupted handoff, an unfinished compaction or placeholder notes need attention. `check` returns exit code 1 on findings. A missing section or malformed task should be repaired in the local Markdown.

Use `resume . --share` for a deliberately short Markdown summary containing status, gate values and a warning count. It excludes project names, paths, free text, session IDs and evidence links. Ordinary resume and search output is local and can contain private text.

Search reads Decisions, Open Questions, Tasks and Session Log. Add `--archive` to include Archive. Results include file, heading, line and excerpt. They are capped at 20. Refine the phrase to narrow the results. Search skips fenced examples.

## Save a checkpoint over MCP

The six tool names stay the same. Read the exact project directory first, especially after startup and when two checkouts have the same name. `read_project_progress` returns a content revision, gates, checkpoint, evidence, warnings, section names and truncation metadata. To fetch a full section, pass `section` and the same `expectedRevision`. Inspect `sectionContent` before replacing a list. A missing section returns null. Structured drift details include up to ten changed file names within a 1,024-byte JSON array. Use `drift.commit.totalFiles` and `drift.commit.filesTruncated` to decide whether to inspect the full Git diff.

For a guarded save, call `update_project_progress` with arguments like the following, substituting the real directory and the revision returned by the latest read.

```json
{
  "project": "/work/payments",
  "expectedRevision": "<64 lowercase hex characters from the read>",
  "sections": {
    "Resume Snapshot": "Retry handling is in place. The timeout fixture still fails.",
    "Next Action": "Reproduce the timeout in tests/retry.test.ts.",
    "Blockers": "Partner approval is outstanding."
  },
  "runtime": { "agent": "codex", "provider": "codex", "model": "unknown", "effort": "unknown" },
  "status": "blocked",
  "last_milestone": "Reproduced the timeout",
  "gates": { "tests": "failing" },
  "evidence": { "tests": { "label": "Retry integration test", "link": "tests/retry.test.ts" } },
  "strict": true
}
```

- Use the exact field names. The read and write tools reject unknown arguments, including `expected_revision` and `operation`. Explicit paths resolve against the filesystem, with `project-progress/Progress.md` preferred when a directory also contains standalone `Progress.md`.
- A save validates the combined edits before changing Progress.md. Use the returned revision on the next save. A conflict returns the current values. Re-read, reconcile the difference and use the newer revision. An unconditional replacement remains available for legacy clients and can overwrite an intervening edit.
- The existing `section` and `content` form replaces the entire section, creating it if absent. Only `Done` accepts `mode: "append"` and that requires an expected revision. A single submission is limited to 4,000 characters. An append can push the combined section over this limit if whole older items can be archived safely. Existing fenced examples keep their spacing. If archival fails after the save, read the full saved section and repair the archive before compacting. Avoid resubmitting an append.
- `mark_project_status` and `set_project_gates` also accept `expectedRevision`. For a terminal status, review the completion criteria and actual check results. `strict: true` rejects detected contradictions. Supply `exception` alongside a status only when the reason is intentional and safe to store. A later resume shows the reason as `statusException`. The short shareable summary excludes it. Absent checks remain unknown.
- Evidence requires a gate in the same request. Provide a short `label`, optional `link` and optional `revision` containing the full **Git commit** tested. The server records the time and the gate result. Recheck evidence if the result changed, an older record lacks the result, or the Git revision cannot be matched with HEAD. A commit match cannot prove that uncommitted changes were tested. Keep credentials and raw logs out of notes and links.
- A section or status save resets unprovided runtime fields to unknown. Gate-only saves preserve the earlier authorship date. Record the agent's real identity when known.

## Coordinate workers

```sh
breadcrumbs task add --id api --title "Update timeout parser"
breadcrumbs task add --id verify --title "Run integration checks" --after api
breadcrumbs task add --id ship --title "Publish" --after verify --until "Owner approval"
breadcrumbs tasks --ready
breadcrumbs task claim --id api --owner worker-1
breadcrumbs task report --id api --owner worker-1 --result "Parser updated" --files "src/parser.ts" --checks "Unit tests passed" --decision "Keep legacy defaults"
breadcrumbs task finish --id api --owner worker-1
breadcrumbs tasks --json
```

Tasks use ordinary checkboxes with an ID and a trailing Markdown comment. Plain checkboxes remain valid. `--after` accepts comma-separated existing IDs. `--link` records a public HTTPS issue or review link. A lead can explicitly unblock a hold with `task unblock --id ship`. Release unfinished work with `task release --id api --owner worker-1`. Owner labels coordinate cooperating local writers and do not authenticate users. Separate clones and hosts do not share a lock. Keep one lead responsible for reconciling worker reports and saving the canonical summary.

A report is stored under its task. Repeating an identical report on the open task adds no duplicate. Multiple distinct worker decisions on one task set `reviewRequired`. Review them before finishing. Automatic compaction retains ID-bearing tasks so dependencies remain resolvable. When retiring a completed group manually, preserve referenced IDs until all dependants are retired.

## Compare and transfer one section

```sh
breadcrumbs transfer . --from ../other-checkout --section "Next Action" --json
```

This previews the current and proposed content. Confirm the checkout, section and privacy settings. To apply, repeat the command with `--write --revision <destination-revision> --source-revision <source-revision>` from the preview. The destination uses a guarded replacement. There is no cross-file transaction. The source remains intact. A privacy downgrade is refused. Avoid transferring status or tests without rechecking local evidence.

## Review a portfolio

```sh
breadcrumbs projects --inbox review --limit 10 --json
breadcrumbs projects --inbox failed --json
breadcrumbs forget .
```

`projects` and `list_projects` share the status filter, inbox and cursor. Inbox options are `blocked`, `failed`, `review` and `stale`. Stale means missing an intelligible update date or older than seven days. Use `nextCursor` with the same filters and repeat from page one if the index changed. The limit is 1–50. The list is cached. Use the exact path to read live progress.

`forget` removes the project's cached summary from the two local indexes and keeps the notes and opt-out preference. To prevent later re-indexing put `index_progress: false` in the Progress.md frontmatter first. Sensitive projects are excluded automatically. Use an explicit directory to work with an excluded handoff. `commit_progress: false` controls sharing through Git independently. A `.breadcrumbs-ignore` file marks a subtree to skip during discovery, including test data. Refresh rechecks visibility on previously registered local files outside configured roots without discovering neighboring projects. Unreadable, mismatched and linked entries outside roots can disappear from the list. Use a direct read to refresh the actual text. Review copies made by previous versions separately.

## Check setup and recover

```sh
breadcrumbs install -g codex --dry-run
breadcrumbs doctor -g codex --probe --json
breadcrumbs state get . --json
breadcrumbs repair --dry-run
breadcrumbs update --check
breadcrumbs rollback --dry-run
```

- Preview the actual profile before installing. Custom Codex and Grok homes must be absolute. Without `CLAUDE_CONFIG_DIR`, Claude's user MCP file is `~/.claude.json`. When explicitly set to `~/.claude`, the file is `~/.claude/.claude.json`. Use the same environment for install, diagnostics and removal. Other Claude config locations need manual setup. For a verified managed installation, `--probe` uses a disposable home to initialize a sample project, save a failing gate and next action, reject a stale revision and read the result in a new process. It leaves the real project and index unchanged. This check cannot confirm hook trust. Restart the host and review trust there.
- New Hermes registrations use the absolute path of the Node executable running the installer. For Hermes, `doctor --probe` reports the host connection and the enrolled local runtime's handoff rehearsal separately. Review earlier registrations if a bare Node command cannot be found in the host environment.
- A repeated `init` fills missing files and retries registration without replacing existing notes. Reserve `--force` for deliberate resets after a backup. An opt-out suspends tracking while retaining the commit safeguards. Reset the preference to allow a future prompt.
- `repair` requires a separate trusted package of the active version. It verifies the local replacement and preserves a backup. `update` uses the executing package as its source. For a published newer version, preview with `npx @andriilavrekha/breadcrumbs@latest update --check` and run `npx @andriilavrekha/breadcrumbs@latest update` to apply. Running the old local CLI alone cannot discover remote versions. `rollback` selects the previous verified local release when available. Preview first, review managed changes and restart affected hosts. Native plugins and Hermes registrations need separate host checks.
- Before changing versions, finish any pending compaction with the CLI version that started it. Keep the receipt and notes together. If another version reports a plan mismatch, restore the original CLI and retry with the original options. Never discard the receipt to bypass the check. Keep `--repair-encoding` consistent between preview and write. After a host context compact, an unchanged acknowledged snapshot can be omitted from startup context. The next action, blockers and warning flags remain visible. Ordinary file compaction leaves suspected garbled text unchanged. Inspect the preview and back up your files before requesting heuristic repair.
