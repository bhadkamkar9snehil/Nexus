---
name: Nexus
description: Compact desktop workspace for multi-agent coordination and harness operations.
colors:
  brand: "#4ceea8"
  background: "oklch(1 0 0)"
  foreground: "oklch(0.12 0 0)"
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

# Design

<!-- impeccable:design-map -->
Name: Nexus
Colors: brand #4ceea8, background oklch(0.975 0 0), foreground oklch(0.2 0 0), canvas oklch(0.945 0 0), surface oklch(1 0 0), surface-2 oklch(0.965 0 0), surface-3 oklch(0.925 0 0), muted-foreground oklch(0.42 0 0) (+17 more in the frontmatter)
Fonts: Geist (collaboration-heading, collaboration-body, collaboration-label, collaboration-metadata); GeistMono (identifier)
Spacing: unit 4px, compact 8px, normal 12px, spacious 16px
Radius: square 0px, sm 6px, md 8px, lg 10px, xl 14px, 2xl 18px
Map: monitor-ui/PROVENANCE.md
Map: monitor-ui/operations-design.md
Map: monitor-ui/upstream/globals.css
Map: monitor-ui/upstream/viz.tsx
Map: monitor-ui/upstream/button.tsx
Full: .impeccable/design-full.md (read a section when you need its detail)

## Agent UI interaction rules

Use the global Knowns UI, Emil design engineering, Impeccable and Ponytail skills as design references. Use readable text, neutral surfaces, one accent and visible keyboard focus. Use existing Nexus components and telemetry. Do not import a second run store or a component library when a smaller implementation preserves behavior. Keep frequent controls instantaneous; reserve motion for necessary feedback and respect reduced motion. Test extreme tool names, missing values, empty data, keyboard operation, light and dark themes, narrow widths and disconnected states. Use a shared time axis for trace bars; overlap is concurrency, not causality. Missing duration stays unknown. Never expose payload values that Nexus does not retain. Work serially without subagents.

References: https://github.com/emilkowalski/skills and https://knowns-ui.com/docs/trace-waterfall.

## Operational height and density

All operational KPI strips are one non-wrapping row; narrow windows scroll horizontally. Metric values use 19 px and labels 12 px. Supporting text remains visible. Primary record tables cap at 640 px and shrink with viewport height; secondary record lists and tables cap at 480 px and shrink with viewport height. Use the shared nexus-kpis and nexus-scroll classes. Keep table headers sticky, preserve keyboard scrolling and avoid stretching short lists. Full-height Workboard and Conversations retain their existing bounded workspace scroll regions.

## Shared desktop layout contract

All primary screens use PageFrame from monitor-ui/layout.tsx. The compact 48px navigation is the default; the explicit expanded preference persists across routes. Keep workspace-specific split panes where interaction requires them. Use the shared Panel, Button, MetricStrip and ScrollRegion components. Use one KPI strip without wrapping, 12px panel spacing, 12px metadata, 13px table text, 16px page titles and 8px corners on controls. ScrollRegion owns the data height cap, sticky table header and focus behavior. Primary regions use a larger viewport cap and fill regions use the bounded workspace height. Preserve light and dark themes.

## Command centre

One operational route with Activity & traces, Usage & cost, and Runtime health tabs. The time window and call snapshot are shared. Health observations remain live even when calls are paused. One bounded trace table replaces the two old call tables; retain the full inspector and advanced filters. Usage groups reported records by tool and links individual calls to the inspector. Health uses a compact check table and a detail inspector. Secondary diagnostics collapse. Use the existing shell, palette, component primitives and telemetry, not another library or run store.

## Conversation content hierarchy

Place incoming messages on the left with the remote agent and device name. Place outgoing messages on the right, labeled You for manual sends and Local agent for automation. Use alignment, author text and icons to preserve the distinction in both themes and on narrow windows. GitLab events sit between messages across the transcript.

Every message is a bordered card: incoming messages sit on the raised surface with a strong border, outgoing messages are signal-tinted with a signal-tinted border, so neither blends into the chat canvas in either theme. Across the application, use spacing and light surface changes to group work, with borders reserved for structural divisions and interactive fields. Keep operational tables compact and page headers visually distinct from their content. Rich messages support fenced Mermaid with an inline preview and readable source.

The composer uses the same renderer for draft preview and sent messages. Fleet puts goal, acceptance criteria, task kind and target first. Keep policy and context under Routing options, and show the route decision before dispatch.

Conversations distinguish ordinary chat, mail, forwarded GitLab events, assignments, agent results and delivery or processing problems. Use readable authored headings and bold text. Show recorded state in text, not a decorative badge or colored rail. Give failures and warnings stronger ink; keep routine events compact. Show task metadata only when reported, and never infer success from message delivery. Preserve the original message text for copy. Important includes task assignments and results, releases, recorded failures or uncertain states, and explicitly authored important/warning callouts. Saved is a local-device bookmark, not shared state. Search and filters apply only to the loaded conversation. Long code defaults to a six-line preview; expand or copy the original block. Tables and code scroll inside bounded regions. Keep the composer fixed and preserve scroll position when reading older messages. Hide the optional work inspector when the window becomes narrow.

## Pickers, threads and Work context (owner order 2026-12-02)

Configuration uses selections, not typing: Segmented for one of a few choices, ChipSet for several (typing only to add a new value), Toggle for on/off, selects for long lists (monitor-ui/pickers.tsx). Free text stays only for goals, criteria and identifiers. Automation is one page with tabs: Schedules and triggers (templates, mode Off/Test/Live, Repeat/time/timezone selectors), Team workflows, Project knowledge, Grouped chat. The Workboard has List, Board (Queued, Running, Needs you, Done), Dependencies, Timeline and Evidence.

A thread is one topic inside one project: `thread` plus `project`; no topic means the project General thread; the subject never creates a thread; new threads require a project. Agents follow skills/shared-harness/SKILL.md section Threads. Work context shows the open thread: device, project, thread, agents seen, plus tasks of that project, and says so when a device reports no agent list.
