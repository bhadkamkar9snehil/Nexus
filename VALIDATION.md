# Validation and acceptance

## Fast updates and builds: 2026-12-26

Measured on the desktop runner (Ryzen 5 2600, NVMe, Windows Defender on).

| Step | 1.41.1 | Now |
| --- | --- | --- |
| Files in the package | about 10,600 | 1,121 |
| Update, from saving the old version to verified monitor | 5 min 10 s | 16 to 24 s when few files changed; 48 s when every file was rewritten |
| Full installer build, without upload | 82 s | under 40 s |
| Merge check | 39 s | 19 s |

The first update from an older version still saves its thousands of files and removes them once. After the timed updates, every installed file matched `payload.sha256`, the managed monitor was healthy and setup reported no warnings. The self-tests cover unchanged-file detection, removal of old files, keeping user files, refusal of paths outside the installation, and a damaged saved version that must not be reused. The headless suite ran against the packed libraries. A rollback after a real failed installation was not exercised.

## Native Mac app, MCP additions and Safari (#170): 2026-12-29

Checked on a Mac with Apple silicon and macOS 27.3. No Windows installation was tested in this round; the Windows pages, desktop app and installer have no source changes.

- All pages are SwiftUI, compiled with the command line tools alone. They were looked at with made-up data in light and dark, and clicked through in the installed app with real data. An update from one test build to the next took 28 s.
- With the window closed, the app used 0 % processor time, and app and service together 130 MB.
- Labels, structured answers, approvals and the MCP Apps view were tested through a real `shared_jev` process with a 2026-07-28 client and a 2025-era client: declining left the process running, approving ended it. The view was drawn in a sandboxed frame that plays the client, in light and dark and at 340 and 640 pixels.
- Safari: `safaridriver --mcp` was started through Nexus and stopped with the connection. Its answer that remote automation is off arrives with the steps to turn it on. The page actions were tested against a stand-in server only, because that setting belongs to the user.
- Idle use, found after 1.48.0: a Windows computer on 1.47.1 asked about 248 stored messages every 30 seconds, wrote every answer to its database although nothing had changed, and each write woke all nine Nexus processes there. One of them used about 40% of a core and seven about 28% each. From 1.48.1 an answer without news is not written, changes that keep coming wake a service at most five times in five seconds, and a computer that is asked keeps one connection for the whole batch (158 ms to 16 ms of processor time for 231 questions). Six watching processes on a Mac went from 97 to 9 runs each in 13 seconds.
- The asking itself is gone in the version after 1.48.1. Two complete sets of background services exchanged 60 messages over HTTP and then stood idle for 40 seconds. Both on 1.47.1: 60 requests, sender 1.31% and receiver 0.37% CPU. Both new: 0 requests, 0.18% and 0.06%. A sender on 1.47.1 still asks a new receiver, which then uses 0.13%.
- Mac notifications after 1.48.6: messages reached the app, but macOS had notifications switched off for Nexus and the app ignored that answer. It now checks when it starts and when it comes to the front, and Messages and the menu offer the switch.
- Mac window after 1.48.5: a window opened by the installed app was in front but not active, so sidebar clicks opened nothing, and it could not go full screen. Both came from leaving the Dock at every opening, which is needed only over another app's full screen. With the real window code started by launchd, five of five clicks now open their page in 53 to 132 ms, and full screen turns on, survives opening Nexus again and turns off, also when Nexus was opened over another full-screen app.
- Open window after 1.48.4: background use on the office laptop was gone, but the open Windows window still read every page again each 2 to 5 seconds, which cost the service about 2.6% of one core. The service now tells the window of a change. With made-up data an idle Home page went from 69 to 8 requests in 40 seconds, a new message showed after 0.18 s instead of up to 2 s, every page still opened, and the notice for a stopped service appeared and cleared by itself.
- Idle use after 1.48.3: services no longer look again for 30 seconds after each change, and every process keeps one database connection open. On the office laptop opening and closing took 1.9 ms and a query on an open connection 0.03 ms. Two complete sets of background services, 40 idle seconds: sender 1.32% to 0.01% CPU and 246 to 9 wakeups, receiver 0.31% to 0.01%. With three messages arriving: 1.42% to 0.19% and 1.04% to 0.08%. Three processes on one database missed 0 of 60 changes on macOS (worst 38 ms) and on Windows 11 (worst 250 ms).
- Found while installing 1.48.2 on a Mac: two update runs shared one download file, one removed it, and Nexus then left that version alone for a day. The update lock now covers the download too, so a second run stops at once.
- Not tested: VoiceOver, pairing two computers from the Mac window, and approvals or views inside a particular chat app.

## Terminal retention for issue #90

The Windows regression test fills an isolated registry with recent records, starts a real CMD process through Nexus, and checks that only the oldest completed record is moved to the archive and its output is preserved. A newer completed record and the active record's output remain accessible.

## Compiled setup backend

The package builder publishes the self-contained .NET 10 setup executable and runs its Windows self-test before packaging. Inno invokes it for preflight and provisioning. Desktop Settings and the packaged ZIP entry point invoke it for repair. The helper queries Task Scheduler and Windows process metadata directly, binds monitor health to the PID actually listening on the port, and validates bundled files before repair stops the monitor. The installed monitor's existing runtime host is a separate component.

On Windows, an isolated compiled Inno fixture transferred a real scheduled task, retained its XML backup, and verified the replacement managed HTTP monitor. Repair rejected a corrupt package lock without stopping that monitor and restarted it after the file was restored. Preflight also rejected a live unrelated TCP listener and reported its actual PID. Fixture names, ports, and optional integrations were isolated from the production installation. Live cross-account elevation and rollback after an actual failed installation remain unverified.


## Windows PowerShell installer environment for issue #35

An Inno installer launched from PowerShell 7 inherited module paths that caused Windows PowerShell to fail at `Get-FileHash`. Setup and takeover now use the Windows PowerShell system module directory. The isolated Inno upgrade then passed on Windows using a real running scheduled task and a fixture HTTP monitor. It verified the new task and monitor root after provisioning and retained the previous task backup. Optional integrations used stubs and the fixture used its own task name and port.
## Everything-first file search — 2026-12-24

On a Windows laptop with 6.1 million indexed entries, `find_files` returned correct whole-drive, folder, folder-kind, relative-filter, regex, empty and uncovered-drive results through Everything 1.4.1.1032 and `es.exe` 1.1.1.40. With Everything stopped, Nexus started it. In one run a whole-drive search completed about 25 seconds after the first request. In another, the index needed longer than the 40-second wait, and `find_files` returned `warming_up` without searching. While it loaded, a search limited to one folder returned the correct files through `folder_scan`.

The live check exposed `es.exe` exit code 7 during loading. It is now treated as still loading, with a focused test. The `map_files` file listing matched the disk for an 11-file folder, including size and modified time; its Jev classification was not run. Installing Everything through Nexus and recovery after a long idle period were not tested.

## UFFS drive coverage for issue #16

On Windows, the MCP CLI returned zero matches with `coverage.state=indexed` for C and `coverage.state=uncovered` for D. The focused test also covers a loading drive and unavailable status. Index age and the cause of the earlier daemon outage remain unknown.

## Installer recovery guidance for issue #87

Task Scheduler access failures now include the task owner when available and instructions for an administrator retry from the intended Windows account. The takeover targets the root scheduled task, stores each backup under a unique filename, and restarts a restored task only if it was running before takeover. Manual repair verifies the bundled runtime before attempting takeover. The installer test fixtures cover permission error classification and preflight exit status. The real Inno Setup compiler accepted the installer definition with a minimal payload. The interactive installer retries the takeover helper with elevation when requested. The fixtures test the privilege gate and preflight exit codes. A live two-account upgrade, including UAC and rollback, remains unverified. A Task Scheduler fixture reproduces HRESULT 0x80070005 from Unregister-ScheduledTask and checks that takeover requests elevation and restarts a previously running task. It also injects a failure after task removal to confirm rollback restores the old task without starting a task that was already stopped. Preflight now checks that the reported PID owns the monitor port and refuses unrelated listeners before mutating the task. A compiled Windows fixture returned exit 7 before copying on preflight failure, exit 1 on provisioning failure, and exit 0 on provisioning success. The fixture used synthetic takeover and setup scripts and did not touch the installed monitor. A separate live Windows test created an isolated running Scheduled Task, exported and removed it through takeover, and confirmed a second invocation succeeded. The test found a transient PID record during shutdown. Takeover now waits for that record to disappear without stopping a process whose command line or owner can no longer be verified.

## Automatic update rollback safeguards — 2026-11-21

Automatic updates now require a verified previous Nexus installation, a running managed monitor, sufficient disk space, and a complete pre-update recovery snapshot. The snapshot saves executable files, dependencies, and the uninstall registry entry. It excludes private `secrets` and active log files. Snapshot file checksums and the registry checksum are checked before restoration. The installer never starts if the snapshot cannot be created.

If the new installer fails, the updater first checks whether the previous version remains healthy. Otherwise, it uses the saved ownership-checked takeover helper, restores the snapshot without deleting unrelated user files, imports the previous registry entry, reruns the previous setup, and verifies its monitor. The original installer exit code remains nonzero. The receipt records snapshot location and recovery status. Failed recovery keeps the snapshot for repair.

**Synthetic Windows acceptance:** A fixture updates and corrupts temporary Nexus files, simulates an installer exit code 5 and a missing monitor, then restores the prior files, verifies a simulated managed monitor, and checks the receipt. Separate tests verify snapshot checksums, wrong-root refusal and secret preservation. Windows takeover and registry actions in the integration test are mocked. These tests do not establish recovery on a real failed installation. The currently installed Nexus and user data remain unchanged. The newly installed updater must be present before this recovery path protects subsequent updates.

**Installed-source snapshot acceptance:** On the connected Windows computer, the recovery script copied the actual v1.18.2 installed directory into a temporary snapshot without stopping its managed monitor. The snapshot contained 569.82 MiB, passed manifest and registry checksum verification, and excluded the secrets directory. The temporary snapshot was then deleted. This validates snapshot creation against a real installed layout, but does not test an actual failed update or restore over a live installation.

**Snapshot retention:** After a verified successful update, the updater keeps the two newest unprotected recovery snapshots. Failed recovery snapshots receive a protection marker and are never removed by automatic retention. Tests confirm old snapshots are pruned while protected snapshots and unrelated directories survive.

## Installer destination and optional setup safeguards — 2026-11-21

The preflight now proves that the selected destination is writable before it stops the old Nexus monitor. It rejects drive roots, existing files and Git checkouts, and removes its test file after the check. An unrelated listener on port 8769 reports its process name and PID without being terminated. Interactive setup offers opt-in Chrome and UFFS installation; silent updates do not run either external installer. Existing verified monitor takeover rules remain unchanged.

**Local validation:** Windows PowerShell installer takeover and destination tests passed without stopping processes. The full `Test-Package.ps1` passed, including TypeScript, PowerShell syntax, and MCP discovery. The pinned Inno Setup compiler produced a small fixture installer successfully with the revised script. That fixture is a syntax/package check, not a real installation or clean-machine acceptance. This wave has not replaced the installed Nexus on any computer. GitLab branch validation, preview artifact checks, and live installation acceptance are separate release gates.

## Unattended installer diagnostics and verified monitor receipt — 2026-11-21

**Issue #60 increment:** The previous silent updater returned success when Inno Setup returned zero and the installed version matched, even if the monitor task was missing or port 8769 belonged to the wrong installation. A separate interactive install once returned exit code 7 without an Inno logfile. The updater now passes Inno Setup `/LOG` on every unattended install attempt, records its path in `%LOCALAPPDATA%\\Nexus\\auto-update.log`, and saves `%LOCALAPPDATA%\\Nexus\\last-install-receipt.json` with the target version, exit code, monitor verification state and diagnostic path. It requires a running `SharedHarness-Monitor` task and a responding, managed monitor whose root matches the registered installation before it returns success. It retries monitor health for a bounded period after setup.

**Failure tests:** A simulated installer error keeps its nonzero exit, a stale registered version fails, a missing task fails, a healthy monitor under another root fails, and a healthy matching monitor passes. These tests mock Windows setup and never alter the installed Nexus. The focused Windows/Node22 suite passed 12/12. The published v1.18.2 installer and original user files are unchanged by this development-branch test. This change is diagnostic and verification hardening; Dhaval's target-machine acceptance still requires its own receipt.

## v1.18.2 installed-layout package hotfix — 2026-11-21

The published v1.18.1 installer returned nonzero on a live v1.18.0 upgrade. It copied files, but setup failed in `Test-Package.ps1`: the check tried to parse `installer/Preflight.ps1`, although the install payload intentionally excludes the `installer` source directory. The v1.18.1 registry version was present while the monitor task and HTTP endpoint were absent. The revised check skips this one source-only script when it is not shipped, but continues to parse it in development/CI when it exists. The GitLab release job now also triggers for changes to `Test-Package.ps1`.

**Actual installed-layout acceptance:** A temporary copy of the corrected package checker was executed inside the installed Nexus v1.18.1 directory, without an `installer` subdirectory: TypeScript, monitor syntax and MCP catalog all passed. The actual installed `Setup.ps1 -NoBrowserAtSignIn` was then run with that corrected checker. It returned code 0 in 69.97 seconds, recreated `SharedHarness-Monitor`, and verified an HTTP-responding managed monitor at the installed root. Optional agent/skill duplicate-registration warnings did not abort setup. The temporary checker was removed and the original restored. This tests the exact previously failing setup path, not just a source worktree.

The v1.18.2 installer still requires publication and a new clean in-place upgrade receipt; user-specific Windows policy and unrelated process ownership cannot always be repaired automatically.

## Installer failure-path patch acceptance — 2026-11-21

The urgent patch includes the existing v1.18.0 takeover helper and fixes three observed updater failures: private GitLab access dependency, false installer success, and first-host curl failure aborting fallback. It also retries the monitor takeover once, preserves the detailed error, and gives interactive recovery steps. Inno Setup's `GetCustomSetupExitCode` now reports a nonzero status when post-copy setup fails. The **actual Inno Setup compiler** successfully built a minimal v1.18.1 fixture using these installer scripts. A separate Windows fixture proved both actionable preflight failure and successful continuation, without terminating live processes. `Test-Package.ps1` parses the updater and preflight scripts on every CI validation. A complete real-machine upgrade is still required; none of these checks proves that all environmental failures can be repaired without user action.

## Nexus v1.18.0 post-release updater defects — 2026-11-21

GitHub v1.18.0 is published with a Windows installer, SHA-256 digest and matching source files. Publication is not proof of installation on Dhaval's or Mahesh's computer. The connected desktop reports installed v1.17.1 with a running Nexus monitor and a saved GitLab token. The installed updater's read-only check discovered v1.18.0 and returned `action=install, reason=quiet moment`. No in-place upgrade success was observed.

**Issue #60 patch, branch `fix/nexus-auto-update-60` (not released):** The v1.18.0 updater logs installer exit code 5 but exits 0 from its one-off scheduled task. The patch propagates the actual installer exit code, fails on launch errors, and checks the registered installed version after exit code 0. The existing v1.18.0 worker also depends on private GitLab release access; the patch prefers a public GitHub release with matching SHA-256 in release notes and asset digest, and uses GitLab as a fallback. Public download paths must match the exact Nexus GitHub repository, version and filename. The updater never sends a GitLab token to GitHub.

Tests simulate failed/successful installer processes and stale registered versions without running any installer. Tests also cover GitHub release metadata without a private token and mismatched digests. A live **read-only** query to GitHub's public releases API, with no GitLab token, selected v1.18.0 correctly. A later real update attempt from the installed v1.17.1 copy failed before installation: `curl.exe` could not connect to the first Tailscale GitLab host (`100.110.236.122:8080`). Under Windows PowerShell with `ErrorActionPreference=Stop`, curl stderr raised a terminating `NativeCommandError`, so the updater never tried the second host. The patch uses `Invoke-NexusCurl` to handle native exit codes without a PowerShell abort and bounds host connection timeouts. A targeted test exercises a failing first curl address followed by a successful second source. On Windows with Node 22.22.0, `Test-Package.ps1` and **213/213 headless tests passed**. The real attempt stopped before the installer ran; the installed copy remained v1.17.1. This patch still needs new branch CI, review, a patch release and actual in-place machine acceptance.
## Hermes catalog compatibility preflight — 2026-11-21

Feature branch `feat/nexus-hermes-compat-63` (based on published GitLab main v1.18.0), not merged. Added a read-only Hermes catalog and plugin directory scanner in `jev-use/hermes-compat.ts`, six security/format tests, and a pinned YAML 2.8.2 parser dependency. Source and compatibility limits are documented in `docs/HERMES-COMPATIBILITY.md`.

The real official catalog returned 2,514 entries. Preflight accepted 2,510 structural records, rejected four, recognized two removal records and marked 393 accepted entries as explicitly lacking Windows support. This is **not runtime compatibility or proof that plugins can install**. No third-party plugin code was executed and no catalog plugins were installed. Native Python, portable, MCP, skills, and Desktop packages are classified for later adapters.

Pinned Node v22.22.0 checks: `Test-Package.ps1` passed (including exact Nexus takeover safety tests), TypeScript check passed, and **212/212 headless tests passed**. Live GitLab branch CI remains to be validated after push. No release or installed version changes occurred.

## Nexus browser, plugin and CI branch validation — 2026-11-21

Development source: GitLab feature branch `feat/nexus-tool-registry-49`; no merge to `main` and no release. The branch contains the typed tool registry, browser read-only extraction, HTTP-first scraping, plugin capability contracts, the optional Firecrawl v2 adapter, and branch-only CI. Neither Firecrawl nor any plugin is installed or enabled by these commits.

Tested locally from the feature worktree on Windows with verified Node v22.22.0, matching the CI runtime version. Before the compatibility fixes, the headless suite had 200 passing tests, two event-subscription failures caused by a transient Windows `EPERM` rename, and one cancelled plugin timeout test. Event subscription reads and atomic replacement now retry bounded transient file locks; the plugin timeout uses a referenced timer with cleanup. After the fixes, all 203 of 203 headless tests passed and `Test-Package.ps1` passed. The unrelated interactive application-restart test remains a separate pre-release requirement.

The B19CL3PC feature-branch pipeline for `e4472fc` reported success on 2026-11-21. It ran for 4 minutes 57 seconds according to Nexus webhook timestamps. GitLab job traces and preview artifacts could not be inspected without authentication, so installer integrity was not independently confirmed. The GitHub repository updates only after the approved GitLab `main` release, not feature previews. No installed device was changed.

**CI controls in the next feature commit:** Superseded branch jobs can be cancelled. The `main` release job cannot. Local `CI-Validate.ps1` completed on verified Node v22.22.0 in **77.25 seconds**: npm restore 19.50 seconds, `Test-Package.ps1` 28.62 seconds, and 203 headless tests 29.06 seconds. It produced JUnit XML and a JSON phase report with zero failures. The new `CI-Preview.ps1` checks source ZIP structure and both package SHA-256 hashes and records elapsed time. Branch CI must still verify these scripts on B19CL3PC before their timing or report delivery is accepted. After adding a pipeline-duration summary regression test, the complete Node 22 headless suite passed **204/204**, and `Test-Package.ps1` passed again. CI soft targets are 120 seconds for validation and 480 seconds for preview packaging; the jobs emit warnings rather than fail for target overruns. The GUI restart test remains outside headless CI and is a release gate.

## Browser read-only acceptance probes — 2026-11-21

Tested the feature-branch `browser_read_page` directly with Node v22.22.0 and an existing Playwright Chrome session. A JavaScript-generated fixture returned rendered Markdown, a table, the page language, retrieval time, and stable content hashes across 100-character pages. Sensitive synthetic URL query values were redacted. A stale `expected_sha256` returned `content_changed`; the browser page retained its original JavaScript state after reads. A separate local HTTP fixture used an HttpOnly authorization cookie and a redirect to a protected page. Nexus read the protected page from the existing authorized session, retained code/list content, and did not expose the cookie in the result. Both fixture browser sessions and the temporary server were closed after testing. A third fixture with no title and a form returned visible content but not form values; a post-read browser check confirmed the form remained present and unsubmitted (`forms=1`, `submitted=0`). That session was also closed.

The tests exercise read-only extraction only. A separate positive smoke test called `browser_read_page` through the full `cli.mjs` and shared MCP server using Node v22.22.0. It returned `# Tool path live` from an existing Chrome session with exit code 0 in about 3.1 seconds. The new branch validation also tests a deterministic missing-session response through the same MCP path. The complete revised `CI-Validate.ps1` passed locally with 206/206 Node 22 tests. Phase times were npm restore 19.03 seconds, package checks 28.97 seconds, actual MCP tool call 4.56 seconds, and headless tests 28.94 seconds, for 81.56 seconds total. These tests do not prove browser behavior on arbitrary third-party login systems. The full headless suite includes pagination, input validation, session-not-found, and lock-contention checks. The GUI restart acceptance remains separate.

## Local browser text — 2026-11-18

On the owner's Windows laptop, `Setup-LocalText.ps1` configured an existing Ollama installation with `qwen2.5:1.5b`. The CDP browser filled a local fixture with the requested text and returned an answer from a public example page. A small local model initially misclassified requested answers during review; the local path now asks Jev separately whether the answer is supported and complete and rejects low-confidence or invalid results. These are bounded probes, not proof that every page or answer is correct. The Ollama installation itself and the setup on a clean teammate machine have not been verified.

## Dhaval installer upgrade: monitor takeover — 2026-11-21

Historical PowerShell implementation. Current installer preflight and repair use `Nexus.Setup.exe`. See the [state ownership audit](docs/STATE-ENGINE-AUDIT.md) for the native takeover boundary.

Dhaval's Nexus Harness **v1.17.1** screenshot shows that Inno Setup stops before file copy because another installation owns `SharedHarness-Monitor`. The previous `installer/Preflight.ps1` deliberately rejects a different monitor folder. The feature-branch fix adds `Nexus-Takeover.ps1` to the installer and payload. Inno extracts it before copying, and `Setup.ps1` uses the same helper when repairing manually. It verifies current-user task ownership, a known Nexus monitor process and exact Nexus executable/script paths. It backs up the prior scheduled task XML under `%LOCALAPPDATA%\Nexus\installer-migrations`, removes the old monitor task, stops recognized Nexus desktop, monitor and MCP processes, waits for port 8769 to become free, and then continues setup. It never stops generic Node, PowerShell or another process that merely listens on port 8769. Prior installation folders and user data are not deleted.

Safety tests dot-source the helper's pure process/task-identity functions without stopping anything. A read-only live Windows check exposed two ownership differences: `Win32_Process.GetOwner()` returns `User`, not `UserName`; Windows Task Scheduler can store an unqualified username (`Admin`) rather than `DOMAIN\Admin`. The helper now uses the correct CIM field and resolves the task principal to the current user's SID. Read-only probes confirmed the owner, monitor PID and exact running `monitor.mjs` path on the connected desktop. Windows PowerShell syntax parsing, `Test-Package.ps1`, the headless unit suite and a preview installer build must pass before accepting the change. **Dhaval's computer is not connected to Desktop Commander**, so the specific in-place upgrade has not yet been tested on his machine. A feature-branch preview is not a production release; GitLab main and automatic updates remain unchanged.

## Desktop installer assembly

Publishing the WPF project directly into its source staging directory's parent can produce an assembly containing only the generated application class: the executable runs without opening a window. `Publish-Desktop.ps1` publishes outside the source tree, validates the assembly's `App.OnStartup`, `MainWindow` and `SettingsWindow` metadata, and validates the copied installer payload again. The desktop CI job exercises the same script. This static check does not replace a Windows UI launch or fresh installer acceptance test.

For MR !30, pipeline 431's desktop-build job passed. Its validate job 914 failed the existing Windows loopback ping-discovery test with a timeout on AUTOSRV02; 124 of 125 tests passed there, and all 125 passed locally. The runner timeout remains uninvestigated.

## Current operating upgrade — 2026-11-13

Tested on the owner's Windows11 x64 laptop. This is not clean teammate-machine acceptance.

| Check | Observed result |
|---|---|
| PowerShell5.1 managed start | Hidden long-running task host starts the HTTP server |
| Duplicate launch | Start reuses the current PID |
| Intentional stop | Owned host/server stop without immediate recovery |
| Unexpected server exit | Controlled process kill recovered in5.1s; repeated twice |
| Browser launch suppression | Per-logon marker unchanged across recovery |
| Task ownership | SharedHarness-Monitor remains Running while the host waits for Node |
| UI desktop/mobile |1600×1100 and390×844, no horizontal document overflow |
| Themes | Light/dark, accent change and collapsed/expanded navigation passed |
| Recent runs | Internal scroll, sticky filters, sorting controls,10/20/50 pagination and readable details |
| Filter checks | Status, duration, text and clear/reset tested; per-column controls present |
| Capabilities | Current ten-tool catalog, categories/search and readable parameter table |
| Runtime health | Six named component panels; no raw JSON; idle search and unverified provider states distinct |
| Disconnect | Injected runs503 displayed reconnect state; restored connection recovered |
| HTTP boundary | POST403 and unknown asset404; loopback Host validation retained |
| No raw product panels | No preformatted JSON/schema dump on overview, tool, health or usage views |
| Reference/unit suite |114 tests passed; includes latency percentile interpolation test |
| Server/UI TypeScript | Passed |
| PowerShell parser | Monitor, runtime inspector, skill installer and Setup passed |
| Skill validation | Official quick_validate.py passed; installed for both local agents |
| Mechanical UI detector | No findings |

Screenshots in docs/screenshots are actual rendered captures and are linked from README with relative URLs. They contain recorded tool metadata only. The browser plugin was unavailable; installed Playwright/Chrome performed rendered QA. Supplied before-state references are archived and indexed in GitLab root/ui-reference-images.

### Recovery finding and correction

The original monitor was absent after an overnight reboot because it had only a foreground launch and no sign-in task. The first source fix added sign-in startup. In this upgrade a controlled crash showed that Task Scheduler's configured failure retry alone did not recover within90s. That setting is not treated as proof of recovery.

The verified implementation uses the existing hidden PowerShell host to wait for Node to exit, then restart after3s, up to999 exits. No extra watcher process was added. Stop terminates the owned host/server. Task Scheduler owns the host at sign-in; the default browser opens once per boot/logon/session marker, not after every server recovery. Two controlled server kills each recovered in5.1s. No actual reboot or crash of the host itself was performed; availability remains bounded by Windows, user sign-in and the retry limit.

### Observability scope

The monitor reads a256KiB metadata tail, up to500 calls. UI polls calls every2s; read-only component observations are cached30s. Internal health status probes suppress their own agent-run events. Explicit agent status calls are still recorded. Earlier events that came from the old monitor cannot be retroactively identified and are retained rather than guessed away.

Health distinguishes server reachability, managed startup, Cua daemon status, installed browsers/dedicated CDP observations, UFFS/broker state, Jev credential enrollment and global MCP registration. It does not perform a paid Jev request, UI action or authenticated agent task. Unknown measurements are not reported as zero. The usage estimate is not a billing statement.

## Established executor baseline

These results are historical and were not rerun merely for a UI change:

| Synthetic Jev decision fixture (2026-11-12) | Result | MCP elapsed | API requests |
|---|---|---:|---:|
| Folder-name request → file_lookup | Pass |706ms|1|
| Invoice excerpt over photo | Pass |389ms|1|
| Expired-session401 classification | Pass |270ms|1|
| Calculator2+2 evidence accepted | Pass |334ms|1|
| Login screen does not prove saved invoice | not_satisfied |343ms|1|

Model was jev-1.14.0. Initial missing shared candidate/category context was fixed and regression-tested. Exact model probabilities are not asserted. Browser form actions, Chrome/Edge auto-launch, Calculator action and named Playwright warm reuse passed in earlier probes; see the corresponding GBrain records. They do not prove sign-in persistence or arbitrary app capability.

## Release acceptance

For each deployment: build from the merged source, verify extraction using bundled Node without global Node/npm, verify required assets/skills/guides and runtime hashes, exclude private state, upload ZIP/checksum, then compare the registry SHA256/size. The GitLab pipeline and release records are authoritative for publication status; do not infer them from a local file.

## Source setup reliability — 2026-11-13

An isolated source worktree restored its dependencies in staging, completed the package check, and then reused its recorded lockfile on a second install. The Windows install-safety test checks that unverified existing dependencies are preserved and that a matching lock is reused. The active installation and its monitor task were not replaced. This does not establish a fresh-machine or post-reboot acceptance result; a release ZIP must still be built and verified from merged source.

The owner authorized GitHub Nexus publication on 13 November 2026. GitLab remains the development and CI upstream; README screenshots use relative links on both hosts.

## Remaining boundaries

- Clean-machine installation/elevation, user-specific permissions, real authenticated Codex/Claude task invocation and lab-app signed-in persistence need destination acceptance.
- Native/legacy-CDP cross-agent arbitration is incomplete; serialize those requests. Playwright named-session locks provide a separate bounded contention check.
- Desktop controller requires usable accessibility controls. No integrated visual fallback or general plan/recovery executor is shipped.
- Jev outcome checking judges supplied evidence; it does not independently inspect an application.
- UFFS metadata and bounded text retrieval are not exhaustive content search or PDF/Office/OCR extraction.
- Source changes were validated without upgrading third-party engines. Playwright CLI's pinned alpha dependency remains disclosed.

## Terminal and process tools — 2026-11-20

An isolated source worktree reproduced a paging defect where a line completed after a partial read was skipped by the returned cursor. The focused regression failed before the correction and passed afterward. On the laptop, the full suite passed 135 tests and Test-Package.ps1 passed after the correction. Windows runner validation and release remain pending. Oversized individual lines are truncated and cannot be paged by character offset.

The output-cap test later reproduced a dead worker with its last state still marked running. Temporary diagnostics captured a Windows `EPERM` on atomic state-file replacement during concurrent reads. The worker now retries transient sharing failures for up to two seconds for state and output replacement; ten focused concurrent-read runs passed locally. The diagnostic output was removed; Windows CI and installed-runtime acceptance remain separate checks.

External process termination now requires the start identity observed in `list_processes` and verifies it with the image name using the same Windows handle used to terminate. A synthetic child with a deliberately stale identity was previously terminated; the regression now rejects it, including a direct check of the handle-level guard. A matching synthetic child can still be terminated. Managed-session process-tree and client acceptance require separate checks.

The desktop catalog was tested in an isolated loopback monitor: all seven Terminal tools and the required termination identity were visible, session data contained only the documented metadata, and the rendered smoke checks passed at desktop and mobile sizes in light and dark themes. The session panel reports registry state, which can be stale after an unexpected worker exit. The monitor remains read-only and does not execute the tools.

The Nexus terminal batch adds seven managed MCP tools to the Windows source checkout. The full local regression suite passed 134 of 134 tests. `Test-Package.ps1` passed source TypeScript checks, monitor and terminal-worker syntax, PowerShell parsing, and MCP tool discovery. Focused Windows checks covered output paging and eviction, interactive input, CMD, PID-name validation, managed session termination, and a session that remained accessible after the original MCP client disconnected. These checks used separate test directories and did not replace the installed Nexus application.

The implementation uses detached per-session workers with retained output. It does not provide a PTY or an operating-system sandbox. Windows credentials and permissions remain those of the logged-in user. GitLab CI, release package extraction, and installation on a separate machine require independent verification. Existing monitor screenshots are unchanged because the new source has not been deployed.

## Application restart live check — 2026-11-21

On the updated branch, a Windows Forms fixture that refuses window close was quit with Ctrl+Q and relaunched with its original arguments. The background shortcut reported an unverified effect, so the supervisor waited for exit and retried in the foreground. After merging the current tool registry changes, package checks passed and the serial suite passed 213 of 214 tests; the event-delivery test was blocked by missing OpenSSL on this laptop. The desktop shortcut fixture failed once in the parallel suite while other tests shared the Windows session, then passed serially.

The first Codex desktop restart attempt requested a graceful window close. The window closed but the original `ChatGPT.exe` process stayed alive, so the independent supervisor recorded `failed` after its 30-second timeout and did not relaunch. Codex's File menu identifies Ctrl+Q as its application quit command. A later live test of the updated branch returned `restarted`: the original PID 12056 exited, the new PID 1980 opened a Codex window, and this session and `shared_jev` resumed. That live process had no arguments to restore; argument preservation was verified by the fixture above. The relaunched app displayed a different chat, so automatic restoration of the selected chat was not verified.

## Consolidated dev branch — 2026-11-29

All existing GitLab branch tips are integrated or explicitly reconciled against their newer implementations. The release gate stays manual. Shared atomic JSON persistence and reported-token accounting replace duplicate implementations; the CI reconciliation and dispatch boundaries remain separate. Complexity gate: zero new/worsened high-CC scopes and zero new cycles. JS/TS total CC 11869 -> 11849; maximum scope 74 -> 70; scopes above 50: 8 -> 7. Source LOC 21940 -> 21963; not a LOC reduction. Production package passed. Focused existing suites: 42 passed, 3 failed, 1 skipped. Both chat-batch failures and the catalog hash mismatch reproduced identically on pre-consolidation e55be4e. No expectations were weakened. These existing defects remain open for their issue scope.

## Idle resource use — 2026-12-26

Measured on one Windows 11 computer with the bundled Node runtime, one client connected and idle, before and after on the same day. The handshake and the 78-tool catalog are byte-identical apart from the version.

| Measurement | Before | After |
| --- | --- | --- |
| `shared_jev` private memory per client | 169.5 MB | 36.4 MB |
| `shared_jev` startup CPU | 2.55 s | 0.61 s |
| `shared_jev` time to handshake | 1.57 s | 0.52 s |
| Monitor modules loaded, private memory | 45.2 MB | 22.1 MB |

The server stays running: no idle stop and no wake delay. A hidden desktop window is suspended and stops using CPU, but WebView2 keeps most of its memory. Reopening took about 0.25 seconds. The bundled Cua Driver is third-party and unchanged.

Source tests: 348 run, 340 passed, 7 skipped, 1 failed. The failure (fleet profile persistence) also occurs on the unmodified base commit. The 51 tests that launch the server also passed against the compiled copy.
