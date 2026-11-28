# Series 1 fleet convergence — acceptance ledger

Snapshot: 2026-11-28. GitLab #103 defines the original Series 2 release gate. The implementation now converges on Series 1 main. Do not count issue closure as implementation completeness: larger imported issues overlap and have additional acceptance conditions.

GitLab inventory at audit: 141 issues, 119 open, 22 closed. The #103 release issue map contains 33 distinct core tickets, all open at audit time. The 33 do not include the umbrella #103, #37 or Series 1-specific #140. Optional extensions and other Nexus work are separate.

## Delivered baseline

- v1.28.0 / !93 / pipeline 850: multi-profile identity, discovery, owner-only addressed transport, deterministic routing, single-task ledger, per-profile budgets, native Claude/Codex adapters, temporal tool, Fleet Desktop page. Two-device Cloudflare fixture passed. Live native calls hit provider limits; not live-model acceptance.
- v1.29.0 / !94 / pipeline 852: durable dependency graphs, parallel readiness, review gates, pending cancellation, local exclusive leases and opt-in Git worktrees. 277 passed, five skipped, zero failures locally; branch and preview CI passed; two-device Cloudflare dependency workflow fixtures passed in both directions. Main release verification remains separate from candidate validation.
- Account/policy extension (candidate): shared opaque account labels and local admission checks, observed peer contributions, local cooldowns, revision-bound task-kind/project routing rules, independent outcome evidence report. No provider allowance inference, distributed account lease, or automatic policy promotion.

## Core acceptance ledger

States: **partial** = some code or tests exist; **remaining** = no verified complete implementation in the examined fleet changes; **baseline** = a useful implementation shipped but broader acceptance remains. Do not close tickets on these labels alone.

| Ticket | State | Remaining acceptance / feature |
|---|---|---|
| #48 | baseline | Active session identity, resume and connector lifecycle |
| #50 | partial | Safe mention syntax and live session wake routing |
| #51 | partial | Project/workspace authorization beyond owner peers |
| #53 | baseline | Freshness and auth/model/effort discovery; live runtime proof |
| #56 | partial | Common adapter capabilities, streaming/resume/cancel, Hermes |
| #83 | partial | Restricted process rights; Full worktree is not a sandbox |
| #110 | remaining | Antigravity native adapter and three-peer real acceptance |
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
| #72 | remaining | Verified, compact, provenance-scoped context and checkpoints |
| #79 | remaining | GitLab issue/MR/CI evidence integration |
| #104 | partial | Policy proposals, safe fallback, Jev advisory scoring and data locality |
| #105 | baseline | Connector test/pause, policy diff/rollback and live topology |
| #106 | baseline | Native Antigravity intake, scope/effect contract and policy proposals |
| #61 | partial | Fleet-wide reservation enforcement and provider cost units |
| #95 | remaining | Authorized cross-device distributed trace collection |
| #97 | partial | Bounded searchable execution and trace queries |
| #100 | baseline | Installed task/trace evidence and full lifecycle acceptance |
| #107 | partial | Actual account auth/quota windows, global admission/reservations, timings |
| #108 | partial | Replay/shadow scoring, reviewed revision promotion and rollback |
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
