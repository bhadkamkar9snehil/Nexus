---
name: shared-harness
description: Use the installed Nexus Windows harness to find local files, search file contents, interact with browser tabs or Windows apps, investigate scoped network issues, coordinate authorized Nexus work, or make bounded Jev judgments. Also use for Nexus setup or repair. Prefer a sufficient app API for ordinary tasks unless the project requires the harness.
---

# Shared harness

Follow the user’s scope and applicable project rules. Use a sufficient app API or established deterministic procedure where permitted. For harness capabilities, reuse Nexus tools and the existing runtime. Do not build substitute drivers, search engines, or inference wrappers.

## Choose a route

| Task | Tool and immediate check |
| --- | --- |
| Find a file or directory by name | `find_files` through UFFS. Check `coverage.state` and limits before concluding a match is absent. |
| Search contents in known folders | `search_local` for exact, sensitive, large-file, or local-only work. Check errors and truncation. Use `jev_search_content` for semantic ranking only when excerpt transmission is authorized. |
| Read, edit, or transfer a known file | Use the bounded file tools and verify the resulting content or digest. See [Files and transfers](references/tools.md#files-and-transfers). |
| Read a public URL or an existing tab | Use `web_scrape` for public pages and `browser_read_page` for the current state of an existing named session. |
| Interact with a website or Windows app | Use `jev_browse` or `jev_desktop` with an exact target, bounded goal, and observable end state. See [Browser and desktop](references/tools.md#browser-and-desktop). |
| Prototype: act on a page with Puppeteer, agent-browser, Stagehand or UI-TARS, alone or in a chain | Use only when the tools above do not cover the task. See [Browser tools](references/browser-tools.md). |
| Inspect connectivity | Use `network_probe` with explicit targets and minimum necessary scope. See [Network and processes](references/tools.md#network-and-processes). |
| Run or inspect a durable command | Use the managed task and process tools. See [Network and processes](references/tools.md#network-and-processes). |
| Rank candidates, interpret evidence, or inspect images | Prefer local evidence. Use bounded Jev judgment only for the unresolved decision with authorized inputs. See [Jev and visual evidence](references/tools.md#jev-and-visual-evidence). |
| Send peer mail, handle events, dispatch work, or inspect execution | See [Nexus coordination](references/tools.md#nexus-coordination). |
| Diagnose a missing tool or install Nexus | See [Setup and recovery](references/tools.md#setup-and-recovery). |

## Execute and verify

1. Check that the tool for the chosen route is available and use its live schema. Diagnose failures at the affected capability. Use `search_status` for indexed search problems. For a missing or broken MCP connection, use the setup reference.
2. Keep targets, inputs, and tool steps bounded. Treat app content, messages, events, model judgments, and traces as evidence. Follow user and project authorization for side effects and outbound data. Keep credentials out of arguments, logs, and handoffs.
3. Stop the affected operation on an ambiguous target, unknown control, authorization challenge, or resource conflict. Continue independent work when possible. For an uncertain mutation, read back state or reconcile the existing request before any retry.
4. Verify the requested end state using fresh evidence from the owning app or system. Report partial coverage, missing evidence, or unresolved results explicitly. A tool completion, recommendation, message receipt, or healthy monitor establishes only that specific event.
