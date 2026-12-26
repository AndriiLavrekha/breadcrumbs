---
description: Initialize Breadcrumbs (project-progress/) in the current project
argument-hint: [project name]
---

Initialize Breadcrumbs for the current project.

Use the `breadcrumbs` skill. Steps:

1. If `project-progress/Progress.md` already exists, retry registration with `breadcrumbs init .` when available and stop. Preserve existing notes and never use `--force` for recovery.
2. Otherwise create the `project-progress/` directory from the canonical templates.
3. For new notes, set `project` to "$ARGUMENTS" (if empty, infer a sensible name from the repository or its remote). Use `path: .`, `status: active`, `progress_schema_version: 1`, plus `sensitivity` and `commit_progress` defaults.
4. Write an initial `Resume Snapshot`, `Next Action`, and `Completion Criteria` grounded in the current state of the repository (read README / recent commits as needed).
5. Never write secrets into the progress files.

Then confirm exactly which files were created and what the Resume Snapshot says.
