# Jev in core Nexus — development inventory

Owner direction, 29 November 2026: use Jev to its full useful extent; do not implement artificial deterministic substitutes for Jev-specific inference. Nexus is shared infrastructure for agents, not another orchestration engine. The active package remains #1/#23/#25. Other core issues remain queued; deferred orchestration remains deferred.

## Provider primitives and constraints

Reviewed https://docs.typesafe.ai/introduction, https://docs.typesafe.ai/images, https://docs.typesafe.ai/primitives/choice, /score, /noul and /box. Jev is a System One model, not a free-form text generator. Choice selects from provided alternatives and returns probabilities; Score rates against ordered descriptions; Noul estimates a binary proposition; Box localizes a visible target. Batch independent questions against one shared state. Images can appear in state, instructions or criteria, including nested structured values. Shared image state avoids repeated image references. Images and Box remain experimental; use explicit opt-in and retain uncertainty. Nexus pins jev-1.14.0 for image-capable requests. Provider limits and accuracy can change.

## Current implementations and usage opportunities

| Area | Existing implementation | Preferred use |
| --- | --- | --- |
| Text judgment | jev_ask, jev_semantic_judge | Independent Noul checks on evidence, entity matching, relevance, citations, skill/capability fit, classification and memory candidates. |
| Candidate selection | jev_rank_results, jev_select_workflow, find_files, jev_search_content | Compare supplied alternatives, preserve candidate probabilities, separately test whether anything fits; no implicit action. |
| Failure and outcome | jev_classify_failure, jev_verify_result, jev_ask | Distinguish observed error causes, grade severity and recovery choices, verify supplied result evidence; never blindly retry or claim independent observation. |
| Browser | jev_browse (CDP/Playwright), browser_read_page | Choose from currently observed bounded executable actions; verify terminal text; use exact selectors/known APIs where available. |
| Desktop | jev_desktop and shared_cua, both on the bundled Cua Driver | Select valid window/control actions from observed state. Use capture-bound localization and explicit operator authorization; do not introduce a second driver. |
| Visual judgments | visual_verify, visual_compare, visual_classify, visual_grade, visual_route, visual_contract, jev_ask | Evaluate layout, clipping, visible errors, state and reference examples; compare before/after frames; multiple independent checks in one request. |
| Localization | visual_find, visual_extract, jev_ask | Identify uniquely visible targets with Noul plus Box; map prepared image coordinates to oriented source pixels. Never click based solely on a box. |
| Capture and preparation | visual_capture, visual_asset, visual_redact, visual_sensitive, visual_ocr, nexus_read_image | Capture exact existing session/window; prepare local evidence; review redaction before an authorized upload. OCR is local text extraction, not Jev generation. |
| Evidence and change | visual_diff, visual_novelty, visual_remember, visual_search, visual_wait, visual_watch, visual_watch_manage, visual_handover, visual_memory_record, visual_retention | Local hashes/diff first for exact facts and duplicate detection; use semantic interpretation of authorized changed evidence and label ranking. Preserve existing implementations; no new watch or memory framework. |
| Reference-based checks | visual_contract_registry, visual_recipe, jev_ask | Existing contracts/recipes remain available; use direct mixed typed questions for one-off judgments without creating a workflow. |
| Tool recommendation | nexus_fleet action tool_recommend; tool-recommendation.ts | Existing catalog selection can use Jev on an authorized public hint. No new orchestration. |
| Existing fleet routing | fleet-jev-worker.mjs, semantic-intelligence.ts | Existing authorized optional semantic candidate routing remains. Do not expand deferred routing/coordination. |
| File grouping | map_files | Existing Jev classification is useful for explicitly requested file grouping. Do not expand its separate UI or automatically send private folders. |

## Implemented additions in the atomic package

jev_ask is a general typed inference tool. It removes the need to write SDK/API scripts for new combinations of primitives. It accepts structured state and a map of question IDs; up to 12 wire questions (including generated Box presence checks), four explicitly supplied image paths, 64 KiB structured input. Choice supports 2-64 options; Score 2-10 levels; Noul optional true/false criteria; Box requires a target image index and state.image_N reference. Image placeholders [[image:N]] work in nested values in state, instructions or criteria. Use one occurrence in state and refer to the state field in multiple questions when possible. Every image must be referenced. Unknown references fail. Use existing image preparation, multipart transport, model pin, asset hashes, key routing, timeout and usage accounting. Text-only requests use JSON on the same endpoint. New generic requests do not use the existing visual cache; arbitrary caller state is not implicitly cached across calls. Existing specialized visual cache behavior remains.

For Box, state.image_N must equal [[image:N]] for the matching index. Nexus adds a Noul presence check in the same request. A box is returned in oriented source pixels only when presence and Box confidence meet threshold. No screen coordinate translation, click, capture or file creation occurs. Choice returns selected only if selected probability meets threshold; use a companion Noul fit question when the offered options might not cover the evidence. Score returns fractional rating plus confidence and distribution. Noul returns probability and yes/no/uncertain. No provider-generated arbitrary strings or commands are executed.

Default threshold 0.8 is a development choice, not a calibrated universal threshold. Caller can tune it. Responses are independent model judgments of supplied evidence. They are not facts, permission checks, or proof of completion. No free-form generation or OCR is claimed.

All generic requests require NEXUS_SEMANTIC_OUTBOUND=1 and confirm_upload=true. Image requests also require NEXUS_VISUAL_OUTBOUND=1, configured NEXUS_VISUAL_OUTBOUND_ROOTS and approved non-local project. Managed project cannot be overridden. Only supplied authorized image paths are read. No automatic collection of process logs, Git diffs, mail, screenshots or tool payloads. The agent must select the evidence and authorize transmission. Missing key/service is an explicit failure for Jev-specific tools, not a fake deterministic judgment.

Shared rankSearch now serves existing find_files and jev_search_content. One request asks Choice plus independent Noul fit. Retains observed raw candidates, returns comparative ranked indices/probabilities and fit, selects a best match only when both reach 0.8 and the selected candidate is not none. No extra request or model-generated path. When Jev is unavailable, return local evidence with semantic unavailable. No new semantic upload source; existing explicit query invocation controls existing metadata/excerpt upload. This is a mixed local search tool, unlike Jev-only inference.

## Agent usage patterns (no new tool per use case)

- Debugging: state contains a bounded redacted error excerpt; ask cause Choice, blocking Noul, severity Score and evidence sufficiency Noul together. Then use existing terminal/read-only tools to investigate; do not automatically run recovery.
- UI acceptance: supply an authorized screenshot, baseline image in a criterion, Noul assertions, Score quality levels, and Box for a uniquely described target. Use local capture and OCR for evidence first.
- Search: use existing indexed or content results; ask independent relevance and choice on those candidates. No whole repository upload.
- Tool selection: use existing tool_recommend or give a small set of eligible tool descriptions to jev_ask. Never let inference grant a capability.
- Evidence handoff: ask separate Noul checks for evidence sufficiency, contradictory claims and readiness; store only reviewed facts with source references using existing facilities. No new memory or orchestration feature.
- Large image search: use an already authorized crop or tiles supplied by the caller; compare using example images in criteria and localize in selected tile. Do not build a tiling engine until a recurring need is observed.

## Development boundary

No live model invocation in this tranche. Test with injected synthetic replies. Model usefulness, actual latency, cost, thresholds and image accuracy remain live acceptance work. Do not treat experimental image results as reliable action authority. The core issue lock is unchanged. Future additions require an observed repeated agent script or indispensable core gap; review this primitive interface and existing integrations first. No speculative inference gateway or hand-built orchestration.
