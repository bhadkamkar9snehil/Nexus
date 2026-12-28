// Where automated browsers keep their profiles, and which browser program runs them. Always separate from the owner's own browser.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountFolder } from '../data-folder.mjs';

export type BrowserChoice = 'chrome' | 'edge';
const root = join(import.meta.dirname, '..'), mac = process.platform === 'darwin';
// The Mac app is signed as a whole, so nothing may be written inside it.
const folder = mac ? join(accountFolder(), 'browser') : root;
export const sessionsFolder = mac ? join(folder, 'sessions') : join(root, '.sessions');
export const profileFolder = (choice: BrowserChoice) => join(folder, choice === 'edge' ? 'EdgeProfile' : 'ChromeProfile');
export const playwrightCli = join(import.meta.dirname, 'node_modules', '@playwright', 'cli', 'playwright-cli.js');
/** The Playwright client finds its open sessions by working directory, so every call uses this one. */
export function playwrightFolder() {
  if (!mac) return import.meta.dirname;
  mkdirSync(folder, { recursive: true });
  return folder;
}
const edge = () => mac ? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  : [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
    .map(path => join(path!, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);

/** On a Mac, the Chromium that belongs to the installed Playwright. Playwright downloads it when it is missing or old, and removes the previous one. */
let chromium: Promise<string> | undefined;
export const macChromium = () => chromium ??= new Promise<string>((resolve, reject) => {
  const installer = join(import.meta.dirname, 'node_modules', 'playwright-core', 'cli.js');
  execFile(process.execPath, [installer, 'install', '--no-shell', 'chromium'], { timeout: 110_000, maxBuffer: 4 * 1024 * 1024 }, error => {
    const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
    const revision = existsSync(cache) ? readdirSync(cache).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(a.slice(9)) - Number(b.slice(9))).at(-1) : undefined;
    const program = revision && join(cache, revision, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
    if (program && existsSync(program)) return resolve(program);
    chromium = undefined;
    reject(new Error('The browser could not be downloaded: ' + (error?.message ?? 'Chromium is missing')));
  });
});
/** The program for a browser, or undefined to let the caller's library find an installed Chrome. */
export async function browserProgram(choice: BrowserChoice) {
  if (choice === 'chrome') return mac ? macChromium() : undefined;
  const path = edge();
  return path && existsSync(path) ? path : undefined;
}
/** The name Playwright uses for a browser. */
export async function playwrightChannel(choice: BrowserChoice) {
  if (choice === 'edge') return 'msedge';
  if (!mac) return 'chrome';
  await macChromium();
  return 'chromium';
}
