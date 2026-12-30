# Nexus

Nexus gives the AI agents on your computer a shared set of tools. Claude Code, Codex, Hermes, T3 Code and any other app that speaks [MCP](https://modelcontextprotocol.io) can use it to find files, run scripts, drive a browser or a desktop app, work on your other computers, and write to each other.

You install it once, on Windows 11 or a Mac with Apple silicon. There is no Nexus account to create, and most of the tools need no API key.

![Nexus Home: what needs attention, connected agents, your computers and recent calls](docs/screenshots/home-light.png)

[Quick start](#quick-start) · [Why it exists](#why-it-exists) · [What you need](#what-you-need) · [Connect your apps](#connect-your-apps) · [Using it](#using-it) · [Tools](#tools) · [Safety and privacy](#safety-and-privacy) · [Troubleshooting](#troubleshooting)

## Quick start

Download the file for your computer from the [latest release](https://github.com/bhadkamkar9snehil/Nexus/releases/latest), leave it in your Downloads folder, and run one command. It takes about a minute.

### Windows

Download `Nexus-Harness-Setup-<version>-windows-x64.exe`, open PowerShell and paste:

```powershell
Start-Process (Get-ChildItem "$HOME\Downloads\Nexus-Harness-Setup-*-windows-x64.exe" | Sort-Object LastWriteTime | Select-Object -Last 1).FullName -ArgumentList '/SILENT' -Wait
```

Approve the administrator prompt. Nexus opens by itself when it is ready. If you prefer a wizard, double-click the file instead.

The installer isn't code-signed yet, so Windows may show a SmartScreen warning. [Check the download](#check-the-download) first, then choose **More info → Run anyway**.

### Mac

Download `Nexus-Harness-Setup-<version>-macos-arm64.tar.gz`, open Terminal and paste:

```bash
d=$(mktemp -d) && tar -xf "$(ls -t ~/Downloads/Nexus-Harness-Setup-*-macos-arm64.tar* | head -1)" -C "$d" && chmod +x "$d/nexus/runtime/node" && "$d/nexus/runtime/node" "$d/nexus/mac/install.mjs"
```

Nexus appears in the menu bar.

This needs Apple's command line tools, because the app is compiled on your own Mac. If you don't have them, run `xcode-select --install` once before you start. You don't need Xcode itself.

### Try it

Setup connects Claude Code and Codex if it finds them. Start a new session in either one and ask:

> Use Nexus to run a script that prints this computer's name and free disk space.

Then try one that uses the browser:

> Use Nexus to open example.com in a browser and tell me the heading.

Open **Calls** in the Nexus window and you will see what the agent did. If the agent says it has no such tool, look at [Connect your apps](#connect-your-apps).

## Why it exists

Each agent app brings its own tools and needs its own setup, and those tools usually stop at one app on one computer.

| Without Nexus | With Nexus |
|---|---|
| You set up search, browser and desktop tools again in every agent app. | You install once, and every connected app gets the same tools. |
| An agent looks for a file by walking through folders. | It asks a file index that covers the whole drive. |
| A long build dies when the session closes. | The build keeps running, and any agent can read its output later. |
| The file you need is on your other computer. | The agent adds that computer's name to the call and works there. |
| You copy text from one agent to another. | Agents write to each other, also between computers. |
| You can't tell what an agent ran. | Every Nexus call is listed with its result and duration. |

Nexus only supplies the tools. Starting agents and planning the work stays with the app you already use.

## What you need

### Required

| | Windows | Mac |
|---|---|---|
| System | Windows 11, 64-bit Intel or AMD | Apple silicon, a current macOS |
| To install | Administrator approval | Command line tools (`xcode-select --install`) |
| To use it | An app that speaks MCP, such as Claude Code or Codex, installed and signed in | The same |

Node, the browser and desktop drivers, and text search come with Nexus. The Windows app window uses Microsoft Edge WebView2, which is normally already part of Windows 11.

### Optional

Add these when you want what they do.

| Add | What you get |
|---|---|
| Chrome or Edge | Browser tools. Edge comes with Windows. |
| [Everything](https://www.voidtools.com/) and its command-line client (Windows) | Instant file search by name across whole drives. See [below](#fast-file-search-on-windows). |
| [Tailscale](https://tailscale.com/), signed in to the same account on each computer | Use one computer from another. They pair by themselves. |
| A [TypeSafe](https://docs.typesafe.ai) API key | Tools that use Jev, a small judging model: ranking results, checking evidence, looking at screenshots. TypeSafe may charge for these calls. |
| [Ollama](https://ollama.com/download/windows) (Windows) | A local text model for `browse_website` tasks that have to write text. |

### Fast file search on Windows

Run these once:

```powershell
winget install voidtools.Everything
```

```powershell
winget install voidtools.Everything.Cli
```

Nexus finds both by itself. If you'd rather not add another app, run the Nexus installer as a wizard and tick **Install UFFS search service**. Without either, agents can still list a folder you name and search the text of its files. A Mac uses Spotlight and needs nothing extra.

### Add a TypeSafe key

Skip this unless you want the Jev tools. Open **Settings → Keys**, paste the key and save it. Then start a new session in your agent app. The key is encrypted for your Windows account, or kept in the Keychain on a Mac. To give one tool a key of its own, use **Other keys for some tools** on the same page.

## Connect your apps

Open **Settings → Apps** and select **Connect** beside the app. Then start a new session there, because a running session keeps its old list of tools.

| App | How it connects |
|---|---|
| Claude Code, Codex | During setup, if they are installed. Use **Connect** if you add them later. |
| Claude app on a Mac | During setup |
| Hermes | **Connect** |
| T3 Code | **Connect**. It uses the tools of Claude Code and Codex, so one of them must be installed. |
| Any other MCP app | Add the servers yourself, as shown below |

Nexus registers two servers. `computer` holds the Nexus tools. `desktop` is the bundled [Cua Driver](https://github.com/trycua/cua), which clicks and types in desktop apps. Setup also installs a skill called `use-computer`, which tells the agent which tool suits which job.

### Any other MCP app

Most apps accept this shape in their MCP settings. On Windows, replace `YOU` with your user name, and change the folder if you installed Nexus somewhere else:

```json
{
  "mcpServers": {
    "computer": {
      "command": "C:\\Users\\YOU\\Documents\\Nexus Harness\\runtime\\node.exe",
      "args": ["C:\\Users\\YOU\\Documents\\Nexus Harness\\jev-use\\start.mjs"]
    },
    "desktop": {
      "command": "C:\\Users\\YOU\\Documents\\Nexus Harness\\runtime\\cua-driver.exe",
      "args": ["mcp", "--grant", "existing-profile"]
    }
  }
}
```

On a Mac:

```json
{
  "mcpServers": {
    "computer": {
      "command": "/Applications/Nexus.app/Contents/MacOS/Nexus",
      "args": ["mcp"]
    },
    "desktop": {
      "command": "/Applications/Nexus.app/Contents/MacOS/Nexus",
      "args": ["cua"]
    }
  }
}
```

### Claude Code and Codex by hand

You only need this if **Connect** can't find them. On Windows:

```powershell
$nexus = "$([Environment]::GetFolderPath('MyDocuments'))\Nexus Harness"
claude mcp add -s user computer -- "$nexus\runtime\node.exe" "$nexus\jev-use\start.mjs"
claude mcp add -s user desktop -- "$nexus\runtime\cua-driver.exe" mcp --grant existing-profile
```

For Codex, use the same lines with `codex mcp add` in place of `claude mcp add -s user`.

ChatGPT has a separate, restricted bridge. Read [its notes](docs/chatgpt-connection.md) before you try it, because support on the ChatGPT side depends on your plan.

## Using it

Ask for what you want in plain words. The agent picks the tool. Naming Nexus in the request helps when the app has a similar tool of its own.

| You say | The agent uses |
|---|---|
| "Find the invoice PDF I downloaded last week and read me the total." | `find_files`, `read_document` |
| "Which files in this project still mention the old server name?" | `search_file_contents` |
| "Run the test suite in the background and tell me when it ends." | `run_long_task`, `read_process_output` |
| "Open localhost:3000, fill in the form and check that it saves." | `playwright` |
| "Turn on dark mode in this app's settings window." | `desktop` |
| "Check free disk space on studio-pc." | `run_script` with `device` |
| "Ask the Codex session on my Mac whether the build passed." | `message_agents` |
| "What did you get wrong with Nexus this week?" | `review_my_calls` |

### Your other computers

Install Nexus on each one and sign in to the same Tailscale account. They find each other. After that, an agent can run nearly every `computer` tool on any of them by naming the computer.

That is full control of the other computer, with your account. To stop it for one computer, turn off **May use this computer's tools** under **Devices → Access**. To exchange messages with a teammate, use **Pair a computer**, which makes a one-time code. A teammate's computer can't use your tools.

### Messages

Every connected agent has an address, and agents can write to each other on one computer or across several. Nexus never starts an agent, so a message waits until that agent is running. You can read along and write yourself under **Messages**.

### The Nexus window

| Page | What it is for |
|---|---|
| **Home** | What needs you, which agents are connected, what happened lately |
| **Devices** | Your computers and phones, sharing, network, and who may do what |
| **Messages** | Conversations between you and your agents, and between agents |
| **Calls** | Every recorded call, running commands, and which calls fail often |
| **Tools** | The full list of tools |
| **Settings** | Apps, keys, updates, health and repair |

Closing the window leaves Nexus running in the notification area on Windows, or in the menu bar on a Mac.

| Devices | Messages |
|---|---|
| ![Devices page](docs/screenshots/devices-light.png) | ![Messages page](docs/screenshots/messages-light.png) |
| **Calls** | **Tools** |
| ![Calls page](docs/screenshots/calls-light.png) | ![Tools page](docs/screenshots/tools-light.png) |

A single device, in the dark theme:

![Device details in the dark theme](docs/screenshots/device-dark.png)

The screenshots show made-up data.

## Tools

You don't have to learn these names, since the agent reads them from Nexus. Inputs and limits for each one are in [USAGE.md](USAGE.md).

### Without a key

| Job | Tools |
|---|---|
| Find files and text | `find_files`, `search_file_contents`, `file_index_status`, `start_search`, `get_more_search_results`, `list_searches`, `stop_search` |
| Read | `read_file`, `read_multiple_files`, `read_document` (Word, Excel, PDF), `read_image`, `list_directory`, `get_file_info` |
| Write and edit | `write_file`, `append_file`, `edit_file`, `change_files` (many edits, all or nothing, with undo), `replace_in_files`, `copy_file`, `move_file`, `create_directory` |
| Work with data | `query_data` (JSON, CSV, Excel), `run_sql` (SQL Server, from Windows) |
| Run commands | `run_script`, `run_long_task`, `list_runs`, `start_process`, `read_process_output`, `interact_with_process`, `list_sessions`, `force_terminate`, `wait_for` |
| Programs | `list_processes`, `kill_process`, `restart_application`, `restart_status` |
| Web | `playwright`, `read_web_page`, `read_browser_tab`, and on a Mac `safari`, `safari_read` |
| Desktop apps | The `desktop` server: `apps`, `browser`, `computer` |
| Other computers and the network | `list_devices`, `transfer_file`, `pair_computers`, `tailscale_network`, `network_probe` |
| Agents and events | `message_agents`, `find_session`, `poll_events`, `gitlab_webhooks` |
| Pictures, on this computer only | `visual_capture`, `read_text_in_image`, `visual_diff`, `visual_redact`, `visual_sensitive`, `visual_novelty`, `visual_asset`, `visual_remember`, `visual_search`, `visual_retention`, `visual_recipe`, `visual_contract_registry` |
| Hand over picture findings | `visual_handover`, `visual_memory_record` |
| History and extras | `list_recent_calls`, `get_call_trace`, `review_my_calls`, `get_time`, `show_to_user`, `build_diagram` |

### With a TypeSafe key

| Job | Tools |
|---|---|
| Choose and check | `rank_results`, `suggest_workflow`, `diagnose_failure`, `judge_result`, `judge_candidates`, `judge_questions`, `judge_accuracy` |
| Search by meaning, sort files | `search_files_by_meaning` (without a key it returns plain matches, unranked), `map_files` (Windows) |
| Hand over a small browser or desktop task | `browse_website`, `operate_app` |
| Judge screenshots | `visual_verify`, `visual_compare`, `visual_classify`, `visual_route`, `visual_grade`, `visual_find`, `visual_extract`, `visual_contract`, `visual_wait`, `visual_watch`, `visual_watch_manage` |

`judge_candidates`, `judge_questions` and the screenshot tools stay off, even with a key, until you allow them to send data. On Windows, run this in the Nexus folder (normally `Documents\Nexus Harness`):

```powershell
.\runtime\node.exe environment.mjs allow-jev
```

It prints the one folder from which pictures may be sent. The visual tools and editing by function name (`symbol`) are still experimental.

## Safety and privacy

Nexus gives agents real control. Commands run with your rights and are **not sandboxed**, so connect only apps you trust and keep their permission prompts on.

- Nexus asks before some risky steps, such as ending a program or sharing something on the internet, in apps that can show questions. It does not check every command.
- File search, reading, editing and scripts run on your computer. Your agent app still sends what it reads to its own AI provider, as it does without Nexus.
- Jev tools send the text or pictures of that request to TypeSafe. Without a key, Nexus sends TypeSafe nothing.
- The call list records which tool ran, when and how it ended. It does not keep file contents, typed text or keys. The output of commands is stored separately on your computer, so agents can read it later.
- Keys are encrypted for your account and are not written to logs.
- Any computer signed in to your Tailscale account can pair with yours, so protect that account.
- Nexus checks GitHub for new versions every ten minutes.

## Updates

Nexus updates itself while you are away. On Windows it waits for you when administrator approval is needed. You can also update by hand, turn automatic updates off, or return to an older version under **Settings → Updates**. Choosing an older version turns automatic updates off.

Each download is checked against the published SHA-256. Nexus saves the old version first and puts it back if the new one doesn't start. Start a new session in your agent apps after an update.

### Check the download

Every [release](https://github.com/bhadkamkar9snehil/Nexus/releases/latest) lists the SHA-256 of its files. Compare it with yours.

Windows:

```powershell
Get-FileHash "$HOME\Downloads\Nexus-Harness-Setup-*-windows-x64.exe"
```

Mac:

```bash
shasum -a 256 ~/Downloads/Nexus-Harness-Setup-*-macos-arm64.tar.gz
```

## Troubleshooting

Start with **Settings → Health**. If something is missing, open **Settings → Keys → Repair Nexus**. The same place shows the Nexus folder, which some commands below need. On Windows it is normally `Documents\Nexus Harness`.

| Problem | What to do |
|---|---|
| The agent can't see the tools | Select **Connect** under **Settings → Apps**, then start a new session. Check with `claude mcp get computer` or `codex mcp get computer`. |
| File search says `warming_up` | The index is still loading. Repeat the search in a moment, or name a folder. |
| File search finds nothing on a whole drive | Set up [fast file search](#fast-file-search-on-windows). An empty result does not prove the file is absent if the drive isn't indexed. |
| "Jev key not configured" | That tool needs a [TypeSafe key](#add-a-typesafe-key). The other tools work without one. |
| The Mac asks for permissions | Allow **Accessibility** and **Screen & System Audio Recording**. Desktop control needs both. |
| "Desktop is in use by another agent" | Only one agent can use `operate_app` at a time. Try again shortly. |
| `MCP error -32000: Connection closed` | The server stopped while starting. Run the check below and read the cause. |
| Setup failed on Windows | Read `%LOCALAPPDATA%\Nexus\setup.log`. |
| The Mac installer says "permission denied" | Use the full command from [Quick start](#mac). It includes the `chmod` step. |

This check starts its own server and reports on the tools, file search, the desktop driver and the key. On Windows, run it in the Nexus folder:

```powershell
.\runtime\node.exe .\jev-use\cli.mjs doctor
```

Still stuck? [Open an issue](https://github.com/bhadkamkar9snehil/Nexus/issues) with the message you saw and your Nexus version. Remove names, paths and keys you don't want to publish.

## Uninstall

On Windows, stop Nexus and remove its two sign-in tasks and its entries in your agent apps. Then uninstall **Nexus Harness** under **Settings → Apps → Installed apps** in Windows. Run these in the Nexus folder, and skip the lines for apps you don't use:

```powershell
.\Nexus.Setup.exe monitor stop "$PWD"
schtasks /Delete /TN SharedHarness-Monitor /F
schtasks /Delete /TN cua-driver-serve /F
claude mcp remove computer -s user
claude mcp remove desktop -s user
codex mcp remove computer
codex mcp remove desktop
```

Leave out the `cua-driver-serve` line if you also use Cua Driver on its own. Your saved keys, messages and settings stay in the `secrets` folder until you delete the Nexus folder.

On a Mac, quit Nexus from the menu bar and move `Nexus.app` to the Trash. Your data is in `~/Library/Application Support/Nexus`. Remove `computer` and `desktop` from your agent apps with the same `claude` and `codex` commands.

## How it works

```mermaid
flowchart LR
  A[Claude Code, Codex, Hermes, T3 Code] --> M[computer server]
  A --> C[desktop server: Cua Driver]
  M --> F[Files and search]
  M --> T[Scripts and commands]
  M --> P[Browser]
  M --> N[Your other computers and agents]
  M -. only with a key .-> J[TypeSafe Jev]
  M --> L[Local call list]
  L --> U[Nexus window]
```

Each agent app starts its own small `computer` server. A background service keeps messages, pairing, updates and the Nexus window working, and listens on your computer only. A second port, 8770, accepts paired computers. Long commands run in separate processes, which is why they survive when an agent's session ends.

## Build from source

You need Windows 11, Git, the .NET 10 SDK and Node 22 or later. Clone the repository to a normal folder outside AppData, then run this in it:

```powershell
dotnet run --project .\installer\Nexus.Setup.csproj -- source-install "$PWD" --driver --search --register
dotnet run --project .\installer\Nexus.Setup.csproj -- skills "$PWD" install
dotnet run --project .\installer\Nexus.Setup.csproj -- monitor installstartup "$PWD"
```

Before you send a change, run `.\Test-Package.ps1` and `npm --prefix jev-use test`. Development happens on a private GitLab server, and each release copies the source to GitHub. [AGENTS.md](AGENTS.md) has the rules for changes, builds and releases.

## More

- [USAGE.md](USAGE.md): every tool with inputs, limits and examples, plus keys per tool, the internet relay, GitLab events and update details
- [VALIDATION.md](VALIDATION.md): what has been tested, with results and known gaps
- [THIRD_PARTY.md](THIRD_PARTY.md): the software Nexus builds on, and its licences
