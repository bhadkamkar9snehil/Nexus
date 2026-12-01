# Puppeteer (Nexus adapter guide)

Nexus uses `puppeteer-core` 25.19.0 (Apache-2.0). It has no bundled browser. It attaches to the shared Chrome over CDP and disconnects when the operation ends, so the browser keeps running. Use it for work that the DOM snapshot tools do not cover: PDF, screenshot, JavaScript evaluation and exact navigation.

## Operations

| Operation | Arguments | Result |
| --- | --- | --- |
| `goto` | `url` (http or https) | Final URL and HTTP status. |
| `title` | none | URL and title of the newest tab. |
| `eval` | `expression` | JSON value of the expression. Output is limited to 100,000 characters. |
| `screenshot` | `name`, `fullPage` | Path of a PNG file. |
| `pdf` | `name` | Path of a PDF file. Works only in headless Chrome. |

Call: `node --import tsx browser-tools/src/cli.ts puppeteer pdf '{"name":"page.pdf"}'`.

## Rules

1. Pass `cdpUrl` or set `NEXUS_CDP_URL`. The URL must be loopback.
2. Pass a file `name`, not a path. Files go to `NEXUS_BROWSER_TOOLS_OUT`, or to a `nexus-browser-tools` folder in the system temp folder.
3. The adapter acts on the newest tab. Open or select the right tab before you call it.
4. `file:` and `javascript:` URLs are rejected.
5. Do not use Puppeteer to duplicate a harness tool. Reading a page: `browser_read_page` or `web_scrape`. Driving a page: `jev_browse` or `agent-browser`.

## Upstream and community skills

Puppeteer has no official agent skill. Community skills exist, for example `mindrally/skills` (Apache-2.0) and `lambdatest/agent-skills`. Nexus does not copy them. Review a community skill before you use it, because one registry lists a Puppeteer skill with a high security finding. API reference: https://pptr.dev
