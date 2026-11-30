# Seamless Nexus installation and lifecycle

Decision proposal, 2026-11-30. Source baseline e214ae4 (includes b4e89dc). Scope: #14, #18, #30, #68, #142. Owner direction: seamless, simple, robust, smart and fast; reduce net LOC and cyclomatic complexity (CC); no dedicated development performance benchmarks. This is an implementation plan, not a claim that the architecture is deployed.

## Decisions

- One native installed-product lifecycle engine in the existing Nexus.UpdateHelper; manual UI, automatic checks, repair and rollback are callers. Keep one separate Git-based developer checkout path. Inno Setup remains bootstrap and emergency recovery; do not build a second updater.
- Stable installation root, stable entry points and one persistent data root. Store immutable release directories on the same local volume. Each release has an exact verified manifest; active and previous release IDs share one small activation record.
- Prefer whole, deterministic component archives rather than binary patches or a package per file. Share immutable content by digest. Stage and verify before quiescing any process. Use the existing resumable downloader and configured trusted sources; do not add a download service or custom protocol.
- Prefer one simple rollout policy: prepare automatically, activate when safely idle, retry later when busy. Respect existing auto-update setting and explicit manual requests. No unsolicited windows, no forced termination of unrelated programs.
- Keep production pruning and published installer SHA-256 verification. The per-file checksum reuse callback was removed after a runtime failure in Inno Setup; the full-install path remains authoritative until the replacement is verified.

## Current source and retirement map

| Current owner | Keep or reuse | Remove after parity |
|---|---|---|
| installer/UpdateState.cs | release trust, DPAPI, SHA-256, resumable transfer | installer-only asset assumptions and duplicated source selection |
| installer/AutoUpdater.cs, desktop/UpdateHost.cs | selection policy and UI progress, one native lifecycle entry | duplicate launch, install and rollback execution |
| installer/RecoverySnapshot.cs, UpdateRecovery.cs | legacy migration/fallback until accepted | recurring full payload copy, hash scan and restore loop for immutable releases |
| installer/MonitorInstallation.cs, MonitorSupervisor.cs, Windows.cs | task ownership, native job objects, process identity, health | repeated WMI scans and takeover per file, duplicate polling where handles/events suffice |
| installer/Nexus.iss | clean install and recovery | routine update file overwrite path |
| Build-Deployment.ps1, Release-CI.ps1, Release-Mirror.ps1 | existing GitLab pipeline and manual release authorization | redundant staging, repeated unchanged archive publication |
| Program.cs | provisioning, validation and existing repair | unconditional registration, repeated CLI checks and cleanup during activation |

## Layout and trust boundaries

Stable root retains launcher/registered task/agent entry points, persistent data and updater bootstrap. Release code is stored under releases/<manifest-id>; cache under components/<sha256>; activation.json is the single authority for current, previous and optional pending activation. Existing UI and MCP consumers receive stable launch paths, not a moving junction. Use a single resolver in C# and a small JS path module; pass resolved release root and persistent data root explicitly. Do not rewrite imported module paths dynamically.

First inventory all mutable files: secrets (DPAPI, pairing, fleet and visual records), SQLite and WAL/SHM, event/run logs, terminal sessions, profiles, locks and settings. Keep their existing ownership and ACLs; do not move credentials between users. Current monitor.mjs and jev-use/start.mjs derive runtime/data paths from import.meta.dirname; desktop uses AppContext.BaseDirectory. These assumptions must be separated before switching release roots. Stable paths also preserve external Claude/Codex registrations and scripts. Source checkout defaults remain unchanged.

Group release artifacts by change rate and process ownership: application backend/MCP, compiled UI, Node dependencies, bundled executables, desktop/runtime, bootstrap helper. Start with coarse groups; split only when evidence supports a separate lifecycle. The manifest binds version, source commit, platform/architecture, schema compatibility, component archive digest/size, file paths and file digests. Deterministic archives use sorted entries and normalized metadata; identical content must produce identical identity. CI uploads missing digests only and publishes the manifest last. Retain current full installer and its checksums during migration. No new release is authorized by this plan.

Trust: a digest checks bytes, not publisher identity. Before enabling unattended component activation, require publisher-authenticated manifest metadata (evaluate existing maintained signed-update tooling; use a pinned release trust root, anti-rollback/freshness policy, controlled key rotation). Existing HTTP GitLab routes must not become an independent source of executable trust. Explicit user rollback only to a locally retained verified compatible release. Enforce allowed authorities, no token forwarding, size limits, path normalization, case-insensitive collision rejection, no absolute/traversal paths, reparse-point escapes or mutable data in archives. Never elevate code from a user-writable cache. Keep download and execution ownership consistent with existing install permissions.

## Transaction and recovery

1. Resolve and authenticate desired manifest. Read active/previous once. Derive a pure plan: acquire, materialize, verify, activate, retain. No persisted per-file flags.
2. Reuse verified local objects; download missing components with bounded concurrency and durable partial files. Deduplicate in-flight downloads by digest. Reverify before activation; reject mixed manifests. Use simple fallback to an allowed mirror on failure rather than maintaining a speed-ranking database.
3. Materialize an immutable release directory. Use local copies initially. Same-volume hard links are optional for verified immutable files only after permission and mutation tests; never link mutable data or overwrite linked files. Prefer component directories over a complex per-file blob database. A damaged shared object is replaced at a new path; never modify an inode shared with the previous release.
4. Check free space for preparation and retained rollback. Wait for existing work leases to drain. No new scheduler. Suspend new admissions briefly, preserve detached jobs and agent-native sessions. If a process cannot safely reconnect, defer the update.
5. Publish one same-volume activation record with pending candidate and last known good release. Flush temp file, then replace; retain valid backup record. On startup reconcile from this record plus actual verified health, not an optimistic phase flag. Do not claim atomic replacement alone guarantees power-loss durability.
6. Restart only consumers of changed components. Start the candidate monitor and verify actual PID, managed task, expected manifest ID, MCP discovery and required state access. UI-only changes reload trusted local assets if host contract allows; desktop binary changes relaunch desktop; backend changes require affected MCP clients to reconnect at a safe point. No unsupported promises of transparent migration of arbitrary external sessions.
7. Confirm health and commit active/previous together. Failure restores the previous record and starts the previous compatible release; bound attempts, retain failed candidate diagnostics, suppress repeated bad-release activation until a new manifest or explicit repair. Crash recovery covers interruption at every durable boundary.
8. Garbage collect only unreferenced managed objects and releases after commit, under the existing lifecycle lock. Keep current, previous, pending and any release pinned by live processes. Unknown files, data and protected recovery snapshots are never removed.

Data compatibility: use expand/contract migrations and explicit schema compatibility bounds. Never perform an irreversible migration as part of automatic activation if the previous version cannot read the result. SQLite backup uses its supported backup mechanism or a quiesced consistent snapshot, not raw copies of an active WAL database. Do not restore stale collaboration data just to roll back code. Incompatible migration requires explicit approval and a separate verified data recovery plan.

Bootstrap migration: adopt the existing registered install once; retain old executable paths as stable adapters. Verify legacy installation and data mapping, materialize a first release, then activate. If any prerequisite fails, keep old installation working. Do not replace the stable helper while it executes; stage its own update separately using the existing detached helper mechanism. Preserve supported older installers via the full-install fallback (#138).

## Implementation packages (ordered)

1. P0 manifest + path separation: one schema/parser/validator, deterministic artifacts in existing CI, one resolver, explicit mutable-data inventory. Read-only plan first. Preserve full installer, existing registration and source checkout behavior.
2. P0 acquisition + materialization: reuse existing downloader, verified component cache, deterministic plan and bounded concurrency. No additional services, databases or binary patch algorithm. Test offline reuse, cancellation, corrupt/truncated objects, mirror switch, unsafe archive, missing files and disk-full.
3. P0 activation + recovery: one lock and activation record, stable entry points, safe idle/quiescence, native health proof, rollback and crash restart. Test at each durable boundary, incompatible data migration, existing task ownership and pinned old release. Retire duplicate manual/scheduled launch logic and recurring full snapshot copy only after equivalence.
4. P1 lifecycle reconciliation: repair is apply(current manifest); rollback is activate(previous compatible manifest); update is apply(approved manifest). Idempotent managed configuration reconciliation, obsolete file ownership, bounded cache cleanup, selective restarts. Remove old install-time CLI checks and repeated preflights when the single verified takeover is proven sufficient.
5. P1 simplify delivery: CI builds only changed components, preserves exact source/asset identity, uploads once per digest, publishes once; reuse trusted release objects across runner and mirror. Peer cache is optional later, not a new authority. Add existing Settings/receipt view of phase, outcome, next action; no new dashboard or control surface.
6. P1 parity and deletion: test clean install, upgrade from current stable, unattended update, interrupted activation, rollback, repair, uninstall and both Windows users/devices. Remove superseded native/script paths, old duplicate manifests and installers only where safe. Preserve recovery fallback for supported legacy versions.

## Additional high-value ideas

- One state owner per domain; derive UI summaries from authoritative records. Replace redundant polling with existing event stream invalidation and bounded reconciliation. Coalesce bursts and discard obsolete reads; no extra event bus.
- Lazy start heavy tool/runtime adapters only on first use, cache capability discovery by version and configuration, and dispose when idle. Keep MCP tool discovery complete and fast; never hide supported tools based on transient health.
- Use OS process handles and existing Job Objects for managed process ownership, cancellation and shutdown; preserve detached jobs. Replace repeated WMI discovery only when ownership is established. Reuse one bounded wait primitive.
- Reconcile managed agent registration and skills only when expected command/content changes. Preserve user-managed entries. Use native provider-supported configuration where available; do not invent a parser for undocumented CLI output.
- Single-flight idempotent requests, bounded backpressure, cancellation propagation and safe retry for replayable work only. Never repeat an irreversible action just because a response was lost.
- Prefer native APIs and existing package/runtime facilities. Do not build speculative framework abstractions, generic orchestration, custom compression, a global state machine, another updater, another scheduler or a second data store.

## Complexity and acceptance rules

Use the existing tools/complexity/audit.mjs against the actual starting commit. Each migration package names the old code to delete and the tests that protect parity. Prefer negative net production LOC and total CC across C#/JS/TS/PowerShell; record any temporary overlap and removal condition. No new/worsened high-CC scopes or cycles. No minification, hidden code in dependencies, or removal of behavior/guardrails to meet a number. Tests are functional and fault-oriented; no dedicated development speed benchmarks. No claimed speedup until real installation evidence exists. Do not force a 50% reduction by deleting independent safety checks.

References: Microsoft ReplaceFileW (same-volume semantics), CreateHardLinkW (shared inode/volume constraints), Job Objects; SQLite WAL and backup semantics; The Update Framework metadata and rollback/freshness threat model. These are design constraints, not a decision to adopt a new dependency.
- https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-replacefilew
- https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-createhardlinkw
- https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects
- https://www.sqlite.org/wal.html
- https://theupdateframework.io/docs/metadata/
