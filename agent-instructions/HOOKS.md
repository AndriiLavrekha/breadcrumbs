# Breadcrumbs Hooks

Hooks should remind, validate, and load compact context. They should not be the only mechanism for project progress. They do not write semantic progress summaries by themselves; agents are responsible for recording decisions, blockers, milestones, verification, and final resume state.

Use hooks as a safety net around `project-progress/Progress.md` and `Resume Snapshot`, not as a replacement for the project-local Markdown workflow.

## Handoff rules

Each successful checkpoint advances the work baseline. An earlier turn cannot account for new unrecorded work. Local session state is scoped to the checkout and host. An interruption marker can also mean another worker is active. Review the current checkout and coordinate before overwriting a handoff. Compaction receipts pause automatic note changes until recovery finishes. Native commit checks still apply during an opt-out.

## Recommended Behavior

- startup: if initialized, remind the agent to read `project-progress/Progress.md` and `Resume Snapshot`; if uninitialized and not opted out, provide context telling the agent to ask before initialization on multi-step work.
- during work: do not interrupt normal progress.
- final response: warn if meaningful work happened and progress appears stale.
- commit, PR, or deploy: block or strongly warn when supported if meaningful work was not recorded, or if `sensitivity: sensitive` or `commit_progress: false` indicates progress files should not be staged.

The lifecycle hooks ship in `hooks/hooks.json` (Claude Code) and `hooks/hooks-codex.json` (Codex); keep semantic progress summaries in the Markdown files through agent updates.

Hooks cannot force an interactive prompt. For uninitialized projects, the hook should emit context and the agent should ask: `This project is not initialized with Breadcrumbs. Do you want me to create project-progress/ here?` If the user declines, record local opt-out state with `breadcrumbs state set . --state opted-out`.
