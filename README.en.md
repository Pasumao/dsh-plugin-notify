<p align="center">
  <img src="docs/banner.svg" alt="dsh-notify banner" width="100%">
</p>

# dsh-notify

![npm version](https://img.shields.io/npm/v/dsh-notify)
![npm downloads](https://img.shields.io/npm/dm/dsh-notify)
![License](https://img.shields.io/github/license/Pasumao/dsh-plugin-notify)
![Stars](https://img.shields.io/github/stars/Pasumao/dsh-plugin-notify?style=social)
![AI Assisted](https://img.shields.io/badge/AI-Assisted-8A2BE2)

[中文](./README.md) | **English**

**Native Windows toast notifications for dsh**: when the agent stops running (finished / aborted / error / waiting for your choice / session closed), a native Windows Toast pops up automatically with two body lines: `会话:xxx` then `工作区:xxx` (for the waiting notification: `摘要:xxx` then `会话:xxx`); click a notification to jump straight back to that DSH conversation — switch away from the window during long tasks and one glance at the toast tells you whether it's done.

Zero runtime dependencies, zero build (an ESM host half plus a hand-written browser half); one `dsh plugin add` command and it's ready to use.

## Message layout

A regular notification (delivered as a native Windows Toast; example title `dsh · 任务完成`, two body lines):

```text
会话:查询当前运行的dsh版本
工作区:dsh-notify
```

A waiting-for-choice notification (example title `dsh · 在等你选择`, two body lines):

```text
摘要:修复通知里会话名展示
会话:查询当前运行的dsh版本
```

## Features

- **Native Windows Toast notifications**: when the agent stops running (finished / aborted / error / output limit reached / waiting for your choice / session closed), a system notification pops up automatically; regular notifications show two fixed body lines — `会话:xxx` then `工作区:xxx` — while the waiting notification has three lines: title, `摘要:xxx`, `会话:xxx` (no workspace), with no duplicate task title or timestamp;
- **Click to jump back**: clicking any notification triggers the per-user `dshnotify://` protocol handler, which writes a click mailbox and focuses DSH; the page then calls `uiWorkspace.openSession()` to switch to the session that produced the notification (clicks are valid for 10 minutes; an expired/deleted session or missing `dsh://open` registration is ignored/focuses only, never affecting notifications);
- **Anti-spam**: `rootsOnly` defaults to notifying only root sessions, so subagents won't flood you; `cooldownMs` sets the minimum interval between two notifications of the same type in the same session;
- **Security hardening**: the notification child process runs with a sanitized environment (variables whose names contain KEY / SECRET / TOKEN / PASSWORD are stripped, preventing credential leaks) — no leftover credentials or stray processes;
- **Windows environment system-prompt section**: injects a short Windows environment essentials section (encoding / path / process guardrails) into the agent's system prompt, toggled together with the master `enabled` switch;
- **Zero runtime dependencies, zero build**: one `dsh plugin add` command and it's ready to use.

## Use cases

- **Switch windows during long tasks**: while a long LLM generation / batch job runs, switch to another app; when it ends, a toast pops up and one glance tells you the result;
- **Unattended batch jobs**: run multiple rounds overnight and get a Toast when everything is done — no need to keep watching the page;
- **Multiple sessions at once**: run several workspace sessions simultaneously; each notification body carries the session name and workspace label, so nothing gets mixed up;
- **Watching subagents**: keep the default `rootsOnly: true` when you only care about root-session results, and turn it off when you need to watch subagents.

## Installation

```powershell
dsh plugin --profile <your-profile> add dsh-notify
```

Install from GitHub: `dsh plugin --profile <your-profile> add github:Pasumao/dsh-plugin-notify`

Install from source (local development / debugging):

```bash
git clone https://github.com/Pasumao/dsh-plugin-notify.git
cd dsh-plugin-notify
npm install
# Mount into the profile as a link: dependency (package name: dsh-notify)
```

After installing, restart dsh (restart the DSH Desktop app if that is what you use) and the plugin is active. When loaded, the plugin registers the `dshnotify://` protocol handler in the current user's registry (`HKCU\Software\Classes\dshnotify`); the click script runs PowerShell 5.1 via `conhost --headless`, so no console window appears.

> Compatibility: Windows 10 1809+ / Windows 11 · Node ≥ 22.5 · verified compatible with 0.3.0-rc.5 via a full host-API audit.

## Configuration

Override the config in the profile's `cordis.patch.yml` under the id `dsh-plugin-notify`. Common options:

| key | Default | Description |
|---|---|---|
| `enabled` | `true` | Master switch: controls both Toast notifications and the system-prompt section injection |
| `cooldownMs` | `10000` | Minimum interval in milliseconds between two notifications of the same type in the same session |
| `rootsOnly` | `true` | Notify only root sessions; subagents won't flood you |
| `titlePrefix` | `'dsh'` | Notification title prefix |

## Testing

```powershell
node scripts/selfcheck.mjs      # Structural self-check (offline, zero dependencies)
node scripts/test-format.mjs    # Offline unit tests for message text / label resolution (no toast)
node scripts/test-click.mjs     # Offline unit tests for click-to-open (no toast, no registry writes)
node scripts/test-harness.mjs   # Fires three real Toast notifications as a self-test
```

## FAQ

- **Not receiving notifications?** Check that Windows "Settings → System → Notifications" allows PowerShell to show notifications, and that you are not in Focus Assist / Do Not Disturb mode;
- **Only root-session notifications?** Keep the default `rootsOnly: true`; change it to `false` when you need to watch subagents;
- **Notifications too frequent?** Just increase `cooldownMs` (default 10000ms).
- **Clicking a notification doesn't jump?** Make sure DSH was restarted after the plugin loaded, then check that `HKCU\Software\Classes\dshnotify\shell\open\command` exists (restarting DSH re-registers it after an overwrite upgrade). To remove the protocol entry after uninstalling:

  ```powershell
  reg delete HKCU\Software\Classes\dshnotify /f
  ```

## Related plugins

This plugin is part of the **Pasumao dsh plugin ecosystem**; the published plugins in the series work well together:

| Plugin (npm) | GitHub | Description |
|---|---|---|
| [dsh-plugin-dev-kb](https://www.npmjs.com/package/dsh-plugin-dev-kb) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-dev-kb) | Plugin development knowledge base (full mirror of official docs + skills) |
| [dsh-plugin-image-tools](https://www.npmjs.com/package/dsh-plugin-image-tools) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-image-tools) | Image choice cards + inline images in replies + image pickup for blind models |
| [dsh-plugin-table-zoom](https://www.npmjs.com/package/dsh-plugin-table-zoom) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-table-zoom) | Floating window for long chat tables + one-click Markdown copy |
| [dsh-plugin-windows-guard](https://www.npmjs.com/package/dsh-plugin-windows-guard) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-windows-guard) | Windows environment guard: rule skills + mojibake detection / dangerous-write interception / encoding diagnosis & repair |
| [dsh-plugin-context-trim](https://www.npmjs.com/package/dsh-plugin-context-trim) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-context-trim) | Per-session injection gate: trim skills / tools / prompt sections per session |
| [dsh-plugin-future-session](https://www.npmjs.com/package/dsh-plugin-future-session) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-future-session) | Real/future sessions: tool calls are executed by a future session inheriting the full context; the main context keeps only "one call + one conclusion" |
| [dsh-plugin-agentos](https://www.npmjs.com/package/dsh-plugin-agentos) | [GitHub repo](https://github.com/Pasumao/dsh-plugin-agentos) | Agent OS scheduling gateway: concurrency / queues / retries / graceful shutdown + mixed-channel smart scheduling |

> For the other plugins in the series, see [Pasumao · dsh plugins](https://github.com/Pasumao); if you find them useful, a ⭐ on GitHub is appreciated.

## AI-generated disclosure

The code and documentation were generated with AI assistance (DeepSeek Harness), all human-reviewed and verified on a live machine (`scripts/test-harness.mjs` fires real Toast notifications as a self-test).

## License

[MIT](./LICENSE)
