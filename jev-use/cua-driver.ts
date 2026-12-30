// Where the bundled Cua Driver is and how Nexus reaches its shared service.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { macApp } from './mac-helper.js';

const root = join(import.meta.dirname, '..');
const mac = process.platform === 'darwin';
export function driverExecutable() {
  if (mac) return macApp();
  if (process.env.NEXUS_CUA_DRIVER) return process.env.NEXUS_CUA_DRIVER;
  const bundled = join(root, 'runtime/cua-driver.exe');
  if (existsSync(bundled)) return bundled;
  return join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe');
}
/** On macOS the Nexus app starts the driver and connects to it, so its permissions belong to Nexus. */
/** The detailed tools; agents get the three fast ones (apps, browser, computer) through desktop. */
export const driverArgs = () => mac ? ['cua', '--legacy-mcp'] : ['mcp', '--legacy-mcp', '--socket', '\\\\.\\pipe\\cua-driver'];
