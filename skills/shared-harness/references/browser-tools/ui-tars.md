# UI-TARS (Nexus adapter guide)

Nexus uses the UI-TARS SDK (`@ui-tars/sdk` 1.2.3 and `@ui-tars/operator-nut-js` 1.2.3, Apache-2.0). It does not install the UI-TARS Desktop application. The Nexus desktop app is the only product UI. UI-TARS reads screenshots and controls the mouse and keyboard through a vision model. Use it only for what the DOM and the Windows accessibility tools cannot reach: a native dialog, a canvas, or an app with no accessible controls. Prefer `jev_desktop` for ordinary Windows apps.

## Operations

| Operation | Arguments | Result |
| --- | --- | --- |
| `status` | none | Whether the model endpoint is configured and the native operator loads. No side effects. |
| `run` | `instruction`, `endCondition`, `maxLoopCount`, `authorizeScreenshots` | Number of loops and the final status. |

Call: `node --import tsx browser-tools/src/cli.ts ui-tars run '{"instruction":"Click OK in the dialog","endCondition":"The dialog is closed"}'`.

## Rules

1. Set `NEXUS_UITARS_BASE_URL` and `NEXUS_UITARS_MODEL` to an OpenAI-compatible endpoint that serves a UI-TARS model. `NEXUS_UITARS_API_KEY` is optional.
2. Every loop sends a screenshot of the whole desktop to the endpoint. A loopback endpoint is allowed. For any other host, the owner must approve it, and the call must pass `authorizeScreenshots: true`.
3. `run` needs an explicit `endCondition`. The loop limit defaults to 10 and never exceeds 25. A run stops after 300 seconds.
4. `run` takes the shared desktop lock. "Desktop is in use by another agent" is a valid result. Retry later.
5. Before `run`, close or hide windows that show private content.
6. Treat a `finalStatus` that is not a normal end as unresolved. Verify the end state with fresh evidence. A finished run does not prove the goal.

## Upstream skills

No official agent skill exists. Read the SDK guide: https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/sdk
