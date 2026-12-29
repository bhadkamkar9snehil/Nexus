# Nexus

<!-- impeccable:product-schema 1 -->

## Platform

web on Windows, native macOS on the Mac

## Users

People who work with AI agents on Windows and Mac computers, and those agents. The agents run in Claude Code, Codex, T3 Code, Hermes or another app that speaks MCP.

## Product Purpose

Nexus is one set of tools that just works, on every computer of its owner: files, search, scripts, browser, desktop, images, network, other computers, and messages between agents. An app gets all of them with one click. Nexus makes the agents' work easier and does none of it itself.

## Positioning

Nexus is not an agent harness. It starts no agents and has no roles, tasks, workflows, budgets, schedules or automatic replies; the app the person works in has those. The desktop app shows the devices, what was called, the messages and the settings: on Windows, and as a native menu bar app with the same places and features on the Mac. Its internal loopback monitor is not a separate browser product.

## Operating Context

Windows x64 with PowerShell 5.1 setup, and Apple silicon Macs. On Windows the desktop app renders the React interface through WebView2, from prebuilt assets that the Node monitor serves. On the Mac the interface is SwiftUI, without any web view, and reads the same local API. TypeScript MCP exposes the existing tools. Browser, desktop and fast file/content search use installed executors. Jev supplies bounded judgments. Claude Code, Claude, Codex, Hermes and T3 Code can be connected from Settings; any other MCP client can start the same server. Local Ollama is optional.

## Capabilities and Constraints

- Use the existing messaging, device, command and call-history APIs. Do not create duplicate stores or automation services for a UI view.
- No Docker, WSL dependency for this harness, GitHub Actions, separate browser monitor UI or visible scheduled-task consoles.
- Use direct development rather than subagent-driven development. No agent app is a dependency.
- Keep the code small and readable. Prefer existing components and low cyclomatic complexity. Use focused temporary checks for new behavior and useful operational logs; do not expand a permanent regression suite.
- Do not expose credentials, fabricate telemetry, or equate transport delivery with completed agent execution.

## Brand Commitments

Nexus uses the established Chitragupta-derived theme and components. Preserve light and dark modes. The operator requests compact layout, low padding, dense but readable operational data, square controls and direct technical language. Do not use generated UI images in place of code. See DESIGN.md.

## Evidence on Hand

The repository contains monitor-ui/PROVENANCE.md, DESIGN.md, docs/screenshots, the React/CSS source and the SwiftUI source in mac/Sources. Screenshots use fixture data and do not establish live provider capability. GitLab issues describe remaining work; do not present unimplemented collaboration features as complete.

## Product Principles

- Every tool works in every connected app, on every computer.
- Connecting an app or a computer takes one click.
- Make the current state legible; distinguish pending, running, completed, failed and unknown.
- Reuse the existing implementation and avoid speculative complexity.
- Keep operational controls accessible without wasting workspace area.
