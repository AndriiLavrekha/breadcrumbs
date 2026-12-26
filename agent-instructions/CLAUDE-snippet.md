## Breadcrumbs Memory

Before tracking, check `breadcrumbs state get . --json` when available. Respect an existing opt-out and keep commit safeguards in force. After startup, read the current revision with `read_project_progress`. Use the explicit project path and its `expectedRevision` for writes. If a conflict occurs, re-read and reconcile the live section before retrying.

When working in a repository on multi-step work, use `project-progress/Progress.md` as the first resume file. If it exists, read it before changing project files, starting with frontmatter and `Resume Snapshot`. If it is missing during meaningful multi-step work, ask the user before initializing Breadcrumbs in the project. Only create `project-progress/` after the user says yes. If the user says no, record opt-out state with `breadcrumbs state set . --state opted-out` when the CLI is available, then continue without creating project progress files.

Default read path: `project-progress/Progress.md` frontmatter, `Resume Snapshot`, `Next Action`, `Blockers`, and `Remaining Work`. Read `Tasks.md`, `Decisions.md`, `Open Questions.md`, and the latest `Session Log.md` entry only when needed.

Before finishing meaningful work, update `Progress.md`, `Tasks.md`, and `Session Log.md`. Update `Decisions.md` and `Open Questions.md` when relevant. Keep the `Resume Snapshot`, next action, blockers, and completion state current enough for another agent to resume.

Never store secrets in progress files. If `sensitivity: private`, avoid personal, customer, business, proprietary, or identifying details that are not needed to resume work. If `sensitivity: sensitive` or `commit_progress: false`, do not stage or commit progress files unless explicitly instructed.

When you update `Progress.md`, set `provider_last_used`, `agent_last_used`, `model_last_used`, and `effort_last_used`, using `unknown` for anything this session cannot see.
