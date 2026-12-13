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
