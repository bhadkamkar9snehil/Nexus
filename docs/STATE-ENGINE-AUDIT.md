# Nexus state ownership and reduction audit (#142)

Baseline: dev ccb952b, 2026-11-29. Scope: behavior-preserving consolidation of existing Nexus code. This is a source inventory, not a claim of exhaustive runtime fault acceptance. Do not expand deferred orchestration, replace agent-native sessions, add a framework, or start new services. Core roadmap and atomic tool package restrictions remain in force; the owner specifically requested this consolidation.

## State engines and owners

A state engine is a component that changes a durable or in-memory lifecycle, rather than merely displaying or deriving it. A cache, read view, or API wrapper is not an independent authority.

| Domain | Existing owners and evidence | Consolidation direction |
|---|---|---|
| Automatic update selection and staging | installer/AutoUpdater.cs; auto-update.mjs; update settings, staged installer, check lock, scheduled task and last-install receipt | One native decision and staging path. Preserve quiet-moment and UAC policy. |
| Manual update and rollback selection | desktop/UpdateHost.cs; monitor-ui/updates.tsx; process-local gate, selected release, progress, rollback disables auto-update | Same release facts/download verification and detached installation lifecycle, with separate explicit manual policy. |
| Installer execution, takeover and recovery | installer/Program.cs, MonitorInstallation.cs, Windows.cs; RecoverySnapshot.cs, UpdateRecovery.cs, installer/Nexus.iss | Native setup owns repair, process identity and scheduled task transfer. It includes bundled runtime helpers and bounds shutdown to verified installation paths and owners. |
| Monitor supervision and health | monitor.mjs, desktop/MonitorHost.cs, runtime-status.mjs, installer/MonitorInstallation.cs | Runtime status reads native task and broker observations. The monitor retains its own health and resource observations. |
| Desktop host and connection lifecycle | desktop/MainWindow.xaml.cs, TrayIconHost.cs, NexusNotifications.cs, monitor-ui/app.tsx | Reuse status observations and subscriptions; local display state only. |
| Peer pairing, credentials and transport selection | peers.mjs, peers-auto.mjs, peer-routes.mjs, relay-client.mjs, firewall.mjs | Preserve pairing identity and authorized routes; one normalized route observation, no new transport. |
| Durable message identity, outbound queue, delivery | peer-message-store.mjs, peers.mjs | SQLite envelope/outbox and receipt records authoritative; keep retry/fencing/idempotency. |
| Agent receipt, claims and replay | peer-message-store.mjs owns SQLite transitions; agent-responder.mjs drives execution | The message insert, initial receipts, retention gaps and claim updates use the same storage module and transaction implementation. |
| Event stream, subscriptions and wake | events.mjs, events-webhooks.mjs, webhook.mjs, webhook-config.mjs, nexus-hook.mjs, jev-use/channel.ts, events-extension.ts | Shared event sequence/cursor; provider adapters retain native semantics. |
| Agent presence and observed session identity | sessions.mjs, nexus-hook.mjs, fleet-sessions.mjs, fleet.mjs | Distinguish actual provider session identity from display name, observation and managed resume grant. |
| Managed fleet assignment | fleet-jobs.mjs, agent-responder.mjs, fleet-adapters.mjs | Existing fleet-jobs JSON records own assignment; do not add orchestration. |
| Workflow dependencies/review/CI | fleet-workflows.mjs, fleet-handoff.mjs, fleet-ci-reader.mjs | Existing workflow step state is separate from job state; derive observations where possible. Deferred expansion. |
| Issue factory and cron schedule | fleet-triggers.mjs, fleet-factory.mjs | Existing trigger ledger and external GitLab evidence; no competing schedule authority. Deferred expansion. |
| Targeted chat batching and resume | fleet-chat.mjs, fleet-sessions.mjs, peer-message-store.mjs | Batch SQLite lifecycle and one-shot managed resume; reconcile duplicates without replaying uncertain execution. |
| Workspace ownership and leases | fleet-workspaces.mjs, fleet-resources.mjs | Preserve physical workspace lock and resource policy; don't merge unrelated authorities. |
| Host, profile and account budgets | fleet.mjs, fleet-accounts.mjs, fleet-resources.mjs | One reported-token calculation already shared. Provider quota is distinct from local observed usage. |
| Routing policy revision | fleet-policy.mjs, fleet-policy-replay.mjs, fleet-intelligence.mjs | Persist approved policy revision; reports and Jev rankings are advice, not execution authority. Deferred expansion. |
| Project knowledge/context | fleet-knowledge.mjs, fleet-sessions.mjs, fleet-jobs.mjs | Existing SQLite records and immutable assignment snapshots; no extra knowledge engine. Deferred expansion. |
| Detached terminal process execution | jev-use/terminal-worker.mjs, terminal-sessions.ts, task-state.mjs | Worker heartbeat, process identity, state.json and output cursor are authoritative. Reconcile stale workers in one place. |
| MCP task handles | jev-use/tasks-extension.ts, task-state.mjs, monitor-ui task views | Project the terminal/task record through MCP and UI, never a second execution scheduler. |
| Application restart | jev-use/restart-application.ts, installer/MonitorInstallation.cs, installer/ApplicationRestart.cs | Native interactive supervisor owns close and relaunch. The MCP caller confirms readiness and reads durable per-restart state. |
| Desktop/browser exclusive access and sessions | jev-use/desktop-lock.ts, playwright-browser.ts, browser-read-page.ts, shared.ts and bundled browser bridge | Preserve OS and browser session ownership. Reuse locking/cleanup only where scope and lifetime match. |
| Bounded local search | jev-use/local-search.ts, find-files.ts, search-content.ts, search-ranking.ts | Existing per-MCP search registry, bounded results and UFFS/ripgrep. No second index. |
| File map review/overrides | jev-use/file-map.ts, file-map-serve.mjs | Existing maps, projects and overrides. Separate read/plan from authorized write. |
| Visual recipes, watch state and retention | jev-use/visual-workflows.ts, visual-watch.mjs, visual-retention.ts, visual-assets.ts, visual-evidence.ts | Existing definition/watch/asset records own their lifecycles. Consolidate common asset reads and locks; no speculative workflow expansion. |
| Run history and observations | run-history.mjs, jev-use/shared.ts, peer-telemetry.mjs | Append-only execution records and bounded query snapshots; UI and tools use one reader. No parallel truth. |
| Credential and configuration state | installer/UpdateState.cs, desktop/SettingsHost.cs, jev-use/credential.mjs, jev-use/key-routing.ts | The desktop and native setup share one DPAPI implementation. JS consumers share one credential reader and preserve per-tool aliases and deterministic tools. |
| Release publication (development only) | Release-CI.ps1, Release-Mirror.ps1, .gitlab-ci.yml | Manual owner-authorized publication, exact CI artifact identity; not a runtime engine. |

The significant duplicate lifecycles are update/installer, monitor supervision, managed session/terminal projections, and overlapping message/job/step observations. These are different domains, not one global machine. The listed source surfaces also include derived projections and configuration for clarity; do not count them as independent durable engines. Historical deferred work stays preserved.

## Transition boundaries for further reduction

| Lifecycle | Transition evidence and ownership |
|---|---|
| Outbound delivery | SQLite owns queued → sending → delivered, retry or terminal disposition. A validated remote receipt establishes delivery. An ambiguous send retains uncertainty; a new claim must fence stale results. |
| Inbound processing | The same SQLite owner records accepted → stored → notified or claimed → processed or failed. A lost started claim can become uncertain, and expired bodies can create a gap. Replay requires safe evidence and claims carry a generation. Remote receipt import verifies the history and appends only its unseen suffix. |
| Fleet assignment | The job record owns dispatch intent and the execution result. Outbox delivery evidence updates the observed delivery state. A workflow step adds its own approval, review and CI evidence to the job outcome. |
| Chat batch | The batch owns execution state after its messages are attached. Message rows retain the state written at attachment for compatibility. Immediate and recovered replies share the same interpretation of the outbox receipt. A restarted monitor reconciles through the stable reply key and preserves uncertainty for interrupted execution. |
| Terminal task | The detached worker owns process identity, exit and output. The MCP status comes from the worker record and heartbeat. A stale heartbeat establishes loss of observation. |
| Update and rollback | The native installer owns activation and recovery. Download verification, idle admission and post-install health determine which transitions can proceed; preserve the last verified recovery point. |

## First native reduction

Compile the same installer/UpdateState.cs source into the installer and Desktop. Centralize registered installation lookup, root matching, auto-update setting, current-user DPAPI read, trusted release source constants, release asset selection/checksum extraction, file digest and secret backup. Native setup preflight retains the first matching destination/first valid location fallback. Automatic releases retain strict versioned filenames, exact GitHub URLs, configured GitLab authorities and filename-specific checksums. Manual history retains the previous legacy checksum form. Registry locations must be fully qualified for a root match. The settings writer uses a unique temporary file, then atomic replacement. No new service, dependency or state store.

Immutable starting baseline ccb952b: C# LOC 2680 -> 2603 (-77); total C# CC 888 -> 860 (-28); maximum C# CC 47 -> 42; scopes above 10 20 -> 18. JS/TS and PowerShell unchanged. No new high-CC regression or cyclic group. Source counts use the existing audit, not minified output. Both native projects build with zero warnings/errors; existing installer self-test passed. Temporary probe passed settings defaults/toggle/malformed input, synthetic DPAPI read, SHA-256, backup, root identity, exact vs historical release metadata, digest mismatch, wrong GitHub/GitLab host and exact URL rejection. No real installer, update, live model, registry writes or release publication.

## Reduction sequence

1. Remove duplicate release requests and download/checksum handling using the existing bounded HTTP and progress paths. Keep source-specific authentication, allowed hosts, timeouts, fallback and visible manual progress.
2. Move manual and automatic installer execution through one verified out-of-installation helper; retain explicit manual confirmation, rollback, UAC and quiet-time differences. Reconcile task/receipt ownership.
3. Prove native recovery can preserve/restore the same installation snapshot as the legacy script. Only then replace obsolete script implementation with a small compatibility entry point. Retain source-checkout and older installed-version compatibility until verified.
4. Consolidate native/script monitor takeover and redundant observation code under existing #14/#18/#142 scope. Other state-engine consolidation requires a concrete core need and explicit owner scope.
5. Measure each step against its immutable starting commit. Target negative net LOC and total CC, no new high-CC scopes or cycles. Do not minify, hide code in dependencies, remove guardrails, or count dormant/deferred feature deletion as equivalent functionality.

No claim of 50% reduction yet. The first pass consolidates common facts, not all execution lifecycles. Existing legacy recovery, source fallback and live installation acceptance remain open.

## Shared lifecycle pass (1134522 baseline)

- One native release request and verified staging implementation for Setup and Desktop. Separate automatic/manual install policy and legacy recovery remain. GitLab credentials stay on configured authorities; GitHub uses HTTPS redirects. A failed or cancelled download cannot publish a partial or replace a previously valid installer.
- One native monitor health parser; installation completion also checks managed root, running scheduled task and listener PID. Existing takeover/ownership checks remain.
- Terminal and MCP task projections share heartbeat, reconciliation, cancellation marker and state reader. The task list remains read-only and retains unconfirmed-worker semantics.
- Periodic services share single-flight tick and stop behavior: auto-update, fleet triggers/workflows, message consumption, outbox/receipts, peer discovery and visual watch. Each domain retains its own state and cadence.
- Ten Desktop read paths use one sequential polling hook; obsolete responses are ignored. Combined workflow/job reads and explicit user commands remain separate.

Measured by existing complexity audit against 1134522: JS/TS LOC 17864 -> 17862, CC 12392 -> 12344; C# LOC 2603 -> 2577, CC 860 -> 853, max 42 -> 39; PowerShell unchanged (1993 LOC, CC 667). Total LOC -28, CC -55. No new cycles or high-CC regressions. Native builds, package/TypeScript/MCP discovery, 15 terminal/task tests, isolated native identity/download/cancellation probe, periodic failure/nonoverlap/stop probe and browser polling probe passed. No live installation, rollback, provider call or release. Large deletions remain blocked by non-equivalent legacy recovery/source-checkout behavior and distinct durable ownership semantics. This pass is not completion of all 28 domains or the 50% LOC objective.

## Record publication and channel cursor pass (2298452 baseline)

- Five private JSON publication implementations now use the existing shared helper. Exclusive creation uses a hard link and cannot overwrite a record; replacement retains the old record until the new record is complete. One bounded Windows sharing-violation retry path and cleanup policy replace per-domain loops. Fleet configuration uses the existing keyed serialization helper instead of a second queue implementation. No store or schema changes.
- Terminal worker and Claude channel use the existing single-flight periodic service. The channel reads rows and the head in the same SQLite snapshot, advances only after each notification succeeds, and no longer skips concurrent arrivals. Existing consumer authorization and durable receipt semantics remain unchanged.
- 40 focused fleet, terminal, MCP Tasks, webhook and visual regressions plus three corrected Claude channel regressions passed. Package TypeScript/syntax/tool discovery passed. Temporary probes verified competing exclusive creates, failed serialization cleanup, queue recovery, concurrent event arrival and notification retry. No live installer, provider call or release.

### Native monitor supervision and setup consolidation (baseline 5f72499)

- One native monitor provision, status, stop and health-verification path for setup, desktop and compatibility commands.
- Task Scheduler runs the windowless helper directly. A Windows job object owns the monitor process; the restart policy remains three seconds. Existing task and process identities remain checked during migration.
- Monitor.ps1 and Setup.ps1 no longer contain parallel installed-runtime implementations. Source checkouts use the native build adapter; automatic source updates use Git rather than the installed-product updater.
- Audit: PowerShell LOC 1993 to 1863, CC 667 to 603; JS/TS LOC 17860 to 17855, CC 12356 to 12355; C# LOC 2577 to 2697, CC 853 to 895. Combined LOC -15, CC -23. TakeOverAsync CC 37 to 31. No new high-complexity regressions or dependency cycles.
- Native installer and desktop build, native self-test and package checks passed locally. Live installation, scheduled-task migration and full update recovery remain unverified. The legacy recovery scripts remain until native rollback parity is tested.

### Native automatic update and recovery consolidation (baseline f405cf1)

- Removed the duplicate PowerShell automatic updater and recovery implementation. Update-Nexus.ps1 delegates to the native updater; source checkouts use Git. Native recovery captures verified file hashes and typed uninstall registry values, excludes known private runtime directories and files, and retains protected failed snapshots. Recovery refuses unrelated registrations and does not request additional elevation.
- Native self-tests cover release selection, digest and host validation, idle policy, dry-run decisions, installation verification, receipt persistence, snapshot integrity, private state, recovery outcomes and retention. These replace the retired PowerShell-specific fixtures.
- Installer and Desktop build cleanly. Live elevated rollback, registry write permissions, snapshot performance and manual update lifecycle remain unverified. A changed or missing protected registration requires explicit repair; no silent privilege escalation.
