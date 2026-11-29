---
name: Nexus
description: Compact desktop workspace for multi-agent coordination and harness operations.
colors:
  brand: "#4ceea8"
  background: "oklch(0.975 0 0)"
  foreground: "oklch(0.2 0 0)"
  canvas: "oklch(0.945 0 0)"
  surface: "oklch(1 0 0)"
  surface-2: "oklch(0.965 0 0)"
  surface-3: "oklch(0.925 0 0)"
  muted-foreground: "oklch(0.42 0 0)"
  subtle-foreground: "oklch(0.52 0 0)"
  border: "oklch(0.9 0 0)"
  border-strong: "oklch(0.82 0 0)"
  warning: "oklch(0.52 0.13 60)"
  destructive: "oklch(0.57 0.2 25)"
  dark-background: "oklch(0.235 0 0)"
  dark-foreground: "oklch(0.96 0 0)"
  dark-canvas: "oklch(0.18 0 0)"
  dark-surface: "oklch(0.215 0 0)"
  dark-surface-2: "oklch(0.25 0 0)"
  dark-surface-3: "oklch(0.29 0 0)"
  dark-muted-foreground: "oklch(0.74 0 0)"
  dark-subtle-foreground: "oklch(0.64 0 0)"
  dark-border: "oklch(0.275 0 0)"
  dark-border-strong: "oklch(0.36 0 0)"
  dark-warning: "oklch(0.83 0.13 80)"
  dark-destructive: "oklch(0.7 0.17 25)"
typography:
  collaboration-heading:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  collaboration-body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    lineHeight: 1.5
  collaboration-label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    lineHeight: 1.4
  collaboration-metadata:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
  metadata-small:
    fontSize: "11px"
  body:
    fontSize: "15px"
  title:
    fontSize: "17px"
  metric:
    fontSize: "18px"
  heading:
    fontSize: "22px"
  display:
    fontSize: "28px"
  identifier:
    fontFamily: "GeistMono, ui-monospace, monospace"
rounded:
  square: "0px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "14px"
  2xl: "18px"
spacing:
  unit: "4px"
  compact: "8px"
  normal: "12px"
  spacious: "16px"
components:
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.square}"
    padding: "8px"
  button:
    rounded: "{rounded.square}"
    height: "36px"
    padding: "0 12px"
  button-small:
    rounded: "{rounded.square}"
    height: "32px"
    padding: "0 8px"
  navigation-rail:
    width: "48px"
  workspace-header:
    height: "40px"
  workflow-progress:
    height: "16px"
---

## Overview

Retain the Chitragupta visual system. Source provenance: [monitor-ui/PROVENANCE.md](monitor-ui/PROVENANCE.md). View behavior, measured layouts and reference evidence: [monitor-ui/operations-design.md](monitor-ui/operations-design.md). The existing palette and components are authoritative.

## Colors

Token source: [monitor-ui/upstream/globals.css](monitor-ui/upstream/globals.css). The user selects one accent via Settings; --brand drives theme-relative signal, success and focus colors. The frontmatter records fixed values, not the dynamic derived colors. Use semantic tokens in both themes. Unknown, idle, attention, failure and success must remain distinct through text, not color alone.

## Typography

The collaboration roles are 16px heading, 14px prose, 13px operational label and 12px metadata. Shared text tokens range from 11px to 28px. The local fonts are Geist and GeistMono; use mono for identifiers and data where useful. Use tabular numerals for measurements. Do not shrink functional text below 11px.

## Layout

Use a 4px grid, flat surfaces and thin dividers. Conversations and Workboard use a 48px desktop navigation rail. Other views retain expandable navigation. Keep filters and table headers visible, use independently scrolling work regions and collapse inspectors at narrow widths. Preserve comfortable prose measure, accessible controls and horizontal containment.

## Elevation & Depth

Prefer a single thin border over nested cards. Use the existing semantic surfaces and shared pop/lift shadow tokens only where they serve a real overlay or control.

## Shapes

Square collaboration controls and panels. Retain documented shared radius tokens for existing components where required; do not introduce decorative pills or left accent rails.

## Components

Reuse Panel, IconTile, Button and SegmentBar. Sources: [monitor-ui/upstream/viz.tsx](monitor-ui/upstream/viz.tsx), [monitor-ui/upstream/button.tsx](monitor-ui/upstream/button.tsx). Panel headers have a 36px minimum height and 8px horizontal padding. The body uses 8px padding unless the list/table requires none. Use explicit text labels, focus states, concise message attribution, task goals as primary labels, and compact progress bars with recorded counts. Use actual recorded metadata or labeled observations. Missing usage/readiness is unknown, not zero. Distinguish reachability, transport, processing and execution outcome.

## Do's and Don'ts

- Preserve theme choice (l1.theme), local fonts and assets, keyboard focus, loading/empty/error/disabled states and reduced motion.
- Use existing native desktop controls and revision-checked APIs. Do not expose a separate browser UI or credentials.
- Rebuild static assets and inspect representative light/dark and narrow desktop layouts. Use fixture-only screenshots in docs/screenshots; no private task content or keys.
- Keep source provenance, no invented palette, no oversized metric heroes, no decorative gradients, no generated UI mockup instead of implementation.
