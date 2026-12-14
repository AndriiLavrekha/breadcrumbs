# Native plugin capabilities

Windows, 2026-12-14. The minimum supported version for each host is the oldest version tested here. This run covered Claude Code 2.1.346 and Codex CLI 0.177.3 only. Automatic means the check or command completed without a prompt.

Separate disposable `CLAUDE_CONFIG_DIR` and `CODEX_HOME` directories sat outside the system temp directory. `HOME` and `USERPROFILE` pointed to a scratch home. Paths below are relative to each host directory.

| Host | Action | Automatic, needs confirmation, or manual | Command | Evidence (version tested, date) |
| --- | --- | --- | --- | --- |
| Claude Code | Install | Automatic | `claude plugin marketplace add https://github.com/AndriiLavrekha/breadcrumbs.git#v0.8.1` then `claude plugin install breadcrumbs@breadcrumbs` | 2.1.346, 2026-12-14. Installed 0.8.1 in user scope. |
| Claude Code | Discover offline | Automatic | Read files | 2.1.346, 2026-12-14. In `plugins/installed_plugins.json`, the `plugins["breadcrumbs@breadcrumbs"]` array contained a user-scope record with `version` equal to `0.8.1` and `installPath` ending in `plugins/cache/breadcrumbs/breadcrumbs/0.8.1`. The top-level version was 2. In `settings.json`, `enabledPlugins["breadcrumbs@breadcrumbs"]` was true. |
| Claude Code | Refresh after repinning | Automatic | `claude plugin marketplace update breadcrumbs` then `claude plugin update breadcrumbs@breadcrumbs` | 2.1.346, 2026-12-14. Both record fields advanced to 0.9.0. |
| Claude Code | Restart and check trust | Manual | `claude` | 2.1.346, 2026-12-14. Restart requested. Hook trust unverified. |
| Codex | Install | Automatic | `codex plugin marketplace add AndriiLavrekha/breadcrumbs --ref v0.8.1` then `codex plugin add breadcrumbs@breadcrumbs` | 0.177.3, 2026-12-14. Installed 0.8.1. |
| Codex | Discover offline | Automatic | Read files | 0.177.3, 2026-12-14. In `config.toml`, `[plugins."breadcrumbs@breadcrumbs"]` had `enabled = true`. The only directory under `plugins/cache/breadcrumbs/breadcrumbs/` was `0.8.1`. Multiple cached versions were not tested. |
| Codex | Refresh after repinning | Automatic | `codex plugin marketplace upgrade breadcrumbs` | 0.177.3, 2026-12-14. The only cached version became 0.9.0. |
| Codex | Restart and check trust | Manual | `codex` | 0.177.3, 2026-12-14. No restart text. Hook trust unverified. |

## Repinning and removal

Repeating each marketplace add command with `v0.9.0` failed. Claude reported a mismatch with `extraKnownMarketplaces`. Codex reported that the marketplace was already added from a different source. To isolate refresh behavior, the test manually changed only the ref from `v0.8.1` to `v0.9.0` in the disposable Claude `settings.json` and `plugins/known_marketplaces.json` and Codex `config.toml`.

After refresh and startup checks, a separate removal test showed why removal is unsafe for automatic repinning or rollback.

- `claude plugin marketplace remove breadcrumbs` uninstalled Breadcrumbs, cleared its installed and enabled entries and warned “The removal also deletes their saved options, secrets and data where it can.”
- `codex plugin marketplace remove breadcrumbs` removed the marketplace but retained the enabled plugin table and 0.9.0 cache. Those signals alone cannot establish that refresh is available.

No downgrade or data recovery was verified. The scratch directories were deleted.

## Startup evidence

Claude printed `√ Plugin "breadcrumbs" updated from 0.8.1 to 0.9.0 for scope user. Restart to apply changes.` Codex printed “Upgraded marketplace `breadcrumbs` to the latest configured revision.” followed by the installed marketplace root.

The command wrapper prevented interactive startup, so both hosts were launched directly in a terminal. Claude reached “Select login method:” after theme selection. Codex reached “Choose how you want to use Codex.” with “1. Sign in with ChatGPT”. Both sessions stopped before sign-in. No trust was granted, so whether either host asks again after an update remains unknown.

## Hermes registration and replacement

Windows, 2026-12-14. The disposable Hermes executable reported `Hermes Agent vunknown (2026.9.24)` with Python 3.14.9. Package metadata said `0.0.0`. This run could not confirm the expected Hermes 0.23.4 from the [release checklist](../RELEASE_CHECKLIST.md) or establish a minimum supported version. SHA-256 prefixes for the tested CLI files were `c67de19431b9d7ee` for `mcp_config.py` and `1ae57ae896fc5d27` for `skills_config.py`.

Scenario 9 used a fresh `HERMES_HOME` outside system temp. We extracted the local `npm pack` archive for Breadcrumbs 0.9.0 into `<scratch>\dir with spaces\package`. The command below exercises the proposed argument shape using the packed CLI. The launcher itself was not tested.

```text
hermes mcp add breadcrumbs --command node --env "PROJECT_PROGRESS_ROOTS=<scratch>" --args "<scratch>\dir with spaces\package\dist\src\cli.js" mcp
```

| Action | Interaction | Result |
| --- | --- | --- |
| Detect with `hermes --version` | Automatic | In a fresh profile the installed launcher exited 1 with <code>hermes: no dependency environment is committed for this install; run `hermes pm repair`</code>. A version-only probe can miss an installed CLI before runtime setup. |
| Add after setup | Needs confirmation | Confirming tool enablement saved 6/6 tools. |
| Test with `hermes mcp test breadcrumbs` | Automatic | Connected and discovered six tools (exit 0). |
| Inspect with `hermes mcp list` | Automatic | The row showed `breadcrumbs`, transport `node C:\Users\Andri\orca\...`, tools `all` and status `enabled` or `disabled`. The truncated path and missing final argument prevent verifying ownership from this output alone. |
| Repeat add | Needs confirmation | One `y` answered the overwrite prompt, then Hermes cancelled at tool enablement and exited 0. Two affirmative answers saved 6/6 tools. The existing installer supplies one answer for a fresh add. |
| Remove and add | Needs confirmation | Confirming `hermes mcp remove breadcrumbs` removed the entry and reported OAuth token cleanup. A fresh add with one confirmation passed the six-tool test. |
| Install tagged skill | Automatic | `hermes skills install https://raw.githubusercontent.com/AndriiLavrekha/breadcrumbs/v0.9.0/skills/breadcrumbs/SKILL.md --name breadcrumbs --yes` installed v0.9.0. |
| Repeat skill install with v0.8.1 | Automatic | Exited 0 with an already-installed warning and suggested `--force` (untested). |
| Uninstall skill | Needs confirmation | Confirming `hermes skills uninstall breadcrumbs` removed the skill. |
| Reinstall v0.8.1 and inspect | Automatic | The same v0.8.1 install succeeded after removal. `hermes skills list --source hub` showed the skill enabled. |

The first add prepared a runtime and discovered six tools, then cancelled without input. The test found no server. After approval review blocked a launcher retry, the remaining checks used the disposable virtual environment directly with home and AppData paths redirected to scratch.

During further runtime setup the first confirmed add timed out after 40 seconds. The same `y` answered “Save config anyway?” and saved a disabled server (exit 0). A worker reported an I/O error and the first test timed out (exit 1). Hermes also warned about out-of-sync dependencies. The successful checks above followed setup. Exit status alone cannot confirm registration. The disposable files were removed.
