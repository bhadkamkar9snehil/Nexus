// Answers one request of the Settings or Updates page in the Mac app, with the same messages as the Windows app (SettingsHost.cs, UpdateHost.cs).
// The request arrives on standard input, so a key or token is never visible to other programs. Each line printed goes to the page.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { secretsFolder } from '../data-folder.mjs';
import { hasSavedKey } from '../jev-use/credential.mjs';
import { recentTailscale } from '../peers-auto.mjs';
import { isNewer } from '../version.mjs';
import { saveKey } from './app.mjs';
import { connectAgents } from './agents.mjs';
import { saveUpdateState, updateState } from './install.mjs';
import { installable, listReleases } from './releases.mjs';
import { installedVersion, startInstallation } from './updates.mjs';

const root = join(import.meta.dirname, '..'), DEFAULT = 'computeruse_1', NAME = /^[a-zA-Z0-9_-]{1,40}$/, OWN = [DEFAULT, 'gitlab', 'signing'];
const TOOLS = ['jev_browse', 'jev_desktop', 'find_files', 'jev_search_content', 'jev_select_workflow', 'jev_rank_results', 'jev_classify_failure', 'jev_verify_result'];
const read = (name, fallback) => { try { return JSON.parse(readFileSync(join(secretsFolder(root), name), 'utf8')); } catch { return fallback; } };
function write(name, value) {
  const path = join(secretsFolder(root), name);
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(path + '.tmp', path);
}
const fail = message => { throw new Error(message); };
const secret = value => typeof value === 'string' && value.trim().length >= 8 && !/\s/.test(value.trim()) ? value.trim() : undefined;
const print = value => process.stdout.write(JSON.stringify(value) + '\n');
// The Keychain has no quick list of names, so the names of extra keys are kept beside the other settings.
const keyNames = () => read('key-names.json', []).filter(name => NAME.test(name));

const settings = {
  status: async () => undefined,
  async saveKey({ key }) {
    await saveKey(DEFAULT, secret(key) ?? fail('Enter a valid API key.'));
    return 'Key saved in the Keychain of this Mac. Reconnect Codex and Claude to use it.';
  },
  async saveNamedKey({ key, alias }) {
    if (!NAME.test(alias ?? '') || OWN.includes(alias.toLowerCase())) fail('Use letters, numbers, underscores or hyphens for the key name. The default key is saved above.');
    await saveKey(alias, secret(key) ?? fail('Enter a valid API key.'));
    write('key-names.json', [...new Set([...keyNames(), alias])].sort());
    return 'Named key saved. Assign it to a tool.';
  },
  async assign({ tool, alias }) {
    if (!TOOLS.includes(tool)) fail('Unknown tool.');
    const mapping = read('tool-keys.json', {});
    if (!alias) delete mapping[tool];
    else if (keyNames().includes(alias)) mapping[tool] = alias;
    else fail('Selected key is missing.');
    write('tool-keys.json', mapping);
    return 'Tool assignment saved. Reconnect Codex and Claude to use it.';
  },
  async setup() {
    await connectAgents(root);
    return 'Setup completed. Reconnect Codex and Claude, then verify a tool in each agent.';
  },
};
const updates = {
  async 'updates.list'() {
    const [current, state, { releases, sources }] = await Promise.all([installedVersion(), updateState(), listReleases()]);
    if (!sources.github.ok && !sources.gitlab.ok) fail(`${sources.github.error} ${sources.gitlab.error}`);
    return { current, tokenSaved: hasSavedKey('gitlab'), autoUpdate: state.autoUpdate !== false, autoUpdateAvailable: Boolean(current), sources,
      releases: releases.map(release => ({ tag: release.tag, name: release.name, date: release.date, notes: release.notes, source: release.source, installable: installable(release),
        isCurrent: release.tag === 'v' + current, newer: isNewer(release.tag, current) })) };
  },
  async 'updates.saveToken'({ token }) { await saveKey('gitlab', secret(token) ?? fail('Enter a valid access token.')); return { message: 'Token saved in the Keychain of this Mac.' }; },
  async 'updates.autoUpdate'({ enabled }) { return { autoUpdate: (await saveUpdateState({ autoUpdate: enabled === true })).autoUpdate }; },
  async 'updates.install'({ tag, source }) {
    const show = step => print({ type: 'updateProgress', tag, source, ...step });
    show({ message: 'Looking up the release' });
    let last;
    for await (const line of createInterface({ input: startInstallation({ tag: String(tag), source: String(source ?? '') }, 'pipe').stdout })) { last = JSON.parse(line); if (last.done === undefined) show(last); }
    return last?.done ? { message: last.message } : fail(last?.message ?? 'The update stopped.');
  },
  async 'updates.webhook'() {
    const address = (await recentTailscale())?.Self?.TailscaleIPs?.find(ip => ip.includes('.')) ?? fail('Tailscale is not running on this Mac.');
    return { url: `http://${address}:8770/gitlab-webhook`, secret: (await readFile(join(secretsFolder(root), 'webhook-secret.txt'), 'utf8')).trim() };
  },
};
const request = JSON.parse(await text(process.stdin)), reply = { id: request.id ?? 0, ok: true };
try {
  if (Object.hasOwn(updates, request.type)) Object.assign(reply, await updates[request.type](request));
  else if (Object.hasOwn(settings, request.type)) reply.message = await settings[request.type](request);
  else fail('Unknown request.');
} catch (error) { Object.assign(reply, { ok: false, message: error.message }); }
if (!request.type?.startsWith('updates.')) reply.info = { root, keySaved: hasSavedKey(DEFAULT), tools: TOOLS, keys: keyNames(), mapping: read('tool-keys.json', {}) };
print(reply);
