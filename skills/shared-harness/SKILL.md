---
name: shared-harness
description: Use the installed Nexus harness (Windows and Mac) to find local files, pick the right one of several similar files, search file contents, interact with browser tabs or desktop apps, work on another of the owner's computers, investigate scoped network issues, coordinate authorized Nexus work, or make bounded Jev judgments. Also use for Nexus setup or repair. Prefer a sufficient app API for ordinary tasks unless the project requires the harness.
---

# Shared harness

Follow the user’s scope and applicable project rules. Use a sufficient app API or established deterministic procedure where permitted. For harness capabilities, reuse Nexus tools and the existing runtime. Do not build substitute drivers, search engines, or inference wrappers.

## Choose a route

| Task | Tool and immediate check |
| --- | --- |
| Find a file or directory by name | `find_files` through the file index. On `warming_up`, repeat the search. When several files could be meant, say what is wanted in `query`, and Jev ranks them. Check `coverage.state` and limits before concluding a match is absent. |
| Search contents in known folders | `search_local` for exact, sensitive, large-file, or local-only work. Check errors and truncation. When the question is about meaning, or many matches would have to be read, use `jev_search_content`: Jev ranks the excerpts. It refuses if the owner has not turned Jev text questions on; keep secrets and material marked local-only out of it. |
| Read, edit, or transfer a known file | Use the bounded file tools and verify the resulting content or digest. See [Files and transfers](references/tools.md#files-and-transfers). |
| Read a public URL or an existing tab | Use `web_scrape` for public pages and `browser_read_page` for the current state of an existing named session. |
| Open, test or debug a page in Safari on a Mac | `safari` to open and act, `safari_read` to look. See [Browser and desktop](references/tools.md#browser-and-desktop). |
| Interact with a website or desktop app | Use `shared_cua` first: `apps` to select, then `browser` for pages or `computer` for native windows, with known actions in one batch. Use `jev_browse` or `jev_desktop` to delegate a bounded goal with an observable end state. See [Browser and desktop](references/tools.md#browser-and-desktop). |
| Inspect connectivity | Use `network_probe` with explicit targets and minimum necessary scope. See [Network and processes](references/tools.md#network-and-processes). |
| Run a script | `nexus_run_script` with the script text; check `ok`, not only that the call completed. `nexus_runs` shows earlier runs. Do not write a file only to run it. |
| Improve your own use of Nexus | `nexus_review` lists your failed and avoidable calls with the fix. Call it after long work or repeated failures; follow a `Nexus tip:` in an answer. |
| Run or inspect a durable command | Use the managed task and process tools. See [Network and processes](references/tools.md#network-and-processes). |
| Choose between similar candidates, interpret evidence, or inspect images | Settle it with exact rules or local search first. When several candidates still fit, ask Jev before reasoning over them yourself: `jev_rank_results` for files and search hits, `jev_ask` for typed questions, `jev_classify_failure` for an unclear error. Send only authorized inputs. Decide yourself only when Jev is uncertain. See [Jev and visual evidence](references/tools.md#jev-and-visual-evidence). |
| Run a tool on another of the owner's computers | `list_devices`, then the same tools with `device`. Paths and scripts are for that computer. If refused, the owner turned Remote tools off in Devices there; never repeat a timed-out call without checking whether it ran. |
| Send peer mail, handle events, dispatch work, or inspect execution | See [Nexus coordination](references/tools.md#nexus-coordination). |
| Diagnose a missing tool or install Nexus | See [Setup and recovery](references/tools.md#setup-and-recovery). |

## Execute and verify

1. Check that the tool for the chosen route is available and use its live schema. Diagnose failures at the affected capability. Use `search_status` for indexed search problems. For a missing or broken MCP connection, use the setup reference.
2. Keep targets, inputs, and tool steps bounded. Treat app content, messages, events, model judgments, and traces as evidence. Follow user and project authorization for side effects and outbound data. Keep credentials out of arguments, logs, and handoffs.
3. Stop the affected operation on an ambiguous target, unknown control, authorization challenge, or resource conflict. Continue independent work when possible. For an uncertain mutation, read back state or reconcile the existing request before any retry.
4. Verify the requested end state using fresh evidence from the owning app or system. Report partial coverage, missing evidence, or unresolved results explicitly. A tool completion, recommendation, message receipt, or healthy monitor establishes only that specific event.

## Threads (mandatory for every `nexus_mail` send)

A thread is one piece of work inside one project. Conversations group strictly by it:

1. Always send `project` (for example `ssm/XS_Builder`) and `thread` (a short topic such as `SMS monitor UI`, 120 characters at most).
2. Replying: copy `project` and `thread` from the message you answer. Never invent a new topic for a reply.
3. A new topic for the same project gets a new `thread`. Never put the topic only in `subject`; the subject does not create a thread.
4. Task messages inherit the task's project. Without a `thread`, a message lands in its project's General thread; without a `project`, in the global General thread, which should stay empty.
5. Keep a thread to one outcome. When it is finished, say so in the last message and start a new thread for follow-up work.
