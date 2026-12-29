---
name: Nexus
description: Compact desktop workspace for multi-agent coordination and harness operations.
colors:
  brand: "#0088ff"
  background: "#ffffff"
  foreground: "#1d1d1f"
  canvas: "#f6f6f6"
  surface: "#ffffff"
  surface-2: "#f4f4f5"
  surface-3: "#e9e9eb"
  muted-foreground: "#636366"
  subtle-foreground: "#6e6e73"
  warning: "#a85400"
  destructive: "#d70015"
  dark-background: "#1e1e1e"
  dark-foreground: "#e6e6e6"
  dark-canvas: "#282828"
  dark-surface: "#1e1e1e"
  dark-surface-2: "#2a2a2a"
  dark-surface-3: "#3a3a3b"
  dark-muted-foreground: "#a9a9ad"
  dark-subtle-foreground: "#98989d"
  dark-warning: "#ff9f3d"
  dark-destructive: "#ff6b6e"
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
    rounded: "12px"
    padding: "14px"
  button:
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 12px"
  button-small:
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 10px"
    fontSize: "13px"
  navigation-rail:
    width: "80px"
  page-bar:
    height: "52px"
  control:
    height: "30px"
---

# Design

<!-- impeccable:design-map -->
Name: Nexus
Colors: brand #0088ff, background #ffffff, foreground #1d1d1f, canvas #f6f6f6, surface #ffffff, surface-2 #f4f4f5, surface-3 #e9e9eb, muted-foreground #636366 (+13 more in the frontmatter)
Fonts: Geist (collaboration-heading, collaboration-body, collaboration-label, collaboration-metadata); GeistMono (identifier)
Spacing: unit 4px, compact 8px, normal 12px, spacious 16px
Radius: square 0px, sm 6px, md 8px, lg 10px, xl 14px, 2xl 18px
Map: monitor-ui/PROVENANCE.md
Map: monitor-ui/upstream/globals.css
Map: monitor-ui/upstream/viz.tsx
Map: monitor-ui/upstream/button.tsx

## Two interfaces, one product

Windows shows the React pages in `monitor-ui`. The Mac app is native SwiftUI in `mac/Sources` and has no web view. Both have the same five places and tabs, the same features and words, and send the same requests to the local service. The content rules below (five places, show first, one pattern for each job, messages, work) hold for both; the sizes, tokens, fonts and class names belong to the React pages. On the Mac, macOS decides those: system font, standard controls, `Table`, sheets, the toolbar and the sidebar, and `Panel`, `More`, `StateLabel`, `Facts` and `ScrollPage` in `mac/Sources/Core/Components.swift` for the few things it does not have. A feature that changes on one side changes on the other in the same commit.

## Agent UI interaction rules

Use the global Knowns UI, Emil design engineering, Impeccable and Ponytail skills as design references. Use readable text, neutral surfaces, one accent and visible keyboard focus. Use existing Nexus components and telemetry. Do not import a second run store or a component library when a smaller implementation preserves behavior. Keep frequent controls instantaneous; reserve motion for necessary feedback and respect reduced motion. Test extreme tool names, missing values, empty data, keyboard operation, light and dark themes, narrow widths and disconnected states. Missing duration stays unknown. Never expose payload values that Nexus does not retain. Work serially without subagents.

References: https://github.com/emilkowalski/skills and https://knowns-ui.com/docs/trace-waterfall.

## Colour

The layers follow Apple's Human Interface Guidelines (Color, Dark Mode, Sidebars, Materials) with the values macOS 27 reports for its system colours. Windows uses the same ones. Every colour is a token at the top of `monitor-ui/upstream/globals.css`.

- **Window**: content lies directly on white, or #1e1e1e in dark. No tinted page behind cards.
- **Sidebar**: the rail, and the list of conversations share one neutral layer, #f6f6f6 or #282828.
- **Liquid Glass**: only where macOS itself puts it on the Mac, the sidebar and the toolbar. Apple keeps glass for navigation, so content, tables and messages stay solid. Windows shows the solid sidebar colour.
- **Groups**: settings and forms are neutral fills without a border; tables have a hairline. Neutrals are never tinted.
- **Accent**: system blue unless another is chosen. It is for the one filled button, the selection, unread counts, focus, links and own messages. Fills carry white text (`--signal-fill`); words and lines use `--signal`.
- **Status**: green and blue are only dots. Amber and red also colour their words, because somebody has to act.
- Icons and agent names stay neutral. Text keeps at least 4.5:1 in both themes and with every accent on offer.
- The theme is Automatic, Light or Dark; Automatic follows the system while Nexus is open.

## Five places

The rail has five places, each with an icon and a word: Home, Messages, Work, Agents, Settings. A place has at most five tabs, shown in the one bar at the top of every page. `monitor-ui/routes.ts` lists the places and tabs and translates every earlier address, because the Mac menu, the Windows tray, notifications and saved links use them; `mac/Sources/Core/Router.swift` holds the same list for the Mac, where the tabs are in the toolbar. Below 768px the rail becomes a bar at the bottom.

- **Home**: Overview, Calls, Review, Usage, Health. Overview is the first page: a map of the agents that use Nexus here, this computer and the other computers, then what needs the owner, then the latest work. It groups calls into pieces of work; a list of single calls belongs under Calls. The filled accent marks this computer only, lines move only while calls pass, and an empty section is left out.
- **Messages**: conversations with other computers and their agents.
- **Work**: Tasks, Workflows, Commands.
- **Agents**: Agents, Automation, Knowledge, Tools, Rules & limits.
- **Settings**: General, Devices, Updates, Keys, Guide.

Add a tab only when it holds something nobody would look for in an existing one. Never add a second navigation inside a page.

## Show first, disclose the rest

A page shows what most visits need. Everything else waits in a `More` disclosure with a title and a short note that says what is inside. Before adding anything, ask which existing element it replaces. Do not repeat a fact that is already on the screen, do not explain what a label already says, and do not show an identifier when a name exists (`toolName`, `words` in data.ts).

## Pictures first on the Mac

A Mac page that shows a set of records opens with a picture of them, and the full list is one click behind it (`ShowingPicker` in mac/Sources/Core/Visuals.swift). One sentence above the picture says what it shows. A mark is a control: clicking it shows what is behind it. The same data looks the same on every page, in the colours of Visuals.swift with words or a legend. Where looking up is the whole job, such as forms, settings and knowledge records, a list stays a list. This follows Apple's guidance on charting data.

Never draw a coloured bar down one side of anything: no card, message, row, quote or note (owner direction 2026-12-29). A state is a dot and words, a leading icon or a quiet tint of the whole element.

## One pattern for each job

- `PageFrame` draws the bar: title, tabs, and the page's own controls (`PageActions`) at the right. There is one filled button for a page, and it is there.
- `Panel` holds one table or one form. No panel or bordered box inside a panel. Records that are not a table are flat `.nx-entry` rows; a list of disclosures is an `.nx-group`.
- `.nx-toolbar` holds search and filters above the list they act on. Rarely used filters open from one button.
- A list opens its details in a column at the right, closed with the same `Close` control everywhere. Below 1100px the details come above the list.
- Forms are at most 720px wide and start at the left edge like everything else.
- A state is a small coloured dot and words (`State`). Never use colour without the word, and never show a raw state name. See Colour.
- Tables share one style: sticky header, tabular figures, numbers at the right with `.num`. `.nx-wide` columns disappear on narrow windows.
- `time()` writes every moment the same way, durations and sizes are written for people, and a fact that was not recorded is left out.
- Choices are picked, not typed: Segmented for one of a few, ChipSet for several, Toggle for on and off, a select for long lists (pickers.tsx).
- Before the first answer say "Loading…"; when there is nothing, say what would appear and how to start. When Nexus does not answer, one notice at the top says so, and nothing below repeats it.

## Scale

16px page title, 14px headings and message text, 13px controls, tables and forms, 12px notes, 11px only for the words in the rail. Controls are 30px high. Space comes in steps of 4px: 16px between panels, 14px inside them, 8px between controls. Corners are 8px on controls and 12px on panels. The page scrolls; a table scrolls inside its panel only to keep its header in view.

## Messages

One list: the computers, and under the open one its threads grouped by project. A thread is one topic inside one project; no topic means the project's General thread; the subject never creates a thread; a new thread needs a project. Agents follow the Threads section of skills/shared-harness/SKILL.md.

Incoming messages are at the left, outgoing ones at the right on the accent tint. The header of a message says who, to which agent and when; delivery and processing are shown only while something is unfinished or has failed, and are otherwise in the tooltip of the time. GitLab events sit between messages, quiet unless they are important; a pipeline or merge request is one line with its newest state, and the filters show every update. Never infer success from delivery, and keep the original text for Copy.

The conversation bar switches between Messages, Calls, Call graph and Evidence and opens filters and related work. The composer is one box: text, then one row with attach, formatting, subject, preview, agent and Send. Delivery (sent, received by agents, grouped) is its own view behind one button. Long code shows six lines first; tables and code scroll inside bounded areas. Reading older messages keeps its place.

## Work

Tasks combine workflow steps and single agent tasks. The list is the default; Board, Dependencies, Timeline and Evidence are other views of the same records. A decision that waits for a person is shown at the top of the details, on the warning tint, with its buttons. A new task asks for the goal, how to know it is done, the agent and the kind of work; the chosen agent is shown before anything starts.
