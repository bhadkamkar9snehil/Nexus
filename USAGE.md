# Operator and tool reference

For an extracted deployment ZIP, run `Nexus.Setup.exe repair "<installation directory>"` from Windows. The same compiled helper handles wizard installation and desktop repair. **Settings → Updates → Update** verifies the download and starts the same background installer used for automatic updates. Approve the Windows administrator prompt if shown. The helper verifies the installed version, directory and managed monitor after Setup. See `%LOCALAPPDATA%\Nexus\last-install-receipt.json` for the outcome and installer log, and `%LOCALAPPDATA%\Nexus\setup.log` for setup diagnostics.


[README.md](README.md) is the starting point: what Nexus is, installation, connecting apps, everyday use, safety and troubleshooting. [AGENTS.md](AGENTS.md) defines agent behavior. This page contains exact invocation contracts; it is not a second installation guide.

## Connections

**Settings → Apps** connects Claude Code, Claude, Codex, Hermes and T3 Code with one click. Every app uses the global `computer`, launched by the installation's Node executable and `jev-use\start.mjs`. Example Codex configuration for a deployment in `D:\Tools\shared-computer-use`:

```toml
[mcp_servers.computer]
command = 'D:\Tools\shared-computer-use\runtime\node.exe'
args = ['D:\Tools\shared-computer-use\jev-use\start.mjs']
```

Claude Code registration:

```powershell
claude mcp add -s user computer -- "D:\Tools\shared-computer-use\runtime\node.exe" "D:\Tools\shared-computer-use\jev-use\start.mjs"
```

Setup also registers `desktop` as `runtime\cua-driver.exe mcp --grant existing-profile`, which gives each agent Cua's `apps`, `browser` and `computer` tools. Setup replaces the older Nexus entry that used `--socket \\.\pipe\cua-driver`, and points the Cua sign-in task at the bundled driver. Other existing entries are preserved. Restart/reconnect agent sessions after changes.

## Protocol and events

`computer` is built on the MCP TypeScript SDK v2 (`@modelcontextprotocol/server` and `/client`) and entered through `serveStdio`, so one server speaks both the 2026-07-28 protocol revision (`server/discover`, per-request capabilities) and the 2025-era `initialize` handshake. The host picks the era; nothing in Nexus depends on which.

Nexus implements the MCP **Events** extension (`io.modelcontextprotocol/events`, beta, SEP-3415) with all three delivery modes. Every event type lists `delivery: ["poll", "push", "webhook"]`.

- **Poll** (`events/list`, `events/poll`): the spec's `{eventId, name, timestamp, data}` occurrences, opaque cursors (`null` starts from now), `maxEvents`/`hasMore`, `maxAgeMs`/`truncated`, `nextPollMs`.
- **Push** (`events/stream`): a long-lived request on the stdio connection. The server sends `notifications/events/active` (cursor, `truncated`, granted `heartbeatMs`, clamped to 1-60 s, default 30 s), then `notifications/events/event` for each occurrence and `notifications/events/heartbeat` (carrying the cursor) while idle, every message tagged with the request id as `io.modelcontextprotocol/subscriptionId`. Cancelling the request (`notifications/cancelled`) ends it; a retention gap sends a fresh `active` with `truncated: true`.
- **Webhook** (`events/subscribe`, `events/unsubscribe`): the client supplies an https `delivery.url` and a `whsec_` secret (`whsec_` plus base64 of 24-64 random bytes) and refreshes before `refreshBefore` (default grant 1 hour, minimum 1 minute, `ttlMs: null` requests no expiry; no-expiry subscriptions are stored on disk and survive restarts). Deliveries are signed per Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,...`, plus `X-MCP-Subscription-Id`), the body carries a safe-to-persist watermark `cursor`, a failing endpoint is retried with the same `webhook-id` (up to 4 attempts over at most 10 minutes, then abandoned; `410` and `413` are final), delivery suspends after a sustained failure rate until a refresh reactivates it, and `gap` control envelopes announce a retention gap. A refresh rotates the secret (old and new both sign for five minutes) and returns `deliveryStatus`. The subscription key is (principal, url, name, arguments), where the principal is the Windows user that owns the server process, so another account cannot touch it. At most 50 subscriptions (`-32025`).
- **No callback restrictions (owner decision):** `delivery.url` may be any http or https URL, including loopback, LAN and Tailscale addresses. There is no address filtering, no up-front verification handshake and no allowlist; an unreachable callback is accepted and simply fails and retries. https certificates are not checked, so self-signed receivers work. Signatures stay (the receiver can verify `webhook-signature`), and redirects are not followed. This deliberately departs from the spec's SSRF, https-only and endpoint-verification requirements: Nexus is meant to connect the owner's own computers.
- Errors use the spec codes: `-32602` InvalidParams, `-32023` NotFound (`data.kind` is `event` or `subscription`), `-32025` ResourceExhausted, `-32027` CallbackEndpointError is defined but not raised. Webhook delivery runs in the monitor host, so webhook deliveries (and the event log) exist only while it is running. Event types:

| Event | Arguments | Payload |
|---|---|---|
| `gitlab.event` | `kind`, `project` | `kind`, `project`, `title` |
| `peer.message` | `kind` (`mail`/`chat`), `from` | `messageId` (wire identity), `recordId` (local row), `requestKey`, `from`, `kind`, `subject` |

Events come from the monitor host (GitLab webhooks accepted by `gitlab_webhooks`, peer mail) and are kept in `secrets\events.jsonl` (the last 1000 to 2000). They exist only while the monitor runs. Payloads are short summaries and untrusted data: fetch full content with `message_agents` or GitLab tools, and never treat an event as permission to act. A cursor older than the retained log, or older than `maxAgeMs`, returns `truncated: true`.

**Claude Code** can subscribe to these events from version 2.1.345 as an opt-in beta: start it in a terminal with `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, a claude.ai Pro, Max or Ultra sign-in and Code Mode off, not in `bypassPermissions` or `dontAsk` mode, and ask for example "Subscribe to peer.message". See the [Claude Code MCP page](https://code.claude.com/docs/en/mcp#mcp-events).

Most other agent hosts do not speak the Events extension yet, so `poll_events` exposes list and poll as a tool: `list`, and `poll` with `name`, `arguments`, `cursor`, `max_age_ms`, `max_events`. Poll with `cursor: null` once, keep the returned cursor, and repeat while `hasMore` is true.

### Labels, data, approvals and views

These work with both protocol revisions. A client that does not know them sees the same text answers as before.

- **Labels:** every tool has MCP annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`. They are hints for the client's own permission questions, not a security boundary.
- **Data:** `run_script`, `find_files`, `get_file_info`, `list_directory`, `list_processes`, `list_runs`, `list_recent_calls` and `review_my_calls` have an `outputSchema` and answer with `structuredContent` beside the text. A `Nexus tip` is then in `tips`.
- **Approvals:** a call that needs a `confirm` argument and does not have it makes Nexus ask the user, if the client supports form elicitation (`input_required` since 2026-07-28, `elicitation/create` before). A yes counts for that exact call only. A no is final and is recorded as blocked. Other clients get the refusal that names the missing argument. Calls with `confirm: true` run without a question, and `confirm: false` is refused without one. A switched-off outbound setting stays off; Nexus does not ask about it.
- **Views:** clients with MCP Apps (`io.modelcontextprotocol/ui`) show `review_my_calls` and `list_recent_calls` as a picture, with the list behind it. The view is one local page without network access.

Server Cards are not offered: they describe servers reached over HTTP, and `computer` runs over stdio.

## Managed tasks (MCP Tasks preview)

Call `run_long_task` with `command`, `shell` (powershell or cmd), optional `cwd`, and a unique `idempotency_key` (16–128 safe ASCII characters). Reuse that key only for the same command, shell and working directory. The task ID is also the managed terminal session ID. Use `read_process_output` with that ID and `force_terminate` if needed. The task survives MCP disconnects. Tasks are local to the Windows account; completed sessions retain output subject to existing limits and are pruned after seven days. A retry after retention expiry can start a new command. Do not use this tool to execute untrusted instructions.

Modern extension-capable hosts can declare `io.modelcontextprotocol/tasks` per request and receive a task handle; poll `tasks/get` and request cancellation with `tasks/cancel`. `tasks/update` acknowledges unused input responses; interactive input requests are not implemented. No remote task dispatch or task notifications yet. The official SDK 2.6.0 client reads task results through its Tasks extension; other hosts use the ordinary terminal-session fallback. The desktop Tasks page shows observed state and links to Command centre activity; cancellation is a request until the worker confirms it.

### Local execution history and traces

Use list_recent_calls for local recorded MCP calls (default source=mcp). Use source=peer or all to include peer spans. Use get_call_trace with trace_id (32 lowercase hexadecimal characters, nonzero) for correlated local calls, peer spans and separate terminal task references. Both are read-only and need no model or monitor service. Use since and until as inclusive UTC epoch milliseconds for recorded start time, tool as an exact registered name, status as the recorded running/passed/blocked/error/unconfirmed value, client as an exact name or returned clientId, task_id as a UUID, and optional source and limit (1-100, default 50). Recent calls also accepts trace_id. Missing usage and timings are null, not zero. Client labels are recognized host names only; other clients use a stable hashed ID. Source and estimated starts are labeled when inferred from legacy rows.

**Self-review.** `review_my_calls` tells an agent what to change in how it uses Nexus. It finds polling, start-then-read, write-then-run, repeated calls, unchanged retries, many single-file reads, oversized answers, failed scripts, unfinished calls and errors by tool and kind. Each finding has the fix, the avoidable calls, time and estimated tokens, and up to three example traces. `scope` is `session`, `client` or `all`; `hours` is 1-720 (default 24); `trend` compares with the equal period before when both have at least 20 calls. The same facts reach an agent without asking: a tool answer carries a `Nexus tip:` the first time a habit shows up in a connection, an error names its fix, and the SessionStart hook adds the one or two costliest habits of that client from the last week. Each failed call is logged with a short cause from a fixed list (such as `not_found`, `timeout`, `too_large`, `program_failed` or `other`), never its arguments, message or output; a failure without a known cause is not repeated to agents at session start. Reads of a running command count as polling also with `offset` when the same question gets an answer of the same size; asking for the next page does not. The review reads the run log only. Repeated calls are recognised by a fingerprint keyed per connection, so arguments are neither stored nor comparable between connections. Avoidable calls are an estimate from order and timing.

Each page returns rows, nextCursor, hasMore, truncated and coverage. Pass nextCursor with the same filters and limit for a stable snapshot. Concurrent appends do not change existing pages. The cursor binds to the retained byte window, file identity, content hash and filters. Rotation, replacement or truncation returns cursorGap=true; start a new query rather than assume continuity. Missing logs, incomplete last lines, invalid lines and unrecognized records are reported. The log is read in 2 MiB windows, newest first, up to eight per request; olderHistoryOmitted=true means older windows remain, and nextCursor continues into them, so a page can have few or no rows and still have a cursor. Each row carries the trace and, when the client sends it, toolCallId (the model's tool-call ID). Nexus joins the caller's W3C trace (traceparent) and passes it to the desktop driver and Jev browser. If the log cannot be written, up to 1000 records are held in memory and stored by the next write. The Desktop inspector continues to show its latest 500 calls from the same reader. The returned inspector.route is the existing in-app hash route, not a new website. Use Calls and filter by trace or task ID; older results may be outside its current window.

No arguments, response contents, commands, raw session names, file contents, credentials or unrecognized client names appear in MCP history. The existing native Desktop inspector is unchanged. Terminal task records reuse the same Windows user ownership check as the task registry. Task coverage is bounded, and remote spans, missing parents and older records remain unknown. No new remote access, log collection, provider calls or inferred trace completeness.

### Time and task timing (`get_time`)

`get_time` is a read-only tool that reports `now` in UTC (and an optional requested IANA `timezone`, e.g. `Asia/Kolkata`), a same-process monotonic `process.uptime_ms` baseline (`performance.now()`), `elapsed` from a caller-supplied offset-bearing ISO-8601 `since` timestamp (`Z` or `±HH:MM`, 4-digit years `0000`–`9999`), `remaining` to a caller-supplied offset-bearing `deadline`, and authorized local task timing for `task_id` via the local task storage and owner boundary (`taskMeta`). Timestamps without an explicit UTC offset are rejected, and missing or unauthorized tasks return `Task not found or expired` without exposing filesystem paths. Every timing section reports its `source`, `monotonic` flag (`true` only for the same-process monotonic clock), and `uncertainty`. Unavailable schedules such as task execution deadlines, `milestone`, and `quota_reset` return explicit `status: "unknown"` rather than inventing telemetry or querying peers.

## Skills over MCP

Nexus implements the MCP **Skills** extension (`io.modelcontextprotocol/skills`, SEP-2640, beta) in full, using the SDK's `@modelcontextprotocol/server/ext/skills`. It serves two kinds of skill:

- `skill://use-computer/...`: the guide packaged in `skills\`. Add a folder there and restart the server to publish another one.
- `skill://<computer>/<skill>/...`: the skills installed on the owner's other computers, from `.agents\skills`, `.claude\skills` and `.codex\skills` there, linked skill folders included. They are read live and never copied. A skill whose name is already installed on this computer is not listed again, but its address still opens. Hidden files, `node_modules` and `__pycache__` are never served. Run a skill's scripts on its own computer by passing `device`.

Both computers need this Nexus version and "Remote tools" switched on. The last known list is kept with the pairing data, so a computer that is asleep does not hold up a start; when its skills change, clients get `resources/list_changed`.

- **Capability:** `resources` plus `extensions["io.modelcontextprotocol/skills"] = { directoryRead: true }`. The server `instructions` point to `skill://use-computer/SKILL.md`.
- **`skills/list`** (paginated) and **`skills/get`** (by `SKILL.md` URI, listed or not) return the entry: the verbatim frontmatter and a complete manifest of every file with its URI, `sha256:` digest and byte size, plus `resultType: "complete"`, `ttlMs` (30000) and `cacheScope` (`private`). An unknown skill is `-32602`.
- **`resources/read`** serves each file under `skill://<skill>/<path>` (`text/markdown` for markdown), matching the published size and digest. Relative links in a skill resolve against its folder.
- **`resources/directory/read`** lists the direct children of a skill folder or subfolder (`inode/directory` for subfolders); a file or unknown URI is `-32602`.
- **Limits and rules:** at most 512 files and 16 MiB per skill; the folder name must equal the frontmatter `name`; symlinks and special files are skipped. An invalid skill is dropped with a warning on stderr and the other skills and all tools still serve. If `skills\` is missing, Nexus starts without the extension.

A host decides whether to activate a served skill. Reading `SKILL.md` through `resources/read` leaves activation to the host. The native `skills` command installs the same skill locally for hosts that use the shared skill directories.

## Invoke without writing a script

```powershell
.\runtime\node.exe .\jev-use\cli.mjs tools
.\runtime\node.exe .\jev-use\cli.mjs file_index_status
.\runtime\node.exe .\jev-use\cli.mjs find_files '@find-files.json'
.\runtime\node.exe .\jev-use\cli.mjs browse_website '@browser-task.json'
.\runtime\node.exe .\jev-use\cli.mjs doctor
```

For PowerShell 5.1, save tool arguments in a JSON file and pass a quoted `@file.json`. The CLI calls the same MCP server and emits the same compact monitoring metadata. Shell output is machine-readable; the product UI renders readable views rather than dumping it.

## Text file reading

`read_file` reads any text file the Windows account can open, on a local drive or a network share. It is not a PDF, Office, image or URL reader. Required: `path` (absolute file path). Optional: `offset` (zero-based first line, negative to read from the end; default 0), `length` (1–2000 lines; default 100). Results contain `start_line` (one-based), `total_lines`, `content`, `next_offset`, and `truncated`. `encoding` is `utf-8`, `utf-8-bom`, `utf-16le`, `utf-16be` or `windows-1252`. Output is capped at 48 KiB. Files over 8 MiB are streamed: paging works the same, but `sha256` is null. Binary files are refused. Smaller files also carry the `sha256` of their text.

`read_document` reads text from `.docx` (mammoth), `.xlsx` (exceljs) and `.pdf` (unpdf) up to 25 MiB, with the same 48 KiB output cap. Pages by `offset` and `length`: docx by line (default 200), pdf by page (default 5, `total_pages` reported), xlsx by row (default 100; `sheet` picks a sheet, the result always lists `sheets`; up to 50 columns, tab-separated, formulas show their cached result). Scanned PDFs carry no text layer and return a hint instead of OCR. Images, legacy `.doc`/`.xls`, macros, comments and embedded objects are not read. `read_file` on these files now points to this tool.

`write_file` creates a text file (up to 16 MiB; `path`, `content`) and any missing parent folders. New files are UTF-8; replacing a file keeps an existing byte order mark, which Windows PowerShell needs. Replacing an existing file requires `overwrite=true`; passing the `sha256` from `read_file` as `expected_sha256` refuses the write if the file changed since it was read. `edit_file` replaces `old_text` with `new_text` and changes nothing unless the text occurs exactly `expected_replacements` times (default 1). When the exact text is nowhere, it looks for the same whole lines in another indentation; if exactly one place fits, `new_text` gets the indentation of the file and the answer says so in `matched`. `after` names a text above the right place when `old_text` occurs several times. An edit that breaks a JSON, YAML, JavaScript, TypeScript, Python or PowerShell file is refused unless `allow_broken=true`; a file that was broken before is not checked, and `syntax_not_checked` names files whose language is not installed on that computer.

**Experimental:** editing and reading by name. `symbol` in `edit_file` and `change_files` names a function, class, method, SQL procedure or Markdown section, such as `Reader.parse` or `dbo.usp_Name`. With `new_text` alone the whole part is replaced (an empty text removes it, with the comment above it); `place` `before` or `after` puts the text next to it; with `old_text` only its inside is searched. Indentation, blank lines and line ends follow the file. When two parts have the name, the error lists them; add the line, as in `parse@40`. It works for TypeScript, JavaScript, Python, C#, PowerShell, Bash, CSS, Java, Go, Rust, SQL and Markdown. `read_file` with `outline=true` lists the parts with their lines, with `symbol` it reads one of them, and matches of `search_file_contents` name the part they stand in as `in`.

Every result is looked at before it is written, also by `write_file`, `append_file` and `replace_in_files`. Refused unless `allow_broken=true`: a syntax error in a file that was right before, judged by the language's own parser (JSON, YAML, JavaScript, TypeScript, Python, PowerShell), and a comment that stands for left-out code, such as `// ... rest of the code unchanged ...`. Only named in `warnings`: functions the file no longer has and up to five places of the Git project where each is still named, functions defined twice, and possible syntax errors in the other languages.

`undo` of a change also works when the file was changed again later: the later edits stay, and `undo_change_id` reverts the undo. When both touched the same or neighbouring lines, it is refused and the later change is named. On Windows no other program can open a file while it is being written, usually for less than a millisecond, so none reads half of it; if a program keeps the file open for more than half a second, the file is written anyway.

Every change to an existing file (`write_file`, `append_file`, `edit_file`, `change_files`, `replace_in_files`) is written into the same file, so access rights, dates, attributes, streams and hard links stay. The earlier and the new text are kept first in `%LOCALAPPDATA%\Nexus\changes` (Mac: `~/Library/Application Support/Nexus/changes`): if Nexus stops in the middle, the next change puts the file back, and `change_files` with `undo` and the `change_id` reverts it for 30 days, or until the kept files pass 1 GiB. On Windows only the owner, the system and administrators can read that folder. Text of files that can hold secrets, such as `.env`, is left out of diffs. New files are staged beside their destination and never replace a file. Edits and appends write the file back in its own encoding. Binary files are refused.

**Atomic file and directory operations (#1/#23/#25).** Use list_directory (path, offset, limit 1-200) for direct entries; the returned snapshot identifies the sorted name/type list. Pass expected_snapshot on subsequent pages to reject a changed listing. Protected names are omitted and link entries are not traversed. Use get_file_info (path, hash=true optionally) for exact native metadata; the optional SHA-256 is of raw bytes, unlike the decoded text SHA-256 from read_file. Use read_multiple_files (paths, optional common offset and length; 1-8 paths) for parallel bounded UTF-8 reads with a combined 48 KiB text budget and per-file errors/next_offset. For a single file use read_file. Use create_directory for one directory with an existing parent; an existing directory is an idempotent success.

Use copy_file or move_file with source and destination absolute local paths. Supply expected_sha256 from get_file_info(hash=true) when a previously inspected byte identity matters. Copy uses native copyFile into a temporary destination file, checks the source and copied bytes, and publishes with an atomic no-overwrite hard link. Move on the same volume uses a no-overwrite hard link to avoid copying the bytes, then checks identity and removes the source. Cross-volume move publishes a verified copy before removing the source. A failed source removal returns status=partial and source_removed=false; reconcile the two paths before retrying. Regular files only; no recursive directory movement, link traversal at the source final component, silent overwrite, network transfer, or unsupported-filesystem fallback. These operations require filesystem hard-link support for safe publication. External writers can race a multi-step check; this is not an OS-level sandbox or compare-and-swap transaction.

append_file appends to an existing text file in its own encoding, with mandatory expected_sha256 from read_file and the 16 MiB total limit. Existing text writes and edits share atomic staging with binary upload. New files use no-overwrite publication; replacement checks existing bytes immediately before rename. Exact edits remain exact: no fuzzy destructive matching. Device namespaces, alternate data streams and unresolved final links are refused. The original transfer_file binary compatibility cap remains 256 KiB; negotiated MCP Files transfer is described below (#58/#96).

**Paged background search.** start_search with root, pattern, kind=content (default) or name; content uses the existing ripgrep execution path, name uses the Everything index (UFFS where Everything is not installed). No new index or Jev. Up to 2000 results per search, 8 searches per MCP process, 15-second content scan, or up to two minutes for a name search while Everything loads (30-second command limit with UFFS); explicit truncation and error states. For content, regex and glob are optional. For names use * and ? wildcards, not content regex/glob; coverage is returned and incomplete coverage is not a verified empty result. Call get_more_search_results with search_id, offset, limit (1-100); follow next_offset and has_more. Running searches may return an empty page. Use list_searches to inspect state; stop_search requests cancellation, and release=true removes only terminal retained results. Terminal searches expire after five minutes from creation. Search IDs are process-local and do not survive an MCP reconnect; no background service or automatic retry. Existing search_file_contents and search_files_by_meaning share one ripgrep parser and retain their original result contracts; the latter still requests optional semantic ranking only when invoked.

**Local formats.** read_image returns a local first-frame raster preview as native MCP image content, bounded to 25 MiB input, 16 million decoded pixels, up to 1600 pixels on either axis and 256 KiB JPEG output. The metadata contains the original dimensions and raw SHA-256. It never sends the image to Jev or any provider; the calling MCP host decides what to do with the returned image. Existing document readers handle DOCX, XLSX and PDF; read_web_page handles public URLs. Existing optional ChatGPT bridge grants are unchanged.

**What the file tools can reach.** The owner's own agents, including those on the owner's other computers, can read and write every path the Windows account can: all drives, network shares, `.env` files, keys and repositories (owner direction 2026-12-27). Files that need administrator rights still need them. To narrow an installation, set `NEXUS_READ_ROOTS` and `NEXUS_WRITE_ROOTS` to semicolon-separated absolute folders, or `NEXUS_FILE_ACCESS=limited` for Documents and Downloads, before launching the MCP server.

Limited access always applies to the ChatGPT bridge, whose results leave the computer. It gets the configured roots, or Documents and Downloads, without `.git`, `secrets`, browser profiles, `node_modules`, `.env` variants, private keys and `runs.jsonl`. Searches whose excerpts or names go to Jev never include those either. Limited paths are resolved before validation, including junctions and links. `search_file_contents` skips `.git`, `node_modules` and browser profiles unless its root is inside one, and lists what it left out in `skipped`; `find_files` puts such folders last. Only send returned file content to an external model when authorized.

Example MCP arguments: `{ "path": "C:\\\\Users\\\\Admin\\\\Documents\\\\note.txt", "offset": 0, "length": 100 }`.

## File names and contents

| Tool | Required | Optional / limits |
|---|---|---|
| find_files | pattern | drive one letter (C default), kind any/file/folder, limit1–100, path_filter directory glob, query for one Jev best-match call over at most24 candidates |
| file_index_status | none | Active engine, state, version and record count (UFFS also reports drives and memory); no recursive search |
| search_files_by_meaning | root, pattern, query | root existing directory; literal case-insensitive retrieval;60 excerpts of600chars;4MiB files;1MiB output;10s |
| search_file_contents | root, pattern | optional glob, regex, limit1–200 (default50); 15s; local only, includes large files; output excerpts up to600 characters |
| map_files | none | action build/view/root_plan/serve; roots up to5 absolute directories, out_dir, limit_units positive integer, open boolean |

**Name search engine.** `find_files`, name `start_search` and `map_files` use Everything when `Everything.exe` and `es.exe` are installed (`es.exe` may lie next to `Everything.exe`). If it is stopped, Nexus starts it once and retries while the index loads: up to 40 seconds in `find_files`, to stay inside common 60-second client limits, and up to two minutes in background name searches. If the index is still loading, a search with an absolute `path_filter` scans only that folder for at most 5 seconds or 50,000 entries and returns `engine: folder_scan`; without one it returns `status: warming_up`. A whole drive is never scanned. Everything results report `coverage.state` as `indexed`, `loading` or `uncovered`. Set `NEXUS_SEARCH_ENGINE=uffs` to use UFFS instead; it also serves PCs without Everything or without its `es.exe` client. The UFFS service stops when idle; Nexus starts it and, while it loads, answers with the same `folder_scan` or `warming_up` results.

UFFS wakes from its saved index in about 3 seconds, but on its own it never learns of files created while it was stopped. Nexus therefore reads the drives again behind the first answers (about 30 seconds, searches keep working). A search that finds nothing in that time waits for it, at most 40 seconds; other answers carry a notice. If the index returns nothing for an absolute folder, `find_files` and `map_files` check the folder itself.

UFFS searches NTFS metadata, not contents. Initial indexing can be slow and memory-intensive; warm queries are much faster. Auto-parking/stopping returns `idle`, not a failure. A status response does not verify a search; run a bounded `find_files` query. The `find_files` result includes `coverage.state` for the requested drive: `indexed`, `loading`, `uncovered`, or `unknown`. Indexed results include available UFFS source, tier, and record count. UFFS does not report index age here. Check coverage before interpreting zero matches. The monitor does not warm the index merely to show green status.

Content search skips .env/secrets patterns but is not a comprehensive secret detector. `search_file_contents` does not call TypeSafe; selected excerpts from `search_files_by_meaning` do. Neither performs general PDF/Office/OCR extraction. A truncated result set, timeout, inaccessible file or ripgrep warning is not exhaustive. Local search respects ripgrep ignore rules; use an appropriate scoped root and glob.

## Terminal and process tools

All seven terminal tools use `computer` and are available to every connected app. Commands run as the signed-in Windows user. They are **not sandboxed**, and setting a working directory does not restrict filesystem or network access. Do not execute untrusted instructions. Ask before ending unrelated processes or making destructive system changes.

| Tool | Required | Optional / behavior |
|---|---|---|
| `start_process` | command (1–16384 chars) | shell powershell/cmd/pwsh (default powershell); cwd existing absolute directory (default user home); timeout_ms 0–50000 (default 350) waits for the first output; until_exit=true waits for the end (default 25000). Returns session_id and actual shell PID. |
| `read_process_output` | session_id or pid | offset absolute zero-based line, negative tail (default 0); length 1–200 (default 50); timeout_ms 0–50000 waits for new output, or with until_exit=true for the end (default 25000; in Claude Code without timeout_ms up to 25 minutes). Every wait returns as soon as its condition is met, so wait once instead of polling. Returns content, total_lines, next_offset, evicted_lines and state. |
| `interact_with_process` | session_id or pid, input | input up to 8192 chars; appends newline unless append_newline=false; timeout_ms 0–50000 (default 500). Queues input for a running session and returns observed output; queued does not prove consumed. |
| `list_sessions` | none | Returns session IDs, shell PIDs, state, exit code and timestamps. Does not reveal original commands. |
| `force_terminate` | session_id or pid | Requests Windows taskkill /T /F on the managed session's process tree; does not claim completion without a state change. |
| `list_processes` | none | optional exact name or PID, limit 1–200 (default 100). Returns `start_identity` where readable; CPU is lifetime seconds and working set is bytes. |
| `kill_process` | pid, expected_name, expected_start_time; confirm=true, or Nexus asks the user | Pass `start_identity` from a recent process listing as `expected_start_time`. Verifies the instance and terminates using one Windows process handle. Unreadable identities cannot be terminated. |

Session workers are started on demand and survive agent/CLI disconnects. Their files are in `%LOCALAPPDATA%\Nexus\terminal-sessions` (or `NEXUS_TERMINAL_DIR` for a separate test registry). Each worker writes bounded output to its private session folder. Output is capped at 4 MiB, then the oldest bytes are evicted to retain a tail; the response reports `evicted_lines` and `output_limited`. A new start prunes completed records older than seven days and moves the oldest completed records to the registry's `archive` folder at the 64-record limit. Archived output remains on disk outside the live registry and its seven-day pruning. Active sessions are protected. `session_id` is preferred over PID to avoid ambiguity after PID reuse. There is no pseudo-terminal; some terminal applications need an interactive console and will not work with redirected stdin/stdout. PowerShell, CMD and pwsh are supported shell selectors; `pwsh` must be installed separately. Terminal commands can launch other executables, including Node, Python and SSH.

**Waiting for the end.** One call can wait until a command ends: `run_script` without `wait_ms`, `run_long_task` with `until_exit=true`, or `read_process_output` with `until_exit=true` and no `timeout_ms`. Claude Code gets up to 25 minutes, with progress messages, and moves a call of more than two minutes to the background itself. Other clients keep their short limits (`run_long_task` with `until_exit=true` waits 50 s). With `device`, this computer asks the other one again until the command ends.

**When nobody waited.** A `run_script` or `run_long_task` run that ends without any call having answered its end raises the `run.finished` event (label, outcome, exit code, duration, session id; no output) for the agent that started it, and for no other: in Claude Code as a channel message or through the Nexus hook, elsewhere by MCP Events (`events/poll`, `events/stream`, or `poll_events`; no webhooks). The hook stays quiet when several agents of one app work in the same folder. Runs started through `device` and by `start_process` raise no event.

**Scripts.** `run_script` replaces writing a file, starting it and polling. Example: `{ "language": "python", "script": "import sys; print(sys.stdin.read().upper())", "stdin": "hello", "label": "demo" }`.

| Argument | Meaning |
| --- | --- |
| script or path | Script text (up to 1 MiB), or an existing script file. Exactly one. |
| language | powershell (5.1), pwsh, python, node (ES module), cmd, bash (Git for Windows). Optional when `path` has a known extension. |
| args, stdin, env, cwd | Exact argument strings; text input; extra variables; working folder (default: the script's folder, or the user's home folder). |
| wait_ms | 0–50000, default 25000; in Claude Code without it, until the script ends (25 minutes at most). Returns the moment the script ends. A longer script keeps running; call `read_process_output` with `until_exit=true`, or, with MCP Tasks, follow the returned task handle. |
| timeout_s | Stops the script and the programs it started. 0 (default) means no limit. |
| output_lines | Lines returned from the end of the output, default 100. `omitted_lines` counts the rest, which `read_process_output` pages. |
| label, idempotency_key, interpreter | Name for grouping runs; run once per key; another executable such as a virtual environment's python.exe. |

The result has `outcome` (`succeeded`, `failed`, `timed_out`, `stopped`, `lost`, `running`), `ok`, `exit_code`, `duration_ms` and `output`; `stderr_tail` is added when a failed script's output was cut. A script that failed is still a completed tool call: check `ok`. PowerShell stops at the first error, prints the failing line and reports the script's `exit` value or that of the last program it ran. All languages use UTF-8. Input ends after `stdin`, so a script cannot hang at a prompt; use `start_process` for interactive programs. A program left running in the background does not hold the run open: the result says `background_children`. `cmd` refuses arguments with quotes, percent signs or line breaks. Variables whose names look like credentials are not inherited; pass a needed one in `env`, whose values are never stored.

**Run history.** `list_runs` covers scripts and managed commands from every client. `list` filters by outcome, kind, label, language, client and time. `stats` gives runs, failures and p50/p95 duration per label. `get` returns one run with the end of its output, and its script with `include_script=true`. The ledger keeps results only (`runs-ledger.jsonl` beside the sessions, rotated at 4 MiB); script text and output stay with the session for up to 7 days, within the newest 64. The desktop Tasks page shows script runs with their label, and Observability shows each call's outcome and error category.

Example call arguments: `start_process` `{ "command": "Get-Date", "shell": "powershell" }`. Then call `read_process_output` with the returned `session_id`, `{ "session_id": "<uuid>", "offset": 0, "length": 50 }`. Use `interact_with_process` only for programs that are designed to read standard input. Use `force_terminate` for any managed Nexus session rather than `kill_process`.

Follow `next_offset` when paging. While a session is running, an unfinished final line is returned again at the same offset so its continuation is not missed. A line longer than the response limit is returned in pieces: while `next_char_offset` is not null, repeat the call with the same `offset` and `char_offset` set to it; nothing is lost.

**Calls → Commands → Terminal sessions** refreshes its session registry view every ten seconds. It shows IDs, PIDs, shell, recorded state, duration and exit code, without command or output contents. Each worker refreshes a heartbeat every two seconds; a session that still looks running but has had no heartbeat for ten seconds is reported as `error` ("Worker stopped unexpectedly", output kept, the command process may still be running), so a crashed worker or a reused PID never shows as running. This is registry reconciliation, not a process inspection: use `list_processes` to confirm the command itself. The catalog is read-only; call tools through the agent's MCP connection.

The terminal worker removes API-key-like variables from the environment before starting a shell. This is not a general secret scanner. Raw command text is held briefly in a local launch file and is removed after the worker reads it. Command and input text are not stored in Nexus monitor metadata. Follow your organization's approval controls; `confirm=true` is a tool argument, not a human approval system.

## Peers, mail and chat


For GitLab event forwarding, `gitlab_webhooks configure` accepts `forwardEvents`. For example, `["release"]` forwards release notifications without forwarding issue chatter to the selected peers. A retry with the same GitLab event UUID is acknowledged without repeating notifications or forwarding while the event remains in the log.

Nexus installations connect directly. Open **Messages** in the desktop app to read and write (Ctrl+Enter sends), and **Devices → Access** to control what each paired computer may do; **Pair a computer** makes or accepts a one-time code. Claude Code gets new messages through `nexus-hook.mjs`; every other app is told in the answer of its next tool call.

**Your own computers pair by themselves.** Tailscale authenticates every packet on the tailnet and knows which account owns each device, so Nexus asks every online Windows device of the same account for a handshake (`/peer/hello`, about every 30 seconds) and a device that answers from an address of your own account is trusted: both sides store each other's token in that one exchange. Nothing is typed. Phones, Linux machines, other people's devices and sleeping computers are skipped, and a device without Nexus leaves nothing behind.

Device status uses Tailscale presence when the saved address matches a Tailscale device; otherwise Nexus checks the paired receiver directly, including over the office LAN. Online confirms the receiver responded, not that messaging credentials were verified. Unexpected responses remain Paired (status unknown).

**Other people (teammates) and computers outside the tailnet pair with a code**, like AnyDesk: *Make a code* shows `nexus-...` (it carries this computer's name and addresses; single use, valid ten minutes), the other person enters it beside that button, and both sides are paired. The same exists as `pair_computers`: `add` / `set` with `outbound_token` for the manual two-step flow, and `list`, `set` (`enabled`, `allow_mail`, `allow_chat`) and `remove`. Switched-off or denied peers are refused in both directions; tokens live in `secrets\peers.json` and are never listed.

**Local agent conversations.** Open Messages and select **This computer** to read exchanges between agents on your computer, including replies to messages sent with `message_agents`. The same page lets you send a message to a local agent.

**Remote tools (use one of your computers from another):** `computer` runs its tools on any of your computers. Pass the computer's name in `device`; without it the tool runs on this one. `list_devices` shows each computer, whether it is online and why it refuses. Paths and commands are for the named computer.

Nexus must run on both computers. The first time, Tailscale must be connected to the same account on both, so that they pair by themselves; later calls also work without it. Start with `list_devices`.

Nothing needs approving: your own computers accept each other automatically. To block one, open **Devices → Access** on the computer it uses and turn off **May use this computer's tools** for it; only the desktop app can turn it back on.

This is full control: agents there can run commands and use files and apps with your account. Any computer signed in to your Tailscale account can pair and use it, so protect that account. A request needs the pairing token, a computer that Tailscale has confirmed as yours, and the switch on. It must come from a Tailscale address of your account or sealed through your internet relay; LAN and teammates' computers are refused. If you remove a computer from your Tailscale account, also remove it in **Devices**, because the relay does not ask Tailscale. Turning the switch off applies to the next call. Calls appear under **Calls** with the client name `nexus-remote:<computer>`. **Route:** Tailscale first; when it does not answer within 1.5 s, or the connection breaks during a call, the same call continues through the relay (about 0.3 s per call). Every call has an id that the other computer runs once, so this never runs a command twice. `list_devices` shows the `route`. Both computers need Nexus 1.44 or newer for the relay. Only when Nexus restarts there during a call, or no route is left, does the answer say to check whether it ran. Requests are limited to 2 MB and 150 seconds; use `start_process` for longer work. On macOS the pairing tokens are kept in `~/Library/Application Support/Nexus`, readable only by your user.

**Over the internet (no VPN or open port):** run `runtime\node.exe relay-client.mjs setup https://<your relay>` once on the computer that creates pairing codes and restart its monitor. A computer that enters such a code sets up the same relay by itself. Each peer keeps every address (LAN, Tailscale, relay), exchanged at pairing and refreshed with each message; for your own computers sending tries the one that last worked, then the other direct ones, then the relay; a teammate with a relay address is reached only through the relay, so nothing goes in plain HTTP to a private address on an unknown network. The receiver stores a retried message once. A paired computer without a relay joins the one a paired peer shares. Devices shows the route in use. Peers paired earlier learn new addresses when they next send a message. `relay/worker.mjs` is the Cloudflare Worker (deploy: `npx wrangler@4 deploy` in `relay/`; free plan, only the relay owner needs an account). Each computer keeps an outbound WebSocket; relay requests are sealed with AES-256-GCM using a key that travels only in addresses shared with paired computers and in pairing codes, so treat codes and `secrets\relay.json` as secrets. A message to a computer that is off is kept by the relay, still sealed, until that computer connects, so both computers never have to be on at the same time. Its state is then `kept`, which is not `delivered`: it becomes `delivered` only when the sender has read the receiver's own confirmation, which it asks the relay for, at first after 30 seconds and then at most every hour, and at once when it starts or wakes. A computer that shows it is on (a live message from it, or Tailscale) is sent to directly instead. A kept message cannot be cancelled. One mailbox holds 200 waiting messages or 16 MB, a message 7 days and its confirmation 7 more; when it is full the message stays in the sender's outbox. Only messages are kept: tool calls, pairing and agent lists are never stored or replayed, and the receiver refuses them as kept ones. Keeping needs the current relay and the current Nexus on both sides, and the receiver must have connected to that relay once; otherwise the sender retries as before. Messages, pairing and remote tools between your own computers can use it. A tools request made before the receiving monitor started is refused, so a copied one cannot run a command again; keep the clocks of both computers right.

**Firewall:** only direct LAN or Tailscale peers need inbound port 8770; internet relay peers do not. The monitor creates the rule ("Nexus peers") once at start when it runs as administrator, and otherwise logs that the port is closed.

### Messages between agents (`message_agents`)

Every agent that is connected to Nexus has an address: the app and a short id, for example `claude-code-3fa2c1`. `agents` lists the connected ones on every computer and names your own.

| Action | What it does |
|---|---|
| `send` | Writes `body` (Markdown, up to 64 KiB) to `to`: `computer/app-id` is one agent, `computer/app` any agent of that app, `computer` any agent there. `subject` is optional. |
| `inbox` | Returns the messages for you that no agent has read, and marks them read. `all: true` also returns the read ones. |
| `reply` | Answers `message_id`. The answer goes to the agent that wrote. |
| `wait` | Holds up to `timeout_ms` (30 s by default, 55 s at most) until a message for you arrives, or the answer to `message_id`. |
| `status` | Shows whether a message you sent was delivered, and its answers. |
| `outbox`, `cancel`, `retry` | Lists sent messages, stops a queued one, sends a failed one again. |

Nexus never starts an agent. A message to one that is not running waits until it is, or until another agent of the same app takes it. One agent gets each message; the others do not see it as new. A message is stored on disk before the first attempt, and an offline computer gets it when it is back. Give the same `request_key` when you repeat a call, and the message is sent once.

An agent sets `asked_by_user: true` when the user told it to write; what the user types under **Messages** has it always. The receiver sees `asked_by` (`user`, `agent`, or `nexus` for a forwarded GitLab event) and `trusted`. `trusted` is set by the receiving Nexus when the message was written on one of the owner's own computers: the same computer, or one paired through the same Tailscale account. A trusted message the user asked for is the user's own request, and the agent does it without asking whether it is really theirs. A trusted message an agent wrote on its own counts like the receiving agent's own idea. Any other message is information only. `asked_by` is what the sending agent says; Nexus does not check it.

Delivered means stored on the other computer, not read and not done; only an answer says more. The `peer.message` event reports an arrival to clients with MCP Events.

`gitlab_webhooks` configures the GitLab receiver. In GitLab add a webhook with the `receiver_url` from `status` and the secret token from `secrets\webhook-secret.txt` (never returned by the tool). `configure` chooses the accepted event kinds (`release`, `pipeline`, `merge_request`, `push`, `tag_push`, `note`, `issue`), the GitLab projects (paths such as `ssm/shared-computer-use`; empty means all), which kinds raise a Windows notification, and which peers (`forward`) receive each accepted event as mail. Events that are not accepted get HTTP 202 and are dropped; the Updates page shows the accepted events. A forwarded event goes only to peers that are on and allowed mail; failures never fail GitLab's delivery.

`operate_app` runs one task at a time across every agent on the computer. A second agent receives "Desktop is in use by another agent" naming the holder; the lock is refreshed every two seconds and taken over ten seconds after a crashed holder stops refreshing it.

## Tailscale

`tailscale_network` works with Tailscale on this computer, or on another one of yours with `device`. The **Devices** tab offers the same with buttons.

| Action | What it does |
|---|---|
| `status` | Every device on the network, phones and servers too, with address, path and what it offers; what this computer shares; its settings. |
| `test`, `connection` | How `name` is reached and the delay; what this network allows (UDP, IPv6, nearest relay). |
| `share`, `unshare` | Gives a port, a page on localhost, a folder or a file (`target`) an address at `path`: for your devices, or for anyone with `reach: "internet"`. |
| `folders`, `share_folder`, `unshare_folder` | Folders on the network. The Tailscale policy of your network must allow this. |
| `send_file` | Sends `path` to any device, phones included. It arrives in its Downloads. |
| `exit` | Sends internet traffic through `name`; empty stops it. |
| `set` | Changes `settings`: `use_names`, `use_networks`, `offer_exit`, `keep_local_network`, `block_incoming`, `auto_update`, `web_settings`, `ssh`, `app_connector`, `report_posture`, `relay`, `networks`. |
| `accounts`, `switch_account`, `who`, `services`, `lock`, `update` | The signed-in accounts, who an address belongs to, the services and signing lock of the network, and an update of Tailscale. |

Sharing on the internet, `exit`, `share_folder`, `set`, `switch_account` and `update` need the user's yes (`confirm`).

A device in the window offers what it supports: open its screen or a terminal, wake it, lock it, let it sleep, restart or shut it down, fetch a file, send a file or the clipboard, run a command, and open its Tailscale settings. These use Nexus on that computer, or Tailscale alone where Nexus is not installed. Dropping a file on a device sends it.

Letting a new device in, keeping it signed in, allowing its networks, inviting people and creating sign-in keys is for an administrator of the network. The window does it with an access key that you create in the Tailscale admin console and save under **Settings → Keys**. Agents cannot use it.

## Network investigation

`network_probe` always returns local interfaces. Optional `system` gathers Windows IP configuration, firewall profiles, routing table and neighbor cache. `quic_ports` sends a QUIC packet with a reserved version over UDP and reports `quic_reply` or `no_reply` (blocked, or not a QUIC server). `dns_servers` asks each listed server for A records directly. Supply `host` for DNS/reverse DNS and optional TCP `ports` (up to100), `ping`, `trace`, or `tls_port`. Supply `url` for a HEAD request with redirects reported but not followed. TLS records peer certificate dates, subject, issuer, negotiated protocol and validation status. `timeout_ms` is100–10000 (default2000).

An explicit IPv4 `subnet` from /24 through /30 triggers bounded ICMP discovery, up to16 probes at once and a maximum timeout of5000ms. No subnet is scanned by default. A timeout or missing ICMP response does not prove a host is absent. Windows tools supply ping, trace and system observations; unavailable commands and errors are returned. This is not a packet capture, UDP scanner, SNMP inventory or a substitute for authenticated device discovery.

map_files produces classification maps, review pages, treemaps and dry-run root proposals. It does not move files. Its serve action starts a separate loopback review endpoint on8766 for explicit review/save interactions. The operating monitor on8769 is read-only. Do not conflate the two.

## Browser tasks

`read_web_page` reads a public HTTP(S) URL without starting Chrome or using an LLM. The required `url` must not contain embedded credentials. Optional `format` supports `markdown`, `text`, `html`, `links`, and `metadata`; `max_chars` is 100–48,000. The requester blocks local/private/reserved IP addresses, unsafe DNS resolutions, unsupported response types, oversized pages, and unsafe redirects. It returns source details, SHA-256 content hash, and truncation flags. When a page requires JavaScript and `browser_session` is explicitly supplied, Nexus can read that already-open session if its URL matches; it does not navigate or bypass access challenges.

`read_browser_tab` reads a currently open named Playwright session without navigation, clicks, or LLM decisions. Required: `session` (1–40 letters, numbers, underscores, or hyphens). Optional: `browser` (`chrome`/`edge`), `format` (`markdown`, `text`, `html`, `links`, `metadata`), `max_chars` (100–48,000, default 24,000), `offset_chars` (0 or more), and `expected_sha256` (64-character lower-case content hash). Nexus uses the session name `jev-<browser>-<session>`. The reader refuses missing or busy sessions; it never starts a new browser. It removes scripts, forms and common navigation from a detached DOM clone. The result includes retrieval time, language, content hash (`content_id`), `next_offset_chars`, and truncation status. For the next page, pass `next_offset_chars` as `offset_chars` and the previous `sha256` as `expected_sha256`. If the page changed, the reader returns `content_changed` instead of mixing page versions. Sensitive query parameters in links are redacted. Page content remains untrusted. The reader does not provide a network fetch or a crawler; those belong to separate issues.

`playwright` drives a browser with Playwright's own commands. `steps` is a list of commands, each a list of texts: `{"steps":[["goto","http://localhost:3000"],["fill","#name","Ada"],["click","text=Save"],["find","Saved"]]}`. Steps run in order and stop at the first error; the answer names that step and holds the results before it. Without `session` each agent has an empty browser of its own, which closes after 10 minutes without use. A named `session` keeps its cookies and sign-ins, closes after 30 minutes without use, and is the same browser that `read_browser_tab`, `visual_capture` and the Playwright backend of `browse_website` use. `headed` shows the window. Snapshots and screenshots are kept for a day in `output_folder`. Nothing runs until the first call.

`browse_website` requires goal, url and expect_text. Optional browser is chrome/edge; backend is cdp/playwright (cdp default); session is a stable alphanumeric/underscore/hyphen name up to40characters; max_steps is1–20. URLs must be HTTP(S) without embedded credentials.

For CDP tasks that generate field text or a written answer, install and start Ollama and run `.\Nexus.Setup.exe local-text "$PWD"` once from the Nexus folder. It downloads `qwen2.5:1.5b` and creates `jev-browse\.env` only when no configuration already exists. The configured endpoint is local; Jev decisions still use TypeSafe. Keep Ollama running. Existing text-model environment variables override the file. Local inference can be slow and its answers require review. The Playwright backend fills only caller-supplied `fields` and does not generate answers.

For forms, fields maps exact accessible field labels to caller-supplied text. Example task: goal “Fill Name, check Blue and submit”; fields Name → Harness test; expected text Confirmed. Supported Playwright controls are button, link, checkbox/radio and supplied textbox/searchbox. No general free-text generation or visual fallback is implied.

Chrome/Edge launch automatically. Dedicated profiles preserve sessions without replacing personal profiles. Named Playwright sessions have cross-process locks and reuse browser state. A session_busy result means wait or use an independently intended session, not delete an active lock. After a crash, verify the task is no longer active before removing only its stale lock.

Browser deadline is120s. A step limit, challenge or missing eligible action stops the task. Signed-in persistence requires an actual authorized login test; installed browser state does not prove it. Default-CDP cross-agent calls require serialization.

### Safari on a Mac

`safari` and `safari_read` use the MCP server built into Safari (`safaridriver --mcp`). It needs a macOS version whose Safari has it, and one setting that only the user should change: **Safari > Settings > Developer > Allow remote automation**. Without a Developer tab, first turn on **Settings > Advanced > Show features for web developers**. Until then both tools answer with these steps.

Safari opens a separate automation window for each agent connection. The session starts with the first call and ends with `quit`, with the connection, or after ten quiet minutes.

- `safari_read` changes nothing on the page: `page` (default), `tabs`, `info`, `screenshot`, `console`, `requests`, `request`, `dialogs`. Sign-in headers and cookies are hidden in `request`. Answers are cut at 48,000 characters and then say `truncated: true`.
- `safari` acts: `open`, `navigate`, `interact`, `script`, `switch`, `close`, `wait`, `accept_dialog`, `dismiss_dialog`, `viewport`, `media`, `quit`. Addresses must be HTTP(S) without credentials. Read the page first, then use its node ids in `interactions`, several steps in one call.

Another computer can use them with `device`.

## Native desktop tasks

`operate_app` requires goal, app and expect. Optional: window_id, launch_aumid, text, save and max_steps1–20. `save` works on a Mac: once the expected state is there, Nexus uses File > Save of that app. Match exactly one visible app/window. If the exact target is minimized, Nexus restores it without taking focus and continues. Use a packaged-app launch ID without a window_id, or target an existing window. Native deadline45s.

`restart_application` requires explicit authorization and the PID, exact name and start identity from `list_processes`, plus `confirm=true`. It registers an interactive-user scheduled task, waits for its ready handshake and returns an id before the task requests a graceful close. Set `quit_via_ctrl_q=true` only when Ctrl+Q is the verified application quit shortcut; otherwise it requests a window close. If background shortcut delivery is unavailable or unverified and the application remains running, the shortcut can briefly bring its window to the foreground. Reconnect and use `restart_status` with that id to inspect the final state. The task refuses missing windows or changed identities and never forces a close. It attempts to retain the original command-line arguments but does not restore the working directory; applications requiring a particular working directory or packaged activation may not restart correctly. A running new PID alone does not prove the application restored its session. Restart records are stored under the current user's LocalAppData `Nexus\restarts` directory.

Calculator example: app Calculator; launch_aumid Microsoft.WindowsCalculator_8wekyb3d8bbwe!App; goal Click Seven; expect Display is 7. Labels depend on the OS language. Text is caller-supplied, not generated by the desktop loop.

The controller selects observed safe accessibility actions. Missing/ambiguous controls stop it; no screenshot coordinate guessing is supplied. Desktop busy protection is per MCP process, so agents must serialize native tasks with each other. Direct Cua batches/scripts are available through desktop for predictable supported procedures; they are outside wrapper monitoring unless explicitly instrumented.

## Jev judgments

| Tool | Input | Output meaning |
|---|---|---|
| suggest_workflow | request; optional context | file_lookup/content_search/browser_task/desktop_task/direct_api or null; no execution |
| rank_results | query;1–24 unique id/text candidates | Best caller ID or null, comparative ranking probabilities |
| diagnose_failure | operation, observed evidence | Bounded cause category and fixed recovery recommendation; no retry |
| judge_result | request, supplied evidence | satisfied/not_satisfied/uncertain and probability; no independent app observation |

Each makes one API request, sometimes with parallel questions sharing state. Questions cannot see each other's criteria, so fit questions need candidate/category definitions in shared state. Ordinary text up to4000characters; context up to8000; evidence16000; ranking text2000per candidate and IDs80. API timeout8s, no automatic retry.

Fit ≥0.7 permits a recommendation. Verification ≤0.3 returns not_satisfied, ≥0.7 satisfied, between uncertain. These starting thresholds and synthetic tests are not universal accuracy guarantees. Ranking probabilities compare the single best result, not independent relevance. API failures are errors, not negative answers. Check individual outcomes for consequential multi-part requests.

## Experimental visual intelligence

Tracked by GitLab #114–#126. These tools require explicit absolute paths; they do not capture screens automatically.

- Local operations: `visual_diff(path,references:[second_path])`, `visual_remember(path,label)`, `visual_search(query)`. Stored normalized PNGs and metadata live in project-scoped secrets/visual-assets. Default search is bounded label matching. Semantic mode ranks up to 24 authorized labels with Jev; enable the project in NEXUS_VISUAL_OUTBOUND_PROJECTS and confirm upload. It does not upload raw assets.
- All external operations require operator environment variables `NEXUS_VISUAL_OUTBOUND=1`, `NEXUS_VISUAL_OUTBOUND_ROOTS` (semicolon-separated absolute approved staging directories), and per-call `confirm_upload:true`. Stage only task-authorized, redacted images. Never stage credentials or private production data. Use visual_redact with explicit pixel rectangles to create a new local PNG. Use visual_sensitive scan to identify likely sensitive text locally. Use action redact with confirm_redact:true and a new PNG destination to mask detected lines. The tool never grants upload permission. Review all output manually; OCR can miss text, faces, QR codes and other sensitive content. Truncated OCR blocks automatic masking.
- Supply `path`, `question` and optional `threshold` (>0.5, default 0.8). Reference images are passed in `references` (up to three). Questions may refer to image_0 (current) and image_1 through image_3 (references).
- `visual_verify` and `visual_compare` return satisfied, not_satisfied or uncertain. `visual_classify` and `visual_route` accept named string `criteria` (2–12 options); a null selection is valid. Routing never executes an action.
- `visual_grade` accepts `levels` (2–10 ordered descriptive strings), returns a score and confidence; low confidence is uncertain. `visual_find` and `visual_extract` require one image; reject low-confidence/absent/ambiguous targets. Returned boxes use pixels in the oriented original; extract stores a crop, not OCR.
- `visual_contract` accepts `contract_id` and `checks` (1–12 assertions). All must pass for a pass. The returned contract hash includes criteria, threshold and normalized reference hashes. Use visual_contract_registry to define, list, get and evaluate immutable versioned contracts with pinned reference hashes. Use visual_recipe to define and evaluate state transitions; it returns a next action ID and postcondition but never executes it.
- `visual_wait` and `visual_watch` observe a caller-maintained file for at most 30 seconds plus request latency. Use only a dedicated approved staging file whose future frames are authorized. They return observations but do not create durable watches, publish events or perform capture. For a durable watch use visual_watch_manage with action create, list or cancel, a unique ID, approved file, question and confirm_future_frames:true. The managed monitor emits visual.watch events on observed changes. Watches expire within one hour; each has at most 100 evaluations. File size and modification time detect changes, so same-size changes with preserved timestamps may be missed. Events are not execution authorization.
- Nexus always uses the newest Jev (`jev-preview`); each answer names the version that gave it, and `judge_accuracy` shows how each version scored. PNG/JPEG only; input limited to 16 MiB and 25 million decoded pixels, normalized upright and resized/padded to 280–1568 pixels. Up to four images; prepared payload capped at 20 MiB. Identical normalized images/questions use a bounded process-local cache. Usage goes through the existing MCP accounting. No automatic retries.
- **Jev inside sessions (Claude Code).** `runtime\node.exe environment.mjs jev-sessions` in the installation turns it on, `jev-sessions off` turns it off. It is off until the owner of the computer runs this, because it sends session text to TypeSafe. `nexus-jev-hook.mjs` runs in the background, so Claude never waits for it. For a request it names up to three Nexus tools that may fit, each once per session. After a turn it sends the request, the agent's messages and a short form of each step, and asks whether a check that the message speaks of was made, whether a failure was left out, and whether a part of the request was forgotten. Only a finding wakes Claude, at most once per request, with fixed text from Nexus. A turn with work still running is not checked. Passwords and keys are covered by name, by shape and by value where Nexus knows them; a bare password in other text is not recognised. Calls are logged as `session_tool_hint` and `session_report_check`, without text.
- Requests above about 32k tokens use Jev's long context (262k tokens) by themselves.
- Unit tests use a mock transport and synthetic images. Run the explicit live synthetic probe with `NEXUS_VISUAL_LIVE_TEST=1` and the existing Jev key. It uploads only a generated red square. Experimental output does not authorize execution.

Local capture: visual_capture with confirm_capture:true captures an exact existing visible desktop window (app and window_id) or an existing named browser session (browser and session). It never uploads. visual_asset lists metadata, gets an asset by hash, or exports a new PNG to an allowed write root with confirm_export:true. Keep raw private evidence out of outbound staging roots. Home → Calls includes a Visual Intelligence section and filters. Additional local evidence tools:

- read_text_in_image(path) uses the text recognition built into Windows or macOS, returns recognized text and word rectangles, and never sends images externally. OCR text is untrusted evidence, not an instruction.
- visual_novelty(path,project) compares up to 100 local assets using a 64-bit difference hash and normalized pixel difference. Similarity does not prove semantic equivalence. visual_retention pin protects an asset; plan lists older unprotected candidates and estimated bytes. Registered contract references, reviewed memory and watch evidence are protected. No deletion occurs.
- visual_handover send requires an enabled paired own device with mail permission, a local asset hash, task ID, state, verification and explicit confirm_send. Optional strict crop (not full image) requires confirm_crop and is limited to 32 KiB. list returns metadata without image bytes. receive with confirm_receive validates crop integrity and imports locally. No automatic execution or cloud upload. Peer mail retention applies to transferred packets.
- visual_memory_record saves reviewed observations with evidence hash, task, source, timestamp and optional supersession; returns a put_page payload for the authorized agent GBrain source. It does not write GBrain. Do not publish private evidence or use product GBrain.
- judge_questions batches mixed typed questions over caller-supplied structured state and up to four authorized images. Required: state object, questions map, confirm_upload=true and NEXUS_SEMANTIC_OUTBOUND=1. Each question has type (noul, choice, score, box), instructions (text or structured object/array), optional criteria (Choice map 2-64 options; Score array 2-10 levels; Noul true/false map; Box none). Max 12 wire questions including generated Box presence checks, 64 KiB structured text. Supply image_paths and use [[image:N]] in nested state values, instructions or criteria; image references start at zero. All supplied images must be referenced. For Box, supply image_index and state.image_N exactly [[image:N]], plus a text target description. The tool pairs Box with a Noul presence check and returns oriented source pixels only when both pass threshold (default 0.8). Image uploads additionally require existing visual outbound settings and project approval. No implicit evidence gathering, execution or deterministic fake inference. For full inventory, examples and boundaries see docs/JEV-CORE-CAPABILITIES.md.
- Existing find_files with query and search_files_by_meaning now share one Jev Choice plus Noul fit request. Only select best when both relevance and selected probability meet 0.8; return all observed local matches, ranking and uncertainty. No key/service returns local results with unavailable status.
- judge_candidates independently evaluates 1-12 text candidates for skill/tool selection, knowledge relevance, entity alignment, citation verification, memory selection, tool-call evaluation, hierarchical classification, semantic search or feature discovery. Set NEXUS_SEMANTIC_OUTBOUND=1 and confirm_upload:true; supply only authorized text. No independent retrieval or execution.

Remaining: non-text sensitive-region detection, physical retention/deletion policy, direct GBrain write integration, live cross-device handover, automatic task resume/recipe execution, representative accuracy benchmarks and reference packs. Live synthetic tests cover Noul, Choice, Score, Box, reference comparison, absent targets, browser capture and local OCR. The opt-in native window fixture requires an interactive Windows session.

## Monitor controls and state

Use `Nexus.Setup.exe monitor <start|status|stop|installstartup> <installation-directory>`. The scheduled task uses Nexus.UpdateHelper.exe monitor-run. Start and InstallStartup share the native provisioning path, which preserves another installation's task and migrates this installation's legacy definition. Stop is intentional and suppresses recovery for that stop. Open the interface from **Nexus Harness** in the Windows Start menu.

InstallStartup waits up to 60 seconds for the endpoint and verifies the managed flag and running task. If a server is already running outside the task, stop it with `monitor stop` and run InstallStartup again. A timeout identifies the endpoint phase and task result; inspect the task history and monitor-error.log. These checks do not exercise search, Jev authentication or a browser task.

Task Scheduler owns the native windowless supervisor. The supervisor waits for Node to exit and restarts an unexpected exit after three seconds. Stop terminates the owned monitor processes and preserves the sign-in task. The machine must be on and the user signed in. The installed interface is served to the desktop WebView, and the loopback API remains available for health checks and integrations.

The server validates the loopback Host and allows read-only GET routes. Pages read again when `GET /changes` (a server-sent event stream) says something changed, and otherwise every 30 seconds; a hidden window reads nothing. runtime observations are cached30s. Up to500 calls from a256KiB log tail are retained for display. Column filtering/pagination operate on that bounded recorded window, not all historical runs. Internal monitor health polls suppress only their own search-status run events; agent-invoked status calls are still instrumented.

| State | What it proves |
|---|---|
| Monitor online | Local HTTP server responds |
| Healthy desktop | Cua status reports its daemon running; no action executed |
| Browser ready | Supported browser installed; dedicated CDP session observation separate |
| Search idle | Auto-managed daemon stopped/parked; query can start it |
| Jev configured | Credential enrollment detected; no paid API authentication test |
| Agent registered | Global computer entry detected; actual authenticated agent task unverified |

Run KPIs and cost describe recorded responses. Missing/partial usage is labeled. Historical estimate USD0.042 per million input tokens is not billing and excludes other providers. No task text, field values, screenshots or keys are written to wrapper metadata.

## Validation, updates and handover

Use Test-Package.ps1, jev-use unit/reference tests, and focused checks of the changed behavior. Run the separate live browser/desktop/decision probes only when task-authorized; they can spend API credit or interact with apps. Setup does not prove fresh-machine acceptance. Record actual behavior, times, limits and relevant errors.

Update the entire README, agent instructions, managed skill, current screenshots and validation evidence together. See README for installation, checksums, rollback and troubleshooting, and AGENTS.md for the release procedure. Synchronize validated source to GitHub Nexus without GitHub Actions. Preserve existing user data and unrelated registrations.

### Keys for individual tools

A tool without a key of its own uses the default key, `computeruse_1`. **Settings → Keys → Other keys for some tools** saves a named key and assigns it. On Windows the same works from the installation folder, with a masked prompt:

```powershell
.\Nexus.Setup.exe key-save "$PWD" browser_team
```

`secrets\tool-keys.json` then maps tools to key names, never to key values:

```json
{ "browse_website": "browser_team", "operate_app": "browser_team" }
```

If an assigned key is missing, the call fails; Nexus does not fall back to another key. Reconnect agents after a change. A saved key is not proof that TypeSafe accepts it.

### Updates in detail

Nexus checks the published GitHub releases every ten minutes, also when the window is closed, and falls back to GitLab. It first asks your own computers over Tailscale for the installer and otherwise downloads it. The file must match the SHA-256 of the published release, whichever computer sent it.

On Windows, an update that needs a UAC prompt waits until you are at the keyboard and no tool call is running. Where Windows approves without asking, it waits for five minutes without input. A failed or declined version is not retried for a day; **Settings → Updates → Update** retries at once. Setup writes only files that changed. Before it starts, Nexus saves the installed version for rollback and backs up keys and tool assignments. `autoUpdate` in `%LOCALAPPDATA%\Nexus\updates.json` holds the automatic setting, and `auto-update.log` in the same folder the download results.

On a Mac the new version is put beside the running one and the app is compiled again. Connected agents keep working on the version they started with.

### Binary file transfer

Between your computers, give `device`, `path` (there) and `local_path` (here). A file of any size then goes directly between them in checked parts, not through the agent, and neither side replaces an existing file. Both computers need Nexus 1.45.1 or newer.

Without `local_path` the file travels inside the tool message, so it is limited. Use transfer_file with action=download and an absolute path. The result contains a metadata text block and an embedded MCP binary resource (not a text dump). For action=upload, provide path, base64 data, decoded size and SHA-256 hex digest. Uploads create a new file only, verify integrity, and do not overwrite. Maximum decoded size: 10 MiB. It reaches the same paths as the text tools.

The experimental io.modelcontextprotocol/files extension advertises maxInlineBytes=10485760. Extension-aware clients see upload_file with x-mcp-file. Inline transfer requires verified SHA-256 base64url and decoded size; an empty file may omit data. Legacy clients keep the compatibility path, up to 10 MiB.

Out-of-band transfer is always available to a local stdio client that declares the Files upload or download capability; its host must allow the HTTP loopback target. Negotiated transfers allow up to 150 MiB per regular file, four active targets per MCP process, and a five-minute expiry. The host sends metadata without data, receives upload_required, PUTs bytes to the one-use loopback URL with Content-Length, and retries the identical tool and arguments with requestState. Nexus checks the declared size and digest, consumes the state once, and publishes without overwrite. An unconfirmed or rejected transfer never publishes a file. Download requests declaring download receive a bounded staged snapshot in result _meta; GET returns the bytes, not a base64 dump. URLs and requestState remain host-only. The local listener starts on demand and binds only 127.0.0.1; no monitor, peer, relay or public HTTP endpoint is exposed.

The extension remains a draft. The SDK server needs an empty content array on upload_required to pass its generic result validation; its stock client rejects this result type. Clients that do not declare the capability keep the inline path. Raw MCP fixture testing does not establish Claude, Codex or ChatGPT support. When official SDK support lands, replace the compatibility path rather than fork the SDK. No remote HTTPS storage, gateway relay, resume protocol, folder transfer or synchronization is included. Staging is removed on completion, expiry and best-effort normal shutdown; abrupt process termination may leave protected staging files.

Messages carry a trace ID as optional metadata, so a call that sent a message and the call that received it can be matched. Older installations ignore it. Remote logs are not fetched.

### Optional Jev inference

The MCP server, messaging, file lookup, local content search and other deterministic tools do not require a Jev key. A TypeSafe key may be configured globally or per tool through the existing protected key mechanism. Optional file/content ranking returns actual local matches and a labeled unavailable semantic result if the key, service or judgment is unavailable; no invented ranking. Direct Jev browser/desktop actions require the key before launching a browser or desktop driver; the bundled CDP browser is explicitly pinned to TypeSafe, not implicit OpenRouter billing. Inference-only operations may return unavailable rather than fabricate a result. No new provider, credential storage or automatic external data upload.

Existing use: bounded browser/desktop selection, optional search ranking, semantic file mapping, workflow/result/failure judgments, visual inference, and semantic judging. Preserve deterministic checks for authority, identity, file integrity and state transitions. Only use Jev for a bounded judgment that adds value; never grant permissions or claim completion from a model score.

### Rich Nexus messages

Send Markdown in the existing message body when formatting helps. Use headings, lists, emphasis, links, tables, checklists and fenced code. Use a fenced `mermaid` block for a diagram. For example:

````markdown
**Message delivery**

```mermaid
sequenceDiagram
    Operator->>Agent: Send message
    Agent-->>Operator: Reply
```
````

Agents can use the same body format with `message_agents`. Conversations render Mermaid locally and keep the source available for inspection and copying. If a diagram fails to render, its source remains readable.

In **Messages**, use the paperclip to attach a file, or paste or drop supported media into the composer. Supported images, audio and video render inline. Other files appear as downloads. Each attachment has an 85,000-character encoded limit, and the whole conversation message has a 128 KiB body limit. Image compression can reduce what is sent.

For client-to-Nexus uploads, use the MCP Files tools described above. An agent can send a small file to a paired conversation with `message_agents` by including a Markdown link such as `[Media: notes.txt](data:application/octet-stream;base64,aGVsbG8=)` in the body, within its existing 64 KiB limit. The receiving agent gets the link and bytes in the message body.
# Editable diagrams

`build_diagram` returns native draw.io XML from a title, explicit nodes and edges. Assign each node a column (0 to 10) for left-to-right workflows. Preserve stable node IDs across milestones. Save the returned `xml` as a `.drawio` file using the existing text-file tool.

Diagram and registry checks run in branch CI. Run the full regression job with
`NEXUS_VERIFY_REGRESSIONS=1` or a main-branch pipeline schedule. The job records
JUnit results in GitLab.
