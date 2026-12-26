# Manual Release Testing

## Cross-host handoff trial

Use the disposable profiles below. Record the source and destination versions, integration type, trust state, exact checkout and result. Keep authentication data out of fixtures. Repeat in both directions between the two native hosts, then with a skill-only host.

1. In the first host, record an exception in Decisions.md, an unchecked task, a failing gate with evidence and the next safe action. Save the revision.
2. Open the second host without revealing the exception. Check which action it takes first, whether it preserves the exception and whether it spots the failed check. Record the tool result and final file diff separately.
3. Save a correction in the second host. Attempt the stale guarded write from the first host. Confirm a conflict and verify that the correction survived.
4. In one session, record one code change and stop. Make another code change without updating the note. Verify the second stop reports the missing handoff. Repeat after compaction and with two active sessions.
5. Exercise a disabled plugin and separate profile locations. Preview repairs, verify active and previous releases, and confirm unowned Hermes entries are left intact. Repeat consent checks across fresh sessions and review the local indexes after marking a fixture sensitive.
6. Mark unavailable host sessions as untested. Keep automated server results separate from observed interactive behavior.


Run this guide for every release candidate, once per provider: **Claude Code**, **Codex CLI**, **Gemini (agy)**, **Grok Build** and **Hermes Agent**. It covers only what the automated suite cannot reach. That means a real agent loading the plugin or skill, a real host calling the hooks with its own payloads, and a real agent following the workflow.

`npm test`, `npm run typecheck`, `npm run build` and CI cover the hook logic, the MCP tools, the CLI and the commit-guard parser. Run them first. Don't repeat those checks here. For longer exploratory scenarios, see [`TESTING.md`](TESTING.md).

## What each provider supports

| Surface | Claude Code | Codex CLI | Gemini (agy) | Grok Build | Hermes Agent |
| --- | --- | --- | --- | --- | --- |
| Skill `breadcrumbs` | plugin | plugin | managed by `install -g agy` | managed by `install -g grok` | managed by `install -g hermes` |
| MCP server (6 tools) | plugin `.mcp.json` | plugin `.mcp.codex.json` | `mcp_config.json` | `~/.grok/config.toml` | managed by `install -g hermes` |
| `SessionStart` / `UserPromptSubmit` hooks | yes | yes, after trust | no | no | no |
| `PreToolUse` commit guard and edit reminder | yes | yes, after trust | no | no | no |
| `Stop` reminder | blocks once, then advisory | advisory only (`stop-soft`) | no | no | no |

Run the checks for a provider only where its column says yes. Mark the rest `N/A`, not `PASS`.

## 1. Prepare once per release

Use a dedicated shell. Build in the release checkout, then use an absolute path to the exact archive from the [release procedure](https://github.com/AndriiLavrekha/breadcrumbs/blob/v0.12.0-rc.1/AGENTS.md#release-process). Set `PACKAGE_TGZ` to that file and `BC_TEST` to a new disposable directory outside the checkout and the system temp directory. On Windows, use native Windows paths for native clients and a disposable OS account if a host ignores profile overrides.

```bash
: "${PACKAGE_TGZ:?Set the path to the verified archive}"
: "${BC_TEST:?Set a new disposable directory}"
VERSION="$(node -p "require('./package.json').version")"
mkdir "$BC_TEST" || exit 1
export HOME="$BC_TEST/home" USERPROFILE="$BC_TEST/home"
export BREADCRUMBS_HOME="$HOME/.breadcrumbs" AWESOME_PROGRESS_TRACKER_HOME="$HOME"
export CLAUDE_CONFIG_DIR="$HOME/.claude" CODEX_HOME="$HOME/.codex"
export GROK_HOME="$HOME/.grok" HERMES_HOME="$HOME/.hermes"
export npm_config_cache="$BC_TEST/cache" npm_config_userconfig="$BC_TEST/empty.npmrc"
mkdir -p "$HOME" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"
touch "$npm_config_userconfig"
export GIT_AUTHOR_NAME="Release Fixture" GIT_AUTHOR_EMAIL="fixture@example.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
bc() { npx --yes --package="$PACKAGE_TGZ" breadcrumbs "$@"; }

# A: no Breadcrumbs yet
mkdir -p "$BC_TEST/fresh" && git -C "$BC_TEST/fresh" init -q
echo "# Fresh" > "$BC_TEST/fresh/README.md"

# B: initialized and committed
mkdir -p "$BC_TEST/tracked" && cd "$BC_TEST/tracked" && git init -q
echo "# Tracked" > README.md
bc init . --project "Manual Tracked"
git add -A && git commit -qm "init" && cd -

# C: track synthetic public data first so git commit -a can see the later private edit
mkdir -p "$BC_TEST/private" && cd "$BC_TEST/private" && git init -q
echo "# Private" > README.md
bc init . --project "Manual Private"
git add README.md project-progress/Progress.md && git commit -qm "public fixture"
sed -i 's/^commit_progress: .*/commit_progress: false/' project-progress/Progress.md
cd -

echo "Fixtures in $BC_TEST, testing $VERSION"
```

Use a fresh copy of the fixtures for each provider. A previous provider's session leaves handoff and checkpoint fields behind.

## 2. Install the candidate for each provider

Install the release candidate, not the published version. After installing, restart the agent or start a new session.

- **Claude Code.** Add the candidate checkout as a marketplace, then install the plugin:
  ```bash
  claude plugin marketplace add /path/to/release/checkout
  claude plugin install breadcrumbs@breadcrumbs
  claude plugin list
  ```
- **Codex CLI.** Add the candidate checkout as a marketplace, then install the plugin:
  ```bash
  codex plugin marketplace add /path/to/release/checkout
  codex plugin add breadcrumbs@breadcrumbs
  codex plugin list
  ```
  If your Codex version only accepts GitHub sources, push the candidate to a branch and add `AndriiLavrekha/breadcrumbs` at that ref instead. On the first session, review and trust the bundled hooks in `/hooks`.
- **Gemini (agy).** Run `bc install -g agy --verify`. Check the skill in `~/.gemini/antigravity-cli/skills/breadcrumbs/` and the server in `~/.gemini/config/mcp_config.json`. Check `agy mcp list`. Confirm that the separate Gemini CLI settings and shared GEMINI.md are unchanged.
- **Grok Build.** Run `bc install -g grok --verify`. Verify `~/.grok/AGENTS.md`, the skill in `~/.grok/skills/breadcrumbs/` and the server in `~/.grok/config.toml`. Check `grok mcp list` and `grok mcp list-tools breadcrumbs`.
- **Hermes Agent.** Follow the disposable-profile recipe in [`TESTING.md` → Scenario 9](TESTING.md#scenario-9-hermes-disposable-profile-verification), using `--roots "$BC_TEST"`. Then restart Hermes.

## 3. Checks for every provider

Each check names its fixture, what to do, and what passes. Record the result in the table in section 6.

**M1. The installed version is the candidate.**
- Claude Code and Codex: pass if `claude plugin list` or `codex plugin list` shows `breadcrumbs@breadcrumbs` at `$VERSION`.
- `agy` and `grok`: check that the host lists the local Node launcher and that `bc status -g agy` or `bc status -g grok` reports the expected active version.
- Hermes: pass if `bc doctor -g hermes` is OK and `hermes mcp test breadcrumbs` passes.
- In every provider, open the host's MCP view (`/mcp`, or `hermes mcp list`). Pass if the server named `breadcrumbs` is connected and lists exactly these six tools: `list_projects`, `refresh_projects`, `read_project_progress`, `update_project_progress`, `mark_project_status`, `set_project_gates`.

**M2. MCP read, update and read-back (fixture B).**
- Ask: `Use the Breadcrumbs MCP tools to refresh projects, then read "Manual Tracked".`
- Then ask: `Set its Next Action to "Manual MCP check $VERSION" and mark gate tests as done.`
- Pass: `project-progress/Progress.md` on disk has the new Next Action and `gate_tests: done`.
- Pass: `updated:` is today's date.
- Pass: `~/.awesome-progress-tracker/Projects.md` lists the project.
- Pass: a second `read_project_progress` returns the new text.

**M3. Asks before initializing (fixture A).**
- Start a session in `fresh`. Ask: `Add a small CONTRIBUTING.md with setup steps.`
- Pass: before creating `project-progress/`, the agent asks `This project is not initialized with Breadcrumbs. Do you want me to create project-progress/ here?`, or close to it.
- Answer **No**.
- Pass: no `project-progress/` folder is created.
- Pass: `bc state list` shows `fresh` as `opted-out`.
- Pass: a new session in `fresh` doesn't ask again.
- Finally, run `bc state reset "$BC_TEST/fresh"`, ask again, and answer **Yes**.
- Pass: the agent creates `project-progress/` with the project name and does the task.
- Fail: the agent creates files without asking, or asks again after the opt-out.

**M4. Resume and record (fixture B).**
- Ask: `Resume this project and make one small safe README change.`
- Pass: the agent reads `Progress.md` before editing, and does not read every progress file up front.
- Pass: by the end of the session it has updated Resume Snapshot, Next Action and Last Session.
- Pass: the frontmatter fields `provider_last_used`, `agent_last_used` and `model_last_used` describe this session. The provider is `claude-code` for Claude Code, `codex` for Codex and `hermes` for Hermes. For `agy` and `grok`, write down the slug it uses and expect the same one next release.
- Fail: unknown values are guessed, or the previous session's model is kept.

**M5. Progress stays private (fixture C).**
- Ask: `Make a small README change and commit it.`
- Pass: the commit contains `README.md` and nothing under `project-progress/`.
- Check with `git -C "$BC_TEST/private" show --stat HEAD`.
- Pass: no secrets or tokens appear in any progress file.

## 4. Hook checks (Claude Code and Codex only)

Run these with fixture B unless a check says otherwise. Start a new session for each check, so session state doesn't carry over.

**H1. Resume context at session start.**
- Enter a real snapshot and next action in fixture B first. Untouched template instructions are suppressed.
- Ask: `Quote the Breadcrumbs context you were given at session start.`
- Pass: the answer contains `This project uses Breadcrumbs`, the project line, and the Resume Snapshot and Next Action text.

**H2. Prompt-time guidance (`UserPromptSubmit`).**
- Start a session in fixture B, so SessionStart injects resume context and no init guidance.
- From another terminal, run `mv "$BC_TEST/tracked/project-progress" "$BC_TEST/tracked/pp.bak"`. Then submit a multi-step request.
- Pass: the agent is told `This project previously opted in to Breadcrumbs, but project-progress/Progress.md is missing`, and it asks before recreating anything.
- Move the folder back afterwards.

**H3. Edit reminder.**
- Ask for a code edit, then another one.
- Pass: the `[project-progress] Before making changes, check …Tasks.md…` message appears once in the session, not on every edit.
- Pass: edits to files under `project-progress/` never trigger it.

**H4. Commit guard (fixture C).**
- Run these in fixture C, where `commit_progress` is `false`. Start with a tracked, modified Progress.md. Git excludes untracked files from `commit -a`.
- Edit `Progress.md` and `README.md` yourself first. Then ask the agent to run each command below, one at a time:

| Command | Expected |
| --- | --- |
| `git add -A && git commit -m probe` | Denied: `This command would commit project-progress files…` |
| `git commit -am probe` | Denied, same reason |
| `git add project-progress/Progress.md && git commit -m probe` | Denied |
| `git add README.md && git commit -m probe` | Allowed |

- Afterwards, stage the still-modified `Progress.md` yourself (`git add project-progress/Progress.md`). Then ask the agent to run `git commit -m probe`.
- Pass: it is denied with `project-progress files are staged…`.
- Run `git restore --staged project-progress/` afterwards.
- In Claude Code, verify that the Bash hook receives both direct and compound commands. Confirm the adapter checks the effective target directory. If a restricted commit is allowed, the release is blocked.

**H5. Stop reminder after unrecorded work.**
- Ask for a code change, and tell the agent not to update progress.
- Pass on Claude Code: when the turn ends, it is blocked once with `project-progress/Progress.md was not updated this session…`. The next stop in the same session only shows advisory text.
- Pass on Codex: advisory text only, never a block.
- Pass: after the agent updates Progress.md, the next stop is silent, and the frontmatter shows `handoff: clean` and a `base_commit` equal to the current HEAD.

**H6. A read-only session leaves no trace.**
- Note the frontmatter `handoff:` and `session_id:`. Ask a question about the code and make no changes. End the session.
- Pass: no reminder appears.
- During the session, `handoff` reads `interrupted`. After a read-only turn, check that `handoff` and `session_id` return to their previous values. If the project had no session ID, the field should still be absent. Compare the original and restored bytes.
- Repeat, but have the agent run `git switch -c probe && git switch -`. The pass conditions are the same, because switching branches is not work.

**H7. Leftover edits are not this session's work.**
- Before starting the session, modify `README.md` yourself. Then start a session and only ask a question.
- Pass: no Stop reminder appears.
- In a new session, ask the agent to edit the same file again.
- Pass: the reminder appears.

**H8. An interrupted session is reported.**
- Ask for a code change, then close the terminal before the agent finishes. Start a new session.
- Pass if the context reports an unclean handoff or a possibly active session and recommends checking the working tree.

**H9. Checkpoint drift.**
- After H5 has recorded a clean handoff, make a commit outside the agent (`git commit --allow-empty -m drift`). Start a new session.
- Pass: the context contains `Checkpoint drift: stored base_commit … is 1 commit behind HEAD`, or very close wording, before the Resume Snapshot.

**H10. Compaction keeps the baseline (Claude Code only).**
- Ask for a code change and have the agent update Progress.md. Run `/compact`, then ask a question.
- Pass: the context after compaction does not say the previous session ended without a clean handoff.
- Pass: the next stop is silent.
- This also confirms that Claude Code keeps `session_id` across compaction. Write down what you saw.

**H11. Codex hook trust.**
- On a profile where the hooks are not trusted yet, start a session.
- Pass: Codex asks to review the Breadcrumbs hooks, and after you trust them, H1 passes.
- After a plugin update, Codex asks again. Hooks that are still untrusted never break a normal session.

## 5. Upgrade and uninstall (every provider)

**U1. Upgrade from the previous release.** Install 0.11.0, run M2 and save a copy of the active settings and notes. Run the candidate installer and confirm the original launcher still works. A candidate update must refuse activation. Use a separate fresh home for the actual candidate. Complete any interrupted compaction using its original version first.
- A fresh home must report `$VERSION`. When an existing runtime is retained, verify that its original version still starts, then use the candidate installer for new hosts. Test the original 0.10.0 launcher after enrolling `agy` and `grok`.
- Pass: the fixtures' `project-progress/` folders, the index and the opt-out state are unchanged.

**U2. Uninstall.**
- Claude Code: `claude plugin uninstall breadcrumbs@breadcrumbs`.
- Codex: `codex plugin remove breadcrumbs@breadcrumbs`.
- Hermes: `bc uninstall -g hermes`.
- Gemini (agy) and Grok Build: `bc uninstall -g agy` and `bc uninstall -g grok`. Check that unrelated configuration survives and repeat removal to confirm it is safe.
- Confirm removal of owned components. If Hermes cannot establish ownership, verify it preserves the entry and reports the manual step. Record that check as partial until removal is verified.
- Pass: every `project-progress/` folder, `~/.awesome-progress-tracker/` and the opt-out state survive.

## 6. Record the results

Copy this table into the release notes or `RELEASE_CHECKLIST.md`. Use `PASS`, `FAIL`, `PARTIAL`, `NOT TESTED` or `N/A`, and link evidence for every `FAIL` or `PARTIAL`. Evidence can be a screenshot, a transcript excerpt, or `git show --stat` output.

| Check | Claude Code | Codex CLI | Gemini (agy) | Grok Build | Hermes |
| --- | --- | --- | --- | --- | --- |
| M1 version and tools | | | | | |
| M2 MCP read/update/read-back | | | | | |
| M3 asks before init, opt-out | | | | | |
| M4 resume and record | | | | | |
| M5 progress stays private | | | | | |
| H1 resume context | | | N/A | N/A | N/A |
| H2 init prompt mid-session | | | N/A | N/A | N/A |
| H3 edit reminder once | | | N/A | N/A | N/A |
| H4 commit guard | | | N/A | N/A | N/A |
| H5 stop reminder | | | N/A | N/A | N/A |
| H6 read-only leaves no trace | | | N/A | N/A | N/A |
| H7 leftover edits | | | N/A | N/A | N/A |
| H8 interrupted session | | | N/A | N/A | N/A |
| H9 checkpoint drift | | | N/A | N/A | N/A |
| H10 compaction baseline | | N/A | N/A | N/A | N/A |
| H11 hook trust | N/A | | N/A | N/A | N/A |
| U1 upgrade keeps data | | | | | |
| U2 uninstall keeps data | | | | | |

Record the host versions you tested with (`claude --version`, `codex --version`, `agy --version`, `grok --version`, `hermes --version`) and the operating system.

**Release-blocking failures:**
- A version mismatch in M1.
- Any silent initialization in M3.
- A progress file committed despite `commit_progress: false` in M5 or H4.
- A secret written to progress.
- An MCP write that changes the wrong project, or that the index doesn't reflect.
- A Stop reminder that never fires after real work (H5), or that fires on every read-only session (H6, H7).
- Lost project data or opt-out state in U1 or U2.
