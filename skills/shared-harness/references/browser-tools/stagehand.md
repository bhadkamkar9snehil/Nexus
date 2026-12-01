# Stagehand (Nexus adapter guide)

Stagehand (`@browserbasehq/stagehand` 4.5.0, MIT) lets a model act on a page from a plain-language instruction. Use it when a selector or a ref is not stable, or when the page changes often. Use `agent-browser` first when a snapshot ref is enough, because Stagehand needs a model call.

## Operations

| Operation | Arguments | Result |
| --- | --- | --- |
| `launch` | `port`, `headless` | Starts one Chrome that stays running. Returns `cdpUrl`. Give this `cdpUrl` to every other adapter. |
| `observe` | `instruction` | Returns candidate elements with selectors. No page change. |
| `act` | `instruction` | Performs one action on the page. |
| `extract` | `instruction` | Returns structured data from the page. |

Call: `node --import tsx browser-tools/src/cli.ts stagehand act '{"instruction":"click the Submit button"}'`.

## Rules

1. Set `NEXUS_STAGEHAND_MODEL` (for example `openai/<model>`) and `NEXUS_STAGEHAND_API_KEY` in the environment. Never pass a key in arguments. If either variable is missing, the adapter returns an error and no result.
2. Stagehand sends page content to the model provider. Use it only for pages the owner authorizes for that provider.
3. Stagehand connects only to a Chrome that has its extension. Only a Chrome that the `launch` operation started has it. A plain Chrome, including the `jev_browse` Chrome, fails with "CDP websocket failed to open".
4. Use `observe` before `act` when the target is uncertain. Check the page state after `act` with `agent-browser run '{"argv":["snapshot","-i"]}'`.
5. Give one action per `act` call.

## Upstream skills

- Browserbase skills (plugins for agent hosts): https://github.com/browserbase/skills
- `browse` CLI skill (Browserbase cloud and templates, not this adapter): https://github.com/browserbase/stagehand/tree/main/packages/cli
- Quickstart: https://docs.stagehand.dev/v4/first-steps/quickstart
