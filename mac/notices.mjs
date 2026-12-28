// Messages for the person at this Mac from a program that ends before the service can show them, such as an update.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountFolder } from '../data-folder.mjs';

const file = () => join(accountFolder(), 'notice.json');
export function leaveNotice(title, body, view = 'updates') {
  mkdirSync(accountFolder(), { recursive: true });
  writeFileSync(file() + '.tmp', JSON.stringify({ title, body, view }));
  renameSync(file() + '.tmp', file());
}
export function takeNotice() {
  try { const notice = JSON.parse(readFileSync(file(), 'utf8')); rmSync(file()); return notice; } catch { return undefined; }
}
