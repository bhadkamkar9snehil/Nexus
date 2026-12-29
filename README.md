# Nexus Harness

Nexus Harness is the shared tool layer for Codex and Claude Code on Windows and on a Mac with Apple silicon. It exposes local file search and editing, browser and desktop automation, managed tasks, and device-to-device agent messaging over MCP. The desktop app brings tool activity, task results, device pairing, and runtime health into one place. TypeSafe Jev is available for tools that need semantic or visual decisions.

**Start here:** [What to download](#what-to-download) · [Install with the wizard](#install-with-the-wizard) · [Install on a Mac](#install-on-a-mac) · [Settings](#settings) · [Connect Codex and Claude](#connect-codex-and-claude-code) · [Verify the installation](#verify-the-installation) · [Troubleshooting](#troubleshooting)

| I need to | Start with |
|---|---|
| Find files or inspect source on this machine | `find_files` for indexed names and `search_local` for bounded content search |
| Work in a browser or desktop app | Browser and desktop tools through `shared_jev`, or Cua's fast tools directly through `shared_cua` |
| Run a script, or see how earlier runs ended | `nexus_run_script` and `nexus_runs` |
| Run a build or another command that must survive reconnection | `nexus_start_task`, then `read_process_output` with its task ID |
| Use another of your computers | Pass its name in `device` with any `shared_jev` tool; `list_devices` shows them. See [USAGE.md](USAGE.md) |
| Coordinate with an agent on another device | Pair under **Settings → Devices**, then use `nexus_mail` and inspect delivery and processing status |
| Discover the bundled agent instructions | [Skills over MCP](USAGE.md#skills-over-mcp) or the installed `shared-harness` skill |

![Nexus desktop overview, light theme](docs/screenshots/overview-light.png)

**Home** opens with a map of the agents that use Nexus, this computer and your other computers, followed by what needs you and the latest work. Its other tabs show what agents did: recorded calls with filters and details, a review of what to change, usage by tool and the health of each part. The period applies to every tab. It refreshes from the local run log; unchanged responses use conditional HTTP. No raw payload values are retained. Peer send, receive, responder queue, execution and reply share a trace ID; the details follow the local operations on that trace and do not fetch remote logs.

![Usage & cost, light theme](docs/screenshots/usage-light.png)

**Work → Commands** shows script runs and durable local commands, their output, client identity and related traces. Use a unique idempotency key for each command and reuse it only for the same command, shell and working directory. Read the terminal exit status with `read_process_output`. See [Managed tasks](USAGE.md#managed-tasks-mcp-tasks-preview).

MCP clients that support the Skills extension can discover and read the bundled skill from `shared_jev`. The experimental Files extension exposes bounded uploads through `nexus_upload_file`. Inline transfers are limited to 10 MiB. Larger transfers require a compatible local client and explicit loopback opt-in. See [Usage](USAGE.md) for compatibility and limits.

## Agent fleet (Series 1)

Open **Agents** in the Nexus desktop app. Configure one or more local profiles with runtime, model, effort, workspace, capabilities, priority, prompt and execution limits. Discover profiles on your owner-paired computers through the existing LAN, Tailscale or encrypted Cloudflare relay routes. **Settings → Devices** can select a local reply profile for each owner peer. Existing device-only chat remains compatible.

Use `nexus_fleet` to preview routing and dispatch one bounded assignment, with an acceptance criterion and stable idempotency key. The local monitor owns the durable job ledger. Results record reported tokens and elapsed execution time; unknown provider quotas stay unknown. Claude and Codex have native CLI adapters. Hermes has an opt-in native headless adapter for explicitly authorized Full profiles. Antigravity runs through its unmodified headless `agy` CLI only, as Antigravity's terms (clause 6, updated 2026-12-01) require. Verify the selected provider and profile on the target host before relying on it. No automatic paid-provider fallback or credential transfer.

Full execution requires an explicit workspace, enabled profile grant, and receiving peer Full autonomy for remote requests. New fleet endpoints are owner-only. A completed job records the agent's answer, not independent acceptance. Read the evidence before accepting work. Failed or uncertain dispatches are not replayed automatically. See [USAGE.md](USAGE.md) and GitLab issues #140, #103–#110 for scope and remaining work.


The **Workflows** page and `nexus_workflow` MCP tool submit a durable task dependency graph. Each step has a goal, acceptance criteria, optional dependencies and routing constraints. The local monitor dispatches ready work across the fleet, passes bounded predecessor results forward, and waits for requested independent reviews. Pause, resume and cancel pending steps from the desktop app. Approve Full execution in Nexus Desktop either when submitting the initial steps or individually before dispatch. Choose result review per step. Unknown delivery is never replayed automatically.

Full execution profiles support exclusive local workspace leases or opt-in Git worktrees. Worktree mode requires a clean repository root and records the exact base commit and a separate retained branch. Workspace records show active, retained and uncertain executions; reconcile only after verifying the previous process stopped. No automatic merge, push, deletion or cleanup. These protections apply to managed Full runs, not arbitrary external editors. Workflow resource reservations are coordinator-local, not distributed filesystem locks.

Shared subscription buckets group profiles by an owner-assigned opaque ID. Nexus records observed token and turn usage, deduplicates peer snapshots, and enforces local account admission and cooldowns. Provider allowances and reset times stay unknown unless observed. Project/task-kind routing rules restrict eligible agents. Independent workflow reviews and execution records supply advisory outcome comparisons, including recorded duration, usage, reported cost, CI, rework and routing decisions. Live evaluation remains separate. See [fleet roadmap status](docs/FLEET-ROADMAP-STATUS.md).

**Agents → Automation** configures GitLab issue factories and timezone-aware cron schedules. Active rules submit durable assignments to a named agent without another per-run confirmation, subject to existing profile and peer grants. Shadow rules record prospective runs only. Configured owner-peer chat mentions resolve one local agent ID or alias. Unresolved or ambiguous mentions do not fall back to the default agent.

Nexus owns agent roles, team workflows, routing, project knowledge and context assembly. Hermes is an optional execution provider, never an orchestration dependency. The built-in SQLite project journal and role/capability selection run without Hermes or Jev. Optional Jev ranking uses an explicitly approved public hint and eligible capability metadata only.

## What to download

Get the installer from [GitLab releases](http://10.2.6.112:8080/ssm/shared-computer-use/-/releases) (outside the office, the same server at its [Tailscale address](http://100.110.236.122:8080/ssm/shared-computer-use/-/releases)). GitLab also lists source-code archives; they are not installers.

| Download | What it does |
|---|---|
| **Nexus-Harness-Setup-X.Y.Z-windows-x64.exe** | The one installer. A setup wizard installs the harness, runtimes, skills and the Nexus app, adds Start menu and optional desktop shortcuts with the Nexus icon, starts Nexus at sign-in, and registers Codex and Claude where found. |
| **Nexus-Harness-Setup-X.Y.Z-macos-arm64.tar.gz** | The Mac package. See [Install on a Mac](#install-on-a-mac). |
| **Deployment ZIP** | Advanced: run `Nexus.Setup.exe repair <installation-directory>` after extraction, then enroll your key in Nexus Settings. |
| **SHA256 files** | Checksums for the downloads. |

## Requirements

- On a Mac: Apple silicon, a current macOS and the Xcode command line tools (`xcode-select --install`), because the app is compiled and signed on your own Mac. The Windows points below do not apply.
- Windows 11 x64, an interactive user session, and Windows PowerShell 5.1. Setup requests administrator consent through Windows UAC. The installed Nexus runtime uses normal user rights.
- Codex and/or Claude Code installed and signed in separately. Nexus does not install or authenticate them.
- Your own TypeSafe API key for Jev-backed tools.
- Chrome or Edge for browser tasks, and the Microsoft Edge WebView2 Runtime for the Nexus window.

Everything else (Node, Cua Driver, UFFS, ripgrep, npm dependencies) is bundled. For the fastest file search, also install [Everything](https://www.voidtools.com/) 1.4 and its `es.exe` command-line client. Nexus finds both and uses UFFS on PCs without them.

Browser tasks that generate text or return written answers also need a text model. For a local model, install and start [Ollama for Windows](https://ollama.com/download/windows), then run `.\Nexus.Setup.exe local-text "$PWD"` from the Nexus installation folder. The first run downloads approximately 1 GB. Keep Ollama running when using those browser tasks. A ChatGPT Plus subscription does not provide this model. Jev decisions and answer checks still use the TypeSafe service.

## Install with the wizard

1. Download the installer and compare its hash with the `.sha256` file:

   ```powershell
   (Get-FileHash -LiteralPath "$env:USERPROFILE\Downloads\Nexus-Harness-Setup-X.Y.Z-windows-x64.exe" -Algorithm SHA256).Hash
   ```

2. Run it as the Windows user who will run the agents. Choose a folder outside AppData (default `Documents\Nexus Harness`) and whether to add a desktop shortcut.
3. At the end, leave **Open Nexus Harness** ticked. Open **Settings**, paste your TypeSafe API key and select **Save API key**, then **Set up or repair** if anything is missing.
4. Restart or reconnect Codex and Claude, then follow [Verify the installation](#verify-the-installation).

When a same-user Nexus installation owns the monitor, the installer automatically stops its known Nexus desktop, monitor, and MCP processes, transfers the scheduled monitor task, and continues. It keeps prior folders, credentials, and data. Unrecognized port owners and tasks belonging to another user are never killed; setup stops with a clear error. Silent install: `Nexus-Harness-Setup-X.Y.Z-windows-x64.exe /VERYSILENT /DIR="C:\Nexus"`. Uninstall from Windows **Installed apps**.

## Install on a Mac

1. Download the Mac package and unpack it into an empty folder.
2. In that folder, run the installer with the package and the checksum from the release note:

   ```bash
   ./runtime/node mac/install.mjs <package.tar.gz> <sha256>
   ```

3. Open the Nexus icon in the menu bar and save your TypeSafe key under **Settings**. macOS asks for **Accessibility** and **Screen & System Audio Recording** the first time an agent controls an app or takes a picture of a window. The menu shows the service, your computers, unread messages, agent sessions and the latest tool calls.

Setup needs Apple's command line tools (`xcode-select --install`), because the app is compiled on your Mac; Xcode is not needed. It puts `Nexus.app` in Applications and the versions and your data in `~/Library/Application Support/Nexus`, starts Nexus at login, and registers `shared_jev`, `shared_cua` and the skill with Codex and Claude. It keeps a copy of each configuration file it changes in `backups` there. The app is signed with an identity made on your Mac, so its permissions stay valid after an update. Your key is in the Keychain.

Names are found through Spotlight; folders that Spotlight does not index are named in the answer. `map_files` needs Windows and is not offered on a Mac.

## Settings

The Nexus window has a **Settings** screen with **General**, **Devices**, **Updates**, **Keys** and **Guide**. It shows the installation folder, saves or replaces the default TypeSafe key, and reruns harness and agent setup. Under **Keys for individual tools**, save a named key, choose a tool and assign the key; choose **Use default key** to remove an assignment. Saving an existing name replaces that key. Keys are encrypted for your Windows account, or kept in the Keychain on a Mac, and are never placed in command lines or logs. Reconnect agents after changing keys or assignments.

The optional local text model is configured separately with the native `local-text` command. It creates `jev-browse\.env` without overwriting an existing file. If that file already exists, review its text-model settings before changing them. Environment variables take precedence. The local model may be slower and less reliable on complex pages; review returned information and verify browser actions.

## Connect Codex and Claude Code

Both agents should use the same installed Nexus services:

- `shared_jev` is the Nexus MCP server for the tools below. Each agent can launch its own adapter process.
- `shared_cua` starts the bundled Cua Driver for that agent and offers its fast tools: `apps`, `browser` (pages without screenshots) and `computer` (up to 12 actions per call).
- The `shared-harness` skill tells agents when and how to use the tools. It is distinct from the MCP registrations.

### Check automatic setup

The compiled setup helper attempts registration only for agent commands visible on its PATH. It leaves existing entries untouched, which may mean they still point at another installation. Run these checks for the agents you use:

```powershell
codex mcp get shared_jev
codex mcp get shared_cua
claude mcp get shared_jev
claude mcp get shared_cua
```

Check that the executables and `jev-use\start.mjs` resolve to the intended installation. If the `codex` or `claude` command is unavailable, start the appropriate agent CLI or add its supported executable to your shell PATH; installing a skill folder alone does not install an MCP server.

If setup stopped while checking a missing registration, a laptop validation reported that `codex mcp get` stderr could become a terminating PowerShell `NativeCommandError`; manual registration succeeded there. Inspect the actual error and existing entries first. Do not remove or overwrite another registration blindly.

### Add missing registrations manually

The following examples assume the deployment ZIP location from the installation steps. Change `$nexus` if you installed it elsewhere. Run only the commands for **missing** registrations; investigate an existing entry that points elsewhere before changing it.

```powershell
$nexus = Join-Path $env:USERPROFILE 'Documents\Nexus-Harness\shared-computer-use'
codex mcp add shared_jev -- "$nexus\runtime\node.exe" "$nexus\jev-use\start.mjs"
codex mcp add shared_cua -- "$nexus\runtime\cua-driver.exe" mcp --grant existing-profile
```

```powershell
$nexus = Join-Path $env:USERPROFILE 'Documents\Nexus-Harness\shared-computer-use'
claude mcp add -s user shared_jev -- "$nexus\runtime\node.exe" "$nexus\jev-use\start.mjs"
claude mcp add -s user shared_cua -- "$nexus\runtime\cua-driver.exe" mcp --grant existing-profile
```

Inspect both entries again with `mcp get`, then reconnect each agent so it discovers the current server. If setup stopped before completing monitor and skill setup, run `.\Nexus.Setup.exe repair "$PWD"` from the harness folder. To enroll a missing key, run `.\Nexus.Setup.exe key-save "$PWD" computeruse_1` and enter it at the masked prompt. Setup installs or refreshes its managed skill in existing .agents, .codex, and .claude profiles. To manage that skill separately:

```powershell
.\Nexus.Setup.exe skills "$PWD" install
.\Nexus.Setup.exe skills "$PWD" update
```

The update switch refuses to replace an unrelated or differently managed skill. Point agents to [AGENTS.md](AGENTS.md), [USAGE.md](USAGE.md), and the installed `shared-harness` skill; ask them to use `shared_jev` and `shared_cua` for supported tasks. Registration or a listed tool alone is not proof that the agent can perform an authenticated task.

## Verify the installation

From the installed `shared-computer-use` folder:

```powershell
.\runtime\node.exe .\jev-use\cli.mjs tools
.\runtime\node.exe .\jev-use\cli.mjs search_status
.\runtime\node.exe .\jev-use\cli.mjs find_files '@find-files.json'
.\Nexus.Setup.exe monitor status "$PWD"
.\runtime\node.exe .\jev-use\cli.mjs doctor
```

`tools` lists the live MCP catalog. `search_status` reports search readiness, not a completed search. The bounded `find_files` query should return an appropriate match on an indexed drive; inspect its status, coverage, truncation and errors. If Everything is stopped, the first search starts it and waits while its index loads. Search may legitimately be idle when not in use. An empty result does not prove a file is absent from an uncovered or stale index.

`doctor` checks the catalog, search status, Cua Driver and monitor, and reports whether the default key file exists. It does not authenticate to Jev or perform a UI action. After reconnecting, ask each agent to use a harmless `find_files` query and, where authorized, a bounded browser or Calculator task with an explicit expected result. Confirm the actual returned evidence. Authenticated Jev calls can consume API credit; a successful setup, green monitor, existing key or visible tool name is not an end-to-end test.

For other invocations, use the same implementation through the CLI:

```powershell
.\runtime\node.exe .\jev-use\cli.mjs jev_browse '@browser-task.json'
```

For the bounded file search above, save `{"pattern":"README.md","kind":"file","limit":10}` in `find-files.json`. Use a quoted `@file.json` for structured arguments from Windows PowerShell 5.1.

If an agent reports `MCP error -32000: Connection closed`, the harness server exited at startup. The CLI now prints the server's own output and the cause; a credential that cannot be decrypted (a `computeruse_1.xml` copied from another Windows user or machine) no longer stops the server, it only disables Jev tools until the key is re-enrolled in Nexus Settings. The CLI starts its own server, so it does not prove that an agent's MCP registration or session is connected: reconnect the agent and confirm its `shared_jev` tools are listed and a `search_status` call succeeds. See [USAGE.md](USAGE.md) for the current inputs, examples, limits and expected outcomes.

## Tools

Every tool tells the client whether it only reads, can replace something or reaches the internet. Where an approval is missing, Nexus asks the user in clients that can show questions. See [Labels, data, approvals and views](USAGE.md#labels-data-approvals-and-views).

The live `tools` catalog is authoritative. The current baseline is:

| Tool | Use |
|---|---|
| `find_files` | Find file and folder names through the Everything index, or UFFS where Everything is not installed. |
| `search_status` | Inspect index readiness, drive coverage and memory. |
| `search_local` | Search file contents locally, including large files, with bounded results. |
| `nexus_read_file` | Read any text file by line (UTF-8, UTF-16 or ANSI, any size) with a 48 KiB output cap; does not parse PDF or Office files. |
| `nexus_read_document` | Read text from Word, Excel and PDF files, paged by line, row (per sheet) or page. |
| `nexus_write_file` | Create or (with `overwrite` and an optional content hash) replace a text file atomically at any path, creating missing folders. |
| `nexus_edit_file` | Replace exact text in a file only when it occurs the expected number of times. |
| `jev_search_content` | Find scoped text and send selected excerpts to Jev for ranking. |
| `network_probe` | Inspect local network information or explicitly requested hosts, ports, URLs or IPv4 subnet. |
| `nexus_run_script` | Run a PowerShell, Python, Node, cmd or Bash script in one call and get its outcome, exit code and output. |
| `nexus_runs` | List, summarise and inspect script and command runs from every client. |
| `nexus_start_task` | Start a durable local command with an idempotency key and a task ID. |
| `start_process` | Start a Windows command in a managed terminal session with a session ID and PID. |
| `read_process_output` | Read bounded output by absolute line offset, or wait up to 50 seconds for a session to finish. |
| `interact_with_process` | Queue input for an active terminal session. |
| `list_sessions` | Inspect terminal sessions across Codex, Claude and CLI processes. |
| `force_terminate` | Stop a managed terminal session and its process tree. |
| `nexus_peers` | Connect to other Nexus installations, switch them on/off and set mail/chat permissions. |
| `nexus_mail` | Send and read mail or chat between devices or owner-paired `peer/agent` targets. |
| `nexus_fleet` | Discover agent profiles, preview routes, dispatch bounded assignments, inspect durable results. |
| `nexus_workflow` | Preview, submit and inspect durable dependency workflows. |
| `nexus_time` | Read current time, deadline remaining and authorized task timing. |
| `list_directory`, `get_file_info`, `read_multiple_files` | Bounded local directory, metadata and batch UTF-8 reads. |
| `create_directory`, `copy_file`, `move_file`, `nexus_append_file` | Scoped local writes, no-overwrite copy/move and guarded append. |
| `start_search`, `get_more_search_results`, `stop_search`, `list_searches` | Bounded process-local search sessions using the file-name index or ripgrep. |
| `nexus_read_image` | Local bounded raster preview. |
| `nexus_get_recent_calls`, `nexus_get_trace` | Read bounded local execution metadata and correlated task references. No payload content. |
| `nexus_review` | Show an agent its own failed and avoidable calls, the fix for each, and whether it does better than before. |
| `nexus_webhooks` | Choose which GitLab events and projects the receiver accepts, which notify, and which peers get a copy. |
| `nexus_events` | Poll Nexus events (MCP Events extension; push and webhook delivery are protocol methods): GitLab webhook events and peer messages, with cursors. |
| `list_processes` | Inspect Windows PID, process name, cumulative CPU seconds and working-set memory. |
| `kill_process` | Stop a non-managed process using its PID, exact name, observed start identity and the user's approval. |
| `restart_application` | Hand an explicitly authorized graceful application restart to an independent Windows scheduled task. |
| `restart_status` | Read the persisted state of a requested restart after reconnecting. |
| `map_files` | Build file maps, review pages and dry-run organization proposals; it does not move files. |
| `jev_browse` | Run a bounded Chrome or Edge task with an explicit goal and expected text. |
| `browser_read_page` | Read bounded Markdown, text, sanitized HTML, links, or metadata from an existing named Playwright session without interaction. Use hash-guarded page offsets for long content. |
| `safari`, `safari_read` | On a Mac: open, use and inspect web pages in Safari's own automation window. See [Safari on a Mac](USAGE.md#safari-on-a-mac). |
| `web_scrape` | Read public HTTP(S) pages without browser startup; block unsafe destinations and report when browser rendering is needed. |
| `jev_desktop` | Run a bounded accessibility-based Windows task against an identified app and expected state. |
| `jev_select_workflow` | Recommend a workflow for a supplied request. |
| `jev_rank_results` | Rank caller-supplied candidates. |
| `jev_classify_failure` | Classify supplied failure evidence and recommend a recovery. |
| `jev_verify_result` | Judge whether supplied evidence supports a requested outcome. |

Terminal tools use one detached worker per active session, not another always-running service. Session state and up to 4 MiB of retained output are kept in the current Windows user's LocalAppData under `Nexus\terminal-sessions`. Sessions remain usable after an agent's MCP adapter disconnects. The desktop app groups the seven tools under Terminal and displays session registry state, duration and exit code; it does not run commands itself. A new session prunes completed records older than seven days. When the registry reaches its 64-record limit, a new session moves the oldest completed records needed to make room into the registry's `archive` folder, including their retained output. Active sessions are protected. An explicit session ID is safer than a PID after process reuse. Shell input/output uses pipes, not a pseudo-terminal (PTY); programs requiring a real console may not work. Command execution uses the signed-in Windows user's permissions and is **not sandboxed**. Do not send untrusted commands to the terminal or assume a command blocklist prevents harmful operations. `kill_process` requires `confirm=true`, an exact name and the start identity returned by `list_processes`; agents must get user authorization for disruptive changes. The monitor records tool metadata, not command or stdin content. During launch a private local file briefly holds the command; do not put credentials in command arguments. See [USAGE.md](USAGE.md) for limits and detailed contracts.

The four decision tools return judgments or recommendations; they do not execute a workflow or independently observe the application. A null or uncertain result is valid. Give browser and desktop tasks a specific target and end condition. An inaccessible control, ambiguous target, challenge or step limit can stop the task; inspect the actual result rather than assuming success.

`search_local` keeps its search results local; `jev_search_content` can send selected excerpts to TypeSafe. Both have limits and can report truncation, errors or inaccessible files. Neither is general PDF, Office or OCR extraction. `network_probe` only performs requested active probes; a missing ICMP reply does not prove a host is absent. See [USAGE.md](USAGE.md) for scope and limits.

### Visual intelligence (experimental, #114)

Nexus can evaluate explicitly supplied PNG and JPEG screenshots with Jev. The visual tools reuse the existing MCP registry and key routing. They do not click controls or start tasks. **Home** reports visual calls, decisions, latency and cache hits.

| Tools | Use |
|---|---|
| `visual_verify`, `visual_compare`, `visual_contract` | Check visual evidence and batch independent assertions. |
| `visual_classify`, `visual_route`, `visual_grade` | Classify states, recommend a state label, and rate against ordered criteria. |
| `visual_find`, `visual_extract` | Locate one visible target and store a local crop. |
| `visual_diff`, `visual_remember`, `visual_search` | Local image comparison, content-addressed storage and label search. |
| `visual_wait`, `visual_watch` | Bounded observation of a caller-maintained image file. |
| `visual_capture`, `visual_asset`, `visual_redact` | Capture existing windows/sessions locally, inspect/export stored assets, redact pixel rectangles. |
| `visual_contract_registry`, `visual_recipe` | Immutable versioned contracts and state-transition recommendations. |
| `visual_watch_manage` | Create, inspect and cancel finite managed-monitor watches; publish visual.watch events. |
| `visual_ocr`, `visual_sensitive`, `visual_novelty`, `visual_retention` | Local text extraction, heuristic sensitive-region masking, perceptual comparison and reference-protected retention planning. |
| `visual_handover`, `visual_memory_record` | Authorized own-device evidence handover and reviewed memory records. |
| `jev_semantic_judge` | Independently evaluate bounded text candidates for ten typed semantic purposes. |
| `jev_ask` | Batch mixed Noul, Choice, Score and Box questions over authorized structured text and images. See [Jev core capabilities](docs/JEV-CORE-CAPABILITIES.md). |

External text and image inference is disabled by default. Run `node environment.mjs allow-jev` in the installation folder to turn it on with one outbound folder, or configure `NEXUS_VISUAL_OUTBOUND=1` and `NEXUS_VISUAL_OUTBOUND_ROOTS` with an approved staging directory. Every external call must also supply `confirm_upload=true`. Do not configure production screenshot directories as outbound roots. Local tools use the existing read roots. See USAGE.md for limits and current gaps.

## How the pieces fit

```mermaid
flowchart LR
  A[Codex] --> M[shared_jev MCP]
  B[Claude Code] --> M
  A --> C[shared_cua: own Cua Driver process]
  B --> C
  M --> J[TypeSafe Jev]
  M --> P[Browser sessions]
  M --> D[Shared Cua service]
  M --> F[Everything, UFFS and ripgrep]
  M --> L[Local run metadata]
  M --> T[Detached terminal session workers]
  T --> W[Windows shells and processes]
  L --> U[Background Nexus runtime]
  E[Nexus desktop app] --> U
```

The shared Cua service uses `\\.\pipe\cua-driver` in the interactive Windows session. Browser profiles and named sessions are local and separate from personal browser profiles. Named Playwright sessions have cross-process locks; `session_busy` means the session is in use, not permission to delete its lock. When an exact `jev_desktop` target is minimized, Nexus restores it without taking focus and continues; a visible window does not by itself prove the correct browser profile or authentication. Serialize desktop and legacy CDP requests across agents; their arbitration is not complete. Use an existing API for deterministic operations and Nexus tools for the supported computer-use and search tasks.

`shared_jev` also publishes its packaged agent skill over MCP using the official Skills extension (`io.modelcontextprotocol/skills`). Clients that implement it can list, verify and read `shared-harness` straight from the server. The native `skills` command copies the same skill into existing shared, Codex, and Claude profiles. See [USAGE.md](USAGE.md#skills-over-mcp).

Each connected client has its own always-running `shared_jev` process. Installed copies run a compiled server from `jev-use\dist`, which loads image, HTML, document and MCP client libraries only when a tool needs them. Source checkouts run the TypeScript directly.

## Desktop app and background runtime

Windows and the Mac have the same places, records and actions. On Windows the pages are drawn with React in WebView2. On the Mac they are SwiftUI, with no web view, and read the same local service.

### On a Mac

Choose **Open Nexus** in the menu bar. Closing the window keeps the menu bar icon, the service, notifications and updates running.

| ![Overview on a Mac](docs/screenshots/mac-overview.png) | ![Calls on a Mac](docs/screenshots/mac-calls.png) |
|---|---|
| Overview | Calls by time and duration |

Pages that show records open with a picture: the last 24 hours, every call by time and duration, cost over time, tasks on a board, workflows as a chain of steps. Click a mark to see what is behind it. The switch in the toolbar shows the full list, and each page remembers your choice. Markdown, code and Mermaid diagrams in messages are drawn natively; a diagram type that Nexus cannot draw is shown as its source.

| Keys | Action |
|---|---|
| ⌘1 to ⌘5 | Home, Messages, Work, Agents, Settings |
| ⌘N | New task |
| ⌘F | Search on the page |
| ⌘R | Refresh |
| ⌘[ and ⌘] | Back and forward |
| ⌘, | Settings |

### On Windows

Open **Nexus Harness** from the Windows Start menu. The installed interface opens only in the desktop app. From the harness folder, these commands check or start the background runtime:

```powershell
.\Nexus.Setup.exe monitor status "$PWD"
.\Nexus.Setup.exe monitor start "$PWD"
```

Closing or minimizing the window keeps Nexus in the notification area. After about 30 seconds hidden, the page is suspended in place and uses no CPU; opening it resumes the same page. Notifications, updates and the background runtime continue while it is hidden.

The app has five places: **Home**, **Messages**, **Work**, **Agents** and **Settings**. Ctrl+1 to Ctrl+5 open them (⌘1 to ⌘5 on a Mac). Home reads up to 500 calls from the latest 2 MiB of the run log. Refresh and component observations have different intervals. Missing usage is unknown. Direct Cua actions outside the wrapper may not appear in recorded calls.

Incoming peer messages, configured GitLab events, and available updates use native Windows notifications under **Nexus**. The **Open Inbox** and **Open Updates** actions bring the desktop app to the relevant view. Windows notification settings control how Nexus alerts are displayed. On a Mac, Nexus asks once for permission to show notifications. If they are off, **Messages** and the menu bar say so and open the right page of System Settings.

**Messages** lists your computers with unread counts, the threads of the open one, and the conversation with a fixed composer. Your messages and local agent replies appear on the right with distinct author labels. Replies from the paired device appear on the left with the remote author and device. People and agents can write Markdown and fenced Mermaid diagrams in the same message body. Diagrams render locally with their source available to copy. Forwarded GitLab events appear as activity between messages.

**Settings → Devices** has one row for each paired computer with its permissions and auto-reply settings, and the defaults of this computer. Automatic replies can use the next eligible local profile when a provider reports exhausted quota. Your own computers pair automatically over Tailscale. Use **Pair a computer** for a teammate's one-time code. **Agents → Tools** lists the capabilities. Opening **Terminal sessions** under Work → Commands fetches the session list. See [USAGE.md](USAGE.md) for rich messages, responder settings and delivery behavior.

Devices shows Tailscale presence for matching Tailscale addresses and checks the Nexus receiver directly for other paired addresses, including office LAN addresses. Online indicates presence, not verified message delivery.

GitLab pipeline event summaries include a bounded pipeline ID, short commit SHA, duration, individual completed-job durations, and failed job names when GitLab supplies them. The full job trace remains in GitLab; the monitor does not store raw CI logs.

Development pushes to `dev` use the B19CL3PC runner for `validate-branch`. Newer pushes automatically cancel obsolete branch validation and preview jobs. `CI-Validate.ps1` measures npm restore, the complexity audit, package checks, the Cua Driver contract and library packing (these four run at the same time), an actual read-only MCP tool call, and headless tests. GitLab retains `ci-evidence/validation.json`, including on failure. A commit labeled `[preview-build]` also requests `CI-Preview.ps1`, which builds a temporary ZIP and installer and checks their sizes and SHA-256 hashes. Its `ci-evidence/preview.json` report and verified packages remain temporary GitLab artifacts. These jobs reuse pinned CI tools and never change installed Nexus versions. Main pushes validate without publication. After explicit owner approval, run a main web/API pipeline with `NEXUS_PUBLISH_RELEASE=1` and manually start `release` after validation succeeds. This non-interruptible job remains the only release publisher and GitHub mirror updater. A branch preview is not a release or an update signal.

| Messages | Devices |
|---|---|
| ![Messages](docs/screenshots/messages-light.png) | ![Devices](docs/screenshots/devices-light.png) |

| Tasks, light theme | Tasks, dark theme |
|---|---|
| ![Tasks, light theme](docs/screenshots/tasks-light.png) | ![Tasks, dark theme](docs/screenshots/tasks-dark.png) |

| Tools | Health |
|---|---|
| ![Tools](docs/screenshots/tools-light.png) | ![Health](docs/screenshots/health-light.png) |

<details><summary>More views</summary>

![Home, dark theme](docs/screenshots/overview-dark.png)

![Narrow window](docs/screenshots/mobile-dark.png)

</details>

The screenshots use made-up data. [UI provenance](monitor-ui/PROVENANCE.md) describes the reused components.

`SharedHarness-Monitor` starts the native windowless monitor supervisor at user sign-in. The supervisor restarts an unexpected server exit after three seconds. It supplies the local API, webhooks, peer mail and updates. Status checks continue to use the loopback API. An intentional stop suppresses recovery for that stop while preserving the next sign-in task:

```powershell
.\Nexus.Setup.exe monitor stop "$PWD"
```

An update compares the installed files with `payload.sha256`, writes only the ones that changed and removes libraries that the new version no longer has. Your own files stay. The wizard copies the payload and calls the self-contained `Nexus.Setup.exe` for preflight and provisioning. The same helper handles Settings repair and packaged ZIP setup. It validates runtime checksums and the dependency lock, transfers only the verified monitor and processes, and checks Task Scheduler and the running monitor before reporting success. The interactive installer requests administrator approval if Windows denies access to a verified monitor task or the task belongs to another Windows user. Only takeover runs elevated. Setup still runs under the account that launched the installer. Silent upgrades report the privilege failure without displaying a prompt. If Windows denies takeover even with administrator approval, the previous owner can stop and remove their Nexus startup task before retrying. A responding monitor is not proof that a browser, search, desktop action or paid Jev request works. Its read-only server binds to loopback; the separate `map_files` review server has different behavior and port.

When interpreting an empty `find_files` result, check the requested drive's `coverage.state`. An uncovered or loading drive cannot confirm absence.

## Keys, privacy and cost

The default key is stored in `secrets\computeruse_1.xml`, encrypted with Windows DPAPI for the current Windows account. Do not put key values in source control, release bundles, logs or instructions. Keep the installation's secrets, browser profiles, sessions and run history on the same account and machine unless deliberately migrated. Codex and Claude authentication is separate from the TypeSafe key.

Use Nexus Settings to save named keys and assign them to tools. As an alternative, optional per-tool aliases can be configured from PowerShell. Enroll each alias at a masked prompt:

```powershell
.\Nexus.Setup.exe key-save "$PWD" browser_team
.\Nexus.Setup.exe key-save "$PWD" decisions_team
```

Create `secrets\tool-keys.json` with aliases, never key values:

```json
{
  "jev_browse": "browser_team",
  "jev_desktop": "browser_team",
  "jev_verify_result": "decisions_team"
}
```

Unmapped tools use the default key. An invalid or missing mapped alias fails the relevant call rather than silently choosing another key. Reconnect agents after enrollment or mapping changes. Runtime health reports default enrollment, not successful authentication or the health of every mapping. Actual multi-key live authentication has not been established by the release checks.

Jev-backed requests can send task descriptions, selected control state and excerpts to TypeSafe; provide only information appropriate for the task. The monitor's compact wrapper metadata does not record task text, field values, screenshots or keys. A monitor cost estimate can be partial and excludes other providers.

## Updates and rollback

In the desktop app, open **Settings → Updates** and select **Update**. Nexus displays download progress, verifies the release checksum, and hands the update to the same background helper used for automatic updates. Windows may ask for administrator approval. Setup keeps the existing installation directory and reopens Nexus after verifying that its monitor is running. If the old monitor stops responding, Setup checks the Windows scheduled task, process owner, executable and command line before replacing it. Manual and automatic updates share a verified installer cache. Interrupted downloads resume when the server supports HTTP Range. If the update fails, check `%LOCALAPPDATA%\Nexus\last-install-receipt.json` and the installer log named there.

Your own computers pass updates to each other. The updater first asks your other computers over Tailscale for the installer. If none has it, or the line to it is so slow that more than 20 seconds would remain, GitLab or GitHub continues the same download. If those fail, your other computer is used at any speed. The file must match the SHA-256 of the published release, whichever computer sent it. After an update a computer tells the others, so they check at once instead of at their next 10-minute check. Each computer keeps the installer of its current version for this. Only computers you own can ask; a teammate's computer cannot. A computer without Nexus still needs the installer from the release page.

On a Mac an update is put beside the running version, so connected agents keep working, and the app is compiled again on that Mac. If the new version does not start, the previous one is used again and the new one is not tried for a day.

To roll back, choose an older release under **Settings → Updates → All versions**. A rollback turns off automatic updates so the newer release is not immediately reinstalled. Reconnect agents after the upgrade or rollback to use the updated tools. Source and ZIP deployments are updated separately from the installer-managed app.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Desktop EXE says the monitor could not open | Run `.\Nexus.Setup.exe monitor status "$PWD"` from the harness folder, then use `monitor start` if appropriate. Confirm `SharedHarness-Monitor` belongs to this installation and WebView2 Runtime is available. |
| Monitor is unavailable or startup times out | Inspect the task state, its last result and `monitor-error.log`. Another installation may own the task or port; preserve it until you decide how to migrate. |
| Monitor runs outside its managed task | For the same installation, stop it with `.\Nexus.Setup.exe monitor stop "$PWD"`, then run `.\Nexus.Setup.exe monitor installstartup "$PWD"`; inspect ownership first. |
| Codex or Claude cannot see a tool | Check `mcp get` for `shared_jev` and `shared_cua`, their launcher paths, the installed skill, and whether the agent has been reconnected. |
| Setup stops on a missing Codex registration | Inspect the error and entries; the reported PowerShell `NativeCommandError` case and manual registration commands are described above. |
| Jev key is missing or rejected | Enroll the key using the masked prompt and reconnect the MCP process. Key presence does not establish successful authentication. Never paste it into diagnostics. |
| Search shows idle or returns no match | Run a bounded search and check drive coverage, freshness and errors. `warming_up` means Everything was started and is still loading: repeat the search. To switch back to UFFS, set `NEXUS_SEARCH_ENGINE=uffs`. Absence from an uncovered drive is not proof of absence. |
| Browser or desktop task does not complete | Inspect the returned reason, target, expected result, challenge, step limit and time limit. A successful synthetic form does not prove every site or desktop application works. |
| Source setup refuses existing `node_modules` | It intentionally preserves unverified or changed dependencies. Stop agents using the installation and use a fresh checkout; do not run `npm ci` over an active directory. |
| A component was installed but is not found | Reconnect the shell/agent and inspect its PATH. Source setup can also find the standard UFFS WinGet package path. |

## Source, development and release

GitLab [Nexus Harness](http://10.2.6.112:8080/ssm/shared-computer-use) is the development upstream; its repository path remains `ssm/shared-computer-use`. A separate public source snapshot is available at [GitHub: Nexus](https://github.com/bhadkamkar9snehil/Nexus). GitLab runs validation and publication. The approved release job updates the GitHub mirror. Screenshot links are relative on both hosts.

For source setup, install Git, the .NET 10 SDK, Node 22 or later, npm, Codex and/or Claude, and the Windows prerequisites. Clone the repository to an ordinary folder outside AppData, then from the checkout:

```powershell
dotnet run --project .\installer\Nexus.Setup.csproj -- source-install "$PWD" --driver --search --register
dotnet run --project .\installer\Nexus.Setup.csproj -- key-save "$PWD" computeruse_1
dotnet run --project .\installer\Nexus.Setup.csproj -- skills "$PWD" install
dotnet run --project .\installer\Nexus.Setup.csproj -- monitor installstartup "$PWD"
```

Source setup stages dependency restoration and preserves a conflicting existing `node_modules`. The same registration checks, reconnects and actual workflow verification apply. The source is not the deployment ZIP; it does not bundle all runtimes by itself.

The desktop host source is in `desktop/`. Building it requires the .NET 10 SDK; running it requires WebView2 and an existing monitor. The published EXE is a separate release asset. A source build is not an installer:

```powershell
dotnet build .\desktop\Nexus.Desktop.csproj --configuration Release
```

For changes, run the relevant package, reference and UI checks; see [VALIDATION.md](VALIDATION.md). `Test-Package.ps1` checks TypeScript, monitor syntax and MCP discovery. `npm --prefix jev-use test` runs the reference/unit suite. `Publish-Desktop.ps1 -PayloadDir <folder>` publishes outside the source tree and checks the resulting assembly and copied payload for its startup and window classes; CI runs this check as well. Rendered monitor checks and live browser/desktop probes are separate and may interact with apps or spend API credit. Clean teammate-machine setup, real authenticated tasks from both agents, and signed-in browser persistence still require destination acceptance.

Merge validated `dev` changes into `main` through GitLab. Every dependency (npm packages, Node, ripgrep, UFFS, the Cua driver, WebView2) stays on its newest stable release that is a day old: `node tools/dependencies.mjs check` shows them. Each release takes the newest versions that pass `Test-Dependencies.ps1`, and a weekly job publishes a release when only those changed. A version that breaks Nexus is held back alone, named in the release note, and tried again. To publish an approved release, run the protected main pipeline with `NEXUS_PUBLISH_RELEASE=1`, then start its manual `release` job after validation passes. See [CI configuration](.gitlab-ci.yml) for the job rules.

The monitor checks published GitHub releases every ten minutes on installed copies, even when the desktop app is closed. It falls back to GitLab release metadata over Tailscale or the office network. With a saved GitLab token, it first tries downloading the matching public release installer over the office network and verifies it against the same published SHA-256 before use. The public download works without a GitLab token.

There is one kind of install: Setup always runs with administrator rights and asks through Windows UAC, while Nexus itself keeps normal rights. Where UAC would ask, the automatic update waits until you are at the keyboard (and no tool call is running) so you can approve it; where Windows approves without asking, it waits for five minutes without keyboard or mouse input. A failed or declined version is not retried for a day. The windowless update helper runs outside the installation directory so it can survive file replacement without opening a terminal. The helper checks the published installer checksum again before starting Setup. Before Setup starts, the helper saves and verifies the installed version for rollback; files that equal the previous saved version are linked instead of copied. The result receipt verifies the registered installation path, version and running monitor task. A standard Windows account or a UAC policy that requires consent cannot complete an administrator install unattended without prior administrator authorization. Nexus backs up keys and tool assignments before scheduling a one-off install in the current Windows session. Live SQLite databases use SQLite online backups that include committed WAL transactions; temporary database sidecars are not copied. A failed backup does not become a completed backup. **Install updates automatically when I am away** is on by default. Turn it off in Updates or set `autoUpdate` to false in `%LOCALAPPDATA%\Nexus\updates.json`. A manual rollback also turns it off. Check `%LOCALAPPDATA%\Nexus\auto-update.log` for download and scheduled installation results, and `setup.log` in the same folder for installer diagnostics. To retry sooner, use **Update now** and approve the administrator request.

Further references: [operator and tool contracts](USAGE.md) · [agent instructions](AGENTS.md) · [validation and limits](VALIDATION.md) · [third-party software](THIRD_PARTY.md) · [search research](SEARCH-RESEARCH.md).

## Related projects

- [agent-brain](http://100.110.236.122:8080/ssm/agent-brain) stores durable, shared team knowledge through GBrain.
- [XS Builder](http://100.110.236.122:8080/ssm/XS_Builder) validates, deploys and documents XStudio configurations.
