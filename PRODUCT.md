# Nexus

<!-- impeccable:product-schema 1 -->

## Platform

web on Windows, native macOS on the Mac

## Users

The operator and engineering teammates who coordinate agents across Windows and Mac computers. They use Nexus to carry work from an instruction to an executed task and inspect its actual results.

## Product Purpose

Nexus provides a shared computer-use harness and a desktop workspace for multi-agent work. Users can address agents, exchange messages, delegate tasks, coordinate workflows, inspect execution and track evidence. Reduce the time from idea to implementation.

## Positioning

Use the same tools, communication and recorded work across supported agent runtimes and paired devices. The desktop app is the user-facing workspace: on Windows, and as a native menu bar app with the same places and features on the Mac; its internal loopback monitor is not a separate browser product.

## Operating Context

Windows x64 with PowerShell 5.1 setup, and Apple silicon Macs. On Windows the desktop app renders the React interface through WebView2, from prebuilt assets that the Node monitor serves. On the Mac the interface is SwiftUI, without any web view, and reads the same local API. TypeScript MCP exposes the existing tools. Browser, desktop and fast file/content search use installed executors. Jev supplies bounded judgments. Codex and Claude are established agent runtimes; Antigravity and optional Hermes are additional integrations, subject to actual availability. Local Ollama is optional.

## Capabilities and Constraints

- Use the existing messaging, fleet, workflow, task, delivery, consumption and observability APIs. Do not create duplicate stores or automation services for a UI view.
- No Docker, WSL dependency for this harness, GitHub Actions, separate browser monitor UI or visible scheduled-task consoles.
- Use direct development rather than subagent-driven development. Hermes is optional, never a core dependency.
- Keep the code small and readable. Prefer existing components and low cyclomatic complexity. Use focused temporary checks for new behavior and useful operational logs; do not expand a permanent regression suite.
- Do not expose credentials, fabricate telemetry, or equate transport delivery with completed agent execution.

## Brand Commitments

Nexus uses the established Chitragupta-derived theme and components. Preserve light and dark modes. The operator requests compact layout, low padding, dense but readable operational data, square controls and direct technical language. Do not use generated UI images in place of code. See DESIGN.md.

## Evidence on Hand

The repository contains monitor-ui/PROVENANCE.md, DESIGN.md, docs/screenshots, the React/CSS source and the SwiftUI source in mac/Sources. Screenshots use fixture data and do not establish live provider capability. GitLab issues describe remaining work; do not present unimplemented collaboration features as complete.

## Product Principles

- Reduce friction between the operator's instruction and useful work.
- Coordinate agents using explicit identities, tasks, dependencies and evidence.
- Make the current state legible; distinguish pending, running, completed, failed and unknown.
- Reuse the existing implementation and avoid speculative complexity.
- Keep operational controls accessible without wasting workspace area.
