# Hermes plugin compatibility for Nexus

Status: research and read-only preflight only. This file does not claim Nexus can install or execute Hermes plugins yet. Issues: #63, #64, #65, #66.

## Sources

- Hermes Agent: https://github.com/NousResearch/hermes-agent (MIT)
- Catalog: https://hermes-agent.nousresearch.com/docs/api/plugin-catalog.json
- Official plugins: https://github.com/NousResearch/hermes-official-plugins

Catalog snapshot 2026-11-21: 2,514 entries. Strict Nexus structural validation accepted 2,510 and rejected 4. Two entries are on the removed list. At least 393 accepted entries explicitly target platforms other than Windows. This does not prove that the remaining entries are Windows-compatible.

## Extension surfaces

| Plugin type | Hermes format | Nexus status |
| --- | --- | --- |
| Native Python | plugin.yaml + __init__.py, register(ctx) | Read-only inspection; Python host required |
| Portable Agent Plugins v1 | plugin.json | Read-only inspection; adapter required |
| MCP servers | mcp.json | Read-only inspection; runtime adapter required |
| Skills | skills/*/SKILL.md | Read-only inspection; skill loader required |
| Desktop | desktop/plugin.js, Hermes Desktop SDK | Unsupported until isolated UI adapter |
| Memory/context/model backends | Hermes provider classes | Unsupported until provider bridges |
| Gateway platforms | Hermes platform lifecycle | Unsupported until gateway bridge |

The scanner in jev-use/hermes-compat.ts performs bounded file reads, validates HTTPS GitHub/GitLab repositories, exact 40-hex catalog SHA, relative subdir, removed list, duplicate names, platform declarations, YAML/JSON structure and symlink containment. It never imports Python, evaluates JavaScript, runs installation scripts, clones Git repositories, starts MCP servers or activates plugins.

## Implementation sequence

1. #63: catalog browser, exact pinned checkout, lock records, platform and permission checks, install/remove/update/rollback with explicit approval.
2. #64: Portable Agent Plugins v1 skills and MCP stdio/HTTP registration, tool namespace isolation, lifecycle, cancellation, error reporting.
3. #65: managed Hermes-compatible Python environment and out-of-process RPC; real register(ctx), tools, hooks, commands, and optional scoped host LLM access.
4. #66: model, memory, context, image, browser, gateway and desktop provider adapters and a category-specific conformance suite.
5. #55: UI for inspect/install/enable/disable/update/remove and component-level compatibility.

A plugin can install successfully but not run on Windows. Some require Linux/WSL or an external application. Native plugins may import internal Hermes modules; for those cases Nexus must host a matching upstream Hermes runtime rather than emulate a partial API. Preserve honest compatibility reports.

## Security

No untrusted plugin executes in the Nexus monitor or desktop host. Preserve SHA pins, reject malicious repository paths/symlinks, isolate Python processes, request capability grants, store secrets per user, and never share Nexus GitLab or Sign in with ChatGPT OAuth credentials with plugins.
