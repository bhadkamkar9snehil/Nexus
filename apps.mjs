// Gives the apps with agents on this computer every Nexus tool: Claude, Claude Code, Codex, Hermes and T3 Code, on Windows and Mac.
// Every settings file that is changed is copied to the backups folder first.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountFolder, secretsFolder } from './data-folder.mjs';
import { currentName, currentRules, SERVERS } from './tool-names.mjs';

const mac = process.platform === 'darwin';
const REPLACED = 'nexus-remote'; // up to 1.40 the source checkout had a server of its own for other computers
const claudeCode = () => join(homedir(), '.claude.json'), claudeHome = () => join(homedir(), '.claude'),
  claudeApp = () => join(homedir(), 'Library/Application Support/Claude/claude_desktop_config.json'),
  codexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex'), codex = () => join(codexHome(), 'config.toml'),
  hermesHome = () => process.env.HERMES_HOME || (mac ? join(homedir(), '.hermes') : join(process.env.LOCALAPPDATA ?? '', 'hermes'));

/** The two servers of this Nexus, as the command that starts each. */
export function servers(root) {
  if (mac) {
    const program = '/Applications/Nexus.app/Contents/MacOS/Nexus';
    return { computer: { command: program, args: ['mcp'] }, desktop: { command: program, args: ['cua'] } };
  }
  const own = (path, other) => existsSync(join(root, path)) ? join(root, path) : other;
  return {
    computer: { command: own('runtime/node.exe', process.execPath), args: [join(root, 'jev-use', 'start.mjs')] },
    desktop: { command: own('runtime/cua-driver.exe', join(process.env.LOCALAPPDATA ?? '', 'Programs/Cua/cua-driver/bin/cua-driver.exe')), args: ['mcp', '--grant', 'existing-profile'] },
  };
}

// ---- Settings files --------------------------------------------------------------------------------------------------------
async function change(path, edit) {
  const before = await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (before === null) return false;
  const after = edit(before);
  if (after === before) return false;
  const backups = join(accountFolder(), 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  await copyFile(path, join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')}-${basename(path)}`));
  await writeFile(path + '.nexus.tmp', after, { mode: 0o600 });
  await rename(path + '.nexus.tmp', path);
  return true;
}
export function claudeSettings(text, wanted) {
  const settings = JSON.parse(text), list = settings.mcpServers ??= {}, before = JSON.stringify(settings);
  delete list[REPLACED];
  for (const [old, now] of Object.entries(SERVERS)) if (list[old]) { list[now] ??= list[old]; delete list[old]; }
  for (const [name, { command, args }] of Object.entries(wanted)) list[name] = { ...list[name], command, args };
  return JSON.stringify(settings) === before ? text : JSON.stringify(settings, null, 2);
}
const tableOf = line => /^\s*\[\[?\s*([^\]]+?)\s*\]/.exec(line)?.[1].replaceAll('"', '');
/** The servers and their approved tools under today's names. An old entry beside a new one goes. */
function codexNames(text) {
  const both = Object.entries(SERVERS).filter(([, now]) => new RegExp('^\\s*\\[mcp_servers\\."?' + now + '"?\\]', 'm').test(text)).map(([old]) => old);
  let drop = false;
  return text.split('\n').flatMap(line => {
    const [, old, tool] = /^mcp_servers\.(shared_jev|shared_cua)(?:\.tools\.([^.]+))?/.exec(tableOf(line) ?? '') ?? [];
    if (tableOf(line) !== undefined) drop = both.includes(old);
    if (drop) return [];
    return !old ? [line] : [line.replace(old, SERVERS[old]).replace(tool ?? '\0', () => currentName(tool))];
  }).join('\n');
}
/** Codex keeps comments, order and approvals in this file, so only a server that starts something else is replaced. */
export function codexSettings(text, wanted) {
  text = codexNames(text);
  const blocks = [[]];
  for (const line of text.split('\n')) {
    if (tableOf(line) !== undefined) blocks.push([]);
    blocks.at(-1).push(line);
  }
  const quoted = value => [JSON.stringify(value), `'${value}'`];
  const right = new Set(Object.entries(wanted).filter(([name, { command, args }]) => {
    const own = blocks.find(b => b.length && tableOf(b[0]) === 'mcp_servers.' + name)?.join('\n');
    return own && [command, ...args].every(value => quoted(value).some(form => own.includes(form)));
  }).map(([name]) => name));
  const add = Object.entries(wanted).filter(([name]) => !right.has(name)), drop = new Set(add.map(([name]) => 'mcp_servers.' + name));
  const kept = blocks.filter(b => { const table = b.length ? tableOf(b[0]) : undefined; return !drop.has(table) && !(table + '.').startsWith(`mcp_servers.${REPLACED}.`); });
  if (!add.length && kept.length === blocks.length) return text;
  const tables = add.map(([name, { command, args }]) => `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 60\ntool_timeout_sec = 170\n`);
  return [kept.map(b => b.join('\n')).join('\n').trimEnd(), ...tables].filter(Boolean).join('\n\n').trimEnd() + '\n';
}
/** The skill says when to use which tool. A copy somebody else put there stays as it is. */
async function installSkill(root, home) {
  const former = join(home, 'skills/shared-harness'), place = join(home, 'skills/use-computer');
  if (existsSync(join(former, '.harness-managed')) && !existsSync(place)) await rename(former, place);
  const marker = join(place, '.harness-managed'), own = mac ? 'Nexus.app' : root;
  if (!existsSync(home) || existsSync(place) && (await readFile(marker, 'utf8').catch(() => '')).trim().toLowerCase() !== own.toLowerCase()) return;
  await rm(place, { recursive: true, force: true });
  await cp(join(root, 'skills/use-computer'), place, { recursive: true });
  await writeFile(marker, own + '\n');
}

// ---- Programs --------------------------------------------------------------------------------------------------------------
function run(file, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, timeout: 120_000, env: { ...process.env, PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' } });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { said = (said + text).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', reject).on('close', code => resolve({ code, said }));
    child.stdin.end(input);
  });
}
const hermesProgram = () => (mac ? [join(homedir(), '.local/bin/hermes'), '/opt/homebrew/bin/hermes', '/usr/local/bin/hermes'] : [join(hermesHome(), 'bin/hermes.exe'), join(homedir(), '.local/bin/hermes.exe')]).find(path => existsSync(path));
/** The entry of one server in Hermes's config.yaml, or ''. */
export function hermesEntry(yaml, name) {
  const lines = yaml.split(/\r?\n/), start = lines.findIndex(l => /^mcp_servers:\s*$/.test(l));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && /^\S/.test(l) && !l.startsWith('#')), list = lines.slice(start + 1, end < 0 ? undefined : end);
  const at = list.findIndex(l => new RegExp(`^ +["']?${name}["']?:`).test(l));
  if (at < 0) return '';
  const depth = list[at].search(/\S/), next = list.findIndex((l, i) => i > at && l.trim() && l.search(/\S/) <= depth);
  return list.slice(at, next < 0 ? undefined : next).join('\n');
}
const hermesConfig = () => readFile(join(hermesHome(), 'config.yaml'), 'utf8').catch(() => '');
const runs = (entry, { command, args }) => { const flat = entry.replaceAll('\\\\', '\\'); return [command, ...args].every(value => flat.includes(value)); };
async function connectHermes(wanted) {
  const program = hermesProgram();
  for (const [name, server] of Object.entries(wanted)) {
    const entry = hermesEntry(await hermesConfig(), name);
    if (entry && runs(entry, server)) continue;
    if (entry) await run(program, ['mcp', 'remove', name], 'y\n');
    // Hermes starts the server, lists its tools and asks whether to enable them all.
    const { said } = await run(program, ['mcp', 'add', name, '--command', server.command, '--args', ...server.args], 'y\n');
    if (!hermesEntry(await hermesConfig(), name)) throw new Error(`Hermes did not accept ${name}: ${said.trim().split('\n').at(-1) || 'no answer'}`);
  }
}

// ---- Apps ------------------------------------------------------------------------------------------------------------------
const listed = async path => { try { return Boolean(JSON.parse(await readFile(path, 'utf8')).mcpServers?.computer); } catch { return false; } };
const APPS = [
  { id: 'claude-code', name: 'Claude Code', installed: () => existsSync(claudeCode()), connected: () => listed(claudeCode()),
    connect: async (root, wanted) => {
      await change(claudeCode(), text => claudeSettings(text, wanted));
      await installSkill(root, claudeHome());
      // The hook brings messages from other agents into a running session.
      if (!mac) await run(wanted.computer.command, [join(root, 'nexus-hook.mjs'), 'install']);
    } },
  ...mac ? [{ id: 'claude', name: 'Claude', installed: () => existsSync(claudeApp()), connected: () => listed(claudeApp()), connect: (root, wanted) => change(claudeApp(), text => claudeSettings(text, wanted)) }] : [],
  { id: 'codex', name: 'Codex', installed: () => existsSync(codex()), connected: async () => /^\s*\[mcp_servers\."?computer"?\]/m.test(await readFile(codex(), 'utf8').catch(() => '')),
    connect: async (root, wanted) => { await change(codex(), text => codexSettings(text, wanted)); await installSkill(root, codexHome()); } },
  { id: 'hermes', name: 'Hermes', installed: () => Boolean(hermesProgram()), connected: async () => Boolean(hermesEntry(await hermesConfig(), 'computer')), connect: (_root, wanted) => connectHermes(wanted) },
  // T3 Code runs the agents of Claude Code and Codex with the servers they are registered with.
  { id: 't3-code', name: 'T3 Code', installed: async () => mac ? (await readdir('/Applications')).some(name => /^T3 Code.*\.app$/.test(name)) : existsSync(join(process.env.LOCALAPPDATA ?? '', 'Programs/t3code')),
    connected: async () => (await Promise.all(agentsOfT3().map(async app => !app.installed() || await app.connected()))).every(Boolean) && agentsOfT3().some(app => app.installed()),
    connect: async (root, wanted) => {
      const agents = agentsOfT3().filter(app => app.installed());
      if (!agents.length) throw new Error('T3 Code runs Claude Code or Codex. Install one of them first.');
      for (const app of agents) await app.connect(root, wanted);
    } },
];
const agentsOfT3 = () => APPS.filter(app => app.id === 'claude-code' || app.id === 'codex');

export const listApps = () => Promise.all(APPS.map(async app => {
  const installed = await app.installed();
  return { id: app.id, name: app.name, installed, connected: installed && await app.connected() };
}));
let last = Promise.resolve();
/** One at a time: two apps can share a settings file. */
export function connectApp(root, id) {
  const app = APPS.find(a => a.id === id);
  if (!app) throw new Error('Nexus does not know this app.');
  const work = last.then(async () => {
    if (!await app.installed()) throw new Error(`${app.name} is not installed on this computer.`);
    await app.connect(root, servers(root));
    if (!await app.connected()) throw new Error(`${app.name} did not keep the change.`);
    return { message: `${app.name} is connected. A new session there has the Nexus tools.` };
  });
  last = work.catch(() => {});
  return work;
}
const oldHermes = async () => { const yaml = await hermesConfig(); return Object.keys(SERVERS).filter(name => hermesEntry(yaml, name)); };
/** An update from 3.0 or older: apps that are connected stay connected, and permissions and keys stay with their tools. */
export async function moveToNewNames(root) {
  const wanted = servers(root), moved = text => Object.keys(SERVERS).some(old => text.includes(old));
  for (const path of [claudeCode(), ...mac ? [claudeApp()] : []]) await change(path, text => moved(text) ? claudeSettings(text, wanted) : text);
  await change(join(claudeHome(), 'settings.json'), currentRules);
  await change(codex(), text => moved(text) ? codexSettings(currentRules(text), wanted) : text);
  await change(join(secretsFolder(root), 'tool-keys.json'), text => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).map(([tool, key]) => [currentName(tool), key])), null, 2));
  const old = hermesProgram() ? await oldHermes() : [];
  if (old.length) { await connectHermes(wanted); for (const name of old) await run(hermesProgram(), ['mcp', 'remove', name], 'y\n'); }
}
/** After an installation or update on a Mac. On Windows, Setup does this. */
export async function connectAgents(root) {
  await moveToNewNames(root);
  for (const app of APPS) if (['claude', 'claude-code', 'codex'].includes(app.id) && await app.installed()) await app.connect(root, servers(root));
}
// `node apps.mjs rename`: Setup on Windows runs this before it registers the servers.
if (process.argv[2] === 'rename' && resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) await moveToNewNames(import.meta.dirname);
