# Series 1 fleet convergence — acceptance ledger

Snapshot: 2026-11-28. GitLab #103 defines the original Series 2 release gate. The implementation now converges on Series 1 main. Do not count issue closure as implementation completeness: larger imported issues overlap and have additional acceptance conditions.

GitLab inventory at audit: 141 issues, 119 open, 22 closed. The #103 release issue map contains 33 distinct core tickets, all open at audit time. The 33 do not include the umbrella #103, #37 or Series 1-specific #140. Optional extensions and other Nexus work are separate.

## Active core-only development lock (owner direction 2026-11-29)

This section supersedes historical priority and package ordering below. The complete permitted core backlog is #141, #45, #48, #53, #57, #139, #4, #1, #23, #25, #58, #96, #14, #18, #94, #100. Work one package at a time. Current package: #58/#96 (official MCP Files extension only). Finish development before switching. Installed-device and live-model acceptance are separate and deferred. Preserve existing safety, required build gates and focused deterministic checks. No new orchestration, providers or unrelated enhancements.

Atomic tools scope: reuse the existing path guards, UFFS, text/binary readers and managed workers. Complete the overlapping file/directory tool set and bounded search/result retrieval, and reconcile existing tool-history and configuration capabilities against the three issue contracts. Record any remaining non-core extras separately; do not expand scope to achieve Desktop Commander parity for its own sake. Do not silently mark missing requirements complete. See AGENTS.md for the scope-change rule. File-tool tranche implemented: 12 new local MCP tools, shared bounded read/page/write primitives, shared ripgrep parser, indexed name search wrapper, image preview. Focused development checks passed; installed acceptance deferred. UFFS availability and cross-volume live checks remain open. #25 non-file candidates without recurring-script evidence are deferred. See docs/JEV-CORE-CAPABILITIES.md for the implemented capability inventory, mixed jev_ask interface and shared search ranking. Jev is a first-class capability across the active core tools: maximize useful, authorized structured inference and visual interpretation through the existing integration; preserve deterministic paths, explicit uncertainty, usage accounting and no-key operation. No scope change.

MCP standards review (2026-11-29): https://blog.modelcontextprotocol.io/posts/mcp-roadmap/ and https://blog.modelcontextprotocol.io/posts/mcp-release-cycle/. The next core specification is targeted for 2027-03-30. Preserve the existing Tasks (SEP-2663), Events, and Skills (SEP-2640) adapters. Review the current official Events extension (SEP-3415) against #45/#48, and Tasks against #4, when those packages become active. Review HTTP-native transport under #141/#139 and standardized identity/delegation under #48/#53 only where supported. Progressive disclosure is an important future token-reduction opportunity; wait for a supported official contract rather than building a custom protocol. MCP Apps remains deferred (native desktop UI only). No new issues or scope expansion.

MCP Files #58/#96: existing tools extended with bounded out-of-band loopback transfer for clients that declare the capability according to https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md. Preserve default inline compatibility. The stock SDK client cannot decode upload_required; native host support and remote HTTPS storage are not claimed. See USAGE.md for limits and configuration.
## Delivered baseline

- v1.28.0 / !93 / pipeline 850: multi-profile identity, discovery, owner-only addressed transport, deterministic routing, single-task ledger, per-profile budgets, native Claude/Codex adapters, temporal tool, Fleet Desktop page. Two-device Cloudflare fixture passed. Live native calls hit provider limits; not live-model acceptance.
- v1.29.0 / !94 / pipeline 852: durable dependency graphs, parallel readiness, review gates, pending cancellation, local exclusive leases and opt-in Git worktrees. 277 passed, five skipped, zero failures locally; branch and preview CI passed; two-device Cloudflare dependency workflow fixtures passed in both directions. Main release verification remains separate from candidate validation.
- Account/policy extension (!95 merged): shared opaque account labels and local admission checks, observed peer contributions, local cooldowns, revision-bound task-kind/project routing rules, independent outcome evidence report. No provider allowance inference, distributed account lease, or automatic policy promotion.

- Five-issue autonomy batch (#56, #110, #28, #29, #50): native opt-in headless adapters, durable GitLab issue factories and timezone-aware cron schedules, owner-peer mention/alias resolution. Active triggers reuse fleet dispatch and standing configured grants. Live providers and actual GitLab engineering actions remain distinct acceptance work.

- Intelligence and context batch (#75, #104, #126, #71, #72): independent role/skill/project profiles, three team templates, deterministic eligibility plus optional Jev ranking, catalog-backed tool recommendations, SQLite project journal, exact bounded context preview and task-time transfer. Hermes remains optional. GBrain export is explicit; no distributed blackboard synchronization or interactive resume.

- Dynamic coordination batch (#54, #55, #57, #74, #79): typed handoffs and bounded child graph insertion, lineage, safe managed session continuation, durable targeted chat batching, boundary steering and cooperative cancellation, exact GitLab CI evidence and one scoped repair. Full native session resume, live mid-turn interruption, general remote cancellation, and GitLab API log retrieval/poll reconciliation remain distinct functional extensions. Hermes remains optional. Development, release and live verification are separate.

- Capacity and policy batch (#78, #61, #108, #109): host CPU/RAM/GPU observations, serialized per-device admission and rolling host budget, reviewed outcome replay with revision-bound promotion/rollback, fleet job/workflow clock and milestone deadlines. #76 LM Studio deferred by owner; unreleased adapter removed. No Hermes dependency. Remaining functional gaps: existing desktop/browser lock integration, distributed and per-project ingress budgets, safe capacity-race rescheduling; #108 live outcome evidence collection remains pending. Release/live verification tracked separately.

## Core acceptance ledger

States: **partial** = some code or tests exist; **remaining** = no verified complete implementation in the examined fleet changes; **baseline** = a useful implementation shipped but broader acceptance remains. Do not close tickets on these labels alone.

| Ticket | State | Remaining acceptance / feature |
|---|---|---|
| #48 | baseline | Active session identity, resume and connector lifecycle |
| #50 | partial | Owner-peer stable mention/alias routing implemented; shared channels and active-session wake remain |
| #51 | partial | Project/workspace authorization beyond owner peers |
| #53 | baseline | Freshness and auth/model/effort discovery; live runtime proof |
| #56 | partial | Native Hermes/Antigravity headless adapters added; live verification, OpenClaw, session resume/cancel remain |
| #83 | partial | Restricted process rights; Full worktree is not a sandbox |
| #110 | partial | Native Antigravity stream contract implemented; installed runtime and three-peer live acceptance remain |
| #54 | baseline | Attempts, artifact references and scoped handoff |
| #55 | baseline | Running cancellation, safe reassignment and desktop locks |
| #60 | partial | Authenticated human participants and action-specific approval |
| #74 | partial | Running steering, acknowledged cancellation and resume |
| #38 | partial | Sender-side replay/fault acceptance across restarts |
| #40 | remaining | Durable outbox and offline delivery without ambiguous replay |
| #41 | partial | Transactional receipt and crash-safe consumption |
| #42 | partial | Fine-grained remote project and tool grants |
| #43 | partial | Full policy enforcement and approval evidence for remote actions |
| #70 | partial | Distributed lease fencing, renewal and shared-resource adapters |
| #69 | baseline | Reviewed integration and actual GitLab CI evidence |
| #72 | development implemented for managed context; live verification pending | Deterministic compaction, bounded source references, portable prior-task checkpoint, read-only context refresh, assigned-workspace text retrieval, exact preview and durable snapshots. Native interactive session injection and cross-peer knowledge synchronization remain outside this implementation. |
| #79 | remaining | GitLab issue/MR/CI evidence integration |
| #104 | partial | Eligibility includes role/skills/effort and explicit context locality; optional Jev ranking implemented. Policy proposals and broader fallback orchestration remain |
| #105 | baseline | Connector test/pause, policy diff/rollback and live topology |
| #106 | baseline | Native Antigravity intake, scope/effect contract and policy proposals |
| #61 | partial | Fleet-wide reservation enforcement and provider cost units |
| #95 | remaining | Authorized cross-device distributed trace collection |
| #97 | implemented; live deployment pending | Read-only local MCP history and traces, shared bounded Desktop reader, stable snapshot pagination, assignment scope, and explicit coverage gaps. |
| #100 | baseline | Installed task/trace evidence and full lifecycle acceptance |
| #107 | partial | Actual account auth/quota windows, global admission/reservations, timings |
| #108 | development implemented; live verification pending | Shared outcome and historical replay metrics, recorded cost/CI/rework/steering and route decisions, reviewed revision promotion and rollback; no model execution required for development |
| #109 | baseline | Authorized fleet turn/milestone/reset integration and clock uncertainty acceptance |
| #112 | remaining | Optional explicit API/local inference policy and spending controls |
| #68 | partial | Mixed-version, upgrade and rollback fault acceptance |
| #111 | remaining | Three-machine live acceptance and intentional major release decision |

## Deduplicated next work packages

1. Native connectors and lifecycle: Antigravity, Hermes, Codex/Claude start, resume, stream, cancel, auth and capability matrix.
2. Durable messaging and recovery: transactional delivery, acknowledgments, offline outbox, restart/fault tests.
3. Execution ownership: distributed leases, fencing, process containment and safe cancellation.
4. Account/allowance policy: provider-specific observations and reset windows, shared-account admission and budget reservations.
5. Routing intelligence: typed policy proposals, Jev advisory ranking, explicit fallback and data/permission restrictions.
6. Outcomes: independent acceptance, rework, calibrated metrics, replay/shadow policy comparison and reviewed promotion.
7. Context and knowledge: compact scoped GBrain handoff, project blackboard and decision journal.
8. GitLab engineering evidence: immutable refs, reviewed worktree integration, CI and MR acceptance.
9. Observability: distributed traces, queue/approval/active/total timing, capacity and freshness.
10. Project participation and role controls: workspace membership, named roles, scoped invitations and live session routing.
11. Optional approved local/API gateway: model selection and cost limits, no implicit fallback.
12. Integrated live release gate: mixed versions, interruption, migration, rollback, three-machine acceptance.

The packages are planning units, not additional issue counts. Several are already partially implemented. Keep task-level evidence and GitLab status current as each acceptance condition passes.
