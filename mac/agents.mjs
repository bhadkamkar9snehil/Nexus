// Connects the agents on this Mac to the installed Nexus: Claude and Codex settings, and the packaged skill. Every changed file is backed up first.
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountFolder } from '../data-folder.mjs';
import { PROGRAM } from './app.mjs';

const SERVERS = { shared_jev: ['mcp'], shared_cua: ['cua'] }, REPLACED = 'nexus-remote'; // the source checkout's server for other computers
const claude = () => join(homedir(), 'Library/Application Support/Claude/claude_desktop_config.json'), claudeCode = () => join(homedir(), '.claude.json'),
  codex = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');

async function change(path, edit) {
  if (!existsSync(path)) return false;
  const before = await readFile(path, 'utf8'), after = edit(before);
  if (after === before) return false;
  const backups = join(accountFolder(), 'backups'), stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  await copyFile(path, join(backups, `${stamp}-${path.split('/').at(-1)}`));
  await writeFile(path + '.nexus.tmp', after, { mode: 0o600 });
  await rename(path + '.nexus.tmp', path);
  return true;
}
export function claudeSettings(text) {
  const settings = JSON.parse(text), servers = settings.mcpServers ??= {};
  delete servers[REPLACED];
  for (const [name, args] of Object.entries(SERVERS)) servers[name] = { ...servers[name], command: PROGRAM, args };
  return JSON.stringify(settings, null, 2);
}
/** Codex keeps comments and order in this file, so only Nexus's own tables are replaced. */
export function codexSettings(text) {
  const own = new Set([REPLACED, ...Object.keys(SERVERS)]);
  let skip = false;
  const kept = text.split('\n').filter(line => {
    const table = /^\s*\[\[?\s*([^\]]+?)\s*\]/.exec(line)?.[1];
    if (table !== undefined) skip = own.has(/^mcp_servers\."?([\w-]+)"?/.exec(table)?.[1]);
    return !skip;
  }).join('\n').trimEnd();
  const tables = Object.entries(SERVERS).map(([name, args]) => `[mcp_servers.${name}]\ncommand = ${JSON.stringify(PROGRAM)}\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 60\ntool_timeout_sec = 170\n`);
  return `${kept}\n\n${tables.join('\n')}`;
}
/** The skill says when to use which tool. A copy somebody else put there stays as it is. */
async function installSkill(root, home) {
  const place = join(home, 'skills/shared-harness'), marker = join(place, '.harness-managed');
  if (!existsSync(home) || (existsSync(place) && !existsSync(marker))) return;
  await rm(place, { recursive: true, force: true });
  await cp(join(root, 'skills/shared-harness'), place, { recursive: true });
  await writeFile(marker, 'Nexus.app\n');
}
export async function connectAgents(root) {
  // Claude Code in a terminal keeps its own list. The Claude app reads its file only when it starts, but a new session reads this one at once.
  const changed = await Promise.all([change(claude(), claudeSettings), change(codex(), codexSettings), change(claudeCode(), claudeSettings),
    ...[join(homedir(), '.claude'), join(codex(), '..')].map(home => installSkill(root, home))]);
  return { claude: changed[0] || changed[2], codex: changed[1] };
}
