import puppeteer, { type Page } from 'puppeteer-core';
import { type Adapter, type Args, cdpUrl, clip, outputPath, pageUrl, text } from './shared.ts';

// Attach to the shared Chrome, use its newest tab, then disconnect. Disconnect leaves the browser running.
async function withPage<T>(args: Args, run: (page: Page) => Promise<T>): Promise<T> {
  const browser = await puppeteer.connect({ browserURL: cdpUrl(args), defaultViewport: null });
  try {
    const pages = await browser.pages();
    return await run(pages[pages.length - 1] ?? (await browser.newPage()));
  } finally {
    await browser.disconnect();
  }
}

export const puppeteerAdapter: Adapter = {
  goto: (args) => withPage(args, async (page) => {
    const response = await page.goto(pageUrl(args.url), { waitUntil: 'load', timeout: 30_000 });
    return { url: page.url(), status: response?.status() ?? null };
  }),
  title: (args) => withPage(args, async (page) => ({ url: page.url(), title: await page.title() })),
  eval: (args) => withPage(args, async (page) => {
    const value = await page.evaluate(text(args, 'expression'));
    return { value: JSON.parse(clip(JSON.stringify(value ?? null) ?? 'null', 100_000)) };
  }),
  screenshot: (args) => withPage(args, async (page) => {
    const path = outputPath(args.name, 'screenshot.png');
    await page.screenshot({ path: path as `${string}.png`, fullPage: args.fullPage === true });
    return { path };
  }),
  pdf: (args) => withPage(args, async (page) => {
    const path = outputPath(args.name, 'page.pdf');
    await page.pdf({ path });
    return { path };
  }),
};
